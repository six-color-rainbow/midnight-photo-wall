'use strict';

(() => {
  const apiOrigin = 'https://midnight-prints-for-two.l-zheli.chatgpt.site';
  const scope = location.pathname.replace(/\/index\.html$/, '/').replace(/\/?$/, '/');
  const prefix = 'photo-wall:' + scope + ':';
  const keyPattern = /^[A-Za-z0-9_-]{43}$/;
  const mediaPath = /^\/api\/photos\/[0-9a-f]{64}$/;
  const login = document.getElementById('pages-login');
  const images = new Map();
  let loginCopy = '用已加入这面照片墙的账号登录。';
  let session;
  let activeImages = 0;

  function read(key) {
    try { return JSON.parse(sessionStorage.getItem(prefix + key)); }
    catch { return null; }
  }

  function forget(key) {
    try { sessionStorage.removeItem(prefix + key); } catch {}
  }

  function encode(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  login.addEventListener('click', async () => {
    if (login.disabled) return;
    login.disabled = true;
    try {
      const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
      const state = encode(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = encode(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      sessionStorage.setItem(prefix + 'login', JSON.stringify({state, verifier, time:Date.now()}));
      const target = new URL('/pages-login', apiOrigin);
      target.search = new URLSearchParams({state, challenge}).toString();
      window.top.location.href = target.href;
    } catch {
      loginCopy = '请在允许临时存储的浏览器窗口打开照片墙后登录。';
      document.getElementById('state-copy').textContent = loginCopy;
      login.disabled = false;
    }
  });

  function backend(path, init) {
    return fetch(apiOrigin + path, {...init, credentials:'omit', redirect:'error', mode:'cors',
      referrerPolicy:'no-referrer', cache:'no-store'});
  }

  function validSession(value) {
    return value && typeof value.token === 'string' && keyPattern.test(value.token)
      && Number.isFinite(value.expiresAt) && value.expiresAt > Date.now();
  }

  async function initialize() {
    session = read('session');
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (!fragment.has('code') && !fragment.has('state')) return;
    const pending = read('login');
    // Remove the single-use code from the address and history before any network request.
    history.replaceState(null, '', location.pathname + location.search);
    forget('login');
    forget('session');
    session = null;
    const code = fragment.get('code'), state = fragment.get('state');
    if (Array.from(fragment).length !== 2 || !keyPattern.test(code || '') || !keyPattern.test(state || '')
        || !pending || pending.state !== state || !keyPattern.test(pending.verifier || '')
        || !Number.isFinite(pending.time) || Date.now() - pending.time > 30 * 60 * 1000 || pending.time > Date.now()) {
      loginCopy = '这次登录链接已失效，请在当前窗口重新登录。';
      return;
    }
    try {
      const response = await backend('/api/pages/exchange', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({code, state, verifier:pending.verifier})});
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!validSession(result)) throw new Error();
      session = {token:result.token, expiresAt:result.expiresAt};
      sessionStorage.setItem(prefix + 'session', JSON.stringify(session));
    } catch {
      session = null;
      loginCopy = '这次登录未能完成，请检查网络后重新登录。';
    }
  }

  const ready = initialize();
  function expire(message, notify) {
    const hadSession = Boolean(session);
    session = null;
    forget('session');
    if (hadSession) {
      loginCopy = message;
      if (notify) window.dispatchEvent(new Event('wall-login-required'));
    }
  }

  async function request(path, init = {}) {
    const method = (init.method || 'GET').toUpperCase();
    const isList = path === '/api/photos' && method === 'GET';
    const allowed = isList || (path === '/api/photos' || path === '/api/photos/delete') && method === 'POST'
      || mediaPath.test(path) && method === 'GET';
    if (!allowed) throw new Error('照片请求地址无效。');
    await ready;
    if (!validSession(session)) {
      expire('登录已过期，请重新登录。', !isList);
      return new Response(JSON.stringify({error:loginCopy}), {status:401, headers:{'Content-Type':'application/json'}});
    }
    const token = session.token;
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + token);
    const response = await backend('/api/pages/' + path.slice('/api/'.length), {...init, method, headers});
    if ((response.status === 401 || response.status === 403) && session?.token === token) {
      expire(response.status === 403 ? '请通过专属邀请链接加入照片墙后重新登录。' : '登录已过期，请重新登录。', !isList);
    }
    return response;
  }

  function dropImage(image, entry) {
    entry.controller?.abort();
    entry.controller = null;
    if (entry.url) {
      image.removeAttribute('src');
      URL.revokeObjectURL(entry.url);
      entry.url = '';
    }
  }

  async function loadImage(image, entry) {
    const controller = new AbortController();
    entry.controller = controller;
    activeImages++;
    try {
      const response = await request(entry.path, {signal:controller.signal});
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (controller.signal.aborted || !/^image\/(jpeg|png|webp)$/.test(blob.type)) return;
      entry.url = URL.createObjectURL(blob);
      image.alt = '';
      image.src = entry.url;
    } catch {
      if (!controller.signal.aborted) image.alt = '照片暂时无法加载';
    } finally {
      if (entry.controller === controller) entry.controller = null;
      activeImages--;
      pumpImages();
    }
  }

  function pumpImages() {
    for (const [image, entry] of images) {
      if (activeImages >= 4) return;
      if (entry.wanted && !entry.tried) {
        entry.tried = true;
        loadImage(image, entry);
      }
    }
  }

  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      const entry = images.get(target);
      if (!entry) continue;
      entry.wanted = isIntersecting;
      if (!isIntersecting) {
        dropImage(target, entry);
        entry.tried = false;
      }
    }
    pumpImages();
  }, {rootMargin:'700px 0px'});

  function attachImage(image, photo) {
    const path = '/api/photos/' + photo.id;
    if (path !== photo.url || !mediaPath.test(path)) return;
    images.set(image, {path, wanted:!observer, tried:false, url:'', controller:null});
    if (observer) observer.observe(image);
    else pumpImages();
  }

  function releaseImages() {
    observer?.disconnect();
    for (const [image, entry] of images) dropImage(image, entry);
    images.clear();
  }

  window.addEventListener('pagehide', event => { if (!event.persisted) releaseImages(); });
  window.addEventListener('online', () => {
    for (const entry of images.values()) {
      if (!entry.url && !entry.controller) entry.tried = false;
    }
    pumpImages();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      session = read('session');
      login.disabled = false;
      login.hidden = validSession(session);
      window.dispatchEvent(new Event('wall-login-required'));
    }
  });
  window.photoWallClient = {request, attachImage, releaseImages, loginMessage() {
    login.hidden = false;
    return loginCopy;
  }};
})();
