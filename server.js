import { encodeMP4 } from './encoder.js';
import { projectStore } from './projects.js';
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { timeline, inlineFaces, textParts } from './public/phone.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const data = process.env.CHAT_DATA_DIR || join(root, 'data');
const media = join(data, 'media');
const output = process.env.CHAT_OUTPUT_DIR || join(root, '输出');
let projects;
const preferences = join(data, 'preferences.json');
const ffmpeg = process.env.CHAT_FFMPEG || 'ffmpeg';
const mime = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', mp4: 'video/mp4' };
const assetPattern = /^\/(?:media\/[0-9a-f]{64}|emoji\/face-[1-6]|demo\/(?:an|xia|coast|wave))\.(?:png|jpg|gif)$/;
const limit = (n, min, max, fallback) => Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
const text = (value, length) => typeof value === 'string' ? value.slice(0, length) : '';
const asset = value => typeof value === 'string' && assetPattern.test(value) ? value : '';
const sampleMode = process.argv.includes('--sample');
let job = { state: 'idle' };
let writeQueue = Promise.resolve();
let origin;

function clean(value) {
  const person = (item, fallback) => ({ name: text(item?.name, 40) || fallback, avatar: asset(item?.avatar) });
  const roles = [];
  const ids = new Set();
  const add = (id, item, fallback) => {
    if (!id || ids.has(id)) return;
    ids.add(id);
    roles.push({ id, ...person(item, fallback) });
  };
  if (Array.isArray(value?.roles)) {
    for (const r of value.roles) add(text(r?.id, 80), r, '角色 ' + (roles.length + 1));
  }
  if (!roles.length) add('me', value?.me, '我');
  if (roles.length < 2) add(ids.has('other') ? 'me' : 'other', value?.other, '对方');
  const selfRoleId = ids.has(value?.selfRoleId) ? value.selfRoleId : roles[0].id;
  const peerId = roles.find(r => r.id === value?.peerId && r.id !== selfRoleId)?.id
    ?? roles.find(r => r.id !== selfRoleId).id;
  return {
    composer: {
      sender: text(value?.composer?.sender,80), anchor: text(value?.composer?.anchor,80),
      text: text(value?.composer?.text,2000), image: asset(value?.composer?.image),
      stickers: (Array.isArray(value?.composer?.stickers) ? value.composer.stickers : []).slice(0,200)
        .map(s => ({token:text(s?.token,100),url:asset(s?.url)}))
    },
    exportSettings: { width: value?.exportSettings?.width === 720 ? 720 : 1080,
      fps: value?.exportSettings?.fps === 24 ? 24 : 30 },
    roles, selfRoleId, peerId, title: text(value?.title, 40),
    mode: value?.mode === 'group' ? 'group' : 'private',
    interval: limit(value?.interval, 0, 20000, 550),
    typing: value?.typing !== false,
    statusTime: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value?.statusTime) ? value.statusTime : '09:41',
    theme: ['default', 'dark', 'custom'].includes(value?.theme) ? value.theme : 'default',
    background: /\.(png|jpg)$/.test(value?.background) ? asset(value.background) : '',
    messages: (Array.isArray(value?.messages) ? value.messages : []).flatMap(cleanMessage)
      .map(m => ids.has(m.senderId) ? m : { ...m, senderId: peerId })
  };
}

function cleanMessage(value) {
  const message = {
    id: text(value?.id, 80) || randomUUID(),
    senderId: text(value?.senderId ?? value?.sender, 80),
    text: text(value?.text, 2000),
    image: asset(value?.image),
    delay: limit(value?.delay, 0, 20000, null),
    speed: limit(value?.speed, 0.1, 2, 1),
    stickers: []
  };
  if (message.image || !Array.isArray(value?.stickers)) return [message];
  const references = new Map(value.stickers.slice(0, 200).map(s => [text(s?.token, 100), asset(s?.url)]));
  const result = [];
  let content = '';
  const stickers = new Map();
  function add(text, image = '', inline = []) {
    const id = result.length ? message.id.slice(0, 70) + '-' + result.length : message.id;
    result.push({ ...message, id, text, image, stickers: inline, delay: null });
  }
  function flushText() {
    if (content.trim()) add(content, '', [...stickers.values()]);
    content = '';
    stickers.clear();
  }
  for (const part of textParts(message.text)) {
    const url = references.get(part);
    const face = inlineFaces.find(item => item.url === url && (part === item.emoji || part.startsWith('〔表情:')));
    if (face) {
      content += face.emoji;
      stickers.set(face.emoji, { token: face.emoji, url });
    } else if (url && part.startsWith('〔表情:')) {
      flushText();
      add('', url);
    } else content += part;
  }
  flushText();
  if (!result.length) return [message];
  result.at(-1).delay = message.delay;
  return result;
}

function cleanPreferences(value) {
  const shortcuts = {};
  for (const key of ['me', 'other', 'save']) {
    if (/^(?:(?:Ctrl|Alt|Shift)\+){1,3}(?:Enter|[A-Z0-9])$/.test(value?.shortcuts?.[key])) {
      shortcuts[key] = value.shortcuts[key];
    }
  }
  const items = list => Array.isArray(list) ? list.map(item => ({
    name: text(item?.name, 48) || '表情', url: asset(item?.url)
  })).filter(item => item.url) : [];
  return {
    shortcuts,
    reverseStickers: value?.reverseStickers === true,
    libraries: Array.isArray(value?.libraries) ? value.libraries.map(library => ({
      id: text(library?.id, 80) || randomUUID(), name: text(library?.name, 24) || '表情库', items: items(library?.items)
    })) : [],
    recent: items(value?.recent).slice(0, 30)
  };
}

function json(res, code, object) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(object));
}

async function body(req, max) {
  const parts = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > max) throw new Error('文件或工程过大');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function sendFile(res, path, ext, download = false) {
  const info = await stat(path);
  res.writeHead(200, {
    'Content-Type': mime[ext],
    'Content-Length': info.size,
    'Cache-Control': download || ext === 'html' || ext === 'js' || ext === 'css' ? 'no-store' : 'private, max-age=86400',
    ...(download && { 'Content-Disposition': `attachment; filename="${download}"` })
  });
  const stream = createReadStream(path);
  stream.on('error', error => res.destroy(error));
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

async function saveJson(path, value) {
  const pending = writeQueue.then(async () => {
    const temp = path + '.tmp';
    await writeFile(temp, JSON.stringify(value), 'utf8');
    await rename(temp, path);
  });
  writeQueue = pending.catch(() => {});
  return pending;
}

async function readJson(path, normalize) {
  try { return normalize(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function importImage(req) {
  const bytes = await body(req, 30 * 1024 * 1024);
  const prefix = bytes.subarray(0, 6).toString('ascii');
  const ext = prefix === 'GIF89a' || prefix === 'GIF87a' ? 'gif'
    : bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'png'
    : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'jpg' : '';
  if (!ext) throw new Error('请选择有效的 PNG、JPG 或 GIF 图片');
  const name = createHash('sha256').update(bytes).digest('hex') + '.' + ext;
  const temp = join(media, randomUUID() + '.tmp');
  await writeFile(temp, bytes);
  try { await rename(temp, join(media, name)); }
  finally { await rm(temp, { force: true }); }
  return '/media/' + name;
}

async function renderVideo(project, name, fixedDuration) {
  const out = join(output, name);
  const temp = out + '.part.mp4';
  const appBrowser = process.env.CHAT_CHROME
    ? { executablePath: process.env.CHAT_CHROME } : { channel: 'chrome' };
  let browser, encoder, completed;
  let diagnostics = '';
  try {
    if (process.platform === 'win32' && !process.env.CHAT_CHROME) {
      browser = await chromium.launch({channel:'msedge', headless:true})
        .catch(() => chromium.launch(appBrowser));
    } else browser = await chromium.launch(appBrowser);
    const page = await browser.newPage({ viewport: { width: 360, height: 640 }, deviceScaleFactor: project.exportSettings.width / 360, locale: 'zh-CN' });
    await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    await page.goto(origin + '/render.html');
    await page.waitForFunction(() => typeof window.loadScene === 'function');
    const duration = await page.evaluate(value => window.loadScene(value), project);
    const {fps} = project.exportSettings;
    const frames = Math.ceil((fixedDuration ?? duration) * fps / 1000);
    if (!process.env.CHAT_FFMPEG) {
      await encodeMP4(page, temp, frames, project.exportSettings, value => { job.progress = value; });
    } else {
      encoder = spawn(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'image2pipe', '-framerate', String(fps), '-vcodec', 'mjpeg', '-i', 'pipe:0',
        '-an', '-c:v', 'libx264', '-vf', 'scale=in_range=full:out_range=limited:out_color_matrix=bt709',
        '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_range', 'tv', '-preset', 'fast', '-crf', '18',
        '-r', String(fps), '-fps_mode', 'cfr', '-movflags', '+faststart', temp],
      { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      let encoderError;
      encoder.stderr.setEncoding('utf8');
      encoder.stderr.on('data', line => { diagnostics = (diagnostics + line).slice(-1000); });
      encoder.stdin.on('error', error => { encoderError ||= error; });
      encoder.on('error', error => { encoderError ||= error; });
      completed = new Promise(resolve => encoder.once('close', resolve));
      for (let index = 0; index < frames; index++) {
        await page.evaluate(ms => window.drawFrame(ms), index * 1000 / fps);
        const frame = await page.screenshot({ type: 'jpeg', quality: 94 });
        if (encoderError) throw encoderError;
        if (!encoder.stdin.write(frame)) await once(encoder.stdin, 'drain');
        job.progress = Math.floor((index + 1) / frames * 97);
      }
      encoder.stdin.end();
      if (await completed !== 0) throw encoderError || new Error(diagnostics || '编码出错');
    }
    await rename(temp, out);
    job = { projectId:job.projectId, state: 'done', progress: 100, file: '/download/' + name };
    console.log('视频已保存：' + out);
  } catch (error) {
    if (encoder) {
      encoder.stdin.destroy();
      encoder.kill();
      await completed;
    }
    await rm(temp, { force: true });
    const reason = error.code === 'ENOENT' ? '找不到 FFmpeg。请将 ffmpeg.exe 放到 BubbleCut 启动器旁并重启，或设置 CHAT_FFMPEG。' : /[Cc]hrom(?:e|ium).*not found|Executable doesn't exist/i.test(error.message)
      ? '找不到浏览器。请安装 Edge 或 Chrome，或设置 CHAT_CHROME 后重启。' : error.message;
    job = { projectId:job.projectId, state: 'error', message: reason };
    console.error(reason);
    if (sampleMode) process.exitCode = 1;
  } finally {
    await browser?.close();
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== new URL(origin).host) return json(res, 403, { error: '仅支持本机访问' });
    const { pathname } = new URL(req.url, origin);
    if (req.method !== 'GET' && req.headers.origin !== origin) return json(res, 403, { error: '仅支持本页提交' });
    if (req.method === 'GET') {
      if (pathname === '/api/version') return json(res, 200, { app: 'bubblecut', version: '1.2.0' });
      if (pathname === '/api/preferences') return json(res, 200, await readJson(preferences, cleanPreferences));
      if (pathname === '/api/export') return json(res, 200, job);
      if (assetPattern.test(pathname)) {
        const base = pathname.startsWith('/media/') ? media : join(root, 'public', pathname.split('/')[1]);
        return await sendFile(res, join(base, pathname.split('/').at(-1)), pathname.split('.').at(-1));
      }
      const download = pathname.match(/^\/download\/(chat-[\w-]+\.mp4)$/);
      if (download) return await sendFile(res, join(output, download[1]), 'mp4', download[1]);
      const file = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (/^(?:index\.html|render\.html|phone\.(?:js|css)|editor\.(?:js|css)|tools\.js|library\.js|icons\.js|studio\.css)$/.test(file)) {
        return await sendFile(res, join(root, 'public', file), file.split('.').at(-1));
      }
      return json(res, 404, { error: '文件不存在' });
    }
    if (req.method === 'POST' && pathname === '/api/media') {
      return json(res, 201, { url: await importImage(req) });
    }
    if (req.method === 'POST' && pathname === '/api/projects') {
      const request = JSON.parse(await body(req, 4 * 1024 * 1024));
      projects ??= projectStore(data, clean);
      return json(res, 200, projects(request));
    }
    if (req.method === 'PUT' && pathname === '/api/preferences') {
      await saveJson(preferences, cleanPreferences(JSON.parse(await body(req, 4 * 1024 * 1024))));
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/export') {
      if (job.state === 'running') return json(res, 409, { error: '已有视频正在导出' });
      const payload = JSON.parse(await body(req, 4 * 1024 * 1024));
      const project = clean(payload);
      if (job.state === 'running') return json(res, 409, { error: '已有视频正在导出' });
      if (!timeline(project).events.length) return json(res, 400, { error: '请先添加消息' });
      job = { projectId:text(payload.projectId,80), state: 'running', progress: 0 };
      void renderVideo(project, 'chat-' + Date.now() + '.mp4');
      return json(res, 202, job);
    }
    return json(res, 404, { error: '找不到此功能' });
  } catch (error) {
    if (!res.headersSent) json(res, error.code === 'ENOENT' ? 404 : 400, { error: error.message });
    else res.destroy(error);
  }
});

await Promise.all([mkdir(media, { recursive: true }), mkdir(output, { recursive: true })]);
server.listen(sampleMode ? 0 : Number(process.env.CHAT_PORT || 3211), '127.0.0.1');
await once(server, 'listening').catch(error => {
  console.error(error.code === 'EADDRINUSE' ? '端口已被占用，请检查是否已启动。' : error.message);
  process.exit(1);
});
origin = 'http://127.0.0.1:' + server.address().port;
if (sampleMode) {
  const { example } = await import('./public/phone.js');
  job = { state: 'running', progress: 0 };
  await renderVideo(clean(example), 'chat-sample.mp4', 5000);
  server.close();
} else {
  console.log('泡幕 BubbleCut v1.2 已启动：' + origin);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const opener = spawn('explorer.exe', [origin], { detached: true, stdio: 'ignore' });
    opener.on('error', () => console.log('请在浏览器打开 ' + origin));
    opener.unref();
  }
}
