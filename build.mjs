import {readFile, writeFile, copyFile, stat, mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const base=path.dirname(fileURLToPath(import.meta.url));
const upstream=path.resolve(process.argv[2] || path.join(base,'../midnight-wall'));
const source=path.join(base,'source');
const modules=['api','accounts','github-setup','pages','entry'];
const available=await stat(upstream).catch(error=>{if (error.code!=='ENOENT') throw error;});
if (available) {
  await mkdir(source,{recursive:true});
  for (const name of modules) await copyFile(path.join(upstream,'src',name+'.mjs'),path.join(source,name+'.mjs'));
  await copyFile(path.join(upstream,'public','connect.html'),path.join(source,'connect.html'));
} else if (process.argv[2]) throw new Error('Requested source directory does not exist');
const html=await readFile(path.join(source,'connect.html'),'utf8');
const hash=tag=>"'sha256-"+createHash('sha256').update(html.split('<'+tag+'>')[1].split('</'+tag+'>')[0]).digest('base64')+"'";
const policy="default-src 'none'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self'; form-action 'self' https://github.com; script-src "+hash('script')+"; style-src "+hash('style');
const stripModule=code=>code.replace(/^import [^\n]+;\n/gm,'').replace(/^export (?=(?:async )?function|const |class )/gm,'');
const parts=['const connectHtml='+JSON.stringify(html)+';', 'const connectPolicy='+JSON.stringify(policy)+';'];
for(const name of modules) {
  const code=await readFile(path.join(source,name+'.mjs'),'utf8');
  parts.push(name==='entry' ? code.replace(/^export default /m,'const wallApplication = ') : stripModule(code));
}
parts.push(stripModule(await readFile(path.join(base,'d1-photos.mjs'),'utf8')));
parts.push(await readFile(path.join(base,'cloudflare.mjs'),'utf8'));
const output=parts.join('\n');
if (/https?:\/\/[^\s"'<>]*?(?:chatgpt|oaiusercontent|openai)\./i.test(output)) throw new Error('Unexpected external host in artifact');
await mkdir(path.join(base,'dist'),{recursive:true});
await writeFile(path.join(base,'dist','_worker.js'),output);
// Explicitly make this an API-only Pages project, including private object paths.
await writeFile(path.join(base,'dist','_routes.json'),JSON.stringify({version:1,include:['/*'],exclude:[]})+'\n');
