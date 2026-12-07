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
