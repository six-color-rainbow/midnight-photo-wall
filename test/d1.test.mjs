import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {d1Photos} from '../d1-photos.mjs';
import worker from '../dist/_worker.js';

function fixture() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  const db={
    prepare(sql) {
      const stmt=()=>sqlite.prepare(sql);
      let params=[];
      return {
        sql,
        bind(...args){params=args.map(arg=>arg instanceof ArrayBuffer?new Uint8Array(arg):arg);return this;},
        values(){return stmt().all(...params);},
        async first(){return stmt().get(...params)||null;},
        async run(){return stmt().run(...params);},
        async all(){
          const results=stmt().all(...params);
          if (db.afterRead) await db.afterRead(sql);
          return {results};
        }
      };
    },
    async batch(queries) {
      if(db.beforeBatch) await db.beforeBatch(queries);
      sqlite.exec('BEGIN');
      try {
        const results=queries.map(q=>({results:q.values()}));
        sqlite.exec('COMMIT');
        return results;
      } catch(error){sqlite.exec('ROLLBACK');throw error;}
    }
  };
  return {db,sqlite};
}
const digest=value=>createHash('sha256').update(value).digest('hex');

test('8 MiB photo uses small BLOBs, preserves all bytes and supports head, overwrite and idempotent batch delete',async()=>{
  const {db,sqlite}=fixture(), bucket=d1Photos(db);
  const bytes=Buffer.alloc(8*1024*1024);
  for(let i=0;i<bytes.length;i++) bytes[i]=(i*31+i%113)&255;
  await bucket.put('a',bytes,{httpMetadata:{contentType:'image/png'}});
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wall_file_parts').get().n,32);
  assert.equal(sqlite.prepare('SELECT max(length(bytes)) AS n FROM wall_file_parts').get().n,262144);
  assert.deepEqual(await bucket.head('a'),{size:bytes.length,httpMetadata:{contentType:'image/png'}});
  assert.equal(digest(await (await bucket.get('a')).arrayBuffer().then(b=>new Uint8Array(b))),digest(bytes));
  const short=Buffer.from('12345').subarray(1,4);
  await bucket.put('a',short);
  assert.deepEqual(Buffer.from((await bucket.get('a')).body),Buffer.from('234'));
  await bucket.put('b',short);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wall_file_parts').get().n,2);
  await assert.rejects(bucket.put('b',new Uint8Array(bytes.length+1)),/size/);
  await bucket.delete(['a','a','b','missing']);
  await bucket.delete('a');
  assert.equal(await bucket.get('a'),null);
  assert.equal(await bucket.head('b'),null);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wall_file_parts').get().n,0);
});

test('failed intermediate writes and failed publication preserve the previous revision; retries and crash cleanup work',async()=>{
  const {db,sqlite}=fixture(), bucket=d1Photos(db);
  const old=Uint8Array.of(9), fresh=new Uint8Array(2*1024*1024).fill(17);
  await bucket.put('p',old);
  let blocks=0;
  db.beforeBatch=qs=>{
    if(qs.some(q=>q.sql.startsWith('INSERT INTO wall_file_parts')) && ++blocks===2) throw new Error('interrupted');
  };
  await assert.rejects(bucket.put('p',fresh),/interrupted/);
  assert.deepEqual((await bucket.get('p')).body,old);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wall_file_versions').get().n,1);
  delete db.beforeBatch;
  sqlite.exec("CREATE TRIGGER failpublish BEFORE UPDATE OF revision ON wall_file_heads BEGIN SELECT RAISE(ABORT,'fail publish'); END");
  await assert.rejects(bucket.put('p',fresh),/fail publish/);
  sqlite.exec("DROP TRIGGER failpublish; INSERT INTO wall_file_versions VALUES('abandoned','q',0,0); INSERT INTO wall_file_parts VALUES('abandoned',0,X'00')");
  assert.deepEqual((await bucket.get('p')).body,old);
  await bucket.put('p',fresh);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wall_file_versions').get().n,1);
  assert.deepEqual((await bucket.get('p')).body,fresh);
});

test('overlapping writes publish one complete version and deleting during a write never resurrects old parts',async()=>{
  const {db,sqlite}=fixture(),bucket=d1Photos(db);
  const old=new Uint8Array(2*1024*1024).fill(31), fresh=new Uint8Array(old.length).fill(42);
  await bucket.put('p',old);
  let resume,paused;
  const gate=new Promise(r=>resume=r), ready=new Promise(r=>paused=r);
  db.beforeBatch=async qs=>{
    if(qs[0].sql.startsWith('UPDATE wall_file_versions SET published')) {
      delete db.beforeBatch;paused();await gate;
    }
  };
  const writing=bucket.put('p',fresh);await ready;
  assert.deepEqual((await bucket.get('p')).body,old);
  await bucket.delete('p');resume();
  await assert.rejects(writing,/FOREIGN KEY/);
  assert.equal(await bucket.get('p'),null);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wall_file_parts').get().n,0);
  await bucket.put('p',old);
  db.afterRead=async sql=>{
    if(sql.startsWith('SELECT part,bytes')) {
      delete db.afterRead;
      await bucket.put('p',fresh);
    }
  };
  assert.deepEqual((await bucket.get('p')).body,fresh);
});

test('standalone Pages worker protects photo data, accepts a full-size upload, and removes its data from D1',async()=>{
  const {db,sqlite}=fixture();
  const origin='https://example.github.io', backend='https://photo-api.pages.dev', invite='s'.repeat(43);
  const env={WALL_DB:db,WALL_KEY:'test-wall',AUTH_PEPPER:'test-pepper'.repeat(5),PAGES_URL:origin+'/wall/',
    OWNER_INVITE_HASH:digest(invite),GUEST_INVITE_HASH:digest('x'.repeat(43)),BACKUP_CIPHER_KEY:'test-cipher'};
  const call=(path,method='GET',token,body,more={})=>worker.fetch(new Request(backend+path,{method,body,
    headers:{Origin:origin,...(token?{Authorization:'Bearer '+token}:{}),...more}}),env,{});
  assert.equal((await call('/')).headers.get('Location'),env.PAGES_URL+'#');
  assert.equal((await call('/api/pages/photos')).status,401);
  const registered=await call('/api/pages/register','POST',null,JSON.stringify({
    email:'test@example.org',password:'local test credential',invite}),{'Content-Type':'application/json'});
  assert.equal(registered.status,200);
  const {token}=await registered.json();
  const bytes=new Uint8Array(8*1024*1024).fill(74);
  bytes.set([137,80,78,71,13,10,26,10]);
  const form=new FormData();
  form.set('year','2025');form.set('month','12');form.set('font','pen');form.set('title','合照');
  form.set('photo',new Blob([bytes],{type:'image/png'}),'photo.png');
  const added=await call('/api/pages/photos','POST',token,form);
  assert.equal(added.status,201);
  const {photo}=await added.json(), path='/api/pages/photos/'+photo.id;
  assert.equal((await call(path)).status,401);
  const head=await call(path,'HEAD',token);
  assert.equal(head.headers.get('content-length'),String(bytes.length));
  const file=await call(path,'GET',token);
  assert.equal(file.headers.get('cache-control'),'private, no-store');
  assert.equal(digest(new Uint8Array(await file.arrayBuffer())),digest(bytes));
  const deleted=await call('/api/pages/photos/delete','POST',token,JSON.stringify({ids:[photo.id]}),{'Content-Type':'application/json'});
  assert.equal(deleted.status,200);
  assert.equal((await call(path,'GET',token)).status,404);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wall_file_parts').get().n,0);
  assert.equal((await call('/connect')).status,200);
  const built=await readFile(new URL('../dist/_worker.js',import.meta.url),'utf8');
  assert.doesNotMatch(built,/https?:\/\/[^\s"'<>]*(?:chatgpt|oaiusercontent|openai)\./i);
});
