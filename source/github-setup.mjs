import {isPrivateBackupRepo, syncPending} from './api.mjs';
import {accountSession} from './accounts.mjs';

const gSessions = '__Host-wall_backup_v2';
const gEncoder = new TextEncoder();
const gCache = new WeakMap();
const gReady = new WeakMap();
const gSecurity = {
  'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY'
};
class GSetupError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
class GRateLimit extends GSetupError {
  constructor(retryAt) {
    super(429,'GitHub 暂时限制了请求次数，请在额度恢复后重试。');
    this.retryAt = retryAt;
  }
}
function gRetryTime(resetSeconds, retryAfter) {
  const now = Date.now();
  const candidates = [Number(resetSeconds) * 1000];
  if (retryAfter) {
    candidates.push(/^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter));
  }
  const valid = candidates.filter(time => Number.isSafeInteger(time) && time > now && time <= now + 86400000);
  return valid.length ? Math.max(...valid) : now + 60000;
}
function gRetryHeaders(error) {
  return {'Retry-After':String(Math.max(1, Math.ceil((error.retryAt-Date.now())/1000)))};
}
function gRateJson(error, extra = {}) {
  return gJson({error:error.message, retryAt:error.retryAt}, 429, {...gRetryHeaders(error), ...extra});
}
const gJson = (value, status = 200, more = {}) => Response.json(value, {status, headers:{...gSecurity,...more}});
function gRedirect(path) { return new Response(null,{status:303,headers:{...gSecurity,Location:path}}); }
function gFail(status, message) { throw new GSetupError(status, message); }
function gB64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
function gB64url(bytes) { return gB64(bytes).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_'); }
function gUn64(text) { return Uint8Array.from(atob(text), c=>c.charCodeAt(0)); }
function gRandom() { return gB64url(crypto.getRandomValues(new Uint8Array(32))); }
async function gHash(value) { return gB64url(await crypto.subtle.digest('SHA-256',gEncoder.encode(value))); }
async function gSchema(db) {
  if (!gReady.has(db)) {
    const ready = (async()=>{
      await db.prepare(`CREATE TABLE IF NOT EXISTS wall_github_app (slot INTEGER PRIMARY KEY CHECK(slot=1),
        app_id TEXT NOT NULL, slug TEXT NOT NULL, owner TEXT NOT NULL, secret TEXT NOT NULL,
        installation TEXT, repository TEXT, repo_id INTEGER)`).run();
      await db.prepare(`CREATE TABLE IF NOT EXISTS wall_github_sessions (id TEXT PRIMARY KEY,
        expires INTEGER NOT NULL, stage TEXT, state TEXT, state_expires INTEGER)`).run();
    })().catch(e=>{gReady.delete(db);throw e;});
    gReady.set(db,ready);
  }
  await gReady.get(db);
}
async function gCall(path, auth, method = 'GET', body) {
  let res;
  try {
    res = await fetch('https://api.github.com'+path, {
      method,redirect:'manual',signal:AbortSignal.timeout(12000),
      headers:{
        Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',
        'User-Agent':'shared-photo-wall-app',...(auth?{Authorization:'Bearer '+auth}:{}),
        ...(body?{'Content-Type':'application/json'}:{})
      },body:body?JSON.stringify(body):undefined
    });
  } catch {
    gFail(502,'照片墙暂时连接不到 GitHub，请稍后重试。');
  }
  if (!res.ok) {
    if ([403,429].includes(res.status)) {
      const retryAfter = res.headers.get('retry-after');
      const exhausted = res.headers.get('x-ratelimit-remaining') === '0';
      const {message} = await res.json().catch(()=>({}));
      if (res.status === 429 || retryAfter || exhausted || /(?:secondary|api) rate limit/i.test(String(message))) {
        const reset = exhausted ? res.headers.get('x-ratelimit-reset') : null;
        throw new GRateLimit(gRetryTime(reset, retryAfter));
      }
    } else {
      await res.body?.cancel();
    }
    gFail(res.status===429?429:502,'GitHub 返回 HTTP '+res.status+'，请重新尝试此授权步骤。');
  }
  return res.json();
}
async function gCrypt(env, mode, value, appId) {
  if (!env.BACKUP_CIPHER_KEY) gFail(503,'照片墙还未配置仓库授权密钥。');
  const material = await crypto.subtle.digest('SHA-256',gEncoder.encode(env.BACKUP_CIPHER_KEY));
  const key = await crypto.subtle.importKey('raw', material, 'AES-GCM',false,[mode]);
  const context = gEncoder.encode('wall-github-pem/v1/'+appId);
  if (mode==='encrypt') {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:context},key,gEncoder.encode(value));
    return gB64(iv)+'.'+gB64(ct);
  }
  const [iv,ct] = value.split('.');
  const pt = await crypto.subtle.decrypt({name:'AES-GCM',iv:gUn64(iv),additionalData:context},key,gUn64(ct));
  return new TextDecoder().decode(pt);
}
function gDer(tag, bytes) {
  const length = bytes.length;
  const be = length>255?[0x82,length>>8,length&255]:length>127?[0x81,length]:[length];
  return new Uint8Array([tag,...be,...bytes]);
}
async function gJwt(env, app) {
  const pem = await gCrypt(env,'decrypt',app.secret,app.app_id);
  return gSignJwt(pem,app.app_id);
}
async function gSignJwt(pem,appId) {
  let der = gUn64(pem.replace(/-----[^-]+-----|\s/g,''));
  if (pem.includes('BEGIN RSA PRIVATE KEY')) {
    // GitHub returns PKCS#1. Wrap its RSA key in a PKCS#8 PrivateKeyInfo for Web Crypto.
    const rsaAlgorithm=[0x30,13,6,9,42,134,72,134,247,13,1,1,1,5,0];
    der=gDer(0x30,[2,1,0,...rsaAlgorithm,...gDer(4,der)]);
  }
  const key=await crypto.subtle.importKey('pkcs8',der,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const now=Math.floor(Date.now()/1000);
  const header=gB64url(gEncoder.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
  const payload=gB64url(gEncoder.encode(JSON.stringify({iat:now-60,exp:now+540,iss:appId})));
  const signed=header+'.'+payload;
  return signed+'.'+gB64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,gEncoder.encode(signed)));
}
async function gToken(env, app, repoId, write=false) {
  return gCall('/app/installations/'+app.installation+'/access_tokens',await gJwt(env,app),'POST',{
    ...(repoId?{repository_ids:[repoId]}:{}),
    permissions:write?{contents:'write'}:{metadata:'read'}
  });
}
async function gApp(env) {
  return env.WALL_DB.prepare('SELECT * FROM wall_github_app WHERE slot=1').first();
}
export async function resolveGitHubEnv(env) {
  if ((env.GITHUB_TOKEN && env.GITHUB_REPOSITORY) || !env.BACKUP_CIPHER_KEY || !env.WALL_DB) return env;
  try {
    await gSchema(env.WALL_DB);
    let cached=gCache.get(env.WALL_DB);
    if (!cached || cached.until<Date.now()) {
      const pending=(async()=>{
        const app=await gApp(env);
        if (!app?.repository) return {until:Date.now()+10000};
        const info=await gToken(env,app,app.repo_id,true);
        return {token:info.token,repository:app.repository,until:Date.parse(info.expires_at)-120000};
      })();
      cached={until:Date.now()+20000,pending};
      gCache.set(env.WALL_DB,cached);
      try {
        cached=await pending;
        gCache.set(env.WALL_DB,cached);
      } catch {
        gCache.set(env.WALL_DB,{until:Date.now()+15000});
        return env;
      }
    } else if (cached.pending) cached=await cached.pending;
    if (cached.token) {
      const readyEnv=Object.create(env);
      Object.defineProperties(readyEnv,{
        GITHUB_TOKEN:{value:cached.token},GITHUB_REPOSITORY:{value:cached.repository}
      });
      return readyEnv;
    }
  } catch { /* Keep the shared photo wall usable while GitHub is unavailable. */ }
  return env;
}
async function gSession(req,env) {
  const token=(req.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(gSessions+'='))?.slice(gSessions.length+1);
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  return env.WALL_DB.prepare('SELECT * FROM wall_github_sessions WHERE id=? AND expires>?')
    .bind(await gHash('backup-v2/'+token),Date.now()).first();
}
async function gIssue(env,session,stage) {
  const state=gRandom();
  await env.WALL_DB.prepare('UPDATE wall_github_sessions SET stage=?,state=?,state_expires=? WHERE id=?')
    .bind(stage,await gHash(state),Date.now()+45*60000,session.id).run();
  return state;
}
async function gConsume(url,env,session,stage) {
  const value=url.searchParams.get('state')||'';
  const matched=await env.WALL_DB.prepare(`UPDATE wall_github_sessions SET stage=NULL,state=NULL,state_expires=NULL
    WHERE id=? AND stage=? AND state=? AND state_expires>? RETURNING id`)
    .bind(session.id,stage,await gHash(value),Date.now()).first();
  if (!matched) gFail(403,'此授权步骤已经过期，请返回仓库连接页重新开始。');
}
async function gConvert(env, session, url, code) {
  const state = await gHash(url.searchParams.get('state') || '');
  const retryStage = 'retry:' + await gHash(code);
  const db = env.WALL_DB;
  const claim = await db.prepare(`UPDATE wall_github_sessions SET stage='converting'
    WHERE id=? AND state=? AND stage IN ('manifest',?) AND state_expires>? RETURNING state_expires`)
    .bind(session.id,state,retryStage,Date.now()).first();
  if (!claim) gFail(403,'此授权步骤已经过期，请返回仓库连接页重新开始。');
  try {
    return await gCall('/app-manifests/'+encodeURIComponent(code)+'/conversions',null,'POST');
  } catch (error) {
    // Only GitHub's explicit rate-limit response confirms that conversion did not happen.
    if (!(error instanceof GRateLimit)) throw error;
    const restored = await db.prepare(`UPDATE wall_github_sessions SET stage=?
      WHERE id=? AND state=? AND stage='converting' AND state_expires>? AND expires>? RETURNING id`)
      .bind(retryStage,session.id,state,error.retryAt,error.retryAt).first();
    if (!restored) {
      throw new GSetupError(409,'GitHub 的限流时间超过本次授权有效期，请在额度恢复后重新连接。');
    }
    throw error;
  }
}
function gRetryConversion(error) {
  const time = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(error.retryAt);
  // An empty link reloads the current callback including its query without embedding the code in HTML.
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>继续 GitHub 授权</title><main><h1>GitHub 暂时限制了请求次数</h1><p>请保留此页，在北京时间 '+time+' 后继续这次授权。</p><a href="">重新尝试授权</a></main></html>';
  return new Response(html,{status:429, headers:{...gSecurity,...gRetryHeaders(error),'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'"}});
}
function gInstallation(slug,state) { return 'https://github.com/apps/'+encodeURIComponent(slug)+'/installations/new?state='+state; }

function gConfiguredArchive(env) {
  if (!env.ARCHIVE_APP_CONFIG) return null;
  let config;
  try {config=typeof env.ARCHIVE_APP_CONFIG==='string' ? JSON.parse(env.ARCHIVE_APP_CONFIG) : env.ARCHIVE_APP_CONFIG;} catch {}
  const ids=[config?.app_id,config?.installation,config?.repo_id];
  if (!ids.every(id=>Number.isSafeInteger(id)&&id>0) || typeof config?.slug!=='string' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(config.slug)
      || typeof config.repository!=='string' || !/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(config.repository)) {
    gFail(503,'已有 GitHub 应用的配置不完整。');
  }
  return config;
}

function gCompatibleArchive(app,config) {
  return !app || (app.app_id===String(config.app_id) && app.slug===config.slug &&
    (!app.installation || app.installation===String(config.installation)) &&
    (!app.repo_id || app.repo_id===config.repo_id) && (!app.repository || app.repository.toLowerCase()===config.repository.toLowerCase()));
}

async function gReadPem(req) {
  if (!/^text\/plain(?:\s*;|$)/i.test(req.headers.get('Content-Type')||'')) gFail(415,'请选择应用的 PEM 私钥文件。');
  const maximum=16384;
  if (Number(req.headers.get('Content-Length'))>maximum) gFail(413,'私钥文件最大为 16 KiB。');
  const reader=req.body?.getReader();
  if (!reader) gFail(400,'请选择私钥文件。');
  let total=0, pem='';
  const decoder=new TextDecoder();
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    total+=value.byteLength;
    if (total>maximum) {await reader.cancel();gFail(413,'私钥文件最大为 16 KiB。');}
    pem+=decoder.decode(value,{stream:true});
  }
  pem=(pem+decoder.decode()).trim();
  if (!/^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----[\r\n]+[A-Za-z\d+/=\r\n]+-----END \1-----$/.test(pem)) {
    gFail(400,'请选择 GitHub 生成的 RSA 私钥文件。');
  }
  return pem;
}

async function gOwner(req,env,session) {
  const auth=req.headers.get('Authorization');
  if (!session || auth) {
    if (!auth?.startsWith('Bearer ')) gFail(401,'请使用照片墙主人的邮箱和密码登录。');
    const setupKey=env.GITHUB_SETUP_KEY;
    const isSetupKey=setupKey && await gHash(auth.slice(7))===await gHash(setupKey);
    if (!isSetupKey) {
      const account=await accountSession(req,env);
      if (!account) gFail(401,'请使用照片墙主人的邮箱和密码登录。');
      if (account.role!=='owner') gFail(403,'只有照片墙主人可以管理备份仓库。');
    }
  }
}

async function gImportArchive(req,env,ctx,session) {
  await gOwner(req,env,session);
  const config=gConfiguredArchive(env);
  if (!config) gFail(404,'此照片墙尚未配置已有 GitHub 应用。');
  if (!env.BACKUP_CIPHER_KEY) gFail(503,'仓库连接还未配置。');
  const existing=await gApp(env);
  if (!gCompatibleArchive(existing,config)) gFail(409,'已绑定其他应用或仓库。');
  const pem=await gReadPem(req);
  const appId=String(config.app_id);
  let jwt;
  try {jwt=await gSignJwt(pem,appId);} catch {gFail(400,'无法读取此 RSA 私钥，请选择 GitHub 生成的 PEM 文件。');}
  const app=await gCall('/app',jwt);
  const owner=config.repository.split('/')[0].toLowerCase();
  if (app.id!==config.app_id || app.slug!==config.slug || !Number.isSafeInteger(app.owner?.id) ||
      app.owner?.login?.toLowerCase()!==owner) gFail(403,'私钥与照片墙的 GitHub 应用不匹配。');
  const installation=await gCall('/app/installations/'+config.installation,jwt);
  if (installation.id!==config.installation || installation.app_id!==app.id || installation.account?.id!==app.owner.id ||
      installation.account?.login?.toLowerCase()!==owner || installation.repository_selection!=='selected' ||
      installation.suspended_at || installation.permissions?.contents!=='write') {
    gFail(403,'请在指定的 GitHub 安装中选择照片仓库，并授予内容写入权限。');
  }
  const access=await gCall('/app/installations/'+config.installation+'/access_tokens',jwt,'POST',{
    repository_ids:[config.repo_id],permissions:{contents:'write'}
  });
  if (!access.token || access.permissions?.contents!=='write') gFail(403,'GitHub 未授予此仓库写入权限。');
  const list=await gCall('/installation/repositories?per_page=2',access.token);
  const repo=list.repositories?.[0];
  if (list.total_count!==1 || list.repositories?.length!==1 || repo?.id!==config.repo_id ||
      repo.owner?.id!==app.owner.id || repo.full_name?.toLowerCase()!==config.repository.toLowerCase() || !isPrivateBackupRepo(repo)) {
    gFail(403,'请确认此应用仅获准写入指定的私有照片仓库。');
  }
  const sealed=await gCrypt(env,'encrypt',pem,appId);
  const bound=await env.WALL_DB.prepare(`INSERT INTO wall_github_app(slot,app_id,slug,owner,secret,installation,repository,repo_id)
    VALUES(1,?,?,?,?,?,?,?) ON CONFLICT(slot) DO UPDATE SET secret=excluded.secret,installation=excluded.installation,
    repository=excluded.repository,repo_id=excluded.repo_id WHERE wall_github_app.app_id=excluded.app_id
    AND wall_github_app.owner=excluded.owner AND wall_github_app.slug=excluded.slug
    AND (wall_github_app.installation IS NULL OR wall_github_app.installation=excluded.installation)
    AND (wall_github_app.repo_id IS NULL OR wall_github_app.repo_id=excluded.repo_id)
    AND (wall_github_app.repository IS NULL OR lower(wall_github_app.repository)=lower(excluded.repository)) RETURNING repository`)
    .bind(appId,app.slug,String(app.owner.id),sealed,String(installation.id),repo.full_name,repo.id).first();
  if (!bound) gFail(409,'已绑定其他应用或仓库。');
  gCache.delete(env.WALL_DB);
  if (ctx.waitUntil) ctx.waitUntil(resolveGitHubEnv(env).then(e=>syncPending(e,true)).catch(()=>{}));
  return gJson({action:'connected',repository:bound.repository});
}

async function gStart(req,env,url,session) {
  if (!env.BACKUP_CIPHER_KEY) gFail(503,'仓库连接还未配置。');
  let cookie;
  await gOwner(req,env,session);
  if (!session) {
    const token=gRandom();
    session={id:await gHash('backup-v2/'+token)};
    await env.WALL_DB.prepare('DELETE FROM wall_github_sessions WHERE expires<=?').bind(Date.now()).run();
    await env.WALL_DB.prepare('INSERT INTO wall_github_sessions(id,expires) VALUES (?,?)')
      .bind(session.id,Date.now()+3600000).run();
    cookie=gSessions+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600';
  }
  const app=await gApp(env);
  const config=gConfiguredArchive(env);
  if (config && !gCompatibleArchive(app,config)) gFail(409,'已绑定其他 GitHub 应用或仓库。');
  let instruction;
  if (app?.repository) instruction={action:'connected',repository:app.repository,...(config?{slug:config.slug}:{})};
  else if (config) {
    instruction={action:'reuse',slug:config.slug,repository:config.repository};
  }
  else if (app?.installation) instruction={action:'select'};
  else if (app) instruction={action:'install',url:gInstallation(app.slug,await gIssue(env,session,'install'))};
  else {
    // Test the server-to-GitHub path before asking the owner to create an app.
    let core;
    try {
      const limits = await gCall('/rate_limit');
      core = limits?.resources?.core;
      if (!Number.isSafeInteger(core?.remaining) || core.remaining < 0) gFail(502,'暂时无法读取 GitHub 的授权额度，请稍后重试。');
      if (core.remaining === 0) throw new GRateLimit(gRetryTime(core.reset,null));
    } catch (error) {
      if (error instanceof GRateLimit) return gRateJson(error,cookie?{'Set-Cookie':cookie}:{});
      throw error;
    }
    const state=await gIssue(env,session,'manifest');
    instruction={action:'register',url:'https://github.com/settings/apps/new?state='+state,manifest:{
      name:'Photo Wall '+gRandom().slice(0,12),url:url.origin,
      description:'双人照片墙，将照片和题字备份至你指定的仓库。',
      redirect_url:url.origin+'/github/created', setup_url:url.origin+'/github/installed',
      public:false,setup_on_update:true,request_oauth_on_install:false,
      hook_attributes:{url:url.origin+'/github/hooks',active:false},default_permissions:{contents:'write'},default_events:[]
    }};
    console.info('photo-wall GitHub registration ready');
  }
  return gJson(instruction,200,cookie?{'Set-Cookie':cookie}:{});
}

export async function handleGitHubSetup(req,env,ctx={}) {
  const url=new URL(req.url), path=url.pathname;
  try {
    await gSchema(env.WALL_DB);
    if (req.method==='POST' && req.headers.get('Origin')!==url.origin) gFail(403,'请从照片墙的设置页操作。');
    const session=await gSession(req,env);
    if (path==='/api/admin/github/start' && req.method==='POST') return await gStart(req,env,url,session);
    if (path==='/api/admin/github/import' && req.method==='POST') return await gImportArchive(req,env,ctx,session);
    if (!session) gFail(401,'设置会话已结束，请重新使用照片墙主人的邮箱和密码登录。');
    if (req.headers.has('Authorization')) gFail(403,'请从照片墙的设置页继续操作。');
    if (path==='/github/created' && req.method==='GET') {
      const code=url.searchParams.get('code')||'';
      if (!/^[\w-]{5,256}$/.test(code)) gFail(400,'授权码无效，请重新连接。');
      const app=await gConvert(env,session,url,code);
      if (!app.id || !app.owner?.id || !app.pem || !/^[\w-]+$/.test(app.slug)) gFail(502,'GitHub 返回的应用信息不完整。');
      const sealed=await gCrypt(env,'encrypt',app.pem,String(app.id));
      await env.WALL_DB.prepare('INSERT OR IGNORE INTO wall_github_app(slot,app_id,slug,owner,secret) VALUES (1,?,?,?,?)')
        .bind(String(app.id),app.slug,String(app.owner.id),sealed).run();
      const current=await gApp(env);
      if (current.repository || current.installation) return gRedirect('/connect?resume=1');
      return gRedirect(gInstallation(current.slug,await gIssue(env,session,'install')));
    }
    const app=await gApp(env);
    if (path==='/api/admin/github/status' && req.method==='GET') {
      return gJson({action:app?.repository?'connected':app?.installation?'select':'continue',repository:app?.repository||null});
    }
    if (!app) gFail(409,'请先完成 GitHub 上的应用创建。');
    if (path==='/github/installed' && req.method==='GET') {
      await gConsume(url,env,session,'install');
      const id=url.searchParams.get('installation_id');
      if (!/^\d{1,17}$/.test(id||'')) gFail(400,'请在 GitHub 上完成安装。');
      const installation=await gCall('/app/installations/'+id,await gJwt(env,app));
      if (String(installation.app_id)!==app.app_id || String(installation.account?.id)!==app.owner ||
          String(installation.id)!==id || installation.suspended_at || installation.permissions?.contents!=='write') {
        gFail(403,'请选择当前 GitHub 账户，并授予仓库内容写入权限。');
      }
      const retained=await env.WALL_DB.prepare(`UPDATE wall_github_app SET installation=? WHERE slot=1
        AND (installation IS NULL OR installation=?) RETURNING installation`).bind(id,id).first();
      if (!retained) gFail(409,'此照片墙已绑定其他安装。');
      return gRedirect('/connect?resume=1');
    }
    if (!app.installation) gFail(409,'请先在 GitHub 上完成安装。');
    if (path==='/api/admin/github/repos' && req.method==='GET') {
      const page=Number(url.searchParams.get('page')||1);
      if (!Number.isSafeInteger(page)||page<1||page>100000) gFail(400,'无效的页码。');
      const {token}=await gToken(env,app);
      const list=await gCall('/installation/repositories?per_page=50&page='+page,token);
      return gJson({repos:list.repositories.map(r=>({id:r.id,name:r.full_name,private:isPrivateBackupRepo(r)})),hasNext:page*50<list.total_count});
    }
    if (path==='/api/admin/github/bind' && req.method==='POST') {
      const {id}=await req.json();
      if (!Number.isSafeInteger(id)||id<=0) gFail(400,'请选择一个仓库。');
      if (app.repo_id && app.repo_id!==id) gFail(409,'照片墙已有备份仓库，无法覆盖现有绑定。');
      const {token}=await gToken(env,app,id,true);
      const list=await gCall('/installation/repositories?per_page=2',token);
      const repo=list.repositories.find(r=>r.id===id);
      if (list.total_count!==1||!repo) gFail(403,'这个仓库不在应用授权范围内。');
      if (!isPrivateBackupRepo(repo)) gFail(403,'照片仅可备份到私有仓库，请选择私有仓库。');
      const bound=await env.WALL_DB.prepare(`UPDATE wall_github_app SET repo_id=?,repository=? WHERE slot=1
        AND installation=? AND (repo_id IS NULL OR repo_id=?) RETURNING repository`)
        .bind(repo.id,repo.full_name,app.installation,id).first();
      if (!bound) gFail(409,'照片墙已有备份仓库。');
      gCache.delete(env.WALL_DB);
      if (ctx.waitUntil) ctx.waitUntil(resolveGitHubEnv(env).then(e=>syncPending(e,true)).catch(()=>{}));
      return gJson({action:'connected',repository:bound.repository});
    }
    gFail(404,'没有这个授权步骤。');
  } catch (err) {
    if (err instanceof GRateLimit && path==='/github/created') return gRetryConversion(err);
    if (err instanceof GRateLimit && !path.startsWith('/github/')) return gRateJson(err);
    const message=err instanceof GSetupError?err.message:'设置暂时未完成，请稍后重试。';
    if (path.startsWith('/github/')) return gRedirect('/connect?error='+encodeURIComponent(message));
    return gJson({error:message},err instanceof GSetupError?err.status:503);
  }
}
