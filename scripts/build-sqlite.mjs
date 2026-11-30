#!/usr/bin/env node
/**
 * Build an optional SQLite copy of the bundled JSON catalog.
 * The app itself reads data/products.json and needs no database service.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const input = path.join(root, 'data', 'products.json');
const output = path.join(root, 'data', 'products.db');
const rows = JSON.parse(fs.readFileSync(input, 'utf8'));
const py = String.raw`
import json, sqlite3, sys
src, dest = sys.argv[1], sys.argv[2]
rows = json.load(open(src, encoding='utf-8'))
db = sqlite3.connect(dest)
db.executescript("""
DROP TABLE IF EXISTS product_search;
DROP TABLE IF EXISTS products;
CREATE TABLE products (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, brand TEXT, category TEXT NOT NULL,
 subcategory TEXT, product_type TEXT, variant TEXT, flavour TEXT, material TEXT,
 size TEXT, unit TEXT, packaging TEXT, pack_count INTEGER NOT NULL DEFAULT 1,
 price REAL, currency TEXT NOT NULL DEFAULT 'INR', region TEXT NOT NULL DEFAULT '[]',
 language_names TEXT NOT NULL DEFAULT '{}', search_aliases TEXT NOT NULL DEFAULT '[]',
 is_generic INTEGER NOT NULL, is_common INTEGER NOT NULL, popularity_rank INTEGER,
 source TEXT, verification_status TEXT NOT NULL
);
CREATE INDEX idx_products_name ON products(name);
CREATE INDEX idx_products_brand ON products(brand);
CREATE INDEX idx_products_category ON products(category);
CREATE INDEX idx_products_subcategory ON products(subcategory);
CREATE INDEX idx_products_rank ON products(popularity_rank);
CREATE VIRTUAL TABLE IF NOT EXISTS product_search USING fts5(id UNINDEXED, name, brand, category, subcategory, aliases);
""")
for p in rows:
 db.execute("INSERT INTO products VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
 p['id'],p['name'],p.get('brand'),p['category'],p.get('subcategory'),p.get('product_type'),
 p.get('variant'),p.get('flavour'),p.get('material'),p.get('size'),p.get('unit'),p.get('packaging'),
 p.get('pack_count',1),p.get('price'),p.get('currency','INR'),json.dumps(p.get('region',[]),ensure_ascii=False),
 json.dumps(p.get('language_names',{}),ensure_ascii=False),json.dumps(p.get('search_aliases',[]),ensure_ascii=False),
 int(p.get('is_generic',False)),int(p.get('is_common',False)),p.get('popularity_rank'),p.get('source'),p.get('verification_status','needs_review')))
 db.execute("INSERT INTO product_search VALUES (?,?,?,?,?,?)", (p['id'],p['name'],p.get('brand') or '',p['category'],p.get('subcategory') or ''," ".join(p.get('search_aliases',[])+list(p.get('language_names',{}).values()))))
db.commit()
db.close()
print(f"SQLite created: {len(rows)} rows -> {dest}")
`;
const result = spawnSync('python3', ['-c', py, input, output], { stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);
