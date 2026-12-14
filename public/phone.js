const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
const element = (tag, className) => Object.assign(document.createElement(tag), { className });
const firstChar = text => [...segmenter.segment(text.trim())][0]?.segment || '？';
export const inlineFaces = ['🙂', '😉', '😄', '😮', '💪', '😴'].map((emoji, index) => ({
  emoji, name: ['微笑', '眨眼', '偷笑', '惊讶', '加油', '晚安'][index], url: '/emoji/face-' + (index + 1) + '.png'
}));
export const textParts = text => text.split(/(〔表情:[^〕]+〕|🙂|😉|😄|😮|💪(?![🏻-🏿])|😴)/gu);
const isGif = url => url.endsWith('.gif');

export const example = {
  mode: 'private', title: '', selfRoleId: 'me', peerId: 'other',
  roles: [
    { id: 'me', name: '林小夏', avatar: '/demo/xia.png' },
    { id: 'other', name: '陈予安', avatar: '/demo/an.png' }
  ],
  interval: 550,
  typing: true,
  statusTime: '09:41',
  theme: 'default',
  background: '',
  messages: [
    { id: 'one', senderId: 'other', text: '周末去看海吗？ 🌊', image: '', delay: null },
    { id: 'two', senderId: 'me', text: '好呀，来看看我拍的晚霞。', image: '', delay: null },
    { id: 'three', senderId: 'me', text: '', image: '/demo/coast.jpg', delay: null },
    { id: 'four', senderId: 'other', text: '', image: '/demo/wave.gif', delay: null }
  ]
};

export function participants(project) {
  return project.roles.filter(r => project.mode === 'group' || r.id === project.selfRoleId || r.id === project.peerId);
}

export function conversation(project) {
  const ids = new Set(participants(project).map(r => r.id));
  return project.messages.filter(m => ids.has(m.senderId));
}

export function timeline(project) {
  let time = 350;
  const events = conversation(project).filter(m => m.image || m.text.trim()).map(message => {
    const letters = project.typing && message.senderId === project.selfRoleId && !message.image
      ? textParts(message.text).flatMap(part => message.stickers?.some(item => item.token === part)
        ? [part] : [...segmenter.segment(part)].map(item => item.segment))
      : [];
    const start = time;
    const sent = start + letters.length * 40 + (letters.length ? 100 : 0);
    time = sent + (message.delay ?? project.interval);
    return { message, letters, start, sent };
  });
  const last = events.at(-1);
  return { events, duration: last ? Math.max(1800, time, last.sent + 1450) : 1500 };
}

export function makePhone(root, exporting = false) {
  root.innerHTML = `
    <div class="status-bar"><span class="status-time"></span><span class="status-icons" aria-hidden="true">
      <span class="signal"><i></i><i></i><i></i><i></i></span><span>5G</span><span class="battery"></span>
    </span></div>
    <div class="chat-header"><span class="chat-back"></span><strong></strong><span class="chat-more">···</span></div>
    <div class="chat-log"><div class="chat-time">9:41</div><div class="chat-messages"></div></div>
    <div class="chat-footer"><div class="chat-composer">
      <span class="phone-tool" aria-hidden="true">◖</span><div class="chat-input"></div>
      <span class="phone-tool" aria-hidden="true">☺</span><span class="phone-tool" aria-hidden="true">+</span>
    </div><div class="home-bar"></div></div>`;
  const title = root.querySelector('strong');
  const statusTime = root.querySelector('.status-time');
  const log = root.querySelector('.chat-log');
  const list = root.querySelector('.chat-messages');
  const input = root.querySelector('.chat-input');
  let project, plan, visible = 0, gifTick = 0, previewEpoch = null, typedText = '';
  const gifSources = new Map();
  const gifViews = [];

  async function openGif(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('GIF 文件无法读取');
    const decoder = new ImageDecoder({ type: 'image/gif', data: await response.arrayBuffer() });
    try {
      await decoder.tracks.ready;
      const count = decoder.tracks.selectedTrack.frameCount;
      let total = 0, width, height;
      const ends = [];
      for (let index = 0; index < count; index++) {
        const { image } = await decoder.decode({ frameIndex: index });
        try {
          width ??= image.displayWidth;
          height ??= image.displayHeight;
          total += Math.max(20, (image.duration || 100000) / 1000);
          ends.push(total);
        } finally {
          image.close();
        }
      }
      return { decoder, ends, total, width, height, repeat: decoder.tracks.selectedTrack.repetitionCount };
    } catch (error) {
      decoder.close();
      throw error;
    }
  }

  function getGif(url) {
    if (!gifSources.has(url)) {
      const source = openGif(url);
      source.catch(() => gifSources.delete(url));
      gifSources.set(url, source);
    }
    return gifSources.get(url);
  }

  function image(url, className, label) {
    const img = element('img', className);
    img.src = url;
    img.alt = label;
    return img;
  }

  function picture(url, className, label, start, speed = 1) {
    if (isGif(url) && (exporting || globalThis.ImageDecoder)) {
      const canvas = element('canvas', className);
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', label);
      const view = { canvas, start, speed, added: performance.now(), last: -1 };
      view.ready = getGif(url).then(source => {
        view.source = source;
        canvas.width = source.width;
        canvas.height = source.height;
        if (className === 'chat-media') {
          const scale = Math.min(1, 156 / source.width, 182 / source.height);
          canvas.style.width = source.width * scale + 'px';
          canvas.style.height = source.height * scale + 'px';
        }
        if (!exporting && canvas.isConnected) scroll();
      }).catch(error => {
        if (exporting) throw error;
        canvas.replaceWith(image(url, className, label));
      });
      gifViews.push(view);
      if (!exporting && !gifTick) gifTick = requestAnimationFrame(animateGifs);
      return canvas;
    }
    return image(url, className, label);
  }

  function paintText(target, text, message, start) {
    target.replaceChildren(...textParts(text).map(part => {
      const sticker = message?.stickers?.find(item => item.token === part);
      return sticker ? picture(sticker.url, 'inline-sticker', '表情', start) : document.createTextNode(part);
    }));
  }

  function append(event) {
    const { message, sent } = event;
    const self = message.senderId === project.selfRoleId;
    const person = project.roles.find(r => r.id === message.senderId);
    const row = element('div', self ? 'chat-line self' : 'chat-line');
    if (person.avatar) row.append(picture(person.avatar, 'avatar', person.name + '的头像', sent));
    else {
      const avatar = element('span', 'avatar initial');
      avatar.textContent = firstChar(person.name);
      row.append(avatar);
    }
    if (message.image) row.append(picture(message.image, 'chat-media', '图片消息', sent, message.speed ?? 1));
    else {
      const bubble = element('div', 'bubble');
      paintText(bubble, message.text, message, sent);
      row.append(bubble);
    }
    if (!self && project.mode === 'group') {
      const body = element('div', 'group-body');
      const name = element('div', 'group-name');
      name.textContent = person.name;
      body.append(name, row.lastElementChild);
      row.append(body);
    }
    list.append(row);
  }

  function clear() {
    visible = 0;
    typedText = '';
    gifViews.length = 0;
    list.replaceChildren();
    input.textContent = '';
  }

  function scroll() {
    log.scrollTop = log.scrollHeight;
    input.scrollTop = input.scrollHeight;
  }
  if (!exporting) root.addEventListener('load', scroll, true);

  async function drawGifs(time, now = performance.now()) {
    for (const view of [...gifViews]) {
      if (!view.canvas.isConnected) continue;
      if (exporting) await view.ready;
      if (!view.source) continue;
      const { total, ends, repeat, decoder } = view.source;
      const elapsed = Math.max(0, time === null ? now - view.added : time - view.start) * view.speed;
      const offset = elapsed >= total * (repeat + 1) ? total - 0.001 : elapsed % total;
      const index = ends.findIndex(end => offset < end);
      if (index === view.last) continue;
      const { image } = await decoder.decode({ frameIndex: index, completeFramesOnly: true });
      try {
        const { canvas } = view;
        const context = canvas.getContext('2d');
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        view.last = index;
      } finally {
        image.close();
      }
    }
  }

  async function animateGifs(now) {
    try {
      await drawGifs(previewEpoch === null ? null : now - previewEpoch, now);
    } catch (error) {
      console.warn('GIF 播放失败', error);
      gifTick = 0;
      return;
    }
    for (let index = gifViews.length - 1; index >= 0; index--) {
      if (!gifViews[index].canvas.isConnected) gifViews.splice(index, 1);
    }
    gifTick = gifViews.length ? requestAnimationFrame(animateGifs) : 0;
  }

  function setTime(time) {
    if (!exporting) previewEpoch = Number.isFinite(time) ? performance.now() - time : null;
    let changed = false;
    if (visible && plan.events[visible - 1].sent > time) {
      clear();
      changed = true;
    }
    while (visible < plan.events.length && plan.events[visible].sent <= time) {
      append(plan.events[visible++]);
      if (list.childElementCount > 32) list.firstElementChild.remove();
      changed = true;
    }
    const next = plan.events[visible];
    const typed = next?.letters.slice(0, Math.max(0, Math.floor((time - next.start) / 40))).join('') || '';
    if (typedText !== typed) {
      typedText = typed;
      paintText(input, typed, next?.message, next?.start);
      changed = true;
    }
    if (!exporting) {
      if (changed) scroll();
      return;
    }
    return (async () => {
      if (changed) await Promise.all([...root.querySelectorAll('img')].map(img => img.decode()));
      await drawGifs(time);
      if (changed) scroll();
    })();
  }

  function setProject(value, focusId) {
    project = value;
    plan = timeline(value);
    title.textContent = value.mode === 'group'
      ? (value.title.trim() || '群聊') + ' (' + value.roles.length + ')'
      : value.roles.find(r => r.id === value.peerId).name || '对方';
    statusTime.textContent = value.statusTime || '09:41';
    root.dataset.theme = value.theme || 'default';
    log.style.backgroundImage = value.theme === 'custom' && value.background ? `url("${value.background}")` : '';
    clear();
    if (!exporting) {
      const index = plan.events.findIndex(e => e.message.id === focusId);
      const end = index < 0 ? plan.events.length : index + 1;
      visible = Math.max(0, end - 32);
      while (visible < end) append(plan.events[visible++]);
      scroll();
      return plan.duration;
    }
    return (async () => {
      const urls = new Set([...participants(value).map(r => r.avatar), value.theme === 'custom' && value.background,
        ...conversation(value).flatMap(m => [m.image, ...(m.stickers ?? []).filter(s => m.text.includes(s.token)).map(s => s.url)])]);
      for (const url of urls) {
        if (!url) continue;
        if (isGif(url)) await getGif(url);
        else {
          const image = new Image();
          image.src = url;
          await image.decode();
        }
      }
      await document.fonts.ready;
      return plan.duration;
    })();
  }

  return { setProject, setTime, reset: clear };
}
