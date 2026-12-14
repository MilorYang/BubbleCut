import { icon } from './icons.js';

const $ = s => document.querySelector(s);
function element(tag, text, className) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}
function date(time, short = false) {
  const d = new Date(time);
  const pad = n => String(n).padStart(2,'0');
  const day = d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate());
  if (short) return day;
  return (d.toDateString() === new Date().toDateString() ? '今天' : day) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function ask(title, value, hint = '', submit = '确定') {
  const dialog = $('#manage');
  const input = $('#project-input');
  $('#question').textContent = title;
  $('#hint').textContent = hint;
  $('#confirm-action').textContent = submit;
  $('#confirm-action').classList.toggle('danger', submit === '删除');
  input.hidden = value == null;
  input.value = value || '';
  $('#dismiss').onclick = $('#cancel-action').onclick = () => dialog.close();
  dialog.returnValue = '';
  dialog.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (!input.hidden && !input.value.trim()) return input.focus();
    dialog.close('ok');
  };
  dialog.showModal();
  if (!input.hidden) input.select();
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === 'ok' && (input.hidden || input.value.trim()));
  });
}
function decorate() {
  const targets = {
    create:'circle-plus',resume:'history',back:'arrow-left',history:'history',shortcuts:'keyboard',
    export:'arrow-up-right',archive:'archive',dismiss:'x','close-history':'x','new-role':'plus',
    undo:'undo-2',redo:'redo-2','inline-stickers':'smile','compose-library':'sticker',send:'plus'
  };
  for (const [id, name] of Object.entries(targets)) {
    const button = $('#'+id);
    if (button.title && !button.textContent.trim()) button.setAttribute('aria-label',button.title);
    button.prepend(icon(name));
  }
  $('#new-image').parentElement.prepend(icon('image'));
  for (const el of document.querySelectorAll('.dialog-close')) el.replaceChildren(icon('x'));
  const templates = {drag:'grip-vertical',here:'play',up:'arrow-up',down:'arrow-down',insert:'plus',delete:'trash-2',
    'inline-pick':'smile','clear-avatar':'image-off','remove-role':'trash-2'};
  for (const t of document.querySelectorAll('template')) {
    for (const [cls,name] of Object.entries(templates)) {
      const el = t.content.querySelector('.'+cls);
      if (!el) continue;
      el.title ||= el.textContent;
      el.setAttribute('aria-label',el.title);
      el.replaceChildren(icon(name));
    }
  }
}
export function library(api, notify) {
  decorate();
  let items = [], id, revision;
  const request = (action, fields = {}, keep = false) => api('projects','POST',{action,id,revision,...fields},keep);
  const run = fn => async () => {
    try { await fn(); }
    catch (e) {
      $('#versions').close();
      notify(e.message);
    }
  };
  async function rename(item) {
    const name = await ask('重命名项目',item.name);
    if (!name || item.name === name) return;
    await request('rename',{id:item.id,name});
    item.name = name;
    if (id) setTitle(name);
    else await reload();
  }
  function setTitle(name) {
    $('#project-name').textContent = $('#version-title').textContent = name;
    $('#project-name').onclick = run(() => rename({id,name}));
    document.title = name + ' · 泡幕 BubbleCut';
  }
  let resolveOpen;
  async function open(item) {
    if (id) return;
    id = item.id;
    try {
      const result = await request('open');
      revision = result.revision;
      setTitle(result.name);
      resolveOpen(result.body);
    } catch (e) { id = null; throw e; }
  }
  function render() {
    const list = $('#projects');
    list.replaceChildren();
    const key = $('#order').value;
    $('#total').textContent = items.length;
    if (!items.length) list.append(element('p','还没有草稿，新建项目后会自动保存在这里。','empty'));
    for (const item of [...items].sort((a,b) => b[key]-a[key])) {
      const row = element('div','','draft');
      const button = element('button','','open-project');
      const info = element('span','','info');
      const mode = item.mode === 'group' ? '群聊' : '单聊';
      info.append(element('strong',item.name), element('span',mode+' · '+item.roles+' 个角色 · '+item.messages+' 条消息'));
      const time = element('span','','dates');
      time.append(element('span','最近编辑  '+date(item.modified)),element('span','创建于  '+date(item.created,true)));
      const cover = element('span','','cover');
      cover.append(icon(item.mode === 'group' ? 'messages-square' : 'message-circle'));
      button.append(cover,info,time);
      button.onclick = run(() => open(item));
      row.append(button);
      for (const [name,label,action] of [
        ['pencil','重命名',()=>rename(item)],
        ['copy','复制',async()=>{ await request('copy',{id:item.id}); await reload(); }],
        ['trash-2','删除',async()=>{
          if (!await ask('删除项目？',null,'「'+item.name+'」及其历史版本将被永久删除。','删除')) return;
          await request('delete',{id:item.id});
          await reload();
        }]
      ]) {
        const control = element('button','','icon');
        control.title = label;
        control.setAttribute('aria-label',label);
        control.append(icon(name));
        control.onclick = run(action);
        row.append(control);
      }
      list.append(row);
    }
  }
  async function reload() {
    items = await request('list');
    const recent = [...items].sort((a,b)=>b.opened-a.opened)[0];
    $('#resume').disabled = !recent;
    $('#recent').textContent = recent?.name || '暂无最近项目';
    $('#resume').onclick = run(()=>open(recent));
    render();
  }
  function bind(flush, restore, current) {
    const dialog = $('#versions');
    $('#close-history').onclick = () => dialog.close();
    async function history() {
      const versions = await request('history');
      const list = $('#snapshots');
      list.replaceChildren();
      for (const v of [{kind:'当前版本', messages:current().messages.length, saved:versions.modified}, ...versions.entries]) {
        const row = element('div','','snapshot');
        row.append(element('strong',v.kind),element('span',(v.saved ? date(v.saved)+' · ' : '') + v.messages+' 条消息'));
        if (v.id) {
          const button = element('button','恢复','button small neutral');
          button.onclick = run(async()=>{
            if (!await ask('恢复此版本？',null,'恢复前会自动备份当前版本。','恢复')) return;
            const result = await request('restore',{version:v.id});
            revision = result.revision;
            restore(result.body);
            dialog.close();
            notify('已恢复，原版本已备份');
          });
          row.append(button);
        }
        list.append(row);
      }
    }
    $('#history').onclick = run(async()=>{
      $('#snapshots').replaceChildren();
      dialog.showModal();
      await flush();
      await history();
    });
    $('#archive').onclick = run(async()=>{
      await flush();
      await request('archive');
      await history();
    });
    $('#back').onclick = run(async()=>{
      $('.workspace').inert = $('.appbar').inert = true;
      try {
        await flush();
        await request('close');
        location.reload();
      } catch(e) {
        $('.workspace').inert = $('.appbar').inert = false;
        throw e;
      }
    });
    window.addEventListener('pagehide',()=>navigator.sendBeacon('/api/projects',JSON.stringify({action:'close',id,revision})));
  }
  return {
    get id() { return id; },
    choose() {
      const ready = new Promise(resolve => { resolveOpen = resolve; });
      $('#order').onchange = render;
      window.addEventListener('focus',()=>{ if (!id && !$('#manage').open) run(reload)(); });
      $('#create').onclick = run(async()=>{
        const name = await ask('新建项目','未命名项目','','创建');
        if (name) await open(await request('create',{name}));
      });
      run(reload)();
      return ready;
    },
    async save(body, keep) { revision = (await request('save',{body},keep)).revision; },
    bind
  };
}

export function resizePanels() {
  const grid = $('.workspace');
  const panels = ['.characters','.preview'];
  const handles = [$('#left'),$('#right')];
  let widths = [];
  try { widths = JSON.parse(localStorage.getItem('panel-widths')) || []; } catch {}
  function layout() {
    if (innerWidth <= 820) return;
    const max = grid.clientWidth - 24 - Math.min(380, innerWidth - 477);
    const left = Math.round(Math.min(max-230,360,Math.max(200,widths[0] || innerWidth*.22)));
    const right = Math.round(Math.min(max-left,620,Math.max(230,widths[1] || innerWidth*.31)));
    grid.style.setProperty('--left',left+'px');
    grid.style.setProperty('--right',right+'px');
    handles.forEach((el,i)=>el.setAttribute('aria-valuenow',i ? right : left));
  }
  handles.forEach((el,i)=>{
    let start, width;
    function resize(dx) {
      widths[i] = width + dx*(i ? -1 : 1);
      layout();
      widths[i] = $(panels[i]).offsetWidth;
    }
    function remember() {
      try { localStorage.setItem('panel-widths',JSON.stringify(widths)); } catch {}
    }
    el.onpointerdown = e=>{
      start=e.clientX;
      width=$(panels[i]).offsetWidth;
      el.setPointerCapture(e.pointerId);
    };
    el.onpointermove = e=>{ if (el.hasPointerCapture(e.pointerId)) resize(e.clientX-start); };
    el.onlostpointercapture = remember;
    el.ondblclick = ()=>{ widths[i]=null; layout(); remember(); };
    el.onkeydown = e=>{
      if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      width=$(panels[i]).offsetWidth;
      resize(e.key==='ArrowLeft' ? -12 : 12);
      remember();
    };
  });
  new ResizeObserver(layout).observe(grid);
  layout();
}
