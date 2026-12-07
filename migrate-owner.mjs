import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {pathToFileURL} from 'node:url';

function httpsOrigin(value) {
  let parsed;
  try { parsed=new URL(value); } catch {}
  if (!parsed || parsed.protocol!=='https:' || parsed.origin+'/'!==parsed.href) {
    throw new Error('请输入旧后端和新后端各自的 HTTPS 源地址，仅包含域名及可选端口。');
  }
  return parsed.origin;
}

function endpoints(oldURL,newURL) {
  const oldSite=httpsOrigin(oldURL), newSite=httpsOrigin(newURL);
  if (oldSite===newSite) throw new Error('新后端和旧后端必须是两个不同的网站。');
  return {oldSite,newSite};
}

function ownerInvite(input,expectedHash) {
  if (!/^[a-f\d]{64}$/i.test(expectedHash)) throw new Error('需要新后端的 OWNER_INVITE_HASH 配置值。');
  let token=input.trim();
  if (token.startsWith('https://')) {
    try {token=new URLSearchParams(new URL(token).hash.slice(1)).get('invite')||'';} catch {token='';}
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(token) || createHash('sha256').update(token).digest('hex')!==expectedHash.toLowerCase()) {
    throw new Error('注册链接与新后端的站主邀请摘要不符。');
  }
  return token;
}

async function request(fetchImpl,site,path,body,token) {
  const headers={'Content-Type':'application/json',Origin:site};
  if (token) headers.Authorization='Bearer '+token;
  try {
    return await fetchImpl(site+'/api/pages/'+path,{method:'POST',headers,cache:'no-store',
      redirect:'error',signal:AbortSignal.timeout(30000),body:JSON.stringify(body)});
  } catch {
    throw new Error('无法连接 '+site+'。请检查后端配置及网络，再运行迁移。');
  }
}

function httpFailure(site,action,status) {
  return new Error(site+' 的'+action+'失败（HTTP '+status+'）。');
}

async function checkOwnerSession(fetchImpl,site,response,label) {
  if (!response.ok) throw httpFailure(site,label,response.status);
  let session;
  try {session=await response.json();} catch {}
  if (!/^[\w-]{43}$/.test(session?.token||'')) throw new Error(site+' 返回了无效的登录结果。');
  const loggedOut=await request(fetchImpl,site,'logout',{},session.token);
  if (!loggedOut.ok) throw httpFailure(site,'退出临时会话',loggedOut.status);
  if (session.role!=='owner') throw new Error(site+' 上确认的账号没有站主权限。');
}

// Only the old site's ordinary login and logout run before registration starts.
export async function migrateOwner(input,fetchImpl=fetch) {
  const {oldSite,newSite}=endpoints(input.oldSite,input.newSite);
  const invite=ownerInvite(input.invite,input.ownerInviteHash);
  const credentials={email:input.email,password:input.password};
  const verified=await request(fetchImpl,oldSite,'login',credentials);
  await checkOwnerSession(fetchImpl,oldSite,verified,'原账号验证');
  const created=await request(fetchImpl,newSite,'register',{...credentials,invite});
  // A previous run may have created the account and lost the response.
  if (created.status!==409) await checkOwnerSession(fetchImpl,newSite,created,'站主注册');
  const signedIn=await request(fetchImpl,newSite,'login',credentials);
  await checkOwnerSession(fetchImpl,newSite,signedIn,'新账号登录验证');
}

async function main() {
  const args=process.argv.slice(2);
  if (args.length!==3 || !process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('请在私人终端运行：node migrate-owner.mjs 旧后端HTTPS地址 新后端HTTPS地址 新站主邀请的64位SHA256摘要');
  }
  const {oldSite,newSite}=endpoints(args[0],args[1]);
  const ownerInviteHash=args[2];
  if (!/^[a-f\d]{64}$/i.test(ownerInviteHash)) throw new Error('请填写新后端配置的 OWNER_INVITE_HASH。');
  process.stdout.write('切换前迁移站主账号\n将向 '+oldSite+' 验证原密码，并向 '+newSite+' 注册、验证同一组登录信息。\n');
  const silent=new Writable({write(_data,_type,done){done();}});
  const rl=createInterface({input:process.stdin,output:silent,terminal:true,historySize:0});
  const abort=new AbortController();
  rl.once('SIGINT',()=>abort.abort());
  const ask=async label=>{
    process.stdout.write(label);
    try {return await rl.question('',{signal:abort.signal});}
    finally {process.stdout.write('\n');}
  };
  try {
    if (await ask('确认这两个后端都属于你的照片墙后，输入 MIGRATE 继续：')!=='MIGRATE') {
      throw new Error('已取消迁移。');
    }
    const invite=await ask('粘贴新站主专属注册链接（隐藏输入）：');
    ownerInvite(invite,ownerInviteHash);
    const email=await ask('原站主邮箱（隐藏输入）：');
    const password=await ask('原站主密码（隐藏输入）：');
    await migrateOwner({oldSite,newSite,ownerInviteHash,invite,email,password});
    process.stdout.write('已验证新站可以使用原邮箱和密码登录，迁移产生的临时会话已退出。\n');
  } finally {
    rl.close();
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main().catch(error=>{
    process.stderr.write((error.name==='AbortError'?'已取消迁移。':error.message)+'\n');
    process.exitCode=1;
  });
}
