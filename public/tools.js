import { inlineFaces } from './phone.js';

const $ = selector => document.querySelector(selector);
const defaults = { me: 'Ctrl+Enter', other: 'Alt+Enter', save: 'Ctrl+S' };
const keys = Object.keys(defaults);

function combination(event) {
  const key = event.code?.match(/^(?:Key|Digit)([A-Z0-9])$/)?.[1] || event.key?.toUpperCase();
  if ((!event.ctrlKey && !event.altKey) || event.metaKey || event.getModifierState?.('AltGraph')
      || !/^(?:ENTER|[A-Z0-9])$/.test(key)) return '';
  return (event.ctrlKey ? 'Ctrl+' : '') + (event.altKey ? 'Alt+' : '')
    + (event.shiftKey ? 'Shift+' : '') + (key === 'ENTER' ? 'Enter' : key);
}

function supported(key) {
  return key === defaults.save || (!/^Ctrl\+(?:[0-9ACDEFGHJKLNOPRSTUVWXYZ]|Shift\+[BDEIJKLNPRSTVW])$/.test(key)
    && !/^Alt\+[EF]$/.test(key));
}

export async function setupTools({ api, notify, upload, addSticker, selectImage, setSenders }) {
  const prefs = await api('preferences') ?? { shortcuts: {}, libraries: [], recent: [] };
  prefs.shortcuts = { ...defaults, ...prefs.shortcuts };
  prefs.recent = prefs.recent.filter(item => !inlineFaces.some(face => face.url === item.url));
  let saveQueue = Promise.resolve();
  const shortcuts = $('#shortcut-dialog');
  const stickers = $('#sticker-dialog');
  const emoji = $('#emoji-dialog');
  let libraryId = 'recent';
  let managing = false;
  let editingName = false;
  let importing = false;

  function persist() {
    const snapshot = structuredClone(prefs);
    const action = saveQueue.then(() => api('preferences', 'PUT', snapshot));
    saveQueue = action.catch(error => notify(error.message));
    return action;
  }

  for (const dialog of [shortcuts, stickers, emoji]) {
    dialog.querySelector('.dialog-close').addEventListener('click', () => dialog.close());
  }
  function showKeys(bindings) {
    for (const key of keys) $('#key-' + key).value = bindings[key];
    $('#shortcut-error').textContent = '';
  }
  $('#shortcuts').addEventListener('click', () => {
    showKeys(prefs.shortcuts);
    shortcuts.showModal();
  });
  for (const key of keys) {
    const field = $('#key-' + key);
    const record = shortcuts.querySelector('[data-key="' + key + '"]');
    record.addEventListener('click', () => field.focus());
    field.addEventListener('focus', () => {
      record.textContent = '录制中';
      record.classList.add('recording');
      $('#shortcut-error').textContent = '请按 Ctrl 或 Alt 加字母、数字或 Enter。';
    });
    field.addEventListener('blur', () => {
      record.textContent = '录制';
      record.classList.remove('recording');
    });
    field.addEventListener('keydown', event => {
      if (event.key === 'Escape' || event.key === 'Tab') return;
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) return;
      const binding = combination(event);
      if (!binding || !supported(binding)) {
        if (!['Control', 'Alt', 'Shift'].includes(event.key)) $('#shortcut-error').textContent = '请选择带 Ctrl 或 Alt 的组合，避开浏览器和编辑快捷键。';
        return;
      }
      field.value = binding;
      field.blur();
      $('#shortcut-error').textContent = '';
    });
  }
  $('#keys-reset').addEventListener('click', () => showKeys(defaults));
  $('#keys-save').addEventListener('click', async () => {
    const values = keys.map(key => $('#key-' + key).value);
    if (new Set(values).size !== keys.length) {
      $('#shortcut-error').textContent = '三个操作需要使用不同的快捷键。';
      return;
    }
    prefs.shortcuts = Object.fromEntries(keys.map((key, index) => [key, values[index]]));
    try {
      await persist();
      shortcuts.close();
      notify('快捷键已保存');
    } catch {
      $('#shortcut-error').textContent = '保存失败，请重试。';
    }
  });

  const library = () => prefs.libraries.find(item => item.id === libraryId);
  const status = (message = '选图后，在编辑框中确认添加。') => { $('#sticker-status').textContent = message; };

  function selectLibrary(id) {
    libraryId = id;
    managing = false;
    $('#library-name-form').hidden = true;
    status();
    drawLibrary();
  }

  function drawLibrary() {
    const selected = library();
    const recent = libraryId === 'recent';
    const items = recent ? prefs.recent : selected?.items ?? [];
    const nav = $('#library-nav');
    nav.replaceChildren();
    for (const item of [{ name: '最近使用', id: 'recent' }, ...prefs.libraries]) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'library-tab';
      tab.title = item.name;
      tab.textContent = item.name;
      if (item.id === libraryId) tab.setAttribute('aria-current', 'true');
      tab.addEventListener('click', () => selectLibrary(item.id));
      nav.append(tab);
    }
    $('#library-title').textContent = selected?.name ?? '最近使用';
    $('#library-count').textContent = items.length + ' 张';
    const manage = $('#library-manage');
    manage.hidden = !selected && !items.length;
    manage.textContent = managing ? '完成' : '管理';
    manage.setAttribute('aria-pressed', String(managing));
    $('#library-actions').hidden = !selected || !managing;
    const grid = $('#sticker-grid');
    grid.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'dialog-tip';
      empty.textContent = recent ? '你发送过的图片表情会出现在这里。' : '还没有图片。点击「导入图片」从本地添加。';
      grid.append(empty);
    }
    for (const item of prefs.reverseStickers ? [...items].reverse() : items) {
      const cell = document.createElement('div');
      cell.className = 'sticker-cell';
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'sticker-pick';
      pick.title = item.name;
      const img = new Image();
      img.src = item.url;
      img.alt = item.name;
      pick.append(img);
      pick.addEventListener('click', () => {
        if (managing) return;
        const sender = $('#sticker-sender').value;
        stickers.close();
        selectImage(item, sender);
      });
      pick.disabled = managing;
      cell.append(pick);
      if (managing) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'icon sticker-remove';
        remove.textContent = '×';
        remove.setAttribute('aria-label', '移除 ' + item.name);
        remove.addEventListener('click', () => {
          items.splice(items.indexOf(item), 1);
          drawLibrary();
          void persist().catch(() => {});
        });
        cell.append(remove);
      }
      grid.append(cell);
    }
  }

  const order = $('#library-order');
  order.value = prefs.reverseStickers ? 'reverse' : 'forward';
  order.addEventListener('change', () => {
    prefs.reverseStickers = order.value === 'reverse';
    drawLibrary();
    $('#sticker-grid').scrollTop = 0;
    void persist().catch(() => {});
  });
  $('#library-manage').addEventListener('click', () => {
    managing = !managing;
    $('#library-name-form').hidden = true;
    if (managing) status('选择缩略图右上角的移除按钮来整理图片。');
    else status();
    drawLibrary();
  });
  function nameLibrary(rename) {
    editingName = rename;
    $('#library-name-form').hidden = false;
    $('#library-name').value = rename ? library().name : '';
    $('#library-name').focus();
  }
  $('#library-create').addEventListener('click', () => nameLibrary(false));
  $('#library-rename').addEventListener('click', () => nameLibrary(true));
  $('#library-cancel').addEventListener('click', () => { $('#library-name-form').hidden = true; });
  $('#library-name-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = $('#library-name').value.trim();
    if (!name) return;
    if (editingName) library().name = name;
    else {
      libraryId = crypto.randomUUID();
      prefs.libraries.push({ id: libraryId, name, items: [] });
      managing = false;
    }
    $('#library-name-form').hidden = true;
    drawLibrary();
    void persist().catch(() => {});
  });
  $('#library-delete').addEventListener('click', () => {
    const selected = library();
    if (!selected || !confirm('删除表情库「' + selected.name + '」？已添加的聊天表情会保留。')) return;
    prefs.libraries = prefs.libraries.filter(item => item !== selected);
    selectLibrary('recent');
    void persist().catch(() => {});
  });
  $('#library-files').addEventListener('change', async event => {
    const files = [...event.target.files];
    event.target.value = '';
    if (!files.length || importing) return;
    let selected = library();
    if (!selected) {
      selected = prefs.libraries.find(item => item.name === '我的表情');
      if (!selected) {
        selected = { id: crypto.randomUUID(), name: '我的表情', items: [] };
        prefs.libraries.push(selected);
      }
      selectLibrary(selected.id);
    }
    importing = true;
    let added = 0, failed = 0;
    status('正在导入…');
    for (const file of files) {
      try {
        const url = await upload(file);
        if (!selected.items.some(item => item.url === url)) {
          selected.items.push({ name: file.name.replace(/\.[^.]+$/, '').slice(0, 48), url });
          added++;
        }
      } catch { failed++; }
    }
    importing = false;
    drawLibrary();
    status('已导入 ' + added + ' 个' + (failed ? '，失败 ' + failed + ' 个' : ''));
    void persist().catch(() => {});
  });

  function openLibrary(sender) {
    setSenders($('#sticker-sender'), sender);
    selectLibrary(libraryId);
    stickers.showModal();
  }
  $('#stickers').addEventListener('click', () => openLibrary($('#sender').value));
  $('#compose-library').addEventListener('click', () => openLibrary($('#sender').value));
  return {
    rememberImage(item) {
      prefs.recent = [item, ...prefs.recent.filter(old => old.url !== item.url)].slice(0, 30);
      void persist().catch(() => {});
    },
    openEmoji(target) {
      const grid = $('#emoji-grid');
      grid.replaceChildren(...inlineFaces.map(item => {
        const pick = document.createElement('button');
        pick.type = 'button';
        pick.className = 'sticker-pick';
        pick.title = item.name;
        const img = new Image();
        img.src = item.url;
        img.alt = item.name;
        pick.append(img);
        pick.addEventListener('click', () => {
          if (!addSticker(item, target)) return;
          emoji.close();
          target.input.focus();
        });
        return pick;
      }));
      emoji.showModal();
    },
    shortcut(event) {
      if (shortcuts.open || stickers.open || emoji.open) return undefined;
      const pressed = combination(event);
      return keys.find(key => prefs.shortcuts[key] === pressed);
    }
  };
}
