// Motor de ajedrez propio: reglas completas (enroque, al paso, coronación, jaque mate,
// ahogado, tablas por material/50 movimientos/repetición) y búsqueda alfa-beta con
// quiescencia. Tablero de 64 casillas: índice = fila*8 + columna, fila 0 = rank 8.
export const WHITE = 'w', BLACK = 'b';
const VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const N = -8, S = 8, E = 1, W = -1;
const KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];

// Tablas de posición (desde el punto de vista de las blancas, fila 0 = rank 8)
const PST = {
  p: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  n: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
  b: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
  r: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
  q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
  k: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
  kEnd: [-50, -40, -30, -20, -20, -30, -40, -50, -30, -20, -10, 0, 0, -10, -20, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -30, 0, 0, 0, 0, -30, -30, -50, -30, -30, -30, -30, -30, -30, -50],
};

export const sqName = (i) => 'abcdefgh'[i % 8] + (8 - Math.floor(i / 8));
export const sqIndex = (s) => (8 - Number(s[1])) * 8 + 'abcdefgh'.indexOf(s[0]);
const color = (p) => (p ? (p === p.toUpperCase() ? WHITE : BLACK) : null);
const type = (p) => p.toLowerCase();

export class Chess {
  constructor(fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') { this.load(fen); }

  load(fen) {
    const [pos, turn, castle, ep, half, full] = fen.split(' ');
    this.board = [];
    for (const row of pos.split('/')) for (const ch of row) { if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) this.board.push(null); else this.board.push(ch); }
    this.turn = turn || WHITE;
    this.castling = castle && castle !== '-' ? castle : '';
    this.ep = ep && ep !== '-' ? sqIndex(ep) : -1;
    this.half = Number(half) || 0;
    this.full = Number(full) || 1;
    this.history = [];
    this.positions = [this.key()];
  }

  fen() {
    let s = '';
    for (let r = 0; r < 8; r++) {
      let e = 0;
      for (let c = 0; c < 8; c++) { const p = this.board[r * 8 + c]; if (!p) e++; else { if (e) { s += e; e = 0; } s += p; } }
      if (e) s += e;
      if (r < 7) s += '/';
    }
    return `${s} ${this.turn} ${this.castling || '-'} ${this.ep >= 0 ? sqName(this.ep) : '-'} ${this.half} ${this.full}`;
  }

  key() { return this.fen().split(' ').slice(0, 4).join(' '); }

  kingSq(c) { const k = c === WHITE ? 'K' : 'k'; return this.board.indexOf(k); }

  attacked(sq, by) {
    const r = Math.floor(sq / 8), c = sq % 8, b = this.board;
    const at = (rr, cc) => (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 ? b[rr * 8 + cc] : undefined);
    const own = (p, t) => p && color(p) === by && type(p) === t;
    const pr = by === WHITE ? r + 1 : r - 1;
    if (own(at(pr, c - 1), 'p') || own(at(pr, c + 1), 'p')) return true;
    for (const [dr, dc] of KNIGHT) if (own(at(r + dr, c + dc), 'n')) return true;
    for (const [dr, dc] of KING) if (own(at(r + dr, c + dc), 'k')) return true;
    for (const [dirs, t1] of [[DIAG, 'b'], [ORTHO, 'r']]) {
      for (const [dr, dc] of dirs) {
        let rr = r + dr, cc = c + dc;
        while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
          const p = b[rr * 8 + cc];
          if (p) { if (color(p) === by && (type(p) === t1 || type(p) === 'q')) return true; break; }
          rr += dr; cc += dc;
        }
      }
    }
    return false;
  }

  inCheck(c = this.turn) { const k = this.kingSq(c); return k >= 0 && this.attacked(k, c === WHITE ? BLACK : WHITE); }

  pseudo(onlyCaptures = false) {
    const out = [], b = this.board, me = this.turn, them = me === WHITE ? BLACK : WHITE;
    const add = (from, to, extra = {}) => out.push({ from, to, piece: b[from], captured: extra.captured ?? b[to], ...extra });
    for (let i = 0; i < 64; i++) {
      const p = b[i];
      if (!p || color(p) !== me) continue;
      const r = Math.floor(i / 8), c = i % 8, t = type(p);
      if (t === 'p') {
        const dir = me === WHITE ? -1 : 1, start = me === WHITE ? 6 : 1, last = me === WHITE ? 0 : 7;
        const one = i + dir * 8;
        const promo = (from, to, cap) => { if (Math.floor(to / 8) === last) for (const q of 'qrbn') add(from, to, { promotion: q, captured: cap }); else add(from, to, { captured: cap }); };
        if (!onlyCaptures && r + dir >= 0 && r + dir < 8 && !b[one]) {
          promo(i, one, null);
          const two = i + dir * 16;
          if (r === start && !b[two]) add(i, two, { double: true });
        }
        for (const dc of [-1, 1]) {
          const cc = c + dc, rr = r + dir;
          if (cc < 0 || cc > 7 || rr < 0 || rr > 7) continue;
          const to = rr * 8 + cc;
          if (b[to] && color(b[to]) === them) promo(i, to, b[to]);
          else if (to === this.ep) add(i, to, { enPassant: true, captured: me === WHITE ? 'p' : 'P' });
        }
        continue;
      }
      const steps = t === 'n' ? KNIGHT : t === 'k' ? KING : null;
      if (steps) {
        for (const [dr, dc] of steps) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
          const to = rr * 8 + cc;
          if (!b[to] ? !onlyCaptures : color(b[to]) === them) add(i, to);
        }
      } else {
        const dirs = t === 'b' ? DIAG : t === 'r' ? ORTHO : [...DIAG, ...ORTHO];
        for (const [dr, dc] of dirs) {
          let rr = r + dr, cc = c + dc;
          while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
            const to = rr * 8 + cc;
            if (!b[to]) { if (!onlyCaptures) add(i, to); } else { if (color(b[to]) === them) add(i, to); break; }
            rr += dr; cc += dc;
          }
        }
      }
      if (t === 'k' && !onlyCaptures) {
        const home = me === WHITE ? 60 : 4;
        if (i === home && !this.inCheck(me)) {
          const [K, Q] = me === WHITE ? ['K', 'Q'] : ['k', 'q'];
          if (this.castling.includes(K) && !b[i + 1] && !b[i + 2] && !this.attacked(i + 1, them) && !this.attacked(i + 2, them)) add(i, i + 2, { castle: 'k' });
          if (this.castling.includes(Q) && !b[i - 1] && !b[i - 2] && !b[i - 3] && !this.attacked(i - 1, them) && !this.attacked(i - 2, them)) add(i, i - 2, { castle: 'q' });
        }
      }
    }
    return out;
  }

  make(m) {
    const b = this.board;
    this.history.push({ m, castling: this.castling, ep: this.ep, half: this.half, full: this.full });
    b[m.to] = m.promotion ? (this.turn === WHITE ? m.promotion.toUpperCase() : m.promotion) : m.piece;
    b[m.from] = null;
    if (m.enPassant) b[m.to + (this.turn === WHITE ? 8 : -8)] = null;
    if (m.castle === 'k') { b[m.from + 1] = b[m.from + 3]; b[m.from + 3] = null; }
    if (m.castle === 'q') { b[m.from - 1] = b[m.from - 4]; b[m.from - 4] = null; }
    const strip = (chars) => { for (const ch of chars) this.castling = this.castling.replace(ch, ''); };
    if (type(m.piece) === 'k') strip(this.turn === WHITE ? 'KQ' : 'kq');
    for (const [sq, ch] of [[63, 'K'], [56, 'Q'], [7, 'k'], [0, 'q']]) if (m.from === sq || m.to === sq) strip(ch);
    this.ep = m.double ? (m.from + m.to) / 2 : -1;
    this.half = type(m.piece) === 'p' || m.captured ? 0 : this.half + 1;
    if (this.turn === BLACK) this.full++;
    this.turn = this.turn === WHITE ? BLACK : WHITE;
  }

  undo() {
    const h = this.history.pop();
    if (!h) return;
    const { m } = h, b = this.board;
    this.turn = this.turn === WHITE ? BLACK : WHITE;
    b[m.from] = m.piece;
    b[m.to] = m.enPassant ? null : m.captured || null;
    if (m.enPassant) b[m.to + (this.turn === WHITE ? 8 : -8)] = m.captured;
    if (m.castle === 'k') { b[m.from + 3] = b[m.from + 1]; b[m.from + 1] = null; }
    if (m.castle === 'q') { b[m.from - 4] = b[m.from - 1]; b[m.from - 1] = null; }
    this.castling = h.castling; this.ep = h.ep; this.half = h.half; this.full = h.full;
  }

  moves(onlyCaptures = false) {
    const me = this.turn;
    return this.pseudo(onlyCaptures).filter((m) => { this.make(m); const ok = !this.inCheck(me); this.undo(); return ok; });
  }

  /** Jugada real (actualiza el historial de posiciones para la repetición). */
  play(m) {
    const legal = this.moves().find((x) => x.from === m.from && x.to === m.to && (x.promotion || null) === (m.promotion || (x.promotion ? 'q' : null)));
    if (!legal) return null;
    const san = this.san(legal);
    this.make(legal);
    this.positions.push(this.key());
    return { ...legal, san, uci: sqName(legal.from) + sqName(legal.to) + (legal.promotion || '') };
  }

  playUci(uci) { return this.play({ from: sqIndex(uci.slice(0, 2)), to: sqIndex(uci.slice(2, 4)), promotion: uci[4] || null }); }

  san(m) {
    if (m.castle) return m.castle === 'k' ? 'O-O' : 'O-O-O';
    const t = type(m.piece);
    let s = '';
    if (t === 'p') { if (m.captured) s = sqName(m.from)[0] + 'x'; }
    else {
      s = t.toUpperCase();
      const others = this.moves().filter((x) => x.to === m.to && x.from !== m.from && x.piece === m.piece);
      if (others.length) s += others.some((x) => x.from % 8 === m.from % 8) ? sqName(m.from)[1] : sqName(m.from)[0];
      if (m.captured) s += 'x';
    }
    s += sqName(m.to);
    if (m.promotion) s += '=' + m.promotion.toUpperCase();
    this.make(m);
    const check = this.inCheck(), mate = check && this.moves().length === 0;
    this.undo();
    return s + (mate ? '#' : check ? '+' : '');
  }

  insufficient() {
    const pcs = this.board.filter(Boolean).map((p) => type(p)).filter((t) => t !== 'k');
    return pcs.length === 0 || (pcs.length === 1 && (pcs[0] === 'b' || pcs[0] === 'n'));
  }

  status() {
    const moves = this.moves();
    if (!moves.length) return this.inCheck() ? { over: true, result: this.turn === WHITE ? '0-1' : '1-0', reason: 'Jaque mate' } : { over: true, result: '½-½', reason: 'Ahogado' };
    if (this.insufficient()) return { over: true, result: '½-½', reason: 'Material insuficiente' };
    if (this.half >= 100) return { over: true, result: '½-½', reason: 'Regla de los 50 movimientos' };
    const k = this.key();
    if (this.positions.filter((x) => x === k).length >= 3) return { over: true, result: '½-½', reason: 'Triple repetición' };
    return { over: false, check: this.inCheck() };
  }

  // ---------- Evaluación y búsqueda ----------
  evaluate() {
    let score = 0, material = 0;
    for (const p of this.board) if (p && type(p) !== 'k' && type(p) !== 'p') material += VAL[type(p)];
    const endgame = material <= 1300;
    for (let i = 0; i < 64; i++) {
      const p = this.board[i];
      if (!p) continue;
      const t = type(p), white = color(p) === WHITE;
      const idx = white ? i : (7 - Math.floor(i / 8)) * 8 + (i % 8);
      const table = t === 'k' && endgame ? PST.kEnd : PST[t];
      const v = VAL[t] + table[idx];
      score += white ? v : -v;
    }
    return this.turn === WHITE ? score : -score;
  }

  order(moves) {
    return moves.sort((a, b) => ((b.captured ? VAL[type(b.captured)] * 10 - VAL[type(b.piece)] : 0) + (b.promotion ? 800 : 0)) - ((a.captured ? VAL[type(a.captured)] * 10 - VAL[type(a.piece)] : 0) + (a.promotion ? 800 : 0)));
  }

  quiesce(alpha, beta, ctx, qd = 0) {
    ctx.nodes++;
    const stand = this.evaluate();
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    if (qd > 6) return alpha;
    for (const m of this.order(this.moves(true))) {
      this.make(m);
      const s = -this.quiesce(-beta, -alpha, ctx, qd + 1);
      this.undo();
      if (s >= beta) return beta;
      if (s > alpha) alpha = s;
    }
    return alpha;
  }

  negamax(depth, alpha, beta, ctx, ply = 0) {
    if (ctx.deadline && (ctx.nodes & 1023) === 0 && performance.now() > ctx.deadline) ctx.stop = true;
    if (ctx.stop) return 0;
    const moves = this.moves();
    if (!moves.length) return this.inCheck() ? -100000 + ply : 0;
    if (ply > 0 && (this.half >= 100 || this.insufficient())) return 0;
    if (depth <= 0) return ctx.quiescence ? this.quiesce(alpha, beta, ctx) : this.evaluate();
    ctx.nodes++;
    for (const m of this.order(moves)) {
      this.make(m);
      const s = -this.negamax(depth - 1, -beta, -alpha, ctx, ply + 1);
      this.undo();
      if (s >= beta) return beta;
      if (s > alpha) alpha = s;
    }
    return alpha;
  }

  /** Puntúa cada jugada de la raíz (para que los bots débiles puedan "equivocarse" de forma humana). */
  rootScores({ depth = 2, quiescence = true, timeMs = 0 } = {}) {
    const moves = this.order(this.moves());
    let scored = moves.map((m) => ({ m, s: 0 }));
    const ctx = { nodes: 0, quiescence, deadline: timeMs ? performance.now() + timeMs : 0, stop: false };
    for (let d = 1; d <= depth; d++) {
      const out = [];
      for (const { m } of scored) {
        this.make(m);
        const s = -this.negamax(d - 1, -1e9, 1e9, ctx, 1);
        this.undo();
        if (ctx.stop) break;
        out.push({ m, s });
      }
      if (ctx.stop && d > 1) break;
      if (out.length === scored.length) scored = out.sort((a, b) => b.s - a.s);
      if (ctx.stop) break;
    }
    return scored;
  }
}

/** Niveles de los bots. noise = error aleatorio en centipeones; blunder = probabilidad de una jugada floja. */
export const BOTS = [
  { id: 'lucia', name: 'Lucía', elo: 600, emoji: '🐣', depth: 1, quiescence: false, noise: 140, blunder: 0.25, bio: 'Está aprendiendo. Le encanta mover la reina pronto.' },
  { id: 'martin', name: 'Martín', elo: 1200, emoji: '♞', depth: 2, quiescence: true, noise: 45, blunder: 0.08, bio: 'Jugador de club. Sólido, pero a veces se le escapa una táctica.' },
  { id: 'camila', name: 'Camila', elo: 1500, emoji: '🦊', depth: 3, quiescence: true, noise: 25, blunder: 0.03, bio: 'Agresiva: busca el ataque al rey desde el principio.' },
  { id: 'tomas', name: 'Tomás', elo: 1800, emoji: '🧠', depth: 4, quiescence: true, noise: 10, blunder: 0, timeMs: 2500, bio: 'Calcula mucho. Difícil de engañar.' },
  { id: 'kasparova', name: 'Gran Maestra Ana', elo: 2100, emoji: '👑', depth: 5, quiescence: true, noise: 0, blunder: 0, timeMs: 4000, bio: 'El jefe final. ¿Te atreves?' },
];

/** Elige la jugada de un bot a partir de la posición (FEN). */
export function botMove(fen, botId, history = []) {
  const bot = BOTS.find((b) => b.id === botId) || BOTS[1];
  const g = new Chess(fen);
  g.positions = history.length ? history : g.positions;
  const scored = g.rootScores({ depth: bot.depth, quiescence: bot.quiescence, timeMs: bot.timeMs || 0 });
  if (!scored.length) return null;
  let pick = scored.map((x) => ({ ...x, s: x.s + (Math.random() * 2 - 1) * bot.noise })).sort((a, b) => b.s - a.s);
  if (bot.blunder && Math.random() < bot.blunder && pick.length > 2) {
    // jugada "humana" floja: una de las peores del tercio superior-medio, pero sin regalar mate
    const pool = pick.slice(1, Math.max(3, Math.ceil(pick.length / 2))).filter((x) => x.s > -50000);
    if (pool.length) return toUci(pool[Math.floor(Math.random() * pool.length)].m);
  }
  return toUci(pick[0].m);
}

const toUci = (m) => sqName(m.from) + sqName(m.to) + (m.promotion || '');
