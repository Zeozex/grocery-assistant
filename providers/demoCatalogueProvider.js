import { PRODUCTS } from '../catalog.js';

export class DemoCatalogueProvider {
  constructor() {
    this.name = 'demo-catalogue';
    this.label = '16-item Demo Catalogue (fallback)';
  }

  async search({ query = '', brand = '', productName = '', packSize = '' }) {
    const terms = `${brand} ${productName} ${query}`.toLowerCase();
    const results = [];

    for (const p of PRODUCTS) {
      const haystack = `${p.name} ${p.brand} ${p.keywords.join(' ')}`.toLowerCase();
      const matched =
        p.keywords.some((k) => terms.includes(k)) ||
        terms
          .split(/\s+/)
          .filter((w) => w.length >= 3)
          .some((w) => haystack.includes(w));

      if (!matched) continue;

      results.push({
        id: `demo:${p.id}`,
        sourceProvider: this.name,
        barcode: null,
        name: p.name,
        brand: p.brand,
        packSize: p.unit,
        countryTags: ['en:india'],
        price: {
          amount: p.price,
          currency: 'INR',
          type: 'estimated',
          source: 'Demo catalogue (sample INR price)',
          lastChecked: null,
          location: null,
        },
        availability: {
          verified: false,
          status: 'unverified',
          note: 'Demo sample item; live store inventory is not connected.',
        },
      });
    }

    return results;
  }
}
