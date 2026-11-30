#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const products=JSON.parse(fs.readFileSync(path.join(root,'data/products.json'),'utf8'));
const categories=JSON.parse(fs.readFileSync(path.join(root,'data/categories.json'),'utf8'));
const errors=[];
const ids=new Set(), keys=new Set();
for(const p of products){
 if(!p.id||ids.has(p.id))errors.push('missing/duplicate id: '+p.id);ids.add(p.id);
 if(!p.name?.trim())errors.push('empty name: '+p.id);
 if(!p.category||!categories.some(c=>c.name===p.category))errors.push('unknown category: '+p.id);
 if(p.price!==null)errors.push('seed price must be null: '+p.id);
 const key=[p.name.toLowerCase(),p.brand||'',p.size||'',p.unit||''].join('|');
 if(keys.has(key))errors.push('duplicate product variant: '+key);keys.add(key);
 if(!['verified','source_imported','generated_taxonomy','needs_review'].includes(p.verification_status))errors.push('invalid status: '+p.id);
}
const common=products.filter(p=>p.is_common).sort((a,b)=>a.popularity_rank-b.popularity_rank);
if(common.length!==100)errors.push('expected 100 top products, got '+common.length);
if(new Set(common.map(p=>p.popularity_rank)).size!==100)errors.push('top product ranks must be unique');
if(errors.length){console.error(errors.slice(0,30).join('\n'));process.exit(1);}
console.log(JSON.stringify({valid:true,products:products.length,uniqueIds:ids.size,brands:new Set(products.map(p=>p.brand).filter(Boolean)).size,generic:products.filter(p=>p.is_generic).length,regional:products.filter(p=>p.region?.length).length,needsReview:products.filter(p=>p.verification_status==='needs_review').length,top100:common.length},null,2));
