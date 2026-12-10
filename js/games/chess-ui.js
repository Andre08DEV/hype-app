// Ajedrez: contra bots (Martín 1200 y más), contra un amigo en el mismo dispositivo
// u online por sala (Supabase Realtime en la nube; pestañas del navegador en demo).
import { html, $, $$ } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { state } from '../core/store.js';
import { api } from '../data/api.js';
import { toast, toastError, openModal, confirmDialog } from '../core/ui.js';
import { copyText, uuid } from '../core/utils.js';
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

export function mountChess(host, { room = null } = {}) {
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
      <div class="row-wrap" style="gap:10px">
        <button class="btn btn-secondary" data-online-create>🌐 Crear sala online</button>
        <form class="row" data-online-join style="gap:6px"><input class="input" name="code" maxlength="8" placeholder="Código" style="width:120px;text-transform:uppercase" aria-label="Código de sala"><button class="btn btn-secondary" type="submit">Unirme</button></form>
        <button class="btn btn-ghost" data-local-2p>👥 Dos jugadores en este dispositivo</button>
      </div>
      ${api.mode === 'local' ? html`<p class="tiny dim">En modo demo, las salas online funcionan entre pestañas de este navegador. Con la nube (Supabase) juegas con cualquiera, en cualquier dispositivo.</p>` : ''}
    </div>`);
    host.onclick = (e) => {
      const b = e.target.closest('[data-bot]');
      if (b) { pickBot = b.dataset.bot; $$('[data-bot]', host).forEach((x) => x.classList.toggle('active', x === b)); return; }
      const c = e.target.closest('[data-color]');
      if (c) { pickColor = c.dataset.color; $$('[data-color]', host).forEach((x) => x.classList.toggle('active', x === c)); return; }
      if (e.target.closest('[data-play-bot]')) { const col = pickColor === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : pickColor; start({ mode: 'bot', bot: pickBot, myColor: col }); return; }
      if (e.target.closest('[data-local-2p]')) { start({ mode: 'local' }); return; }
      if (e.target.closest('[data-online-create]')) { if (requireUser('jugar online')) online(Math.random().toString(36).slice(2, 8).toUpperCase(), true); }
    };
    $('[data-online-join]', host).onsubmit = (e) => { e.preventDefault(); const code = e.target.code.value.trim().toUpperCase(); if (code && requireUser('jugar online')) online(code, false); };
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
    return game.myColor && game.chess.turn === game.myColor;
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
        <div class="chess-status" data-status>${game.over ? html`<b>${game.over.text}</b>` : game.mode === 'online' && !game.myColor ? (game.started ? '👀 Estás viendo la partida' : '⏳ Esperando rival…') : st.check ? html`<b>¡Jaque!</b> Mueven ${g.turn === WHITE ? 'blancas' : 'negras'}` : html`Mueven ${g.turn === WHITE ? 'blancas' : 'negras'}${game.busy ? ' · pensando… 🤔' : ''}`}</div>
        ${game.room ? html`<div class="chess-room"><span class="small">Sala <b>${game.room}</b></span><button class="btn btn-ghost btn-sm" data-copy>${icon('link', { size: 14 })} Copiar enlace</button>${state.user ? html`<button class="btn btn-ghost btn-sm" data-invite>${icon('send', { size: 14 })} Invitar</button>` : ''}</div>` : ''}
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
    if (game.mode === 'online' && !remote) game.ch.send({ t: 'move', uci, n: game.moves.length });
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
    if (e.target.closest('[data-menu]')) { if (game.mode === 'online' || game.over || game.moves.length === 0 || await confirmDialog({ title: '¿Salir de la partida?', confirmText: 'Salir' })) menu(); return; }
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
      if (game.mode === 'online') game.ch.send({ t: 'resign', color: game.myColor });
      finish(`Te rendiste · ${result}`, result); return;
    }
    if (e.target.closest('[data-draw]')) { game.ch.send({ t: 'draw-offer', color: game.myColor }); toast('Has ofrecido tablas 🤝'); return; }
    if (e.target.closest('[data-again]')) {
      if (game.mode === 'online') { game.ch.send({ t: 'rematch' }); if (game.host) rematch(); else toast('Revancha pedida: espera al anfitrión'); return; }
      start({ mode: game.mode, bot: game.bot, myColor: game.mode === 'bot' ? (game.myColor === 'w' ? 'b' : 'w') : undefined });
      return;
    }
    if (e.target.closest('[data-copy]')) { if (await copyText(roomLink(game.room))) toast('Enlace de la sala copiado 📋', { type: 'success' }); return; }
    if (e.target.closest('[data-invite]')) invite(game.room);
  });

  // ---------- Online ----------
  const roomLink = (code) => `${location.origin}${location.pathname}#/juegos/chess?sala=${code}`;

  async function invite(code) {
    let convs = [];
    try { convs = await api.listConversations(); } catch (err) { toastError(err); return; }
    if (!convs.length) { toast('Aún no tienes chats. Copia el enlace y compártelo.'); return; }
    const m = openModal({ title: 'Invitar a una partida', size: 'sm', content: html`<div class="col" style="margin:-18px">${convs.map((c) => html`<button type="button" class="user-row" data-conv="${c.id}" style="width:100%;text-align:left">${avatar(c.other, 'md')}<span class="meta"><b>${c.other?.displayName}</b><br><span class="dim small">@${c.other?.username}</span></span></button>`)}</div>` });
    m.body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-conv]');
      if (!b) return;
      try { await api.sendMessage(b.dataset.conv, `♟️ ¡Te reto a una partida de ajedrez! Entra aquí: ${roomLink(code)}`); toast('Invitación enviada ✉️', { type: 'success' }); m.close(); } catch (err) { toastError(err); }
    });
  }

  function online(code, isHost) {
    stop();
    const ch = api.gameChannel(`chess-${code}`);
    const self = me();
    game = { chess: new Chess(), sel: -1, last: null, flipped: false, over: null, moves: [], mode: 'online', room: code, ch, host: isHost, myColor: null, started: false, white: isHost ? self : null, black: null, seats: { w: isHost ? self : null, b: null } };
    if (isHost) game.myColor = 'w';
    const broadcastState = () => ch.send({ t: 'state', seats: game.seats, moves: game.chess.history.length ? game.uciLog : [], over: game.over });
    game.uciLog = [];
    const origApply = apply;
    const off = ch.onMessage((msg) => {
      if (!game || game.ch !== ch) return;
      if (msg.t === 'hello' && game.host) {
        if (!game.seats.b && msg.player.id !== game.seats.w.id) { game.seats.b = msg.player; game.started = true; toast(`${msg.player.name} se ha unido ♟️`); }
        game.white = game.seats.w; game.black = game.seats.b;
        broadcastState(); paint();
      } else if (msg.t === 'state' && !game.host) {
        game.seats = msg.seats; game.white = msg.seats.w; game.black = msg.seats.b;
        game.myColor = msg.seats.w?.id === self.id ? 'w' : msg.seats.b?.id === self.id ? 'b' : null;
        game.flipped = game.myColor === 'b';
        game.started = !!msg.seats.b;
        if ((msg.moves || []).length > game.uciLog.length) { game.chess = new Chess(); game.moves = []; game.uciLog = []; for (const u of msg.moves) { const mv = game.chess.playUci(u); if (mv) { game.moves.push(mv.san); game.uciLog.push(u); game.last = mv; } } }
        if (msg.over && !game.over) game.over = msg.over;
        paint();
      } else if (msg.t === 'move' && msg.n === game.uciLog.length + 1) {
        game.uciLog.push(msg.uci); origApply(msg.uci, { remote: true });
      } else if (msg.t === 'resign') {
        const result = msg.color === 'w' ? '0-1' : '1-0';
        finish(`${msg.color === 'w' ? 'Blancas' : 'Negras'} se rinden · ${result}`, result);
      } else if (msg.t === 'draw-offer' && game.myColor && msg.color !== game.myColor) {
        confirmDialog({ title: 'Te ofrecen tablas', message: '¿Aceptas el empate?', confirmText: 'Aceptar tablas' }).then((yes) => { if (yes) { ch.send({ t: 'draw-accept' }); finish('Tablas de mutuo acuerdo · ½-½', '½-½'); } });
      } else if (msg.t === 'draw-accept') {
        finish('Tablas de mutuo acuerdo · ½-½', '½-½');
      } else if (msg.t === 'rematch' && game.host) {
        rematch();
      } else if (msg.t === 'restart') {
        game.seats = msg.seats; game.white = msg.seats.w; game.black = msg.seats.b;
        game.myColor = msg.seats.w?.id === self.id ? 'w' : msg.seats.b?.id === self.id ? 'b' : null;
        game.flipped = game.myColor === 'b';
        game.chess = new Chess(); game.moves = []; game.uciLog = []; game.over = null; game.last = null; paint();
      }
    });
    function rematch() {
      game.seats = { w: game.seats.b, b: game.seats.w };
      game.white = game.seats.w; game.black = game.seats.b;
      game.myColor = game.seats.w?.id === self.id ? 'w' : 'b';
      game.flipped = game.myColor === 'b';
      game.chess = new Chess(); game.moves = []; game.uciLog = []; game.over = null; game.last = null;
      ch.send({ t: 'restart', seats: game.seats });
      paint();
    }
    // las jugadas propias también van al registro de la sala
    apply = (uci, o = {}) => { if (!o.remote) game.uciLog.push(uci); return origApply(uci, o); };
    cleanup.push(() => { off(); ch.close(); apply = origApply; });
    if (!isHost) {
      ch.send({ t: 'hello', player: self });
      const retry = setInterval(() => { if (game?.started || game?.ch !== ch) clearInterval(retry); else ch.send({ t: 'hello', player: self }); }, 2500);
      cleanup.push(() => clearInterval(retry));
    }
    paint();
    if (isHost) toast(`Sala ${code} creada. Comparte el enlace o invita por mensaje ✉️`);
  }

  function stop() { cleanup.splice(0).forEach((f) => f()); game = null; host.onclick = null; }

  if (room) { if (requireUser('jugar online')) online(String(room).toUpperCase(), false); else menu(); } else menu();
  return { destroy() { destroyed = true; stop(); } };
}
