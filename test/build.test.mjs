import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

test('default build uses the versioned snapshot even beside the old site; alternate sources are read only on request',async t=>{
  const base=fileURLToPath(new URL('../',import.meta.url));
  const temp=await mkdtemp(path.join(tmpdir(),'wall-source-test-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const standalone=path.join(temp,'independent-wall'), old=path.join(temp,'midnight-wall');
  await mkdir(standalone);
  for (const file of ['build.mjs','source','d1-photos.mjs','cloudflare.mjs']) {
    await cp(path.join(base,file),path.join(standalone,file),{recursive:true});
  }
  await cp(path.join(base,'source'),path.join(old,'src'),{recursive:true});
  await mkdir(path.join(old,'public'));
  await cp(path.join(base,'source','connect.html'),path.join(old,'public','connect.html'));
  const marker='EXPLICIT_ALTERNATE_SOURCE';
  await writeFile(path.join(old,'src','entry.mjs'),"export default {fetch(){return new Response('"+marker+"')}};");
  const build=(...args)=>execFileSync(process.execPath,[path.join(standalone,'build.mjs'),...args],{cwd:temp});
  const worker=()=>readFile(path.join(standalone,'dist','_worker.js'));
  const expected=await readFile(path.join(base,'dist','_worker.js'));
  build();
  assert.deepEqual(await worker(),expected);
  build(old);
  assert.ok((await worker()).includes(marker));
  build();
  assert.deepEqual(await worker(),expected);
});
