import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const rawProducts = JSON.parse(fs.readFileSync(path.join(root, 'data', 'products.json'), 'utf8'));
export const CATEGORIES = JSON.parse(fs.readFileSync(path.join(root, 'data', 'categories.json'), 'utf8'));

export const PRODUCTS = rawProducts.map((p) => ({
  ...p,
  unit: [p.size, p.unit].filter(Boolean).join(' ').trim() || '1 unit',
  packSize: [p.size, p.unit].filter(Boolean).join(' ').trim() || '1 unit',
  price: p.price === null || p.price === undefined ? null : Number(p.price),
  emoji: p.emoji || '🛍️',
  keywords: Array.isArray(p.search_aliases) ? p.search_aliases : [],
}));
export const PRODUCT_MAP = new Map(PRODUCTS.map((p) => [p.id, p]));

function norm(value) {
  return String(value || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}
function normalizePackSize(value) {
  const expanded=String(value||'').replace(/(\d)([a-zA-Z])/g,'$1 $2').replace(/([a-zA-Z])(\d)/g,'$1 $2');
  return norm(expanded).replace(/\b(?:gm|gram|grams)\b/g,'g').replace(/\b(?:litre|liter|litres|liters)\b/g,'l').replace(/\b(?:pcs|pieces)\b/g,'piece');
}
export function searchCatalog(query = '', options = {}) {
  const q = norm([query, options.brand, options.productName, options.packSize].filter(Boolean).join(' '));
  const allBrands=[...new Set(PRODUCTS.map(p=>p.brand).filter(Boolean))];
  const inferredBrand=allBrands.find(b=>q.includes(norm(b)));
  const brandFilter = norm(options.brand || inferredBrand || '');
  const naturalPackQuery=String(query||'').replace(/\bone\s+(?:kilograms?|kilos?)\b/gi,'1 kg').replace(/\bhalf\s+(?:kilograms?|kilos?)\b/gi,'500 g').replace(/\bone\s+(?:litres?|liters?)\b/gi,'1 l').replace(/\bhalf\s+(?:litres?|liters?)\b/gi,'500 ml').replace(/\btwo\s+(?:litres?|liters?)\b/gi,'2 l').replace(/\bquarter\s+(?:kilograms?|kilos?)\b/gi,'250 g');
  const packMatch=naturalPackQuery.match(/\b\d+(?:\.\d+)?\s*(?:kg|g|gm|grams?|ml|l|litres?|liters?|pcs|pieces?|pages)\b/i);
  const packFilter=normalizePackSize(options.packSize || packMatch?.[0] || '');
  const categoryFilter = norm(options.category || '');
  const tokens = q.split(/\s+/).filter(Boolean);
  const limit = Math.max(1, Math.min(100, Number(options.limit) || 10));
  if (!q && !categoryFilter) {
    return PRODUCTS.filter(p => p.is_common).sort((a,b)=>(a.popularity_rank||99999)-(b.popularity_rank||99999)).slice(0,limit).map(toSearchResult);
  }
  const ranked = [];
  for (const p of PRODUCTS) {
    const name = norm(p.name);
    const brand = norm(p.brand);
    const cat = norm(p.category + ' ' + p.subcategory);
    const aliases = norm([...(p.search_aliases || []), ...Object.values(p.language_names || {})].join(' '));
    const size = normalizePackSize(p.packSize);
    const hay = norm([name,brand,cat,aliases,size].join(' '));
    if (brandFilter && brand !== brandFilter) continue;
    if (packFilter && !size.includes(packFilter)) continue;
    if (categoryFilter && !cat.includes(categoryFilter)) continue;
    let score = categoryFilter ? 30 : 0;
    let matchedTokens = 0;
    if (name === q) score += 100;
    if (brand && q.includes(brand)) score += 35;
    if (name && q.includes(name)) score += 40;
    if (aliases.includes(q)) score += 20;
    const productText = norm([name, aliases, ...Object.values(p.language_names || {})].join(' '));
    const specificDescriptors=['a3','a4','a5','a6','long','short','ruled','unruled','graph','spiral','hardbound','softbound','plain','single line','four line','king size','letter size','pocket','practical','lab record','full cream','double toned','toned','standardised','uht','lactose free','cow','buffalo','white','brown','whole wheat','instant','filter','blue','black','red','gel','mechanical','herbal','anti dandruff'];
    const requestedDescriptors=specificDescriptors.filter(descriptor=>q.includes(norm(descriptor)));
    if(requestedDescriptors.some(descriptor=>!productText.includes(norm(descriptor))))continue;
    const brandTokens = brandFilter.split(' ').filter(Boolean);
    const descriptorWords=new Set(specificDescriptors.flatMap(descriptor=>norm(descriptor).split(' ')));
    const stopWords=new Set(['buy','get','add','need','want','please','some','a','an','the','me','one','for','of','to','my','give','show','find','search','product','products','item','items']);
    const unitWords=new Set(['ml','l','g','kg','gm','gram','grams','kilogram','kilograms','kilo','litre','litres','liter','liters','pcs','piece','pieces','pack','pages']);
    const primaryTokens=tokens.filter(token=>!brandTokens.includes(token)&&!/^\d/.test(token)&&!descriptorWords.has(token)&&!stopWords.has(token)&&!unitWords.has(token));
    const matchText=norm([productText,cat].join(' ')).split(' ');
    if(primaryTokens.length&&!primaryTokens.some(token=>matchText.includes(token)))continue;
    const requestedProductTokens = tokens.filter(token => !brandTokens.includes(token) && !/^\d/.test(token) && !unitWords.has(token) && !stopWords.has(token));
    if (brandFilter && requestedProductTokens.length && !requestedProductTokens.some(token => productText.split(' ').includes(token))) continue;
    for (const token of tokens) {
      if (name.split(' ').includes(token)) { score += 12; matchedTokens++; }
      else if (brand.split(' ').includes(token)) { score += 15; matchedTokens++; }
      else if (aliases.split(' ').includes(token)) { score += 8; matchedTokens++; }
      else if (cat.split(' ').includes(token)) { score += 4; matchedTokens++; }
      else if (hay.includes(token)) { score += 2; matchedTokens++; }
      else { score -= 4; }
    }
    if (packFilter && size.includes(packFilter)) score += 20;
    if (p.is_common && matchedTokens) score += Math.max(0, 8 - (p.popularity_rank || 100) / 15);
    if (score > 0 && (matchedTokens > 0 || categoryFilter)) ranked.push({ p, score });
  }
  ranked.sort((a,b)=>b.score-a.score||(a.p.popularity_rank||99999)-(b.p.popularity_rank||99999)||a.p.name.localeCompare(b.p.name));
  return ranked.slice(0,limit).map(({p})=>toSearchResult(p));
}
function toSearchResult(p) {
 return {
  ...p,
  unit:p.packSize,
  packSize:p.packSize,
  price:p.price===null?null:{amount:p.price,currency:'INR',type:'estimated',source:'Approximate Indian retail estimate; not live'},
  sourceProvider:'local-catalog',
  platform:{name:'Local catalog'},
  availability:null,
  imageUrl:null,
  productUrl:null
 };
}
