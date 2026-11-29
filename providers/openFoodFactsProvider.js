import {
  TTLCache,
  createRateLimiter,
  normalizeBrand,
  normalizePackSize,
  stripPackSizeFromText,
} from './types.js';

const USER_AGENT = 'GroceryVoiceAssistant/1.0 (https://github.com/Zeozex/grocery-assistant)';
const SEARCH_LICIOUS_URL = 'https://search.openfoodfacts.org/search';
const CGI_SEARCH_URL = 'https://world.openfoodfacts.org/cgi/search.pl';
const PRODUCT_V2_URL = 'https://world.openfoodfacts.org/api/v2/product';
const REQUEST_TIMEOUT_MS = 2500;
const POSITIVE_CACHE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 60 * 1000;

export class OpenFoodFactsProvider {
  constructor() {
    this.name = 'openfoodfacts';
    this.label = 'Open Food Facts (ODbL 1.0)';
    this.cache = new TTLCache(POSITIVE_CACHE_TTL_MS, 300);
    this.inFlight = new Map();
    this.schedule = createRateLimiter(100);
  }

  mapProduct(raw) {
    const code = String(raw?.code || '').trim();
    const name = String(raw?.product_name || raw?.product_name_en || '').trim();
    if (!code || !name) return null;

    const today = new Date().toISOString().slice(0, 10);
    return {
      id: `off:${code}`,
      sourceProvider: this.name,
      barcode: code,
      name,
      brand: normalizeBrand(raw.brands),
      packSize: normalizePackSize(raw.quantity, raw.product_quantity, raw.product_quantity_unit),
      countryTags: Array.isArray(raw.countries_tags) ? raw.countries_tags : [],
      price: {
        amount: null,
        currency: null,
        type: 'unavailable',
        source: 'Open Food Facts (does not provide price data)',
        lastChecked: today,
        location: null,
      },
      availability: {
        verified: false,
        status: 'unverified',
        note: 'Availability not verified (Open Food Facts does not track live store stock).',
      },
    };
  }

  async lookupBarcode(barcode) {
    const code = String(barcode || '').replace(/\D/g, '');
    if (!code) return [];

    const cacheKey = `barcode:${code}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;
    if (this.inFlight.has(cacheKey)) return this.inFlight.get(cacheKey);

    const task = (async () => {
      const url = `${PRODUCT_V2_URL}/${encodeURIComponent(code)}.json?fields=code,product_name,product_name_en,brands,quantity,product_quantity,product_quantity_unit,countries_tags`;
      let data = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          data = await this.schedule(async () => {
            const res = await fetch(url, {
              headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
            if (!res.ok) {
              if (res.status >= 500 && attempt === 0) throw new Error(`HTTP ${res.status}`);
              return null;
            }
            return res.json();
          });
          break;
        } catch {
          if (attempt === 1) data = null;
        }
      }

      const mapped = data?.status === 1 && data?.product ? this.mapProduct(data.product) : null;
      const list = mapped ? [mapped] : [];
      this.cache.set(cacheKey, list, list.length ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS);
      return list;
    })();

    this.inFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  async searchViaSearchALicious(searchText, pageSize = 10) {
    const params = new URLSearchParams({
      q: searchText,
      page_size: String(pageSize),
      fields: 'code,product_name,product_name_en,brands,quantity,product_quantity,product_quantity_unit,countries_tags',
    });
    const res = await this.schedule(() =>
      fetch(`${SEARCH_LICIOUS_URL}?${params.toString()}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    );
    if (!res.ok) {
      throw new Error(`OFF Search-a-licious HTTP ${res.status}`);
    }
    const data = await res.json();
    const hits = Array.isArray(data?.hits) ? data.hits : [];
    return hits.map((h) => this.mapProduct(h)).filter(Boolean);
  }

  async searchViaCgi(searchText, pageSize = 8) {
    const params = new URLSearchParams({
      search_terms: searchText,
      search_simple: '1',
      action: 'process',
      json: '1',
      page_size: String(pageSize),
      fields: 'code,product_name,product_name_en,brands,quantity,product_quantity,product_quantity_unit,countries_tags',
    });
    const res = await this.schedule(() =>
      fetch(`${CGI_SEARCH_URL}?${params.toString()}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    );
    if (!res.ok) {
      throw new Error(`OFF CGI search HTTP ${res.status}`);
    }
    const data = await res.json();
    const items = Array.isArray(data?.products) ? data.products : [];
    return items.map((p) => this.mapProduct(p)).filter(Boolean);
  }

  async search({ query = '', brand = '', productName = '' }) {
    const rawCandidate = [brand, productName].filter(Boolean).join(' ').trim() || String(query || '').trim();
    if (!rawCandidate) return [];

    if (/^\d{8,14}$/.test(rawCandidate)) {
      return this.lookupBarcode(rawCandidate);
    }

    // Strip pack size (e.g. "100g") from OFF text query so Search-a-licious finds matching products;
    // scoreProductMatch handles exact pack-size ranking afterwards.
    const cleanTerms = stripPackSizeFromText(rawCandidate) || rawCandidate;
    const normalizedKey = cleanTerms
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .join(' ');
    if (!normalizedKey) return [];

    const cacheKey = `q:${normalizedKey}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;
    if (this.inFlight.has(cacheKey)) return this.inFlight.get(cacheKey);

    const task = (async () => {
      let results = [];
      let primaryFailed = false;

      try {
        results = await this.searchViaSearchALicious(cleanTerms, 10);
      } catch {
        primaryFailed = true;
      }

      // Maximum of 1 retry/fallback only when primary Search-a-licious fails or errors
      if (primaryFailed) {
        try {
          results = await this.searchViaCgi(cleanTerms, 8);
        } catch {
          results = [];
        }
      }

      this.cache.set(
        cacheKey,
        results,
        results.length ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS
      );
      return results;
    })();

    this.inFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }
}
