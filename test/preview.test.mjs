import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,writeFile,symlink,unlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {packageFrontend} from '../package-frontend.mjs';
import apiOnly from '../dist/_worker.js';

async function fixture(t) {
  const temp=await mkdtemp(path.join(tmpdir(),'wall-preview-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const source=path.join(temp,'source'), target=path.join(temp,'preview');
  await mkdir(path.join(source,'fonts'),{recursive:true});
  const origin='https://legacy.test';
  const files={'index.html':'<meta content="connect-src '+origin+';"><script src="./pages.js"></script><form id="account-form"></form>',
    'pages.js':"  const apiOrigin = '"+origin+"';",'wall.js':'void 0;','wall.css':'body{display:block}',
    'fonts/fonts.css':'.font{}','fonts/pen.woff2':'wOF2-test','fonts/brush.woff2':'wOF2-test','fonts/playful.woff2':'wOF2-test',
    'fonts/longcang-OFL.txt':'OFL','fonts/mashanzheng-OFL.txt':'OFL','fonts/zhimangxing-OFL.txt':'OFL',
    '.env':'PRIVATE FIXTURE','fonts/private.txt':'PRIVATE FIXTURE'};
  for(const [name,content] of Object.entries(files)) await writeFile(path.join(source,name),content);
  return {source,target};
}
test('packaged Pages routes only public allowlisted files, removes credentials from asset requests and verifies the response',async t=>{
  const {source,target}=await fixture(t);
  await packageFrontend(source,target);
  await packageFrontend(source,target);
  assert.ok(!(await readdir(target)).includes('.env'));
  assert.ok(!(await readdir(path.join(target,'fonts'))).includes('private.txt'));
  const code=await readFile(path.join(target,'_worker.js'));
  const {default:worker}=await import('data:text/javascript;base64,'+code.toString('base64'));
  const calls=[], env={PAGES_URL:'https://couple.github.io/wall/',ASSETS:{
    async fetch(req) {
      const url=new URL(req.url);
      calls.push(url.pathname);
      assert.equal(url.search,'');
      assert.equal(req.method,'GET');
      assert.deepEqual([...req.headers],[]);
      return new Response(await readFile(path.join(target,url.pathname==='/'?'index.html':url.pathname.slice(1))));
    }
  }};
  const call=(p,method='GET',app=worker)=>app.fetch(new Request('https://preview.pages.dev'+p,{
    method,headers:{Cookie:'test','Authorization':'Bearer test',Origin:'https://preview.pages.dev'}}),env,{});
  const html=await call('/?invite=private#invite=private');
  assert.equal(html.status,200);
  assert.match(await html.text(),/connect-src 'self';/);
  assert.ok(!(await (await call('/index.html')).text()).includes('legacy.test'));
  assert.match(await (await call('/pages.js')).text(),/location.origin/);
  const font=await call('/fonts/pen.woff2','HEAD');
  assert.equal(font.headers.get('content-type'),'font/woff2');assert.equal(await font.text(),'');
  assert.deepEqual(calls,['/','/','/pages.js','/fonts/pen.woff2']);
  for(const route of ['/unknown','/.env','/fonts/private.txt','/_worker.js','/api/photos','/api/unknown']){
    assert.equal((await call(route)).status,404);
  }
  assert.equal((await call('/connect')).status,200);
  const denied=await call('/api/pages/photos');
  assert.equal(denied.status,401);
  assert.match(denied.headers.get('cache-control'),/no-store/);
  assert.equal((await call('/','POST')).status,405);
  assert.equal(calls.length,4);
  assert.equal((await call('/','GET',apiOnly)).headers.get('Location'),env.PAGES_URL+'#');
  assert.equal(calls.length,4);
  env.ASSETS.fetch=async()=>new Response('<html>fallback from asset service</html>');
  assert.equal((await call('/')).headers.get('Location'),env.PAGES_URL+'#');
  assert.equal((await call('/wall.css')).status,404);
  env.ASSETS.fetch=async()=>{throw new Error('missing binding')};
  assert.equal((await call('/')).headers.get('Location'),env.PAGES_URL+'#');
});
test('packaging refuses symlinks, unexpected credentials and incomplete prebuilt sites',async t=>{
  const {source,target}=await fixture(t);
  const pen=path.join(source,'fonts/pen.woff2');
  await unlink(pen);await symlink(path.join(source,'.env'),pen);
  await assert.rejects(packageFrontend(source,target),/Unexpected input file/);
  await unlink(pen);await writeFile(pen,'wOF2');
  await writeFile(path.join(source,'wall.js'),'location.hash="#invite='+'a'.repeat(43)+'";');
  await assert.rejects(packageFrontend(source,target),/Unexpected credential/);
  await writeFile(path.join(source,'index.html'),'<html></html>');
  await assert.rejects(packageFrontend(source,target),/Expected the multi-file/);
});
