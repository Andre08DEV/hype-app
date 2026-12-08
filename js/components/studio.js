// Estudio de shorts: cámara en vivo con filtros que siguen tu cara (MediaPipe Face
// Landmarker, corre en tu navegador: el vídeo no sale de tu dispositivo), filtros de
// color, cuenta atrás, grabación hasta 60 s, vista previa y publicación.
import { html, toElement, $, $$ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { bus } from '../core/store.js';
import { api } from '../data/api.js';
import { openModal, toast, toastError, setLoading } from '../core/ui.js';
import { formatDuration } from '../core/utils.js';
import { requireUser } from './session.js';

const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const MAX_SEC = 60;

export const FACE_FILTERS = [
  { id: 'none', name: 'Sin filtro', emoji: '🚫' },
  { id: 'bear', name: 'Oso', emoji: '🐻' },
  { id: 'cat', name: 'Gato', emoji: '🐱' },
  { id: 'dog', name: 'Perrito', emoji: '🐶' },
  { id: 'glasses', name: 'Gafas', emoji: '😎' },
  { id: 'crown', name: 'Corona', emoji: '👑' },
  { id: 'hearts', name: 'Enamorado', emoji: '😍' },
  { id: 'alien', name: 'Alien', emoji: '👽' },
];
const COLOR_FILTERS = [
  ['none', 'Normal', ''], ['warm', 'Cálido', 'sepia(.25) saturate(1.3) brightness(1.05)'], ['cold', 'Frío', 'hue-rotate(15deg) saturate(.9) brightness(1.05)'],
  ['noir', 'Noir', 'grayscale(1) contrast(1.2)'], ['vivid', 'Vívido', 'saturate(1.6) contrast(1.1)'], ['retro', 'Retro', 'sepia(.5) contrast(.9) saturate(1.2)'],
];

let landmarkerPromise = null;
function loadLandmarker() {
  landmarkerPromise ||= (async () => {
    const vision = await import(`${MP}/+esm`);
    const fileset = await vision.FilesetResolver.forVisionTasks(`${MP}/wasm`);
    const opts = (delegate) => ({ baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numFaces: 3 });
    try { return await vision.FaceLandmarker.createFromOptions(fileset, opts('GPU')); } catch { return vision.FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
  })().catch((err) => { landmarkerPromise = null; throw err; });
  return landmarkerPromise;
}

// ---------- Dibujo de los filtros de cara ----------
const P = (lm, i, w, h) => ({ x: lm[i].x * w, y: lm[i].y * h });
function emoji(ctx, ch, x, y, size, angle) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(angle);
  ctx.font = `${size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(ch, 0, 0); ctx.restore();
}
function circle(ctx, x, y, r, fill) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill(); }

export function drawFace(ctx, lm, w, h, filter) {
  const eyeL = P(lm, 33, w, h), eyeR = P(lm, 263, w, h), top = P(lm, 10, w, h), chin = P(lm, 152, w, h), nose = P(lm, 1, w, h);
  const lipT = P(lm, 13, w, h), lipB = P(lm, 14, w, h);
  const angle = Math.atan2(eyeR.y - eyeL.y, eyeR.x - eyeL.x);
  const faceW = Math.hypot(eyeR.x - eyeL.x, eyeR.y - eyeL.y) * 2.1;
  const faceH = Math.hypot(chin.x - top.x, chin.y - top.y);
  const mouthOpen = Math.hypot(lipB.x - lipT.x, lipB.y - lipT.y) / faceH > 0.06;
  // vector "hacia arriba" de la cabeza
  const ux = (top.x - chin.x) / faceH, uy = (top.y - chin.y) / faceH;
  const px = Math.cos(angle), py = Math.sin(angle);
  const at = (along, up) => ({ x: top.x + px * along * faceW + ux * up * faceH, y: top.y + py * along * faceW + uy * up * faceH });
  ctx.save();
  if (filter === 'bear' || filter === 'cat' || filter === 'dog') {
    const color = filter === 'bear' ? '#7b4a2a' : filter === 'cat' ? '#f2a65a' : '#c08a5b';
    const inner = filter === 'bear' ? '#c48a5d' : '#ffc9d6';
    for (const side of [-1, 1]) {
      const e = at(side * 0.42, filter === 'dog' ? -0.05 : 0.12);
      if (filter === 'cat') {
        ctx.save(); ctx.translate(e.x, e.y); ctx.rotate(angle);
        ctx.beginPath(); ctx.moveTo(-faceW * 0.16, faceW * 0.08); ctx.lineTo(side * faceW * 0.04, -faceW * 0.26); ctx.lineTo(faceW * 0.16, faceW * 0.08); ctx.closePath(); ctx.fillStyle = color; ctx.fill();
        ctx.beginPath(); ctx.moveTo(-faceW * 0.08, faceW * 0.05); ctx.lineTo(side * faceW * 0.03, -faceW * 0.15); ctx.lineTo(faceW * 0.08, faceW * 0.05); ctx.closePath(); ctx.fillStyle = inner; ctx.fill();
        ctx.restore();
      } else if (filter === 'dog') {
        ctx.save(); ctx.translate(e.x + side * faceW * 0.12, e.y); ctx.rotate(angle + side * 0.35);
        ctx.beginPath(); ctx.ellipse(0, faceW * 0.18, faceW * 0.12, faceW * 0.28, 0, 0, Math.PI * 2); ctx.fillStyle = '#6b4226'; ctx.fill(); ctx.restore();
      } else { circle(ctx, e.x, e.y, faceW * 0.17, color); circle(ctx, e.x, e.y, faceW * 0.09, inner); }
    }
    if (filter === 'cat') {
      ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = Math.max(2, faceW * 0.012);
      for (const side of [-1, 1]) for (const k of [-1, 0, 1]) {
        ctx.beginPath(); ctx.moveTo(nose.x + side * faceW * 0.08, nose.y + k * faceW * 0.03);
        ctx.lineTo(nose.x + side * faceW * 0.42, nose.y + k * faceW * 0.07); ctx.stroke();
      }
    }
    ctx.beginPath(); ctx.ellipse(nose.x, nose.y, faceW * (filter === 'cat' ? 0.06 : 0.1), faceW * (filter === 'cat' ? 0.045 : 0.07), angle, 0, Math.PI * 2); ctx.fillStyle = filter === 'cat' ? '#ff8fab' : '#2b1a12'; ctx.fill();
    if (filter === 'dog' && mouthOpen) {
      ctx.save(); ctx.translate(lipB.x, lipB.y); ctx.rotate(angle);
      ctx.beginPath(); ctx.ellipse(0, faceW * 0.12, faceW * 0.1, faceW * 0.16, 0, 0, Math.PI * 2); ctx.fillStyle = '#ff6b8a'; ctx.fill(); ctx.restore();
    }
  } else if (filter === 'glasses') {
    emoji(ctx, '🕶️', (eyeL.x + eyeR.x) / 2, (eyeL.y + eyeR.y) / 2, faceW * 0.95, angle);
  } else if (filter === 'crown') {
    const c = at(0, 0.18); emoji(ctx, '👑', c.x, c.y, faceW * 0.75, angle);
  } else if (filter === 'hearts') {
    emoji(ctx, '❤️', eyeL.x, eyeL.y, faceW * 0.32, angle); emoji(ctx, '❤️', eyeR.x, eyeR.y, faceW * 0.32, angle);
    const t = performance.now() / 600;
    for (let i = 0; i < 3; i++) { const a = at(-0.5 + i * 0.5, 0.25 + 0.08 * Math.sin(t + i)); emoji(ctx, '💕', a.x, a.y, faceW * 0.18, angle); }
  } else if (filter === 'alien') {
    ctx.globalCompositeOperation = 'source-atop';
    ctx.beginPath(); ctx.ellipse((top.x + chin.x) / 2, (top.y + chin.y) / 2, faceW * 0.52, faceH * 0.62, angle, 0, Math.PI * 2); ctx.fillStyle = 'rgba(80,220,120,.38)'; ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    for (const e of [eyeL, eyeR]) { ctx.beginPath(); ctx.ellipse(e.x, e.y, faceW * 0.12, faceW * 0.07, angle + (e === eyeL ? 0.5 : -0.5), 0, Math.PI * 2); ctx.fillStyle = '#111'; ctx.fill(); }
    for (const side of [-1, 1]) { const a = at(side * 0.22, 0.25); ctx.strokeStyle = '#6fdc8c'; ctx.lineWidth = faceW * 0.03; ctx.beginPath(); ctx.moveTo(at(side * 0.15, 0).x, at(side * 0.15, 0).y); ctx.lineTo(a.x, a.y); ctx.stroke(); circle(ctx, a.x, a.y, faceW * 0.05, '#6fdc8c'); }
  }
  ctx.restore();
}

// ---------- Estudio ----------
export function openStudio() {
  if (!requireUser('grabar shorts')) return;
  const st = { face: 'bear', color: 'none', facing: 'user', stream: null, raf: 0, rec: null, chunks: [], startedAt: 0, timer: 3, blob: null, url: '', duration: 0, poster: null, tracker: null, lastFaces: [] };
  const content = toElement(html`<div class="studio">
    <div class="studio-stage">
      <video data-cam playsinline muted autoplay class="hidden"></video>
      <canvas data-canvas width="720" height="1280"></canvas>
      <video data-preview playsinline loop class="hidden"></video>
      <div class="studio-top"><span class="pill" data-face-status>Cargando filtros…</span><span class="spacer"></span><span class="studio-time hidden" data-time>0:00</span></div>
      <div class="studio-count hidden" data-count></div>
      <div class="studio-side">
        <button type="button" class="studio-btn" data-flip title="Cambiar cámara" aria-label="Cambiar cámara">${icon('refresh', { size: 20 })}</button>
        <button type="button" class="studio-btn" data-timer title="Cuenta atrás" aria-label="Cuenta atrás"><b data-timer-label>3s</b></button>
      </div>
    </div>
    <div class="studio-panel" data-panel>
      <div class="studio-row no-scrollbar" data-faces>${FACE_FILTERS.map((f) => html`<button type="button" class="studio-chip ${f.id === st.face ? 'active' : ''}" data-face="${f.id}" title="${f.name}"><span>${f.emoji}</span><small>${f.name}</small></button>`)}</div>
      <div class="studio-row no-scrollbar" data-colors>${COLOR_FILTERS.map(([id, name]) => html`<button type="button" class="chip ${id === st.color ? 'active' : ''}" data-color="${id}">${name}</button>`)}</div>
      <div class="row" style="justify-content:center;gap:18px"><button type="button" class="studio-rec" data-rec aria-label="Grabar"><i></i></button></div>
      <p class="tiny dim" style="text-align:center">Hasta ${MAX_SEC} s · el reconocimiento de cara funciona en tu dispositivo, nada se envía hasta que publiques</p>
    </div>
    <div class="studio-panel hidden" data-publish-panel>
      <textarea class="textarea" data-caption rows="2" maxlength="500" placeholder="Describe tu short… #hashtags"></textarea>
      <div class="row" style="justify-content:space-between"><button type="button" class="btn btn-ghost" data-retake>${icon('refresh', { size: 16 })} Repetir</button><button type="button" class="btn btn-primary" data-post>Publicar short</button></div>
    </div>
  </div>`);
  const m = openModal({ title: '🎬 Estudio de shorts', content, size: 'lg', className: 'full-mobile', onClose: cleanup });
  const cam = $('[data-cam]', content), canvas = $('[data-canvas]', content), ctx = canvas.getContext('2d');
  const preview = $('[data-preview]', content), status = $('[data-face-status]', content);

  async function startCamera() {
    st.stream?.getVideoTracks().forEach((t) => t.stop());
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: st.facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: { echoCancellation: true, noiseSuppression: true } });
      if (st.stream) st.stream.getAudioTracks().forEach((t) => t.stop());
      st.stream = s;
      cam.srcObject = s;
      await cam.play().catch(() => {});
    } catch (err) {
      const { mediaErrorMessage } = await import('../calls/core.js');
      toastError(new Error(mediaErrorMessage(err)));
    }
  }

  function frame() {
    st.raf = requestAnimationFrame(frame);
    if (!cam.videoWidth) return;
    const W = canvas.width, H = canvas.height;
    // recorte 9:16 centrado
    const vw = cam.videoWidth, vh = cam.videoHeight, target = W / H;
    let sw = vw, sh = vh, sx = 0, sy = 0;
    if (vw / vh > target) { sw = vh * target; sx = (vw - sw) / 2; } else { sh = vw / target; sy = (vh - sh) / 2; }
    ctx.save();
    ctx.filter = COLOR_FILTERS.find((c) => c[0] === st.color)?.[2] || 'none';
    if (st.facing === 'user') { ctx.translate(W, 0); ctx.scale(-1, 1); }
    ctx.drawImage(cam, sx, sy, sw, sh, 0, 0, W, H);
    ctx.restore();
    if (st.tracker && st.face !== 'none') {
      try {
        const res = st.tracker.detectForVideo(cam, performance.now());
        st.lastFaces = res.faceLandmarks || [];
      } catch { /* frame sin datos */ }
      for (const lm of st.lastFaces) {
        // pasamos los puntos al recorte 9:16 (y en espejo si es la cámara frontal)
        const mapped = lm.map((p) => {
          let x = (p.x * vw - sx) / sw; const y = (p.y * vh - sy) / sh;
          if (st.facing === 'user') x = 1 - x;
          return { x, y, z: p.z };
        });
        if (st.facing === 'user') { // los ojos cambian de lado al reflejar
          [mapped[33], mapped[263]] = [mapped[263], mapped[33]];
        }
        drawFace(ctx, mapped, W, H, st.face);
      }
    }
    if (st.rec) {
      const sec = (performance.now() - st.startedAt) / 1000;
      $('[data-time]', content).textContent = `${formatDuration(sec)} / ${formatDuration(MAX_SEC)}`;
      if (sec >= MAX_SEC) stopRec();
    }
  }

  async function countdown() {
    const box = $('[data-count]', content);
    for (let n = st.timer; n > 0; n--) { box.textContent = n; box.classList.remove('hidden'); await new Promise((r) => setTimeout(r, 900)); }
    box.classList.add('hidden');
  }

  async function startRec() {
    if (!st.stream) return;
    if (st.timer) await countdown();
    const out = canvas.captureStream(30);
    st.stream.getAudioTracks().forEach((t) => out.addTrack(t));
    const type = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
    st.chunks = [];
    st.rec = new MediaRecorder(out, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 4_000_000 });
    st.rec.ondataavailable = (e) => { if (e.data.size) st.chunks.push(e.data); };
    st.rec.onstop = onStopped;
    st.rec.start(500);
    st.startedAt = performance.now();
    content.classList.add('recording');
    $('[data-time]', content).classList.remove('hidden');
    canvas.toBlob((b) => { st.poster = b; }, 'image/jpeg', 0.85);
  }

  function stopRec() {
    if (!st.rec || st.rec.state === 'inactive') return;
    st.duration = (performance.now() - st.startedAt) / 1000;
    st.rec.stop();
  }

  function onStopped() {
    content.classList.remove('recording');
    const type = (st.rec.mimeType || 'video/webm').split(';')[0];
    st.rec = null;
    st.blob = new Blob(st.chunks, { type });
    if (st.duration < 1 || !st.blob.size) { toast('Grabación demasiado corta'); return; }
    if (st.url) URL.revokeObjectURL(st.url);
    st.url = URL.createObjectURL(st.blob);
    preview.src = st.url;
    preview.classList.remove('hidden');
    canvas.classList.add('hidden');
    preview.play().catch(() => {});
    $('[data-panel]', content).classList.add('hidden');
    $('[data-publish-panel]', content).classList.remove('hidden');
  }

  function retake() {
    preview.pause(); preview.classList.add('hidden'); canvas.classList.remove('hidden');
    $('[data-time]', content).classList.add('hidden');
    $('[data-panel]', content).classList.remove('hidden');
    $('[data-publish-panel]', content).classList.add('hidden');
    st.blob = null;
  }

  function cleanup() {
    cancelAnimationFrame(st.raf);
    if (st.rec && st.rec.state !== 'inactive') { st.rec.onstop = null; st.rec.stop(); }
    st.stream?.getTracks().forEach((t) => t.stop());
    preview.pause();
    if (st.url) URL.revokeObjectURL(st.url);
  }

  content.addEventListener('click', async (e) => {
    const f = e.target.closest('[data-face]');
    if (f) { st.face = f.dataset.face; $$('[data-face]', content).forEach((b) => b.classList.toggle('active', b === f)); return; }
    const c = e.target.closest('[data-color]');
    if (c) { st.color = c.dataset.color; $$('[data-color]', content).forEach((b) => b.classList.toggle('active', b === c)); return; }
    if (e.target.closest('[data-flip]')) { st.facing = st.facing === 'user' ? 'environment' : 'user'; startCamera(); return; }
    if (e.target.closest('[data-timer]')) { st.timer = { 0: 3, 3: 10, 10: 0 }[st.timer]; $('[data-timer-label]', content).textContent = st.timer ? `${st.timer}s` : 'Ya'; return; }
    if (e.target.closest('[data-rec]')) { if (st.rec) stopRec(); else startRec(); return; }
    if (e.target.closest('[data-retake]')) { retake(); return; }
    const post = e.target.closest('[data-post]');
    if (post && st.blob) {
      setLoading(post, true);
      try {
        const created = await api.createPost({ kind: 'short', parts: [{ body: $('[data-caption]', content).value, media: [{ type: 'video', file: st.blob, poster: st.poster, filter: 'none', width: 720, height: 1280, duration: Math.round(st.duration * 10) / 10, alt: 'Short grabado en el estudio' }] }] });
        bus.emit('post:created', created);
        m.close();
        toast('Short publicado 🎬', { type: 'success', action: { label: 'Ver', onClick: () => { location.hash = `#/shorts?id=${created.id}`; } } });
      } catch (err) { toastError(err); setLoading(post, false); }
    }
  });

  startCamera().then(() => { frame(); });
  loadLandmarker().then((t) => { st.tracker = t; status.textContent = '✨ Filtros de cara activos'; })
    .catch(() => { status.textContent = 'Filtros de cara no disponibles (sin conexión)'; });
}
