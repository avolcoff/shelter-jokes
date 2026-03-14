/* =====================================================
   בדיחות מקלט – app.js
   Main application logic
   ===================================================== */

'use strict';

// ── State ──────────────────────────────────────────────
let p2p = null; // P2PSyncManager instance (created on demand)

const state = {
  user: {
    deviceId:      null,
    nickname:      null,
    shelter:       null,   // display name
    shelterKey:    null,   // normalised key used in queries
    city:          null,
    country:       null,
  },
  db:              null,   // Firestore instance (null = Firebase not configured)
  useFirebase:     false,
  isOnline:        navigator.onLine,
  feedListener:    null,   // active Firestore onSnapshot unsubscribe fn
  currentTab:      'feed',
  currentScope:    'shelter',
  myVotes:         new Set(),
  localJokes:      [],     // in-memory cache (also backed by localStorage)
};

// ── Hebrew strings ─────────────────────────────────────
const T = {
  jokeSaved:       '✅ הבדיחה פורסמה!',
  jokeOffline:     '📵 הבדיחה נשמרה – תעלה כשיחזור האינטרנט',
  votedUp:         '❤️ הצבעת!',
  votedDown:       '💔 הסרת הצבעה',
  setupDone:       '✅ הוגדרת בהצלחה!',
  settingsSaved:   '✅ ההגדרות נשמרו',
  locationLoading: '📡 מזהה מיקום...',
  locationOk:      (c) => `📍 זוהה: ${c}`,
  locationFail:    'לא ניתן לזהות מיקום. הזן ידנית.',
  now:             'עכשיו',
  minutesAgo:      (n) => `לפני ${n} דק׳`,
  hoursAgo:        (n) => `לפני ${n} שע׳`,
  daysAgo:         (n) => `לפני ${n} ימים`,
};

// ══════════════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', initApp);

function initApp() {
  // Register service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('service-worker.js')
      .then(() => console.log('[SW] registered'))
      .catch((e) => console.warn('[SW] registration failed', e));
  }

  // Try to initialise Firebase (may be unconfigured – that's OK)
  initFirebase();

  // Stable device ID
  state.user.deviceId = getOrCreateDeviceId();

  // Restore votes from localStorage
  restoreVotes();

  // Restore any offline jokes from localStorage so they survive page reload
  restoreLocalJokes();

  // Show setup or jump straight to app
  const saved = loadUser();
  if (saved && saved.nickname && saved.city) {
    Object.assign(state.user, saved);
    showApp();
  } else {
    showSetup();
  }

  // Network listeners
  window.addEventListener('online',  handleOnline);
  window.addEventListener('offline', handleOffline);
  updateOnlineBanner();
}

// ── Firebase init ──────────────────────────────────────
function initFirebase() {
  try {
    if (
      typeof firebaseConfig === 'undefined' ||
      firebaseConfig.projectId === 'YOUR_PROJECT_ID' ||
      !firebaseConfig.projectId
    ) {
      console.info('[Firebase] Not configured – running in local-only mode.');
      return;
    }
    const app = firebase.initializeApp(firebaseConfig);
    const db  = firebase.firestore();

    // Enable IndexedDB persistence so all reads / queued writes survive offline
    db.enablePersistence({ synchronizeTabs: true })
      .catch((err) => {
        if (err.code === 'failed-precondition') {
          // Multiple tabs open; persistence available in one tab only
          console.warn('[Firestore] Persistence: multiple tabs open.');
        } else if (err.code === 'unimplemented') {
          console.warn('[Firestore] Persistence not supported by this browser.');
        }
      });

    state.db          = db;
    state.useFirebase = true;
    console.info('[Firebase] Initialised with offline persistence ✅');

    // Sync any jokes that were created while offline
    if (state.isOnline) syncOfflineQueue();

    // Load votes from Firestore (fills in any votes made on other devices)
    loadVotesFromFirestore();

  } catch (err) {
    console.warn('[Firebase] Init error – local mode only.', err);
  }
}

// ══════════════════════════════════════════════════════
// DEVICE ID  (stable per-device, no auth needed)
// ══════════════════════════════════════════════════════
function getOrCreateDeviceId() {
  let id = localStorage.getItem('deviceId');
  if (!id) {
    id = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('deviceId', id);
  }
  return id;
}

// ══════════════════════════════════════════════════════
// STORAGE HELPERS
// ══════════════════════════════════════════════════════
function saveUser(user)   { localStorage.setItem('user', JSON.stringify(user)); }
function loadUser()       { try { return JSON.parse(localStorage.getItem('user')); } catch { return null; } }

function restoreVotes() {
  try { state.myVotes = new Set(JSON.parse(localStorage.getItem('myVotes') || '[]')); }
  catch { state.myVotes = new Set(); }
}
function persistVotes()   { localStorage.setItem('myVotes', JSON.stringify([...state.myVotes])); }

function restoreLocalJokes() {
  try {
    const raw = JSON.parse(localStorage.getItem('localJokes') || '[]');
    // Only keep unsynced jokes; synced ones come from Firestore
    state.localJokes = raw.filter((j) => j._offline);
  } catch { state.localJokes = []; }
}
function persistLocalJokes() {
  try {
    const offline = state.localJokes.filter((j) => j._offline);
    localStorage.setItem('localJokes', JSON.stringify(offline.slice(0, 100)));
  } catch {}
}

// ══════════════════════════════════════════════════════
// SETUP FLOW
// ══════════════════════════════════════════════════════
function showSetup() {
  document.getElementById('setup-screen').classList.remove('hidden');
  document.getElementById('app-screen').classList.add('hidden');
  activateStep('step-nickname');
  wireNicknameStep();
}

function showApp() {
  document.getElementById('setup-screen').classList.add('hidden');
  document.getElementById('app-screen').classList.remove('hidden');
  updateHeaderLocation();
  wireTabs();
  wireSettingsModal();
  wireP2PModal();
  switchTab('feed');
}

function activateStep(id) {
  document.querySelectorAll('.setup-step').forEach((s) => s.classList.add('hidden'));
  document.getElementById(id).classList.remove('hidden');
}

// ── Step 1: Nickname ───────────────────────────────────
function wireNicknameStep() {
  const input = document.getElementById('nickname-input');
  const btn   = document.getElementById('nickname-next-btn');

  const check = () => { btn.disabled = input.value.trim().length < 2; };
  input.addEventListener('input', check);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !btn.disabled) btn.click(); });

  btn.addEventListener('click', () => {
    state.user.nickname = input.value.trim();
    activateStep('step-location');
    wireLocationStep();
  });

  setTimeout(() => input.focus(), 300);
}

// ── Step 2: Location ───────────────────────────────────
function wireLocationStep() {
  const gpsBtn     = document.getElementById('gps-btn');
  const cityInput  = document.getElementById('city-input');
  const shelterIn  = document.getElementById('shelter-input');
  const doneBtn    = document.getElementById('location-done-btn');
  const statusEl   = document.getElementById('location-status');

  const checkDone = () => { doneBtn.disabled = cityInput.value.trim().length < 2; };
  cityInput.addEventListener('input', checkDone);
  shelterIn.addEventListener('input', checkDone);

  // GPS auto-detect
  gpsBtn.addEventListener('click', async () => {
    gpsBtn.textContent = '📡 מזהה...';
    gpsBtn.disabled = true;
    statusEl.classList.remove('hidden');
    statusEl.textContent = T.locationLoading;

    try {
      const coords  = await getGPSCoords();
      const loc     = await reverseGeocode(coords.latitude, coords.longitude);
      state.user.city    = loc.city;
      state.user.country = loc.country;
      cityInput.value    = loc.city;
      statusEl.textContent = T.locationOk(`${loc.city}, ${loc.country}`);
      checkDone();
    } catch {
      statusEl.textContent = T.locationFail;
      gpsBtn.textContent = '📡 נסה שוב';
      gpsBtn.disabled = false;
    }
  });

  // Manual / Done
  doneBtn.addEventListener('click', () => {
    const city    = cityInput.value.trim();
    const shelter = shelterIn.value.trim() || 'מקלט ראשי';
    if (!city) return;

    state.user.city        = city;
    state.user.shelter     = shelter;
    state.user.shelterKey  = makeShelterKey(city, shelter);
    state.user.country     = state.user.country || 'ישראל';

    saveUser(state.user);
    showToast(T.setupDone);
    showApp();
  });
}

// ── Normalize shelter key ──────────────────────────────
function makeShelterKey(city, shelter) {
  const norm = (s) =>
    s.trim()
     .toLowerCase()
     .replace(/\s+/g, '_');
  return `${norm(city)}__${norm(shelter)}`;
}

// ══════════════════════════════════════════════════════
// GPS & REVERSE GEOCODING
// ══════════════════════════════════════════════════════
function getGPSCoords() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('no geolocation')); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(pos.coords),
      (err) => reject(err),
      { timeout: 10000, maximumAge: 300000 }
    );
  });
}

async function reverseGeocode(lat, lng) {
  // Cache results locally to avoid hitting Nominatim on every load
  const key    = `geo_${Math.round(lat * 10)}_${Math.round(lng * 10)}`;
  const cached = localStorage.getItem(key);
  if (cached) { try { return JSON.parse(cached); } catch {} }

  const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&accept-language=he`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'ShelterJokesPWA/1.0 (github.com/shelter-jokes)' },
  });
  const data = await res.json();

  const result = {
    city:    data.address?.city
          || data.address?.town
          || data.address?.village
          || data.address?.municipality
          || 'לא ידוע',
    country: data.address?.country || 'ישראל',
  };
  localStorage.setItem(key, JSON.stringify(result));
  return result;
}

// ══════════════════════════════════════════════════════
// TAB MANAGEMENT
// ══════════════════════════════════════════════════════
function wireTabs() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
}

function switchTab(name) {
  if (state.currentTab === name && name !== 'feed') return;
  state.currentTab = name;

  // Nav buttons
  document.querySelectorAll('.nav-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.tab === name)
  );

  // Tab sections
  document.querySelectorAll('.tab-section').forEach((s) => {
    s.classList.remove('active');
    s.classList.add('hidden');
  });
  const sec = document.getElementById(`tab-${name}`);
  if (sec) { sec.classList.remove('hidden'); sec.classList.add('active'); }

  if (name === 'feed') {
    startFeedListener();
    wireWriteTab(); // pre-wire so textarea is ready
  } else if (name === 'write') {
    stopFeedListener();
    wireWriteTab();
  } else if (name === 'leaderboard') {
    stopFeedListener();
    loadLeaderboard(state.currentScope);
    wireScopeTabs();
  }
}

// ══════════════════════════════════════════════════════
// LIVE FEED
// ══════════════════════════════════════════════════════
function startFeedListener() {
  stopFeedListener();

  if (!state.useFirebase || !state.db || !state.user.shelterKey) {
    // Offline / unconfigured: show cached local jokes
    renderFeed([...state.localJokes]);
    return;
  }

  // Subscribe to real-time updates for this shelter
  const query = state.db.collection('jokes')
    .where('shelterKey', '==', state.user.shelterKey)
    .orderBy('createdAt', 'desc')
    .limit(60);

  state.feedListener = query.onSnapshot(
    (snap) => {
      // Show sync indicator while there are pending writes
      const hasPending = snap.docs.some((d) => d.metadata.hasPendingWrites);
      document.getElementById('sync-indicator').classList.toggle('hidden', !hasPending);

      const remote = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

      // Merge offline jokes that haven't synced yet (they have _offline flag)
      const offlineOnly = state.localJokes.filter(
        (j) => j._offline && !remote.find((r) => r._offlineId === j.id)
      );
      const merged = [...offlineOnly, ...remote];

      state.localJokes = merged;
      renderFeed(merged);
    },
    (err) => {
      console.error('[Feed] Snapshot error:', err);
      renderFeed(state.localJokes);
    }
  );
}

function stopFeedListener() {
  if (state.feedListener) { state.feedListener(); state.feedListener = null; }
}

// ── Render ─────────────────────────────────────────────
function renderFeed(jokes) {
  const listEl  = document.getElementById('jokes-list');
  const emptyEl = document.getElementById('feed-empty');

  if (!jokes || jokes.length === 0) {
    listEl.innerHTML = '';
    emptyEl.classList.remove('hidden');
    return;
  }
  emptyEl.classList.add('hidden');

  listEl.innerHTML = jokes.map(jokeCardHTML).join('');

  listEl.querySelectorAll('.vote-btn').forEach((btn) => {
    btn.addEventListener('click', () => toggleVote(btn.dataset.id));
  });
}

function jokeCardHTML(joke) {
  const voted    = state.myVotes.has(joke.id);
  const initials = (joke.authorNickname || '?').charAt(0);
  const timeAgo  = friendlyTime(
    joke.createdAt?.toDate?.() || (joke.createdAt ? new Date(joke.createdAt) : new Date())
  );
  const pending  = joke._offline ? ' pending-sync' : '';

  return `
    <div class="joke-card${pending}" data-id="${escHtml(joke.id)}">
      <div class="joke-meta">
        <div class="joke-author">
          <div class="author-avatar" aria-hidden="true">${escHtml(initials)}</div>
          <div>
            <div class="author-name">${escHtml(joke.authorNickname || 'אנונימי')}</div>
            <div class="joke-time">${timeAgo}${joke._offline ? ' · ממתין לסנכרון' : ''}</div>
          </div>
        </div>
      </div>
      <div class="joke-text">${escHtml(joke.text)}</div>
      <div class="joke-footer">
        <button
          class="vote-btn ${voted ? 'voted' : ''}"
          data-id="${escHtml(joke.id)}"
          aria-label="${voted ? 'הסר הצבעה' : 'הצבע על בדיחה זו'}"
          aria-pressed="${voted}"
        >
          <span class="vote-heart" aria-hidden="true">${voted ? '❤️' : '🤍'}</span>
          <span class="vote-count">${joke.voteCount || 0}</span>
        </button>
        <div class="shelter-badge" title="${escHtml(joke.shelterDisplay || joke.shelterKey || '')}">
          🏠 ${escHtml(joke.shelterDisplay || joke.city || '')}
        </div>
      </div>
    </div>`;
}

// ══════════════════════════════════════════════════════
// WRITE / POST JOKE
// ══════════════════════════════════════════════════════
let _writeBound = false;
function wireWriteTab() {
  if (_writeBound) return;
  _writeBound = true;

  const input   = document.getElementById('joke-input');
  const btn     = document.getElementById('post-btn');
  const counter = document.getElementById('char-counter');

  input.addEventListener('input', () => {
    const left = 140 - input.value.length;
    counter.textContent = left;
    counter.className   = 'char-counter' + (left <= 20 ? ' warning' : '') + (left <= 5 ? ' danger' : '');
    btn.disabled = input.value.trim().length === 0;
  });

  btn.addEventListener('click', async () => {
    const text = input.value.trim();
    if (!text) return;
    btn.disabled   = true;
    btn.textContent = '⏳ שומר...';

    await postJoke(text);

    input.value       = '';
    counter.textContent = '140';
    counter.className   = 'char-counter';
    btn.textContent   = 'פרסם 🚀';
    btn.disabled      = true;

    // Jump to feed to see the posted joke
    switchTab('feed');
  });
}

async function postJoke(text) {
  const joke = {
    text,
    authorNickname: state.user.nickname || 'אנונימי',
    deviceId:       state.user.deviceId,
    shelter:        state.user.shelter,
    shelterDisplay: state.user.shelter,
    shelterKey:     state.user.shelterKey,
    city:           state.user.city,
    country:        state.user.country,
    voteCount:      0,
  };

  if (state.useFirebase && state.db) {
    // Firestore handles offline queueing automatically via IndexedDB persistence.
    // The write will be queued if offline and flushed when connectivity returns.
    try {
      await state.db.collection('jokes').add({
        ...joke,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      showToast(state.isOnline ? T.jokeSaved : T.jokeOffline);
    } catch (err) {
      console.error('[Post] Firestore error:', err);
      saveJokeLocally(joke);
      showToast(T.jokeOffline);
    }
  } else {
    // No Firebase configured – save in localStorage only
    saveJokeLocally(joke);
    showToast(state.isOnline ? T.jokeSaved : T.jokeOffline);
  }

  // Broadcast to any connected P2P peers (works offline)
  if (p2p && p2p.peerCount > 0) {
    p2p.broadcastJoke({ ...joke, id: joke.id || ('p2p_' + Date.now().toString(36)) });
  }
}

// Called when Firebase is unavailable
function saveJokeLocally(jokeData) {
  const id   = 'local_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const joke = { ...jokeData, id, _offline: true, _offlineId: id, createdAt: new Date().toISOString() };
  state.localJokes.unshift(joke);
  persistLocalJokes();
  renderFeed([...state.localJokes]);
}

// ══════════════════════════════════════════════════════
// OFFLINE SYNC QUEUE  (for pure-localStorage fallback jokes)
// ══════════════════════════════════════════════════════
async function syncOfflineQueue() {
  if (!state.useFirebase || !state.db) return;

  const offline = state.localJokes.filter((j) => j._offline);
  if (offline.length === 0) return;

  console.info(`[Sync] Uploading ${offline.length} queued joke(s)…`);
  for (const joke of offline) {
    const { id, _offline, _offlineId, ...data } = joke;
    try {
      await state.db.collection('jokes').add({
        ...data,
        _offlineId,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      // Remove from local queue
      state.localJokes = state.localJokes.filter((j) => j.id !== id);
    } catch (err) {
      console.warn('[Sync] Failed to upload joke:', err);
    }
  }
  persistLocalJokes();
}

// ══════════════════════════════════════════════════════
// VOTING
// ══════════════════════════════════════════════════════
async function toggleVote(jokeId) {
  if (!jokeId) return;
  const voted = state.myVotes.has(jokeId);

  if (voted) {
    state.myVotes.delete(jokeId);
    updateVoteUI(jokeId, false);
    showToast(T.votedDown);
    if (state.useFirebase && state.db) await removeVoteFirestore(jokeId);
    if (p2p && p2p.peerCount > 0) p2p.broadcastVote(jokeId, -1);
  } else {
    state.myVotes.add(jokeId);
    updateVoteUI(jokeId, true);
    showToast(T.votedUp);
    if (state.useFirebase && state.db) await addVoteFirestore(jokeId);
    if (p2p && p2p.peerCount > 0) p2p.broadcastVote(jokeId, +1);
  }
  persistVotes();
}

function updateVoteUI(jokeId, voted) {
  const card = document.querySelector(`.joke-card[data-id="${CSS.escape(jokeId)}"]`);
  if (!card) return;
  const btn      = card.querySelector('.vote-btn');
  const heart    = card.querySelector('.vote-heart');
  const countEl  = card.querySelector('.vote-count');
  if (!btn) return;

  btn.classList.toggle('voted', voted);
  btn.setAttribute('aria-pressed', voted);
  btn.setAttribute('aria-label', voted ? 'הסר הצבעה' : 'הצבע על בדיחה זו');
  if (heart) heart.textContent  = voted ? '❤️' : '🤍';
  if (countEl) {
    const cur = parseInt(countEl.textContent, 10) || 0;
    countEl.textContent = voted ? cur + 1 : Math.max(0, cur - 1);
  }
}

async function addVoteFirestore(jokeId) {
  const voteId = `${jokeId}_${state.user.deviceId}`;
  try {
    const batch = state.db.batch();
    batch.set(state.db.collection('votes').doc(voteId), {
      jokeId,
      deviceId:  state.user.deviceId,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    batch.update(state.db.collection('jokes').doc(jokeId), {
      voteCount: firebase.firestore.FieldValue.increment(1),
    });
    await batch.commit();
  } catch (err) {
    console.error('[Vote] Add error:', err);
  }
}

async function removeVoteFirestore(jokeId) {
  const voteId = `${jokeId}_${state.user.deviceId}`;
  try {
    const batch = state.db.batch();
    batch.delete(state.db.collection('votes').doc(voteId));
    batch.update(state.db.collection('jokes').doc(jokeId), {
      voteCount: firebase.firestore.FieldValue.increment(-1),
    });
    await batch.commit();
  } catch (err) {
    console.error('[Vote] Remove error:', err);
  }
}

async function loadVotesFromFirestore() {
  if (!state.useFirebase || !state.db) return;
  try {
    const snap = await state.db.collection('votes')
      .where('deviceId', '==', state.user.deviceId)
      .get();
    snap.docs.forEach((d) => state.myVotes.add(d.data().jokeId));
    persistVotes();
  } catch (err) {
    console.warn('[Votes] Could not load from Firestore:', err);
  }
}

// ══════════════════════════════════════════════════════
// LEADERBOARD
// ══════════════════════════════════════════════════════
function wireScopeTabs() {
  document.querySelectorAll('.scope-btn').forEach((btn) => {
    // Avoid double-binding
    const newBtn = btn.cloneNode(true);
    btn.replaceWith(newBtn);
    newBtn.addEventListener('click', () => {
      document.querySelectorAll('.scope-btn').forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      newBtn.classList.add('active');
      newBtn.setAttribute('aria-selected', 'true');
      state.currentScope = newBtn.dataset.scope;
      loadLeaderboard(newBtn.dataset.scope);
    });
  });
}

async function loadLeaderboard(scope) {
  const el = document.getElementById('leaderboard-content');
  el.innerHTML = '<div class="loading-spinner">טוען...</div>';

  let jokes = [];

  if (!state.useFirebase || !state.db) {
    // Local fallback – sort cached jokes
    jokes = [...state.localJokes].sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0)).slice(0, 10);
    renderLeaderboard(jokes);
    return;
  }

  // Build Firestore query with the right field
  const fieldMap = { shelter: 'shelterKey', city: 'city', country: 'country' };
  const field    = fieldMap[scope] || 'shelterKey';
  const value    = scope === 'shelter'  ? state.user.shelterKey
                 : scope === 'city'    ? state.user.city
                 : state.user.country;

  if (!value) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon">📍</div><p>עדכן את המיקום שלך בהגדרות</p></div>';
    return;
  }

  try {
    const snap = await state.db.collection('jokes')
      .where(field, '==', value)
      .orderBy('voteCount', 'desc')
      .limit(10)
      .get();
    jokes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderLeaderboard(jokes);
  } catch (err) {
    console.error('[Leaderboard] Query error:', err);
    // Graceful degraded message
    el.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">⚠️</div>
        <p>לא ניתן לטעון את הטבלה כרגע</p>
        <p class="empty-hint">אולי חסר אינדקס ב-Firestore – ראה README</p>
      </div>`;
  }
}

function renderLeaderboard(jokes) {
  const el     = document.getElementById('leaderboard-content');
  const medals = ['🥇', '🥈', '🥉'];

  if (!jokes || jokes.length === 0) {
    el.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🏆</div>
        <p>אין עדיין בדיחות לדירוג</p>
        <p class="empty-hint">כתוב בדיחה ראשונה!</p>
      </div>`;
    return;
  }

  el.innerHTML = jokes.map((joke, i) => {
    const rank   = medals[i] || `#${i + 1}`;
    const voted  = state.myVotes.has(joke.id);
    return `
      <div class="leaderboard-item">
        <div class="rank-badge" aria-label="מקום ${i + 1}">${rank}</div>
        <div class="lb-content">
          <div class="lb-text">${escHtml(joke.text)}</div>
          <div class="lb-meta">
            <span>${escHtml(joke.authorNickname || 'אנונימי')}</span>
            <span>·</span>
            <span>${escHtml(joke.city || '')}</span>
          </div>
        </div>
        <div class="lb-votes" aria-label="${joke.voteCount || 0} הצבעות">
          ${voted ? '❤️' : '🤍'} ${joke.voteCount || 0}
        </div>
      </div>`;
  }).join('');
}

// ══════════════════════════════════════════════════════
// SETTINGS MODAL
// ══════════════════════════════════════════════════════
function wireSettingsModal() {
  const modal    = document.getElementById('settings-modal');
  const openBtn  = document.getElementById('settings-btn');
  const closeBtn = modal.querySelector('.modal-close');
  const backdrop = modal.querySelector('.modal-backdrop');
  const saveBtn  = document.getElementById('settings-save-btn');

  openBtn.addEventListener('click',  openSettings);
  closeBtn.addEventListener('click', closeSettings);
  backdrop.addEventListener('click', closeSettings);
  saveBtn.addEventListener('click',  saveSettings);

  // Close on Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeSettings();
  });
}

function openSettings() {
  document.getElementById('settings-nickname').value = state.user.nickname || '';
  document.getElementById('settings-city').value     = state.user.city     || '';
  document.getElementById('settings-shelter').value  = state.user.shelter  || '';
  document.getElementById('settings-modal').classList.remove('hidden');
}

function closeSettings() {
  document.getElementById('settings-modal').classList.add('hidden');
}

function saveSettings() {
  const nickname = document.getElementById('settings-nickname').value.trim();
  const city     = document.getElementById('settings-city').value.trim();
  const shelter  = document.getElementById('settings-shelter').value.trim() || 'מקלט ראשי';

  if (!nickname || !city) return;

  state.user.nickname   = nickname;
  state.user.city       = city;
  state.user.shelter    = shelter;
  state.user.shelterKey = makeShelterKey(city, shelter);

  saveUser(state.user);
  updateHeaderLocation();
  closeSettings();
  showToast(T.settingsSaved);

  // Restart feed for the new shelter
  if (state.currentTab === 'feed') startFeedListener();
}

// ══════════════════════════════════════════════════════
// HEADER
// ══════════════════════════════════════════════════════
function updateHeaderLocation() {
  const el = document.getElementById('header-location');
  if (el && state.user) {
    el.textContent = `📍 ${state.user.shelter || ''}  ·  ${state.user.city || ''}`;
  }
}

// ══════════════════════════════════════════════════════
// ONLINE / OFFLINE HANDLING
// ══════════════════════════════════════════════════════
function handleOnline() {
  state.isOnline = true;
  updateOnlineBanner();
  // Push any localStorage-only queued jokes
  syncOfflineQueue();
}

function handleOffline() {
  state.isOnline = false;
  updateOnlineBanner();
}

function updateOnlineBanner() {
  document.getElementById('offline-banner').classList.toggle('hidden', state.isOnline);
}

// ══════════════════════════════════════════════════════
// UTILITIES
// ══════════════════════════════════════════════════════

// XSS-safe HTML escaping
function escHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Human-readable time
function friendlyTime(date) {
  if (!(date instanceof Date) || isNaN(date)) return '';
  const diffMs   = Date.now() - date.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  const diffHrs  = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);

  if (diffMins < 1)  return T.now;
  if (diffMins < 60) return T.minutesAgo(diffMins);
  if (diffHrs  < 24) return T.hoursAgo(diffHrs);
  return T.daysAgo(diffDays);
}

// Toast message (auto-removes after 3 s)
function showToast(msg) {
  const existing = document.getElementById('toast');
  if (existing) existing.remove();
  const t   = document.createElement('div');
  t.id      = 'toast';
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => { if (t.parentNode) t.remove(); }, 3200);
}

// ══════════════════════════════════════════════════════
// P2P LOCAL SYNC  (WebRTC – no internet needed)
// ══════════════════════════════════════════════════════

function initP2P() {
  if (p2p) p2p.disconnect();

  p2p = new P2PSyncManager({
    // Called when a peer sends us a new joke
    onJoke(joke) {
      // Avoid duplicates
      const exists = state.localJokes.some((j) => j.id === joke.id || j._offlineId === joke.id);
      if (exists) return;
      if (!joke.id) joke.id = 'p2p_' + Date.now().toString(36);
      state.localJokes.unshift(joke);
      if (state.currentTab === 'feed') renderFeed([...state.localJokes]);
      showToast('💬 בדיחה חדשה מהמקלט!');
    },

    // Called when a peer votes (+1 or -1)
    onVote(jokeId, delta) {
      const joke = state.localJokes.find((j) => j.id === jokeId);
      if (joke) joke.voteCount = Math.max(0, (joke.voteCount || 0) + delta);
      // Also update DOM if the card is visible
      const countEl = document.querySelector(`.joke-card[data-id="${CSS.escape(jokeId)}"] .vote-count`);
      if (countEl) countEl.textContent = Math.max(0, parseInt(countEl.textContent, 10) + delta);
    },

    onPeerConnected(id) {
      updateP2PBadge();
      showToast('🤝 מכשיר חדש התחבר למקלט!');
      showP2PConnectedState();
    },

    onPeerDisconnected(id) {
      updateP2PBadge();
      if (p2p.peerCount === 0) hideP2PConnectedState();
      showToast('📵 מכשיר התנתק');
    },

    getLocalJokes: ()  => state.localJokes.filter((j) => !j._offline),
    getMyVotes:    ()  => state.myVotes,
  });
}

function wireP2PModal() {
  const openBtn  = document.getElementById('p2p-open-btn');
  const modal    = document.getElementById('p2p-modal');
  const closeBtn = document.getElementById('p2p-close-btn');
  const backdrop = modal.querySelector('.modal-backdrop');

  openBtn.addEventListener('click',  openP2PModal);
  closeBtn.addEventListener('click', closeP2PModal);
  backdrop.addEventListener('click', closeP2PModal);

  // P2P tab switching (Create / Join)
  modal.querySelectorAll('.p2p-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      modal.querySelectorAll('.p2p-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById('p2p-create').classList.toggle('hidden', tab.dataset.p2pTab !== 'create');
      document.getElementById('p2p-join').classList.toggle('hidden',   tab.dataset.p2pTab !== 'join');
    });
  });

  // ── CREATE ROOM ──────────────────────────────────────
  document.getElementById('p2p-create-btn').addEventListener('click', async () => {
    const btn = document.getElementById('p2p-create-btn');
    btn.textContent = '⏳ יוצר קוד...';
    btn.disabled    = true;

    try {
      initP2P();
      const { peerId, code } = await p2p.createOffer();

      // Show QR + text code
      document.getElementById('p2p-create-step1').classList.add('hidden');
      document.getElementById('p2p-create-step2').classList.remove('hidden');

      const canvas = document.getElementById('p2p-offer-canvas');
      renderQR(code, canvas);

      const textEl = document.getElementById('p2p-offer-text');
      textEl.value = code;

      // Copy offer code button
      document.getElementById('p2p-copy-offer-btn').onclick = () => {
        navigator.clipboard.writeText(code).then(() => showToast('📋 הקוד הועתק'));
      };

      // Scan answer QR
      document.getElementById('p2p-scan-answer-btn').onclick = () =>
        startScan('p2p-answer-video', 'p2p-answer-scan-ui', 'p2p-scan-answer-btn', async (answerCode) => {
          await finishHostConnection(peerId, answerCode);
        });

      // Answer stop-scan button
      document.getElementById('p2p-answer-stop-scan').onclick = () =>
        stopScanUI('p2p-answer-scan-ui', 'p2p-answer-video', 'p2p-scan-answer-btn');

      // Paste answer code
      document.getElementById('p2p-submit-answer-btn').onclick = async () => {
        const code = document.getElementById('p2p-answer-paste').value.trim();
        if (!code) return;
        await finishHostConnection(peerId, code);
      };

    } catch (err) {
      console.error('[P2P] Create offer error:', err);
      showToast('שגיאה ביצירת קוד חיבור: ' + err.message);
      btn.textContent = '📡 צור קוד חיבור';
      btn.disabled    = false;
    }
  });

  // ── JOIN ROOM ────────────────────────────────────────
  // Scan host's offer QR
  document.getElementById('p2p-scan-offer-btn').onclick = () =>
    startScan('p2p-offer-video', 'p2p-offer-scan-ui', 'p2p-scan-offer-btn', async (offerCode) => {
      await processJoinerOffer(offerCode);
    });

  document.getElementById('p2p-offer-stop-scan').onclick = () =>
    stopScanUI('p2p-offer-scan-ui', 'p2p-offer-video', 'p2p-scan-offer-btn');

  // Paste host's offer code
  document.getElementById('p2p-process-offer-btn').onclick = async () => {
    const code = document.getElementById('p2p-offer-paste').value.trim();
    if (!code) return;
    await processJoinerOffer(code);
  };

  // Copy answer code
  document.getElementById('p2p-copy-answer-btn').onclick = () => {
    const code = document.getElementById('p2p-answer-text').value;
    navigator.clipboard.writeText(code).then(() => showToast('📋 קוד התשובה הועתק'));
  };

  // Connected state buttons
  document.getElementById('p2p-add-more-btn').onclick = () => resetP2PModal();
  document.getElementById('p2p-disconnect-btn').onclick = () => {
    p2p?.disconnect();
    p2p = null;
    updateP2PBadge();
    hideP2PConnectedState();
    closeP2PModal();
    showToast('🔌 נותקת מכל המכשירים');
  };
}

// ── Host: receive joiner's answer and complete connection ──
async function finishHostConnection(peerId, answerCode) {
  try {
    await p2p.processAnswer(peerId, answerCode);
    showToast('✅ המכשיר התחבר!');
  } catch (err) {
    console.error('[P2P] processAnswer error:', err);
    showToast('שגיאה בחיבור: ' + err.message);
  }
}

// ── Joiner: process host offer, show answer QR ─────────
async function processJoinerOffer(offerCode) {
  try {
    initP2P();
    const { code: answerCode } = await p2p.processOffer(offerCode);

    // Show step 2: answer QR
    document.getElementById('p2p-join-step1').classList.add('hidden');
    document.getElementById('p2p-join-step2').classList.remove('hidden');

    const canvas = document.getElementById('p2p-answer-canvas');
    renderQR(answerCode, canvas);

    document.getElementById('p2p-answer-text').value = answerCode;
  } catch (err) {
    console.error('[P2P] processOffer error:', err);
    showToast('קוד לא תקין – נסה שוב');
  }
}

// ── QR camera scanning helpers ──────────────────────────
async function startScan(videoId, uiId, btnId, onDecoded) {
  const uiEl  = document.getElementById(uiId);
  const btnEl = document.getElementById(btnId);
  const video = document.getElementById(videoId);

  uiEl.classList.remove('hidden');
  btnEl.classList.add('hidden');

  try {
    const decoded = await scanQR(video);
    uiEl.classList.add('hidden');
    btnEl.classList.remove('hidden');
    await onDecoded(decoded);
  } catch (err) {
    uiEl.classList.add('hidden');
    btnEl.classList.remove('hidden');
    if (err.message.includes('BarcodeDetector not supported')) {
      showToast('הסריקה לא נתמכת בדפדפן זה – הדבק את הקוד ידנית');
    } else {
      showToast('הסריקה נכשלה – נסה שוב או הדבק ידנית');
    }
    console.warn('[P2P] Scan error:', err);
  }
}

function stopScanUI(uiId, videoId, btnId) {
  const video = document.getElementById(videoId);
  if (video.srcObject) video.srcObject.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  document.getElementById(uiId).classList.add('hidden');
  document.getElementById(btnId).classList.remove('hidden');
}

// ── P2P UI state helpers ──────────────────────────────────
function openP2PModal() {
  const modal = document.getElementById('p2p-modal');
  modal.classList.remove('hidden');

  // If already connected, jump to connected state
  if (p2p && p2p.peerCount > 0) {
    showP2PConnectedState();
  } else {
    resetP2PModal();
  }
}

function closeP2PModal() {
  document.getElementById('p2p-modal').classList.add('hidden');
}

function resetP2PModal() {
  // Reset to initial tab state
  document.getElementById('p2p-connected').classList.add('hidden');
  document.getElementById('p2p-create').classList.remove('hidden');
  document.getElementById('p2p-join').classList.add('hidden');
  document.getElementById('p2p-create-step1').classList.remove('hidden');
  document.getElementById('p2p-create-step2').classList.add('hidden');
  document.getElementById('p2p-join-step1').classList.remove('hidden');
  document.getElementById('p2p-join-step2').classList.add('hidden');
  document.getElementById('p2p-answer-scan-ui').classList.add('hidden');
  document.getElementById('p2p-offer-scan-ui').classList.add('hidden');

  const createBtn = document.getElementById('p2p-create-btn');
  createBtn.textContent = '📡 צור קוד חיבור';
  createBtn.disabled    = false;

  document.querySelectorAll('.p2p-tab').forEach((t) =>
    t.classList.toggle('active', t.dataset.p2pTab === 'create')
  );
}

function showP2PConnectedState() {
  document.getElementById('p2p-connected').classList.remove('hidden');
  document.getElementById('p2p-create').classList.add('hidden');
  document.getElementById('p2p-join').classList.add('hidden');
  document.getElementById('p2p-peer-count').textContent = p2p?.peerCount ?? 0;
}

function hideP2PConnectedState() {
  document.getElementById('p2p-connected').classList.add('hidden');
}

function updateP2PBadge() {
  const badge  = document.getElementById('p2p-badge');
  const count  = p2p?.peerCount ?? 0;
  if (count > 0) {
    badge.textContent = `${count} מחוברים 🔗`;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}
