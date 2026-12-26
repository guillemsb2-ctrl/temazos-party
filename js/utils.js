export const MODES = {
  bala: { key: 'bala', label: 'Bala', targetScore: 5 },
  rapida: { key: 'rapida', label: 'Rápida', targetScore: 10 },
  liga: { key: 'liga', label: 'Liga', targetScore: 20 },
};

export const ROOM_TIMER_SECONDS = 35;

// Super ronda: cada 5 rondas, acertar el año exacto vale 5 puntos. Es una opción de la sala
// que el moderador activa o quita; si no la ha tocado, viene activada en el modo Liga.
export const SUPER_ROUND_EVERY = 5;
export const SUPER_ROUND_POINTS = 5;

export function superRoundsEnabled(meta = {}) {
  return typeof meta.superRounds === 'boolean' ? meta.superRounds : meta.mode === 'liga';
}

export function isSuperRound(meta, roundNumber) {
  return superRoundsEnabled(meta) && roundNumber > 0 && roundNumber % SUPER_ROUND_EVERY === 0;
}

// Las reglas de Firebase no dejan borrar `usedSongIds`; al reiniciar se guarda esta marca.
export const USED_SONGS_RESET_KEY = '_reset';

// Estado de una ronda tal como se guarda en Firebase. Sin canción es la ronda vacía del lobby.
export function buildRound({ roundNumber = 0, song = null, superRound = false } = {}) {
  return {
    roundNumber,
    superRound: Boolean(superRound),
    phase: song ? 'round_ready' : 'lobby',
    songId: song?.id || '',
    songUrl: (song?.url || '').trim(),
    songTitle: (song?.title || '').trim(),
    correctYear: song?.year ?? null,
    timer: { duration: ROOM_TIMER_SECONDS, startedAt: null, endsAt: null, running: false },
    answers: {},
    results: {},
  };
}

export function randomCode() {
  return `TEMA-${Math.floor(1000 + Math.random() * 9000)}`;
}

export function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export function calculatePoints(guessYear, correctYear, superRound = false) {
  const guess = Number(guessYear);
  const correct = Number(correctYear);
  if (!Number.isFinite(guess) || !Number.isFinite(correct)) return 0;
  const diff = Math.abs(guess - correct);
  if (diff === 0) return superRound ? SUPER_ROUND_POINTS : 3;
  if (diff === 1) return 2;
  if (diff === 2 || diff === 3) return 1;
  return 0;
}

export function statusLabel(status, isTieBreak = false) {
  const labels = {
    lobby: 'Lobby',
    round_ready: 'Lista',
    round_timer_running: 'Respondiendo',
    round_time_up: 'Tiempo agotado',
    round_revealed: 'Revelado',
    match_finished: 'Final',
  };
  const text = labels[status] || 'Sala';
  return isTieBreak ? `${text} · Desempate` : text;
}

// Acepta el código tal cual o el enlace entero de la sala, y quita lo que Firebase no admite.
export function safeUpperRoom(value = '') {
  let text = String(value || '').trim();
  const fromLink = text.match(/[?&]room=([^&#\s]+)/i);
  if (fromLink) {
    try { text = decodeURIComponent(fromLink[1]); } catch { text = fromLink[1]; }
  }
  return text.toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

export function roomShareUrl(roomCode) {
  const base = window.location.origin + window.location.pathname;
  return `${base}?room=${encodeURIComponent(roomCode)}`;
}

export function clamp(num, min, max) {
  return Math.max(min, Math.min(max, num));
}

export function readStorage(key, fallback = null) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

export function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    // Safari en modo privado o sin espacio: el juego sigue, solo no recuerda el dato.
    console.warn('writeStorage failed:', err?.message);
  }
}

export function friendlyError(error, fallback = 'Ha ocurrido un error') {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  if (/permission[_ ]denied/i.test(text)) return 'Se perdió la conexión con la sala. Recarga la página y vuelve a entrar.';
  if (/offline|network|timeout|failed to fetch/i.test(text)) return 'Sin conexión. Revisa tu internet y vuelve a intentarlo.';
  return error?.message || fallback;
}

export function sortPlayers(playersMap = {}) {
  return Object.values(playersMap).sort((a, b) => {
    if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
    return (a.joinedAt || 0) - (b.joinedAt || 0);
  });
}

export function ensureUniqueName(name, playersMap = {}, samePlayerId = null) {
  const normalized = name.trim();
  const existingNames = new Set(
    Object.values(playersMap)
      .filter((p) => p && p.id !== samePlayerId)
      .map((p) => String(p.name || '').trim().toLowerCase())
  );
  if (!existingNames.has(normalized.toLowerCase())) return normalized;
  let i = 2;
  while (existingNames.has(`${normalized} ${i}`.toLowerCase())) i += 1;
  return `${normalized} ${i}`;
}
