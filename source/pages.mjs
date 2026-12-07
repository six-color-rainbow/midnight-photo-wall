import {accountAction, accountSession} from './accounts.mjs';
import {handleApi} from './api.mjs';
import {resolveGitHubEnv} from './github-setup.mjs';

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

export async function handlePages(req, env, ctx={}) {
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
