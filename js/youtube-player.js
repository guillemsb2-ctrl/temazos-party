// Reproductor de YouTube dentro del juego, para que el moderador ponga la canción sin salir.
// Vive fuera de la vista principal (#song-dock) para que la música no se corte al repintar.
// Si YouTube no carga o la canción no permite reproducirse fuera de YouTube, el estado pasa
// a 'error' y el juego sigue como siempre, abriendo la canción en YouTube.

const API_URL = 'https://www.youtube.com/iframe_api';
const API_TIMEOUT_MS = 8000;
const YT_PLAYING = 1;
const YT_PAUSED = 2;
const YT_ENDED = 0;
// Los videoclips tardan en llegar al estribillo: la canción empieza ya avanzada.
const SONG_START_SECONDS = 40;

let apiPromise = null;
let player = null;
let playerReady = false;
let wantedVideoId = null;
let loadedVideoId = null;
let status = 'off'; // off | loading | ready | playing | paused | error | link
let listener = () => {};

export function onSongPlayerChange(callback) {
  listener = callback;
}

export function songPlayerStatus() {
  return status;
}

// El reproductor está listo para sonar con un toque.
export function canPlayHere() {
  return ['ready', 'playing', 'paused'].includes(status);
}

// Saca el id del vídeo de un enlace de YouTube o YouTube Music. Devuelve null si no lo es.
export function videoIdFromUrl(url) {
  try {
    const parsed = new URL(String(url || '').trim());
    const host = parsed.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (host === 'youtube.com') {
      id = parsed.searchParams.get('v') || (parsed.pathname.match(/^\/(?:embed|shorts|live)\/([^/?]+)/) || [])[1];
    } else if (host === 'youtu.be') {
      id = parsed.pathname.slice(1).split('/')[0];
    }
    return /^[\w-]{11}$/.test(id || '') ? id : null;
  } catch {
    return null;
  }
}

function setStatus(next) {
  if (status === next) return;
  status = next;
  listener(status);
}

function loadApi() {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT);
    const timer = setTimeout(() => reject(new Error('YouTube no responde')), API_TIMEOUT_MS);
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      if (typeof previous === 'function') previous();
      resolve(window.YT);
    };
    const script = document.createElement('script');
    script.src = API_URL;
    script.async = true;
    script.onerror = () => { clearTimeout(timer); reject(new Error('No se pudo cargar YouTube')); };
    document.head.appendChild(script);
  });
  // Si falla, el siguiente intento vuelve a probar.
  apiPromise.catch(() => { apiPromise = null; });
  return apiPromise;
}

function cueWanted() {
  if (!playerReady || !wantedVideoId || wantedVideoId === loadedVideoId) return;
  loadedVideoId = wantedVideoId;
  setStatus('ready');
  player.cueVideoById({ videoId: wantedVideoId, startSeconds: SONG_START_SECONDS });
}

// Prepara la canción en el reproductor (sin sonar todavía).
export async function showSong(videoId) {
  const dock = document.getElementById('song-dock');
  if (!dock || !videoId) return;
  dock.hidden = false;
  if (wantedVideoId === videoId && status !== 'off') return;
  wantedVideoId = videoId;
  if (player) {
    cueWanted();
    return;
  }
  setStatus('loading');
  try {
    const YT = await loadApi();
    if (player || !wantedVideoId) return;
    player = new YT.Player('yt-player', {
      width: '200',
      height: '113',
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
      events: {
        onReady: () => { playerReady = true; cueWanted(); },
        onStateChange: (event) => {
          if (event.data === YT_PLAYING) setStatus('playing');
          else if (event.data === YT_PAUSED || event.data === YT_ENDED) setStatus('paused');
        },
        onError: () => setStatus('error'),
      },
    });
  } catch (error) {
    console.warn('YouTube player unavailable:', error?.message);
    setStatus('error');
  }
}

export function playSong() {
  if (!canPlayHere()) return false;
  try {
    player.playVideo();
    return true;
  } catch {
    return false;
  }
}

export function toggleSong() {
  if (!canPlayHere()) return false;
  if (status === 'playing') player.pauseVideo();
  else player.playVideo();
  return true;
}

// Adelanta o retrocede la canción los segundos indicados.
export function seekSong(deltaSeconds) {
  if (!canPlayHere()) return false;
  try {
    const now = Number(player.getCurrentTime()) || 0;
    player.seekTo(Math.max(0, now + deltaSeconds), true);
    return true;
  } catch {
    return false;
  }
}

// La canción no es un vídeo de YouTube (por ejemplo, un enlace de búsqueda o de otra web):
// se enseña solo el botón para abrirla aparte.
export function showLinkOnly() {
  const dock = document.getElementById('song-dock');
  if (dock) dock.hidden = false;
  wantedVideoId = null;
  loadedVideoId = null;
  if (playerReady) {
    try { player.stopVideo(); } catch { /* el reproductor ya no existe */ }
  }
  setStatus('link');
}

// Para la música y esconde el reproductor (al salir de la partida).
export function hideSong() {
  const dock = document.getElementById('song-dock');
  if (dock) dock.hidden = true;
  wantedVideoId = null;
  loadedVideoId = null;
  if (playerReady) {
    try { player.stopVideo(); } catch { /* el reproductor ya no existe */ }
  }
  setStatus('off');
}
