export class TTLCache {
  constructor(ttlMs = 5 * 60 * 1000, maxEntries = 200) {
    this.defaultTtlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
}

export function createRateLimiter(minIntervalMs = 100) {
  let lastRun = 0;
  let queue = Promise.resolve();

  return function schedule(fn) {
    const run = async () => {
      const wait = Math.max(0, lastRun + minIntervalMs - Date.now());
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, wait));
      }
      lastRun = Date.now();
      return fn();
    };
    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next;
  };
}

export function normalizeBrand(rawBrands) {
  if (!rawBrands) return 'Brand not listed';
  const parts = Array.isArray(rawBrands) ? rawBrands : String(rawBrands).split(',');
  const cleaned = parts
    .map((b) => String(b || '').trim().replace(/^[a-z]{2}:/i, '').replace(/\s+/g, ' '))
    .filter(Boolean);
  if (!cleaned.length) return 'Brand not listed';
  const unique = [...new Set(cleaned)];
  return unique.join(', ');
}

export function normalizePackSize(quantityStr, numericQty, unit) {
  const q = String(quantityStr || '').trim();
  const num = Number(numericQty);
  const u = String(unit || '').trim();
  if (Number.isFinite(num) && num > 0 && u) {
    return `${num} ${u}`;
  }
  if (q && !/^\d+$/.test(q)) {
    return q
      .replace(/(\d)(gm|g|kg|ml|ltr|litres?|liters?|l)\b/gi, '$1 $2')
      .replace(/\bgm\b/gi, 'g')
      .replace(/\b(ltr|litres?|liters?)\b/gi, 'l')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return 'Pack size not specified';
}

export function parsePackMetric(packStr) {
  const s = String(packStr || '')
    .toLowerCase()
    .replace(/\bgm\b/g, 'g')
    .replace(/\b(ltr|litres?|liters?)\b/g, 'l');
  const m = s.match(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l|pcs?|pieces?|pack|packs)\b/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === 'kg') return { base: val * 1000, kind: 'mass' };
  if (unit === 'g') return { base: val, kind: 'mass' };
  if (unit === 'l') return { base: val * 1000, kind: 'volume' };
  if (unit === 'ml') return { base: val, kind: 'volume' };
  return { base: val, kind: 'count' };
}

const KNOWN_BRANDS = [
  'amul',
  'nandini',
  'bisleri',
  'tata sampann',
  'tata salt',
  'tata tea',
  'tata',
  'id fresh',
  'brooke bond',
  'red label',
  'mother dairy',
  'aashirvaad',
  'fortune',
  'maggi',
  'britannia',
  'nestle',
  'haldiram',
  'parle',
  'mtr',
  'patanjali',
  'dabur',
  'cothas',
  'madhur',
  'modern',
  'nescafe',
  'bru',
  'cadbury',
  'kissan',
  'sunfeast',
  'epigamia',
  'yakult',
  'horlicks',
  'bournvita',
  'kellogg',
  'quaker',
  'saffola',
  'tropicana',
  'paper boat',
  'maaza',
  'frooti',
  'kinley',
  'aquafina',
  'bailey',
  'himalayan',
  'surf excel',
  'vim',
  'dettol',
  'milky mist',
  'govardhan',
  'gowardhan',
  'heritage',
  'akshayakalpa',
  'organic india',
];

const PACK_REGEX = /\b(\d+(?:\.\d+)?)\s*(kg|gms?|g|ml|ltr|litres?|liters?|l|pcs?|pieces?|packs?)\b/gi;
const GENERIC_CATEGORY_WORDS = new Set(['water', 'milk', 'butter', 'tea', 'coffee', 'oil', 'rice', 'dal', 'bread', 'curd', 'yogurt', 'salt', 'sugar', 'atta', 'flour']);

export function parseUserProductQuery(rawText) {
  const original = String(rawText || '').trim().slice(0, 140);
  if (!original) {
    return { query: '', brand: '', productName: '', packSize: '', searchTerms: '' };
  }

  if (/^\d{8,14}$/.test(original)) {
    return {
      query: original,
      brand: '',
      productName: '',
      packSize: '',
      searchTerms: original,
    };
  }

  let cleaned = original
    .replace(/^(?:please\s+)?(?:can you\s+)?(?:could you\s+)?(?:find|search(?:\s+for)?|look\s+up|show(?:\s+me)?|check(?:\s+the)?(?:\s+price(?:\s+of)?)?|what(?:'s|\s+is)\s+the\s+price(?:\s+of)?|price(?:\s+of)?|do\s+you\s+have|is\s+there(?:\s+any)?|get\s+info(?:\s+on)?)\s+/i, '')
    .replace(/[?!.]+$/g, '')
    .trim();

  const packMatches = [];
  cleaned = cleaned.replace(PACK_REGEX, (full, num, unit) => {
    const normUnit = unit.toLowerCase().replace(/^gms?$/, 'g').replace(/^(ltr|litres?|liters?)$/, 'l');
    packMatches.push(`${num} ${normUnit}`);
    return ' ';
  });

  const packSize = packMatches[0] || '';
  const searchTerms = cleaned.replace(/\s+/g, ' ').trim();
  const lowerTerms = searchTerms.toLowerCase();

  let detectedBrand = '';
  for (const b of KNOWN_BRANDS) {
    const escaped = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|\\s)${escaped}(\\s|$)`, 'i');
    if (re.test(lowerTerms)) {
      detectedBrand = b
        .split(' ')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      break;
    }
  }

  let productName = searchTerms;
  if (detectedBrand) {
    const escaped = detectedBrand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    productName = searchTerms
      .replace(new RegExp(`(^|\\s)${escaped}(\\s|$)`, 'i'), ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return {
    query: original,
    brand: detectedBrand,
    productName: productName || searchTerms,
    packSize,
    searchTerms: searchTerms || original,
  };
}

export function stripPackSizeFromText(text) {
  return String(text || '')
    .replace(PACK_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeSearchCacheKey({ query = '', brand = '', productName = '', packSize = '' }) {
  const normPack = parsePackMetric(packSize);
  const packPart = normPack ? `${normPack.kind}:${normPack.base}` : String(packSize || '').trim().toLowerCase();
  const textPart = stripPackSizeFromText([brand, productName].filter(Boolean).join(' ') || query)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
  const brandPart = String(brand || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${brandPart}|${textPart}|${packPart}`;
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

/**
 * Scores a candidate product using brand, product name, and pack size (never category alone).
 * Returns -1 when a requested brand is explicitly contradicted by a different brand.
 */
export function scoreProductMatch(criteria, candidate) {
  const reqBrand = String(criteria?.brand || '').trim();
  const reqName = String(criteria?.productName || '').trim();
  const reqPack = String(criteria?.packSize || '').trim();
  const fallbackQuery = String(criteria?.query || '').trim();

  if (fallbackQuery && /^\d{8,14}$/.test(fallbackQuery) && candidate.barcode === fallbackQuery) {
    return 120;
  }

  const candNameLower = String(candidate.name || '').toLowerCase();
  const candBrandLower = String(candidate.brand || '').toLowerCase();
  const hasExplicitBrand = candBrandLower && candBrandLower !== 'brand not listed';
  const combinedText = `${candNameLower} ${hasExplicitBrand ? candBrandLower : ''}`;

  let score = 0;

  if (reqBrand) {
    const brandTokens = tokenize(reqBrand);
    const brandInCandBrand = hasExplicitBrand && brandTokens.some((t) => candBrandLower.includes(t));
    const brandInCandName = brandTokens.some((t) => candNameLower.includes(t));

    if (brandInCandBrand) {
      score += 45;
    } else if (brandInCandName) {
      score += 35;
    } else {
      // Explicit brand mismatch: never silently substitute another brand
      return -1;
    }
  }

  const nameSource = reqName || fallbackQuery;
  const brandTokensSet = new Set(tokenize(reqBrand));
  const nameTokens = tokenize(nameSource).filter((t) => !brandTokensSet.has(t));
  const nonSizeTokens = nameTokens.filter(
    (t) => !/^\d+(kg|gms?|g|ml|ltr|l)?$/.test(t) && !/^(kg|gms?|g|ml|ltr|l)$/.test(t)
  );

  if (nonSizeTokens.length > 0) {
    let matched = 0;
    for (const tok of nonSizeTokens) {
      if (combinedText.includes(tok)) matched++;
    }
    if (matched === 0) {
      // Allow brand-matched products when the only remaining token is a generic category word (e.g., "Bisleri 1ltr" for "Bisleri water")
      const onlyGenericMissing = reqBrand && nonSizeTokens.every((t) => GENERIC_CATEGORY_WORDS.has(t));
      if (!onlyGenericMissing) return -1;
      score += 10;
    } else {
      if (!reqBrand && nonSizeTokens.length >= 2 && matched < nonSizeTokens.length) {
        // Require high relevance when brand wasn't isolated separately
        if (matched / nonSizeTokens.length < 0.6) return -1;
      }
      score += Math.round((matched / nonSizeTokens.length) * 45);
    }
  } else if (!reqBrand) {
    return -1;
  }

  if (reqPack) {
    const reqMetric = parsePackMetric(reqPack);
    const candMetric = parsePackMetric(candidate.packSize);
    if (reqMetric && candMetric && reqMetric.kind === candMetric.kind) {
      if (Math.abs(reqMetric.base - candMetric.base) < 0.01) {
        score += 20;
      } else {
        score -= 5;
      }
    }
  }

  if (candidate.countryTags?.includes('en:india')) {
    score += 5;
  }

  return score;
}
