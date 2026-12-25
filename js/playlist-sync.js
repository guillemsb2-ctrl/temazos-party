// Sube a la sala las listas de canciones que el moderador tiene guardadas en su móvil.
import { db, ref, get, update } from './firebase-client.js';
import { loadSavedPlaylists, parsePlaylistText } from './playlist-editor.js';

function importSongKey(genreKey, url) {
  // Java-style hash (prime 31) for deterministic, collision-resistant keys
  let h = 0;
  for (let i = 0; i < url.length; i++) {
    h = Math.imul(31, h) + url.charCodeAt(i) | 0;
  }
  return `import_${genreKey}_${(h >>> 0).toString(36)}`;
}

export async function syncPlaylistsToRoom(roomCode) {
  if (!roomCode) return;
  const saved = loadSavedPlaylists();
  const seenUrls = new Set();
  const songs = {};

  for (const [genreKey, text] of Object.entries(saved)) {
    if (!text) continue;
    const { valid } = parsePlaylistText(text);
    for (const song of valid) {
      // Deduplicate by URL: same URL across genres = same song, keep first occurrence
      const trimmedUrl = (song.url || '').trim();
      // Límites de las reglas: URL hasta 500 caracteres y título hasta 300.
      if (!trimmedUrl || trimmedUrl.length > 500 || seenUrls.has(trimmedUrl)) continue;
      seenUrls.add(trimmedUrl);
      const songKey = importSongKey(genreKey, trimmedUrl);
      songs[songKey] = {
        id: songKey,
        url: trimmedUrl,
        title: (song.title || '').trim().slice(0, 300),
        year: Number(song.year),
        genre: genreKey,
        addedAt: Date.now(),
      };
    }
  }

  // Las reglas de Firebase solo dejan escribir canción a canción, no la lista entera.
  const snap = await get(ref(db, `rooms/${roomCode}/customSongs`));
  const existing = snap.val() || {};
  const patch = {};
  Object.keys(existing).forEach((songKey) => {
    if (!songs[songKey]) patch[`rooms/${roomCode}/customSongs/${songKey}`] = null;
  });
  Object.entries(songs).forEach(([songKey, song]) => {
    const old = existing[songKey];
    if (old && old.url === song.url && old.title === song.title && old.year === song.year && old.genre === song.genre) return;
    patch[`rooms/${roomCode}/customSongs/${songKey}`] = song;
  });
  if (Object.keys(patch).length) await update(ref(db), patch);
}
