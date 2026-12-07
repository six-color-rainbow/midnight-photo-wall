'use strict';

const $ = (id) => document.getElementById(id);
const form = $('photo-form');
const dialog = $('add-dialog');
const fileInput = $('file');
const openButton = $('open-add');
const selectButton = $('select-photos');
const deleteButton = $('delete-photos');
const deleteDialog = $('delete-dialog');
const state = $('state');
const photoWall = $('months');
const wallClient = window.photoWallClient;
const fontIds = new Set(['pen', 'brush', 'playful']);
const supportedImages = new Set(['image/jpeg', 'image/png', 'image/webp']);
const maxUpload = 8 * 1024 * 1024;
let listRevision = 0;
let savedList = null;
let currentPhotos = [];
let selecting = false;
let deleting = false;
const selectedIds = new Set();
let initialPositioned = false;
let hasAccess = false;
let uploadInFlight = false;
let previewUrl = '';
let requestKey = '';
let noticeTimer;

openButton.disabled = true;

function wallRequest(path, init) {
  return wallClient ? wallClient.request(path, init) : fetch(path, init);
}

function newRequestKey() {
  return crypto.randomUUID();
}

function stateMessage(title, copy = '') {
  $('state-title').textContent = title;
  $('state-copy').textContent = copy;
  $('state-copy').hidden = !copy;
  state.hidden = false;
}

function announce(message) {
  clearTimeout(noticeTimer);
  $('notice').textContent = message;
  $('notice').hidden = false;
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 4300);
}

function formError(message) {
  $('form-error').textContent = message;
  $('form-error').hidden = !message;
}

function monthId(year, month) {
  return 'month-' + year + '-' + month;
}

function createMonth(year, month) {
  const section = document.createElement('section');
  section.className = 'month-group';
  section.id = monthId(year, month);
  const label = document.createElement('h2');
  label.className = 'month-label';
  const date = document.createElement('time');
  date.dateTime = String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0');
  const y = document.createElement('span');
  y.className = 'year-label';
  y.textContent = year + ' 年';
  const m = document.createElement('span');
  m.className = 'month-number';
  m.textContent = String(month).padStart(2, '0');
  const u = document.createElement('span');
  u.className = 'month-unit';
  u.textContent = '月';
  date.append(y, m, u);
  label.append(date);
  const frames = document.createElement('div');
  frames.className = 'frames';
  section.append(label, frames);
  return {section, frames};
}

function photoFrame(photo) {
  const card = document.createElement('figure');
  card.className = 'polaroid';
  card.dataset.photoId = photo.id;
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  if (wallClient) wallClient.attachImage(image, photo);
  else {
    const url = new URL(photo.url, location.origin);
    if (url.origin === location.origin) image.src = url.href;
  }
  const caption = document.createElement('figcaption');
  caption.className = 'font-' + (fontIds.has(photo.font) ? photo.font : 'pen');
  caption.textContent = photo.title;
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.className = 'frame-select';
  pick.setAttribute('aria-label', '选择照片：' + photo.title);
  pick.setAttribute('aria-pressed', String(selectedIds.has(photo.id)));
  pick.addEventListener('click', () => {
    if (!selecting || deleting) return;
    if (selectedIds.has(photo.id)) selectedIds.delete(photo.id);
    else selectedIds.add(photo.id);
    pick.setAttribute('aria-pressed', String(selectedIds.has(photo.id)));
    updateActions();
  });
  card.append(image, caption, pick);
  return card;
}

function updateActions() {
  selectButton.hidden = !hasAccess || !currentPhotos.length;
  selectButton.disabled = deleting;
  selectButton.textContent = selecting ? '取消选择' : '选择照片';
  selectButton.setAttribute('aria-pressed', String(selecting));
  photoWall.classList.toggle('selecting', selecting);
  openButton.hidden = selecting;
  deleteButton.hidden = !selecting;
  deleteButton.disabled = deleting || !selectedIds.size;
  deleteButton.textContent = selectedIds.size ? '删除照片（' + selectedIds.size + '）' : '删除照片';
}

function endSelection() {
  selecting = false;
  selectedIds.clear();
  for (const button of photoWall.querySelectorAll('.frame-select[aria-pressed="true"]')) {
    button.setAttribute('aria-pressed', 'false');
  }
  updateActions();
}

selectButton.addEventListener('click', () => {
  if (selecting) endSelection();
  else {
    selecting = true;
    updateActions();
  }
});

function describeDeletion() {
  $('delete-summary').textContent = '从两个人的照片墙删除选中的 ' + selectedIds.size + ' 张照片？';
}

deleteButton.addEventListener('click', () => {
  if (!hasAccess || !selectedIds.size || deleting) return;
  describeDeletion();
  $('delete-error').hidden = true;
  deleteDialog.showModal();
});
$('keep-photos').addEventListener('click', () => deleteDialog.close());
deleteDialog.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });

$('confirm-delete').addEventListener('click', async () => {
  if (deleting || !hasAccess || !selectedIds.size) return;
  const ids = [...selectedIds];
  const removed = new Set();
  let backupPending = false;
  deleting = true;
  listRevision++;
  updateActions();
  $('delete-error').hidden = true;
  $('keep-photos').disabled = $('confirm-delete').disabled = true;
  $('confirm-delete').textContent = '正在删除…';
  try {
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100);
      const response = await wallRequest('/api/photos/delete', {
        method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ids:batch})
      });
      if (!response.ok) throw new Error(await readMessage(response, '删除未完成，请重试。'));
      const result = await response.json();
      if (!Array.isArray(result.deleted)) throw new Error('暂时无法确认删除结果，请重试。');
      backupPending ||= result.backupPending === true;
      for (const id of result.deleted) removed.add(id);
    }
    renderPhotos(currentPhotos.filter(photo => !removed.has(photo.id)));
    endSelection();
    deleteDialog.close();
    const summary = removed.size ? '已删除 ' + removed.size + ' 张照片。' : '选中的照片已被移除。';
    announce(summary + (backupPending ? '正在等待 GitHub 同步。' : ''));
  } catch (error) {
    const message = error instanceof TypeError ? '网络连接中断，请检查网络后重试。' : error.message;
    $('delete-error').textContent = removed.size ? '已删除 ' + removed.size + ' 张。' + message : message;
    $('delete-error').hidden = false;
  } finally {
    deleting = false;
    $('keep-photos').disabled = $('confirm-delete').disabled = false;
    $('confirm-delete').textContent = '确认删除';
    if (deleteDialog.open) renderPhotos(currentPhotos.filter(photo => !removed.has(photo.id)));
    updateActions();
    if (!deleteDialog.open) (selectButton.hidden ? openButton : selectButton).focus();
    await loadPhotos();
  }
});

function scrollToMonth(id) {
  requestAnimationFrame(() => {
    document.getElementById(id)?.scrollIntoView({block: 'start', behavior: 'instant'});
  });
}

function renderPhotos(photos, focusMonth) {
  const sorted = [...photos].sort((a, b) =>
    a.year - b.year || a.month - b.month ||
    String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id))
  );
  const signature = JSON.stringify(sorted);
  currentPhotos = sorted;
  const currentIds = new Set(sorted.map(photo => photo.id));
  for (const id of selectedIds) {
    if (!currentIds.has(id)) selectedIds.delete(id);
  }
  if (!sorted.length) selecting = false;
  if (savedList !== signature) {
    const top = document.querySelector('.mast').getBoundingClientRect().bottom;
    const anchor = [...photoWall.querySelectorAll('figure')].find((c) => c.getBoundingClientRect().bottom > top);
    const previousY = anchor?.getBoundingClientRect().top;
    wallClient?.releaseImages();
    const fragment = document.createDocumentFragment();
    let lastMonth = '', frames, restoredAnchor;
    for (const photo of sorted) {
      const id = monthId(photo.year, photo.month);
      if (lastMonth !== id) {
        const month = createMonth(photo.year, photo.month);
        fragment.append(month.section);
        frames = month.frames;
        lastMonth = id;
      }
      const card = photoFrame(photo);
      frames.append(card);
      if (anchor && anchor.dataset.photoId === card.dataset.photoId) restoredAnchor = card;
    }
    photoWall.replaceChildren(fragment);
    if (restoredAnchor && !focusMonth) {
      window.scrollBy(0, restoredAnchor.getBoundingClientRect().top - previousY);
    }
    savedList = signature;
  }
  state.hidden = sorted.length > 0;
  if (!sorted.length) stateMessage('把第一张回忆贴在这里');
  if (deleteDialog.open && !deleting) {
    if (selectedIds.size) describeDeletion();
    else deleteDialog.close();
  }
  updateActions();
  if (focusMonth) scrollToMonth(focusMonth);
  else if (!initialPositioned && sorted.length) {
    const latest = sorted.at(-1);
    scrollToMonth(monthId(latest.year, latest.month));
  }
  initialPositioned = true;
}

async function readMessage(response, fallback) {
  const data = await response.json().catch(() => ({}));
  return typeof data.error === 'string' ? data.error : typeof data.message === 'string' ? data.message : fallback;
}

function lockWall(status) {
  listRevision++;
  wallClient?.releaseImages();
  photoWall.replaceChildren();
  if (deleteDialog.open) deleteDialog.close();
  if (dialog.open) dialog.close();
  if (wallClient && hasAccess) {
    form.reset();
    resetPreview();
    $('notice').textContent = '';
    $('notice').hidden = true;
  }
  savedList = null;
  currentPhotos = [];
  hasAccess = false;
  initialPositioned = false;
  openButton.disabled = true;
  endSelection();
  if (wallClient) {
    const {title, copy} = wallClient.showAuth();
    stateMessage(title, copy);
  } else if (status === 401) stateMessage('请先登录照片墙', '请打开专属邀请链接，用你的成员邮箱注册或登录。');
  else stateMessage('这是一面私人的照片墙', '当前账号还没有加入，请通过专属邀请链接接受邀请。');
}

async function loadPhotos(focusMonth = '') {
  const revision = ++listRevision;
  try {
    const response = await wallRequest('/api/photos', {cache: 'no-store', credentials: 'same-origin'});
    if (revision !== listRevision) return false;
    if (response.status === 401 || response.status === 403) {
      lockWall(response.status);
      return false;
    }
    if (!response.ok) throw new Error(await readMessage(response, '网络连接中断，请稍后刷新页面。'));
    const data = await response.json();
    if (revision !== listRevision) return false;
    if (!Array.isArray(data.photos)) throw new Error('照片列表暂时无法读取，请稍后刷新。');
    hasAccess = true;
    wallClient?.showMember();
    openButton.disabled = false;
    renderPhotos(data.photos, focusMonth);
    return true;
  } catch (error) {
    if (revision === listRevision && savedList === null) {
      stateMessage('暂时无法打开照片墙', error instanceof TypeError ? '请检查网络连接，稍后刷新页面。' : error.message);
    }
    return false;
  }
}

function resetPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = '';
  $('preview').removeAttribute('src');
  $('preview').hidden = true;
  $('picker').classList.remove('has-photo');
  $('pick-label').textContent = '选择一张照片';
  $('pick-note').textContent = 'JPG、PNG 或 WebP · 超过 8 MB 将压缩';
}

function updateFontPreview() {
  const font = form.elements.font.value;
  $('title').className = 'font-' + (fontIds.has(font) ? font : 'pen');
}

function showForm() {
  if (dialog.open) return;
  form.reset();
  resetPreview();
  formError('');
  const now = new Date();
  $('year').value = now.getFullYear();
  $('month').value = now.getMonth() + 1;
  requestKey = newRequestKey();
  updateFontPreview();
  dialog.showModal();
}

for (let i = 1; i <= 12; i++) $('month').append(new Option(i + ' 月', String(i)));
openButton.addEventListener('click', showForm);
$('cancel').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (uploadInFlight) event.preventDefault(); });
dialog.addEventListener('close', resetPreview);
dialog.addEventListener('click', event => {
  if (event.target !== dialog || uploadInFlight) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
});
form.addEventListener('input', () => {
  requestKey = newRequestKey();
  formError('');
  updateFontPreview();
});
fileInput.addEventListener('change', () => {
  resetPreview();
  const file = fileInput.files[0];
  if (!file) return;
  if (!supportedImages.has(file.type)) {
    fileInput.value = '';
    formError('请选择 JPG、PNG 或 WebP 图片。');
    return;
  }
  previewUrl = URL.createObjectURL(file);
  const image = $('preview');
  image.src = previewUrl;
  image.hidden = false;
  $('picker').classList.add('has-photo');
  $('pick-label').textContent = '更换照片';
  $('pick-note').textContent = file.size > maxUpload ? '大图会转为 JPEG 并压缩上传' : '将保存原图';
});

async function imageForUpload(file) {
  if (!supportedImages.has(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 图片。');
  if (!file.size) throw new Error('这张照片是空文件，请重新选择。');
  if (file.size <= maxUpload) return file;
  const image = $('preview');
  try { await image.decode(); }
  catch { throw new Error('浏览器无法读取这张图片，请换一张或先缩小照片。'); }
  const scale = Math.min(1, 2800 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器无法压缩这张照片，请先将它缩小到 8 MB 以内。');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const quality of [.9, .75, .6]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size <= maxUpload) return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', {type: 'image/jpeg'});
  }
  throw new Error('这张照片压缩后仍超过 8 MB，请先缩小再添加。');
}

function setBusy(busy) {
  uploadInFlight = busy;
  for (const control of form.elements) control.disabled = busy;
  $('save').textContent = busy ? '正在贴照片…' : '贴到照片墙';
  form.setAttribute('aria-busy', String(busy));
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (uploadInFlight || !form.reportValidity()) return;
  const title = $('title').value.trim();
  if (!title) {
    formError('请写下照片名称。');
    $('title').focus();
    return;
  }
  const data = new FormData(form);
  const focusMonth = monthId(data.get('year'), data.get('month'));
  const file = fileInput.files[0];
  data.set('title', title);
  formError('');
  setBusy(true);
  try {
    const upload = await imageForUpload(file);
    data.set('photo', upload, upload.name);
    const headers = new Headers();
    headers.set('Idempotency-Key', requestKey);
    const response = await wallRequest('/api/photos', {method: 'POST', body: data, headers, credentials: 'same-origin'});
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new Error('请登录有编辑权限的照片墙账号。');
      throw new Error(await readMessage(response, '照片未能保存，请稍后再试。'));
    }
    const result = await response.json().catch(() => ({}));
    dialog.close();
    const loaded = await loadPhotos(focusMonth);
    const placed = loaded ? '照片已贴到 ' + data.get('year') + ' 年 ' + data.get('month') + ' 月。' : '照片已保存，刷新后可查看。';
    let backupNote = '';
    if (result.backup === 'saved') backupNote = '已备份到 GitHub。';
    else if (result.backupConfigured === false) backupNote = '连接 GitHub 后会自动备份。';
    else if (result.backup === 'pending') backupNote = '正在等待 GitHub 备份。';
    announce(placed + backupNote);
  } catch (error) {
    formError(error instanceof TypeError ? '网络连接中断，请检查网络后重试。' : error.message);
  } finally {
    setBusy(false);
  }
});

function refreshIfVisible() {
  if (document.visibilityState === 'visible' && !dialog.open && !deleteDialog.open && !uploadInFlight && !deleting) loadPhotos();
}
document.addEventListener('visibilitychange', refreshIfVisible);
window.addEventListener('online', refreshIfVisible);
if (wallClient) {
  window.addEventListener('wall-login-required', () => lockWall(401));
  window.addEventListener('wall-session-changed', () => loadPhotos());
}
setInterval(() => { if (hasAccess) refreshIfVisible(); }, 45000);
loadPhotos();
