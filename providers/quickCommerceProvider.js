import {
  TTLCache,
  createRateLimiter,
  normalizeBrand,
  normalizePackSize,
} from './types.js';

const BASE_URL = 'https://api.quickcommerceapi.com';
const SUPPORTED_PLATFORMS_URL = `${BASE_URL}/v1/supported-platforms`;
const SEARCH_URL = `${BASE_URL}/v1/search`;
const REQUEST_TIMEOUT_MS = 4500;
const SEARCH_CACHE_TTL_MS = 3 * 60 * 1000;
const PLATFORMS_CACHE_TTL_MS = 60 * 60 * 1000;

export const DEFAULT_QUICKCOMMERCE_PLATFORM = 'BlinkIt';
export const DEFAULT_DELIVERY_LOCATION = {
  lat: 12.9021,
  lon: 77.6639,
  label: 'Bengaluru (12.9021, 77.6639)',
};

export const FALLBACK_SEARCH_PLATFORMS = [
  'BlinkIt',
  'Zepto',
  'Swiggy',
  'BigBasket',
  'DMart',
  'JioMart',
  'Minutes',
];

const PLATFORM_ALIASES = new Map([
  ['blinkit', 'BlinkIt'],
  ['blink it', 'BlinkIt'],
  ['zepto', 'Zepto'],
  ['swiggy', 'Swiggy'],
  ['swiggy instamart', 'Swiggy'],
  ['instamart', 'Swiggy'],
  ['bigbasket', 'BigBasket'],
  ['big basket', 'BigBasket'],
  ['dmart', 'DMart'],
  ['d-mart', 'DMart'],
  ['dmart ready', 'DMart'],
  ['jiomart', 'JioMart'],
  ['jio mart', 'JioMart'],
  ['minutes', 'Minutes'],
  ['flipkart minutes', 'Minutes'],
  ['amazon', 'Amazon'],
]);

export function normalizePlatformName(rawPlatform) {
  const key = String(rawPlatform || '').trim().toLowerCase();
  if (!key) return DEFAULT_QUICKCOMMERCE_PLATFORM;
  if (PLATFORM_ALIASES.has(key)) return PLATFORM_ALIASES.get(key);
  const direct = FALLBACK_SEARCH_PLATFORMS.find((p) => p.toLowerCase() === key);
  return direct || DEFAULT_QUICKCOMMERCE_PLATFORM;
}

export function detectPlatformFromQuery(text) {
  const lower = String(text || '').toLowerCase();
  for (const [alias, canonical] of PLATFORM_ALIASES.entries()) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b(?:on|from|at|via|in)?\\s*${escaped}\\b`, 'i').test(lower)) {
      return canonical;
    }
  }
  return null;
}

export function sanitizeDeliveryLocation(rawLoc) {
  const rawLat = Number(rawLoc?.lat);
  const rawLon = Number(rawLoc?.lon);
  if (
    Number.isFinite(rawLat) &&
    Number.isFinite(rawLon) &&
    rawLat >= -90 &&
    rawLat <= 90 &&
    rawLon >= -180 &&
    rawLon <= 180
  ) {
    const lat = Math.round(rawLat * 10000) / 10000;
    const lon = Math.round(rawLon * 10000) / 10000;
    const label =
      typeof rawLoc?.label === 'string' && rawLoc.label.trim()
        ? rawLoc.label.trim().slice(0, 80)
        : `${lat}, ${lon}`;
    return { lat, lon, label };
  }
  return { ...DEFAULT_DELIVERY_LOCATION };
}

export function sanitizeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function extractQuickCommerceProducts(payload) {
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload?.data?.products)) return payload.data.products;
  if (Array.isArray(payload?.data?.items)) return payload.data.items;
  if (Array.isArray(payload?.data?.results)) return payload.data.results;
  if (Array.isArray(payload?.products)) return payload.products;
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

export class QuickCommerceProvider {
  constructor() {
    this.name = 'quickcommerce';
    this.label = 'QuickCommerceAPI';
    this.searchCache = new TTLCache(SEARCH_CACHE_TTL_MS, 150);
    this.platformsCache = new TTLCache(PLATFORMS_CACHE_TTL_MS, 4);
    this.inFlight = new Map();
    this.schedule = createRateLimiter(150);
  }

  isConfigured() {
    return Boolean(process.env.QUICKCOMMERCE_API_KEY?.trim());
  }

  async getSupportedPlatforms() {
    const cached = this.platformsCache.get('platforms');
    if (cached) return cached;

    try {
      const res = await fetch(SUPPORTED_PLATFORMS_URL, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        return { search: FALLBACK_SEARCH_PLATFORMS, live: false };
      }
      const data = await res.json();
      const search = Array.isArray(data?.search) && data.search.length
        ? data.search
        : FALLBACK_SEARCH_PLATFORMS;
      const result = {
        search,
        all: Array.isArray(data?.platforms) ? data.platforms : search,
        countries: data?.countries || null,
        live: true,
      };
      this.platformsCache.set('platforms', result);
      return result;
    } catch {
      return { search: FALLBACK_SEARCH_PLATFORMS, live: false };
    }
  }

  mapProduct(raw, requestedPlatform, location) {
    if (!raw || typeof raw !== 'object') return null;

    const name = String(raw.name || raw.title || raw.product_name || '').trim();
    if (!name) return null;

    const platformName = String(
      raw.platform?.name ||
        (typeof raw.platform === 'string' ? raw.platform : '') ||
        requestedPlatform
    ).trim();

    const sla = typeof raw.platform?.sla === 'string'
      ? raw.platform.sla.trim()
      : typeof raw.sla === 'string'
        ? raw.sla.trim()
        : null;

    const rawId = String(
      raw.id || raw.product_id || raw.item_id || raw.prid || `${platformName}-${name}`
    )
      .trim()
      .slice(0, 80);

    const rawOffer = Number(
      raw.offer_price ?? raw.selling_price ?? raw.price ?? raw.discounted_price
    );
    const rawMrp = Number(raw.mrp ?? raw.max_retail_price);
    const amount = Number.isFinite(rawOffer) && rawOffer > 0
      ? rawOffer
      : Number.isFinite(rawMrp) && rawMrp > 0
        ? rawMrp
        : null;
    const mrp = Number.isFinite(rawMrp) && rawMrp > 0 ? rawMrp : null;
    const currency = typeof raw.currency === 'string' && raw.currency.trim()
      ? raw.currency.trim().toUpperCase()
      : 'INR';

    const today = new Date().toISOString().slice(0, 10);
    const price = amount !== null
      ? {
          amount,
          ...(mrp !== null && mrp !== amount ? { mrp } : {}),
          currency,
          type: 'live',
          source: `${platformName} via QuickCommerceAPI`,
          lastChecked: today,
          location: location.label,
        }
      : {
          amount: null,
          currency: null,
          type: 'unavailable',
          source: `${platformName} via QuickCommerceAPI (price not returned)`,
          lastChecked: today,
          location: location.label,
        };

    let availability;
    const explicitBool =
      typeof raw.in_stock === 'boolean'
        ? raw.in_stock
        : typeof raw.available === 'boolean'
          ? raw.available
          : typeof raw.is_available === 'boolean'
            ? raw.is_available
            : null;
    const inv = Number(raw.inventory ?? raw.stock ?? raw.available_quantity);

    if (explicitBool === true || (explicitBool === null && Number.isFinite(inv) && inv > 0)) {
      availability = {
        verified: true,
        status: 'in_stock',
        ...(Number.isFinite(inv) ? { inventory: inv } : {}),
        note: `In stock on ${platformName}${sla ? ` · ETA ${sla}` : ''}`,
      };
    } else if (explicitBool === false || (explicitBool === null && Number.isFinite(inv) && inv === 0)) {
      availability = {
        verified: true,
        status: 'out_of_stock',
        inventory: 0,
        note: `Out of stock on ${platformName}`,
      };
    } else {
      availability = {
        verified: false,
        status: 'unverified',
        note: `Availability not reported by ${platformName}`,
      };
    }

    const deeplinkCandidate =
      raw.deeplink ||
      (Array.isArray(raw.deeplinks) ? raw.deeplinks[0] : raw.deeplinks?.web || raw.deeplinks?.android) ||
      raw.url ||
      raw.product_url ||
      raw.link;

    const productUrl = sanitizeHttpUrl(deeplinkCandidate);

    const imageCandidate =
      (Array.isArray(raw.images)
        ? typeof raw.images[0] === 'string'
          ? raw.images[0]
          : raw.images[0]?.url || raw.images[0]?.src
        : null) ||
      raw.image_url ||
      raw.imageUrl ||
      (typeof raw.image === 'string' ? raw.image : raw.image?.url) ||
      raw.thumbnail ||
      raw.thumbnail_url ||
      raw.img ||
      null;
    const imageUrl = sanitizeHttpUrl(imageCandidate);

    return {
      id: `qc:${platformName.toLowerCase()}:${rawId}`,
      sourceProvider: this.name,
      barcode: typeof raw.barcode === 'string' ? raw.barcode.trim() : null,
      name,
      brand: normalizeBrand(raw.brand || raw.brand_name),
      packSize: normalizePackSize(
        raw.quantity || raw.pack_size || raw.unit || raw.weight || raw.size
      ),
      countryTags: ['en:india'],
      platform: {
        name: platformName,
        ...(sla ? { sla } : {}),
      },
      productUrl,
      imageUrl,
      price,
      pricePending: false,
      availability,
    };
  }

  async search({
    query = '',
    brand = '',
    productName = '',
    packSize = '',
    platform = DEFAULT_QUICKCOMMERCE_PLATFORM,
    location = DEFAULT_DELIVERY_LOCATION,
    fetchFn = fetch,
  }) {
    const apiKey = process.env.QUICKCOMMERCE_API_KEY?.trim();
    const chosenPlatform = normalizePlatformName(platform);
    const loc = sanitizeDeliveryLocation(location);

    if (!apiKey) {
      return {
        items: [],
        configured: false,
        platform: chosenPlatform,
        location: loc,
        error:
          'QUICKCOMMERCE_API_KEY is not configured on the server. Add it in Settings > Secrets (or .env) for live quick-commerce prices and availability.',
      };
    }

    const q =
      [brand, productName, packSize].filter(Boolean).join(' ').trim() ||
      String(query || '').trim();
    if (!q) {
      return {
        items: [],
        configured: true,
        platform: chosenPlatform,
        location: loc,
        error: null,
      };
    }

    const normalizedQ = q.toLowerCase().replace(/\s+/g, ' ').trim();
    const cacheKey = `qc:${chosenPlatform}:${loc.lat.toFixed(3)},${loc.lon.toFixed(3)}:${normalizedQ}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached !== undefined) {
      return { ...cached, cacheHit: true };
    }
    if (this.inFlight.has(cacheKey)) {
      return this.inFlight.get(cacheKey);
    }

    const task = (async () => {
      const params = new URLSearchParams({
        q,
        lat: String(loc.lat),
        lon: String(loc.lon),
        platform: chosenPlatform,
      });
      const url = `${SEARCH_URL}?${params.toString()}`;

      let res = null;
      let lastErr = null;
      // Maximum 1 retry ONLY on transient network/5xx failure (never retry 401/402/429 to conserve credits)
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          res = await this.schedule(() =>
            fetchFn(url, {
              method: 'GET',
              headers: {
                'X-API-Key': apiKey,
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
          );
          if (res.ok || (res.status >= 400 && res.status < 500)) break;
        } catch (err) {
          lastErr = err;
          res = null;
        }
      }

      if (!res) {
        return {
          items: [],
          configured: true,
          platform: chosenPlatform,
          location: loc,
          error:
            lastErr?.name === 'TimeoutError'
              ? `QuickCommerceAPI timed out on ${chosenPlatform}.`
              : `Could not reach QuickCommerceAPI for ${chosenPlatform}.`,
        };
      }

      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        const apiDetail =
          typeof payload?.detail === 'string'
            ? payload.detail
            : typeof payload?.message === 'string'
              ? payload.message
              : '';
        let errorMsg;
        if (res.status === 401 || res.status === 403) {
          errorMsg = 'QUICKCOMMERCE_API_KEY is invalid or unauthorized. Please check Settings > Secrets.';
        } else if (res.status === 402 || res.status === 429) {
          errorMsg = `QuickCommerceAPI credit or rate limit reached (${apiDetail || `HTTP ${res.status}`}).`;
        } else {
          errorMsg = `QuickCommerceAPI error on ${chosenPlatform} (HTTP ${res.status}${apiDetail ? `: ${apiDetail}` : ''}).`;
        }
        return {
          items: [],
          configured: true,
          platform: chosenPlatform,
          location: loc,
          error: errorMsg,
        };
      }

      const rawList = extractQuickCommerceProducts(payload);
      const items = rawList
        .map((item) => this.mapProduct(item, chosenPlatform, loc))
        .filter(Boolean);

      const output = {
        items,
        configured: true,
        platform: chosenPlatform,
        location: loc,
        error: null,
        cacheHit: false,
      };
      this.searchCache.set(cacheKey, output);
      return output;
    })();

    this.inFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }
}
