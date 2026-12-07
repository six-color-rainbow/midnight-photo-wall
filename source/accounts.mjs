const accountTables = new WeakMap();
const accountEncoder = new TextEncoder();
const accountKeyPattern = /^[A-Za-z0-9_-]{43}$/;
const accountHex = /^[a-f\d]{64}$/i;
const accountSessionMs = 7 * 24 * 60 * 60 * 1000;
const accountLimitMs = 15 * 60 * 1000;

function accountError(status,message) {
  return Object.assign(new Error(message),{status,accountError:true});
}

function accountRandom(length=32) {
  const bytes=crypto.getRandomValues(new Uint8Array(length));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

function accountToHex(buffer) {
  return Array.from(new Uint8Array(buffer),byte=>byte.toString(16).padStart(2,'0')).join('');
}

function accountCompare(a,b) {
  if (a.length!==b.length) return false;
  let different=0;
  for (let i=0;i<a.length;i++) different |= a.charCodeAt(i)^b.charCodeAt(i);
  return different===0;
}

async function accountHmac(env,scope,value) {
  if (typeof env.AUTH_PEPPER!=='string' || env.AUTH_PEPPER.length<32) throw accountError(503,'账号服务尚未配置。');
  const key=await crypto.subtle.importKey('raw',accountEncoder.encode(env.AUTH_PEPPER),
    {name:'HMAC',hash:'SHA-256'},false,['sign']);
  return accountToHex(await crypto.subtle.sign('HMAC',key,accountEncoder.encode(scope+'\0'+value)));
}

async function accountPassword(env,password,salt) {
  const keyed=await accountHmac(env,'password/v1',password);
  const key=await crypto.subtle.importKey('raw',accountEncoder.encode(keyed),'PBKDF2',false,['deriveBits']);
  // The Workers WebCrypto implementation supports 100,000 rounds per call.
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-512',
    iterations:100000,salt:accountEncoder.encode(salt)},key,256);
  return accountToHex(bits);
}

async function accountSchema(db) {
  if (!accountTables.has(db)) {
    const ready=(async()=>{
      await db.prepare(`CREATE TABLE IF NOT EXISTS wall_accounts (
        uid TEXT PRIMARY KEY, role TEXT UNIQUE NOT NULL CHECK(role IN ('owner','guest')),
        email_key TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL
      )`).run();
      await db.prepare(`CREATE TABLE IF NOT EXISTS wall_account_sessions (
        token_hash TEXT PRIMARY KEY, uid TEXT NOT NULL, expires INTEGER NOT NULL
      )`).run();
      await db.prepare(`CREATE TABLE IF NOT EXISTS wall_account_attempts (
        bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, attempts INTEGER NOT NULL
      )`).run();
      await db.prepare('CREATE INDEX IF NOT EXISTS wall_account_attempts_expiry ON wall_account_attempts(expires)').run();
    })().catch(error=>{accountTables.delete(db);throw error;});
    accountTables.set(db,ready);
  }
  await accountTables.get(db);
}

async function accountLimit(env,scope,value,max) {
  const db=env.WALL_DB;
  const bucket=await accountHmac(env,'attempts/'+scope,value);
  const now=Date.now();
  const current=await db.prepare(`INSERT INTO wall_account_attempts (bucket,expires,attempts)
    VALUES (?,?,1) ON CONFLICT(bucket) DO UPDATE SET
      attempts=CASE WHEN expires<=? THEN 1 ELSE attempts+1 END,
      expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END RETURNING attempts`)
    .bind(bucket,now+accountLimitMs,now,now).first();
  if (current.attempts>max) throw accountError(429,'尝试次数较多，请在 15 分钟后再试。');
}

async function accountInvite(env,invite) {
  const owner=env.OWNER_INVITE_HASH, guest=env.GUEST_INVITE_HASH;
  if (![owner,guest].every(v=>typeof v==='string' && accountHex.test(v)) || owner.toLowerCase()===guest.toLowerCase()) {
    throw accountError(503,'专属邀请暂时无法使用。');
  }
  if (typeof invite==='string' && accountKeyPattern.test(invite)) {
    const sum=accountToHex(await crypto.subtle.digest('SHA-256',accountEncoder.encode(invite)));
    const isOwner=accountCompare(sum,owner.toLowerCase());
    const isGuest=accountCompare(sum,guest.toLowerCase());
    if (isOwner) return 'owner';
    if (isGuest) return 'guest';
  }
  throw accountError(403,'邀请无效，请使用收到的专属链接注册。');
}

async function accountIssue(env,uid,role) {
  const token=accountRandom();
  const now=Date.now(), expiresAt=now+accountSessionMs;
  const db=env.WALL_DB;
  await db.prepare('DELETE FROM wall_account_sessions WHERE expires<=?').bind(now).run();
  await db.prepare('INSERT INTO wall_account_sessions (token_hash,uid,expires) VALUES (?,?,?)')
    .bind(await accountHmac(env,'session',token),uid,expiresAt).run();
  return {token,expiresAt,role};
}

function accountBearer(req) {
  return /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.get('Authorization')||'')?.[1];
}

export async function accountSession(req,env) {
  const token=accountBearer(req);
  if (!token) return null;
  await accountSchema(env.WALL_DB);
  const row=await env.WALL_DB.prepare(`SELECT a.uid,a.role FROM wall_account_sessions AS s
    INNER JOIN wall_accounts AS a ON a.uid=s.uid WHERE s.token_hash=? AND s.expires>?`)
    .bind(await accountHmac(env,'session',token),Date.now()).first();
  return row ? {uid:row.uid,role:row.role} : null;
}

export async function accountAction(req,env,action,data) {
  const db=env.WALL_DB;
  await accountSchema(db);
  if (action==='logout') {
    const token=accountBearer(req);
    if (!token) throw accountError(401,'请登录照片墙。');
    await db.prepare('DELETE FROM wall_account_sessions WHERE token_hash=?')
      .bind(await accountHmac(env,'session',token)).run();
    return {ok:true};
  }
  const address=req.headers.get('CF-Connecting-IP')||'shared';
  await db.prepare('DELETE FROM wall_account_attempts WHERE expires<=?').bind(Date.now()).run();
  await accountLimit(env,action+'/ip',address,30);
  const email=typeof data.email==='string' ? data.email.trim().toLowerCase() : '';
  if (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) || /[\u0000-\u001f\u007f]/u.test(email)) {
    throw accountError(400,'请输入有效的邮箱地址。');
  }
  const password=data.password;
  const size=typeof password==='string' ? Array.from(password).length : 0;
  if (size<10 || size>128) throw accountError(400,'密码长度须为 10 至 128 个字符。');
  const emailKey=await accountHmac(env,'email',email);
  if (action==='register') {
    const role=await accountInvite(env,data.invite);
    const uid=accountRandom(), salt=accountRandom(16);
    const hash=await accountPassword(env,password,salt);
    const created=await db.prepare(`INSERT INTO wall_accounts (uid,role,email_key,salt,password_hash)
      VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING uid`).bind(uid,role,emailKey,salt,hash).first();
    if (!created) throw accountError(409,'邀请已领取或邮箱已注册，请直接登录。');
    return accountIssue(env,uid,role);
  }
  if (action!=='login') throw accountError(404,'没有这个地址。');
  await accountLimit(env,'login/email',emailKey,12);
  const row=await db.prepare('SELECT uid,role,salt,password_hash FROM wall_accounts WHERE email_key=?')
    .bind(emailKey).first();
  const hash=await accountPassword(env,password,row?.salt || 'photo-wall-missing-user');
  if (!accountCompare(hash,row?.password_hash || '0'.repeat(64)) || !row) throw accountError(401,'邮箱或密码不正确。');
  return accountIssue(env,row.uid,row.role);
}
