#!/usr/bin/env node
/**
 * Import a source-backed JSON batch into data/products.json.
 * Usage: node scripts/import-catalog.mjs path/to/batch.json
 * Batch must be an array of product objects. Existing IDs are retained.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const target=path.join(root,'data','products.json');
const categoryFile=path.join(root,'data','categories.json');
const batchPath=process.argv[2];
if(!batchPath){console.error('Usage: node scripts/import-catalog.mjs <batch.json>');process.exit(2);}
const current=JSON.parse(fs.readFileSync(target,'utf8'));
const categories=JSON.parse(fs.readFileSync(categoryFile,'utf8')).map(c=>c.name);
const batch=JSON.parse(fs.readFileSync(path.resolve(batchPath),'utf8'));
if(!Array.isArray(batch))throw new Error('Import file must contain a JSON array.');
const byId=new Map(current.map(p=>[p.id,p]));
const keys=new Set(current.map(p=>[p.name,p.brand||'',p.size||'',p.unit||''].join('|').toLowerCase()));
let added=0,skipped=0;
for(const raw of batch){
 if(!raw||typeof raw!=='object'||!String(raw.name||'').trim())throw new Error('Every imported record needs a name.');
 if(!categories.includes(raw.category))throw new Error('Unknown category for '+raw.name+': '+raw.category);
 const brand=raw.brand?String(raw.brand).trim():null;
 const size=raw.size===null||raw.size===undefined?'':String(raw.size).trim();
 const unit=raw.unit?String(raw.unit).trim():'unit';
 const key=[String(raw.name).trim(),brand||'',size,unit].join('|').toLowerCase();
 if(keys.has(key)){skipped++;continue;}
 const id=String(raw.id||`${brand?brand+'-':''}${raw.name}-${size||'unit'}`).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,90);
 if(byId.has(id))throw new Error('Stable ID collision: '+id);
 const p={id,name:String(raw.name).trim(),brand,category:raw.category,subcategory:raw.subcategory||raw.category,product_type:raw.product_type||String(raw.name).toLowerCase(),variant:raw.variant||null,flavour:raw.flavour||null,material:raw.material||null,size:size||null,unit,packaging:raw.packaging||null,pack_count:Number.isInteger(raw.pack_count)&&raw.pack_count>0?raw.pack_count:1,price:null,currency:'INR',region:Array.isArray(raw.region)?raw.region:[],language_names:raw.language_names&&typeof raw.language_names==='object'?raw.language_names:{},search_aliases:Array.isArray(raw.search_aliases)?[...new Set(raw.search_aliases.map(String))]:[],is_generic:!brand,is_common:false,popularity_rank:null,source:raw.source||'Imported batch; source must be recorded by submitter',verification_status:raw.verification_status||'needs_review',emoji:raw.emoji||'🛍️',keywords:Array.isArray(raw.search_aliases)?raw.search_aliases:[]};
 byId.set(id,p);keys.add(key);added++;
}
const merged=[...byId.values()];
fs.writeFileSync(target,JSON.stringify(merged,null,2)+'\n');
console.log(JSON.stringify({added,skipped,total:merged.length},null,2));
