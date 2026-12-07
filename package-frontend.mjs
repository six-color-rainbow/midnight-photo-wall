import {createHash} from 'node:crypto';
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,stat,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const base=path.dirname(fileURLToPath(import.meta.url));
const types={
  'index.html':'text/html; charset=utf-8',
  'wall.js':'text/javascript; charset=utf-8',
  'pages.js':'text/javascript; charset=utf-8',
  'wall.css':'text/css; charset=utf-8',
  'fonts/fonts.css':'text/css; charset=utf-8',
  'fonts/brush.woff2':'font/woff2',
  'fonts/pen.woff2':'font/woff2',
  'fonts/playful.woff2':'font/woff2',
  'fonts/longcang-OFL.txt':'text/plain; charset=utf-8',
  'fonts/mashanzheng-OFL.txt':'text/plain; charset=utf-8',
  'fonts/zhimangxing-OFL.txt':'text/plain; charset=utf-8'
};
const checksum=bytes=>createHash('sha256').update(bytes).digest('hex');

function replaceOnce(source,from,to) {
  if(source.split(from).length!==2) throw new Error('Unexpected frontend or backend format');
  return source.replace(from,to);
}

export async function packageFrontend(front,destination) {
  const input=await realpath(front), output=path.resolve(destination);
  if(input===output || output.startsWith(input+path.sep)) throw new Error('Choose a deployment directory outside the input');
  if(!(await lstat(path.join(input,'fonts'))).isDirectory()) throw new Error('Expected a local fonts directory');
  const files=new Map();
  for(const name of Object.keys(types)) {
    const file=path.join(input,name), info=await lstat(file);
    if (!info.isFile() || info.size===0 || info.size>4*1024*1024) throw new Error('Unexpected input file: '+name);
    files.set(name,await readFile(file));
  }
  // Only the preview copy talks to its own origin; the supplied GitHub frontend stays intact.
  const script=files.get('pages.js').toString();
  const match=/^  const apiOrigin = '(https:\/\/[^'\n]+)';$/m.exec(script);
  if (!match || new URL(match[1]).origin!==match[1]) throw new Error('Expected the built Pages API origin');
  files.set('pages.js',Buffer.from(replaceOnce(script,match[0],'  const apiOrigin = location.origin;')));
  const html=files.get('index.html').toString();
  if(!html.includes('id="account-form"') || !html.includes('src="./pages.js"')) throw new Error('Expected the multi-file photo wall frontend');
  files.set('index.html',Buffer.from(replaceOnce(html,'connect-src '+match[1]+';', "connect-src 'self';")));
  const manifest={};
  for(const [name,bytes] of files) {
    if (!name.endsWith('.woff2') && /https?:\/\/[^\s"'<>]*(?:chatgpt|oaiusercontent|openai)\.|(?:invite=|gh[pousr]_|github_pat_)[a-zA-Z0-9_-]{36,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/i.test(bytes.toString())) {
      throw new Error('Unexpected credential or former hosting address in '+name);
    }
    if(name.endsWith('.woff2') && bytes.toString('ascii',0,4)!=='wOF2') throw new Error('Invalid webfont: '+name);
    manifest[name==='index.html'?'/':'/'+name]=[types[name],checksum(bytes)];
  }
  const worker=await readFile(path.join(base,'dist','_worker.js'),'utf8');
  files.set('_worker.js',Buffer.from(replaceOnce(worker,'const independentFrontendFiles = null;',
    'const independentFrontendFiles = '+JSON.stringify(manifest)+';')));
  files.set('_routes.json',await readFile(path.join(base,'dist','_routes.json')));
  const info=await stat(output).catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(info) {
    const expected=[...files.keys()].sort().join('\n');
    const present=(await readdir(output,{recursive:true,withFileTypes:true})).flatMap(entry=>{
      if(entry.isSymbolicLink()) throw new Error('Unexpected link in deployment directory');
      return entry.isFile()?[path.relative(output,path.join(entry.parentPath,entry.name))]:[];
    }).sort().join('\n');
    if(present===expected) {
      const matches=await Promise.all([...files].map(async([name,value])=>value.equals(await readFile(path.join(output,name)))));
      if(matches.every(Boolean)) return;
    }
    throw new Error('Choose a new deployment directory; existing files differ');
  }
  await mkdir(path.dirname(output),{recursive:true});
  const staged=await mkdtemp(path.join(path.dirname(output),'.photo-wall-build-'));
  try {
    await mkdir(path.join(staged,'fonts'));
    await Promise.all([...files].map(([name,bytes])=>writeFile(path.join(staged,name),bytes)));
    await rename(staged,output);
  } finally {await rm(staged,{recursive:true,force:true});}
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [front,destination]=process.argv.slice(2);
  if (!front || !destination) throw new Error('Usage: node package-frontend.mjs <built frontend directory> <new deployment directory>');
  await packageFrontend(front,destination);
}
