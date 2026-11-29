import { TTLCache, normalizeSearchCacheKey, scoreProductMatch } from './types.js';

export class ProductSearchService {
  constructor() {
    this.productProviders = [];
    this.priceProviders = [];
    this.quickCommerceProvider = null;
    this.searchCache = new TTLCache(5 * 60 * 1000, 200);
    this.inFlightSearches = new Map();
  }

  registerProductProvider(provider) {
    if (provider?.name === 'quickcommerce') {
      this.quickCommerceProvider = provider;
    }
    this.productProviders.push(provider);
  }

  registerPriceProvider(provider) {
    this.priceProviders.push(provider);
  }

  attachCachedPrices(results) {
    const pendingBarcodes = [];
    if (!this.priceProviders.length) {
      for (const item of results) item.pricePending = false;
      return pendingBarcodes;
    }
    for (const item of results) {
      if (!item.barcode || item.price?.type !== 'unavailable') {
        item.pricePending = false;
        continue;
      }
      let resolved = null;
      for (const priceProvider of this.priceProviders) {
        if (typeof priceProvider.getCachedPrice === 'function') {
          const cached = priceProvider.getCachedPrice(item.barcode);
          if (cached !== undefined) {
            resolved = cached;
            if (cached.type !== 'unavailable') break;
          }
        }
      }
      if (resolved) {
        item.price = resolved;
        item.pricePending = false;
      } else {
        item.pricePending = pendingBarcodes.length < 3;
        if (item.pricePending && !pendingBarcodes.includes(item.barcode)) {
          pendingBarcodes.push(item.barcode);
        }
      }
    }
    return pendingBarcodes;
  }

  async enrichPrices(barcodes) {
    const unique = [...new Set(
      (Array.isArray(barcodes) ? barcodes : [])
        .map((b) => String(b || '').replace(/\D/g, ''))
        .filter((b) => /^\d{8,14}$/.test(b))
    )].slice(0, 5);

    if (!unique.length || !this.priceProviders.length) {
      return {};
    }

    const entries = await Promise.all(
      unique.map(async (barcode) => {
        let finalPrice = null;
        for (const priceProvider of this.priceProviders) {
          const priceInfo = await priceProvider.lookupPriceByBarcode(barcode);
          if (priceInfo) {
            finalPrice = priceInfo;
            if (priceInfo.type !== 'unavailable') break;
          }
        }
        return [barcode, finalPrice];
      })
    );

    const prices = {};
    for (const [barcode, info] of entries) {
      if (info) prices[barcode] = info;
    }
    return prices;
  }

  async runProductSearch(criteria, includeDemoFallback, limit, options = {}) {
    const activeProviders = this.productProviders.filter(
      (p) => includeDemoFallback || p.name !== 'demo-catalogue'
    );

    let quickCommerceStatus = null;

    const providerResponses = await Promise.all(
      activeProviders.map(async (provider) => {
        try {
          const raw = await provider.search({
            ...criteria,
            platform: options.platform,
            location: options.location,
          });
          if (provider.name === 'quickcommerce' && raw && !Array.isArray(raw)) {
            quickCommerceStatus = {
              configured: Boolean(raw.configured),
              platform: raw.platform,
              location: raw.location,
              error: raw.error || null,
            };
            return {
              provider: provider.name,
              items: Array.isArray(raw.items) ? raw.items : [],
              error: raw.error || null,
            };
          }
          return {
            provider: provider.name,
            items: Array.isArray(raw) ? raw : [],
            error: null,
          };
        } catch (err) {
          return { provider: provider.name, items: [], error: err?.message || 'Provider error' };
        }
      })
    );

    const scored = [];
    const seenIds = new Set();

    for (const resp of providerResponses) {
      for (const item of resp.items) {
        if (!item || seenIds.has(item.id)) continue;
        const matchScore = scoreProductMatch(criteria, item);
        if (matchScore < 0) continue;
        seenIds.add(item.id);
        scored.push({ ...item, matchScore });
      }
    }

    const providerRank = (item) => {
      if (item.sourceProvider === 'quickcommerce' && item.matchScore >= 35) return 0;
      if (item.sourceProvider === 'openfoodfacts' && item.matchScore >= 35) return 1;
      if (item.sourceProvider !== 'demo-catalogue') return 2;
      return 3;
    };

    scored.sort((a, b) => {
      const rankDiff = providerRank(a) - providerRank(b);
      if (rankDiff !== 0) return rankDiff;
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      return 0;
    });

    const topResults = scored.slice(0, Math.max(1, Math.min(10, limit)));
    return {
      results: topResults,
      quickCommerceStatus,
      providersQueried: providerResponses.map((r) => ({
        provider: r.provider,
        count: r.items.length,
        ...(r.error ? { error: r.error } : {}),
      })),
    };
  }

  async search({
    query = '',
    brand = '',
    productName = '',
    packSize = '',
    platform = '',
    location = null,
    includeDemoFallback = true,
    limit = 5,
    waitForPrices = false,
  }) {
    const t0 = performance.now();
    const criteria = {
      query: String(query || '').trim().slice(0, 120),
      brand: String(brand || '').trim().slice(0, 60),
      productName: String(productName || '').trim().slice(0, 80),
      packSize: String(packSize || '').trim().slice(0, 40),
    };

    if (!criteria.query && !criteria.brand && !criteria.productName) {
      return {
        results: [],
        pendingPriceBarcodes: [],
        providersQueried: [],
        quickCommerceStatus: null,
        attribution: 'Product data: QuickCommerceAPI & Open Food Facts',
        searchDurationMs: Math.round(performance.now() - t0),
      };
    }

    const clampedLimit = Math.max(1, Math.min(10, limit));
    const qcConfigured = this.quickCommerceProvider ? this.quickCommerceProvider.isConfigured() : false;
    const locKey = location && Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lon))
      ? `${Number(location.lat).toFixed(3)},${Number(location.lon).toFixed(3)}`
      : 'default';
    const platKey = String(platform || 'BlinkIt').toLowerCase();
    const cacheKey = `${normalizeSearchCacheKey(criteria)}|plat=${platKey}|loc=${locKey}|qc=${qcConfigured}|demo=${includeDemoFallback}|limit=${clampedLimit}`;

    let baseOutput = this.searchCache.get(cacheKey);
    const cacheHit = baseOutput !== undefined;

    if (!baseOutput) {
      if (this.inFlightSearches.has(cacheKey)) {
        baseOutput = await this.inFlightSearches.get(cacheKey);
      } else {
        const task = this.runProductSearch(criteria, includeDemoFallback, clampedLimit, {
          platform,
          location,
        });
        this.inFlightSearches.set(cacheKey, task);
        try {
          baseOutput = await task;
          const hasResults = baseOutput.results.length > 0;
          this.searchCache.set(cacheKey, baseOutput, hasResults ? 3 * 60 * 1000 : 45 * 1000);
        } finally {
          this.inFlightSearches.delete(cacheKey);
        }
      }
    }

    const results = baseOutput.results.map((item) => ({
      ...item,
      price: item.price ? { ...item.price } : item.price,
    }));

    const pendingPriceBarcodes = this.attachCachedPrices(results);

    if (waitForPrices && pendingPriceBarcodes.length && this.priceProviders.length) {
      const enriched = await this.enrichPrices(pendingPriceBarcodes);
      for (const item of results) {
        if (item.barcode && enriched[item.barcode]) {
          item.price = enriched[item.barcode];
          item.pricePending = false;
        }
      }
    }

    return {
      results,
      pendingPriceBarcodes: waitForPrices ? [] : pendingPriceBarcodes,
      providersQueried: baseOutput.providersQueried,
      quickCommerceStatus: baseOutput.quickCommerceStatus,
      attribution: 'Product data: QuickCommerceAPI, Open Food Facts & Open Prices',
      cacheHit,
      searchDurationMs: Math.round(performance.now() - t0),
    };
  }
}
