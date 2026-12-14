import { openSync, writeSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function encodeMP4(page, path, frames, {width, fps}, progress) {
  await page.addScriptTag({path:fileURLToPath(new URL('./node_modules/mp4-muxer/build/mp4-muxer.js', import.meta.url))});
  await page.evaluate(async ({frames, width, fps}) => {
    const height = width * 16 / 9;
    const config = { codec: 'avc1.420028', width, height, bitrate: 8000000,
      framerate: fps, latencyMode: 'realtime', hardwareAcceleration: 'prefer-software', avc: { format: 'avc' } };
    if (!window.VideoEncoder || !(await VideoEncoder.isConfigSupported(config)).supported)
      throw new Error('当前浏览器不支持 H.264 编码，请更新 Edge 或指定 CHAT_FFMPEG。');
    const blocks = [];
    const target = new Mp4Muxer.StreamTarget({
      chunked: true, chunkSize: 512 * 1024,
      onData(data, position) {
        let str = '';
        for (let i = 0; i < data.length; i += 8192)
          str += String.fromCharCode(...data.subarray(i, i + 8192));
        blocks.push([position, btoa(str)]);
      }
    });
    const mux = new Mp4Muxer.Muxer({target, video: {codec:'avc', width, height, frameRate:fps},
      fastStart: {expectedVideoChunks:frames}});
    let failure, count = 0;
    const encoder = new VideoEncoder({
      output(chunk, meta) {
        try { mux.addVideoChunk(chunk, meta); count++; } catch (err) { failure = err; }
      },
      error(err) { failure = err; }
    });
    encoder.configure(config);
    window.encodeFrame = async ([jpeg, i]) => {
      if (failure) throw failure;
      const bytes = Uint8Array.from(atob(jpeg), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/jpeg'}));
      const timestamp = Math.round(i * 1e6 / fps);
      const frame = new VideoFrame(bitmap, {timestamp, duration:Math.round((i+1)*1e6/fps)-timestamp});
      bitmap.close();
      try { encoder.encode(frame, {keyFrame:i % 60 === 0}); } finally { frame.close(); }
      if (encoder.encodeQueueSize > 6 || i === frames - 1) await encoder.flush();
      if (failure) throw failure;
      if (i === frames - 1) {
        encoder.close();
        if (count !== frames) throw new Error('编码帧数不完整，请重试。');
        mux.finalize();
      }
      return blocks.splice(0);
    };
  }, {frames, width, fps});
  const fd = openSync(path, 'w');
  try {
    for (let i = 0; i < frames; i++) {
      await page.evaluate(ms => window.drawFrame(ms), i * 1000 / fps);
      const jpeg = await page.screenshot({ type:'jpeg', quality:94 });
      const blocks = await page.evaluate(args => window.encodeFrame(args), [jpeg.toString('base64'), i]);
      for (const [position, block] of blocks) {
        const data = Buffer.from(block, 'base64');
        if (writeSync(fd, data, 0, data.length, position) !== data.length) throw new Error('视频写入不完整');
      }
      progress(Math.floor((i+1)*97/frames));
    }
  } finally { closeSync(fd); }
}
