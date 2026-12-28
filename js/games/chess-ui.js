// Ajedrez: contra bots (Martín 1200 y más), contra un amigo en el mismo dispositivo
// u online por sala (Supabase Realtime en la nube; pestañas del navegador en demo).
import { html, $, $$ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { state } from '../core/store.js';
import { api } from '../data/api.js';
import { toast, toastError, openModal, confirmDialog } from '../core/ui.js';
import { uuid } from '../core/utils.js';
import { avatar } from '../components/common.js';
import { requireUser } from '../components/session.js';
import { Chess, BOTS, WHITE, BLACK, sqName, sqIndex } from './chess-engine.js';

const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const LINES = {
  martin: {
    hello: ['¡Hola! Soy Martín, 1200 de Elo. Juego en el club los jueves ♞', '¿Una partida? No me lo pongas fácil 😄'],
    capture: ['Esa pieza era mía… 😅', 'Buena captura.', 'Vaya, no lo vi venir.'],
    take: ['¡Gracias por la pieza! 😏', 'Esto se pone interesante…', 'Mmm, ¿seguro?'],
    check: ['¡Jaque! ⚠️', 'Cuidado con tu rey 👀'],
    win: ['¡Mate! Buena partida, ¿la revancha? 🤝'],
    lose: ['¡Bien jugado! Me has ganado limpio 👏', 'Tengo que repasar mis aperturas… GG'],
  },
};
const line = (bot, k) => { const l = LINES[bot]?.[k] || { hello: ['¡Suerte! 🍀'], check: ['¡Jaque!'], win: ['¡Gané! GG'], lose: ['GG, bien jugado 👏'], capture: [], take: [] }[k] || []; return l.length ? l[Math.floor(Math.random() * l.length)] : ''; };

let worker = null;
function think(fen, bot, positions) {
  worker ||= new Worker(new URL('./chess-worker.js', import.meta.url), { type: 'module' });
  const id = uuid();
  return new Promise((resolve) => {
    const on = (e) => { if (e.data.id !== id) return; worker.removeEventListener('message', on); resolve(e.data.uci); };
    worker.addEventListener('message', on);
    worker.postMessage({ id, fen, bot, positions });
  });
}

export function mountChess(host, { room = null } = {}) { // room = { partida, retar }
  let game = null, destroyed = false, cleanup = [];
  // asiento = cuenta + pestaña (así puedes probarlo entre dos pestañas; recargar conserva el asiento)
  const tab = (() => { try { let t = sessionStorage.getItem('hype:chess-tab'); if (!t) { t = uuid().slice(0, 8); sessionStorage.setItem('hype:chess-tab', t); } return t; } catch { return uuid().slice(0, 8); } })();
  const me = () => state.user ? { id: `${state.user.id}:${tab}`, name: state.user.displayName, username: state.user.username, avatarEmoji: state.user.avatarEmoji, avatarUrl: state.user.avatarUrl } : { id: 'invitado', name: 'Tú' };

  // ---------- Menú ----------
  function menu() {
    stop();
    let pickBot = 'martin', pickColor = 'w';
    host.innerHTML = String(html`<div class="chess-menu">
      <h3>Elige rival</h3>
      <div class="chess-bots">${BOTS.map((b) => html`<button type="button" class="chess-bot ${b.id === pickBot ? 'active' : ''}" data-bot="${b.id}"><span class="cb-emoji">${b.emoji}</span><b>${b.name}</b><span class="cb-elo">${b.elo} Elo</span><span class="tiny dim">${b.bio}</span></button>`)}</div>
      <div class="row-wrap" style="gap:10px;align-items:center"><span class="small bold">Juegas con</span>
        <div class="segmented">${[['w', '⚪ Blancas'], ['b', '⚫ Negras'], ['r', '🎲 Al azar']].map(([v, l]) => html`<button type="button" data-color="${v}" class="${v === pickColor ? 'active' : ''}">${l}</button>`)}</div>
        <button class="btn btn-primary" data-play-bot>${icon('play', { size: 16 })} Jugar</button></div>
      <h3>Multijugador</h3>
      <div class="chess-online" data-online>${state.user ? html`
        <form class="row" data-challenge-user style="gap:6px;flex-wrap:wrap"><div class="input-group" style="flex:1;min-width:180px">${icon('at', { size: 18 })}<input class="input search-input" name="u" placeholder="Reta a alguien por su username…" autocomplete="off" aria-label="Username"></div><button class="btn btn-primary" type="submit">♟️ Retar</button></form>
        <div class="small bold">Tus amigos</div><div class="chess-friends no-scrollbar" data-friends><div class="spinner sm"></div></div>
        <div class="small bold">Tus partidas</div><div class="col" data-games style="gap:6px"><div class="spinner sm"></div></div>`
        : html`<a class="btn btn-secondary" href="#/bienvenida">Inicia sesión para retar a tus amigos</a>`}</div>
      <button class="btn btn-ghost" data-local-2p style="justify-self:start">👥 Dos jugadores en este dispositivo</button>
    </div>`);
    host.onclick = (e) => {
      const b = e.target.closest('[data-bot]');
      if (b) { pickBot = b.dataset.bot; $$('[data-bot]', host).forEach((x) => x.classList.toggle('active', x === b)); return; }
      const c = e.target.closest('[data-color]');
      if (c) { pickColor = c.dataset.color; $$('[data-color]', host).forEach((x) => x.classList.toggle('active', x === c)); return; }
      if (e.target.closest('[data-play-bot]')) { const col = pickColor === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : pickColor; start({ mode: 'bot', bot: pickBot, myColor: col }); return; }
      if (e.target.closest('[data-local-2p]')) { start({ mode: 'local' }); return; }
      const fr = e.target.closest('[data-friend]');
      if (fr) { challenge(fr.dataset.friend); return; }
      const open = e.target.closest('[data-open-game]');
      if (open) { openOnline(open.dataset.openGame); return; }
      const resp = e.target.closest('[data-respond]');
      if (resp) { const [id, v] = resp.dataset.respond.split(':'); api.chessRespond(id, v === '1').then(() => { if (v === '1') openOnline(id); else loadLobby(); }).catch(toastError); }
    };
    $('[data-challenge-user]', host)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = e.target.u.value.trim().replace(/^@/, '').toLowerCase();
      if (!name) return;
      try { const p = await api.getProfile(name); challenge(p.id, p); } catch { toastError(new Error(`No existe @${name}`)); }
    });
    loadLobby();
  }

  async function loadLobby() {
    if (!state.user) return;
    const fh = $('[data-friends]', host), gh = $('[data-games]', host);
    try {
      const [following, followers] = await Promise.all([api.listFollowing(state.user.id), api.listFollowers(state.user.id)]);
      const mutual = new Set(followers.map((p) => p.id));
      const friends = following.sort((a, b) => (mutual.has(b.id) ? 1 : 0) - (mutual.has(a.id) ? 1 : 0)).slice(0, 30);
      if (fh) fh.innerHTML = friends.length ? String(html`${friends.map((p) => html`<button type="button" class="chess-friend" data-friend="${p.id}" title="Retar a @${p.username}">${avatar(p, 'md')}<span class="truncate">${p.displayName.split(' ')[0]}</span>${mutual.has(p.id) ? html`<i title="Os seguís">🤝</i>` : ''}</button>`)}`) : '<span class="small dim">Sigue a gente para verla aquí, o reta a alguien por su username.</span>';
    } catch { if (fh) fh.innerHTML = ''; }
    try {
      const games = (await api.chessGames()).filter((g) => ['invited', 'active'].includes(g.status) || Date.now() - new Date(g.updatedAt).getTime() < 3 * 864e5);
      const uid = state.user.id;
      if (gh) gh.innerHTML = games.length ? String(html`${games.map((g) => {
        const rival = g.whiteId === uid ? g.black : g.white;
        const mine = g.createdBy === uid;
        const turn = g.status === 'active' && (g.moves.length % 2 === 0 ? g.whiteId : g.blackId) === uid;
        return html`<div class="chess-game-row">${avatar(rival, 'sm')}<span class="meta"><b>@${rival?.username}</b><br><span class="tiny dim">${g.status === 'invited' ? (mine ? 'Esperando respuesta…' : '¡Te ha retado!') : g.status === 'active' ? (turn ? '🟢 Te toca' : 'Le toca') : g.status === 'finished' ? `Terminada · ${g.result}` : g.status === 'declined' ? 'Rechazada' : 'Cancelada'}</span></span>
          ${g.status === 'invited' && !mine ? html`<button class="btn btn-primary btn-sm" data-respond="${g.id}:1">Aceptar</button><button class="btn btn-ghost btn-sm" data-respond="${g.id}:0">Rechazar</button>`
            : g.status === 'invited' ? html`<button class="btn btn-ghost btn-sm" data-respond="${g.id}:0">Cancelar</button>`
            : html`<button class="btn btn-secondary btn-sm" data-open-game="${g.id}">${g.status === 'active' ? 'Jugar' : 'Ver'}</button>`}</div>`;
      })}`) : '<span class="small dim">Aún no tienes partidas online.</span>';
    } catch (err) { if (gh) gh.innerHTML = String(html`<span class="small dim">${err.message}</span>`); }
  }

  async function challenge(userId, prof = null) {
    if (!requireUser('retar')) return;
    const p = prof || await api.getProfileById(userId).catch(() => null);
    const color = await new Promise((resolve) => {
      let res = null;
      const m = openModal({ title: `Retar a @${p?.username || ''}`, size: 'sm', onClose: () => resolve(res), content: html`<div class="col" style="gap:10px"><p class="small muted">Le llegará un aviso y la partida aparecerá en su lista. Podéis jugar cada uno desde su dispositivo, aunque no estéis a la vez.</p><div class="row" style="gap:8px;justify-content:center">${[['w', '⚪ Blancas'], ['b', '⚫ Negras'], ['r', '🎲 Al azar']].map(([v, l]) => html`<button class="btn btn-secondary" data-c="${v}">${l}</button>`)}</div></div>` });
      m.body.addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (b) { res = b.dataset.c === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : b.dataset.c; m.close(); } });
    });
    if (!color) return;
    try { const g = await api.chessInvite(userId, color); toast(`Reto enviado a @${p?.username} ♟️`, { type: 'success' }); openOnline(g.id); } catch (err) { toastError(err); }
  }

  // ---------- Partida ----------
  function start(opts) {
    stop();
    game = { chess: new Chess(), sel: -1, last: null, flipped: opts.myColor === 'b', over: null, moves: [], busy: false, ...opts };
    const bot = BOTS.find((b) => b.id === opts.bot);
    if (opts.mode === 'bot') { game.white = opts.myColor === 'w' ? me() : { name: `${bot.name} (${bot.elo})`, emoji: bot.emoji }; game.black = opts.myColor === 'b' ? me() : { name: `${bot.name} (${bot.elo})`, emoji: bot.emoji }; }
    if (opts.mode === 'local') { game.white = { name: 'Blancas' }; game.black = { name: 'Negras' }; }
    paint();
    if (bot) say(line(bot.id, 'hello'));
    maybeBot();
  }

  const myTurn = () => {
    if (!game || game.over) return false;
    if (game.mode === 'local') return true;
    if (game.mode === 'bot') return game.chess.turn === game.myColor;
    return game.myColor && game.row?.status === 'active' && game.chess.turn === game.myColor;
  };

  function paint() {
    if (!game) return;
    const g = game.chess, st = g.status();
    const top = game.flipped ? game.white : game.black, bottom = game.flipped ? game.black : game.white;
    const legal = game.sel >= 0 ? g.moves().filter((m) => m.from === game.sel) : [];
    const king = st.check ? g.kingSq(g.turn) : -1;
    const order = [...Array(64).keys()];
    if (game.flipped) order.reverse();
    const player = (p, c) => html`<div class="chess-player ${g.turn === c && !game.over ? 'to-move' : ''}">${p?.username ? avatar(p, 'sm') : html`<span class="cp-emoji">${p?.emoji || (c === WHITE ? '⚪' : '⚫')}</span>`}<b>${p?.name || '…'}</b><span class="spacer"></span><span class="tiny dim">${c === WHITE ? 'Blancas' : 'Negras'}</span></div>`;
    host.innerHTML = String(html`<div class="chess-wrap">
      <div class="chess-left">
        ${player(top, game.flipped ? WHITE : BLACK)}
        <div class="chess-board ${game.flipped ? 'flipped' : ''}" role="grid" aria-label="Tablero de ajedrez">${order.map((i) => {
          const p = g.board[i], dark = (Math.floor(i / 8) + (i % 8)) % 2 === 1;
          const target = legal.find((m) => m.to === i);
          const file = i % 8, rank = Math.floor(i / 8);
          return html`<button type="button" class="sq ${dark ? 'dark' : 'light'} ${i === game.sel ? 'sel' : ''} ${game.last && (game.last.from === i || game.last.to === i) ? 'last' : ''} ${i === king ? 'check' : ''} ${target ? (p ? 'cap' : 'dot') : ''}" data-sq="${i}" aria-label="${sqName(i)}${p ? ' ' + p : ''}">
            ${p ? html`<span class="pc ${p === p.toUpperCase() ? 'w' : 'b'}">${GLYPH[p.toLowerCase()]}</span>` : ''}
            ${(game.flipped ? rank === 0 : rank === 7) ? html`<i class="coord f">${'abcdefgh'[file]}</i>` : ''}${(game.flipped ? file === 7 : file === 0) ? html`<i class="coord r">${8 - rank}</i>` : ''}
          </button>`;
        })}</div>
        ${player(bottom, game.flipped ? BLACK : WHITE)}
      </div>
      <div class="chess-side">
        <div class="chess-status" data-status>${game.over ? html`<b>${game.over.text}</b>` : game.mode === 'online' && game.row?.status === 'invited' ? '⏳ Esperando a que acepte el reto…' : game.mode === 'online' && game.row?.status === 'declined' ? 'Reto rechazado' : game.mode === 'online' && !game.myColor ? '👀 Estás viendo la partida' : st.check ? html`<b>¡Jaque!</b> Mueven ${g.turn === WHITE ? 'blancas' : 'negras'}` : html`Mueven ${g.turn === WHITE ? 'blancas' : 'negras'}${game.busy ? ' · pensando… 🤔' : ''}`}</div>

        <div class="chess-chat" data-chat></div>
        <ol class="chess-moves">${game.moves.reduce((rows, mv, i) => { if (i % 2 === 0) rows.push([mv]); else rows[rows.length - 1].push(mv); return rows; }, []).map((r) => html`<li><span>${r[0]}</span><span>${r[1] || ''}</span></li>`)}</ol>
        <div class="row-wrap" style="gap:6px">
          ${!game.over && game.mode === 'bot' ? html`<button class="btn btn-ghost btn-sm" data-undo>↶ Deshacer</button>` : ''}
          ${!game.over && game.mode !== 'local' && (game.mode !== 'online' || game.myColor) ? html`<button class="btn btn-ghost btn-sm" data-resign>🏳️ Rendirse</button>` : ''}
          ${!game.over && game.mode === 'online' && game.myColor ? html`<button class="btn btn-ghost btn-sm" data-draw>🤝 Ofrecer tablas</button>` : ''}
          <button class="btn btn-ghost btn-sm" data-flip>🔄 Girar</button>
          ${game.over ? html`<button class="btn btn-primary btn-sm" data-again>${game.mode === 'online' ? 'Revancha' : 'Otra partida'}</button>` : ''}
          <button class="btn btn-ghost btn-sm" data-menu>☰ Menú</button>
        </div>
      </div>
    </div>`);
    const chat = $('[data-chat]', host);
    if (chat && game.chatLog) chat.textContent = game.chatLog;
    $('.chess-moves', host)?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }

  const say = (text) => { if (!text || !game) return; game.chatLog = text; const c = $('[data-chat]', host); if (c) c.textContent = text; };

  function finish(text, result) {
    game.over = { text, result };
    if (game.mode === 'online' && game.myColor && game.row?.status === 'active' && !/rendiste/.test(text)) api.chessFinish(game.id, result, text.split(' · ')[0]).catch(() => {});
    paint();
    if (game.mode === 'bot') {
      const bot = BOTS.find((b) => b.id === game.bot);
      const iWon = (result === '1-0' && game.myColor === 'w') || (result === '0-1' && game.myColor === 'b');
      const draw = result === '½-½';
      say(line(bot.id, iWon ? 'lose' : draw ? 'hello' : 'win'));
      if (iWon && state.user) api.submitScore('chess', bot.elo).then(() => toast(`¡Le ganaste a ${bot.name} (${bot.elo})! 🏆`, { type: 'success' })).catch(() => {});
    }
  }

  function apply(uci, { remote = false } = {}) {
    const g = game.chess;
    const before = g.board[sqIndex(uci.slice(2, 4))];
    const mv = g.playUci(uci);
    if (!mv) return null;
    game.moves.push(mv.san); game.last = mv; game.sel = -1;
    if (game.mode === 'online' && !remote) sendOnlineMove(uci);
    const st = g.status();
    if (st.over) finish(`${st.reason} · ${st.result}`, st.result);
    else {
      paint();
      if (game.mode === 'bot') {
        const botTurn = g.turn !== game.myColor;
        if (st.check && !botTurn) say(line(game.bot, 'check'));
        else if (before && botTurn) say(line(game.bot, 'capture'));
        else if (before && !botTurn) say(line(game.bot, 'take'));
      }
      maybeBot();
    }
    return mv;
  }

  async function maybeBot() {
    if (!game || game.mode !== 'bot' || game.over || game.chess.turn === game.myColor || game.busy) return;
    game.busy = true; paint();
    const t0 = performance.now();
    const g0 = game;
    const uci = await think(game.chess.fen(), game.bot, game.chess.positions);
    await new Promise((r) => setTimeout(r, Math.max(0, 450 - (performance.now() - t0))));
    if (destroyed || game !== g0 || game.over) return;
    game.busy = false;
    if (uci) apply(uci);
  }

  async function askPromotion() {
    return new Promise((resolve) => {
      let res = 'q';
      const m = openModal({ title: 'Coronar', size: 'sm', onClose: () => resolve(res), content: html`<div class="row" style="justify-content:center;gap:10px">${['q', 'r', 'b', 'n'].map((p) => html`<button type="button" class="btn btn-secondary" data-promo="${p}" style="font-size:32px;padding:6px 14px">${GLYPH[p]}</button>`)}</div>` });
      m.body.addEventListener('click', (e) => { const b = e.target.closest('[data-promo]'); if (b) { res = b.dataset.promo; m.close(); } });
    });
  }

  host.addEventListener('click', async (e) => {
    if (!game) return;
    const sq = e.target.closest('[data-sq]');
    if (sq) {
      if (!myTurn() || game.busy) return;
      const i = Number(sq.dataset.sq), g = game.chess, p = g.board[i];
      if (game.sel >= 0) {
        const cand = g.moves().filter((m) => m.from === game.sel && m.to === i);
        if (cand.length) {
          const promo = cand[0].promotion ? await askPromotion() : '';
          apply(sqName(game.sel) + sqName(i) + promo);
          return;
        }
      }
      game.sel = p && (p === p.toUpperCase() ? WHITE : BLACK) === g.turn && i !== game.sel ? i : -1;
      paint();
      return;
    }
    if (e.target.closest('[data-flip]')) { game.flipped = !game.flipped; paint(); return; }
    if (e.target.closest('[data-menu]')) { if (game.mode === 'online') { history.replaceState(null, '', '#/juegos/chess'); menu(); return; } if ( game.over || game.moves.length === 0 || await confirmDialog({ title: '¿Salir de la partida?', confirmText: 'Salir' })) menu(); return; }
    if (e.target.closest('[data-undo]')) {
      if (game.busy) return;
      const g = game.chess;
      const n = g.turn === game.myColor ? 2 : 1;
      for (let k = 0; k < n && g.history.length; k++) { g.undo(); g.positions.pop(); game.moves.pop(); }
      game.last = null; game.sel = -1; paint(); return;
    }
    if (e.target.closest('[data-resign]')) {
      if (!(await confirmDialog({ title: '¿Rendirte?', confirmText: 'Rendirme', danger: true }))) return;
      const result = game.myColor === 'w' ? '0-1' : '1-0';
      if (game.mode === 'online') api.chessFinish(game.id, result, 'resign').catch(toastError);
      finish(`Te rendiste · ${result}`, result); return;
    }
    if (e.target.closest('[data-draw]')) { api.chessOfferDraw(game.id).then(() => toast('Has ofrecido tablas 🤝')).catch(toastError); return; }
    if (e.target.closest('[data-again]')) {
      if (game.mode === 'online') { const rival = game.myColor === 'w' ? game.row.blackId : game.row.whiteId; api.chessInvite(rival, game.myColor === 'w' ? 'b' : 'w').then((g) => { toast('Revancha enviada ♟️'); openOnline(g.id); }).catch(toastError); return; }
      start({ mode: game.mode, bot: game.bot, myColor: game.mode === 'bot' ? (game.myColor === 'w' ? 'b' : 'w') : undefined });
      return;
    }
  });

  // ---------- Online (partida guardada en la base de datos) ----------
  async function openOnline(id) {
    stop();
    let row;
    try { row = await api.chessGame(id); } catch (err) { toastError(err); menu(); return; }
    const uid = state.user?.id;
    game = { chess: new Chess(), sel: -1, last: null, flipped: row.blackId === uid, over: null, moves: [], mode: 'online', id, row, myColor: row.whiteId === uid ? 'w' : row.blackId === uid ? 'b' : null, white: row.white ? { ...row.white, name: row.white.displayName } : null, black: row.black ? { ...row.black, name: row.black.displayName } : null, pending: false };
    const sync = (r) => {
      if (!game || game.id !== id) return;
      game.row = r;
      if (r.moves.length < game.moves.length) { game.chess = new Chess(); game.moves = []; }
      for (const u of r.moves.slice(game.moves.length)) { const mv = game.chess.playUci(u); if (mv) { game.moves.push(mv.san); game.last = mv; } }
      const st = game.chess.status();
      if (r.status === 'finished' && !game.over) game.over = { text: `${{ agreement: 'Tablas de mutuo acuerdo', resign: 'Abandono' }[r.reason] || r.reason || 'Partida terminada'} · ${r.result}`, result: r.result };
      else if (st.over && r.status === 'active' && game.myColor && !game.over) { game.over = { text: `${st.reason} · ${st.result}`, result: st.result }; api.chessFinish(id, st.result, st.reason).catch(() => {}); }
      if (r.drawOffer && r.drawOffer !== uid && game.myColor && !game.over && !game.askedDraw) {
        game.askedDraw = true;
        confirmDialog({ title: 'Te ofrecen tablas 🤝', message: '¿Aceptas el empate?', confirmText: 'Aceptar tablas' }).then((yes) => { if (yes) api.chessFinish(id, '½-½', 'agreement').catch(toastError); });
      }
      if (!r.drawOffer) game.askedDraw = false;
      paint();
    };
    sync(row);
    const off = api.watchChess(id, sync);
    const offDecl = (await import('../core/store.js')).bus.on('chess:declined-draw', (x) => { if (x.id === id) toast('Han rechazado las tablas'); });
    cleanup.push(off, offDecl);
  }

  // Las jugadas online se guardan en la base de datos
  async function sendOnlineMove(uci) {
    const n = game.chess.history.length;
    try { await api.chessMove(game.id, uci, n); } catch (err) {
      toastError(err);
      const r = await api.chessGame(game.id).catch(() => null);
      if (r) { game.chess = new Chess(); game.moves = []; game.over = null; for (const u of r.moves) { const mv = game.chess.playUci(u); if (mv) game.moves.push(mv.san); } paint(); }
    }
  }

  function stop() { cleanup.splice(0).forEach((f) => f()); game = null; host.onclick = null; }

  if (room?.partida && state.user) openOnline(room.partida);
  else if (room?.retar && state.user) { menu(); api.getProfile(room.retar).then((p) => challenge(p.id, p)).catch(() => toastError(new Error(`No existe @${room.retar}`))); }
  else menu();
  return { destroy() { destroyed = true; stop(); } };
}
