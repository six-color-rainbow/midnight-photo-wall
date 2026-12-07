'use strict';

(() => {
  const apiOrigin = 'https://midnight-prints-for-two.l-zheli.chatgpt.site';
  const scope = location.pathname.replace(/\/index\.html$/, '/').replace(/\/?$/, '/');
  const prefix = 'photo-wall:' + scope + ':';
  const keyPattern = /^[A-Za-z0-9_-]{43}$/;
  const mediaPath = /^\/api\/photos\/[0-9a-f]{64}$/;
  const $ = id => document.getElementById(id);
  const form = $('account-form');
  const email = $('account-email');
  const password = $('account-password');
  const images = new Map();
  let loginCopy = '';
  let invite = '';
  let registering = false;
  let busy = false;
  let expiryTimer;
  let session;
  let activeImages = 0;

  function read(key) {
    try { return JSON.parse(sessionStorage.getItem(prefix + key)); }
    catch { return null; }
  }

  function forget(key) {
    try { sessionStorage.removeItem(prefix + key); } catch {}
  }

  function backend(path, init) {
    return fetch(apiOrigin + path, {...init, credentials:'omit', redirect:'error', mode:'cors',
      referrerPolicy:'no-referrer', cache:'no-store'});
  }

  function validSession(value) {
    return Boolean(value && (value.role === 'owner' || value.role === 'guest') &&
      typeof value.token === 'string' && keyPattern.test(value.token) &&
      Number.isFinite(value.expiresAt) && value.expiresAt > Date.now());
  }

  function updateForm() {
    $('state-title').textContent = registering ? '加入我们的照片墙' : '登录我们的照片墙';
    $('account-submit').textContent = busy ? '请稍候…' : (registering ? '注册并进入' : '登录');
    $('account-switch').textContent = registering ? '已有账号？登录' : '使用邀请注册';
    $('account-switch').hidden = !invite;
    $('account-hint').hidden = !registering;
    password.autocomplete = registering ? 'new-password' : 'current-password';
    for (const control of form.elements) control.disabled = busy;
  }

  function authError(message = '') {
    $('account-error').textContent = message;
    $('account-error').hidden = !message;
  }

  function showAuth() {
    document.body.classList.add('signed-out');
    $('account-footer').hidden = true;
    form.hidden = false;
    updateForm();
    return {title:$('state-title').textContent, copy:loginCopy};
  }

  function showMember() {
    document.body.classList.remove('signed-out');
    form.hidden = true;
    $('account-footer').hidden = false;
  }

  function expire(message, notify) {
    const hadSession = Boolean(session);
    clearTimeout(expiryTimer);
    session = null;
    forget('session');
    releaseImages();
    if (hadSession) loginCopy = message;
    if (notify && hadSession) window.dispatchEvent(new Event('wall-login-required'));
  }

  function setSession(value) {
    clearTimeout(expiryTimer);
    session = value;
    if (validSession(value)) {
      expiryTimer = setTimeout(() => expire('登录已过期，请重新登录。', true), value.expiresAt - Date.now());
    } else if (value) {
      expire('请用照片墙的邮箱和密码重新登录。', false);
    }
  }

  const fragment = new URLSearchParams(location.hash.slice(1));
  invite = read('invite');
  if (typeof invite !== 'string' || !keyPattern.test(invite)) invite = '';
  if (['invite','state','code','k'].some(name => fragment.has(name))) {
    history.replaceState(null, '', location.pathname + location.search);
    if (fragment.has('invite')) {
      const incoming = fragment.get('invite');
      if (Array.from(fragment).length === 1 && keyPattern.test(incoming)) {
        invite = incoming;
        try { sessionStorage.setItem(prefix + 'invite', JSON.stringify(invite)); } catch {}
      } else {
        invite = '';
        forget('invite');
        loginCopy = '邀请链接不完整，请重新打开对方发来的链接。';
      }
    }
  }
  forget('login');
  registering = Boolean(invite);

  $('account-switch').addEventListener('click', () => {
    if (busy || !invite) return;
    registering = !registering;
    password.value = '';
    loginCopy = '';
    $('state-copy').hidden = true;
    authError();
    updateForm();
    if (email.value) password.focus();
    else email.focus();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !form.reportValidity()) return;
    const secret = password.value;
    const length = [...secret].length;
    if (registering && (length < 10 || length > 128)) {
      authError('请设置 10 至 128 个字符的密码。');
      password.focus();
      return;
    }
    const data = {email:email.value.trim().toLowerCase(), password:secret};
    if (registering) data.invite = invite;
    authError();
    busy = true;
    updateForm();
    try {
      const response = await backend(registering ? '/api/pages/register' : '/api/pages/login', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (registering && (response.status === 403 || response.status === 409)) {
          if (response.status === 403) {
            forget('invite');
            invite = '';
          }
          registering = false;
          password.value = '';
        }
        authError(typeof result.error === 'string' ? result.error :
          response.status === 429 ? '尝试次数较多，请稍后重试。' : '未能进入照片墙，请重试。');
        return;
      }
      if (!validSession(result)) throw new Error();
      setSession({token:result.token, expiresAt:result.expiresAt, role:result.role});
      try { sessionStorage.setItem(prefix + 'session', JSON.stringify(session)); } catch {}
      forget('invite');
      invite = '';
      registering = false;
      loginCopy = '';
      form.reset();
      showMember();
      window.dispatchEvent(new Event('wall-session-changed'));
    } catch {
      authError('暂时无法连接照片墙，请检查网络后重试。');
    } finally {
      busy = false;
      if (!form.hidden) updateForm();
      else for (const control of form.elements) control.disabled = false;
    }
  });

  $('account-logout').addEventListener('click', () => {
    const token = session?.token;
    if (!token) return;
    expire('已在此窗口退出。', true);
    form.reset();
    authError();
    backend('/api/pages/logout', {method:'POST', keepalive:true, headers:{Authorization:'Bearer ' + token}}).catch(() => {});
  });

  async function request(path, init = {}) {
    const method = (init.method || 'GET').toUpperCase();
    const isList = path === '/api/photos' && method === 'GET';
    const allowed = isList || (path === '/api/photos' || path === '/api/photos/delete') && method === 'POST'
      || mediaPath.test(path) && method === 'GET';
    if (!allowed) throw new Error('照片请求地址无效。');
    if (!validSession(session)) {
      expire('登录已过期，请重新登录。', !isList);
      return new Response(JSON.stringify({error:loginCopy}), {status:401, headers:{'Content-Type':'application/json'}});
    }
    const token = session.token;
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + token);
    const response = await backend('/api/pages/' + path.slice('/api/'.length), {...init, method, headers});
    if (session?.token !== token) return new Response(null, {status:401});
    if (response.status === 401 || response.status === 403) {
      expire('登录已过期，请重新登录。', !isList);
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

  window.addEventListener('pagehide', event => {
    releaseImages();
    password.value = '';
    if (event.persisted) window.dispatchEvent(new Event('wall-login-required'));
  });
  window.addEventListener('online', () => {
    for (const entry of images.values()) {
      if (!entry.url && !entry.controller) entry.tried = false;
    }
    pumpImages();
  });
  setSession(read('session'));
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      setSession(read('session'));
      window.dispatchEvent(new Event('wall-session-changed'));
    }
  });
  window.photoWallClient = {request, attachImage, releaseImages, showAuth, showMember};
})();
