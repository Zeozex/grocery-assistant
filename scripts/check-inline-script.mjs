import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const scripts=[...html.matchAll(/<script(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>/gi)];
if(!scripts.length)throw new Error('No inline application script found in index.html');
for(const [i,match] of scripts.entries())new vm.Script(match[1],{filename:`index.html:inline-script-${i+1}`});
console.log(`Validated ${scripts.length} inline script(s) in index.html`);
