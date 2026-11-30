import test from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCTS, PRODUCT_MAP, CATEGORIES, searchCatalog } from '../catalog.js';

test('catalog IDs are unique and prices remain unknown',()=>{
 assert.ok(PRODUCTS.length>=1289);
 assert.equal(new Set(PRODUCTS.map(p=>p.id)).size,PRODUCTS.length);
 assert.ok(PRODUCTS.every(p=>p.price===null));
 assert.ok(PRODUCTS.every(p=>p.name&&p.category));
});

test('top 100 is exactly ranked and category balanced',()=>{
 const top=PRODUCTS.filter(p=>p.is_common).sort((a,b)=>a.popularity_rank-b.popularity_rank);
 assert.equal(top.length,100);
 assert.deepEqual(top.map(p=>p.popularity_rank),Array.from({length:100},(_,i)=>i+1));
 assert.equal(new Set(top.map(p=>p.category)).size,16);
});

test('brand and pack-specific local search returns Nandini toned milk',()=>{
 const found=searchCatalog('Nandini toned milk 500 ml',{limit:5});
 assert.ok(found.length);
 assert.equal(found[0].brand,'Nandini');
 assert.match(found[0].name,/Toned Milk/i);
 assert.equal(found[0].price,null);
 assert.equal(searchCatalog('Nandini toned milk 1 L',{limit:5}).length,0);
 assert.ok(searchCatalog('milk one litre',{limit:10}).every(p=>p.packSize.includes('1 L')));
});

test('regional aliases match common produce and staples',()=>{
 assert.ok(searchCatalog('eerulli',{limit:5}).some(p=>/onion/i.test(p.name)));
 assert.ok(searchCatalog('akki',{limit:5}).some(p=>/rice/i.test(p.name)));
 assert.ok(searchCatalog('ಹಾಲು',{limit:5}).some(p=>/milk/i.test(p.name)));
 assert.ok(searchCatalog('दूध',{limit:5}).every(p=>/milk/i.test(p.name)));
});

test('notebook variants can be searched and distinguished',()=>{
 const found=searchCatalog('A5 ruled notebook',{limit:10});
 assert.ok(found.some(p=>/A5 notebook/i.test(p.name)));
 assert.ok(found.every(p=>/A5 notebook/i.test(p.name)));
 const ruled=searchCatalog('graph notebook',{limit:10});
 assert.ok(ruled.some(p=>/graph notebook/i.test(p.name)));
 assert.ok(ruled.every(p=>/graph notebook/i.test(p.name)));
});

test('category-only search works without Gemini or external services',()=>{
 const found=searchCatalog('',{category:'Stationery & notebooks',limit:20});
 assert.ok(found.length>0);
 assert.ok(found.every(p=>p.category==='Stationery & notebooks'));
});

test('product map resolves stable IDs for cart integration',()=>{
 const p=PRODUCTS[0];
 assert.equal(PRODUCT_MAP.get(p.id).id,p.id);
});
