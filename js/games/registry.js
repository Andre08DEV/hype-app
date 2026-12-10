// Catálogo de mini-juegos "playables" (originales). Cada juego vive en ./<id>.js
export const GAMES = [
  { id: 'chess', title: 'Ajedrez', emoji: '♞', colors: ['#3f3f46', '#78716c'], tagline: 'Contra Martín (1200), 4 rivales más u online', unit: 'Elo', board: true, how: 'Toca una pieza y luego la casilla de destino. Elige rival: Lucía (600), Martín (1200), Camila (1500), Tomás (1800) o la Gran Maestra Ana (2100). También puedes jugar con un amigo en el mismo dispositivo o crear una sala online e invitar a alguien por mensaje. En el ranking cuenta el Elo más alto que has vencido.' },
  { id: 'dodge', title: 'Esquiva Orbital', emoji: '🛸', colors: ['#7c3aed', '#0ea5e9'], tagline: 'Esquiva meteoritos y recoge energía', unit: 'pts', how: 'Mueve la nave con el dedo, el ratón o las flechas ← →. Recoge ⚡ para sumar puntos extra. La velocidad sube con el tiempo.' },
  { id: 'reflex', title: 'Reflejo Neón', emoji: '⚡', colors: ['#10b981', '#7c3aed'], tagline: '¿Qué tan rápido reaccionas?', unit: 'pts', how: 'Toca en cuanto la pantalla se ponga verde. Son 5 rondas: si te adelantas, la ronda cuenta como 1 segundo.' },
  { id: 'memory', title: 'Memoria Hype', emoji: '🧠', colors: ['#db2777', '#f59e0b'], tagline: 'Encuentra las 8 parejas', unit: 'pts', how: 'Voltea dos cartas a la vez. Menos movimientos y menos tiempo = más puntos.' },
  { id: 'typing', title: 'Code Sprint', emoji: '⌨️', colors: ['#0ea5e9', '#22c55e'], tagline: 'Teclea código a toda velocidad', unit: 'ppm', how: 'Escribe los fragmentos de código tal cual aparecen durante 30 segundos. Tu puntuación son las palabras por minuto ajustadas por precisión.' },
  { id: 'colors', title: 'Choque de Colores', emoji: '🎨', colors: ['#f43f5e', '#8b5cf6'], tagline: 'Elige el color, no la palabra', unit: 'pts', how: 'Toca el color de la TINTA, no lo que dice la palabra. 30 segundos. Las rachas multiplican tus puntos.' },
];

export const gameById = (id) => GAMES.find((g) => g.id === id) || null;
export const loadGame = (id) => import(`./${id}.js`);
