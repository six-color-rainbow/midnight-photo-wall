export default {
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
