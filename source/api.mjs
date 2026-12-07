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

export function isPrivateBackupRepo(repo) {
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

export async function syncPending(env, force = false) {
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

export async function handleApi(request, env, ctx = {}) {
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
