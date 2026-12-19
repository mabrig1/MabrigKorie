/* Upscaler page script. The engine (engine.js), the job code (jobs.js) and the
   worker (worker.js) live in /public/upscaler/ and are byte-identical to
   MABRIG-AI-VIDEO-SUITE website/upscaler/. Served at /upscaler/. */
/* ============================================================
   Upscaling runs in a module worker (worker.js -> jobs.js -> engine.js) on an
   OffscreenCanvas, so a long GIF never freezes the page. If this browser cannot
   give a worker WebGL2, the very same jobs.js runs here on the main thread.
   ============================================================ */
const UPSCALER_BASE = '/public/upscaler/';
const MAX_GIF_WIDTH = 1920;

const backend = (() => {
  let settle;
  const ready = new Promise(r => { settle = r; });
  const pending = new Map();
  let seq = 0, worker = null, done = false;
  const finish = (r) => { if (!done){ done = true; settle(r); } };

  function onMainThread(why){
    if (done) return;
    if (worker){ worker.terminate(); worker = null; }
    import(UPSCALER_BASE + 'jobs.js').then(jobs => {
      const e = jobs.getEngine();
      finish({ mode: 'main', ok: !!e.supported, limit: e.limit, precision: e.supported ? e.precision : null,
               jobs, why });
    }, err => finish({ ok: false, error: err.message }));
  }

  try {
    worker = new Worker(UPSCALER_BASE + 'worker.js', { type: 'module' });
    const timer = setTimeout(() => onMainThread('worker did not start'), 10000);
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'ready'){
        clearTimeout(timer);
        if (m.ok) finish({ mode: 'worker', ...m }); else onMainThread(m.error);
        return;
      }
      const job = pending.get(m.id);
      if (!job) return;
      if (m.type === 'progress') job.progress(m.p, m.msg, m.info);
      else {
        pending.delete(m.id);
        if (m.type === 'done') job.resolve(m.result); else job.reject(new Error(m.message));
      }
    };
    worker.onerror = (e) => { clearTimeout(timer); onMainThread(e.message || 'worker failed to load'); };
  } catch (e){
    onMainThread(String(e));
  }

  async function run(kind, file, ctl, progress){
    const r = await ready;
    if (!r.ok) throw new Error('WebGL2 is not available, so upscaling cannot run here.');
    if (r.mode === 'worker'){
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject, progress });
        worker.postMessage({ id, kind, file, ctl });
      });
    }
    return kind === 'gif' ? r.jobs.upscaleGif(await file.arrayBuffer(), ctl, progress)
         : kind === 'video' ? r.jobs.upscaleVideo(file, ctl, progress)
         : r.jobs.upscaleImage(file, ctl, progress);
  }
  return { ready, run };
})();

/* ============================================================
   Jobs
   ============================================================ */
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
  const isVideo = isVideoFile(file);
  const progress = (p, msg, info) => {
    if (msg) ui.set(msg);
    ui.prog(p);
    if (info) ui.dims.innerHTML = `${info.srcW}×${info.srcH}${info.frames ? ` · ${info.frames} frames` : ''}`
                                + `${info.seconds ? ` · ${info.seconds.toFixed(1)} s` : ''}`
                                + ` <span class="arrow">→</span> ${info.w}×${info.h}`;
  };
  const r = await backend.run(isGif ? 'gif' : isVideo ? 'video' : 'image', file, ctl, progress);
  if (isVideo){
    finishVideo(ui, r.blob, `${baseName(file.name)}_${r.w}x${r.h}.${r.ext.replace(/^\./, '')}`, r.w, r.h);
    const notes = [];
    if (r.capped) notes.push(`made at ${r.w}×${r.h}, the largest size this browser can encode`);
    if (r.audioDropped) notes.push('the sound could not be kept in this browser');
    if (notes.length) ui.set(`Done — ${notes.join('; ')}. ${fmtBytes(r.blob.size)}`, 'warn');
  } else if (isGif){
    finish(ui, file, r.blob, `${baseName(file.name)}_${r.w}x${r.h}.gif`, r.w, r.h);
    if (r.capped) ui.set(`Done — capped at ${MAX_GIF_WIDTH} px wide to keep the file usable. ${fmtBytes(r.blob.size)}`, 'warn');
  } else {
    const ext = ctl.fmt.split('/')[1].replace('jpeg', 'jpg');
    finish(ui, file, r.blob, `${baseName(file.name)}_${r.w}x${r.h}.${ext}`, r.w, r.h);
  }
}

function isVideoFile(file){
  return /^video\//.test(file.type) || /\.(mp4|m4v|webm|mov)$/i.test(file.name);
}

function finishVideo(ui, blob, filename, w, h){
  // A before/after slider needs two players kept in sync; show the result
  // itself instead, with the browser's own controls.
  const v = document.createElement('video');
  v.src = URL.createObjectURL(blob);
  v.controls = true; v.playsInline = true;
  v.style.cssText = `display:block;width:100%;max-width:${Math.round(COMPARE_MAX_H * (w / h))}px;`
                  + 'margin:14px auto 0;border-radius:10px;background:#000';
  ui.compare.replaceWith(v);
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
  const files = [...(e.dataTransfer?.files || [])].filter(f => /^image\//.test(f.type) || /\.gif$/i.test(f.name) || isVideoFile(f));
  files.forEach(addJob);
});
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());

const sharp = document.getElementById('sharp');
sharp.oninput = () => { document.getElementById('sharpVal').textContent = (+sharp.value).toFixed(2); };

// GPU capability line
(function(){
  const note = document.getElementById('gpuNote');
  backend.ready.then(r => {
    if (r.ok){
      note.textContent = `GPU ready — maximum output ${r.limit} px per side`
        + (r.precision === 'f16' ? ', 16-bit float precision' : '')
        + (r.mode === 'worker' ? ', runs off the main thread.' : '.');
    } else {
      note.textContent = 'WebGL2 is not available in this browser, so upscaling cannot run.';
      note.style.color = 'var(--err)';
    }
  });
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
