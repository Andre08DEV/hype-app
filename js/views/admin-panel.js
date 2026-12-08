// Ajustes → Admin: reclamar el puesto con el código y panel de moderación.
import { html, $, $$ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { state, bus } from '../core/store.js';
import { api } from '../data/api.js';
import { toast, toastError, confirmDialog, promptDialog, setLoading } from '../core/ui.js';
import { avatar } from '../components/common.js';
import { debounce, formatNumber } from '../core/utils.js';

/** Refresca si el puesto de admin ya está ocupado (para ocultar la sección a los demás). */
export async function refreshAdminStatus() {
  try {
    const st = await api.adminStatus();
    state.adminClaimed = st.claimed;
    state.adminNeedsSchema = !!st.needsSchema;
  } catch { state.adminClaimed = false; }
  bus.emit('admin:status');
}

export async function loadModeration() {
  try { state.moderation = await api.getModeration(); } catch { state.moderation = { bannedWords: [] }; }
  bus.emit('filters:change');
}

export const showAdminSection = () => !!state.user && (!state.adminClaimed || !!state.user.isAdmin);

/** Acciones de moderación reutilizables (menú de posts, perfiles, shorts). */
export async function strikeUser(user) {
  const reason = await promptDialog({ title: `Strike a @${user.username}`, label: 'Motivo (lo verá la persona)', placeholder: 'Ej. spam, insultos…', confirmText: 'Dar strike', maxLength: 200 });
  if (reason === null || reason === undefined) return null;
  try {
    const r = await api.adminStrike(user.id, reason);
    toast(r.banned ? `@${user.username} tiene ${r.strikes} strikes: cuenta suspendida 🚫` : `Strike ${r.strikes}/3 para @${user.username} ⚠️`, { type: 'success' });
    return r;
  } catch (err) { toastError(err); return null; }
}

export async function setBan(user, banned) {
  if (banned && !(await confirmDialog({ title: `Banear a @${user.username}`, message: 'No podrá publicar, comentar ni escribir, y sus posts se ocultan.', confirmText: 'Banear', danger: true }))) return false;
  try { await api.adminSetBan(user.id, banned); user.banned = banned; toast(banned ? `@${user.username} baneado 🚫` : `@${user.username} desbaneado ✅`, { type: 'success' }); return true; } catch (err) { toastError(err); return false; }
}

export async function adminDeletePost(post) {
  if (!(await confirmDialog({ title: 'Eliminar como admin', message: `Se borrará el ${post.kind === 'short' ? 'short' : 'post'} de @${post.author?.username} para todo el mundo.`, confirmText: 'Eliminar', danger: true }))) return false;
  try { await api.adminDeletePost(post.id); bus.emit('post:delete', { id: post.id }); toast('Eliminado por la moderación 🛡️'); return true; } catch (err) { toastError(err); return false; }
}

export function mountAdmin(host) {
  const paint = async () => {
    const me = state.user;
    if (!me) { host.innerHTML = String(html`<p class="muted">Inicia sesión para continuar.</p>`); return; }
    if (state.adminNeedsSchema) {
      host.innerHTML = String(html`<div class="notice warn">${icon('alert')}<span>Para activar la moderación en la nube vuelve a ejecutar <code>supabase/schema.sql</code> en Supabase.</span></div>`);
      return;
    }
    if (!me.isAdmin) {
      host.innerHTML = String(html`<section class="set-group"><div class="set-title">Hacerte admin</div>
        <form class="set-block" data-claim>
          <span class="hint">Introduce el código de administración. Solo puede haber un admin: la primera persona que lo active se queda el puesto y esta sección desaparece para el resto.</span>
          <div class="row"><input class="input" name="code" type="password" inputmode="numeric" autocomplete="off" placeholder="Código" aria-label="Código de admin" maxlength="20"><button class="btn btn-primary" type="submit">${icon('shield', { size: 16 })} Hacerme admin</button></div>
        </form></section>`);
      $('[data-claim]', host).addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector('button');
        setLoading(btn, true);
        try {
          await api.claimAdmin(e.target.code.value);
          state.adminClaimed = true;
          toast('¡Ahora eres admin de Hype! 🛡️', { type: 'success' });
          bus.emit('admin:status');
          paint();
        } catch (err) { toastError(err); setLoading(btn, false); }
      });
      return;
    }
    // ---------- Panel ----------
    host.innerHTML = String(html`<div class="notice">${icon('shield')}<span><b>Eres admin.</b> Puedes eliminar cualquier post, vídeo o short desde su menú «⋯», dar strikes (3 strikes = baneo) y cambiar el filtro global.</span></div>
      <div class="admin-stats" data-stats><div class="spinner"></div></div>
      <section class="set-group"><div class="set-title">Filtro global de palabras</div><div class="set-block">
        <span class="hint">Nadie podrá publicar posts que las contengan y se ocultan del feed para todo el mundo.</span>
        <div class="tag-input" data-words></div>
      </div></section>
      <section class="set-group"><div class="set-title">Usuarios</div><div class="set-block">
        <div class="input-group">${icon('search', { size: 18 })}<input class="input search-input" data-uq placeholder="Buscar por usuario o nombre…"></div>
        <div data-users class="col" style="gap:0;margin:0 -12px"><div class="spinner"></div></div>
      </div></section>`);
    const paintStats = async () => {
      try {
        const s = await api.adminStats();
        $('[data-stats]', host).innerHTML = String(html`${[['👥', 'Usuarios', s.users], ['📝', 'Posts', s.posts], ['🎬', 'Vídeos', s.videos], ['⚠️', 'Strikes', s.strikes], ['🚫', 'Baneados', s.banned]].map(([e, l, n]) => html`<div class="admin-stat"><span>${e}</span><b>${formatNumber(n)}</b><span class="tiny dim">${l}</span></div>`)}`);
      } catch (err) { $('[data-stats]', host).innerHTML = String(html`<p class="small dim">${err.message}</p>`); }
    };
    let words = (await api.getModeration().catch(() => ({ bannedWords: [] }))).bannedWords;
    const paintWords = () => {
      $('[data-words]', host).innerHTML = String(html`${words.map((w, i) => html`<span class="chip active">${w}<button type="button" class="x" data-w-del="${i}" aria-label="Quitar ${w}">${icon('x', { size: 12 })}</button></span>`)}<input placeholder="Añadir palabra y pulsar Enter" data-w-add aria-label="Añadir palabra prohibida">`);
    };
    const saveWords = async (next) => {
      try { words = (await api.adminSetBannedWords(next)).bannedWords; state.moderation = { bannedWords: words }; bus.emit('filters:change'); paintWords(); } catch (err) { toastError(err); }
    };
    let users = [];
    const paintUsers = () => {
      $('[data-users]', host).innerHTML = users.length ? String(html`${users.map((u) => html`<div class="user-row admin-user">
        ${avatar(u, 'md')}<a class="meta" href="#/u/${encodeURIComponent(u.username)}"><b>${u.displayName}</b>${u.isAdmin ? html` <span class="pill accent">Admin</span>` : ''}${u.banned ? html` <span class="pill" style="color:var(--danger)">Baneado</span>` : ''}<br><span class="dim small">@${u.username} · ⚠️ ${u.strikes}/3</span></a>
        ${u.id === me.id ? '' : html`<span class="row" style="gap:6px"><button type="button" class="btn btn-secondary btn-sm" data-strike="${u.id}">⚠️ Strike</button>${u.banned ? html`<button type="button" class="btn btn-ghost btn-sm" data-unban="${u.id}">Desbanear</button>` : html`<button type="button" class="btn btn-danger btn-sm" data-ban="${u.id}">Banear</button>`}</span>`}
      </div>`)}`) : '<p class="small dim" style="padding:12px">Sin resultados</p>';
    };
    const loadUsers = async (q = '') => { try { users = await api.adminUsers(q); paintUsers(); } catch (err) { $('[data-users]', host).innerHTML = String(html`<p class="small dim" style="padding:12px">${err.message}</p>`); } };
    paintStats(); paintWords(); loadUsers();
    $('[data-uq]', host).addEventListener('input', debounce((e) => loadUsers(e.target.value.trim()), 300));
    host.addEventListener('keydown', (e) => {
      if (e.target.matches('[data-w-add]') && e.key === 'Enter') {
        e.preventDefault();
        const w = e.target.value.trim().toLowerCase();
        if (w && !words.includes(w)) saveWords([...words, w]);
      }
    });
    host.addEventListener('click', async (e) => {
      const del = e.target.closest('[data-w-del]');
      if (del) { saveWords(words.filter((_, i) => i !== Number(del.dataset.wDel))); return; }
      const find = (id) => users.find((u) => u.id === id);
      const st = e.target.closest('[data-strike]');
      if (st) { const r = await strikeUser(find(st.dataset.strike)); if (r) { loadUsers($('[data-uq]', host).value.trim()); paintStats(); } return; }
      const b = e.target.closest('[data-ban], [data-unban]');
      if (b) { const banning = !!b.dataset.ban; if (await setBan(find(b.dataset.ban || b.dataset.unban), banning)) { loadUsers($('[data-uq]', host).value.trim()); paintStats(); } }
    });
  };
  paint();
}
