// Crear un clip (hasta 60 s) de un vídeo largo. No se recorta el archivo: el clip
// guarda el inicio y el fin y reproduce solo ese tramo del vídeo original.
import { html, toElement, $ } from '../core/dom.js';
import { bus } from '../core/store.js';
import { api } from '../data/api.js';
import { openModal, toast, toastError, setLoading } from '../core/ui.js';
import { formatDuration } from '../core/utils.js';
import { srcAttr } from './common.js';
import { requireUser } from './session.js';

const MAX = 60;

export function openClipEditor(post) {
  if (!requireUser('crear clips')) return;
  const v = post.media?.find((m) => m.type === 'video');
  if (!v) return;
  const total = v.duration || 0;
  const st = { start: 0, end: Math.min(total || 15, 15) };
  const content = toElement(html`<div class="col clip-editor">
    <video data-v ${srcAttr(v.url)} ${srcAttr(v.poster, 'poster')} controls playsinline preload="metadata" style="width:100%;border-radius:var(--r);background:#000;max-height:46vh"></video>
    <div class="clip-range"><div class="clip-sel" data-sel></div></div>
    <div class="row-wrap" style="gap:10px">
      <label class="col small" style="flex:1;min-width:140px">Inicio <input type="range" data-start min="0" step="0.1" value="0"></label>
      <label class="col small" style="flex:1;min-width:140px">Fin <input type="range" data-end min="0" step="0.1"></label>
    </div>
    <div class="row" style="justify-content:space-between"><span class="small"><b data-info></b></span>
      <span class="row" style="gap:6px"><button type="button" class="btn btn-ghost btn-sm" data-here-start>Inicio aquí</button><button type="button" class="btn btn-ghost btn-sm" data-here-end>Fin aquí</button><button type="button" class="btn btn-secondary btn-sm" data-play>▶ Ver clip</button></span></div>
    <textarea class="textarea" data-caption rows="2" maxlength="500" placeholder="Título del clip…"></textarea>
  </div>`);
  const footer = toElement(html`<div class="row" style="justify-content:flex-end;width:100%"><button class="btn btn-primary" data-save>✂️ Publicar clip</button></div>`);
  const m = openModal({ title: '✂️ Crear clip', content, footer, size: 'lg', className: 'full-mobile' });
  const video = $('[data-v]', content), s = $('[data-start]', content), e = $('[data-end]', content);
  let dur = total;
  const paint = () => {
    if (st.end - st.start > MAX) st.end = st.start + MAX;
    if (st.end <= st.start + 1) st.end = Math.min(dur, st.start + 1);
    s.value = st.start; e.value = st.end;
    $('[data-sel]', content).style.cssText = `left:${(st.start / dur) * 100}%;width:${((st.end - st.start) / dur) * 100}%`;
    $('[data-info]', content).textContent = `${formatDuration(st.start)} → ${formatDuration(st.end)} · ${Math.round(st.end - st.start)} s (máx. ${MAX})`;
  };
  const setup = () => { dur = video.duration || total || 60; s.max = dur; e.max = dur; st.end = Math.min(dur, st.end || 15); paint(); };
  video.addEventListener('loadedmetadata', setup);
  if (total) setup();
  s.addEventListener('input', () => { st.start = Number(s.value); if (st.end < st.start + 1) st.end = Math.min(dur, st.start + 15); paint(); video.currentTime = st.start; });
  e.addEventListener('input', () => { st.end = Number(e.value); if (st.end < st.start + 1) st.start = Math.max(0, st.end - 15); paint(); video.currentTime = st.end; });
  let playing = false;
  video.addEventListener('timeupdate', () => { if (playing && video.currentTime >= st.end) { video.pause(); playing = false; } });
  content.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-here-start]')) { st.start = video.currentTime; paint(); }
    if (ev.target.closest('[data-here-end]')) { st.end = video.currentTime; paint(); }
    if (ev.target.closest('[data-play]')) { video.currentTime = st.start; playing = true; video.play().catch(() => {}); }
  });
  footer.querySelector('[data-save]').onclick = async (ev) => {
    const btn = ev.currentTarget;
    setLoading(btn, true);
    try {
      const title = $('[data-caption]', content).value.trim() || `Clip de @${post.author?.username}`;
      const created = await api.createPost({ kind: 'short', parts: [{ body: title, media: [{ type: 'video', url: v.url, poster: v.poster || '', filter: v.filter || 'none', width: v.width, height: v.height, duration: Math.round((st.end - st.start) * 10) / 10, alt: v.alt || '', clipOf: post.id, clipStart: Math.round(st.start * 10) / 10, clipEnd: Math.round(st.end * 10) / 10 }] }] });
      bus.emit('post:created', created);
      m.close();
      toast('Clip publicado ✂️ Está en Shorts', { type: 'success', action: { label: 'Ver', onClick: () => { location.hash = `#/shorts?id=${created.id}`; } } });
    } catch (err) { toastError(err); setLoading(btn, false); }
  };
}
