import { TTLCache, createRateLimiter } from './types.js';

const USER_AGENT = 'GroceryVoiceAssistant/1.0 (https://github.com/Zeozex/grocery-assistant)';
const OPEN_PRICES_URL = 'https://prices.openfoodfacts.org/api/v1/prices';
const REQUEST_TIMEOUT_MS = 2000;
const PRICE_CACHE_TTL_MS = 10 * 60 * 1000;

export class OpenPricesProvider {
  constructor() {
    this.name = 'openprices';
    this.label = 'Open Prices (crowdsourced, ODbL 1.0)';
    this.cache = new TTLCache(PRICE_CACHE_TTL_MS, 300);
    this.inFlight = new Map();
    this.schedule = createRateLimiter(100);
  }

  getCachedPrice(barcode) {
    const code = String(barcode || '').replace(/\D/g, '');
    if (!code) return undefined;
    return this.cache.get(`price:${code}`);
  }

  async fetchPriceOnce(code) {
    const params = new URLSearchParams({
      product_code: code,
      size: '5',
      order_by: '-date',
    });

    const res = await this.schedule(() =>
      fetch(`${OPEN_PRICES_URL}?${params.toString()}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    );
    return res;
  }

  async lookupPriceByBarcode(barcode) {
    const code = String(barcode || '').replace(/\D/g, '');
    if (!code) return null;

    const cacheKey = `price:${code}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;
    if (this.inFlight.has(cacheKey)) return this.inFlight.get(cacheKey);

    const task = (async () => {
      const today = new Date().toISOString().slice(0, 10);
      let res = null;

      // Maximum 1 retry on transient timeout/5xx error
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          res = await this.fetchPriceOnce(code);
          if (res.ok || (res.status >= 400 && res.status < 500)) break;
        } catch {
          res = null;
        }
      }

      if (!res || !res.ok) {
        return {
          amount: null,
          currency: null,
          type: 'unavailable',
          source: res ? `Open Prices lookup failed (HTTP ${res.status})` : 'Open Prices (request timed out or unreachable)',
          lastChecked: today,
          location: null,
        };
      }

      let data;
      try {
        data = await res.json();
      } catch {
        return {
          amount: null,
          currency: null,
          type: 'unavailable',
          source: 'Open Prices (invalid response)',
          lastChecked: today,
          location: null,
        };
      }

      const items = Array.isArray(data?.items) ? data.items : [];
      if (!items.length) {
        const miss = {
          amount: null,
          currency: null,
          type: 'unavailable',
          source: 'Open Prices (no crowdsourced price reported)',
          lastChecked: today,
          location: null,
        };
        this.cache.set(cacheKey, miss);
        return miss;
      }

      const inrItem = items.find((i) => i.currency === 'INR' && typeof i.price === 'number');
      const chosen = inrItem || items.find((i) => typeof i.price === 'number');
      if (!chosen) {
        const miss = {
          amount: null,
          currency: null,
          type: 'unavailable',
          source: 'Open Prices (no valid price value reported)',
          lastChecked: today,
          location: null,
        };
        this.cache.set(cacheKey, miss);
        return miss;
      }

      const loc =
        chosen.location?.osm_display_name ||
        chosen.location?.osm_name ||
        chosen.location?.osm_address_country ||
        null;

      const found = {
        amount: chosen.price,
        currency: chosen.currency || 'UNKNOWN',
        type: 'reported',
        source: this.label,
        lastChecked: chosen.date || (chosen.created ? String(chosen.created).slice(0, 10) : today),
        location: loc,
      };
      this.cache.set(cacheKey, found);
      return found;
    })();

    this.inFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }
}
