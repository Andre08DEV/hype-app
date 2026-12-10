// Piensa las jugadas de los bots fuera del hilo principal para no congelar la web.
import { botMove } from './chess-engine.js';

self.onmessage = (e) => {
  const { id, fen, bot, positions } = e.data;
  let uci = null;
  try { uci = botMove(fen, bot, positions); } catch (err) { console.error(err); }
  self.postMessage({ id, uci });
};
