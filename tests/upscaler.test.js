// /upscaler/: routing, offline shell, and (when Playwright is installed) an
// end-to-end run in headless Chromium, where WebGL2 runs on SwiftShader.
// The engine itself is shared with MABRIG-AI-VIDEO-SUITE, whose
// test/upscaler.test.js covers its maths (linear light, alpha, edges).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* e2e skipped */ }

function app() {
  const a = express();
  a.set('view engine', 'ejs');
  a.set('views', path.join(ROOT, 'views'));
  a.use('/public', express.static(path.join(ROOT, 'public')));
  a.use('/', require('../routes/public'));
  return new Promise((resolve) => {
    const s = a.listen(0, '127.0.0.1', () => resolve({ s, origin: `http://127.0.0.1:${s.address().port}` }));
  });
}

test('/upscaler redirects to /upscaler/ and the worker is served with its /upscaler/ scope', async () => {
  const { s, origin } = await app();
  try {
    const r = await fetch(`${origin}/upscaler`, { redirect: 'manual' });
    assert.equal(r.status, 301);
    assert.equal(r.headers.get('location'), '/upscaler/');
    const sw = await fetch(`${origin}/upscaler/sw.js`);
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type'), /javascript/);
    const page = await (await fetch(`${origin}/upscaler/`)).text();
    assert.match(page, /\/public\/js\/upscaler\.js/);
  } finally { s.close(); }
});

test('the offline shell caches every module the page and its worker import', () => {
  const sw = read('public/upscaler/sw.js');
  for (const f of ['engine.js', 'jobs.js', 'worker.js', 'gifenc.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public/upscaler', f)), f);
    assert.match(sw, new RegExp(`'/public/upscaler/${f.replace('.', '\\.')}'`), `sw caches ${f}`);
  }
  assert.match(read('public/js/upscaler.js'), /const UPSCALER_BASE = '\/public\/upscaler\/';/);
  assert.match(read('public/js/upscaler.js'), /register\('\/upscaler\/sw\.js', \{ scope: '\/upscaler\/' \}\)/);
});

test('end to end: the page upscales in its worker and keeps size and orientation',
  { skip: chromium ? false : 'playwright is not installed' }, async () => {
    const { s, origin } = await app();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e));
      await page.goto(`${origin}/upscaler/`);
      await page.waitForFunction(() => /GPU ready/.test(document.getElementById('gpuNote').textContent), null, { timeout: 30000 });
      assert.match(await page.textContent('#gpuNote'), /off the main thread/);
      const r = await page.evaluate(async () => {
        // drive the page's own pipeline through the file input
        const c = new OffscreenCanvas(40, 30), x = c.getContext('2d');
        x.fillStyle = '#f00'; x.fillRect(0, 0, 40, 15); x.fillStyle = '#00f'; x.fillRect(0, 15, 40, 15);
        const file = new File([await c.convertToBlob({ type: 'image/png' })], 'a.png', { type: 'image/png' });
        document.getElementById('target').value = 'x4';
        const dt = new DataTransfer(); dt.items.add(file);
        const input = document.getElementById('file'); input.files = dt.files; input.dispatchEvent(new Event('change'));
        for (let i = 0; i < 600 && !/^Done/.test(document.querySelector('.status')?.textContent || ''); i++)
          await new Promise((res) => setTimeout(res, 100));
        const bmp = await createImageBitmap(await (await fetch(document.querySelector('[data-role=after]').src)).blob());
        const y = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d'); y.drawImage(bmp, 0, 0);
        return { w: bmp.width, h: bmp.height, top: [...y.getImageData(80, 10, 1, 1).data],
                 bottom: [...y.getImageData(80, 110, 1, 1).data] };
      });
      assert.deepEqual([r.w, r.h], [160, 120]);
      assert.ok(r.top[0] > 200 && r.bottom[2] > 200, `no vertical flip: top ${r.top}, bottom ${r.bottom}`);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); s.close(); }
  });

// --- GIF round trip -------------------------------------------------------
/** Minimal GIF walker: frame count, per-frame delay (centiseconds), NETSCAPE loop count. */
function parseGif(b) {
  assert.equal(b.toString('latin1', 0, 3), 'GIF');
  const w = b.readUInt16LE(6), h = b.readUInt16LE(8), flags = b[10];
  let p = 13 + ((flags & 0x80) ? 3 * (2 << (flags & 7)) : 0);
  const delays = []; let loop = null, frames = 0;
  const skipSub = () => { while (b[p]) p += b[p] + 1; p++; };
  for (;;) {
    const t = b[p++];
    if (t === 0x3b) break;
    if (t === 0x21) {
      const label = b[p++];
      if (label === 0xf9) { delays.push(b.readUInt16LE(p + 2)); p += b[p] + 1; skipSub(); continue; }
      if (label === 0xff && b.toString('latin1', p + 1, p + 12) === 'NETSCAPE2.0') loop = b.readUInt16LE(p + 14);
      p += b[p] + 1; skipSub(); continue;
    }
    if (t === 0x2c) {
      frames++;
      const f = b[p + 8]; p += 9;
      if (f & 0x80) p += 3 * (2 << (f & 7));
      p++; skipSub(); continue;
    }
    throw new Error('bad GIF block 0x' + t.toString(16) + ' at ' + (p - 1));
  }
  return { w, h, frames, delays, loop };
}

test('animated GIF: frame count, per-frame delays and loop count are preserved',
  { skip: chromium ? false : 'playwright is not installed' }, async () => {
    const { GIFEncoder, quantize, applyPalette } =
      await import(require('node:url').pathToFileURL(path.join(ROOT, 'public/upscaler/gifenc.js')).href);
    const W = 48, H = 32;
    const frames = [0, 1, 2, 3].map((k) => {
      const d = new Uint8Array(W * H * 4);
      for (let i = 0; i < W * H; i++) { const x = i % W; d.set([(x * 5 + k * 60) & 255, k * 60, 255 - k * 60, 255], i * 4); }
      return d;
    });
    const makeGif = (repeat) => {
      const enc = GIFEncoder();
      frames.forEach((rgba, i) => {
        const pal = quantize(rgba, 256);
        enc.writeFrame(applyPalette(rgba, pal), W, H, { palette: pal, delay: [30, 70, 150, 1000][i], repeat });
      });
      enc.finish();
      return Buffer.from(enc.bytesView());
    };
    const { s, origin } = await app();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e));
      for (const [repeat, want] of [[0, 0], [3, 3], [-1, null]]) {   // forever, 3 repeats, play once
        const gif = makeGif(repeat);
        const src = parseGif(gif);
        assert.deepEqual([src.frames, src.delays, src.loop], [4, [3, 7, 15, 100], want]);
        await page.goto(`${origin}/upscaler/`);
        await page.waitForFunction(() => /GPU ready/.test(document.getElementById('gpuNote').textContent), null, { timeout: 30000 });
        await page.selectOption('#target', 'x2');
        await page.setInputFiles('#file', { name: 'a.gif', mimeType: 'image/gif', buffer: gif });
        await page.waitForFunction(() => /^Done/.test(document.querySelector('.item .status')?.textContent || ''), null,
          { timeout: 120000 });
        const b64 = await page.evaluate(async () => {
          const buf = new Uint8Array(await (await fetch(document.querySelector('.item [data-role=after]').src)).arrayBuffer());
          let t = ''; for (const v of buf) t += String.fromCharCode(v); return btoa(t);
        });
        const out = parseGif(Buffer.from(b64, 'base64'));
        assert.deepEqual([out.w, out.h, out.frames], [96, 64, 4]);
        assert.deepEqual(out.delays, src.delays, 'delays');
        assert.equal(out.loop, src.loop, `loop count for repeat=${repeat}`);
      }
      assert.deepEqual(errors, []);
    } finally { await browser.close(); s.close(); }
  });

// Video: needs ffmpeg/ffprobe on the test machine to make and inspect the clip.
const { execFileSync } = require('node:child_process');
const os = require('node:os');
let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

test('video: a WebM clip upscales to 720p with every frame, the sound and the right way up',
  { skip: !chromium ? 'playwright is not installed' : !hasFfmpeg && 'ffmpeg is not installed' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upv-'));
    const clip = path.join(dir, 'in.webm');
    // 160x90: top half red, bottom half blue, green square top-left; 10 frames with sound
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
      'color=red:s=160x90:r=10:d=1,drawbox=x=0:y=45:w=160:h=45:color=blue:t=fill,drawbox=x=0:y=0:w=12:h=12:color=lime:t=fill',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libvpx-vp9', '-c:a', 'libopus',
      '-pix_fmt', 'yuv420p', '-shortest', clip]);
    const { s, origin } = await app();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e));
      await page.goto(`${origin}/upscaler/`);
      await page.waitForFunction(() => /GPU ready/.test(document.getElementById('gpuNote').textContent), null, { timeout: 30000 });
      await page.selectOption('#target', '1280');
      await page.setInputFiles('#file', clip);
      await page.waitForFunction(() => /^Done/.test(document.querySelector('.item .status')?.textContent || '')
        || document.querySelector('.item .status.err'), null, { timeout: 300000 });
      const status = await page.textContent('.item .status');
      assert.match(status, /^Done/, status);
      const b64 = await page.evaluate(async () => {
        const b = new Uint8Array(await (await fetch(document.querySelector('.item video').src)).arrayBuffer());
        let t = ''; for (const v of b) t += String.fromCharCode(v); return btoa(t);
      });
      const out = path.join(dir, 'out.' + (await page.textContent('.item .acts .dims, .item [data-role=acts] .dims')).split('.').pop());
      fs.writeFileSync(out, Buffer.from(b64, 'base64'));
      const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries',
        'stream=codec_type,width,height,nb_read_frames', '-of', 'json', out]));
      const v = info.streams.find(x => x.codec_type === 'video');
      assert.deepEqual([v.width, v.height, +v.nb_read_frames], [1280, 720, 10]);
      assert.ok(info.streams.some(x => x.codec_type === 'audio'), 'sound kept');
      const d = execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        { maxBuffer: 64 << 20 });
      const px = (x, y) => [...d.subarray((y * 1280 + x) * 3, (y * 1280 + x) * 3 + 3)];
      assert.ok(px(30, 30)[1] > 180 && px(30, 30)[0] < 80, `green marker stays top-left: ${px(30, 30)}`);
      assert.ok(px(640, 150)[0] > 180, `top is red: ${px(640, 150)}`);
      assert.ok(px(640, 600)[2] > 180, `bottom is blue: ${px(640, 600)}`);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); s.close(); }
  });
