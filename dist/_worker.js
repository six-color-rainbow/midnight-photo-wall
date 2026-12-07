const connectHtml="<!doctype html>\n<html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"referrer\" content=\"no-referrer\"><title>连接 GitHub · 双人照片墙</title>\n<style>\n*{box-sizing:border-box}body{margin:0;min-height:100svh;display:grid;place-items:center;padding:20px;background:#271f1d;color:#362a25;font:17px/1.7 system-ui,sans-serif}main{width:min(100%,490px);background:#f6eedf;border-radius:7px;padding:clamp(24px,6vw,44px);box-shadow:0 12px 45px #120c09aa}h1{font:600 1.55rem/1.3 Georgia,serif;margin:0 0 1rem}p{margin:0 0 1rem}a{color:#754821;text-underline-offset:.2em}button,select,input{font:inherit;padding:.55rem .9rem;border-radius:4px;border:1px solid #694c39}input{display:block;width:100%;margin:.15rem 0 .75rem;background:#fffaf2}select{width:100%;background:#fffaf2;margin:.55rem 0 .8rem}button{background:#432c23;color:#fffaf2;cursor:pointer}button:disabled{opacity:.55;cursor:wait}input:focus-visible,button:focus-visible,a:focus-visible,select:focus-visible{outline:3px solid #906938;outline-offset:3px}.minor{background:transparent;color:#4a3529;margin-right:.5rem;padding:.25rem .5rem}.extras{font-size:.9rem;margin-top:1.4rem}#pages{margin:.3rem 0 1rem}#error{color:#853722;white-space:pre-wrap}form[hidden],button[hidden],p[hidden],section[hidden],div[hidden]{display:none}\n</style></head><body><main><h1>连接 GitHub 仓库</h1>\n<p id=\"intro\">使用照片墙主人的邮箱登录，连接保存照片和题字的私有 GitHub 仓库。</p>\n<p id=\"error\" role=\"alert\"></p><p id=\"report\" role=\"status\"></p>\n<form id=\"login\" method=\"post\" action=\"/connect\" hidden>\n<label for=\"email\">照片墙主人邮箱</label><input type=\"email\" id=\"email\" autocomplete=\"username\" required>\n<label for=\"password\">照片墙密码</label><input type=\"password\" id=\"password\" autocomplete=\"current-password\" required>\n<button id=\"sign\" type=\"submit\">登录并连接仓库</button>\n</form>\n<button id=\"start\" type=\"button\">前往 GitHub 授权</button>\n<button id=\"renew\" class=\"minor\" type=\"button\" hidden>更新应用私钥</button>\n<form id=\"reuse\" method=\"post\" action=\"/connect\" hidden>\n<p>打开<a id=\"app-settings\" target=\"_blank\" rel=\"noopener noreferrer\">已有应用的 GitHub 设置</a>，在 Private keys 下点击 Generate a private key，为这面照片墙额外生成一把私钥。</p>\n<label for=\"pem\">选择刚下载的 .pem 文件</label><input id=\"pem\" type=\"file\" accept=\".pem\" required>\n<button id=\"import-key\" type=\"submit\">连接私有照片仓库</button>\n</form>\n<section id=\"choose\" hidden><label for=\"repos\">选择私有备份仓库</label><select id=\"repos\"></select><div id=\"pages\" hidden><button id=\"prev\" class=\"minor\" type=\"button\">上一页</button><button id=\"next\" class=\"minor\" type=\"button\">下一页</button></div><button id=\"bind\" type=\"button\">保存到这个仓库</button></section>\n<p class=\"extras\" id=\"links\"><a href=\"https://github.com/new\" target=\"_blank\" rel=\"noopener noreferrer\">新建 GitHub 仓库</a> · <a href=\"https://github.com/settings/installations\" target=\"_blank\" rel=\"noopener noreferrer\">管理安装权限</a></p>\n<noscript>请启用 JavaScript 后连接仓库。</noscript></main><script>\n(() => {\n  const byId=id=>document.getElementById(id);\n  let admin=new URLSearchParams(location.hash.slice(1)).get('admin');\n  if (location.hash) history.replaceState(null,'',location.pathname+location.search);\n  let nextStep, preparedAt=0, retryTimer;\n  let page=1;\n  const start=byId('start'),choose=byId('choose'),bind=byId('bind'),repos=byId('repos');\n  const intro=byId('intro'),err=byId('error'),report=byId('report');\n  const setError=message=>{err.textContent=message;};\n  async function api(name,method='GET',payload) {\n    const res=await fetch('/api/admin/github/'+name,{\n      method,credentials:'same-origin',cache:'no-store',\n      headers:{...(admin?{Authorization:'Bearer '+admin}:{}),...(payload?{'Content-Type':'application/json'}:{})},\n      body:payload?JSON.stringify(payload):undefined\n    });\n    const data=await res.json();\n    if (!res.ok) {\n      const error=new Error(data.error||'操作未完成，请重试。');\n      if (res.status===401 || (res.status===403 && admin)) {\n        admin=null;byId('login').hidden=false;start.hidden=true;choose.hidden=true;byId('reuse').hidden=true;\n      }\n      if (res.status===429 && Number.isFinite(data.retryAt)) error.retryAt=data.retryAt;\n      throw error;\n    }\n    return data;\n  }\n  function showReuse(slug,name){\n    byId('app-settings').href='https://github.com/settings/apps/'+encodeURIComponent(slug);\n    intro.textContent='将已有 GitHub 应用连接到私有照片仓库 '+name+'。';\n    report.textContent='';\n    byId('reuse').hidden=false;\n    start.hidden=choose.hidden=byId('links').hidden=byId('renew').hidden=true;\n  }\n  function connected(name,slug) {\n    intro.textContent='新的照片与题字会自动保存到 '+name+'。之前等待备份的照片也会在照片墙下次同步时补上。';\n    report.textContent='备份仓库已连接。';\n    choose.hidden=start.hidden=byId('links').hidden=byId('reuse').hidden=true;\n    byId('renew').hidden=!slug;\n    if(slug) byId('renew').onclick=()=>showReuse(slug,name);\n    setError('');\n  }\n  function describe() {\n    const o=repos.selectedOptions[0];\n    bind.disabled=!o?.value || o.disabled;\n  }\n  async function list(p=1) {\n    setError('');report.textContent='正在读取已授权仓库…';\n    try {\n      const result=await api('repos?page='+p);\n      page=p;\n      choose.hidden=false;start.hidden=true;\n      intro.textContent='确认要保存照片的仓库。若还没有合适的仓库，可先在 GitHub 创建私有仓库，再更新安装权限。';\n      repos.replaceChildren(new Option('请选择仓库',''));\n      for (const item of result.repos) {\n        const option=new Option(item.name+(item.private===true?'（私有）':'（非私有，无法选择）'),String(item.id));\n        option.disabled=item.private!==true;\n        repos.add(option);\n      }\n      byId('pages').hidden=page===1&&!result.hasNext;\n      byId('prev').disabled=page===1;byId('next').disabled=!result.hasNext;\n      report.textContent=result.repos.some(item=>item.private===true)?'':'本页没有已授权的私有仓库。更新安装权限后，请刷新此页。';\n      describe();\n    } catch(e) { report.textContent='';setError(e.message);start.hidden=false;start.textContent='重新读取仓库'; }\n  }\n  async function prepare() {\n    clearTimeout(retryTimer);\n    start.disabled=true;start.hidden=false;byId('login').hidden=true;setError('');report.textContent='正在检查仓库连接…';\n    let waiting=false;\n    try {\n      const info=await api('start','POST');\n      admin=null;\n      history.replaceState(null,'',location.pathname);\n      nextStep=info;\n      preparedAt=Date.now();\n      if(info.action==='connected') return connected(info.repository,info.slug);\n      if(info.action==='reuse') return showReuse(info.slug,info.repository);\n      if(info.action==='select') return await list();\n      start.textContent=info.action==='install'?'继续安装到 GitHub':'前往 GitHub 授权';\n      report.textContent=info.action==='install'?'应用已创建，请继续选择仓库。':'已连接 GitHub，可以开始授权。';\n    } catch(e) {\n      nextStep=null;report.textContent='';setError(e.message);start.textContent='重新检查连接';\n      const delay=e.retryAt-Date.now();\n      if (delay>0 && delay<=24*60*60*1000) {\n        waiting=true;\n        const time=new Date(e.retryAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});\n        report.textContent='页面会在 '+time+' 后自动检查。';\n        retryTimer=setTimeout(prepare,delay+1500);\n      }\n    } finally {start.disabled=waiting;}\n  }\n  start.onclick=async()=>{\n    if(!nextStep || Date.now()-preparedAt>30*60*1000 || nextStep.action==='select') await prepare();\n    if(!nextStep) return;\n    if(nextStep.action==='install') return location.assign(nextStep.url);\n    if(nextStep.action==='register') {\n      start.disabled=true;\n      const f=document.createElement('form');f.method='POST';f.action=nextStep.url;f.target='_self';\n      const input=document.createElement('input');input.type='hidden';input.name='manifest';input.value=JSON.stringify(nextStep.manifest);\n      f.append(input);document.body.append(f);f.submit();\n    }\n  };\n  byId('login').onsubmit=async event=>{\n    event.preventDefault();\n    const button=byId('sign'),password=byId('password');\n    button.disabled=true;setError('');\n    try {\n      const response=await fetch('/api/pages/login',{method:'POST',credentials:'same-origin',cache:'no-store',\n        headers:{'Content-Type':'application/json'},body:JSON.stringify({email:byId('email').value.trim(),password:password.value})});\n      const data=await response.json();\n      if (!response.ok) throw new Error(data.error||'登录失败，请重试。');\n      if (data.role!=='owner' || !data.token) throw new Error('只有照片墙主人可以管理备份仓库。');\n      admin=data.token;\n      await prepare();\n    } catch(e){setError(e.message);} finally{password.value='';button.disabled=false;}\n  };\n  byId('reuse').onsubmit=async event=>{\n    event.preventDefault();\n    const input=byId('pem'),button=byId('import-key'),file=input.files[0];\n    if(!file || file.size===0 || file.size>16384){setError('请选择 16 KiB 以内的 GitHub 应用私钥。');return;}\n    button.disabled=true;setError('');report.textContent='正在核实 GitHub 应用和私有仓库…';\n    try {\n      const response=await fetch('/api/admin/github/import',{method:'POST',credentials:'same-origin',cache:'no-store',\n        redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':'text/plain'},body:file});\n      const data=await response.json();\n      if (!response.ok) {\n        if(response.status===401){byId('reuse').hidden=true;byId('login').hidden=false;}\n        throw new Error(data.error||'连接未完成，请重试。');\n      }\n      connected(data.repository,nextStep?.slug);\n    } catch(e){report.textContent='';setError(e.message);} finally {input.value='';button.disabled=false;}\n  };\n  repos.onchange=describe;\n  byId('prev').onclick=()=>list(page-1);byId('next').onclick=()=>list(page+1);\n  bind.onclick=async()=>{\n    if (!repos.value || repos.selectedOptions[0]?.disabled) return;\n    bind.disabled=true;setError('');\n    try {const info=await api('bind','POST',{id:Number(repos.value)});connected(info.repository);}\n    catch(e){setError(e.message);}finally{describe();}\n  };\n  const query=new URLSearchParams(location.search);\n  if(query.has('error')) {\n    setError(query.get('error'));start.textContent='重新连接 GitHub';\n  } else {\n    prepare();\n  }\n})();\n</script></body></html>\n";
const connectPolicy="default-src 'none'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self'; form-action 'self' https://github.com; script-src 'sha256-r4ScxQR1qq2cRWCM3gs+9R6vGjwy11HNeg7yYWguym8='; style-src 'sha256-VPscYxaIeZ0fXaAgE+1IYdgoG0JsFjp5X7X7zJsKUvg='";
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_REQUEST = MAX_IMAGE + 64 * 1024;
const FONTS = new Set(['pen', 'brush', 'playful']);
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const BASE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin'
};
const encoder = new TextEncoder();

function json(data, status = 200, more = {}) {
  return Response.json(data, { status, headers: { ...BASE_HEADERS, ...more } });
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function digest(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
}

async function authorize(request, key) {
  if (!key) throw new ApiError(503, '小屋的分享链接尚未配置。');
  const session = await digest('wall-session-v1/' + key);
  const auth = request.headers.get('Authorization');
  if (auth && auth.startsWith('Bearer ')) {
    // Hash before comparing so token prefixes never affect comparison timing.
    const given = await digest('wall-session-v1/' + auth.slice(7));
    if (equalSession(given, session)) return { session, fromLink: true };
  } else {
    const cookies = (request.headers.get('Cookie') || '').split(';');
    const match = cookies.map(v => v.trim()).find(v => v.startsWith('__Host-wall_session='));
    if (match && equalSession(match.slice('__Host-wall_session='.length), session)) {
      return { session, fromLink: false };
    }
  }
  throw new ApiError(401, '请用完整的双人分享链接打开照片墙。');
}

function equalSession(given, expected) {
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

const initialized = new WeakMap();
async function prepareDb(db) {
  if (!initialized.has(db)) {
    // Standalone Worker owns this table, independent of any framework migrations.
    const statement = db.prepare(`CREATE TABLE IF NOT EXISTS wall_photos (
      id TEXT PRIMARY KEY, year INTEGER NOT NULL, month INTEGER NOT NULL, title TEXT NOT NULL,
      font TEXT NOT NULL, ext TEXT NOT NULL, created_at TEXT NOT NULL, object_key TEXT NOT NULL,
      ready INTEGER NOT NULL DEFAULT 0, commit_sha TEXT, next_attempt INTEGER NOT NULL DEFAULT 0,
      lease_until INTEGER NOT NULL DEFAULT 0
    )`);
    const ready = async () => {
      await statement.run();
      // A deleted incarnation keeps its own object path even when identical bytes are re-added.
      await db.prepare(`CREATE TABLE IF NOT EXISTS wall_photo_slots (
        content_id TEXT PRIMARY KEY, photo_id TEXT NOT NULL UNIQUE
      )`).run();
      await db.prepare(`CREATE TABLE IF NOT EXISTS wall_photo_removals (
        id TEXT PRIMARY KEY, object_key TEXT NOT NULL, archive_required INTEGER NOT NULL,
        r2_done INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL DEFAULT 0,
        cleanup_key TEXT NOT NULL DEFAULT (lower(hex(randomblob(16))))
      )`).run();
    };
    initialized.set(db, ready().catch(error => { initialized.delete(db); throw error; }));
  }
  await initialized.get(db);
}

function publicPhoto(row) {
  return {
    id: row.id, year: row.year, month: row.month, title: row.title, font: row.font,
    createdAt: row.created_at, url: '/api/photos/' + row.id
  };
}

function githubReady(env) {
  return Boolean(env.GITHUB_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY || '') &&
    !env.GITHUB_REPOSITORY.split('/').some(part => part === '.' || part === '..'));
}

async function readForm(request) {
  if (!/^multipart\/form-data(?:;|$)/i.test(request.headers.get('Content-Type') || '')) {
    throw new ApiError(415, '请使用照片上传表单。');
  }
  if (Number(request.headers.get('Content-Length')) > MAX_REQUEST) throw new ApiError(413, '照片最大为 8 MB。');
  // Bound chunked bodies too. Only this one multipart body is buffered per upload.
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, '请选择照片。');
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_REQUEST) {
      await reader.cancel();
      throw new ApiError(413, '照片最大为 8 MB。');
    }
    chunks.push(value);
  }
  try {
    return await new Response(new Blob(chunks), {headers:{'Content-Type':request.headers.get('Content-Type')}}).formData();
  } catch {
    throw new ApiError(400, '上传格式有误，请重新选择照片。');
  }
}

function photoFormat(bytes) {
  if (bytes.length < 12) return null;
  const starts = (...prefix) => prefix.every((n, i) => bytes[i] === n);
  if (starts(0xff, 0xd8, 0xff)) return 'jpg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'webp';
  return null;
}

async function addPhoto(request, env) {
  const form = await readForm(request);
  const title = form.get('title')?.toString().trim();
  const yearRaw = form.get('year');
  const monthRaw = form.get('month');
  if (!/^\d{4}$/.test(yearRaw) || Number(yearRaw) < 1000 ||
      !/^(?:0?[1-9]|1[0-2])$/.test(monthRaw)) {
    throw new ApiError(400, '请填写正确的年份和月份。');
  }
  if (!title || [...title].length > 120) throw new ApiError(400, '照片名称请填写 1 至 120 个字。');
  const year = Number(yearRaw), month = Number(monthRaw), font = form.get('font');
  if (!FONTS.has(font)) throw new ApiError(400, '请选择一种题字字体。');
  const file = form.get('photo');
  if (!file || typeof file.arrayBuffer !== 'function' || !file.size) throw new ApiError(400, '请选择照片。');
  if (file.size > MAX_IMAGE) throw new ApiError(413, '照片最大为 8 MB。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = photoFormat(bytes);
  if (!ext) throw new ApiError(415, '请选择 JPG、PNG 或 WebP 照片。');
  // Identical submissions (including a network retry) reuse the same durable slot.
  const contentId = await digest(JSON.stringify([year, month, title, font, await digest(bytes)]));
  const prefix = 'photos/' + year + '/' + String(month).padStart(2, '0') + '/';
  const db = env.WALL_DB;
  const currentId = 'COALESCE((SELECT photo_id FROM wall_photo_slots WHERE content_id=?),?)';
  await db.prepare(`INSERT OR IGNORE INTO wall_photos (id,year,month,title,font,ext,created_at,object_key)
    SELECT id,?,?,?,?,?,?,? || id || ? FROM (SELECT ${currentId} AS id)`)
    .bind(year, month, title, font, ext, new Date().toISOString(), prefix, '.' + ext, contentId, contentId).run();
  const row = await db.prepare('SELECT * FROM wall_photos WHERE id=' + currentId).bind(contentId, contentId).first();
  if (!row) throw new ApiError(409, '这张照片刚被删除，请重新添加。');
  if (!row.ready) {
    // Staged rows stay invisible until R2 confirms the write. A retry repairs either half.
    await env.WALL_PHOTOS.put(row.object_key, bytes, { httpMetadata: { contentType: MIME[ext] } });
    const visible = await db.prepare('UPDATE wall_photos SET ready=1 WHERE id=? RETURNING id').bind(row.id).first();
    if (!visible) {
      // An overlapping duplicate upload can finish writing R2 after its photo was deleted.
      await db.prepare(`INSERT INTO wall_photo_removals(id,object_key,archive_required) VALUES(?,?,0)
        ON CONFLICT(id) DO UPDATE SET r2_done=0,cleanup_key=excluded.cleanup_key`).bind(row.id,row.object_key).run();
      throw new ApiError(409, '这张照片刚被删除，请重新添加。');
    }
  }
  return {photo: publicPhoto(row), backup: row.commit_sha ? 'saved' : 'pending', backupConfigured: githubReady(env)};
}

class GitHubError extends Error {
  constructor(status) { super('GitHub returned HTTP ' + status); this.status = status; }
}

function github(env) {
  const base = 'https://api.github.com/repos/' + env.GITHUB_REPOSITORY;
  return async (path, method = 'GET', body) => {
    const res = await fetch(base + path, {
      method, redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: {
        Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + env.GITHUB_TOKEN,
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'shared-photo-wall',
        ...(body ? {'Content-Type':'application/json'} : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!res.ok) { await res.body?.cancel(); throw new GitHubError(res.status); }
    return method === 'HEAD' ? true : res.json();
  };
}

function base64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const pieces = [];
  // All non-final chunks have a size divisible by three, so there is no internal padding.
  for (let i = 0; i < bytes.length; i += 24576) {
    pieces.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return pieces.join('');
}

async function branchHead(api, branch, repo, initialize = true) {
  try { return (await api('/git/ref/heads/' + branch)).object.sha; }
  catch (error) {
    if (![404, 409].includes(error.status) || repo.size !== 0) throw error;
    if (!initialize) return null;
    // GitHub's Git Database API requires an initial commit in a brand-new repository.
    try {
      await api('/contents/photos/.gitkeep', 'PUT', {message:'Initialize photo wall archive', content:''});
    } catch (conflict) {
      if (![409, 422].includes(conflict.status)) throw conflict;
    }
    return (await api('/git/ref/heads/' + branch)).object.sha;
  }
}

function isPrivateBackupRepo(repo) {
  return repo.private === true && (repo.visibility === undefined || repo.visibility === 'private');
}

async function archive(env, row) {
  const api = github(env);
  const repo = await api('');
  // A bound repository can change visibility after setup, including legacy token targets.
  if (!isPrivateBackupRepo(repo)) throw new GitHubError(403);
  const branch = repo.default_branch.split('/').map(encodeURIComponent).join('/');
  const parent = await branchHead(api, branch, repo);
  const file = await env.WALL_PHOTOS.get(row.object_key);
  if (!file) throw new Error('Missing uploaded image');
  const image = await api('/git/blobs', 'POST', {
    encoding:'base64', content:base64(new Uint8Array(await file.arrayBuffer()))
  });
  const metadata = {
    version: 1, id: row.id, year: row.year, month: row.month, title: row.title,
    font: row.font, createdAt: row.created_at, file: row.object_key
  };
  const sidecar = row.object_key.slice(0, -(row.ext.length + 1)) + '.json';
  const changes = [
    {path:row.object_key, mode:'100644', type:'blob', sha:image.sha},
    {path:sidecar, mode:'100644', type:'blob', content:JSON.stringify(metadata, null, 2) + '\n'}
  ];
  const title = 'Add photo • ' + row.year + '-' + String(row.month).padStart(2, '0');
  return commitChanges(api, branch, parent, title, () => changes, async () => {
    return Boolean(await env.WALL_DB.prepare('SELECT id FROM wall_photos WHERE id=? AND ready=1').bind(row.id).first());
  });
}

async function commitChanges(api, branch, parent, message, changesAt, canPublish) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await api('/git/commits/' + parent);
    const changes = await changesAt(parent);
    if (!changes.length) return parent;
    const next = await api('/git/trees', 'POST', {base_tree:current.tree.sha, tree:changes});
    // A previous worker may already have published this exact pair before recording its SHA.
    if (next.sha === current.tree.sha) return parent;
    const commit = await api('/git/commits', 'POST', {
      message,
      tree:next.sha, parents:[parent]
    });
    try {
      if (canPublish && !await canPublish()) return null;
      await api('/git/refs/heads/' + branch, 'PATCH', {sha:commit.sha, force:false});
      return commit.sha;
    } catch (error) {
      if (attempt || ![409, 422].includes(error.status)) throw error;
      parent = (await api('/git/ref/heads/' + branch)).object.sha;
    }
  }
}

async function removeFromGitHub(env, rows) {
  const api = github(env);
  const repo = await api('');
  const branch = repo.default_branch.split('/').map(encodeURIComponent).join('/');
  const parent = await branchHead(api, branch, repo, false);
  if (!parent) return;
  const paths = rows.flatMap(row => [row.object_key, row.object_key.replace(/\.[^.]+$/, '.json')]);
  await commitChanges(api, branch, parent, 'Remove photos from wall', async sha => {
    const changes = [];
    for (const path of paths) {
      try {
        await api('/contents/' + path + '?ref=' + encodeURIComponent(sha), 'HEAD');
        changes.push({path, mode:'100644', type:'blob', sha:null});
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    return changes;
  });
}

async function deletePhotos(request, env) {
  if (request.headers.get('Origin') !== new URL(request.url).origin) {
    throw new ApiError(403, '请从照片墙内删除照片。');
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) {
    throw new ApiError(415, '请从照片墙选择要删除的照片。');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, '请选择要删除的照片。');
  const chunks = [];
  let length = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 8192) {
      await reader.cancel();
      throw new ApiError(413, '每次最多删除 100 张照片。');
    }
    chunks.push(value);
  }
  const {ids} = await new Response(new Blob(chunks)).json().catch(() => ({})) || {};
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
      ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) || new Set(ids).size !== ids.length) {
    throw new ApiError(400, '请选择 1 至 100 张不同的照片。');
  }
  const db = env.WALL_DB;
  const selected = ids.map(() => '?').join(',');
  const match = 'p.ready=1 AND p.id IN (' + selected + ')';
  // D1 executes the batch atomically: a visible photo can never disappear without a cleanup job.
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO wall_photo_removals(id,object_key,archive_required,not_before)
      SELECT p.id,p.object_key,(p.commit_sha IS NOT NULL OR p.next_attempt!=0 OR p.lease_until!=0),
        CASE WHEN p.lease_until=0 THEN 0 ELSE p.lease_until+15000 END
      FROM wall_photos p WHERE ${match}`).bind(...ids),
    db.prepare(`INSERT INTO wall_photo_slots(content_id,photo_id)
      SELECT COALESCE(s.content_id,p.id),lower(hex(randomblob(32))) FROM wall_photos p
      LEFT JOIN wall_photo_slots s ON s.photo_id=p.id WHERE ${match}
      ON CONFLICT(content_id) DO UPDATE SET photo_id=excluded.photo_id`).bind(...ids),
    db.prepare('DELETE FROM wall_photos WHERE ready=1 AND id IN (' + selected + ')').bind(...ids)
  ]);
  try { await cleanLocalFiles(env); }
  catch { console.warn('photo-wall object removal pending'); }
  const pending = await db.prepare(`SELECT id FROM wall_photo_removals WHERE archive_required=1 AND id IN (${selected}) LIMIT 1`).bind(...ids).first();
  return {deleted:ids, backupPending:Boolean(pending)};
}

async function cleanLocalFiles(env) {
  const db = env.WALL_DB;
  const {results} = await db.prepare('SELECT cleanup_key,object_key FROM wall_photo_removals WHERE r2_done=0 LIMIT 100').all();
  if (!results.length) return;
  await env.WALL_PHOTOS.delete(results.map(row => row.object_key));
  // A late concurrent PUT queues a new cleanup key; an older deletion cannot acknowledge it.
  const keys = results.map(row => row.cleanup_key);
  const selected = keys.map(() => '?').join(',');
  await db.batch([
    db.prepare(`DELETE FROM wall_photo_removals WHERE archive_required=0 AND cleanup_key IN (${selected})`).bind(...keys),
    db.prepare(`UPDATE wall_photo_removals SET r2_done=1 WHERE cleanup_key IN (${selected})`).bind(...keys)
  ]);
}

async function syncPending(env, force = false) {
  await prepareDb(env.WALL_DB);
  await cleanLocalFiles(env);
  if (!githubReady(env)) return {configured:false, saved:0};
  const now = Date.now();
  const db = env.WALL_DB;
  const removals = await db.prepare(`SELECT id,object_key FROM wall_photo_removals WHERE
    archive_required=1 AND r2_done=1 AND not_before<=? ORDER BY not_before,id LIMIT 4`).bind(now).all();
  if (removals.results.length) {
    const ids = removals.results.map(row => row.id);
    const selected = ids.map(() => '?').join(',');
    try {
      await removeFromGitHub(env, removals.results);
      await db.prepare(`DELETE FROM wall_photo_removals WHERE r2_done=1 AND id IN (${selected})`).bind(...ids).run();
    } catch (error) {
      console.warn('photo-wall archive removal pending', error instanceof GitHubError ? error.status : 'retry');
      await db.prepare(`UPDATE wall_photo_removals SET not_before=? WHERE id IN (${selected})`).bind(Date.now()+60000,...ids).run();
    }
  }
  const candidates = await db.prepare(`SELECT * FROM wall_photos WHERE ready=1 AND commit_sha IS NULL
    AND lease_until < ? AND next_attempt <= ? ORDER BY next_attempt,created_at,id LIMIT 2`)
    .bind(now, force ? Number.MAX_SAFE_INTEGER : now).all();
  let saved = 0;
  for (const row of candidates.results) {
    const start = Date.now(), lease = start + 120000;
    const claim = await db.prepare(`UPDATE wall_photos SET lease_until=? WHERE id=? AND
      commit_sha IS NULL AND lease_until < ? AND next_attempt <= ? RETURNING id`)
      .bind(lease, row.id, start, force ? Number.MAX_SAFE_INTEGER : start).first();
    if (!claim) continue;
    try {
      const sha = await archive(env, row);
      if (sha) {
        const recorded = await db.prepare('UPDATE wall_photos SET commit_sha=?, lease_until=0 WHERE id=? AND lease_until=? RETURNING id')
          .bind(sha, row.id, lease).first();
        if (recorded) saved++;
      }
    } catch (error) {
      // Do not expose upstream details or tokens. Later visits / scheduled runs retry.
      console.warn('photo-wall archive pending', error instanceof GitHubError ? error.status : 'retry');
      await db.prepare('UPDATE wall_photos SET lease_until=0, next_attempt=? WHERE id=? AND lease_until=?')
        .bind(Date.now() + 60000, row.id, lease).run();
    }
  }
  return {configured:true, saved};
}

function scheduleSync(env, ctx) {
  if (githubReady(env) && ctx?.waitUntil) ctx.waitUntil(syncPending(env).catch(() => console.warn('photo-wall queue deferred')));
}

async function handleApi(request, env, ctx = {}) {
  try {
    const url = new URL(request.url);
    const { session, fromLink } = await authorize(request, env.WALL_KEY);
    if (request.method === 'POST' && !fromLink && request.headers.get('Origin') !== url.origin) {
      throw new ApiError(403, '请从照片墙内上传。');
    }
    await prepareDb(env.WALL_DB);
    if (url.pathname === '/api/photos') {
      if (request.method === 'GET') {
        const rows = await env.WALL_DB.prepare(`SELECT id,year,month,title,font,created_at,commit_sha FROM wall_photos
          WHERE ready=1 ORDER BY year,month,created_at,id`).all();
        const pending = rows.results.filter(row => !row.commit_sha).length;
        const removals = await env.WALL_DB.prepare('SELECT id FROM wall_photo_removals LIMIT 1').first();
        if (removals && ctx?.waitUntil) {
          ctx.waitUntil(syncPending(env).catch(() => console.warn('photo-wall cleanup deferred')));
        } else if (pending) scheduleSync(env, ctx);
        const cookie = '__Host-wall_session=' + session + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000';
        return json({photos:rows.results.map(publicPhoto), backup:{configured:githubReady(env),pending}},
          200, fromLink ? {'Set-Cookie':cookie} : {});
      }
      if (request.method === 'POST') {
        const result = await addPhoto(request, env);
        if (result.backup === 'pending') scheduleSync(env, ctx);
        return json(result, 201);
      }
      return json({error:'不支持的请求。'}, 405, {Allow:'GET, POST'});
    }
    if (url.pathname === '/api/photos/delete') {
      if (request.method !== 'POST') return json({error:'不支持的请求。'},405,{Allow:'POST'});
      const result = await deletePhotos(request, env);
      scheduleSync(env, ctx);
      return json(result);
    }
    if (url.pathname === '/api/sync' && request.method === 'POST') return json(await syncPending(env, true));
    const match = /^\/api\/photos\/([a-f0-9]{64})$/.exec(url.pathname);
    if (match && ['GET','HEAD'].includes(request.method)) {
      const row = await env.WALL_DB.prepare('SELECT object_key,ext FROM wall_photos WHERE id=? AND ready=1').bind(match[1]).first();
      if (!row) throw new ApiError(404, '照片不存在。');
      const item = request.method === 'HEAD' ? await env.WALL_PHOTOS.head(row.object_key) : await env.WALL_PHOTOS.get(row.object_key);
      if (!item) throw new ApiError(404, '未找到照片文件。');
      return new Response(request.method === 'HEAD' ? null : item.body, {
        headers:{...BASE_HEADERS,'Content-Type':MIME[row.ext],'Content-Length':String(item.size)}
      });
    }
    throw new ApiError(404, '未找到这个地址。');
  } catch (error) {
    if (error instanceof ApiError) return json({error:error.message}, error.status);
    console.error('photo-wall storage request failed');
    return json({error:'暂时无法连接照片存储，请稍后重试。'}, 503);
  }
}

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

async function accountSession(req,env) {
  const token=accountBearer(req);
  if (!token) return null;
  await accountSchema(env.WALL_DB);
  const row=await env.WALL_DB.prepare(`SELECT a.uid,a.role FROM wall_account_sessions AS s
    INNER JOIN wall_accounts AS a ON a.uid=s.uid WHERE s.token_hash=? AND s.expires>?`)
    .bind(await accountHmac(env,'session',token),Date.now()).first();
  return row ? {uid:row.uid,role:row.role} : null;
}

async function accountAction(req,env,action,data) {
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
async function resolveGitHubEnv(env) {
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

async function handleGitHubSetup(req,env,ctx={}) {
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


const pagesReads = ['GET','HEAD'];
const pagesRequestHeaders = ['authorization','content-type','idempotency-key'];
const pagesPrivate = {
  'Cache-Control':'private, no-store',
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'Vary':'Origin'
};

class PagesError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function pagesTarget(env) {
  let url;
  try { url = new URL(env.PAGES_URL); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new PagesError(503,'GitHub Pages 地址尚未配置。');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function pagesJson(data, status=200) {
  return Response.json(data,{status, headers:pagesPrivate});
}

async function pagesInput(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('Content-Type') || '')) {
    throw new PagesError(415,'请从照片墙的登录入口操作。');
  }
  if (Number(req.headers.get('Content-Length')) > 2048) throw new PagesError(413,'登录信息过长。');
  const reader = req.body?.getReader();
  if (!reader) throw new PagesError(400,'缺少登录信息。');
  const chunks = [];
  let length = 0;
  while (true) {
    const {done,value} = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 2048) {
      await reader.cancel();
      throw new PagesError(413,'登录信息过长。');
    }
    chunks.push(value);
  }
  try {
    const data = await new Response(new Blob(chunks)).json();
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  throw new PagesError(400,'登录信息无效，请从照片墙重新登录。');
}

async function pagesMedia(req,env,ctx,route) {
  if (!await accountSession(req,env)) throw new PagesError(401,'请登录照片墙。');

  const apiUrl = new URL('/api/'+route,new URL(req.url).origin);
  const headers = new Headers({Authorization:'Bearer '+env.WALL_KEY,Origin:apiUrl.origin});
  for (const key of ['content-type','content-length','idempotency-key']) {
    if (req.headers.has(key)) headers.set(key,req.headers.get(key));
  }
  const internal = new Request(apiUrl,{method:req.method,headers,
    ...(req.body ? {body:req.body,duplex:'half'} : {})});
  const runtime = route==='photos' || route==='photos/delete' ? await resolveGitHubEnv(env) : env;
  const response = await handleApi(internal,runtime,ctx);
  const result = new Response(response.body,response);
  result.headers.delete('Set-Cookie');
  return result;
}

async function handlePages(req, env, ctx={}) {
  const url = new URL(req.url);
  const route = url.pathname.slice('/api/pages/'.length);
  const origin = req.headers.get('Origin');
  let cors;
  let response;
  try {
    const site = url.origin;
    const isRead = pagesReads.includes(req.method);
    const sameOriginRead = !origin && isRead && (
      req.headers.get('Sec-Fetch-Site') === 'same-origin' ||
      req.headers.get('Referer')?.startsWith(site+'/')
    );
    if (origin !== site && !sameOriginRead && origin !== pagesTarget(env).origin) {
      throw new PagesError(403,'当前入口无权访问照片墙。');
    }
    cors = origin;
    let methods;
    const accountRoute = ['register','login','logout'].includes(route);
    if (accountRoute || route==='photos/delete') methods=['POST'];
    else if (route==='photos') methods=['GET','POST'];
    else if (/^photos\/[a-f0-9]{64}$/.test(route)) methods=pagesReads;
    else throw new PagesError(404,'没有这个地址。');

    if (req.method==='OPTIONS') {
      const requested = (req.headers.get('Access-Control-Request-Headers')||'').toLowerCase()
        .split(',').map(h=>h.trim()).filter(Boolean);
      if (!methods.includes(req.headers.get('Access-Control-Request-Method')) ||
          requested.some(header=>!pagesRequestHeaders.includes(header))) throw new PagesError(403,'不支持的跨站请求。');
      response = new Response(null,{status:204,headers:{...pagesPrivate,
        'Access-Control-Allow-Methods':methods.join(', '),
        'Access-Control-Allow-Headers':pagesRequestHeaders.join(', '),
        'Access-Control-Max-Age':'300',
        'Vary':'Origin, Access-Control-Request-Method, Access-Control-Request-Headers'}});
    } else {
      if (!methods.includes(req.method)) throw new PagesError(405,'不支持的操作。');
      if (accountRoute) {
        const data = route==='logout' ? null : await pagesInput(req);
        response = pagesJson(await accountAction(req,env,route,data));
      } else {
        response = await pagesMedia(req,env,ctx,route);
      }
    }
  } catch (error) {
    response = (error instanceof PagesError || error.accountError) ? pagesJson({error:error.message},error.status)
      : pagesJson({error:'暂时无法读取照片墙，请稍后重试。'},503);
    if (response.status===429) response.headers.set('Retry-After','900');
  }
  if (cors) {
    response.headers.set('Access-Control-Allow-Origin',cors);
    response.headers.set('Cross-Origin-Resource-Policy','cross-origin');
    if (req.method!=='OPTIONS') response.headers.set('Vary','Origin');
  }
  return response;
}

const wallApplication = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path.startsWith('/api/pages/')) return handlePages(request, env, ctx);
    if (path.startsWith('/api/admin/github/') || path.startsWith('/github/')) {
      return handleGitHubSetup(request, env, ctx);
    }
    if (path.startsWith('/api/')) return new Response(null, {status:404, headers:{'Cache-Control':'no-store'}});
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response(null, {status:405, headers:{Allow:'GET, HEAD'}});
    }
    if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n');
    if (['/','/index.html','/join','/join.html','/pages-login','/pages-login.html'].includes(path)) {
      let target;
      try { target = new URL(env.PAGES_URL); } catch {}
      if (!target || target.protocol !== 'https:' || target.username || target.password || target.search || target.hash) {
        return new Response('照片墙入口尚未配置。', {status:503, headers:{'Cache-Control':'no-store'}});
      }
      if (!target.pathname.endsWith('/')) target.pathname += '/';
      // An explicit empty fragment prevents browsers from copying a legacy invitation fragment.
      return new Response(null, {status:302, headers:{
        Location:target.href+'#', 'Referrer-Policy':'no-referrer', 'Cache-Control':'no-store'
      }});
    }
    if (path !== '/connect' && path !== '/connect.html') return new Response(null, {status:404});
    return new Response(request.method === 'HEAD' ? null : connectHtml, {headers:{
      'Content-Type':'text/html; charset=utf-8', 'Content-Security-Policy':connectPolicy,
      'X-Frame-Options':'DENY', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
      'X-Robots-Tag':'noindex, nofollow', 'Cache-Control':'private, no-store'
    }});
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(resolveGitHubEnv(env).then(runtime => syncPending(runtime)));
  }
};

const photoChunkSize = 256 * 1024;
const chunksPerRequest = 4;
const photoMaxSize = 8 * 1024 * 1024;
const photoSchemas = new WeakMap();

function photoSchema(db) {
  if (!photoSchemas.has(db)) {
    const statements = [
      'CREATE TABLE IF NOT EXISTS wall_file_versions (revision TEXT PRIMARY KEY, path TEXT NOT NULL, created INTEGER NOT NULL, published INTEGER NOT NULL DEFAULT 0)',
      'CREATE INDEX IF NOT EXISTS wall_file_staged ON wall_file_versions(published,created)',
      'CREATE INDEX IF NOT EXISTS wall_file_revisions ON wall_file_versions(path,published)',
      'CREATE TABLE IF NOT EXISTS wall_file_parts (revision TEXT NOT NULL REFERENCES wall_file_versions(revision) ON DELETE CASCADE, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(revision,part)) WITHOUT ROWID',
      'CREATE TABLE IF NOT EXISTS wall_file_heads (path TEXT PRIMARY KEY, revision TEXT NOT NULL REFERENCES wall_file_versions(revision) ON DELETE CASCADE, size INTEGER NOT NULL, mime TEXT NOT NULL)'
    ];
    const ready=db.batch(statements.map(sql=>db.prepare(sql))).catch(error=>{photoSchemas.delete(db);throw error;});
    photoSchemas.set(db,ready);
  }
  return photoSchemas.get(db);
}

function d1Photos(db) {
  async function metadata(path) {
    await photoSchema(db);
    return db.prepare('SELECT revision,size,mime FROM wall_file_heads WHERE path=?').bind(path).first();
  }
  return {
    async put(path, data, options={}) {
      const bytes=data instanceof Uint8Array ? new Uint8Array(data.buffer,data.byteOffset,data.byteLength) : new Uint8Array(data);
      if (!bytes.length || bytes.length>photoMaxSize) throw new RangeError('Invalid photo size');
      await photoSchema(db);
      const revision=crypto.randomUUID(), mime=options.httpMetadata?.contentType || 'application/octet-stream';
      // Old unfinished uploads are invisible and can be reclaimed if an invocation was interrupted.
      await db.batch([
        db.prepare('DELETE FROM wall_file_versions WHERE revision IN (SELECT revision FROM wall_file_versions WHERE published=0 AND created<? ORDER BY created LIMIT 4)').bind(Date.now()-86400000),
        db.prepare('INSERT INTO wall_file_versions(revision,path,created) VALUES(?,?,?)').bind(revision,path,Date.now())
      ]);
      try {
        const count=Math.ceil(bytes.length/photoChunkSize);
        for (let first=0;first<count;first+=chunksPerRequest) {
          const inserts=[];
          for (let part=first;part<Math.min(count,first+chunksPerRequest);part++) {
            const piece=bytes.slice(part*photoChunkSize,(part+1)*photoChunkSize);
            inserts.push(db.prepare('INSERT INTO wall_file_parts(revision,part,bytes) VALUES(?,?,?)')
              .bind(revision,part,piece.buffer));
          }
          await db.batch(inserts);
        }
        // Every part is durable now. Publish the new head and remove only superseded committed versions.
        await db.batch([
          db.prepare('UPDATE wall_file_versions SET published=1 WHERE revision=?').bind(revision),
          db.prepare('INSERT INTO wall_file_heads(path,revision,size,mime) VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET revision=excluded.revision,size=excluded.size,mime=excluded.mime').bind(path,revision,bytes.length,mime),
          db.prepare('DELETE FROM wall_file_versions WHERE path=? AND published=1 AND revision<>?').bind(path,revision)
        ]);
      } catch (error) {
        // A write that committed before a network timeout must survive the cleanup attempt.
        try { await db.prepare('DELETE FROM wall_file_versions WHERE revision=? AND published=0').bind(revision).run(); } catch {}
        throw error;
      }
    },
    async head(path) {
      const row=await metadata(path);
      return row ? {size:row.size,httpMetadata:{contentType:row.mime}} : null;
    },
    async get(path) {
      let row=await metadata(path);
      for (let attempt=0;row && attempt<3;attempt++) {
        const bytes=new Uint8Array(row.size), count=Math.ceil(row.size/photoChunkSize);
        let offset=0;
        for (let first=0;first<count;first+=chunksPerRequest) {
          const end=Math.min(count,first+chunksPerRequest);
          const {results}=await db.prepare('SELECT part,bytes FROM wall_file_parts WHERE revision=? AND part>=? AND part<? ORDER BY part')
            .bind(row.revision,first,end).all();
          if (results.length!==end-first) break;
          for (const [i,part] of results.entries()) {
            const data=part.bytes instanceof ArrayBuffer ? new Uint8Array(part.bytes) : part.bytes;
            if (part.part!==first+i || data.length!==Math.min(photoChunkSize,row.size-offset)) throw new Error('Invalid stored photo part');
            bytes.set(data,offset);
            offset+=data.length;
          }
        }
        if (offset===row.size) return {size:row.size,httpMetadata:{contentType:row.mime},body:bytes,arrayBuffer:async()=>bytes.buffer};
        // A delete or overwrite during the read can remove the old revision, never mix its bytes with another.
        const current=await metadata(path);
        if (current?.revision===row.revision) throw new Error('Incomplete stored photo');
        row=current;
      }
      if (!row) return null;
      throw new Error('Photo changed during read');
    },
    async delete(paths) {
      const keys=Array.isArray(paths) ? [...new Set(paths)] : [paths];
      if (!keys.length) return;
      await photoSchema(db);
      const removals=[];
      for (let offset=0;offset<keys.length;offset+=100) {
        const group=keys.slice(offset,offset+100);
        const slots=group.map(()=>'?').join(',');
        // Cascades also remove heads and staged parts. A superseded in-flight PUT cannot publish.
        removals.push(db.prepare('DELETE FROM wall_file_versions WHERE path IN ('+slots+')').bind(...group));
      }
      await db.batch(removals);
    }
  };
}

function independentRuntime(env) {
  return Object.create(env,{WALL_PHOTOS:{value:d1Photos(env.WALL_DB)}});
}

// The packaging step embeds only the expected public assets, their MIME types and digests.
const independentFrontendFiles = null;

async function previewAsset(request,assets) {
  if (!independentFrontendFiles || !assets || !['GET','HEAD'].includes(request.method)) return null;
  const url=new URL(request.url);
  const route=url.pathname==='/index.html' ? '/' : url.pathname;
  if (!Object.hasOwn(independentFrontendFiles,route)) return null;
  const [type,checksum]=independentFrontendFiles[route];
  // Do not forward invitation queries, credentials or any other browser headers to static storage.
  let content;
  try {
    const result=await assets.fetch(new Request(new URL(route,url.origin),{redirect:'manual'}));
    if (result.status!==200) {await result.body?.cancel();return null;}
    content=await result.arrayBuffer();
  } catch {return null;}
  // Static hosts may return an HTML fallback with HTTP 200 for missing files or directories.
  if (await digest(content)!==checksum) return null;
  return new Response(request.method==='HEAD'?null:content,{headers:{
    'Content-Type':type, 'Content-Length':String(content.byteLength),
    'Cache-Control':'no-cache', 'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
    'Cross-Origin-Resource-Policy':'same-origin', 'Content-Security-Policy':"frame-ancestors 'none'",
    'X-Frame-Options':'DENY'
  }});
}

export default {
  async fetch(request,env,ctx) {
    const asset=await previewAsset(request,env.ASSETS);
    if (asset) return asset;
    return wallApplication.fetch(request,independentRuntime(env),ctx);
  },
  async scheduled(event,env,ctx) {
    return wallApplication.scheduled(event,independentRuntime(env),ctx);
  }
};
