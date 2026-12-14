import { library, resizePanels } from './library.js';
import { icon } from './icons.js';
import { participants, conversation, makePhone, timeline } from './phone.js';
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
let focusedMessage, collapseTimer;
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

const drafts = library(api, notify);

function scheduleSave() {
  revision++;
  draftStatus('等待保存…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { void save().catch(error => notify(error.message)); }, 350);
}

function save(keepalive = false) {
  clearTimeout(saveTimer);
  const version = revision;
  const snapshot = structuredClone(project);
  snapshot.composer = { text: $('#new-text').value, sender: $('#sender').value,
    image: pending?.url || '', stickers: structuredClone(pendingStickers), anchor };
  const action = saveQueue.then(async () => {
    // Browser keepalive bodies are limited to 64 KiB.
    const small = keepalive && new Blob([JSON.stringify(snapshot)]).size < 65000;
    await drafts.save(snapshot, small);
    saved = Math.max(saved, version);
    if (revision === version) draftStatus('已自动保存至本地');
  });
  saveQueue = action.catch(() => {
    if (revision === version) draftStatus('草稿保存失败');
  });
  return action;
}

function stopPreview() {
  if (playFrame) cancelAnimationFrame(playFrame);
  playFrame = 0;
  $('#play-icon').replaceChildren(icon('play'));
  $('#play-label').textContent = '播放预览';
}

const past = [], future = [];
let snapshot, editing, active, multi = false;
const selected = new Set();
const stage = $('.preview-stage');
new ResizeObserver(() => {
  const scale = Math.min((stage.clientWidth - 36) / 360, (stage.clientHeight - 36) / 640);
  stage.style.setProperty('--scale', Math.max(.1, scale));
}).observe(stage);

function change(record = true) {
  const target = document.activeElement;
  const field = target.matches('textarea,input[type=text],input[type=range]') ? target : null;
  if (record) {
    if (!field || editing !== field) past.push(snapshot);
    if (past.length > 80) past.shift();
    future.length = 0;
  }
  editing = field;
  snapshot = JSON.stringify(project);
  $('#undo').disabled = !past.length;
  $('#redo').disabled = !future.length;
  stopPreview();
  phone.setProject(project, active || focusedMessage);
  scheduleSave();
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

function setSenders(select, current = select.value, roles = participants(project)) {
  select.replaceChildren(...roles.map((r,i) => new Option(r.name || '角色 ' + (i+1), r.id)));
  select.value = roles.some(r => r.id === current) ? current : roles.find(r => r.id === project.selfRoleId)?.id ?? roles[0].id;
}

function selectors() {
  setSenders($('#self'), project.selfRoleId, project.roles);
  setSenders($('#peer'), project.peerId, project.roles.filter(r => r.id !== project.selfRoleId));
  setSenders($('#sender'));
  $('#peer-label').hidden = project.mode === 'group';
  $('#title-label').hidden = !$('#peer-label').hidden;
}

function refresh() {
  focusedMessage = active = anchor = null;
  selected.clear();
  $('#search').value = '';
  $('#mode').value = project.mode;
  $('#title').value = project.title;
  $('#interval').value = project.interval;
  $('#typing').checked = project.typing;
  $('#status-time').value = project.statusTime;
  $('#theme').value = project.theme;
  $('#background-picker').hidden = project.theme !== 'custom';
  $('#resolution').value = project.exportSettings.width;
  $('#fps').value = project.exportSettings.fps;
  exportStatus();
  selectors();
  renderRoles();
  renderMessages();
}

function restore(from, to) {
  if (!from.length) return;
  to.push(snapshot);
  project = JSON.parse(from.pop());
  refresh();
  change(false);
}

function renderRoles() {
  $('#roles').replaceChildren();
  for (const person of project.roles) {
    const key = person.id;
    const label = key === project.selfRoleId ? '本方昵称' : '成员昵称';
    const role = $('#role-template').content.firstElementChild.cloneNode(true);

    role.classList.toggle('self',key === project.selfRoleId);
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
      selectors();
      renderMessages();
      change();
    });
    file.addEventListener('change', () => upload(file, url => {
      if (!project.roles.includes(person)) return;
      person.avatar = url;
      showImage();
      renderMessages();
      change();
    }));
    clear.addEventListener('click', () => {
      person.avatar = '';
      showImage();
      renderMessages();
      change();
    });
    const remove = role.querySelector('.remove-role');
    remove.hidden = project.roles.length <= 2;
    remove.onclick = () => {
      if (project.messages.some(m => m.senderId === key)) return notify('请先更改该角色的消息发送者或删除相关消息');
      project.roles = project.roles.filter(r => r !== person);
      if (key === project.selfRoleId) project.selfRoleId = project.roles.find(r => r.id !== project.peerId).id;
      if (key === project.peerId) project.peerId = project.roles.find(r => r.id !== project.selfRoleId).id;
      refresh();
      change();
    };
    $('#roles').append(role);
  }
}

function move(id, target) {
  const index = project.messages.findIndex(message => message.id === id);
  if (index < 0 || target < 0 || target >= project.messages.length || target === index) return;
  const [message] = project.messages.splice(index, 1);
  project.messages.splice(target, 0, message);
  focusedMessage = active = id;
  renderMessages();
  change();
  reveal();
}

function clearDrop() {
  if (dropTarget) delete dropTarget.dataset.drag;
  dropTarget = undefined;
}

function matches() {
  const q = $('#search').value.trim().toLowerCase();
  return conversation(project).filter((m,i) => {
    const role = project.roles.find(r => r.id === m.senderId);
    return !q || String(i+1) === q.replace(/^#/, '') ||
      (role.name + ' ' + m.text + (m.image ? ' 图片' : '')).toLowerCase().includes(q);
  });
}

function reveal(id = active) {
  const row = list.querySelector('.expanded') ?? [...list.children].find(r => r.dataset.id === id);
  if (!row) return;
  const box = row.getBoundingClientRect();
  const bounds = list.getBoundingClientRect();
  if (box.top < bounds.top) list.scrollTop += box.top - bounds.top;
  else if (box.bottom > bounds.bottom) list.scrollTop += box.bottom - bounds.bottom;
}

function locate(id) {
  focusedMessage = active = id;
  stopPreview();
  phone.setProject(project, active || focusedMessage);
  renderMessages();
  reveal();
  list.querySelector('.expanded .summary')?.focus({preventScroll:true});
}

function batchStatus() {
  $('#batch').hidden = !multi;
  $('#multi').textContent = multi ? '完成' : '多选';
  $('#selected').textContent = selected.size + ' 条';
  $('#remove').disabled = $('#apply').disabled = !selected.size;
}

function updateInsertion(messages = conversation(project)) {
  $('#inserting').hidden = !anchor;
  $('#inserting span').textContent = '插入到第 ' + (messages.findIndex(m => m.id === anchor)+1) + ' 条后';
}

function renderMessages() {
  clearTimeout(collapseTimer);
  const scroll = list.scrollTop;
  list.replaceChildren();
  const messages = conversation(project);
  const shown = matches();
  const positions = new Map(messages.map((m,i) => [m,i]));
  const indices = new Map(project.messages.map((m,i) => [m,i]));
  updateInsertion(messages);
  batchStatus();
  $('#count').textContent = (shown.length === messages.length ? '' : shown.length + ' / ') + messages.length + ' 条';
  if (!shown.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = messages.length ? '没有匹配的消息' : '在下方添加第一条消息';
    list.append(empty);
  }
  shown.forEach(message => {
    const index = indices.get(message);
    const pos = positions.get(message);
    const row = $('#message-template').content.firstElementChild.cloneNode(true);
    row.dataset.id = message.id;
    const summary = row.querySelector('.summary');
    const person = project.roles.find(r => r.id === message.senderId);
    const avatar = document.createElement(person.avatar ? 'img' : 'span');
    avatar.className = 'mini';
    if (person.avatar) { avatar.src = person.avatar; avatar.loading = 'lazy'; avatar.alt = ''; }
    else avatar.textContent = Array.from(person.name)[0] || '？';
    const caption = document.createElement('span');
    const label = () => {
      caption.textContent = message.text || '空消息';
      if (message.image) {
        const thumb = new Image();
        thumb.alt = message.image.endsWith('.gif') ? 'GIF' : '图片';
        thumb.loading = 'lazy';
        thumb.src = message.image;
        caption.className = 'thumbnail';
        caption.replaceChildren(thumb, thumb.alt);
      }
    };
    label();
    const number = document.createElement('small');
    number.textContent = pos + 1;
    const author = document.createElement('b');
    author.textContent = person.name;
    summary.append(number, avatar, author, caption);
    summary.title = '单击定位，双击编辑';
    if (multi) {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = selected.has(message.id);
      box.setAttribute('aria-label','选择第 ' + (pos+1) + ' 条');
      row.prepend(box);
      box.onchange = () => {
        if (box.checked) selected.add(message.id);
        else selected.delete(message.id);
        batchStatus();
      };
      summary.onclick = () => box.click();
    } else {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'icon edit-message';
      edit.title = active === message.id ? '收起编辑' : '编辑消息';
      edit.setAttribute('aria-label',edit.title);
      edit.append(icon(active === message.id ? 'chevron-down' : 'pencil'));
      edit.onclick = () => locate(active === message.id ? null : message.id);
      row.append(edit);
      row.classList.toggle('chosen',focusedMessage === message.id);
      function editMessage() {
        locate(message.id);
        list.querySelector(message.image ? '.expanded .message-sender' : '.expanded .message-text')?.focus();
      }
      summary.ondblclick = editMessage;
      summary.onclick = event => {
        if (!event.detail) return editMessage();
        stopPreview();
        focusedMessage = message.id;
        phone.setProject(project, focusedMessage);
        clearTimeout(collapseTimer);
        list.querySelector('.chosen')?.classList.remove('chosen');
        row.classList.add('chosen');
        if (active && active !== focusedMessage) {
          // Keep the next click on the same target while the user double-clicks.
          collapseTimer = setTimeout(() => {
            active = null;
            renderMessages();
            reveal(focusedMessage);
            if (document.activeElement === document.body)
              list.querySelector('.chosen .summary')?.focus({preventScroll:true});
          }, 350);
        }
      };
    }
    list.append(row);
    if (!multi && active === message.id) {
      row.append($('#detail-template').content.cloneNode(true));
      row.classList.add('expanded');
      editRow(row, message, index, pos, messages, indices, label);
    }
    bindDrag(row, message, index);
  });
  list.scrollTop = scroll;
}

function editRow(row, message, index, pos, messages, indices, label) {
    row.querySelector('.here').onclick = () => play(message.id);
    const sender = row.querySelector('.message-sender');
    setSenders(sender, message.senderId);
    sender.onchange = () => {
      message.senderId = sender.value;
      renderMessages();
      change();
    };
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
      label();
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
        label();
        image.src = url;
        showSpeed();
        change();
      }));
    }
    const up = row.querySelector('.up');
    const down = row.querySelector('.down');
    up.disabled = !pos;
    down.disabled = pos === messages.length - 1;
    up.addEventListener('click', () => move(message.id, indices.get(messages[pos-1])));
    down.addEventListener('click', () => move(message.id, indices.get(messages[pos+1])));
    row.querySelector('.insert').addEventListener('click', () => openComposer(message.id));
    row.querySelector('.delete').addEventListener('click', () => {
      if (anchor === message.id) anchor = null;
      active = focusedMessage = null;
      project.messages.splice(index, 1);
      renderMessages();
      change();
    });
}

function bindDrag(row, message, index) {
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
  if (anchor !== id) scheduleSave();
  anchor = id;
  updateInsertion();
  (pending ? $('#send') : $('#new-text')).focus({ preventScroll: true });
}

function closeComposer() {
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
  $('#search').value = '';
  active = focusedMessage = null;
  selected.clear();
  multi = false;
  renderMessages();
  change();
  reveal(id);
  return id;
}

function selectImage(item, sender) {
  pending = { url: item.url, item };
  scheduleSave();
  $('#sender').value = sender;
  showPending();
  openComposer(anchor);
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

function play(from) {
  if (playFrame && !from) {
    stopPreview();
    phone.setProject(project);
    return;
  }
  const { duration, events } = timeline(project);
  if (!events.length) return notify('请先添加消息');
  stopPreview();
  phone.reset();
  const start = performance.now() - (events.find(e => e.message.id === from)?.start ?? 0);
  $('#play-icon').replaceChildren(icon('square'));
  $('#play-label').textContent = '结束预览';
  function frame(now) {
    phone.setTime(now - start);
    if (now - start < duration) playFrame = requestAnimationFrame(frame);
    else stopPreview();
  }
  playFrame = requestAnimationFrame(frame);
}

function exportStatus() {
  const { width, fps } = project.exportSettings;
  if (!$('#export').disabled) $('#export-state').textContent = width+' × '+(width*16/9)+' · '+fps+' 帧/秒';
}

function showExport(job) {
  const button = $('#export');
  const download = $('#download');
  const state = $('#export-state');
  button.disabled = job.state === 'running';
  if (job.projectId && job.projectId !== drafts.id) {
    download.hidden = true;
    if (button.disabled) {
      state.textContent = '其他项目正在导出';
      exportTimer = setTimeout(checkExport, 700);
    } else exportStatus();
    return;
  }
  if (job.state === 'running') {
    state.textContent = '正在导出 ' + job.progress + '%';
    exportTimer = setTimeout(checkExport, 700);
  } else if (job.state === 'done') {
    state.textContent = '已导出 MP4';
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
  try { showExport(await api('export', 'POST', {...project,projectId:drafts.id})); }
  catch (error) {
    $('#export').disabled = false;
    notify(error.message);
  }
}

async function start() {
  try {
    project = await drafts.choose();
    document.body.classList.remove('at-home');
    resizePanels();
    tools = await setupTools({ api, notify, upload: uploadFile, addSticker, selectImage, setSenders });
    draftStatus('已保存至本地');
  } catch (error) {
    draftStatus('读取失败，请重开页面');
    notify(error.message);
    $('.workspace').inert = true;
    $('.top-actions').inert = true;
    return;
  }
  new ResizeObserver(() => reveal()).observe(list);
  const workspace = $('.workspace');
  $('#preview-toggle').onclick = () => {
    $('.characters').classList.remove('open');
    workspace.scrollLeft = workspace.scrollLeft ? 0 : workspace.clientWidth;
  };
  workspace.onscroll = () => {
    $('#preview-toggle').textContent = workspace.scrollLeft > workspace.clientWidth / 2 ? '编辑' : '预览';
  };
  $('#settings-toggle').onclick = () => $('.characters').classList.toggle('open');
  function loadProject(body) {
    stopPreview();
    closeComposer();
    project = body;
    const composer = project.composer || {};
    delete project.composer;
    multi = false;
    editing = null;
    past.length = future.length = 0;
    refresh();
    setSenders($('#sender'), composer.sender);
    $('#new-text').value = composer.text || '';
    pending = composer.image ? { url: composer.image } : null;
    pendingStickers = composer.stickers || [];
    anchor = conversation(project).some(m=>m.id===composer.anchor) ? composer.anchor : null;
    updateInsertion();
    showPending();
    snapshot = JSON.stringify(project);
    $('#undo').disabled = $('#redo').disabled = true;
    phone.setProject(project);
    draftStatus('已保存至本地');
  }
  loadProject(project);
  drafts.bind(async()=>{
    await saveQueue;
    if (revision !== saved) await save();
  },loadProject,()=>project);
  $('#new-text').addEventListener('input',scheduleSave);
  $('#sender').onchange = scheduleSave;
  for (const [id,key] of [['resolution','width'],['fps','fps']]) {
    $('#'+id).onchange = e=>{
      project.exportSettings[key] = Number(e.target.value);
      exportStatus();
      change();
    };
  }
  void checkExport();

  document.addEventListener('focusout', () => { editing = null; });
  $('#undo').onclick = () => restore(past, future);
  $('#redo').onclick = () => restore(future, past);
  $('#new-role').onclick = () => {
    project.roles.push({ id: crypto.randomUUID(), name: '角色 ' + (project.roles.length+1), avatar: '' });
    project.mode = 'group';
    refresh();
    change();
    $('.role:last-child .role-name').select();
  };
  $('#self').onchange = e => {
    if (e.target.value === project.peerId) project.peerId = project.selfRoleId;
    project.selfRoleId = e.target.value;
    refresh();
    $('#sender').value = project.selfRoleId;
    change();
  };
  for (const [id,key] of [['peer','peerId'],['mode','mode']]) {
    $('#'+id).onchange = e => { project[key] = e.target.value; refresh(); change(); };
  }
  $('#title').oninput = e => { project.title = e.target.value; change(); };
  $('#search').oninput = () => {
    selected.clear();
    if (focusedMessage) phone.setProject(project);
    active = focusedMessage = null;
    renderMessages();
    list.scrollTop = 0;
  };
  $('#search').onkeydown = e => { if (!e.isComposing && e.key === 'Enter') $('#first').click(); };
  $('#first').onclick = () => locate(matches()[0]?.id);
  $('#last').onclick = () => locate(matches().at(-1)?.id);
  $('#multi').onclick = () => { multi = !multi; selected.clear(); active = focusedMessage = null; renderMessages(); };
  $('#all').onclick = () => {
    const ids = matches().map(m => m.id);
    const clear = ids.every(id => selected.has(id));
    ids.forEach(id => clear ? selected.delete(id) : selected.add(id));
    renderMessages();
  };
  $('#remove').onclick = () => {
    project.messages = project.messages.filter(m => !selected.has(m.id));
    if (selected.has(anchor)) anchor = null;
    $('#multi').click();
    change();
  };
  $('#apply').onclick = () => {
    const delay = $('#delay').valueAsNumber;
    if (!Number.isFinite(delay) || !$('#delay').checkValidity()) return notify('请输入 0 至 20000 毫秒');
    for (const m of project.messages) if (selected.has(m.id)) m.delay = delay;
    $('#multi').click();
    change();
  };
  $('#export').addEventListener('click', startExport);
  $('#play').onclick = () => play();
  $('#cancel').onclick = () => openComposer();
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
  $('#remove-pending').addEventListener('click', () => { pending = null; showPending(); scheduleSave(); });
  $('#new-image').addEventListener('change', event => {
    const sender = $('#sender');
    const oldAnchor = anchor;
    void upload(event.target, url => {
      if (anchor !== oldAnchor) return;
      pending = { url };
      scheduleSave();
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
    if (document.querySelector('dialog[open]')) return;
    if (event.ctrlKey && !event.altKey && ['z','y'].includes(event.key.toLowerCase())) {
      if (event.target.matches('#search,#new-text,#delay') && event.target.value) return;
      event.preventDefault();
      if (!event.repeat) $(event.key.toLowerCase() === 'y' || event.shiftKey ? '#redo' : '#undo').click();
      return;
    }
    if (event.target === $('#new-text') && event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      if (!event.repeat) form.requestSubmit();
      return;
    }
    const action = tools.shortcut(event);
    if (!action) return;
    event.preventDefault();
    if (event.repeat) return;
    if (action === 'save') {
      void save().catch(error => notify(error.message));
      return;
    }
    const current = $('#sender').value;
    $('#sender').value = action === 'me' ? project.selfRoleId :
      current !== project.selfRoleId ? current : project.peerId;
    if ($('#new-text').value.trim() || pending) form.requestSubmit();
    else { openComposer(anchor); scheduleSave(); }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (composing) return;
    const contents = $('#new-text').value;
    if (!contents.trim() && !pending) return notify('输入文字或选择一张图片');
    const after = anchor;
    const item = pending?.item;
    const message = { senderId: $('#sender').value, text: pending ? '' : contents, image: pending?.url ?? '',
      stickers: pending ? [] : pendingStickers.filter(sticker => contents.includes(sticker.token)) };
    closeComposer();
    const id = addMessage(message, after);
    if (item) tools.rememberImage(item);
    openComposer(after === null ? null : id);
  });
  document.addEventListener('dragend', () => { dragged = ''; clearDrop(); });
  window.addEventListener('beforeunload', event => {
    if (revision === saved) return;
    void save(true).catch(() => {});
    event.preventDefault();
    event.returnValue = true;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && revision !== saved) void save(true).catch(() => {});
  });
}

void start();
