// Convierte un enlace de búsqueda de YouTube ("…/search?q=Wonderwall+Oasis") en un vídeo concreto,
// para que las listas generadas por IA puedan sonar dentro del juego.
// Usa el buscador oficial de YouTube con la clave del moderador, que se guarda solo en su móvil.
// Cada canción se busca una vez y se recuerda, porque Google limita las búsquedas diarias.

import { readStorage, writeStorage } from './utils.js';

const KEY_STORAGE = 'temazos.youtubeKey';
const CACHE_STORAGE = 'temazos.youtubeSearch';
const SEARCH_URL = 'https://www.googleapis.com/youtube/v3/search';

const pending = new Map();
const failed = new Map();

export function getYoutubeKey() {
  return String(readStorage(KEY_STORAGE, '') || '').trim();
}

export function setYoutubeKey(key) {
  writeStorage(KEY_STORAGE, String(key || '').trim());
  failed.clear();
}

// Devuelve el texto buscado si el enlace es una búsqueda de YouTube; si no, null.
export function searchQueryFromUrl(url) {
  try {
    const parsed = new URL(String(url || '').trim());
    const host = parsed.hostname.replace(/^(www|m|music)\./, '');
    if (host !== 'youtube.com' || !['/search', '/results'].includes(parsed.pathname)) return null;
    return (parsed.searchParams.get('q') || parsed.searchParams.get('search_query') || '').trim() || null;
  } catch {
    return null;
  }
}

export function cachedVideoId(query) {
  return readStorage(CACHE_STORAGE, {})?.[query.toLowerCase()] || null;
}

// Por qué no se pudo buscar la última vez: 'no-key' | 'bad-key' | 'not-found' | 'network' | null.
export function searchFailure(query) {
  if (!getYoutubeKey()) return 'no-key';
  return failed.get(query.toLowerCase()) || null;
}

// Busca la canción y devuelve el id del vídeo, o null si no se puede (ver `searchFailure`).
export function findVideoId(query) {
  const cacheKey = query.toLowerCase();
  const cached = cachedVideoId(query);
  if (cached) return Promise.resolve(cached);
  const key = getYoutubeKey();
  if (!key || failed.has(cacheKey)) return Promise.resolve(null);
  if (pending.has(cacheKey)) return pending.get(cacheKey);

  const params = new URLSearchParams({
    part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '1', q: query, key,
  });
  const lookup = fetch(`${SEARCH_URL}?${params}`)
    .then(async (response) => {
      if (!response.ok) {
        failed.set(cacheKey, 'bad-key');
        return null;
      }
      const data = await response.json();
      const videoId = data?.items?.[0]?.id?.videoId || null;
      if (!videoId) {
        failed.set(cacheKey, 'not-found');
        return null;
      }
      writeStorage(CACHE_STORAGE, { ...readStorage(CACHE_STORAGE, {}), [cacheKey]: videoId });
      return videoId;
    })
    .catch(() => {
      failed.set(cacheKey, 'network');
      return null;
    })
    .finally(() => pending.delete(cacheKey));
  pending.set(cacheKey, lookup);
  return lookup;
}
