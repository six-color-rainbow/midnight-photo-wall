import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {handleGitHubSetup,resolveGitHubEnv} from '../source/github-setup.mjs';
import {accountAction} from '../source/accounts.mjs';

const origin='https://wall.test';
const config={app_id:6096598,slug:'photo-wall-r9ccdsecuwtf',installation:189998348,repo_id:1486807349,repository:'six-color-rainbow/midnight-photo-archive'};
const owner={id:1701,login:'six-color-rainbow'};
const keys=generateKeyPairSync('rsa',{modulusLength:2048});
const pem=keys.privateKey.export({type:'pkcs1',format:'pem'});
const digest=s=>createHash('sha256').update(s).digest('hex');

function setup(t) {
  const sqlite=new DatabaseSync(':memory:');
  const env={GITHUB_SETUP_KEY:'fixture-key',BACKUP_CIPHER_KEY:'fixture-cipher',ARCHIVE_APP_CONFIG:JSON.stringify(config),WALL_DB:{
    prepare(sql){let args=[];const query=sqlite.prepare(sql);return {
      bind(...v){args=v;return this;},async run(){return query.run(...args);},
      async first(){return query.get(...args)||null;},async all(){return {results:query.all(...args)};}
    };}
  }};
  const call=(step,body='',headers={})=>handleGitHubSetup(new Request(origin+'/api/admin/github/'+step,{
    method:'POST',headers:{Origin:origin,'Content-Type':'text/plain',...headers},body}),env);
  const install={app_id:config.app_id,id:config.installation,account:owner,repository_selection:'selected',suspended_at:null,permissions:{contents:'write'}};
  const repo={id:config.repo_id,full_name:config.repository,private:true,visibility:'private',owner};
  const state={app:{id:config.app_id,slug:config.slug,owner},install,access:{token:'installation-test',permissions:{contents:'write'},
    expires_at:new Date(Date.now()+3600000).toISOString()},repos:{total_count:1,repositories:[repo]},calls:[]};
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const parsed=new URL(url), path=parsed.pathname;
    assert.equal(parsed.origin,'https://api.github.com');assert.equal(init.redirect,'manual');
    assert.ok(!JSON.stringify(init).includes('PRIVATE KEY'));
    state.calls.push(path);
    if (path==='/installation/repositories') {
      assert.equal(parsed.searchParams.get('per_page'),'2');
      assert.equal(init.headers.Authorization,'Bearer installation-test');
      return Response.json(state.repos);
    }
    const jwt=init.headers.Authorization.replace('Bearer ','');
    const [header,payload,signature]=jwt.split('.');
    if(!verify('sha256',Buffer.from(header+'.'+payload),keys.publicKey,Buffer.from(signature,'base64url'))) {
      return Response.json({message:'bad signature'},{status:401});
    }
    assert.equal(JSON.parse(Buffer.from(payload,'base64url')).iss,String(config.app_id));
    if(path==='/app')return Response.json(state.app);
    if(path==='/app/installations/'+config.installation)return Response.json(state.install);
    if(path==='/app/installations/'+config.installation+'/access_tokens'){
      assert.equal(init.method,'POST');
      assert.deepEqual(JSON.parse(init.body),{repository_ids:[config.repo_id],permissions:{contents:'write'}});
      return Response.json(state.access);
    }
    throw new Error('Unexpected upstream call (including anonymous preflight)');
  });
  const bearer={Authorization:'Bearer fixture-key'};
  const row=()=>sqlite.prepare('SELECT * FROM wall_github_app').get();
  return {sqlite,env,call,state,bearer,row};
}

test('only a same-origin owner can discover or use the existing-app setup, without an anonymous GitHub request',async t=>{
  const {env,call,state,row}=setup(t);
  const invite='o'.repeat(43),guest='g'.repeat(43);
  Object.assign(env,{AUTH_PEPPER:'p'.repeat(64),OWNER_INVITE_HASH:digest(invite),GUEST_INVITE_HASH:digest(guest)});
  const register=(key,email)=>accountAction(new Request(origin),env,'register',{invite:key,email,password:'integration-123'});
  const first=await register(invite,'owner@example.org'), second=await register(guest,'guest@example.org');
  for (const step of ['start','import']) {
    const anonymous=await call(step,pem);
    assert.equal(anonymous.status,401);assert.ok(!(await anonymous.text()).includes(config.slug));
    assert.equal((await call(step,pem,{Authorization:'Bearer '+second.token})).status,403);
    assert.equal((await call(step,pem,{Authorization:'Bearer '+first.token,Origin:'https://other.invalid'})).status,403);
  }
  const start=await call('start','',{Authorization:'Bearer '+first.token});
  assert.deepEqual(await start.json(),{action:'reuse',slug:config.slug,repository:config.repository});
  const cookie=start.headers.get('set-cookie').split(';')[0];
  assert.equal(state.calls.length,0);
  assert.equal((await call('import',pem,{Cookie:cookie,Authorization:'Bearer '+second.token})).status,403);
  const ready=await call('import',pem,{Cookie:cookie});
  assert.deepEqual(await ready.json(),{action:'connected',repository:config.repository});
  assert.equal(ready.headers.get('cache-control'),'private, no-store');
  const saved=row();
  assert.ok(!saved.secret.includes('PRIVATE KEY'));assert.ok(!saved.secret.includes(pem.slice(40,90)));
  assert.equal(saved.repo_id,config.repo_id);
  const credentials=await resolveGitHubEnv(env);
  assert.equal(credentials.GITHUB_REPOSITORY,config.repository);assert.equal(credentials.GITHUB_TOKEN,'installation-test');
});

test('malformed, oversized, mismatched or public targets are rejected before any binding; current bindings survive conflict',async t=>{
  const {call,state,bearer,row,sqlite}=setup(t);
  assert.equal((await call('import','x',bearer)).status,400);
  assert.equal((await call('import','x'.repeat(16385),bearer)).status,413);
  assert.equal((await call('import',pem,{...bearer,'Content-Length':'16385'})).status,413);
  assert.equal((await call('import',pem,{...bearer,'Content-Type':'application/json'})).status,415);
  assert.equal(state.calls.length,0);
  const otherPem=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'});
  assert.equal((await call('import',otherPem,bearer)).status,502);assert.equal(row(),undefined);
  const invalid=[
    [state.app,'id',1],[state.app,'slug','not-the-wall'],[state.app,'owner',{id:9,login:'someone'}],
    [state.install,'app_id',2],[state.install,'id',3],[state.install,'account',{id:12,login:owner.login}],
    [state.install,'repository_selection','all'],[state.install,'suspended_at','now'],[state.install,'permissions',{contents:'read'}],
    [state.access,'permissions',{contents:'read'}],[state.repos,'total_count',2],
    [state.repos.repositories[0],'private',false],[state.repos.repositories[0],'visibility','internal'],
    [state.repos.repositories[0],'id',12],[state.repos.repositories[0],'owner',{id:5}],[state.repos.repositories[0],'full_name','six-color-rainbow/other']
  ];
  for(const [obj,key,value] of invalid) {
    const saved=obj[key];obj[key]=value;
    const denied=await call('import',pem,bearer);
    assert.equal(denied.status,403,key);assert.equal(row(),undefined);
    assert.ok(!(await denied.text()).includes('PRIVATE KEY'));
    obj[key]=saved;
  }
  for(let i=0;i<2;i++) assert.equal((await call('import',pem,bearer)).status,200);
  const secret=row().secret;
  sqlite.prepare('UPDATE wall_github_app SET repo_id=71,repository=?').run('other/archive');
  const count=state.calls.length;
  assert.equal((await call('import',pem,bearer)).status,409);
  assert.equal(state.calls.length,count);assert.equal(row().secret,secret);
});

test('owner settings links to the official app and posts the selected file only to the independent backend',async()=>{
  const {readFile}=await import('node:fs/promises');
  const {runInNewContext}=await import('node:vm');
  const html=await readFile(new URL('../source/connect.html',import.meta.url),'utf8');
  const script=html.split('<script>')[1].split('</script>')[0];
  const items=new Map(), get=id=>{
    if(!items.has(id))items.set(id,{hidden:true,value:''});
    return items.get(id);
  };
  const routes=[];
  const file=new File(['fixture only'],'key.pem',{type:'text/plain'});
  const vm={URLSearchParams,clearTimeout(){},location:{hash:'',pathname:'/connect',search:''},history:{replaceState(){}},
    document:{getElementById:get},async fetch(path,init){
      routes.push(path);
      if(path==='/api/admin/github/start'){
        if(!init.headers.Authorization)return Response.json({error:'登录'},{status:401});
        return Response.json({action:'reuse',slug:config.slug,repository:config.repository});
      }
      if(path==='/api/pages/login')return Response.json({role:'owner',token:'test-token'});
      if(path==='/api/admin/github/import'){
        assert.equal(init.body,file);assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
        assert.equal(init.cache,'no-store');assert.equal(init.credentials,'same-origin');
        return Response.json({action:'connected',repository:config.repository});
      }
      throw new Error('Unexpected path');
    }};
  runInNewContext(script,vm);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(get('reuse').hidden,true);
  assert.equal(get('login').hidden,false);
  get('email').value='owner@example.org';get('password').value='fixture';
  await get('login').onsubmit({preventDefault(){}});
  assert.equal(get('reuse').hidden,false);
  assert.equal(get('app-settings').href,'https://github.com/settings/apps/'+config.slug);
  get('pem').files=[file];get('pem').value='key.pem';
  await get('reuse').onsubmit({preventDefault(){}});
  assert.equal(get('pem').value,'');
  assert.equal(get('reuse').hidden,true);
  assert.match(get('report').textContent,/已连接/);
  assert.deepEqual(routes,['/api/admin/github/start','/api/pages/login','/api/admin/github/start','/api/admin/github/import']);
});
