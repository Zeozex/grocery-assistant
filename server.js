import express from 'express';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { PRODUCTS, PRODUCT_MAP, CATEGORIES, searchCatalog } from './catalog.js';

function sanitizeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try { const u = new URL(rawUrl.trim()); return ['https:','http:'].includes(u.protocol) ? u.toString() : null; } catch { return null; }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const GEMINI_MODEL = 'gemini-3.8-flash';
const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_WHISPER_MODEL = 'whisper-large-v3';
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const ALLOWED_AUDIO_EXTENSIONS = new Set([
  'webm',
  'ogg',
  'mp4',
  'm4a',
  'wav',
  'mp3',
  'mpeg',
  'mpga',
  'flac',
]);

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_AUDIO_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const mime = String(file?.mimetype || '').toLowerCase().split(';')[0].trim();
    const ext = path.extname(String(file?.originalname || '')).slice(1).toLowerCase();
    const isAudioMime = mime.startsWith('audio/') || mime === 'video/webm';
    const isAllowedExt = ALLOWED_AUDIO_EXTENSIONS.has(ext);
    if (isAudioMime || (mime === 'application/octet-stream' && isAllowedExt)) {
      cb(null, true);
      return;
    }
    const err = new Error('Unsupported audio format. Please record audio using your microphone.');
    err.status = 400;
    cb(err);
  },
});

const allowedOrigins = new Set([
  'https://zeozex.github.io',
]);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: '64kb' }));

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildCatalogPrompt() {
  return PRODUCTS.filter((p) => p.is_common).sort((a,b)=>(a.popularity_rank||99999)-(b.popularity_rank||99999)).slice(0,100)
    .map((p) => `- id: "${p.id}" | ${p.brand ? p.brand+' ' : ''}${p.name} | pack: ${p.packSize} | price: unknown | category: ${p.category} | aliases: ${p.keywords.join(', ')}`)
    .join('\n');
}

function sanitizeCartInput(rawCart) {
  if (!Array.isArray(rawCart)) return [];
  const clean = [];
  for (const entry of rawCart.slice(0, 40)) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' ? entry.id.trim().slice(0, 80) : '';
    if (!id) continue;
    const qty = Number.isInteger(entry.qty) ? Math.max(1, Math.min(20, entry.qty)) : 1;
    const product = PRODUCT_MAP.get(id);
    if (product) {
      clean.push({
        id: product.id,
        name: product.brand && !product.name.toLowerCase().startsWith(product.brand.toLowerCase()) ? `${product.brand} ${product.name}` : product.name,
        unit: product.unit,
        price: product.price,
        qty,
        subtotal: product.price * qty,
      });
      continue;
    }
    const extName = typeof entry.name === 'string' ? entry.name.trim().slice(0, 100) : '';
    if (!extName) continue;
    const unit = typeof entry.unit === 'string' && entry.unit.trim() ? entry.unit.trim().slice(0, 40) : '1 unit';
    const rawPrice = Number(entry.price);
    const price = entry.price !== null && Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : null;
    const platform = typeof entry.platform === 'string' ? entry.platform.trim().slice(0, 40) : '';
    clean.push({
      id,
      name: extName,
      unit,
      price,
      platform,
      qty,
      subtotal: price !== null ? price * qty : 0,
    });
  }
  return clean;
}

function sanitizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  return rawHistory
    .slice(-6)
    .filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        (item.role === 'user' || item.role === 'model') &&
        typeof item.text === 'string' &&
        item.text.trim().length > 0
    )
    .map((item) => ({
      role: item.role,
      text: item.text.trim().slice(0, 500),
    }));
}

function sanitizePreferencesInput(rawPrefs) {
  if (!Array.isArray(rawPrefs)) return [];
  const clean = [];
  for (const item of rawPrefs.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 64) : '';
    const category = typeof item.category === 'string' ? item.category.trim().slice(0, 60) : '';
    const brand = typeof item.brand === 'string' ? item.brand.trim().slice(0, 60) : '';
    const product = typeof item.product === 'string' ? item.product.trim().slice(0, 80) : '';
    if (!category || !brand || !product) continue;
    clean.push({ id, category, brand, product });
  }
  return clean;
}

function sanitizeVisibleProducts(rawProducts) {
  if (!Array.isArray(rawProducts)) return [];
  const clean = [];
  for (const item of rawProducts.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 80) : '';
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 120) : '';
    if (!id || !name) continue;
    const brand = typeof item.brand === 'string' ? item.brand.trim().slice(0, 60) : '';
    const unit = typeof (item.packSize || item.unit) === 'string'
      ? String(item.packSize || item.unit).trim().slice(0, 40)
      : '1 unit';
    const rawAmount = item.price && typeof item.price === 'object' ? item.price.amount : item.price;
    const parsedPrice = Number(rawAmount);
    const price = rawAmount !== null && rawAmount !== undefined && Number.isFinite(parsedPrice) && parsedPrice >= 0
      ? parsedPrice
      : null;
    const platform = typeof item.platform === 'string'
      ? item.platform.trim().slice(0, 40)
      : typeof item.platform?.name === 'string'
        ? item.platform.name.trim().slice(0, 40)
        : '';
    const imageUrl = sanitizeHttpUrl(item.imageUrl);
    const productUrl = sanitizeHttpUrl(item.productUrl);
    clean.push({
      id,
      name,
      brand,
      unit: unit || '1 unit',
      price,
      platform,
      imageUrl,
      productUrl,
    });
  }
  return clean;
}

function isRestrictedShoppingItem(text) {
  const value = String(text || '').toLowerCase();
  return /\b(?:firearms?|guns?|ammunition|ammo|weapons?|explosives?|bombs?|dangerous knives|switchblades?|tasers?|pepper spray|narcotics?|recreational drugs?|cannabis|marijuana|thc|vapes?|nicotine|alcohol|liquor|beer|wine|gambling|sports betting|casino|prediction markets)\b/i.test(value);
}

export function validateActions(rawActions) {
  if (!Array.isArray(rawActions)) return [];
  const valid = [];
  for (const act of rawActions) {
    if (!act || typeof act !== 'object') continue;
    const type = typeof act.type === 'string' ? act.type.trim() : '';
    if (type === 'clear') {
      valid.push({ type: 'clear' });
      continue;
    }
    const productId = typeof act.productId === 'string' ? act.productId.trim() : '';
    if (!PRODUCT_MAP.has(productId) && !(type === 'add' && typeof act.name === 'string' && act.name.trim())) continue;
    if (type === 'add' && !PRODUCT_MAP.has(productId) && isRestrictedShoppingItem(act.name)) continue;

    if (type === 'remove') {
      valid.push({ type: 'remove', productId });
      continue;
    }

    if (type === 'add' || type === 'set_qty') {
      const parsedQty = Number(act.quantity);
      if (!Number.isFinite(parsedQty)) continue;
      const rounded = Math.round(parsedQty);
      if (type === 'set_qty' && rounded <= 0) {
        valid.push({ type: 'remove', productId });
        continue;
      }
      const quantity = Math.max(1, Math.min(20, rounded));
      if (type === 'add' && !PRODUCT_MAP.has(productId) && typeof act.name === 'string' && act.name.trim()) {
        const customSlug = `${act.brand || ''}-${act.name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 54);
        const rawPrice = act.price;
        const customPrice = rawPrice !== null && rawPrice !== undefined && rawPrice !== '' && Number.isFinite(Number(rawPrice)) && Number(rawPrice) >= 0 ? Number(rawPrice) : null;
        valid.push({
          type, productId: productId || `custom-${customSlug || 'item'}`, quantity,
          name: act.name.trim().slice(0, 120),
          ...(typeof act.brand === 'string' && act.brand.trim() ? { brand: act.brand.trim().slice(0, 80) } : {}),
          ...(typeof act.unit === 'string' && act.unit.trim() ? { unit: act.unit.trim().slice(0, 60) } : {}),
          price: customPrice,
          ...(typeof act.platform === 'string' && act.platform.trim() ? { platform: act.platform.trim().slice(0, 40) } : {}),
          ...(typeof act.productUrl === 'string' && act.productUrl.trim() ? { productUrl: sanitizeHttpUrl(act.productUrl) } : {}),
        });
      } else {
        valid.push({ type, productId, quantity });
      }
    }
  }
  return valid;
}

export function validatePreferenceActions(rawPrefActions) {
  if (!Array.isArray(rawPrefActions)) return [];
  const valid = [];
  for (const act of rawPrefActions) {
    if (!act || typeof act !== 'object') continue;
    const type = typeof act.type === 'string' ? act.type.trim() : '';
    const id = typeof act.id === 'string' ? act.id.trim().slice(0, 64) : '';
    const category = typeof act.category === 'string' ? act.category.trim().slice(0, 60) : '';
    const brand = typeof act.brand === 'string' ? act.brand.trim().slice(0, 60) : '';
    const product = typeof act.product === 'string' ? act.product.trim().slice(0, 80) : '';

    if (type === 'show') {
      valid.push({ type: 'show' });
    } else if (type === 'add') {
      if (category && brand && product) {
        valid.push({ type: 'add', category, brand, product });
      }
    } else if (type === 'update') {
      if (id || category || brand || product) {
        valid.push({
          type: 'update',
          ...(id ? { id } : {}),
          ...(category ? { category } : {}),
          ...(brand ? { brand } : {}),
          ...(product ? { product } : {}),
        });
      }
    } else if (type === 'remove') {
      if (id || category || brand || product) {
        valid.push({
          type: 'remove',
          ...(id ? { id } : {}),
          ...(category ? { category } : {}),
          ...(brand ? { brand } : {}),
          ...(product ? { product } : {}),
        });
      }
    }
  }
  return valid;
}

function buildCartSnapshot(cartMap) {
  const items = [];
  let total = 0;
  let count = 0;
  for (const item of cartMap.values()) {
    const subtotal = item.price !== null ? item.price * item.qty : 0;
    total += subtotal;
    count += item.qty;
    items.push({
      id: item.id,
      name: item.name,
      unit: item.unit,
      price: item.price,
      ...(item.platform ? { platform: item.platform } : {}),
      qty: item.qty,
      subtotal,
    });
  }
  return { items, count, total };
}

export function executeCartOperations(currentCartItems, rawOperations, knownProducts = []) {
  const sanitized = sanitizeCartInput(currentCartItems);
  const cartMap = new Map(sanitized.map((item) => [item.id, { ...item }]));
  const knownMap = new Map();
  for (const p of PRODUCT_MAP.values()) {
    knownMap.set(p.id, {
      id: p.id,
      name: p.name,
      brand: p.brand || '',
      unit: p.unit,
      price: p.price,
      emoji: p.emoji || '🛍️',
      platform: '',
      imageUrl: null,
      productUrl: null,
    });
  }
  for (const kp of Array.isArray(knownProducts) ? knownProducts : []) {
    if (kp && kp.id && kp.name) {
      knownMap.set(kp.id, {
        id: kp.id,
        name: kp.name,
        brand: kp.brand || '',
        unit: kp.unit || kp.packSize || '1 unit',
        price: kp.price && typeof kp.price === 'object'
          ? (typeof kp.price.amount === 'number' ? kp.price.amount : null)
          : (typeof kp.price === 'number' ? kp.price : null),
        platform: typeof kp.platform === 'string' ? kp.platform : (kp.platform?.name || ''),
        imageUrl: kp.imageUrl || null,
        productUrl: kp.productUrl || null,
      });
    }
  }
  const ops = Array.isArray(rawOperations) ? rawOperations : [];

  if (!ops.length) {
    const snapshot = buildCartSnapshot(cartMap);
    return {
      ok: false,
      changed: false,
      attempted: false,
      appliedActions: [],
      added: [],
      updated: [],
      removed: [],
      cleared: false,
      errors: ['No cart operations were provided.'],
      cart: snapshot.items,
      cartCount: snapshot.count,
      cartTotal: snapshot.total,
    };
  }

  const appliedActions = [];
  const added = [];
  const updated = [];
  const removed = [];
  const errors = [];
  let cleared = false;

  for (const op of ops) {
    if (!op || typeof op !== 'object') {
      errors.push('Invalid cart operation.');
      continue;
    }
    const type = typeof op.type === 'string' ? op.type.trim() : '';

    if (type === 'clear') {
      if (cartMap.size === 0) {
        errors.push('Your cart is already empty.');
        continue;
      }
      cartMap.clear();
      cleared = true;
      appliedActions.push({ type: 'clear' });
      continue;
    }

    let productId = typeof op.productId === 'string' ? op.productId.trim() : '';
    if (!productId && type === 'add' && typeof op.name === 'string' && op.name.trim()) {
      const slug = `${op.brand || ''}-${op.name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 54);
      productId = `custom-${slug || 'item'}`;
    }
    if (!productId) {
      errors.push(`Missing productId for "${type || 'cart'}" operation.`);
      continue;
    }

    if (type === 'remove') {
      const existing = cartMap.get(productId);
      if (!existing) {
        errors.push(`"${productId}" is not currently in your cart.`);
        continue;
      }
      cartMap.delete(productId);
      removed.push({ id: existing.id, name: existing.name, price: existing.price });
      appliedActions.push({ type: 'remove', productId });
      continue;
    }

    if (type === 'add') {
      let targetProduct = knownMap.get(productId);
      if (!targetProduct && typeof op.name === 'string' && op.name.trim()) {
        if (isRestrictedShoppingItem(op.name)) {
          errors.push('I can help with ordinary everyday shopping items, but not restricted or dangerous products.');
          continue;
        }
        const name = op.name.trim().slice(0, 120);
        const brand = typeof op.brand === 'string' ? op.brand.trim().slice(0, 80) : '';
        const unit = typeof op.unit === 'string' && op.unit.trim() ? op.unit.trim().slice(0, 60) : '1 unit';
        const rawPrice = op.price;
        const price = rawPrice !== null && rawPrice !== undefined && Number.isFinite(Number(rawPrice)) && Number(rawPrice) >= 0 ? Number(rawPrice) : null;
        const platform = typeof op.platform === 'string' && op.platform.trim() ? op.platform.trim().slice(0, 40) : 'My shopping list';
        const productUrl = sanitizeHttpUrl(op.productUrl);
        targetProduct = { id: productId, name: brand ? `${brand} ${name}` : name, brand, unit, price, emoji: '🛍️', platform, imageUrl: null, productUrl };
        knownMap.set(productId, targetProduct);
      }
      if (!targetProduct) {
        errors.push(`Could not resolve a product for "${productId}". Search or add a custom item with a name.`);
        continue;
      }
      const parsedQty = Number(op.quantity ?? 1);
      if (!Number.isFinite(parsedQty) || Math.round(parsedQty) < 1) {
        errors.push(`Invalid quantity for ${targetProduct.name}.`);
        continue;
      }
      const addAmt = Math.max(1, Math.min(20, Math.round(parsedQty)));
      const existing = cartMap.get(productId);
      const beforeQty = existing ? existing.qty : 0;
      const nextQty = Math.min(20, beforeQty + addAmt);
      if (nextQty === beforeQty) {
        errors.push(`Maximum quantity (20) is already in your cart for ${targetProduct.name}.`);
        continue;
      }
      const unitPrice = typeof targetProduct.price === 'number' && Number.isFinite(targetProduct.price)
        ? targetProduct.price
        : null;
      const entry = {
        id: targetProduct.id,
        name: targetProduct.name,
        unit: targetProduct.unit,
        price: unitPrice,
        ...(targetProduct.platform ? { platform: targetProduct.platform } : {}),
        qty: nextQty,
        subtotal: unitPrice !== null ? unitPrice * nextQty : 0,
      };
      cartMap.set(productId, entry);
      added.push({
        id: targetProduct.id,
        name: targetProduct.name,
        unit: targetProduct.unit,
        price: unitPrice,
        addedQty: nextQty - beforeQty,
        newQty: nextQty,
      });
      appliedActions.push({
        type: 'add',
        productId,
        quantity: nextQty - beforeQty,
        product: targetProduct,
      });
      continue;
    }

    if (type === 'set_qty') {
      const target = knownMap.get(productId) || cartMap.get(productId);
      if (!target) {
        errors.push(`"${productId}" was not found in the product listing or your cart.`);
        continue;
      }
      const parsedQty = Number(op.quantity);
      if (!Number.isFinite(parsedQty)) {
        errors.push(`Invalid quantity for ${target.name}.`);
        continue;
      }
      const rounded = Math.round(parsedQty);
      const existing = cartMap.get(productId);
      const beforeQty = existing ? existing.qty : 0;
      if (rounded <= 0) {
        if (beforeQty === 0) {
          errors.push(`${target.name} is not in your cart.`);
          continue;
        }
        cartMap.delete(productId);
        removed.push({ id: target.id, name: target.name, price: target.price });
        appliedActions.push({ type: 'remove', productId });
        continue;
      }
      const nextQty = Math.max(1, Math.min(20, rounded));
      if (nextQty === beforeQty) {
        errors.push(`Quantity for ${target.name} is already ${beforeQty}.`);
        continue;
      }
      const unitPrice = target.price !== undefined && target.price !== null ? target.price : null;
      const entry = {
        id: target.id,
        name: target.name,
        unit: target.unit,
        price: unitPrice,
        ...(target.platform ? { platform: target.platform } : {}),
        qty: nextQty,
        subtotal: unitPrice !== null ? unitPrice * nextQty : 0,
      };
      cartMap.set(productId, entry);
      updated.push({
        id: target.id,
        name: target.name,
        unit: target.unit,
        price: unitPrice,
        newQty: nextQty,
      });
      appliedActions.push({
        type: 'set_qty',
        productId,
        quantity: nextQty,
        product: target,
      });
      continue;
    }

    errors.push(`Unsupported cart operation "${type}".`);
  }

  const snapshot = buildCartSnapshot(cartMap);
  const changed = appliedActions.length > 0;
  return {
    ok: changed && errors.length === 0,
    changed,
    attempted: true,
    appliedActions,
    added,
    updated,
    removed,
    cleared,
    errors,
    cart: snapshot.items,
    cartCount: snapshot.count,
    cartTotal: snapshot.total,
  };
}

function executePreferenceOperations(currentPreferences, rawOperations) {
  const validOps = validatePreferenceActions(rawOperations);
  const prefs = sanitizePreferencesInput(currentPreferences).map((p) => ({ ...p }));
  const applied = [];
  const errors = [];
  let shown = false;

  for (const act of validOps) {
    if (act.type === 'show') {
      shown = true;
      applied.push(act);
    } else if (act.type === 'add') {
      const dup = prefs.some(
        (p) =>
          p.category.toLowerCase() === act.category.toLowerCase() &&
          p.brand.toLowerCase() === act.brand.toLowerCase() &&
          p.product.toLowerCase() === act.product.toLowerCase()
      );
      if (dup) {
        errors.push(`${act.brand} ${act.product} is already in your Preferences List.`);
      } else {
        prefs.unshift({ id: `pref-pending-${prefs.length + 1}`, category: act.category, brand: act.brand, product: act.product });
        applied.push(act);
        shown = true;
      }
    } else if (act.type === 'update' || act.type === 'remove') {
      const idx = prefs.findIndex((p) => {
        if (act.id && p.id === act.id) return true;
        const catOk = !act.category || p.category.toLowerCase().includes(act.category.toLowerCase());
        const brandOk = !act.brand || p.brand.toLowerCase().includes(act.brand.toLowerCase());
        const prodOk = !act.product || p.product.toLowerCase().includes(act.product.toLowerCase());
        return catOk && brandOk && prodOk && Boolean(act.category || act.brand || act.product);
      });
      if (idx === -1) {
        errors.push('No matching preference was found to update or remove.');
      } else {
        applied.push(act);
        shown = true;
        if (act.type === 'remove') {
          prefs.splice(idx, 1);
        } else {
          prefs[idx] = {
            ...prefs[idx],
            category: act.category || prefs[idx].category,
            brand: act.brand || prefs[idx].brand,
            product: act.product || prefs[idx].product,
          };
        }
      }
    }
  }

  return {
    ok: errors.length === 0 && (applied.length > 0 || shown),
    changed: applied.some((a) => a.type !== 'show'),
    shown,
    appliedActions: applied,
    errors,
    preferences: prefs,
  };
}

const SYSTEM_INSTRUCTION = `You are Grocery Voice Assistant, a voice-first Indian everyday-shopping assistant. Help with ordinary groceries, household essentials, personal care, stationery, and other everyday products using the bundled local catalog and user-provided information.

CORE RULES:
1. Be natural and concise, suitable for chat and speech.
2. Modify the cart only when the user explicitly asks to add, remove, change quantity, or clear items. Requests to find, compare, or recommend do not change the cart.
3. Do not invent prices, stock, availability, official URLs, certifications, or brand-product combinations. Catalog prices are unknown; treat every null price as unknown, never as zero.
4. The bundled catalog includes generic taxonomy records and a small set of brand-labelled records needing review. Do not claim a generated generic entry is a verified branded SKU. If the user requests a brand that does not match the search results, do not silently substitute another brand.
5. For an open-ended request such as "Give me milk", show matching local catalog options and ask which one they want. Do not add anything unless the user clearly asks.
6. If the user explicitly asks to add a product and no exact catalog item matches, add a custom named, unpriced cart item only when their request clearly authorizes adding it. Preserve brand and pack size only if the user supplied or the catalog supports them.
7. Search only the bundled local catalog. Do not claim or perform live retailer product search. Do not generate retailer search links or claim retailer availability.
8. The local catalog has product names, categories, variants, pack sizes, aliases, and provenance status. Unknown price is always unavailable.
9. Understand common Indian terms and aliases where present (doodh=milk, dahi=curd, chawal=rice, pyaaz=onion, aloo=potato, kela=banana, namak=salt, cheeni=sugar).
10. For ingredients or quantities, state assumptions and never imply a known price. For budget requests, say the total cannot be guaranteed while items are unpriced.
11. Respect saved shopping guidance and preferences as context, not cart instructions. Preferences never auto-add products.
12. The cart is a planning list only. Never claim an order, payment, delivery, or retailer cart was placed.
13. Keep shopping assistance to ordinary, age-appropriate consumer goods; do not search for or add restricted or dangerous products.

TOP COMMON CATALOG ITEMS:
${buildCatalogPrompt()}`;

const TOOL_DECLARATIONS = [
  {
    name: 'update_cart',
    description:
      'Execute shopping cart mutations. For add, use an exact visible/catalog product ID when available; otherwise you may add a custom named item with unknown price (never invent a price). Call ONLY when the user explicitly wants to modify their cart.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        operations: {
          type: Type.ARRAY,
          description: 'Ordered list of cart operations to execute.',
          items: {
            type: Type.OBJECT,
            properties: {
              type: {
                type: Type.STRING,
                enum: ['add', 'set_qty', 'remove', 'clear'],
                description: 'Cart operation type.',
              },
              productId: {
                type: Type.STRING,
                description: 'Exact listed productId, or a custom id when adding a named item.',
              },
              quantity: {
                type: Type.INTEGER,
                description: 'Integer 1-20 (required for add and set_qty).',
              },
              name: { type: Type.STRING, description: 'Custom item name when no matching catalog product exists.' },
              brand: { type: Type.STRING, description: 'Optional brand for a custom item.' },
              unit: { type: Type.STRING, description: 'Optional pack size or unit for a custom item.' },
              price: { type: Type.NUMBER, description: 'Known exact price only; omit or use null if unknown. Never invent.' },
              platform: { type: Type.STRING, description: 'Optional label for a custom cart item, or My shopping list.' },
              productUrl: { type: Type.STRING, description: 'Verified product URL if search returned one; otherwise omit.' },
            },
            required: ['type'],
          },
        },
      },
      required: ['operations'],
    },
  },
  {
    name: 'search_products',
    description:
      'Search the bundled offline Indian everyday-products catalog. It contains generic product types and some demo-brand records; do not claim live stock, current prices, or retailer availability.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Full product search query (e.g., "Amul butter 100g", "cheese", "bottle of milk").',
        },
        brand: {
          type: Type.STRING,
          description: 'Optional brand name if requested.',
        },
        productName: {
          type: Type.STRING,
          description: 'Core product name.',
        },
        packSize: {
          type: Type.STRING,
          description: 'Optional pack size (e.g., "100g", "500 ml").',
        },
        platform: {
          type: Type.STRING,
          description: 'Optional brand or category context. No retailer API is queried.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'manage_preferences',
    description:
      'View or edit the Kitchen Preferences List (separate from the shopping cart). Call ONLY when the user asks about kitchen preferences.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        operations: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              type: {
                type: Type.STRING,
                enum: ['add', 'update', 'remove', 'show'],
              },
              id: { type: Type.STRING },
              category: { type: Type.STRING },
              brand: { type: Type.STRING },
              product: { type: Type.STRING },
            },
            required: ['type'],
          },
        },
      },
      required: ['operations'],
    },
  },
];

export function formatProductSearchReply(criteria, searchOutput) {
  const results=Array.isArray(searchOutput?.results)?searchOutput.results:[];
  const label=[criteria?.brand,criteria?.productName,criteria?.packSize].filter(Boolean).join(' ').trim()||criteria?.query||'your request';
  if(!results.length)return `No matching product was found for "${label}". Try a simpler product name or check the brand and pack size.`;
  const top=results[0];
  const brand=top.brand?top.brand+' ':'';
  const price=typeof top.price?.amount==='number'?('₹'+top.price.amount):'price unavailable';
  return `Local catalog match: ${brand}${top.name} (${top.packSize||top.unit||'pack size not specified'}) — ${price}. The catalog does not confirm live stock or retailer pricing. Showing ${results.length} match(es); choose a specific item before adding it to your cart.`;
}

async function callGeminiWithRetry(ai, params, maxRetries = 1) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await ai.models.generateContent(params);
    } catch (err) {
      lastError = err;
      const status = Number(err?.status ?? err?.code);
      const retryable = status === 503 || status === 500;
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 350 + Math.floor(Math.random() * 120);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/config/status', (_req, res) => {
  res.json({ ok:true, geminiConfigured:Boolean(process.env.GEMINI_API_KEY?.trim()), groqConfigured:Boolean(process.env.GROQ_API_KEY?.trim()), localCatalog:true, productCount:PRODUCTS.length });
});

app.get('/api/products', (_req,res) => {
  res.json({ products: PRODUCTS.filter(p=>p.is_common).sort((a,b)=>(a.popularity_rank||99999)-(b.popularity_rank||99999)).slice(0,100) });
});

app.get('/api/catalog/categories', (_req,res) => res.json({ categories:CATEGORIES, brands:[...new Set(PRODUCTS.map(p=>p.brand).filter(Boolean))].sort() }));
app.get('/api/catalog/products', (req,res) => {
  const rawLimit=Number(req.query.limit);
  const limit=Number.isFinite(rawLimit)?Math.max(1,Math.min(100,Math.round(rawLimit))):100;
  const offset=Math.max(0,Number(req.query.offset)||0);
  const category=typeof req.query.category==='string'?req.query.category.trim():'';
  const products=searchCatalog('',{category,limit:Math.min(100,limit+offset)}).slice(offset,offset+limit);
  res.json({products,total:PRODUCTS.length,shown:products.length,offline:true});
});

app.get('/api/catalog/search', (req,res) => {
  const q=typeof req.query.q==='string'?req.query.q.trim():'';
  const category=typeof req.query.category==='string'?req.query.category.trim():'';
  const brand=typeof req.query.brand==='string'?req.query.brand.trim():'';
  const rawLimit=Number(req.query.limit);
  const limit=Number.isFinite(rawLimit)?Math.max(1,Math.min(50,Math.round(rawLimit))):20;
  if(!q&&!category&&!brand)return res.status(400).json({error:'Provide a search query, category, or brand.'});
  const results=searchCatalog(q,{category,brand,limit});
  res.json({query:q,results,total:results.length,offline:true});
});

app.get('/api/products/search', (req,res) => {
  const q=typeof req.query.q==='string'?req.query.q.trim():'';
  const brand=typeof req.query.brand==='string'?req.query.brand.trim():'';
  const productName=typeof req.query.productName==='string'?req.query.productName.trim():'';
  const packSize=typeof req.query.packSize==='string'?req.query.packSize.trim():'';
  const category=typeof req.query.category==='string'?req.query.category.trim():'';
  if(!q&&!brand&&!productName)return res.status(400).json({error:'Provide at least q, brand, or productName to search.'});
  const results=searchCatalog(q,{brand,productName,packSize,category,limit:Math.max(1,Math.min(10,Number(req.query.limit)||5))});
  res.json({query:{q,brand,productName,packSize},results,pendingPriceBarcodes:[],providersQueried:[{provider:'local-catalog',count:results.length}],attribution:'Bundled local catalog; prices and availability are not provided',offline:true});
});

function buildGeminiHistoryContents(history) {
  const contents = [];
  for (const item of history) {
    if (!item || (item.role !== 'user' && item.role !== 'model') || !item.text) continue;
    if (contents.length === 0 && item.role !== 'user') continue;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === item.role) {
      prev.parts[0].text += `\n${item.text}`;
    } else {
      contents.push({ role: item.role, parts: [{ text: item.text }] });
    }
  }
  if (contents.length && contents[contents.length - 1].role === 'user') {
    contents.pop();
  }
  return contents;
}

export async function runAssistantTurn({
  ai,
  message,
  cartItems = [],
  preferences = [],
  preferenceNotes = '',
  visibleProducts = [],
  history = [],
}) {
  const cartTotal = cartItems.reduce((sum, item) => sum + item.subtotal, 0);
  const hasUnpricedCartItems = cartItems.some((item) => item.price === null || item.price === undefined);
  const cartTotalLabel = hasUnpricedCartItems ? `₹${cartTotal} priced subtotal + unpriced items` : `₹${cartTotal}`;
  const cartSummary = cartItems.length
    ? cartItems
        .map((i) => `${i.id}: ${i.name} x${i.qty} (${i.price !== null ? `₹${i.subtotal}` : 'price unavailable'})`)
        .join(', ')
    : 'Empty';

  const prefsSummary = preferences.length
    ? preferences.map((p) => `[id: ${p.id || 'none'}] ${p.category} | ${p.brand} | ${p.product}`).join('\n')
    : 'Empty';

  const visibleSummary = visibleProducts.length
    ? visibleProducts
        .slice(0, 12)
        .map((p) => `${p.id}: ${p.name} (${p.brand ? `${p.brand}, ` : ''}${p.unit}) — ${p.price !== null ? `₹${p.price}` : 'price unavailable'}`)
        .join('\n')
    : 'None loaded';

  const currentUserTurn = [
    `[Context] Product catalog: bundled offline Indian everyday products. No live retailer stock or prices.`,
    `Current cart (${cartItems.length} items, ${cartTotalLabel}): ${cartSummary}`,
    `Current kitchen preferences (${preferences.length}):\n${prefsSummary}`,
    `Additional shopping guidance: ${String(preferenceNotes || '').trim().slice(0, 2000) || 'None'}`,
    `Currently displayed local catalog products (${visibleProducts.length}):\n${visibleSummary}`,
    `User message: ${message}`,
  ].join('\n');

  const contents = [
    ...buildGeminiHistoryContents(history),
    { role: 'user', parts: [{ text: currentUserTurn }] },
  ];

  let workingCart = cartItems.map((i) => ({ ...i }));
  let workingPrefs = preferences.map((p) => ({ ...p }));
  let knownProducts = [...visibleProducts];
  const appliedCartActions = [];
  const appliedPreferenceActions = [];
  const cartErrors = [];
  let cartAttempted = false;
  let cartChanged = false;
  let externalResults = [];
  let pendingPriceBarcodes = [];
  let response = null;
  for (let step = 0; step < 3; step++) {
    response = await callGeminiWithRetry(ai, {
      model: GEMINI_MODEL,
      contents,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });

    const functionCalls = Array.isArray(response?.functionCalls) ? response.functionCalls : [];
    if (!functionCalls.length) {
      break;
    }

    const previousContent = response.candidates?.[0]?.content;
    if (!previousContent) {
      break;
    }

    const functionResponseParts = [];
    for (const call of functionCalls) {
      const name = call?.name;
      const args = call?.args && typeof call.args === 'object' ? call.args : {};

      if (name === 'update_cart') {
        cartAttempted = true;
        const result = executeCartOperations(workingCart, args.operations, knownProducts);
        workingCart = result.cart;
        if (result.changed) {
          cartChanged = true;
          appliedCartActions.push(...result.appliedActions);
        }
        if (result.errors.length) {
          cartErrors.push(...result.errors);
        }
        functionResponseParts.push({
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: 'update_cart',
            response: result,
          },
        });
      } else if (name === 'search_products') {
        const searchText=[args.query,args.brand,args.productName,args.packSize].filter(Boolean).join(' ');
        if(isRestrictedShoppingItem(searchText)){
          functionResponseParts.push({functionResponse:{...(call.id?{id:call.id}:{}),name:'search_products',response:{ok:false,error:'I can help with ordinary everyday shopping items, but not restricted or dangerous products.'}}});
          continue;
        }
        const searchOutput={results:searchCatalog(typeof args.query==='string'?args.query:message,{brand:typeof args.brand==='string'?args.brand:'',productName:typeof args.productName==='string'?args.productName:'',packSize:typeof args.packSize==='string'?args.packSize:'',limit:4})};
        externalResults=searchOutput.results;
        knownProducts=[...knownProducts,...searchOutput.results.map(item=>({id:item.id,name:item.name,brand:item.brand,unit:item.packSize,price:null,platform:'Local catalog',imageUrl:null,productUrl:null}))];
        functionResponseParts.push({functionResponse:{...(call.id?{id:call.id}:{}),name:'search_products',response:{offline:true,results:searchOutput.results.map(item=>({id:item.id,name:item.name,brand:item.brand,packSize:item.packSize,sourceProvider:'local-catalog',price:null,pricePending:false,availability:null,hasStoreLink:false}))}}});
      } else if (name === 'manage_preferences') {
        const prefResult = executePreferenceOperations(workingPrefs, args.operations);
        workingPrefs = prefResult.preferences;
        if (prefResult.appliedActions.length) {
          appliedPreferenceActions.push(...prefResult.appliedActions);
        }
        functionResponseParts.push({
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: 'manage_preferences',
            response: prefResult,
          },
        });
      } else {
        functionResponseParts.push({
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: name || 'unknown',
            response: { ok: false, error: `Unknown tool "${name}".` },
          },
        });
      }
    }

    contents.push(previousContent);
    contents.push({ role: 'user', parts: functionResponseParts });
  }

  let reply = (response?.text ?? '').trim();
  if (!reply) {
    if (cartAttempted && !cartChanged && cartErrors.length) {
      reply = cartErrors.join(' ');
    } else if (externalResults.length) {
      reply = formatProductSearchReply({ query: message }, { results: externalResults });
    } else {
      const emptyErr = new Error('Assistant returned an empty response. Please try again.');
      emptyErr.status = 502;
      throw emptyErr;
    }
  }

  return {
    reply,
    actions: appliedCartActions,
    cartAttempted,
    cartChanged,
    cartErrors,
    preferenceActions: appliedPreferenceActions,
    externalResults,
    pendingPriceBarcodes:[],
    offlineCatalog:true,
    model: GEMINI_MODEL,
  };
}


function localCartFallback(message, cartItems) {
  const text = String(message || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/\b(add|put|place|include|buy|get|need|want|order)\b/.test(text) || !/\b(cart|basket|shopping|buy|add|put|need|want|order)\b/.test(text)) return null;

  const numberWords = {one:1,a:1,an:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
  const parseQty = (context) => {
    const match = context.match(/\b(\d{1,2}|one|a|an|two|three|four|five|six|seven|eight|nine|ten)\b/i);
    if (!match) return 1;
    const token = match[1].toLowerCase();
    return Math.max(1, Math.min(20, Number(token) || numberWords[token] || 1));
  };
  const escapeRegExp = (value) => value.replace(/[.*+?^$()|[\]\\]/g, ch => '\\' + ch);
  const candidates = [];
  for (const p of PRODUCTS) {
    const phrases = [p.name, ...(Array.isArray(p.keywords) ? p.keywords : [])]
      .filter(v => typeof v === 'string' && v.trim().length >= 3)
      .map(v => v.toLowerCase().trim())
      .sort((a,b)=>b.length-a.length);
    for (const phrase of phrases) {
      const re = new RegExp('\\b' + escapeRegExp(phrase) + '\\b', 'i');
      const match = re.exec(text);
      if (match) {
        candidates.push({p,phrase,start:match.index,end:match.index+phrase.length,phraseLength:phrase.length});
        break;
      }
    }
  }
  candidates.sort((a,b)=>b.phraseLength-a.phraseLength || (a.p.is_common===b.p.is_common?0:(a.p.is_common?-1:1)) || (a.p.popularity_rank||99999)-(b.p.popularity_rank||99999));
  const chosen=[];
  for (const c of candidates) {
    if (chosen.some(x=>c.start < x.end && c.end > x.start)) continue;
    const context = text.slice(Math.max(0,c.start-45),c.start);
    let product=c.p;
    if (/\b(litre|liter|litres|liters|1\s*l|1000\s*ml)\b/i.test(context + ' ' + text.slice(c.end,c.end+18))) {
      const sameName=PRODUCTS.filter(x=>x.name.toLowerCase()===c.p.name.toLowerCase() && (String(x.unit).toLowerCase()==='l' || (String(x.unit).toLowerCase()==='ml' && Number(x.size)===1000)));
      if(sameName.length) product=sameName.find(x=>x.is_common)||sameName[0];
    } else {
      const sizeMatch=(context+' '+text.slice(c.end,c.end+14)).match(/\b(\d{2,4})\s*(g|kg|ml|l)\b/i);
      if(sizeMatch){
        const wantedUnit=sizeMatch[2].toLowerCase(), wantedSize=Number(sizeMatch[1]);
        const sameName=PRODUCTS.filter(x=>x.name.toLowerCase()===c.p.name.toLowerCase() && String(x.unit).toLowerCase()===wantedUnit && Number(x.size)===wantedSize);
        if(sameName.length) product=sameName.find(x=>x.is_common)||sameName[0];
      }
    }
    chosen.push({...c,p:product,qty:parseQty(context)});
  }
  if (!chosen.length) return null;
  const operations=chosen.map(x=>({type:'add',productId:x.p.id,quantity:x.qty}));
  const result=executeCartOperations(cartItems,operations);
  if(!result.changed) return null;
  const names=result.added.map(x=>x.name+' ×'+x.addedQty);
  return {
    reply:'Added to your cart: '+names.join(', ')+'.',
    actions:result.appliedActions,
    cartAttempted:true,
    cartChanged:true,
    cartErrors:result.errors,
    preferenceActions:[],
    externalResults:[],
    pendingPriceBarcodes:[],
    offlineCatalog:true,
    model:'local-cart-fallback'
  };
}

app.post('/api/assistant', async (req, res) => {');
  const candidates = [];
  for (const p of PRODUCTS) {
    const phrases = [p.name, ...(Array.isArray(p.keywords) ? p.keywords : [])]
      .filter(v => typeof v === 'string' && v.trim().length >= 3)
      .map(v => v.toLowerCase().trim())
      .sort((a,b)=>b.length-a.length);
    for (const phrase of phrases) {
      const re = new RegExp('(?:^|\\\\b)' + escapeRegExp(phrase) + '(?:\\\\b|$)', 'i');
      const match = re.exec(text);
      if (match) {
        const start = match.index + (match[0].startsWith(' ') ? 1 : 0);
        candidates.push({p,phrase,start,end:start+phrase.length,phraseLength:phrase.length});
        break;
      }
    }
  }
  candidates.sort((a,b)=>b.phraseLength-a.phraseLength || (a.p.is_common===b.p.is_common?0:(a.p.is_common?-1:1)) || (a.p.popularity_rank||99999)-(b.p.popularity_rank||99999));
  const chosen=[];
  for (const c of candidates) {
    if (chosen.some(x=>c.start < x.end && c.end > x.start)) continue;
    const context = text.slice(Math.max(0,c.start-35),c.start);
    let product=c.p;
    if (/\b(litre|liter|litres|liters|1\s*l|1000\s*ml)\b/.test(context + ' ' + text.slice(c.end,c.end+18))) {
      const sameName=PRODUCTS.filter(x=>x.name.toLowerCase()===c.p.name.toLowerCase() && (String(x.unit).toLowerCase()==='l' || (String(x.unit).toLowerCase()==='ml' && Number(x.size)===1000)));
      if(sameName.length) product=sameName.find(x=>x.is_common)||sameName[0];
    } else {
      const sizeMatch=(context+' '+text.slice(c.end,c.end+14)).match(/\b(\d{2,4})\s*(g|kg|ml|l)\b/i);
      if(sizeMatch){
        const wantedUnit=sizeMatch[2].toLowerCase(), wantedSize=Number(sizeMatch[1]);
        const sameName=PRODUCTS.filter(x=>x.name.toLowerCase()===c.p.name.toLowerCase() && String(x.unit).toLowerCase()===wantedUnit && Number(x.size)===wantedSize);
        if(sameName.length) product=sameName.find(x=>x.is_common)||sameName[0];
      }
    }
    chosen.push({...c,p:product,qty:parseQty(context)});
  }
  if (!chosen.length) return null;
  const operations=chosen.map(x=>({type:'add',productId:x.p.id,quantity:x.qty}));
  const result=executeCartOperations(cartItems,operations);
  if(!result.changed) return null;
  const names=result.added.map(x=>x.name+' ×'+x.addedQty);
  return {
    reply:'Added to your cart: '+names.join(', ')+'.',
    actions:result.appliedActions,
    cartAttempted:true,
    cartChanged:true,
    cartErrors:result.errors,
    preferenceActions:[],
    externalResults:[],
    pendingPriceBarcodes:[],
    offlineCatalog:true,
    model:'local-cart-fallback'
  };
}

app.post('/api/assistant', async (req, res) => {
  const rawMessage = req.body?.message;
  if (typeof rawMessage !== 'string' || !rawMessage.trim()) {
    return res.status(400).json({ error: 'Please enter a grocery request.' });
  }

  const message = rawMessage.trim().slice(0, 500);
  const cartItems = sanitizeCartInput(req.body?.cart);
  const preferences = sanitizePreferencesInput(req.body?.preferences);
  const preferenceNotes = typeof req.body?.preferenceNotes === 'string' ? req.body.preferenceNotes.trim().slice(0, 2000) : '';
  const visibleProducts = sanitizeVisibleProducts(req.body?.visibleProducts);
  const history = sanitizeHistory(req.body?.history);

  const ai = getGeminiClient();
  if (!ai) {
    const fallback = localCartFallback(message, cartItems);
    if (fallback) return res.json(fallback);
    return res.json({reply:'I’m temporarily unable to reach the AI, but your cart is safe. Try a simple request such as “add milk” again in a moment.',actions:[],cartAttempted:false,cartChanged:false,cartErrors:[],preferenceActions:[],externalResults:[],offlineCatalog:true,model:'temporary-unavailable'});
  }

  try {
    const result = await runAssistantTurn({
      ai,
      message,
      cartItems,
      preferences,
      preferenceNotes,
      visibleProducts,
      history,
    });
    return res.json(result);
  } catch (err) {
    const fallback = localCartFallback(message, cartItems);
    if (fallback) {
      console.warn('[Gemini fallback] Served cart update locally after AI failure.');
      return res.json(fallback);
    }
    const status = Number(err?.status ?? err?.code) || 500;
    const msg = err?.message || 'Unable to reach Gemini API.';
    console.error('[Gemini /api/assistant error]', status, msg.slice(0, 240));
    if (status === 400 || status === 403) {
      return res.status(status).json({
        error: 'Gemini API key is invalid or unauthorized. Please check Settings > Secrets.',
      });
    }
    if (status === 404) {
      return res.status(404).json({
        error: `Configured Gemini model (${GEMINI_MODEL}) was not found or is unavailable.`,
      });
    }
    if (status === 429) {
      return res.status(429).json({
        error: 'Gemini quota or rate limit reached. If your daily request quota is exhausted, wait for its reset; short retries will not restore it. Check the model quota in AI Studio Usage & Rate Limits.',
      });
    }
    console.error('[Gemini fallback] Request could not be completed:', status);
    return res.json({reply:'I’m having a temporary AI connection issue. Your cart has not been changed. Please try again shortly.',actions:[],cartAttempted:false,cartChanged:false,cartErrors:[],preferenceActions:[],externalResults:[],offlineCatalog:true,model:'temporary-unavailable'});
  }
});

function resolveAudioUploadMeta(file) {
  const baseMime = String(file?.mimetype || '')
    .toLowerCase()
    .split(';')[0]
    .trim();
  const mimeToExt = {
    'audio/webm': 'webm',
    'video/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mp4': 'mp4',
    'audio/x-m4a': 'm4a',
    'audio/m4a': 'm4a',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/flac': 'flac',
  };
  const origExt = path.extname(String(file?.originalname || '')).slice(1).toLowerCase();
  const ext =
    mimeToExt[baseMime] ||
    (ALLOWED_AUDIO_EXTENSIONS.has(origExt) ? origExt : 'webm');
  const mimeType = baseMime && baseMime !== 'application/octet-stream'
    ? baseMime
    : `audio/${ext === 'mp3' ? 'mpeg' : ext}`;
  return {
    filename: `recording.${ext}`,
    mimeType,
  };
}

export async function transcribeWithGroq({
  buffer,
  mimeType,
  originalname,
  apiKey,
  fetchFn = fetch,
}) {
  const { filename, mimeType: cleanMimeType } = resolveAudioUploadMeta({
    mimetype: mimeType,
    originalname,
  });
  const formData = new FormData();
  const audioBlob = new Blob([buffer], { type: cleanMimeType });
  formData.append('file', audioBlob, filename);
  formData.append('model', GROQ_WHISPER_MODEL);

  const response = await fetchFn(GROQ_TRANSCRIBE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: formData,
    signal: AbortSignal.timeout(30000),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const rawMsg =
      typeof payload?.error?.message === 'string'
        ? payload.error.message
        : typeof payload?.message === 'string'
          ? payload.message
          : '';
    const err = new Error(rawMsg || `Groq transcription failed (${response.status})`);
    err.status = response.status;
    throw err;
  }

  const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
  return { text, model: GROQ_WHISPER_MODEL };
}

app.post('/api/speech/transcribe', (req, res) => {
  audioUpload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError) {
        if (uploadErr.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            error: 'Recording is too large. Please keep voice requests under 10 MB.',
          });
        }
        return res.status(400).json({
          error: 'Invalid audio upload. Please record your voice and try again.',
        });
      }
      const status = Number(uploadErr?.status) || 400;
      return res.status(status).json({
        error: uploadErr?.message || 'Invalid audio file.',
      });
    }

    if (!req.file || !req.file.buffer || req.file.size < 44) {
      return res.status(400).json({
        error: 'Recording was empty. Please speak into your microphone and try again.',
      });
    }

    const groqApiKey = process.env.GROQ_API_KEY?.trim();
    if (!groqApiKey) {
      return res.status(500).json({
        error: 'GROQ_API_KEY is not configured on the server. Add it in Settings > Secrets.',
      });
    }

    try {
      const result = await transcribeWithGroq({
        buffer: req.file.buffer,
        mimeType: req.file.mimetype,
        originalname: req.file.originalname,
        apiKey: groqApiKey,
      });
      return res.json(result);
    } catch (err) {
      const status = Number(err?.status) || 502;
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        return res.status(504).json({
          error: 'Voice transcription timed out. Please try a shorter recording.',
        });
      }
      if (status === 401 || status === 403) {
        return res.status(502).json({
          error: 'Speech transcription API key is invalid or unauthorized. Please check GROQ_API_KEY in Settings > Secrets.',
        });
      }
      if (status === 429) {
        return res.status(429).json({
          error: 'Voice transcription rate limit reached. Please wait a moment and try again.',
        });
      }
      if (status >= 400 && status < 500) {
        return res.status(400).json({
          error: 'Could not process the recorded audio. Please speak clearly and try again.',
        });
      }
      return res.status(502).json({
        error: 'Unable to reach the speech transcription service. Please try again.',
      });
    }
  });
});

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

if (process.env.DISABLE_AUTO_LISTEN !== 'true') {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running at http://0.0.0.0:${PORT}`);
  });
}
