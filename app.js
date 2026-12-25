import { ensureAnonymousAuth, refreshAuth, isPermissionDenied, serverNow, onReconnect, db, ref, get, update } from './firebase-client.js';
import { renderHome, renderMyRooms, renderLobby, renderGame, patchKeeping, showToast, setAuthPill } from './ui.js';
import { renderConfigView } from './config-view.js';
import { GENRE_META } from './songs-data.js';
import { MODES, safeUpperRoom, readStorage, writeStorage, roomShareUrl, clamp, friendlyError } from './utils.js';
import { createRoom, joinRoom, subscribeRoom, markPresence, cancelPresence, leaveRoom, updateRoomSettings, resetScores, closeRoom, destroyRoom, removePlayer, renamePlayer } from './room-service.js';
import { startMatch, createNextRound, startTimer, submitGuess, revealRound, nextRoundStep, adjustRoundPoints, forceTimeUp } from './game-service.js';
import { loadSavedPlaylists, parsePlaylistText, renderPlaylistEditor } from './playlist-editor.js';
import { renderPromptBuilder } from './prompt-builder.js';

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
  remainingSeconds: 35,
  currentView: null,
  joining: false,
  authPromise: null,
  busy: false,
  lobbyPinnedPhase: null,
  renderTimer: null,
};

const AUTH_ATTEMPTS = 3;

async function boot() {
  bindVisibilityLeave();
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
  view.style.minHeight = sameView ? `${view.offsetHeight}px` : '';
  state.currentView = viewName;
  render();
  view.style.minHeight = '';
  window.scrollTo(0, sameView ? scrollY : 0);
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

  const homePromptBuilder = document.getElementById('home-prompt-builder');
  if (homePromptBuilder) {
    renderPromptBuilder(homePromptBuilder, { genres: GENRE_META });
  }

  loadMyRooms();
}

async function loadMyRooms() {
  const myRoomCodes = readStorage('temazos.myRooms', []);
  if (!myRoomCodes.length || !state.authUser) return;

  const results = await Promise.allSettled(
    myRoomCodes.slice(-10).map(async (code) => {
      const snap = await get(ref(db, `rooms/${code}`));
      return snap.exists() ? snap.val() : null;
    })
  );
  const myRooms = results
    .filter((r) => r.status === 'fulfilled' && r.value)
    .map((r) => r.value);

  if (state.currentView !== 'home') return;
  renderMyRooms(myRooms);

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

  document.querySelectorAll('[data-delete-room]').forEach((btn) => {
    btn.addEventListener('click', async () => runSafe(async () => {
      const code = btn.dataset.deleteRoom;
      if (!code) return;
      if (!confirm('¿Seguro que quieres borrar esta sala? Esta acción no se puede deshacer.')) return;
      const outcome = await destroyRoom(code);
      const myRoomCodes = readStorage('temazos.myRooms', []);
      writeStorage('temazos.myRooms', myRoomCodes.filter((c) => c !== code));
      showToast(outcome === 'deleted' ? 'Sala borrada' : 'Sala cerrada y quitada de tu lista');
      btn.closest('.my-room-row')?.remove();
      if (!document.querySelector('.my-room-row')) renderMyRooms([]);
    }));
  });
}

/* ── VIEW: LOBBY ── */

function showLobbyView() {
  if (!state.room) return;
  renderView('lobby', () => {
    document.getElementById('phase-pill').textContent = 'LOBBY';
    renderLobby({
      room: state.room,
      currentPlayerId: state.playerId,
      isModerator: isModerator(),
    });
    bindLobbyEvents();
  });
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
    showToast('Sala reiniciada');
  }));

  document.getElementById('btn-close-room')?.addEventListener('click', async () => runSafe(async () => {
    await closeRoom(state.roomCode);
    showToast('Sala cerrada');
  }));

  document.getElementById('btn-destroy-room')?.addEventListener('click', async () => runSafe(async () => {
    if (!confirm('¿Seguro que quieres borrar esta sala? Esta acción no se puede deshacer.')) return;
    const code = state.roomCode;
    const outcome = await destroyRoom(code);
    const myRoomCodes = readStorage('temazos.myRooms', []);
    writeStorage('temazos.myRooms', myRoomCodes.filter((c) => c !== code));
    exitRoom();
    showToast(outcome === 'deleted' ? 'Sala borrada' : 'Sala cerrada y quitada de tu lista');
  }));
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

function importSongKey(genreKey, url) {
  // Java-style hash (prime 31) for deterministic, collision-resistant keys
  let h = 0;
  for (let i = 0; i < url.length; i++) {
    h = Math.imul(31, h) + url.charCodeAt(i) | 0;
  }
  return `import_${genreKey}_${(h >>> 0).toString(36)}`;
}

async function syncPlaylistsToRoom(roomCode) {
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

/* ── VIEW: GAME ── */

function showGameView() {
  if (!state.room) return;
  renderView('game', paintGameView);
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
    state.lobbyPinnedPhase = `${state.room?.meta?.status || 'lobby'}:${state.room?.currentRound?.roundNumber || 0}`;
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
  document.getElementById('btn-open-song')?.addEventListener('click', () => openSongLink());
  document.getElementById('btn-start-timer')?.addEventListener('click', async () => runOnce(async () => {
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
  document.getElementById('btn-close-room')?.addEventListener('click', async () => runSafe(async () => {
    await closeRoom(state.roomCode);
    showToast('Sala cerrada');
  }));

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
    if (!room) {
      showToast('La sala ya no existe');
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
    state.renderTimer = setTimeout(() => {
      if (state.roomCode !== roomCode || !state.room) return;
      const status = room?.meta?.status || 'lobby';
      const isGameActive = ['round_ready', 'round_timer_running', 'round_time_up', 'round_revealed', 'match_finished'].includes(status);

      if (state.currentView === 'config') {
        return;
      }

      const phaseKey = `${status}:${room?.currentRound?.roundNumber || 0}`;
      if (state.lobbyPinnedPhase && state.lobbyPinnedPhase !== phaseKey) state.lobbyPinnedPhase = null;

      if (isGameActive && !state.lobbyPinnedPhase) {
        showGameView();
      } else {
        showLobbyView();
      }
    }, 80);
  }, handleSubscriptionError);
}

function roomFingerprint(room, playerId) {
  const meta = room?.meta || {};
  const round = room?.currentRound || {};
  const players = room?.players || {};
  return JSON.stringify({
    s: meta.status, m: meta.mode, t: meta.targetScore, tb: meta.isTieBreak,
    cl: meta.closed, ag: meta.activeGenres,
    rn: round.roundNumber, ph: round.phase, si: round.songId,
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
  const opened = window.open(songUrl, '_blank', 'noopener,noreferrer');
  if (!opened) {
    fallbackCopy(songUrl);
    showToast('El navegador bloqueó la apertura. Link copiado.');
  }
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
  if (!timer.endsAt) return 35;
  return clamp(Math.ceil((timer.endsAt - serverNow()) / 1000), 0, timer.duration || 35);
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

  // Si este móvil ya estaba dentro de la sala (recarga, o Safari cerró la pestaña al
  // ir a escuchar la canción), vuelve a entrar solo en vez de dejarlo en la portada.
  const identity = readStorage(`temazos.identity.${code}`, null);
  const name = storedName || identity?.playerName || '';
  if (identity?.playerId && name) {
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