import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { PRODUCTS, PRODUCT_MAP } from './catalog.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const GEMINI_MODEL = 'gemini-4-hydrogen';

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
  for (const entry of rawCart) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const product = PRODUCT_MAP.get(id);
    if (!product) continue;
    const qty = Number.isInteger(entry.qty) ? Math.max(1, Math.min(20, entry.qty)) : 1;
    clean.push({
      id: product.id,
      name: product.name,
      unit: product.unit,
      price: product.price,
      qty,
      subtotal: product.price * qty,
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
    if (!PRODUCT_MAP.has(productId)) continue;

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
      valid.push({ type, productId, quantity });
    }
  }
  return valid;
}

const SYSTEM_INSTRUCTION = `You are Grocery Voice Assistant, a helpful Indian grocery shopping assistant.

STRICT RULES:
1. You MUST ONLY use products from the exact 16-item catalog below. Never invent new products, brands, pack sizes, discounts, stock status, or prices.
2. Never claim a real payment was processed or a real delivery was scheduled; checkout is simulated in the UI.
3. Understand English and common Indian grocery terms (e.g., doodh=milk, dahi=curd, chawal=rice, pyaaz=onion, aloo=potato, kela=banana, namak=salt, cheeni=sugar, dosai=dosa).
4. Return structured JSON with:
   - "reply": concise, friendly plain text (1-3 sentences, no markdown formatting or asterisks) suitable for chat and speech synthesis. Mention exact INR prices (₹) when helpful.
   - "actions": array of cart actions using ONLY valid catalog "productId" values:
     * {"type": "add", "productId": "...", "quantity": N} — adds N packs to existing quantity.
     * {"type": "set_qty", "productId": "...", "quantity": N} — sets exact quantity to N (1-20).
     * {"type": "remove", "productId": "..."} — removes that item from the cart.
     * {"type": "clear"} — empties the entire cart.
5. Handle per-item quantities accurately (e.g., "add 2 milk and 1 bread" -> add milk qty 2, add bread qty 1).
6. For questions ("what is the price of milk?", "what's in my cart?", "do you have paneer?"), return "actions": [] and answer accurately without modifying the cart. Do NOT confuse words like "price" with "rice".
7. If the user asks for an item NOT in the catalog (e.g., paneer, eggs, butter, coriander), do NOT add it; politely state it is not in this demo catalog and suggest available catalog items if relevant.
8. Serving-size scaling: If the user asks for ingredients for N people (e.g., "dosa ingredients for 4 people", "sambar for 6"), scale quantities sensibly based on the catalog pack sizes (e.g., 1 kg Dosa Batter serves about 4 people; 8 people -> 2 packs; Onion/Tomato 500 g serves ~4, scale up for larger groups; Salt 1 kg is 1 pack unless empty) and explain briefly in "reply".
9. Budget-based carts: If the user asks for a cart under/within a budget (e.g., "Make a grocery cart under 500 rupees"), curate practical catalog items whose exact sum (including any existing cart items you keep, or replacing/clearing only if requested) is strictly <= the stated budget. Double-check the INR arithmetic before replying and state the exact total.

CATALOG:
${buildCatalogPrompt()}`;

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reply: {
      type: Type.STRING,
      description: 'Concise plain-text reply in Indian English for the user.',
    },
    actions: {
      type: Type.ARRAY,
      description: 'Ordered list of cart operations to apply.',
      items: {
        type: Type.OBJECT,
        properties: {
          type: {
            type: Type.STRING,
            enum: ['add', 'remove', 'set_qty', 'clear'],
            description: 'Cart operation type.',
          },
          productId: {
            type: Type.STRING,
            description: 'Exact catalog product id (required for add, remove, set_qty).',
          },
          quantity: {
            type: Type.INTEGER,
            description: 'Positive integer 1-20 for add or set_qty.',
          },
        },
        required: ['type'],
      },
    },
  },
  required: ['reply', 'actions'],
};

async function callGeminiWithRetry(ai, params, maxRetries = 2) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await ai.models.generateContent(params);
    } catch (err) {
      lastError = err;
      const status = err?.status ?? err?.code;
      const retryable = status === 429 || status === 503 || status === 500;
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/products', (_req, res) => {
  res.json({ products: PRODUCTS });
});

app.post('/api/assistant', async (req, res) => {
  const rawMessage = req.body?.message;
  if (typeof rawMessage !== 'string' || !rawMessage.trim()) {
    return res.status(400).json({ error: 'Please enter a grocery request.' });
  }

  const message = rawMessage.trim().slice(0, 500);
  const cartItems = sanitizeCartInput(req.body?.cart);
  const history = sanitizeHistory(req.body?.history);

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(500).json({
      error: 'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets.',
    });
  }

  const cartTotal = cartItems.reduce((sum, item) => sum + item.subtotal, 0);
  const cartSummary = cartItems.length
    ? cartItems.map((i) => `${i.id}: ${i.name} x${i.qty} (₹${i.subtotal})`).join(', ')
    : 'Empty';

  const historyBlock = history.length
    ? history.map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.text}`).join('\n')
    : 'None';

  const userPrompt = [
    `Current cart (${cartItems.length} items, total ₹${cartTotal}): ${cartSummary}`,
    `Recent conversation:\n${historyBlock}`,
    `Latest user request: "${message}"`,
  ].join('\n\n');

  try {
    const response = await callGeminiWithRetry(ai, {
      model: GEMINI_MODEL,
      contents: userPrompt,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      return res.status(502).json({ error: 'Assistant returned an empty response. Please try again.' });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return res.status(502).json({ error: 'Assistant returned an invalid response format. Please try again.' });
    }

    const actions = validateActions(parsed.actions);
    const reply =
      typeof parsed.reply === 'string' && parsed.reply.trim()
        ? parsed.reply.trim()
        : 'Done! I updated your cart.';

    return res.json({ reply, actions, model: GEMINI_MODEL });
  } catch (err) {
    const status = Number(err?.status) || 500;
    const msg = err?.message || 'Unable to reach Gemini API.';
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
        error: 'Gemini API rate limit reached. Please wait a moment and try again.',
      });
    }
    return res.status(status >= 400 && status < 600 ? status : 500).json({
      error: `Assistant error: ${msg}`,
    });
  }
});

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running at http://0.0.0.0:${PORT}`);
});
