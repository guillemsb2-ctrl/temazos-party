import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth,
  signInAnonymously,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getDatabase,
  ref,
  onValue,
  set as fbSet,
  update as fbUpdate,
  get as fbGet,
  remove as fbRemove,
  runTransaction,
  serverTimestamp,
  onDisconnect,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

const firebaseConfig = {
  apiKey: 'AIzaSyAjyC8KjjU_dyaQJ1quIOqwgkUL0AC-L8Y',
  authDomain: 'temazos-party.firebaseapp.com',
  databaseURL: 'https://temazos-party-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'temazos-party',
  storageBucket: 'temazos-party.firebasestorage.app',
  messagingSenderId: '358194276272',
  appId: '1:358194276272:web:0a56dfd16681e3ca2d9875',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

const AUTH_TIMEOUT_MS = 12000;

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Devuelve el usuario anónimo, reutilizando la sesión guardada si existe.
export async function ensureAnonymousAuth() {
  if (auth.currentUser) return auth.currentUser;
  return withTimeout((async () => {
    await auth.authStateReady();
    if (auth.currentUser) return auth.currentUser;
    const credential = await signInAnonymously(auth);
    return credential.user;
  })(), AUTH_TIMEOUT_MS, 'auth/timeout');
}

// Pide un token nuevo. Sirve cuando el móvil vuelve de segundo plano con la sesión caducada.
export async function refreshAuth() {
  const user = await ensureAnonymousAuth();
  await withTimeout(user.getIdToken(true), AUTH_TIMEOUT_MS, 'auth/timeout');
  return user;
}

export function isPermissionDenied(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /permission[_ ]denied/i.test(text);
}

// Si Firebase rechaza una operación por permisos, renueva la sesión y la repite una vez.
function withAuthRetry(operation) {
  return async (...args) => {
    try {
      return await operation(...args);
    } catch (error) {
      if (!isPermissionDenied(error)) throw error;
      await refreshAuth();
      return await operation(...args);
    }
  };
}

const set = withAuthRetry(fbSet);
const update = withAuthRetry(fbUpdate);
const get = withAuthRetry(fbGet);
const remove = withAuthRetry(fbRemove);

// Diferencia entre el reloj de este dispositivo y el de Firebase, para que la cuenta
// atrás sea la misma en todos los móviles aunque tengan la hora distinta.
let serverTimeOffset = 0;
onValue(ref(db, '.info/serverTimeOffset'), (snap) => {
  serverTimeOffset = Number(snap.val()) || 0;
});

export function serverNow() {
  return Date.now() + serverTimeOffset;
}

// Avisa cada vez que se recupera la conexión con Firebase (por ejemplo al volver de segundo plano).
const reconnectListeners = new Set();
onValue(ref(db, '.info/connected'), (snap) => {
  if (snap.val() === true) reconnectListeners.forEach((listener) => listener());
});

export function onReconnect(listener) {
  reconnectListeners.add(listener);
  return () => reconnectListeners.delete(listener);
}

export { auth, db, ref, onValue, set, update, get, remove, runTransaction, serverTimestamp, onDisconnect };
