import { ensureAnonymousAuth, refreshAuth, isPermissionDenied, serverNow, onReconnect } from './firebase-client.js';
import { renderHome, renderMyRooms, renderLobby, renderGame, patchKeeping, showToast, setAuthPill } from './ui.js';
import { renderConfigView } from './config-view.js';
import { GENRE_META } from './songs-data.js';
import { MODES, ROOM_TIMER_SECONDS, superRoundsEnabled, safeUpperRoom, readStorage, writeStorage, roomShareUrl, clamp, friendlyError } from './utils.js';
import { createRoom, joinRoom, fetchRoom, subscribeRoom, markPresence, cancelPresence, leaveRoom, updateRoomSettings, resetScores, destroyRoom, removePlayer, renamePlayer } from './room-service.js';
import { startMatch, createNextRound, startTimer, submitGuess, revealRound, nextRoundStep, adjustRoundPoints, forceTimeUp } from './game-service.js';
import { renderPlaylistEditor } from './playlist-editor.js';
import { syncPlaylistsToRoom } from './playlist-sync.js';
import { renderPromptBuilder } from './prompt-builder.js';
import { searchQueryFromUrl, cachedVideoId, findVideoId, searchFailure, getYoutubeKey, setYoutubeKey } from './youtube-search.js';
import { videoIdFromUrl, showSong, showLinkOnly, hideSong, seekSong, playSong, toggleSong, canPlayHere, songPlayerStatus, onSongPlayerChange } from './youtube-player.js';

const state = {
  authUser: null,
  selectedMode: readStorage('temazos.ui.mode', 'bala') || 'bala',
  selectedGenres: readStorage('temazos.ui.genres', ['pop', 'rock']) || ['pop', 'rock'],
  roomCode: null,
  room: null,
  playerId: null,
  moderatorToken: null,
  roomUnsub: null,
  timerTick: null,
  remainingSeconds: ROOM_TIMER_SECONDS,
  currentView: null,
  joining: false,
  authPromise: null,
  pendingRender: null,
  renderedPhase: null,
  busy: false,
  lobbyPinnedPhase: null,
  renderTimer: null,
  songQuery: null,
};

const AUTH_ATTEMPTS = 3;

async function boot() {
  bindVisibilityLeave();
  watchGestures();
  watchGuessBlur();
  bindSongDock();
  // Al recuperar la conexión, el jugador vuelve a marcarse como conectado.
  onReconnect(() => {
    if (state.roomCode && state.playerId && state.room?.players?.[state.playerId]) {
      markPresence(state.roomCode, state.playerId);
    }
  });
  // La portada se pinta ya, sin esperar a Firebase, para que nunca quede la pantalla vacía.
  renderHomeView();
  if (await connectAuth()) {
    loadMyRooms();
    autoJoinFromUrl();
  }
}

// Inicia la sesión anónima con reintentos. Devuelve true si hay sesión.
async function connectAuth() {
  if (state.authUser) return true;
  if (state.authPromise) return state.authPromise;
  state.authPromise = (async () => {
    setAuthPill('Conectando…');
    for (let attempt = 1; attempt <= AUTH_ATTEMPTS; attempt += 1) {
      try {
        state.authUser = await ensureAnonymousAuth();
        setAuthPill('Conectado');
        return true;
      } catch (error) {
        console.error('Auth attempt failed:', error);
        if (attempt < AUTH_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 700 * attempt));
      }
    }
    setAuthPill('Sin conexión');
    showToast('No se pudo conectar. Revisa tu internet y vuelve a intentarlo.');
    return false;
  })();
  try {
    return await state.authPromise;
  } finally {
    state.authPromise = null;
  }
}

// Pinta una vista. Si es la misma que ya se veía, la página se queda donde estaba
// en vez de saltar; si es una vista nueva, sube arriba del todo.
function renderView(viewName, render) {
  const view = document.getElementById('main-view');
  const sameView = state.currentView === viewName;
  const scrollY = window.scrollY;
  const anchor = sameView ? pickScrollAnchor(view) : null;
  view.style.minHeight = sameView ? `${view.offsetHeight}px` : '';
  state.currentView = viewName;
  render();
  view.style.minHeight = '';

  if (!sameView) {
    if (window.scrollY !== 0) window.scrollTo(0, 0);
    return;
  }
  // Safari no compensa cuando cambia el alto de lo que hay por encima (por ejemplo, entra
  // un jugador y la lista crece): se recoloca la página para que lo que se estaba mirando
  // siga en el mismo sitio. Si nada se ha movido, no se toca el scroll.
  const anchorNode = anchor && document.getElementById(anchor.id);
  if (anchorNode) {
    const shift = anchorNode.getBoundingClientRect().top - anchor.top;
    if (Math.abs(shift) > 1) window.scrollBy(0, shift);
  } else if (Math.abs(window.scrollY - scrollY) > 1) {
    window.scrollTo(0, scrollY);
  }
}

// Elementos que existen antes y después de repintar y sirven de referencia para el scroll.
const SCROLL_ANCHOR_IDS = [
  'guess-input', 'timer-display', 'players-list', 'btn-start-match', 'btn-resume-match',
  'btn-new-round', 'qr-box', 'btn-share-room', 'config-btn-back',
];

// Devuelve el elemento de referencia que el jugador tiene a la vista (o donde está escribiendo).
function pickScrollAnchor(view) {
  const active = document.activeElement;
  if (active?.id && view.contains(active)) {
    return { id: active.id, top: active.getBoundingClientRect().top };
  }
  for (const id of SCROLL_ANCHOR_IDS) {
    const node = document.getElementById(id);
    if (!node) continue;
    const rect = node.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < window.innerHeight) return { id, top: rect.top };
  }
  return null;
}

// Mientras el jugador tiene el dedo en la pantalla o la página sigue deslizándose, no se
// repinta: cambiar el contenido bajo el dedo corta el gesto en iPhone y la página salta.
const gesture = { touching: false, lastScrollAt: 0 };
const SCROLL_SETTLE_MS = 200;
const MAX_RENDER_WAIT_MS = 2500;

function watchGestures() {
  const passive = { passive: true };
  window.addEventListener('touchstart', () => { gesture.touching = true; }, passive);
  window.addEventListener('touchend', () => { gesture.touching = false; }, passive);
  window.addEventListener('touchcancel', () => { gesture.touching = false; }, passive);
  window.addEventListener('scroll', () => { gesture.lastScrollAt = Date.now(); }, passive);
}

// Fase de la partida: estado y número de ronda.
function currentPhaseKey() {
  return `${state.room?.meta?.status || 'lobby'}:${state.room?.currentRound?.roundNumber || 0}`;
}

function isTypingGuess() {
  const input = document.getElementById('guess-input');
  return Boolean(input && document.activeElement === input);
}

// Al salir del campo del año se pinta lo que quedó pendiente mientras se escribía.
function watchGuessBlur() {
  document.addEventListener('focusout', (event) => {
    if (event.target?.id !== 'guess-input' || !state.pendingRender) return;
    const render = state.pendingRender;
    state.pendingRender = null;
    clearTimeout(state.renderTimer);
    state.renderTimer = setTimeout(render, 120);
  });
}

function userIsScrolling() {
  return gesture.touching || Date.now() - gesture.lastScrollAt < SCROLL_SETTLE_MS;
}

function renderHomeView() {
  renderView('home', paintHomeView);
}

function paintHomeView() {
  const inviteRoomCode = getRequestedRoomCode();
  renderHome({
    selectedMode: state.selectedMode,
    selectedGenres: state.selectedGenres,
    lastRoom: readStorage('temazos.lastRoom', null),
    inviteRoomCode,
    myRooms: [],
  });
  document.getElementById('phase-pill').textContent = 'HOME';

  const storedName = readStorage('temazos.profile', {}).name || '';
  document.getElementById('home-name').value = storedName;
  document.getElementById('home-room-code').value = inviteRoomCode || '';

  if (inviteRoomCode) {
    document.getElementById('home-room-code').readOnly = true;
    const joinBtn = document.getElementById('btn-join-room');
    if (joinBtn) {
      joinBtn.textContent = `Unirse a ${inviteRoomCode}`;
      joinBtn.classList.remove('secondary');
      joinBtn.classList.add('primary');
    }
  }

  document.getElementById('btn-create-room').addEventListener('click', handleCreateRoom);
  document.getElementById('btn-join-room').addEventListener('click', handleJoinRoom);
  document.getElementById('home-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleJoinRoom(); });
  document.getElementById('home-room-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleJoinRoom(); });

  document.querySelectorAll('[data-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      state.selectedMode = button.dataset.mode;
      writeStorage('temazos.ui.mode', state.selectedMode);
      // Solo se cambia el botón marcado: repintar la portada borraba el nombre escrito y movía la página.
      document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.selectedMode));
    });
  });
  document.querySelectorAll('[data-genre]').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.genre;
      if (state.selectedGenres.includes(key)) {
        state.selectedGenres = state.selectedGenres.filter((v) => v !== key);
      } else {
        state.selectedGenres = [...state.selectedGenres, key];
      }
      if (!state.selectedGenres.length) state.selectedGenres = ['pop'];
      writeStorage('temazos.ui.genres', state.selectedGenres);
      document.querySelectorAll('[data-genre]').forEach((b) => b.classList.toggle('active', state.selectedGenres.includes(b.dataset.genre)));
    });
  });

  const lastRoomButton = document.getElementById('btn-last-room');
  if (lastRoomButton) {
    lastRoomButton.addEventListener('click', () => {
      const lastRoom = readStorage('temazos.lastRoom', null);
      if (!lastRoom?.roomCode) return;
      document.getElementById('home-room-code').value = lastRoom.roomCode;
      document.getElementById('home-room-code').readOnly = false;
      if (!document.getElementById('home-name').value && lastRoom.playerName) {
        document.getElementById('home-name').value = lastRoom.playerName;
      }
    });
  }

  const homePlaylistEditor = document.getElementById('home-playlist-editor');
  if (homePlaylistEditor) {
    renderPlaylistEditor(homePlaylistEditor, {
      genres: GENRE_META,
      onSave: () => { showToast('Lista guardada en local'); },
    });
  }

  document.getElementById('btn-home-youtube-key')?.addEventListener('click', askYoutubeKey);

  const homePromptBuilder = document.getElementById('home-prompt-builder');
  if (homePromptBuilder) {
    renderPromptBuilder(homePromptBuilder, { genres: GENRE_META });
  }

  loadMyRooms();
}

// Salas terminadas hace tiempo: su creador las cierra al volver a la portada.
const STALE_ROOM_MS = 3 * 24 * 60 * 60 * 1000;

function forgetRoom(roomCode) {
  writeStorage('temazos.myRooms', readStorage('temazos.myRooms', []).filter((code) => code !== roomCode));
  const lastRoom = readStorage('temazos.lastRoom', null);
  if (lastRoom?.roomCode === roomCode) {
    try { localStorage.removeItem('temazos.lastRoom'); } catch { /* sin almacenamiento */ }
  }
}

function isRoomOver(room) {
  const someoneConnected = Object.values(room.players || {}).some((p) => p.connected);
  if (room.meta?.status === 'match_finished' && !someoneConnected) return true;
  return !someoneConnected && Date.now() - (room.meta?.createdAt || 0) > STALE_ROOM_MS;
}

// "Mis salas" solo enseña salas abiertas. Las cerradas o ya terminadas se quitan solas.
async function loadMyRooms() {
  const myRoomCodes = readStorage('temazos.myRooms', []);
  if (!myRoomCodes.length || !state.authUser) return;

  const codes = myRoomCodes.slice(-10);
  const results = await Promise.allSettled(codes.map((code) => fetchRoom(code)));
  const openRooms = [];
  results.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    const room = result.value;
    if (!room || room.meta?.closed) return forgetRoom(codes[index]);
    if (isRoomOver(room)) {
      forgetRoom(codes[index]);
      if (room.meta?.createdBy === state.authUser.uid) {
        destroyRoom(codes[index]).catch((error) => console.warn('Room cleanup failed:', error?.message));
      }
      return;
    }
    openRooms.push(room);
  });

  if (state.currentView !== 'home') return;
  renderMyRooms(openRooms);

  document.querySelectorAll('[data-room-code]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.roomCode;
      if (!code) return;
      const nameInput = document.getElementById('home-name');
      const codeInput = document.getElementById('home-room-code');
      if (codeInput) {
        codeInput.value = code;
        codeInput.readOnly = false;
      }
      if (nameInput && !nameInput.value) {
        const profile = readStorage('temazos.profile', {});
        if (profile.name) nameInput.value = profile.name;
      }
      handleJoinRoom();
    });
  });
}

// "Terminar y cerrar sala": la sala deja de existir para todos y cada uno vuelve a la portada.
async function handleCloseRoom() {
  if (!confirm('¿Terminar y cerrar la sala? Todos los jugadores saldrán de ella.')) return;
  await runSafe(async () => {
    const code = state.roomCode;
    await destroyRoom(code);
    forgetRoom(code);
  });
}

/* ── VIEW: LOBBY ── */

function showLobbyView() {
  if (!state.room) return;
  state.renderedPhase = currentPhaseKey();
  renderView('lobby', () => {
    document.getElementById('phase-pill').textContent = 'LOBBY';
    renderLobby({
      room: state.room,
      currentPlayerId: state.playerId,
      isModerator: isModerator(),
    });
    bindLobbyEvents();
  });
  // La música sigue sonando al mirar la sala o la configuración en mitad de una ronda.
  syncSongDock();
}

function bindLobbyEvents() {
  document.getElementById('btn-share-room')?.addEventListener('click', handleShareRoom);
  document.getElementById('btn-copy-link')?.addEventListener('click', handleCopyLink);

  if (!isModerator()) return;

  bindPlayerManagementEvents();

  document.querySelectorAll('[data-lobby-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => runSafe(async () => {
      const key = btn.dataset.lobbyMode;
      await updateRoomSettings(state.roomCode, { mode: key, targetScore: MODES[key].targetScore });
      showToast('Modo cambiado');
    }));
  });

  document.getElementById('btn-toggle-super')?.addEventListener('click', async () => runSafe(async () => {
    const enable = !superRoundsEnabled(state.room?.meta);
    await updateRoomSettings(state.roomCode, { superRounds: enable });
    showToast(enable ? 'Super rondas activadas' : 'Super rondas quitadas');
  }));

  document.getElementById('btn-resume-match')?.addEventListener('click', () => {
    state.lobbyPinnedPhase = null;
    showGameView();
  });

  document.getElementById('btn-start-match')?.addEventListener('click', async () => runOnce(async () => {
    await syncPlaylistsToRoom(state.roomCode);
    state.lobbyPinnedPhase = null;
    // Si la partida anterior terminó, se empieza de cero en vez de heredar los puntos.
    if (state.room?.meta?.status === 'match_finished') {
      await resetScores(state.roomCode, state.room?.players || {});
    }
    await startMatch(state.roomCode);
    showToast('Partida iniciada');
    showGameView();
  }));

  document.getElementById('btn-go-config')?.addEventListener('click', () => {
    showConfigView();
  });

  document.getElementById('btn-reset-match')?.addEventListener('click', async () => runOnce(async () => {
    await resetScores(state.roomCode, state.room?.players || {});
    showToast('Puntos a cero');
  }));

  document.getElementById('btn-close-room')?.addEventListener('click', handleCloseRoom);
}

/* ── VIEW: CONFIG ── */

function showConfigView() {
  renderView('config', paintConfigView);
}

function paintConfigView() {
  document.getElementById('phase-pill').textContent = 'CONFIG';
  const view = document.getElementById('main-view');
  renderConfigView(view, {
    room: state.room,
    roomCode: state.roomCode,
    onBack: () => showLobbyView(),
    onSaveSettings: async (patch) => {
      await runSafe(async () => {
        await updateRoomSettings(state.roomCode, patch);
        showToast('Configuración guardada');
      });
    },
    onSaveSongs: async (genreKey, validSongs) => {
      await runSafe(async () => {
        await syncPlaylistsToRoom(state.roomCode);
        showToast(`${validSongs.length} canciones de ${genreKey} guardadas`);
      });
    },
  });
}

/* ── VIEW: GAME ── */

function showGameView() {
  if (!state.room) return;
  const phaseChanged = state.currentView === 'game' && state.renderedPhase !== currentPhaseKey();
  state.renderedPhase = currentPhaseKey();
  renderView('game', paintGameView);
  // Al cambiar de fase (canción nueva, revelación, final) lo importante está arriba del todo.
  if (phaseChanged && !isTypingGuess() && window.scrollY !== 0) window.scrollTo(0, 0);
  syncSongDock();
  watchTimer(state.room);
  lockAnswerIfTimeUp();
}

function paintGameView() {
  const view = document.getElementById('main-view');
  const gameProps = {
    room: state.room,
    currentPlayerId: state.playerId,
    isModerator: isModerator(),
    remainingSeconds: computeRemainingSeconds(state.room),
  };
  const roundNumber = String(state.room?.currentRound?.roundNumber || 0);
  const prevInput = document.getElementById('guess-input');
  const sameRound = view.dataset.round === roundNumber;
  const savedValue = sameRound ? (prevInput?.value || '') : '';
  const isTyping = Boolean(prevInput && document.activeElement === prevInput);
  view.dataset.round = roundNumber;

  // Si el jugador está escribiendo el año, se actualiza todo menos ese campo.
  // Así el iPhone no cierra el teclado ni mueve la página cuando otro jugador responde.
  if (isTyping && sameRound) {
    const draft = document.createElement('div');
    renderGame({ ...gameProps, target: draft });
    const draftInput = draft.querySelector('#guess-input');
    if (draftInput && !draftInput.disabled && patchKeeping(view, draft, prevInput, draftInput)) {
      bindGameEvents();
      return;
    }
  }

  renderGame(gameProps);
  bindGameEvents();

  const newInput = document.getElementById('guess-input');
  if (newInput && !newInput.disabled) {
    if (savedValue) newInput.value = savedValue;
    if (isTyping && sameRound) newInput.focus({ preventScroll: true });
  }
}

function bindGameEvents() {
  document.getElementById('btn-submit-guess')?.addEventListener('click', handleSubmitGuess);
  document.getElementById('btn-share-room')?.addEventListener('click', handleShareRoom);
  document.getElementById('btn-copy-link')?.addEventListener('click', handleCopyLink);
  // Se asigna (no se añade) porque el campo puede conservarse entre repintados.
  const guessInput = document.getElementById('guess-input');
  if (guessInput) guessInput.onkeydown = (e) => { if (e.key === 'Enter') handleSubmitGuess(); };

  // El lobby se queda a la vista hasta que cambie la fase de la partida.
  const backToLobby = () => {
    state.lobbyPinnedPhase = currentPhaseKey();
    showLobbyView();
  };
  document.getElementById('btn-back-lobby')?.addEventListener('click', backToLobby);
  document.getElementById('btn-back-lobby-mod')?.addEventListener('click', backToLobby);
  document.getElementById('btn-open-song-player')?.addEventListener('click', () => openSongLink());

  if (!isModerator()) return;

  document.getElementById('btn-start-match')?.addEventListener('click', async () => runOnce(async () => {
    await startMatch(state.roomCode);
    showToast('Partida iniciada');
  }));
  document.getElementById('btn-new-round')?.addEventListener('click', async () => runOnce(async () => {
    await createNextRound(state.roomCode);
    clearGuessInput();
    showToast('Nueva ronda lista');
  }));
  document.getElementById('btn-start-timer')?.addEventListener('click', async () => runOnce(async () => {
    // La canción empieza a sonar con el mismo toque (el móvil exige que sea un toque del usuario).
    playSong();
    await startTimer(state.roomCode, state.room);
    showToast('Temporizador en marcha');
  }));
  document.getElementById('btn-reveal-round')?.addEventListener('click', async () => runOnce(async () => {
    await revealRound(state.roomCode);
    showToast('Ronda revelada');
  }));
  document.getElementById('btn-next-round')?.addEventListener('click', async () => runOnce(async () => {
    await nextRoundStep(state.roomCode);
    clearGuessInput();
    showToast('Lista para la siguiente ronda');
  }));
  document.getElementById('btn-reset-match')?.addEventListener('click', async () => runOnce(async () => {
    await resetScores(state.roomCode, state.room?.players || {});
    showToast('Sala reiniciada');
  }));
  document.getElementById('btn-close-room')?.addEventListener('click', handleCloseRoom);

  document.querySelectorAll('[data-adjust-player]').forEach((button) => {
    button.addEventListener('click', async () => runSafe(async () => {
      await adjustRoundPoints(state.roomCode, button.dataset.adjustPlayer, Number(button.dataset.delta));
    }));
  });
}

/* ── ROOM CONNECTION ── */

async function handleCreateRoom() {
  if (state.joining) return;
  const playerName = sanitizeName(document.getElementById('home-name').value);
  if (!playerName) return failName();
  state.joining = true;
  try {
    if (!(await connectAuth())) return;
    writeStorage('temazos.profile', { name: playerName });
    const { roomCode, playerId, moderatorToken } = await createRoom({
      playerName,
      ownerUid: state.authUser.uid,
      selectedMode: state.selectedMode,
      activeGenres: state.selectedGenres,
    });
    state.roomCode = roomCode;
    state.playerId = playerId;
    state.moderatorToken = moderatorToken;

    const myRooms = readStorage('temazos.myRooms', []);
    if (!myRooms.includes(roomCode)) {
      myRooms.push(roomCode);
      if (myRooms.length > 20) myRooms.shift();
      writeStorage('temazos.myRooms', myRooms);
    }

    connectToRoom(roomCode);
  } catch (err) {
    console.error(err);
    showToast(friendlyError(err, 'Error al crear sala'));
  } finally {
    state.joining = false;
  }
}

async function handleJoinRoom() {
  if (state.joining) return;
  const playerName = sanitizeName(document.getElementById('home-name').value);
  const roomCode = safeUpperRoom(document.getElementById('home-room-code').value);
  if (!playerName) return failName();
  if (!roomCode) return showToast('Pon un código de sala');
  state.joining = true;
  try {
    if (!(await connectAuth())) return;
    writeStorage('temazos.profile', { name: playerName });
    const { playerId, moderatorToken } = await joinRoom({ roomCode, authUid: state.authUser.uid, playerName });
    state.roomCode = roomCode;
    state.playerId = playerId;
    state.moderatorToken = moderatorToken;
    connectToRoom(roomCode);
  } catch (err) {
    console.error(err);
    // Si la sala del enlace ya no existe o está cerrada, se vuelve a la portada normal
    // para que la persona no se quede atascada en una invitación que no sirve.
    if (getRequestedRoomCode() && /Sala no encontrada|sala está cerrada/i.test(err?.message || '')) {
      history.replaceState({}, '', window.location.pathname);
      renderHomeView();
      loadMyRooms();
    }
    showToast(friendlyError(err, 'Error al unirse'));
  } finally {
    state.joining = false;
  }
}

// Sale de la sala actual y vuelve a la portada.
function exitRoom() {
  if (state.roomUnsub) { state.roomUnsub(); state.roomUnsub = null; }
  clearInterval(state.timerTick);
  clearTimeout(state.renderTimer);
  state.room = null;
  state.roomCode = null;
  state.playerId = null;
  state.moderatorToken = null;
  state.lobbyPinnedPhase = null;
  state.pendingRender = null;
  state.renderedPhase = null;
  hideSong();
  history.replaceState({}, '', window.location.pathname);
  renderHomeView();
  loadMyRooms();
}

const MAX_RESUBSCRIBES = 3;

function connectToRoom(roomCode, resubscribes = 0) {
  if (state.roomUnsub) state.roomUnsub();
  state.roomCode = roomCode;
  history.replaceState({}, '', roomShareUrl(roomCode));

  let presenceMarked = false;
  let lastRoomJson = '';
  let gotData = false;

  // Si Firebase corta la escucha (sesión caducada al volver de segundo plano),
  // se renueva la sesión y se vuelve a escuchar en vez de dejar la sala congelada.
  const handleSubscriptionError = async (error) => {
    console.error('Room subscription failed:', error);
    if (state.roomCode !== roomCode) return;
    const retriesUsed = gotData ? 0 : resubscribes;
    if (isPermissionDenied(error) && retriesUsed < MAX_RESUBSCRIBES) {
      try {
        await refreshAuth();
        if (state.roomCode === roomCode) connectToRoom(roomCode, retriesUsed + 1);
        return;
      } catch (refreshError) {
        console.error('Auth refresh failed:', refreshError);
      }
    }
    showToast(friendlyError(error, 'Se perdió la conexión con la sala'));
  };

  state.roomUnsub = subscribeRoom(roomCode, (room) => {
    gotData = true;
    // Sala cerrada o borrada por el moderador: todos vuelven a la portada.
    if (!room || room.meta?.closed) {
      forgetRoom(roomCode);
      showToast('La sala se ha cerrado. ¡Gracias por jugar!');
      exitRoom();
      return;
    }
    state.room = room;
    if (!state.playerId) {
      const saved = readStorage(`temazos.identity.${roomCode}`, null);
      state.playerId = saved?.playerId || null;
      state.moderatorToken = saved?.moderatorToken || null;
    }

    // Expulsado por el moderador: sale a la portada. Si se quedara, su móvil
    // volvería a escribir en la sala y aparecería un jugador fantasma sin nombre.
    if (state.playerId && presenceMarked && !room.players?.[state.playerId]) {
      cancelPresence(roomCode, state.playerId);
      showToast('El moderador te ha sacado de la sala');
      exitRoom();
      return;
    }

    if (state.playerId && !presenceMarked && room.players?.[state.playerId]) {
      presenceMarked = true;
      markPresence(roomCode, state.playerId);
    }

    const fingerprint = roomFingerprint(room, state.playerId);
    if (fingerprint === lastRoomJson) return;
    lastRoomJson = fingerprint;

    clearTimeout(state.renderTimer);
    const renderRoom = (waited = 0) => {
      if (state.roomCode !== roomCode || !state.room) return;
      if (userIsScrolling() && waited < MAX_RENDER_WAIT_MS) {
        state.renderTimer = setTimeout(() => renderRoom(waited + SCROLL_SETTLE_MS), SCROLL_SETTLE_MS);
        return;
      }
      const status = state.room?.meta?.status || 'lobby';
      const isGameActive = ['round_ready', 'round_timer_running', 'round_time_up', 'round_revealed', 'match_finished'].includes(status);

      if (state.currentView === 'config') return;

      const phaseKey = currentPhaseKey();
      if (state.lobbyPinnedPhase && state.lobbyPinnedPhase !== phaseKey) state.lobbyPinnedPhase = null;

      // Mientras el jugador escribe el año no se repinta nada (salvo que cambie la fase):
      // en iPhone, tocar la página con el teclado abierto hace que la pantalla se mueva sola.
      // Lo pendiente se pinta en cuanto suelta el campo.
      if (isTypingGuess() && state.renderedPhase === phaseKey) {
        state.pendingRender = renderRoom;
        return;
      }
      state.pendingRender = null;

      if (isGameActive && !state.lobbyPinnedPhase) {
        showGameView();
      } else {
        showLobbyView();
      }
    };
    state.renderTimer = setTimeout(renderRoom, 80);
  }, handleSubscriptionError);
}

function roomFingerprint(room, playerId) {
  const meta = room?.meta || {};
  const round = room?.currentRound || {};
  const players = room?.players || {};
  return JSON.stringify({
    s: meta.status, mo: meta.moderatorId, m: meta.mode, t: meta.targetScore, tb: meta.isTieBreak,
    cl: meta.closed, ag: meta.activeGenres, su: meta.superRounds,
    rn: round.roundNumber, sr: round.superRound, ph: round.phase, si: round.songId,
    st: round.songTitle, cy: round.correctYear,
    tr: round.timer?.running, te: round.timer?.endsAt,
    ma: round.answers?.[playerId], ak: Object.keys(round.answers || {}), rs: round.results,
    pl: Object.fromEntries(
      Object.entries(players).map(([id, p]) => [id, { n: p.name, sc: p.score, c: p.connected }])
    ),
  });
}

function watchTimer(room) {
  clearInterval(state.timerTick);
  const meta = room?.meta || {};
  const timer = room?.currentRound?.timer || {};
  state.remainingSeconds = computeRemainingSeconds(room);
  if (meta.status !== 'round_timer_running' || !timer.endsAt) return;
  state.timerTick = setInterval(() => {
    state.remainingSeconds = computeRemainingSeconds(state.room);
    const display = document.getElementById('timer-display');
    if (display) display.textContent = String(state.remainingSeconds);
    if (state.remainingSeconds <= 0) {
      clearInterval(state.timerTick);
      lockAnswerIfTimeUp();
      if (isModerator()) {
        forceTimeUp(state.roomCode, state.room).catch((error) => console.warn('forceTimeUp failed:', error?.message));
      }
    }
  }, 500);
}

async function handleSubmitGuess() {
  const input = document.getElementById('guess-input');
  const guessYear = Number(input?.value);
  if (isTimeUpLocally()) return showToast('Se acabó el tiempo');
  if (!Number.isInteger(guessYear) || guessYear < 1900 || guessYear > 2099) return showToast('Escribe un año entre 1900 y 2099');
  await runSafe(async () => {
    await submitGuess(state.roomCode, state.playerId, guessYear, state.room);
    // Cierra el teclado y deja que la pantalla se actualice con la respuesta.
    input.blur();
    showToast('Respuesta enviada');
  });
}

async function handleShareRoom() {
  const url = state.room?.meta?.shareUrl || roomShareUrl(state.roomCode);
  const shareData = { title: 'TEMAZOS ROOMS', text: `Únete a mi sala ${state.roomCode}`, url };
  try {
    if (navigator.share) {
      await navigator.share(shareData);
      return;
    }
  } catch {}
  await fallbackCopy(url);
}

async function handleCopyLink() {
  const url = state.room?.meta?.shareUrl || roomShareUrl(state.roomCode);
  await fallbackCopy(url);
}

async function fallbackCopy(url) {
  try {
    await navigator.clipboard.writeText(url);
    showToast('Link copiado');
    return;
  } catch {}
  window.prompt('Copia este enlace:', url);
}

function openSongLink() {
  const songUrl = (state.room?.currentRound?.songUrl || '').trim();
  if (!songUrl) return showToast('No hay canción cargada');
  if (!/^https?:\/\//i.test(songUrl)) return showToast('El enlace de la canción no es válido');
  const opened = window.open(songUrl, '_blank', 'noopener,noreferrer');
  if (!opened) {
    fallbackCopy(songUrl);
    showToast('El navegador bloqueó la apertura. Link copiado.');
  }
}

/* ── REPRODUCTOR DEL MODERADOR ── */

const SONG_STATUS_TEXT = {
  loading: 'Cargando la canción…',
  ready: 'Canción lista para sonar.',
  playing: 'Sonando.',
  paused: 'En pausa.',
  error: 'Esta canción no se puede poner aquí. Ábrela aparte.',
  link: 'El enlace de esta canción no es un vídeo de YouTube. Ábrela aparte.',
};

function bindSongDock() {
  document.getElementById('btn-dock-toggle')?.addEventListener('click', () => toggleSong());
  document.getElementById('btn-dock-back')?.addEventListener('click', () => seekSong(-15));
  document.getElementById('btn-dock-forward')?.addEventListener('click', () => seekSong(30));
  document.getElementById('btn-open-song')?.addEventListener('click', () => openSongLink());
  document.getElementById('btn-youtube-key')?.addEventListener('click', askYoutubeKey);
  onSongPlayerChange(paintSongDock);
}

// El moderador ve el reproductor mientras hay una ronda en marcha.
function syncSongDock() {
  const status = state.room?.meta?.status;
  const roundOn = ['round_ready', 'round_timer_running', 'round_time_up', 'round_revealed'].includes(status);
  const songUrl = roundOn && isModerator() ? (state.room?.currentRound?.songUrl || '') : '';
  const query = searchQueryFromUrl(songUrl);
  const videoId = videoIdFromUrl(songUrl) || (query && cachedVideoId(query));
  state.songQuery = videoId ? null : query;
  if (videoId) {
    showSong(videoId);
  } else if (songUrl) {
    showLinkOnly();
    // Enlace de búsqueda (listas hechas con IA): se busca el vídeo y, si aparece, se carga.
    if (query) {
      findVideoId(query).then((found) => {
        const stillSameSong = Boolean(state.roomCode) && state.room?.currentRound?.songUrl === songUrl;
        if (stillSameSong && found) syncSongDock();
        else if (stillSameSong) paintSongDock();
      });
    }
  } else {
    hideSong();
  }
  paintSongDock();
}

const SEARCH_FAILURE_TEXT = {
  'no-key': 'Para que tus canciones suenen aquí, añade tu clave de YouTube.',
  'bad-key': 'YouTube no ha aceptado la clave o se ha agotado el cupo de hoy. Abre la canción aparte.',
  'not-found': 'No encuentro esta canción en YouTube. Ábrela aparte.',
  network: 'Sin conexión con YouTube. Abre la canción aparte.',
};

function askYoutubeKey() {
  const key = prompt('Pega aquí tu clave de YouTube (se guarda solo en este móvil):', getYoutubeKey());
  if (key === null) return;
  setYoutubeKey(key);
  showToast(key.trim() ? 'Clave guardada' : 'Clave borrada');
  if (state.roomCode) syncSongDock();
}

function paintSongDock() {
  const status = songPlayerStatus();
  const dock = document.getElementById('song-dock');
  const toggle = document.getElementById('btn-dock-toggle');
  const text = document.getElementById('song-dock-status');
  if (!dock || !toggle || !text) return;
  dock.classList.toggle('has-error', status === 'error' || status === 'link');
  const failure = status === 'link' && state.songQuery ? searchFailure(state.songQuery) : null;
  text.textContent = (status === 'link' && state.songQuery
    ? (SEARCH_FAILURE_TEXT[failure] || 'Buscando la canción en YouTube…')
    : SONG_STATUS_TEXT[status]) || '';
  const keyButton = document.getElementById('btn-youtube-key');
  if (keyButton) keyButton.hidden = failure !== 'no-key' && failure !== 'bad-key';
  toggle.hidden = !canPlayHere();
  document.getElementById('song-dock-seek').hidden = !canPlayHere();
  toggle.textContent = status === 'playing' ? '⏸️ Pausar' : '▶️ Sonar';
  const startButton = document.getElementById('btn-start-timer');
  if (startButton) startButton.textContent = canPlayHere() ? '▶️ Canción y 35s' : '▶️ Iniciar 35s';
}

function bindPlayerManagementEvents() {
  document.querySelectorAll('[data-kick-player]').forEach((btn) => {
    btn.addEventListener('click', async () => runSafe(async () => {
      const playerId = btn.dataset.kickPlayer;
      const playerName = btn.dataset.playerName || 'este jugador';
      if (!confirm(`¿Expulsar a ${playerName} de la sala?`)) return;
      await removePlayer(state.roomCode, playerId);
      showToast(`${playerName} expulsado`);
    }));
  });

  document.querySelectorAll('[data-rename-player]').forEach((btn) => {
    btn.addEventListener('click', async () => runSafe(async () => {
      const playerId = btn.dataset.renamePlayer;
      const currentName = btn.dataset.currentName || '';
      const newName = sanitizeName(prompt('Nuevo nombre para el jugador:', currentName));
      if (!newName) return;
      await renamePlayer(state.roomCode, playerId, newName);
      showToast(`Nombre cambiado a ${newName}`);
    }));
  });
}

function isModerator() {
  const meta = state.room?.meta || {};
  return Boolean(state.playerId && meta.moderatorId === state.playerId);
}

function computeRemainingSeconds(room) {
  const timer = room?.currentRound?.timer || {};
  if (!timer.endsAt) return ROOM_TIMER_SECONDS;
  return clamp(Math.ceil((timer.endsAt - serverNow()) / 1000), 0, timer.duration || ROOM_TIMER_SECONDS);
}

function sanitizeName(name) {
  return String(name || '').trim().slice(0, 18);
}

function failName() {
  showToast('Escribe tu nombre primero');
  document.getElementById('home-name')?.focus();
}

function getRequestedRoomCode() {
  return safeUpperRoom(new URLSearchParams(window.location.search).get('room') || '');
}

function autoJoinFromUrl() {
  const code = getRequestedRoomCode();
  if (!code) return;
  const input = document.getElementById('home-room-code');
  if (input) input.value = code;

  const storedName = readStorage('temazos.profile', {}).name || '';
  if (storedName) {
    document.getElementById('home-name').value = storedName;
  }

  // Quien ya ha jugado en este móvil entra directo con su nombre, sin volver a escribirlo.
  // También cubre la recarga y cuando Safari cierra la pestaña a mitad de partida.
  const identity = readStorage(`temazos.identity.${code}`, null);
  const name = storedName || identity?.playerName || '';
  if (name) {
    document.getElementById('home-name').value = name;
    handleJoinRoom();
  }
}

function clearGuessInput() {
  const input = document.getElementById('guess-input');
  if (input) input.value = '';
}

// Como runSafe, pero ignora los toques repetidos mientras la acción anterior sigue en marcha.
async function runOnce(fn) {
  if (state.busy) return;
  state.busy = true;
  try {
    await runSafe(fn);
  } finally {
    state.busy = false;
  }
}

// El tiempo se acabó en este móvil pero el moderador aún no lo ha cerrado
// (por ejemplo, tiene el móvil en segundo plano): se bloquea la respuesta aquí.
function isTimeUpLocally() {
  return state.room?.meta?.status === 'round_timer_running' && computeRemainingSeconds(state.room) <= 0;
}

function lockAnswerIfTimeUp() {
  if (!isTimeUpLocally()) return;
  const input = document.getElementById('guess-input');
  const button = document.getElementById('btn-submit-guess');
  const hint = document.getElementById('timer-hint');
  if (input) { input.disabled = true; input.blur(); }
  if (button) button.disabled = true;
  if (hint) hint.textContent = 'Tiempo agotado. Esperando al moderador.';
}

async function runSafe(fn) {
  try {
    await fn();
  } catch (error) {
    console.error(error);
    showToast(friendlyError(error));
  }
}

function bindVisibilityLeave() {
  // iPhone no lanza beforeunload; pagehide sí.
  const leave = () => {
    if (state.roomCode && state.playerId && state.room?.players?.[state.playerId]) leaveRoom(state.roomCode, state.playerId);
  };
  window.addEventListener('beforeunload', leave);
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.roomCode && state.playerId && state.room?.players?.[state.playerId]) {
      markPresence(state.roomCode, state.playerId);
    }
  });
}

boot().catch((error) => {
  console.error(error);
  setAuthPill('Error');
  showToast('No se pudo iniciar el juego. Recarga la página.');
});