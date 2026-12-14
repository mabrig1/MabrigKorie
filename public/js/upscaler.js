/* Upscaler — GPU image and GIF upscaling, entirely client side.
   Pipeline: denoise -> Lanczos-3 (H) -> Lanczos-3 (V) -> anti-ringing -> clamped unsharp.
   Served at /upscaler/; assets live under /public/upscaler/. */
/* ============================================================
   GPU upscaling pipeline — WebGL2
   Passes: [denoise] -> Lanczos3 horizontal -> Lanczos3 vertical -> clamped unsharp
   ============================================================ */

const VERT = `#version 300 es
out vec2 vUV;
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG_LANCZOS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 frag;
uniform sampler2D uTex;
uniform vec2 uSrc;
uniform vec2 uDst;
uniform vec2 uDir;
uniform float uFlip;
uniform float uAntiRing;

const float PI = 3.141592653589793;

float sinc1(float x){
  float ax = abs(x);
  if (ax < 1e-5) return 1.0;
  float px = PI * x;
  return sin(px) / px;
}
float lanczos3(float x){
  if (abs(x) >= 3.0) return 0.0;
  return sinc1(x) * sinc1(x / 3.0);
}

void main(){
  vec2 uv = vec2(vUV.x, mix(vUV.y, 1.0 - vUV.y, uFlip));
  vec2 dstPx = uv * uDst;
  vec2 scale = uSrc / uDst;
  vec2 srcPx = dstPx * scale - 0.5;

  float axis = dot(srcPx, uDir);
  float base = floor(axis);
  // widen the kernel when shrinking so we average instead of alias
  float fs = max(dot(scale, uDir), 1.0);
  float inv = 1.0 / fs;

  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  // bracket of the two taps either side of the sample point, for anti-ringing
  vec3 lo = vec3(1e9);
  vec3 hi = vec3(-1e9);

  for (int i = -9; i <= 9; i++){
    float sp = base + float(i);
    float w = lanczos3((sp - axis) * inv);
    if (w != 0.0){
      vec2 coord = srcPx + uDir * (sp - axis);
      vec4 s = texture(uTex, (coord + 0.5) / uSrc);
      acc  += s * w;
      wsum += w;
      if (abs(sp - axis) <= 1.0){
        lo = min(lo, s.rgb);
        hi = max(hi, s.rgb);
      }
    }
  }

  vec4 res = acc / max(wsum, 1e-5);
  // Lanczos overshoots at hard edges; pull the result back towards the
  // range of its nearest neighbours to kill the dark/bright halo.
  if (uAntiRing > 0.0 && hi.r >= lo.r){
    res.rgb = mix(res.rgb, clamp(res.rgb, lo, hi), uAntiRing);
  }
  frag = res;
}`;

const FRAG_DENOISE = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 frag;
uniform sampler2D uTex;
uniform vec2 uSrc;

void main(){
  vec2 ts = 1.0 / uSrc;
  vec4 c = texture(uTex, vUV);
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  const float sigma = 0.075;
  for (int dy = -1; dy <= 1; dy++){
    for (int dx = -1; dx <= 1; dx++){
      vec3 s = texture(uTex, vUV + vec2(float(dx), float(dy)) * ts).rgb;
      vec3 d = s - c.rgb;
      float dist2 = dot(d, d);
      float w = exp(-dist2 / (2.0 * sigma * sigma));
      acc += s * w;
      wsum += w;
    }
  }
  frag = vec4(acc / max(wsum, 1e-5), c.a);
}`;

const FRAG_SHARPEN = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 frag;
uniform sampler2D uTex;
uniform vec2 uSrc;
uniform float uAmount;
uniform float uFlip;

void main(){
  vec2 uv = vec2(vUV.x, mix(vUV.y, 1.0 - vUV.y, uFlip));
  vec2 ts = 1.0 / uSrc;
  vec4 c = texture(uTex, uv);

  vec3 blur = vec3(0.0);
  vec3 mn = vec3(1e9);
  vec3 mx = vec3(-1e9);
  // 3x3 gaussian, and local extrema for halo clamping
  float kern[9] = float[9](1.0,2.0,1.0, 2.0,4.0,2.0, 1.0,2.0,1.0);
  int k = 0;
  for (int dy = -1; dy <= 1; dy++){
    for (int dx = -1; dx <= 1; dx++){
      vec3 s = texture(uTex, uv + vec2(float(dx), float(dy)) * ts).rgb;
      blur += s * kern[k];
      mn = min(mn, s);
      mx = max(mx, s);
      k++;
    }
  }
  blur /= 16.0;

  vec3 detail = c.rgb - blur;
  vec3 sharp = c.rgb + detail * uAmount;
  // clamp into the local neighbourhood so edges gain contrast without ringing
  sharp = clamp(sharp, mn, mx);
  frag = vec4(clamp(sharp, 0.0, 1.0), c.a);
}`;

const GL = (() => {
  let canvas = null, gl = null, progs = {}, maxTex = 4096, failed = false;

  function init(){
    if (gl || failed) return gl;
    canvas = document.createElement('canvas');
    gl = canvas.getContext('webgl2', {
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      antialias: false,
      alpha: true
    });
    if (!gl){ failed = true; return null; }
    maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    progs.lanczos = build(VERT, FRAG_LANCZOS);
    progs.denoise = build(VERT, FRAG_DENOISE);
    progs.sharpen = build(VERT, FRAG_SHARPEN);
    return gl;
  }

  function build(vsSrc, fsSrc){
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
        throw new Error('Shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS))
      throw new Error('Link: ' + gl.getProgramInfoLog(p));
    return p;
  }

  function texFromSource(src){
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    clampLinear();
    return t;
  }

  function blankTex(w, h){
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    clampLinear();
    return t;
  }

  function clampLinear(){
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  function pass(prog, inTex, outTex, outW, outH, uniforms){
    let fb = null;
    if (outTex){
      fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inTex);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
    for (const [name, val] of Object.entries(uniforms)){
      const loc = gl.getUniformLocation(prog, name);
      if (loc === null) continue;
      if (Array.isArray(val)) gl.uniform2f(loc, val[0], val[1]);
      else gl.uniform1f(loc, val);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (fb) gl.deleteFramebuffer(fb);
  }

  /** Upscale any canvas-drawable source. Returns the shared GL canvas. */
  function run(source, srcW, srcH, dstW, dstH, opts){
    if (!init()) throw new Error('WebGL2 is not available in this browser.');
    const cap = Math.min(maxTex, 16384);
    if (dstW > cap || dstH > cap)
      throw new Error(`Output ${dstW}x${dstH} exceeds this GPU's limit of ${cap}px.`);

    canvas.width = dstW;
    canvas.height = dstH;

    const made = [];
    let cur = texFromSource(source);
    made.push(cur);
    let curW = srcW, curH = srcH;

    if (opts.denoise){
      const t = blankTex(curW, curH); made.push(t);
      pass(progs.denoise, cur, t, curW, curH, { uSrc: [curW, curH] });
      cur = t;
    }

    // 0 = raw Lanczos (ringy on hard edges), 1 = fully clamped to neighbours
    const ar = opts.antiRing === undefined ? 0.85 : opts.antiRing;

    // horizontal resample
    const hz = blankTex(dstW, curH); made.push(hz);
    pass(progs.lanczos, cur, hz, dstW, curH, {
      uSrc: [curW, curH], uDst: [dstW, curH], uDir: [1, 0], uFlip: 0, uAntiRing: ar
    });

    const sharpening = opts.sharpen > 0.001;

    // vertical resample — straight to screen when no sharpening follows
    if (sharpening){
      const vt = blankTex(dstW, dstH); made.push(vt);
      pass(progs.lanczos, hz, vt, dstW, dstH, {
        uSrc: [dstW, curH], uDst: [dstW, dstH], uDir: [0, 1], uFlip: 0, uAntiRing: ar
      });
      pass(progs.sharpen, vt, null, dstW, dstH, {
        uSrc: [dstW, dstH], uAmount: opts.sharpen, uFlip: 1
      });
    } else {
      pass(progs.lanczos, hz, null, dstW, dstH, {
        uSrc: [dstW, curH], uDst: [dstW, dstH], uDir: [0, 1], uFlip: 1, uAntiRing: ar
      });
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (const t of made) gl.deleteTexture(t);
    return canvas;
  }

  return { run, init, get supported(){ return !!init(); }, get limit(){ init(); return maxTex; } };
})();

/* ============================================================
   Sizing
   ============================================================ */
function targetSize(srcW, srcH, mode, capWidth){
  let w, h;
  if (mode === 'x2'){ w = srcW * 2; h = srcH * 2; }
  else if (mode === 'x4'){ w = srcW * 4; h = srcH * 4; }
  else { w = parseInt(mode, 10); h = Math.round(srcH * (w / srcW)); }
  if (capWidth && w > capWidth){
    w = capWidth;
    h = Math.round(srcH * (w / srcW));
  }
  // never emit a zero dimension
  return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
}

/* ============================================================
   GIF decoding
   ============================================================ */
async function decodeGif(buffer){
  if (typeof ImageDecoder === 'undefined')
    throw new Error('This browser cannot decode animated GIFs. Try Chrome, Edge, or Safari 17+.');

  const dec = new ImageDecoder({ data: buffer, type: 'image/gif' });
  await dec.tracks.ready;
  try { await dec.completed; } catch (_) { /* some builds resolve lazily */ }

  const track = dec.tracks.selectedTrack;
  const total = track.frameCount || 1;
  const frames = [];
  for (let i = 0; i < total; i++){
    let res;
    try { res = await dec.decode({ frameIndex: i }); }
    catch (_) { break; }
    frames.push({
      image: res.image,
      // VideoFrame duration is microseconds; GIF delays are 10ms steps
      delay: Math.max(20, Math.round((res.image.duration || 100000) / 1000))
    });
  }
  if (!frames.length) throw new Error('No frames could be read from this GIF.');
  return { frames, loop: track.repetitionCount === Infinity ? 0 : (track.repetitionCount || 0) };
}

let gifencPromise = null;
function loadGifenc(){
  // Bundled locally (gifenc 1.0.3, MIT) so the installed app encodes GIFs offline.
  if (!gifencPromise){
    gifencPromise = import('/public/upscaler/gifenc.js')
      .catch(() => { throw new Error('Could not load the GIF encoder (gifenc.js).'); });
  }
  return gifencPromise;
}

/* ============================================================
   Jobs
   ============================================================ */
const MAX_GIF_WIDTH = 1920;
const queue = document.getElementById('queue');
let jobSeq = 0;

function readCtl(){
  return {
    mode: document.getElementById('target').value,
    sharpen: parseFloat(document.getElementById('sharp').value),
    denoise: document.getElementById('denoise').checked,
    fmt: document.getElementById('fmt').value
  };
}

function addJob(file){
  const id = 'j' + (++jobSeq);
  const el = document.createElement('div');
  el.className = 'item';
  el.innerHTML = `
    <div class="ihead">
      <span class="iname"></span>
      <span class="dims" data-role="dims"></span>
    </div>
    <div class="bar"><i></i></div>
    <div class="status">Reading…</div>
    <div class="compare" data-role="compare">
      <img data-role="after" alt="Upscaled">
      <img data-role="before" alt="Original">
      <div class="handle" data-role="handle"></div>
      <span class="tag l">Before</span><span class="tag r">After</span>
    </div>
    <div class="acts" data-role="acts"></div>`;
  el.querySelector('.iname').textContent = file.name;
  queue.prepend(el);

  const ui = {
    bar: el.querySelector('.bar > i'),
    status: el.querySelector('.status'),
    dims: el.querySelector('[data-role=dims]'),
    compare: el.querySelector('[data-role=compare]'),
    before: el.querySelector('[data-role=before]'),
    after: el.querySelector('[data-role=after]'),
    handle: el.querySelector('[data-role=handle]'),
    acts: el.querySelector('[data-role=acts]'),
    set(msg, kind){ this.status.textContent = msg; this.status.className = 'status' + (kind ? ' ' + kind : ''); },
    prog(p){ this.bar.style.width = Math.round(p * 100) + '%'; }
  };

  process(file, ui, readCtl()).catch(err => {
    ui.set(err.message || String(err), 'err');
    ui.prog(0);
  });
  return id;
}

async function process(file, ui, ctl){
  const isGif = file.type === 'image/gif' || /\.gif$/i.test(file.name);
  if (!GL.supported) throw new Error('WebGL2 is not available, so upscaling cannot run here.');

  if (isGif) return processGif(file, ui, ctl);
  return processImage(file, ui, ctl);
}

async function processImage(file, ui, ctl){
  ui.set('Decoding…'); ui.prog(0.1);
  const bmp = await createImageBitmap(file);
  const { w, h } = targetSize(bmp.width, bmp.height, ctl.mode, null);
  ui.dims.innerHTML = `${bmp.width}×${bmp.height} <span class="arrow">→</span> ${w}×${h}`;

  ui.set('Upscaling on GPU…'); ui.prog(0.45);
  await raf();
  const canvas = GL.run(bmp, bmp.width, bmp.height, w, h, ctl);

  ui.set('Encoding…'); ui.prog(0.8);
  const quality = ctl.fmt === 'image/png' ? undefined : 0.92;
  const blob = await new Promise(res => canvas.toBlob(res, ctl.fmt, quality));
  if (!blob) throw new Error('The browser could not encode the output image.');
  bmp.close?.();

  const ext = ctl.fmt.split('/')[1].replace('jpeg', 'jpg');
  finish(ui, file, blob, `${baseName(file.name)}_${w}x${h}.${ext}`, w, h);
}

async function processGif(file, ui, ctl){
  ui.set('Reading GIF…'); ui.prog(0.05);
  const buf = await file.arrayBuffer();
  const { frames, loop } = await decodeGif(buf);

  const f0 = frames[0].image;
  const srcW = f0.displayWidth || f0.codedWidth;
  const srcH = f0.displayHeight || f0.codedHeight;
  const { w, h } = targetSize(srcW, srcH, ctl.mode, MAX_GIF_WIDTH);

  const capped = (ctl.mode !== 'x2' && ctl.mode !== 'x4' && parseInt(ctl.mode, 10) > MAX_GIF_WIDTH)
              || (w === MAX_GIF_WIDTH && srcW * 2 > MAX_GIF_WIDTH && ctl.mode.startsWith('x'));
  ui.dims.innerHTML = `${srcW}×${srcH} · ${frames.length} frames <span class="arrow">→</span> ${w}×${h}`;

  const { GIFEncoder, quantize, applyPalette } = await loadGifenc();
  const enc = GIFEncoder();
  const read = document.createElement('canvas');
  read.width = w; read.height = h;
  const rctx = read.getContext('2d', { willReadFrequently: true });

  for (let i = 0; i < frames.length; i++){
    const fr = frames[i];
    const canvas = GL.run(fr.image, srcW, srcH, w, h, ctl);
    rctx.clearRect(0, 0, w, h);
    rctx.drawImage(canvas, 0, 0);
    const data = rctx.getImageData(0, 0, w, h).data;

    const palette = quantize(data, 256, { format: 'rgb565' });
    const indexed = applyPalette(data, palette, 'rgb565');
    enc.writeFrame(indexed, w, h, { palette, delay: fr.delay, repeat: loop });

    fr.image.close?.();

    ui.prog(0.05 + 0.85 * ((i + 1) / frames.length));
    ui.set(`Upscaling frame ${i + 1} of ${frames.length}…`);
    if (i % 3 === 0) await raf();
  }

  enc.finish();
  const blob = new Blob([enc.bytesView()], { type: 'image/gif' });
  ui.prog(1);

  finish(ui, file, blob, `${baseName(file.name)}_${w}x${h}.gif`, w, h);
  if (capped) ui.set(`Done — capped at ${MAX_GIF_WIDTH} px wide to keep the file usable. ${fmtBytes(blob.size)}`, 'warn');
}

function finish(ui, file, blob, filename, w, h){
  // Both layers are the real files, so an animated GIF is compared against
  // the animated result rather than a frozen frame.
  ui.before.src = URL.createObjectURL(file);
  ui.after.src = URL.createObjectURL(blob);
  ui.compare.style.display = 'block';
  wireCompare(ui, w, h);
  ui.prog(1);
  ui.set(`Done — ${w}×${h}, ${fmtBytes(blob.size)}`);

  ui.acts.innerHTML = '';
  const dl = document.createElement('button');
  dl.className = 'btn primary sm';
  dl.textContent = 'Download';
  dl.onclick = () => saveFile(blob, filename, ui);
  ui.acts.appendChild(dl);

  const name = document.createElement('span');
  name.className = 'dims';
  name.style.alignSelf = 'center';
  name.textContent = filename;
  ui.acts.appendChild(name);
}

const COMPARE_MAX_H = 520;

function wireCompare(ui, w, h){
  const box = ui.compare;
  // Lock the box to the image's aspect so both layers line up exactly,
  // and cap how tall it can get on a big screen.
  box.style.aspectRatio = `${w} / ${h}`;
  box.style.maxWidth = Math.round(COMPARE_MAX_H * (w / h)) + 'px';

  // The "before" sits on top and is clipped from the right, so the left side
  // of the slider is the original and the right side is the upscale.
  const place = pct => {
    ui.before.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
    ui.handle.style.left = pct + '%';
  };
  const fromEvent = e => {
    const r = box.getBoundingClientRect();
    place(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
  };

  let dragging = false;
  box.addEventListener('pointerdown', e => {
    dragging = true;
    box.setPointerCapture?.(e.pointerId);
    fromEvent(e);
  });
  box.addEventListener('pointermove', e => { if (dragging) fromEvent(e); });
  const stop = e => {
    dragging = false;
    try { box.releasePointerCapture?.(e.pointerId); } catch (_) {}
  };
  box.addEventListener('pointerup', stop);
  box.addEventListener('pointercancel', stop);

  place(50);
}

/* ============================================================
   Saving
   Served from your own domain, a normal download link works. Inside the
   Claude artifact viewer, links are blocked and the host saves the file
   instead, so resolve that up front and use it when it is there.
   ============================================================ */
let hostDownloads = null;
if (typeof window.claude !== 'undefined' && typeof window.claude.use === 'function'){
  window.claude.use('downloads').then(ns => { hostDownloads = ns; }).catch(() => {});
}

function saveFile(blob, filename, ui){
  if (hostDownloads){
    // called straight from the click so the host may skip its prompt
    hostDownloads.save({ filename, data: blob }).catch(err => {
      if (err && err.code === 'declined') return;
      ui.set('Could not save the file here — try opening this page on your own site.', 'warn');
    });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ============================================================
   Helpers + wiring
   ============================================================ */
const raf = () => new Promise(r => requestAnimationFrame(() => r()));
const baseName = n => n.replace(/\.[^.]+$/, '');
function fmtBytes(b){
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(1) + ' MB';
}

const drop = document.getElementById('drop');
const fileInput = document.getElementById('file');
document.getElementById('pick').onclick = () => fileInput.click();
fileInput.onchange = () => { [...fileInput.files].forEach(addJob); fileInput.value = ''; };

['dragenter', 'dragover'].forEach(ev =>
  drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev =>
  drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => {
  const files = [...(e.dataTransfer?.files || [])].filter(f => /^image\//.test(f.type) || /\.gif$/i.test(f.name));
  files.forEach(addJob);
});
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());

const sharp = document.getElementById('sharp');
sharp.oninput = () => { document.getElementById('sharpVal').textContent = (+sharp.value).toFixed(2); };

// GPU capability line
(function(){
  const note = document.getElementById('gpuNote');
  try {
    if (GL.supported){
      note.textContent = `GPU ready — maximum output ${GL.limit} px per side.`;
    } else {
      note.textContent = 'WebGL2 is not available in this browser, so upscaling cannot run.';
      note.style.color = 'var(--err)';
    }
  } catch (e){
    note.textContent = 'Could not start the GPU pipeline: ' + e.message;
    note.style.color = 'var(--err)';
  }
})();

// Install prompt (Chromium desktop + Android). iOS uses Share > Add to Home Screen.
let deferredPrompt = null;
const installBtn = document.getElementById('installBtn');
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredPrompt = e;
  installBtn.classList.remove('hide');
});
installBtn.onclick = async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  installBtn.classList.add('hide');
};
if (/iPad|iPhone|iPod/.test(navigator.userAgent) && !window.navigator.standalone){
  installBtn.textContent = 'Install: Share → Add to Home Screen';
  installBtn.classList.remove('hide');
  installBtn.onclick = null;
}

// Service worker — only when served over http(s) from a real origin
if ('serviceWorker' in navigator && location.protocol.startsWith('http')){
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/upscaler/sw.js', { scope: '/upscaler/' }).catch(() => { /* fine without offline support */ });
  });
}
