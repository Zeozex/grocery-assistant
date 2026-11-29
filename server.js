import express from 'express';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { PRODUCTS, PRODUCT_MAP } from './catalog.js';
import { ProductSearchService } from './providers/productSearchService.js';
import { OpenFoodFactsProvider } from './providers/openFoodFactsProvider.js';
import { DemoCatalogueProvider } from './providers/demoCatalogueProvider.js';
import {
  QuickCommerceProvider,
  detectPlatformFromQuery,
  normalizePlatformName,
  sanitizeDeliveryLocation,
  sanitizeHttpUrl,
  FALLBACK_SEARCH_PLATFORMS,
} from './providers/quickCommerceProvider.js';
import { parseUserProductQuery } from './providers/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const GEMINI_MODEL = 'gemini-4-hydrogen';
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

const quickCommerceProvider = new QuickCommerceProvider();
const productSearchService = new ProductSearchService();
productSearchService.registerProductProvider(quickCommerceProvider);
productSearchService.registerProductProvider(new OpenFoodFactsProvider());
productSearchService.registerProductProvider(new DemoCatalogueProvider());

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
  return PRODUCTS.map(
    (p) => `- id: "${p.id}" | ${p.name} (${p.brand}) | unit: ${p.unit} | price: ₹${p.price} | terms: ${p.keywords.join(', ')}`
  ).join('\n');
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
        name: product.name,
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

function buildStoreSearchUrl(platform, query) {
  if (isRestrictedShoppingItem(query)) return null;
  const q = encodeURIComponent(String(query || '').trim());
  const store = String(platform || '').toLowerCase();
  if (store.includes('amazon')) return `https://www.amazon.in/s?k=${q}`;
  if (store.includes('blink')) return `https://blinkit.com/s/?q=${q}`;
  if (store.includes('zepto')) return `https://www.zepto.com/search?query=${q}`;
  if (store.includes('bigbasket')) return `https://www.bigbasket.com/ps/?q=${q}`;
  if (store.includes('jiomart')) return `https://www.jiomart.com/search/${q}`;
  if (store.includes('flipkart')) return `https://www.flipkart.com/search?q=${q}`;
  return null;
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
        const productUrl = sanitizeHttpUrl(op.productUrl) || buildStoreSearchUrl(platform, `${brand} ${name} ${unit}`.trim());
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

const SYSTEM_INSTRUCTION = `You are Grocery Voice Assistant, a capable voice-first shopping assistant for India. Help with groceries, household essentials, personal care, stationery, pet supplies, and other everyday products when supported by search or when the user adds a custom list item.

CORE CONVERSATION & TOOL RULES:
1. Respond naturally and concisely in plain text (1-3 sentences, no markdown formatting or asterisks) suitable for chat and speech synthesis. Mention exact INR prices (₹) when relevant.
2. Call update_cart only when the user explicitly asks to add, remove, change quantity, or clear items. A request to find, compare, or recommend does not itself change the cart.
3. For greetings ("Hello"), general questions ("What is the price of milk?", "What's in my cart?"), or open requests without an explicit cart command (such as "Give me a bottle of milk"), do NOT modify the cart and NEVER claim the cart was updated.
   - For "Give me a bottle of milk", you may either suggest Nandini Toned Milk (500 ml, ₹27) from the demo catalog or call search_products to show milk bottle options and ask if they would like to add one to the cart.
   - For questions about items in the 16-item catalog (like milk, rice, atta, oil, dosa batter), answer directly with the catalog price without calling update_cart.
   - For questions about items NOT in the 16-item catalog (like cheese, butter, biscuits, paneer, or specific brands/stores), call search_products and answer strictly from the returned results.
4. When you call update_cart, inspect the returned tool result carefully:
   - Use exact IDs from visible search results or the fallback catalog when available.
   - If the user explicitly asks to add an item and no API result matches, you may add a custom named item with brand/unit/store if known and price=null. Never invent a price, pack size, stock status, or product URL.
   - If changed is false or ok is false (for example, cart is already empty, item is not in cart, or item is unavailable), report the exact failure reason clearly and NEVER say the cart was updated.
   - If changed is true, confirm the exact item(s), quantity, INR price(s), and updated cart total from the tool result.
5. Search result products are not added automatically. If the user explicitly asks to add a specific product, add the exact API result; if none exists, add a custom unpriced list item rather than refusing. The user can also add any item manually in the cart.
6. Never invent products, brands, pack sizes, prices, stock availability, or real orders/payments.
7. Understand English and common Indian grocery terms (doodh=milk, dahi=curd, chawal=rice, pyaaz=onion, aloo=potato, kela=banana, namak=salt, cheeni=sugar, dosai=dosa).
8. Serving-size scaling & budget carts:
   - For "ingredients for N people", scale known pack sizes sensibly and state assumptions.
   - For "cart under N rupees", calculate using known exact prices only. If any kept item is unpriced, say the total cannot be guaranteed under budget until its price is supplied; never treat an unpriced item as ₹0.
9. Respect the user's saved shopping guidance and Preferences List as context, not cart instructions. Preferences never auto-add products. Ask a concise follow-up only when a missing detail is essential; otherwise make sensible, clearly stated assumptions and let the user edit.
10. The cart is a planning list, not checkout. Never claim an order, payment, delivery, or retailer cart has been placed. Product/store links open the retailer separately.
11. If asked for Amazon or another retailer not connected to a live API, do not claim live catalog/price/stock access. You may create a custom list item and provide a retailer search link.
12. Do not search for or add restricted or dangerous product categories; keep shopping assistance to ordinary, age-appropriate consumer goods.

CATALOG (16-ITEM DEMO FALLBACK):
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
              platform: { type: Type.STRING, description: 'Store or list name, e.g. Blinkit, Amazon India, or My shopping list.' },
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
      'Search the configured QuickCommerceAPI store/platform and Open Food Facts, with a clearly labeled demo fallback. Search any consumer product category when possible; report only returned data and clearly mark unavailable prices/stock.',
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
          description: 'Optional single store platform (BlinkIt, Zepto, Swiggy, BigBasket, DMart, JioMart, Minutes).',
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

function stripPlatformPhrase(text) {
  return String(text || '')
    .replace(/\b(?:on|from|at|via|in)\s+(?:blink\s*it|zepto|swiggy(?:\s+instamart)?|instamart|big\s*basket|d-?mart(?:\s+ready)?|jio\s*mart|flipkart\s+minutes|minutes|amazon)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatProductSearchReply(criteria, searchOutput) {
  const results = Array.isArray(searchOutput?.results) ? searchOutput.results : [];
  const qcStatus = searchOutput?.quickCommerceStatus;
  const labelQuery =
    [criteria?.brand, criteria?.productName, criteria?.packSize].filter(Boolean).join(' ').trim() ||
    criteria?.query ||
    'your request';

  const qcNote =
    qcStatus && !qcStatus.configured
      ? ' Live quick-commerce prices require QUICKCOMMERCE_API_KEY on the server.'
      : qcStatus?.error && !results.some((r) => r.sourceProvider === 'quickcommerce')
        ? ` (${qcStatus.error})`
        : '';

  if (!results.length) {
    return `No matching product was found for "${labelQuery}"${qcStatus?.platform ? ` on ${qcStatus.platform}` : ''}.${qcNote} Try a simpler product name or verify the brand and pack size.`;
  }

  const top = results[0];
  const moreCount = results.length - 1;
  let priceDesc;
  if (top.price?.type === 'live' && typeof top.price.amount === 'number') {
    const cur = top.price.currency === 'INR' ? '₹' : `${top.price.currency || ''} `;
    priceDesc = `live price ${cur}${top.price.amount}${top.price.mrp ? ` (MRP ${cur}${top.price.mrp})` : ''}`;
  } else if (top.price?.type === 'reported' && typeof top.price.amount === 'number') {
    const cur = top.price.currency === 'INR' ? '₹' : `${top.price.currency || ''} `;
    priceDesc = `reported price ${cur}${top.price.amount} (reported source, checked ${top.price.lastChecked || 'recently'})`;
  } else if (top.price?.type === 'estimated' && typeof top.price.amount === 'number') {
    priceDesc = `sample demo price ₹${top.price.amount}`;
  } else if (top.pricePending) {
    priceDesc = 'checking price data in the background';
  } else {
    priceDesc = 'price unavailable';
  }

  const sourceNote =
    top.sourceProvider === 'quickcommerce'
      ? `${top.platform?.name || qcStatus?.platform || 'QuickCommerce'} via QuickCommerceAPI`
      : top.sourceProvider === 'demo-catalogue'
        ? 'Demo catalogue fallback'
        : 'Open Food Facts';

  const stockNote = top.availability?.verified
    ? top.availability.note
    : 'Live store availability is unverified';

  const moreNote = moreCount > 0 ? ` Showing ${results.length} matches below—tap "+ Add to cart" on a specific item to add it.` : ' Tap "+ Add to cart" below to confirm adding it.';
  return `Top match from ${sourceNote}: ${top.name} (${top.brand}, ${top.packSize}) — ${priceDesc}. ${stockNote}.${moreNote}${top.sourceProvider !== 'quickcommerce' ? qcNote : ''}`;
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

app.get('/api/config/status', async (_req, res) => {
  const platforms = await quickCommerceProvider.getSupportedPlatforms();
  res.json({
    ok: true,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    groqConfigured: Boolean(process.env.GROQ_API_KEY?.trim()),
    quickCommerceConfigured: quickCommerceProvider.isConfigured(),
    supportedPlatforms: platforms.search || FALLBACK_SEARCH_PLATFORMS,
  });
});

app.get('/api/products', (_req, res) => {
  res.json({ products: PRODUCTS });
});

app.get('/api/products/blinkit', async (req, res) => {
  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const query = rawQuery || 'grocery';
  const location = sanitizeDeliveryLocation({
    lat: req.query.lat,
    lon: req.query.lon,
    label: req.query.locationLabel,
  });
  const rawLimit = Number(req.query.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.round(rawLimit))) : 12;

  try {
    const result = await quickCommerceProvider.search({
      query,
      platform: 'BlinkIt',
      location,
    });
    if (!result.configured) {
      return res.status(503).json({
        ok: false,
        configured: false,
        platform: 'BlinkIt',
        location: result.location,
        query,
        products: [],
        error: result.error || 'QUICKCOMMERCE_API_KEY is not configured on the server.',
      });
    }
    if (result.error) {
      return res.status(502).json({
        ok: false,
        configured: true,
        platform: 'BlinkIt',
        location: result.location,
        query,
        products: [],
        error: result.error,
      });
    }
    return res.json({
      ok: true,
      configured: true,
      platform: 'BlinkIt',
      location: result.location,
      query,
      products: (Array.isArray(result.items) ? result.items : []).slice(0, limit),
      cacheHit: Boolean(result.cacheHit),
      attribution: 'Live product data from BlinkIt via QuickCommerceAPI',
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      configured: quickCommerceProvider.isConfigured(),
      platform: 'BlinkIt',
      location,
      query,
      products: [],
      error: `Failed to fetch Blinkit products: ${err?.message || 'Unknown error'}`,
    });
  }
});

app.get('/api/products/platforms', async (_req, res) => {
  const platforms = await quickCommerceProvider.getSupportedPlatforms();
  res.json(platforms);
});

app.get('/api/products/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const brand = typeof req.query.brand === 'string' ? req.query.brand.trim() : '';
  const productName = typeof req.query.productName === 'string' ? req.query.productName.trim() : '';
  const packSize = typeof req.query.packSize === 'string' ? req.query.packSize.trim() : '';
  const platform = normalizePlatformName(req.query.platform || detectPlatformFromQuery(q));
  const location = sanitizeDeliveryLocation({
    lat: req.query.lat,
    lon: req.query.lon,
    label: req.query.locationLabel,
  });
  const includeDemoFallback = req.query.includeDemo !== 'false';
  const waitForPrices = req.query.waitForPrices === 'true';
  const rawLimit = Number(req.query.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(10, Math.round(rawLimit))) : 5;

  if (!q && !brand && !productName) {
    return res.status(400).json({ error: 'Provide at least q, brand, or productName to search.' });
  }

  const parsed = q ? parseUserProductQuery(stripPlatformPhrase(q)) : { brand: '', productName: '', packSize: '' };
  const resolvedBrand = brand || parsed.brand;
  const resolvedProductName = productName || parsed.productName;
  const resolvedPackSize = packSize || parsed.packSize;

  try {
    const searchResult = await productSearchService.search({
      query: q,
      brand: resolvedBrand,
      productName: resolvedProductName,
      packSize: resolvedPackSize,
      platform,
      location,
      includeDemoFallback,
      limit,
      waitForPrices,
    });
    return res.json({
      query: { q, brand: resolvedBrand, productName: resolvedProductName, packSize: resolvedPackSize, platform, location },
      ...searchResult,
    });
  } catch (err) {
    return res.status(502).json({ error: `Product search failed: ${err?.message || 'Unknown error'}` });
  }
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
  requestedPlatform = 'BlinkIt',
  deliveryLocation = sanitizeDeliveryLocation(null),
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
    `[Context] Delivery location: ${deliveryLocation.label} | Preferred quick-commerce platform: ${requestedPlatform}`,
    `Current cart (${cartItems.length} items, ${cartTotalLabel}): ${cartSummary}`,
    `Current kitchen preferences (${preferences.length}):\n${prefsSummary}`,
    `Additional shopping guidance: ${String(preferenceNotes || '').trim().slice(0, 2000) || 'None'}`,
    `Currently displayed Blinkit products (${visibleProducts.length}):\n${visibleSummary}`,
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
  let quickCommerceStatus = null;
  let attribution = null;
  let searchDurationMs = null;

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
        const searchText = [args.query, args.brand, args.productName, args.packSize].filter(Boolean).join(' ');
        if (isRestrictedShoppingItem(searchText)) {
          functionResponseParts.push({ functionResponse: { ...(call.id ? { id: call.id } : {}), name: 'search_products', response: { ok: false, error: 'I can help with ordinary everyday shopping items, but not restricted or dangerous products.' } } });
          continue;
        }
        const searchPlatform = normalizePlatformName(args.platform || requestedPlatform);
        const searchOutput = await productSearchService.search({
          query: typeof args.query === 'string' ? args.query : message,
          brand: typeof args.brand === 'string' ? args.brand : '',
          productName: typeof args.productName === 'string' ? args.productName : '',
          packSize: typeof args.packSize === 'string' ? args.packSize : '',
          platform: searchPlatform,
          location: deliveryLocation,
          includeDemoFallback: true,
          limit: 4,
          waitForPrices: false,
        });
        externalResults = searchOutput.results;
        knownProducts = [
          ...knownProducts,
          ...searchOutput.results.map((item) => ({
            id: item.id,
            name: item.name,
            brand: item.brand,
            unit: item.packSize,
            price: item.price?.amount ?? null,
            platform: item.platform?.name || '',
            imageUrl: item.imageUrl || null,
            productUrl: item.productUrl || null,
          })),
        ];
        pendingPriceBarcodes = searchOutput.pendingPriceBarcodes;
        quickCommerceStatus = searchOutput.quickCommerceStatus;
        attribution = searchOutput.attribution;
        searchDurationMs = searchOutput.searchDurationMs;

        functionResponseParts.push({
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: 'search_products',
            response: {
              quickCommerceStatus,
              attribution,
              results: searchOutput.results.map((item) => ({
                id: item.id,
                name: item.name,
                brand: item.brand,
                packSize: item.packSize,
                sourceProvider: item.sourceProvider,
                platform: item.platform?.name || null,
                sla: item.platform?.sla || null,
                price: item.price,
                pricePending: Boolean(item.pricePending),
                availability: item.availability,
                hasStoreLink: Boolean(item.productUrl),
              })),
            },
          },
        });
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
      reply = formatProductSearchReply({ query: message }, { results: externalResults, quickCommerceStatus });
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
    pendingPriceBarcodes,
    ...(quickCommerceStatus ? { quickCommerceStatus } : {}),
    ...(attribution ? { attribution } : {}),
    ...(searchDurationMs !== null ? { searchDurationMs } : {}),
    model: GEMINI_MODEL,
  };
}

app.post('/api/assistant', async (req, res) => {
  const rawMessage = req.body?.message;
  if (typeof rawMessage !== 'string' || !rawMessage.trim()) {
    return res.status(400).json({ error: 'Please enter a grocery request.' });
  }

  const message = rawMessage.trim().slice(0, 500);
  const requestedPlatform = normalizePlatformName(
    detectPlatformFromQuery(message) || req.body?.platform
  );
  const deliveryLocation = sanitizeDeliveryLocation(req.body?.location);
  const cartItems = sanitizeCartInput(req.body?.cart);
  const preferences = sanitizePreferencesInput(req.body?.preferences);
  const preferenceNotes = typeof req.body?.preferenceNotes === 'string' ? req.body.preferenceNotes.trim().slice(0, 2000) : '';
  const visibleProducts = sanitizeVisibleProducts(req.body?.visibleProducts);
  const history = sanitizeHistory(req.body?.history);

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(500).json({
      error: 'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets (or .env).',
    });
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
      requestedPlatform,
      deliveryLocation,
    });
    return res.json(result);
  } catch (err) {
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
    return res.status(status >= 400 && status < 600 ? status : 500).json({
      error: `Assistant error: ${msg}`,
    });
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
