// Vídeos: galería de vídeos largos (los shorts verticales van en /shorts).
import { html, $, $$ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { state, isFilteredOut } from '../core/store.js';
import { api } from '../data/api.js';
import { timeAgo, formatCount, formatDuration, excerpt, pickFiles } from '../core/utils.js';
import { stripMarkdown } from '../core/markdown.js';
import { avatar, srcAttr } from '../components/common.js';
import { cachePost } from '../components/post-card.js';
import { createInfiniteList } from '../components/infinite.js';
import { emptyState } from '../core/ui.js';
import { filterClass } from '../components/media.js';

const SORTS = [['recent', 'Recientes'], ['top', 'Más hype'], ['foryou', 'Para ti']];

function card(p) {
  cachePost(p);
  const v = (p.media || []).find((m) => m.type === 'video');
  if (!v) return '';
  const title = excerpt(stripMarkdown(p.body || ''), 90) || 'Vídeo sin título';
  return html`<a class="vcard" href="#/post/${p.id}" data-post-id="${p.id}">
    <span class="vthumb">${v.poster ? html`<img ${srcAttr(v.poster)} class="${filterClass(v.filter)}" alt="" loading="lazy">` : html`<video ${srcAttr(v.url)} class="${filterClass(v.filter)}" muted preload="metadata" playsinline></video>`}
      ${v.duration ? html`<span class="vdur">${formatDuration(v.duration)}</span>` : ''}</span>
    <span class="vmeta">${avatar(p.author, 'sm')}<span class="col" style="gap:2px;min-width:0"><b class="vtitle">${title}</b><span class="tiny dim truncate">${p.author?.displayName} · 🔥 ${formatCount(p.hypeCount)} · ${timeAgo(p.createdAt)}</span></span></span>
  </a>`;
}

export function render(el) {
  let sort = 'recent';
  el.innerHTML = String(html`<div class="view-header"><h1>Vídeos</h1><span class="spacer"></span>
      ${state.user ? html`<button class="btn btn-primary btn-sm" data-upload>${icon('upload', { size: 16 })} Subir vídeo</button>` : ''}</div>
    <div class="row-wrap" style="padding:10px var(--pad);gap:8px"><div class="segmented">${SORTS.map(([k, l]) => html`<button data-sort="${k}" class="${k === sort ? 'active' : ''}">${l}</button>`)}</div>
      <span class="tiny dim">Vídeos largos en HD · los verticales cortos están en <a href="#/shorts" style="color:var(--accent-text)">Shorts</a></span></div>
    <div data-grid></div>`);
  const host = $('[data-grid]', el);
  let list = null;
  const build = () => {
    list?.destroy();
    host.innerHTML = '';
    list = createInfiniteList({
      container: host,
      pageSize: 12,
      skeleton: false,
      load: (offset, limit) => api.feed({ tab: sort, kind: 'video', offset, limit }),
      render: card,
      keep: (p) => !isFilteredOut(p) && p.media?.some((m) => m.type === 'video'),
      empty: emptyState({ emoji: '🎬', title: 'Todavía no hay vídeos', text: 'Sube el primero: tutoriales, vlogs, gameplays… sin límite de 1 minuto.' }),
      end: '',
      afterRender: (root) => root.classList.add('video-grid'),
    });
    list.next();
  };
  el.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-sort]');
    if (s) { sort = s.dataset.sort; $$('[data-sort]', el).forEach((b) => b.classList.toggle('active', b === s)); build(); return; }
    if (e.target.closest('[data-upload]')) {
      const files = await pickFiles({ accept: 'video/*' });
      if (files.length) (await import('../components/composer.js')).openComposer({ files });
    }
  });
  build();
  return () => list?.destroy();
}
