import { GENRE_META } from './songs-data.js';
import { escapeHtml, chipButton, segmentButton } from './dom.js';
import { MODES, SUPER_ROUND_EVERY, SUPER_ROUND_POINTS, superRoundsEnabled, statusLabel, sortPlayers, roomShareUrl } from './utils.js';

export function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.remove('show'), 2200);
}

export function renderHome({ selectedMode, selectedGenres, lastRoom, inviteRoomCode, myRooms }) {
  const view = document.getElementById('main-view');
  const tpl = document.getElementById('home-template');
  view.innerHTML = '';
  view.appendChild(tpl.content.cloneNode(true));

  // Con un enlace de invitación solo se ve la sala a la que te invitan (ver `.invite-mode` en styles.css).
  view.classList.toggle('invite-mode', Boolean(inviteRoomCode));

  if (inviteRoomCode) {
    const banner = document.getElementById('invite-banner');
    banner.style.display = '';
    document.getElementById('invite-room-code').textContent = inviteRoomCode;
  }

  const modePicker = document.getElementById('mode-picker');
  Object.values(MODES).forEach((mode) => {
    modePicker.appendChild(segmentButton({ text: `${mode.label} · ${mode.targetScore}`, active: mode.key === selectedMode, attrs: { 'data-mode': mode.key } }));
  });

  const genrePicker = document.getElementById('genre-picker');
  Object.values(GENRE_META).forEach((genre) => {
    genrePicker.appendChild(chipButton({ text: `${genre.emoji} ${genre.label}`, active: selectedGenres.includes(genre.key), attrs: { 'data-genre': genre.key, 'data-key': genre.key } }));
  });

  const quick = document.getElementById('quick-room-slot');
  if (lastRoom?.roomCode) {
    quick.innerHTML = `<div class="quick-room">Última sala: <strong>${escapeHtml(lastRoom.roomCode)}</strong> · ${escapeHtml(lastRoom.playerName || '')}<br><button class="btn secondary" id="btn-last-room" style="margin-top:10px">Rellenar última sala</button></div>`;
  }

  renderMyRooms(myRooms || []);
}

export function renderMyRooms(myRooms = []) {
  const section = document.getElementById('my-rooms-section');
  const list = document.getElementById('my-rooms-list');
  if (!section || !list) return;
  if (!myRooms.length) {
    section.style.display = 'none';
    return;
  }
  section.style.display = '';
  list.innerHTML = '';
  myRooms.forEach((room) => {
    const playerArr = Object.values(room.players || {});
    const connectedCount = playerArr.filter((p) => p.connected).length;
    const code = escapeHtml(room.meta?.roomCode || '');
    const row = document.createElement('div');
    row.className = 'my-room-row';
    row.innerHTML = `
      <strong class="my-room-code">${code || '----'}</strong>
      <span class="my-room-players">${connDot(connectedCount > 0)}${connectedCount}/${playerArr.length} · ${escapeHtml(statusLabel(room.meta?.status || 'lobby'))}</span>
      <button class="btn secondary my-room-enter" data-room-code="${code}">Entrar</button>
    `;
    list.appendChild(row);
  });
}

/* ── SALA DE ESPERA ── */

export function renderLobby({ room, currentPlayerId, isModerator }) {
  const view = document.getElementById('main-view');
  const meta = room.meta || {};
  const sortedPlayers = sortPlayers(room.players || {});
  const activeGenres = meta.activeGenres || ['pop'];
  const shareUrl = meta.shareUrl || roomShareUrl(meta.roomCode || '');
  const midGame = ['round_ready', 'round_timer_running', 'round_time_up', 'round_revealed'].includes(meta.status);
  const genreChips = activeGenres.map((key) => {
    const g = GENRE_META[key];
    return g ? `<span class="chip active" data-key="${escapeHtml(key)}">${escapeHtml(g.emoji)} ${escapeHtml(g.label)}</span>` : '';
  }).join('');

  view.innerHTML = `
    <section class="card room-summary">
      <div class="room-head">
        <div class="room-head-main">
          <span class="eyebrow">sala</span>
          <strong class="room-code-value">${escapeHtml(meta.roomCode || '----')}</strong>
          <p class="muted-text">${escapeHtml(MODES[meta.mode]?.label || 'Bala')} · gana quien llegue a ${String(meta.targetScore || '-')} puntos${superRoundsEnabled(meta) ? ` · super ronda cada ${SUPER_ROUND_EVERY}` : ''}</p>
          <div class="share-buttons">
            <button class="btn secondary small" id="btn-share-room">Invitar</button>
            <button class="btn secondary small" id="btn-copy-link">Copiar link</button>
          </div>
        </div>
        <div id="qr-box" class="qr-box"></div>
      </div>
    </section>

    ${isModerator ? `
    <section class="card moderator-card lobby-mod-card">
      ${midGame
        ? '<button class="btn primary wide" id="btn-resume-match">▶️ Volver a la partida</button>'
        : '<button class="btn primary wide" id="btn-start-match">🎮 Iniciar partida</button>'}
    </section>
    ` : `
    <section class="card waiting-card">
      <h3>Esperando al moderador…</h3>
      <p class="helper-line">La partida empieza cuando el moderador pulse iniciar.</p>
    </section>
    `}

    ${playersCard(sortedPlayers)}

    ${isModerator ? `
    <section class="card">
      <span class="eyebrow">tipo de partida</span>
      <div class="segmented top-gap-sm" id="lobby-mode-picker"></div>
      <button class="chip top-gap-sm${superRoundsEnabled(meta) ? ' active' : ''}" id="btn-toggle-super" aria-pressed="${superRoundsEnabled(meta)}">⭐ Super ronda cada ${SUPER_ROUND_EVERY} (acertar vale ${SUPER_ROUND_POINTS}): ${superRoundsEnabled(meta) ? 'sí' : 'no'}</button>
      <div class="chip-wrap lobby-genres-display top-gap-sm">${genreChips}</div>
      <div class="button-grid top-gap-sm">
        <button class="btn secondary small" id="btn-go-config">⚙️ Listas y canciones</button>
        <button class="btn secondary small" id="btn-reset-match">🔄 Puntos a cero</button>
        <button class="btn danger small" id="btn-close-room">🚪 Terminar y cerrar sala</button>
      </div>
    </section>
    ` : `
    <section class="card">
      <span class="eyebrow">listas de esta sala</span>
      <div class="chip-wrap lobby-genres-display top-gap-sm">${genreChips}</div>
    </section>
    `}
  `;

  const lobbyModePicker = view.querySelector('#lobby-mode-picker');
  if (lobbyModePicker) {
    Object.values(MODES).forEach((mode) => {
      lobbyModePicker.appendChild(segmentButton({
        text: `${mode.label} · ${mode.targetScore}`,
        active: mode.key === (meta.mode || 'bala'),
        attrs: { 'data-lobby-mode': mode.key },
      }));
    });
  }

  renderPlayersList(view.querySelector('#players-list'), sortedPlayers, currentPlayerId, null, isModerator);

  const qrBox = view.querySelector('#qr-box');
  if (typeof QRCode !== 'undefined' && qrBox) {
    qrBox.innerHTML = '';
    new QRCode(qrBox, { text: shareUrl, width: 96, height: 96 });
  }
}

/* ── PARTIDA ── */

// El panel "Más opciones" del moderador se queda como estaba al repintar.
let modMoreOpen = false;

// `target` permite pintar la vista fuera de pantalla para actualizarla sin quitar el teclado.
export function renderGame({ room, currentPlayerId, isModerator, remainingSeconds, target = null }) {
  const view = target || document.getElementById('main-view');
  const meta = room.meta || {};
  const round = room.currentRound || {};
  const players = room.players || {};
  const me = players[currentPlayerId];
  const sortedPlayers = sortPlayers(players);
  const status = meta.status;
  const myAnswer = round.answers?.[currentPlayerId];
  const canAnswer = Boolean(me) && ['round_ready', 'round_timer_running'].includes(status) && !myAnswer?.locked;
  const revealed = ['round_revealed', 'match_finished'].includes(status) && Boolean(round.songTitle);

  view.innerHTML = `
    <div class="game-strip">
      <strong class="game-code">${escapeHtml(meta.roomCode || '')}</strong>
      <span>Ronda ${round.roundNumber || 0}</span>
      <span>Meta ${String(meta.targetScore || '-')} pts</span>
      ${meta.isTieBreak ? '<span class="tie-tag">Desempate</span>' : ''}
    </div>
    ${round.superRound && status !== 'match_finished' ? `<div class="super-banner" id="super-banner">⭐ SUPER RONDA ⭐<span>Acertar el año exacto vale ${SUPER_ROUND_POINTS} puntos</span></div>` : ''}

    <div id="winner-slot"></div>

    <section class="card round-card${revealed ? ' is-revealed' : ''}${round.superRound ? ' is-super' : ''}">
      ${revealed ? revealBlock(round, currentPlayerId, Boolean(me)) : `
        <div class="round-top">
          <div class="timer-ring"><span id="timer-display">${remainingSeconds}</span></div>
          <div class="round-info">
            <span class="eyebrow">¿de qué año es?</span>
            <h3 id="round-title-display">${round.songTitle ? escapeHtml(round.songTitle) : 'Esperando canción'}</h3>
            <p id="timer-hint">${escapeHtml(timerHint(status))}</p>
          </div>
        </div>
        ${canAnswer ? `
        <div class="answer-box">
          <input id="guess-input" type="number" inputmode="numeric" min="1900" max="2099" placeholder="Año" />
          <button class="btn primary" id="btn-submit-guess">Enviar</button>
        </div>` : ''}
        <div class="answer-status${myAnswer?.locked ? ' sent' : ''}" id="answer-status">${myAnswer?.locked
          ? `Tu respuesta: <strong>${Number(myAnswer.guessYear)}</strong> ✓`
          : escapeHtml(answerHint(status, me, round))}</div>
        ${round.songUrl && !isModerator ? '<button class="link-btn" id="btn-open-song-player">🎵 Escuchar la canción en mi móvil</button>' : ''}
      `}
    </section>

    <section id="moderator-panel-slot"></section>

    ${playersCard(sortedPlayers)}

    <section id="adjust-slot"></section>

    ${isModerator ? '' : '<div class="game-foot"><button class="link-btn" id="btn-back-lobby">Ver la sala y el código para invitar</button></div>'}
  `;

  document.getElementById('phase-pill').textContent = statusLabel(status, meta.isTieBreak).toUpperCase();

  renderPlayersList(view.querySelector('#players-list'), sortedPlayers, currentPlayerId, round, false, status);

  if (isModerator) {
    renderModeratorPanel(view.querySelector('#moderator-panel-slot'), { room });
    renderAdjustments(view.querySelector('#adjust-slot'), { room });
  }

  if (status === 'match_finished') {
    const winner = sortedPlayers[0];
    view.querySelector('#winner-slot').innerHTML = `
      <section class="card winner-card">
        <div class="winner-glow"></div>
        <span class="eyebrow gold">ha ganado</span>
        <h2 class="winner-name">${escapeHtml(winner?.name || 'Ganador')}</h2>
        <p>${escapeHtml(meta.isTieBreak ? 'Ganó tras el desempate final.' : `Con ${winner?.score || 0} puntos.`)}</p>
      </section>
    `;
  }
}

function revealBlock(round, currentPlayerId, isPlayer) {
  const result = round.results?.[currentPlayerId];
  const guess = result?.guessYear ?? round.answers?.[currentPlayerId]?.guessYear ?? null;
  const points = result?.finalPoints || 0;
  const mine = !isPlayer ? '' : `
    <div class="my-result ${points > 0 ? 'good' : 'bad'}">
      ${guess === null ? 'No respondiste' : `Tú dijiste <strong>${Number(guess)}</strong>`} · <strong>${signed(points)}</strong> ${Math.abs(points) === 1 ? 'punto' : 'puntos'}
    </div>`;
  return `
    <div class="reveal-box" id="round-reveal-box">
      <span class="eyebrow gold">${round.superRound ? '⭐ super ronda · ' : ''}la respuesta era</span>
      <div class="song-year">${escapeHtml(String(round.correctYear ?? ''))}</div>
      <div class="song-title">${escapeHtml(round.songTitle)}</div>
      ${mine}
    </div>`;
}

function playersCard(sortedPlayers) {
  const total = sortedPlayers.length;
  const connected = sortedPlayers.filter((p) => p.connected).length;
  return `
    <section class="card players-card">
      <div class="players-head">
        <h3>Clasificación</h3>
        <span class="players-count-line">${connDot(connected > 0)}${connected} de ${total} conectado${total !== 1 ? 's' : ''}</span>
      </div>
      <div id="players-list"></div>
    </section>`;
}

/* ── PANEL DEL MODERADOR (solo en partida) ── */

// Un botón grande con el siguiente paso; el resto queda en "Más opciones".
function renderModeratorPanel(container, { room }) {
  const meta = room.meta || {};
  const round = room.currentRound || {};
  const status = meta.status;

  const buttons = {
    'btn-start-timer': { text: '▶️ Iniciar 35s', cls: 'primary', disabled: status !== 'round_ready' || !round.songId },
    'btn-reveal-round': { text: '🎯 Revelar el año', cls: 'gold', disabled: !['round_ready', 'round_timer_running', 'round_time_up'].includes(status) || !round.songId },
    'btn-next-round': { text: '⏭️ Siguiente canción', cls: 'green', disabled: status !== 'round_revealed' },
    'btn-new-round': { text: 'Cambiar canción', cls: 'secondary', disabled: !['round_ready', 'lobby', 'round_revealed'].includes(status) },
    'btn-reset-match': { text: status === 'match_finished' ? '🎮 Jugar otra partida' : 'Nueva partida', cls: status === 'match_finished' ? 'primary' : 'secondary', disabled: false },
    'btn-back-lobby-mod': { text: 'Ver la sala', cls: 'secondary', disabled: false },
    'btn-close-room': { text: 'Terminar y cerrar sala', cls: 'danger', disabled: false },
  };
  const primaryByStatus = {
    round_ready: ['btn-start-timer'],
    round_timer_running: ['btn-reveal-round'],
    round_time_up: ['btn-reveal-round'],
    round_revealed: ['btn-next-round'],
    match_finished: ['btn-reset-match', 'btn-close-room'],
  };
  const primary = primaryByStatus[status] || ['btn-new-round'];
  const button = (id, extra = '') => {
    const b = buttons[id];
    return `<button class="btn ${b.cls} ${extra}" id="${id}"${b.disabled ? ' disabled' : ''}>${b.text}</button>`;
  };
  container.innerHTML = `
    <section class="card moderator-card compact-mod">
      <span class="eyebrow neon">moderador</span>
      <div class="mod-primary">${primary.map((id) => button(id, 'wide')).join('')}</div>
      <details class="mod-more" id="mod-more"${modMoreOpen ? ' open' : ''}>
        <summary>Más opciones</summary>
        <div class="button-grid top-gap-sm">
          ${Object.keys(buttons).filter((id) => !primary.includes(id)).map((id) => button(id, 'small')).join('')}
        </div>
      </details>
    </section>
  `;
  container.querySelector('#mod-more').addEventListener('toggle', (event) => { modMoreOpen = event.target.open; });
}

// Corrección manual de los puntos de la ronda: al final de la pantalla, debajo de la clasificación.
function renderAdjustments(container, { room }) {
  const results = room.currentRound?.results || {};
  const players = room.players || {};
  const rows = Object.entries(results).map(([playerId, result]) => `
    <div class="adjust-row">
      <span class="adjust-name">${escapeHtml(players[playerId]?.name || 'Jugador')}</span>
      <span class="helper-line">${signed(result.finalPoints || 0)}</span>
      <div class="adjust-controls">
        <button class="adjust-btn" data-adjust-player="${escapeHtml(playerId)}" data-delta="-1">-1</button>
        <button class="adjust-btn" data-adjust-player="${escapeHtml(playerId)}" data-delta="1">+1</button>
      </div>
    </div>`).join('');
  if (!rows) return;
  container.innerHTML = `
    <section class="card adjust-card">
      <span class="eyebrow neon">moderador · corregir puntos de la ronda</span>
      <div id="adjustments-list">${rows}</div>
    </section>`;
}

/* ── AYUDAS COMUNES ── */

// Sustituye el contenido de `oldParent` por el de `newParent` sin tocar `keepNode`
// (el campo donde el jugador está escribiendo), para que el móvil no cierre el teclado.
export function patchKeeping(oldParent, newParent, keepNode, newKeepNode) {
  const oldKeep = [...oldParent.children].find((child) => child.contains(keepNode));
  const newKeep = [...newParent.children].find((child) => child.contains(newKeepNode));
  if (!oldKeep || !newKeep) return false;
  [...oldParent.childNodes].forEach((child) => { if (child !== oldKeep) child.remove(); });
  let beforeKeep = true;
  [...newParent.childNodes].forEach((child) => {
    if (child === newKeep) { beforeKeep = false; return; }
    if (beforeKeep) oldParent.insertBefore(child, oldKeep);
    else oldParent.appendChild(child);
  });
  if (oldKeep === keepNode) return true;
  oldKeep.className = newKeep.className;
  return patchKeeping(oldKeep, newKeep, keepNode, newKeepNode);
}

function connDot(on) {
  return `<span class="connected-dot${on ? '' : ' off'}"></span>`;
}

// Una línea por jugador: puesto, conectado o no, nombre, lo que ha hecho en la ronda y puntos.
function renderPlayersList(container, sortedPlayers, currentPlayerId, round, showModActions, gameStatus) {
  if (!container) return;
  if (!sortedPlayers.length) {
    container.innerHTML = '<p class="muted-text">Aún no hay jugadores. Comparte el enlace para que se unan.</p>';
    return;
  }
  container.innerHTML = '';
  const isAnsweringPhase = ['round_ready', 'round_timer_running', 'round_time_up'].includes(gameStatus);
  sortedPlayers.forEach((player, index) => {
    const roundResult = round?.results?.[player.id];
    const hasAnswered = isAnsweringPhase && !!round?.answers?.[player.id];
    const canManage = showModActions && !player.isModerator && player.id !== currentPlayerId;
    let extra = '';
    if (roundResult) {
      const points = roundResult.finalPoints || 0;
      extra = `<span class="round-extra ${points > 0 ? 'good' : ''}">${roundResult.guessYear ?? '—'} <b>${signed(points)}</b></span>`;
    } else if (hasAnswered) {
      extra = '<span class="answered-badge" title="Ya ha respondido">✓</span>';
    }
    const row = document.createElement('div');
    row.className = `player-row${player.id === currentPlayerId ? ' is-me' : ''}${!player.connected ? ' disconnected' : ''}`;
    row.innerHTML = `
      <span class="rank-badge${index === 0 && (player.score || 0) > 0 ? ' rank-first' : ''}">${index + 1}</span>
      ${connDot(player.connected)}
      <span class="player-name">${escapeHtml(player.name || 'Jugador')}</span>
      ${player.isModerator ? '<span class="moderator-badge" title="Moderador">👑</span>' : ''}
      ${player.id === currentPlayerId ? '<span class="you-badge">TÚ</span>' : ''}
      ${player.connected ? '' : '<span class="disconnected-text">sin conexión</span>'}
      <span class="row-spacer"></span>
      ${extra}
      ${canManage ? `
        <button class="player-action-btn rename-btn" data-rename-player="${escapeHtml(player.id)}" data-current-name="${escapeHtml(player.name || '')}" title="Cambiar nombre">✏️</button>
        <button class="player-action-btn kick-btn" data-kick-player="${escapeHtml(player.id)}" data-player-name="${escapeHtml(player.name || '')}" title="Expulsar jugador">🗑️</button>
      ` : ''}
      <span class="score-box">${player.score || 0}</span>
    `;
    container.appendChild(row);
  });
}

export function setAuthPill(text) {
  document.getElementById('auth-pill').textContent = text;
}

function timerHint(status) {
  if (status === 'round_timer_running') return 'Cuenta atrás en marcha.';
  if (status === 'round_time_up') return 'Tiempo agotado.';
  return 'Aún no corre el tiempo.';
}

function answerHint(status, me, round) {
  if (!me) return 'Estás mirando: no has entrado como jugador.';
  if (!round.songId) return 'Esperando a que el moderador ponga una canción.';
  if (status === 'round_time_up') return 'No respondiste a tiempo. Esperando la respuesta.';
  return 'Escribe el año y pulsa enviar.';
}

function signed(value) {
  if (value > 0) return `+${value}`;
  return String(value);
}

