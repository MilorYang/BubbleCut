import { emptyProject, makePhone, timeline } from './phone.js';
import { setupTools } from './tools.js';

const $ = selector => document.querySelector(selector);
const list = $('#list');
const form = $('#compose');
const phone = makePhone($('.phone'));
const acceptSize = 30 * 1024 * 1024;
let project;
let anchor = null;
let pending = null;
let pendingStickers = [];
let tools;
let dragged = '';
let dropTarget;
let saveTimer;
let noticeTimer;
let revision = 0;
let saved = 0;
let saveQueue = Promise.resolve();
let playFrame = 0;
let exportTimer;
let composing = false;
let compositionEnded = -Infinity;

async function api(path, method = 'GET', data, keepalive = false) {
  const binary = data instanceof File;
  const response = await fetch('/api/' + path, {
    method, keepalive,
    ...(data !== undefined && { body: binary ? data : JSON.stringify(data) }),
    ...(!binary && data !== undefined && { headers: { 'Content-Type': 'application/json' } })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '本地服务请求失败');
  return result;
}

function notify(message) {
  const notice = $('#notice');
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4600);
}

function draftStatus(message) {
  $('#draft-state').textContent = message;
}

function save(keepalive = false) {
  clearTimeout(saveTimer);
  const version = revision;
  const snapshot = structuredClone(project);
  const action = saveQueue.then(async () => {
    await api('draft', 'PUT', snapshot, keepalive);
    saved = Math.max(saved, version);
    if (revision === version) draftStatus('草稿已保存');
  });
  saveQueue = action.catch(() => {
    if (revision === version) draftStatus('草稿保存失败');
  });
  return action;
}

function stopPreview() {
  if (playFrame) cancelAnimationFrame(playFrame);
  playFrame = 0;
  $('#play-icon').textContent = '▷';
  $('#play-label').textContent = '播放预览';
}

function change() {
  stopPreview();
  phone.setProject(project);
  revision++;
  draftStatus('等待保存…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { void save().catch(error => notify(error.message)); }, 350);
}

async function uploadFile(file) {
  if (file.size > acceptSize) throw new Error('图片大小不能超过 30 MB');
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode().catch(() => { throw new Error('无法读取图片，请选择 PNG、JPG 或 GIF'); });
    const { url } = await api('media', 'POST', file);
    return url;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function upload(input, use) {
  const file = input.files?.[0];
  if (!file) return;
  input.value = '';
  try { use(await uploadFile(file)); }
  catch (error) { notify(error.message); }
}

function setSenders(select, current = select.value) {
  select.replaceChildren(new Option(project.me.name || '我', 'me'), new Option(project.other.name || '对方', 'other'));
  select.value = current === 'other' ? 'other' : 'me';
}

function renderRoles() {
  for (const [key, label] of [['me', '本方昵称'], ['other', '对方昵称']]) {
    const role = $('#role-template').content.firstElementChild.cloneNode(true);
    const person = project[key];
    const photo = role.querySelector('.role-photo');
    const initial = role.querySelector('.role-initial');
    const name = role.querySelector('.role-name');
    const file = role.querySelector('.avatar-file');
    const clear = role.querySelector('.clear-avatar');
    const showImage = () => {
      if (person.avatar) photo.src = person.avatar;
      else photo.removeAttribute('src');
      photo.hidden = !person.avatar;
      initial.hidden = !!person.avatar;
      initial.textContent = Array.from(person.name.trim())[0] || '？';
      clear.disabled = !person.avatar;
    };
    role.querySelector('.role-label').textContent = label;
    role.querySelector('.role-upload').title = '更换' + label.slice(0, 2) + '头像';
    file.setAttribute('aria-label', '更换' + label.slice(0, 2) + '头像');
    file.id = key + '-avatar';
    role.querySelector('.change-avatar').htmlFor = file.id;
    name.value = person.name;
    showImage();
    name.addEventListener('input', () => {
      person.name = name.value;
      showImage();
      setSenders($('#sender'));
      document.querySelectorAll('.message-sender').forEach(select => setSenders(select));
      change();
    });
    file.addEventListener('change', () => upload(file, url => {
      person.avatar = url;
      showImage();
      change();
    }));
    clear.addEventListener('click', () => {
      person.avatar = '';
      showImage();
      change();
    });
    $('#roles').append(role);
  }
}

function move(id, target) {
  const index = project.messages.findIndex(message => message.id === id);
  if (index < 0 || target < 0 || target >= project.messages.length || target === index) return;
  const [message] = project.messages.splice(index, 1);
  project.messages.splice(target, 0, message);
  renderMessages();
  change();
}

function clearDrop() {
  if (dropTarget) delete dropTarget.dataset.drag;
  dropTarget = undefined;
}

function renderMessages() {
  if (form.parentElement === list) list.after(form);
  list.replaceChildren();
  $('#count').textContent = project.messages.length + ' 条';
  if (!project.messages.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '添加一条消息开始编辑。';
    list.append(empty);
  }
  project.messages.forEach((message, index) => {
    const row = $('#message-template').content.firstElementChild.cloneNode(true);
    row.dataset.id = message.id;
    const sender = row.querySelector('.message-sender');
    setSenders(sender, message.sender);
    sender.addEventListener('change', () => {
      message.sender = sender.value;
      change();
    });
    const delay = row.querySelector('.message-delay input');
    delay.value = message.delay ?? '';
    delay.addEventListener('change', () => {
      message.delay = delay.value === '' ? null : Math.max(0, Math.min(20000, delay.valueAsNumber));
      delay.value = message.delay ?? '';
      change();
    });
    const contents = row.querySelector('.message-text');
    contents.value = message.text;
    row.querySelector('.text-edit').hidden = !!message.image;
    row.querySelector('.inline-pick').addEventListener('click', () => {
      tools.openEmoji({ input: contents, stickers: message.stickers ??= [] });
    });
    contents.addEventListener('input', () => {
      message.text = contents.value;
      change();
    });
    if (message.image) {
      const imagePart = row.querySelector('.message-image');
      const image = imagePart.querySelector('img');
      const picker = imagePart.querySelector('input');
      const speed = imagePart.querySelector('.gif-speed');
      const number = speed.querySelector('.speed-number');
      const slider = speed.querySelector('.speed-range');
      function showSpeed() {
        speed.hidden = !message.image.endsWith('.gif');
        number.value = (message.speed ?? 1).toFixed(1);
        slider.value = message.speed ?? 1;
      }
      function updateSpeed(input) {
        if (!Number.isFinite(input.valueAsNumber)) return;
        message.speed = Math.round(Math.max(0.1, Math.min(2, input.valueAsNumber)) * 10) / 10;
        slider.value = message.speed;
        if (input === slider) number.value = message.speed.toFixed(1);
        change();
      }
      number.addEventListener('input', () => updateSpeed(number));
      number.addEventListener('change', showSpeed);
      slider.addEventListener('input', () => updateSpeed(slider));
      imagePart.hidden = false;
      image.src = message.image;
      showSpeed();
      picker.addEventListener('change', () => upload(picker, url => {
        if (!project.messages.includes(message)) return;
        message.image = url;
        image.src = url;
        showSpeed();
        change();
      }));
    }
    const up = row.querySelector('.up');
    const down = row.querySelector('.down');
    up.disabled = index === 0;
    down.disabled = index === project.messages.length - 1;
    up.addEventListener('click', () => move(message.id, index - 1));
    down.addEventListener('click', () => move(message.id, index + 1));
    row.querySelector('.insert').addEventListener('click', () => openComposer(message.id));
    row.querySelector('.delete').addEventListener('click', () => {
      if (anchor === message.id) anchor = null;
      project.messages.splice(index, 1);
      renderMessages();
      change();
    });
    row.querySelector('.drag').addEventListener('dragstart', event => {
      dragged = message.id;
      event.dataTransfer.setData('text/plain', dragged);
      event.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragover', event => {
      if (!dragged || dragged === message.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      clearDrop();
      dropTarget = row;
      const bounds = row.getBoundingClientRect();
      row.dataset.drag = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
    });
    row.addEventListener('drop', event => {
      if (!dragged || dragged === message.id) return;
      event.preventDefault();
      const source = project.messages.findIndex(item => item.id === dragged);
      const insertAt = index + (row.dataset.drag === 'after' ? 1 : 0);
      move(dragged, insertAt - (source < insertAt ? 1 : 0));
      dragged = '';
      clearDrop();
    });
    list.append(row);
    if (!form.hidden && anchor === message.id) row.after(form);
  });
}

function showPending() {
  const section = $('#pending-image');
  section.hidden = !pending;
  $('#new-text').hidden = !!pending;
  $('#inline-stickers').disabled = !!pending;
  if (pending) section.querySelector('img').src = pending.url;
  else section.querySelector('img').removeAttribute('src');
}

function openComposer(id = null) {
  anchor = id;
  form.hidden = false;
  $('#compose-title').textContent = id ? '插入消息' : '添加消息';
  const row = [...list.querySelectorAll('.message-row')].find(item => item.dataset.id === id);
  if (row) row.after(form);
  else list.after(form);
  (pending ? $('#send') : $('#new-text')).focus({ preventScroll: true });
  form.scrollIntoView({ block: 'nearest' });
}

function closeComposer() {
  form.hidden = true;
  list.after(form);
  $('#new-text').value = '';
  pending = null;
  pendingStickers = [];
  anchor = null;
  showPending();
}

function addMessage(message, after = null) {
  const id = crypto.randomUUID();
  const at = after === null ? project.messages.length : project.messages.findIndex(item => item.id === after) + 1;
  project.messages.splice(at, 0, { id, delay: null, speed: 1, ...message });
  renderMessages();
  change();
  return id;
}

function selectImage(item, sender) {
  pending = { url: item.url, item };
  $('#sender').value = sender;
  showPending();
  openComposer(form.hidden ? null : anchor);
  $('#sender').focus({ preventScroll: true });
}

function addSticker(item, target) {
  const { input, stickers } = target;
  const token = item.emoji;
  if (!token) return false;
  if (input.value.length - (input.selectionEnd - input.selectionStart) + token.length > input.maxLength) {
    notify('这条消息已达到长度上限');
    return false;
  }
  if (!stickers.some(sticker => sticker.token === token && sticker.url === item.url)) stickers.push({ token, url: item.url });
  input.setRangeText(token, input.selectionStart, input.selectionEnd, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

function play() {
  if (playFrame) {
    stopPreview();
    phone.setProject(project);
    return;
  }
  const { duration, events } = timeline(project);
  if (!events.length) return notify('请先添加消息');
  phone.reset();
  const start = performance.now();
  $('#play-icon').textContent = '■';
  $('#play-label').textContent = '结束预览';
  function frame(now) {
    phone.setTime(now - start);
    if (now - start < duration) playFrame = requestAnimationFrame(frame);
    else stopPreview();
  }
  playFrame = requestAnimationFrame(frame);
}

function showExport(job) {
  const button = $('#export');
  const download = $('#download');
  const state = $('#export-state');
  button.disabled = job.state === 'running';
  if (job.state === 'running') {
    state.textContent = '正在导出 ' + job.progress + '%';
    exportTimer = setTimeout(checkExport, 700);
  } else if (job.state === 'done') {
    state.textContent = '已导出 · 1080 × 1920';
    download.href = job.file;
    download.hidden = false;
  } else if (job.state === 'error') {
    state.textContent = '导出失败';
    notify(job.message);
  }
}

async function checkExport() {
  clearTimeout(exportTimer);
  try { showExport(await api('export')); }
  catch (error) {
    $('#export').disabled = false;
    $('#export-state').textContent = '无法读取导出进度';
    notify(error.message);
  }
}

async function startExport() {
  if (!timeline(project).events.length) return notify('请先添加消息');
  $('#export').disabled = true;
  $('#download').hidden = true;
  clearTimeout(exportTimer);
  try { showExport(await api('export', 'POST', project)); }
  catch (error) {
    $('#export').disabled = false;
    notify(error.message);
  }
}

async function start() {
  try {
    const draft = await api('draft');
    project = draft ?? structuredClone(emptyProject);
    tools = await setupTools({ api, notify, upload: uploadFile, addSticker, selectImage, setSenders });
    draftStatus(draft ? '已恢复本地草稿' : '空白对话');
  } catch (error) {
    draftStatus('读取失败，请重开页面');
    notify(error.message);
    $('#save').disabled = true;
    $('#export').disabled = true;
    $('#add').disabled = true;
    $('#play').disabled = true;
    return;
  }
  setSenders($('#sender'), 'me');
  $('#interval').value = project.interval;
  $('#typing').checked = project.typing;
  $('#status-time').value = project.statusTime;
  $('#theme').value = project.theme;
  $('#background-picker').hidden = project.theme !== 'custom';
  renderRoles();
  renderMessages();
  phone.setProject(project);
  void checkExport();

  $('#save').addEventListener('click', () => save().catch(error => notify(error.message)));
  $('#export').addEventListener('click', startExport);
  $('#play').addEventListener('click', play);
  $('#add').addEventListener('click', () => openComposer());
  $('#cancel').addEventListener('click', closeComposer);
  $('#interval').addEventListener('change', event => {
    project.interval = Math.max(0, Math.min(20000, event.target.valueAsNumber || 0));
    event.target.value = project.interval;
    change();
  });
  $('#typing').addEventListener('change', event => { project.typing = event.target.checked; change(); });
  $('#status-time').addEventListener('input', event => {
    if (!event.target.value) return;
    project.statusTime = event.target.value;
    change();
  });
  $('#status-time').addEventListener('blur', event => { event.target.value = project.statusTime; });
  $('#theme').addEventListener('change', event => {
    project.theme = event.target.value;
    $('#background-picker').hidden = project.theme !== 'custom';
    change();
  });
  $('#background').addEventListener('change', event => upload(event.target, url => {
    if (url.endsWith('.gif')) return notify('背景请使用 PNG 或 JPG 图片');
    project.background = url;
    change();
  }));
  $('#inline-stickers').addEventListener('click', () => {
    tools.openEmoji({ input: $('#new-text'), stickers: pendingStickers });
  });
  $('#remove-pending').addEventListener('click', () => { pending = null; showPending(); });
  $('#new-image').addEventListener('change', event => {
    const sender = $('#sender');
    const oldAnchor = anchor;
    void upload(event.target, url => {
      if (form.hidden || anchor !== oldAnchor) return;
      pending = { url };
      showPending();
      sender.focus();
    });
  });
  document.addEventListener('compositionstart', () => { composing = true; });
  document.addEventListener('compositionend', () => {
    composing = false;
    compositionEnded = performance.now();
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229 || performance.now() - compositionEnded < 70) return;
    const action = tools.shortcut(event);
    if (!action) return;
    event.preventDefault();
    if (event.repeat) return;
    if (action === 'save') {
      void save().catch(error => notify(error.message));
      return;
    }
    $('#sender').value = action;
    if (!form.hidden && ($('#new-text').value.trim() || pending)) form.requestSubmit();
    else openComposer(form.hidden ? null : anchor);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (composing) return;
    const contents = $('#new-text').value;
    if (!contents.trim() && !pending) return notify('输入文字或选择一张图片');
    const after = anchor;
    const item = pending?.item;
    const message = { sender: $('#sender').value, text: pending ? '' : contents, image: pending?.url ?? '',
      stickers: pending ? [] : pendingStickers.filter(sticker => contents.includes(sticker.token)) };
    closeComposer();
    const id = addMessage(message, after);
    if (item) tools.rememberImage(item);
    openComposer(after === null ? null : id);
  });
  document.addEventListener('dragend', () => { dragged = ''; clearDrop(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && revision !== saved) void save(true).catch(() => {});
  });
}

void start();
