/* =====================================================
   בדיחות מקלט – service-worker.js
   Caches the app shell so the app loads even with
   zero internet connectivity.
   ===================================================== */

const CACHE  = 'shelter-jokes-v3';
const ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/p2p.js',
  '/firebase-config.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  // External libs (cached after first load – then work fully offline)
  'https://fonts.googleapis.com/css2?family=Heebo:wght@300;400;500;700&display=swap',
  'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
];

// ── Install: pre-cache all app-shell assets ───────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // addAll ignores individual failures so a missing font doesn't break SW
      Promise.allSettled(ASSETS.map((url) => cache.add(url)))
    )
  );
  // Activate immediately without waiting for existing tabs to close
  self.skipWaiting();
});

// ── Activate: prune old caches ────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(
        names.filter((n) => n !== CACHE).map((n) => caches.delete(n))
      )
    )
  );
  self.clients.claim();
});

// ── Fetch: cache-first for app shell; pass-through for Firebase / Nominatim ──
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Never intercept Firebase, Firestore, or geocoding API requests —
  // Firebase SDK handles its own offline queue via IndexedDB persistence.
  const bypassHosts = [
    'firestore.googleapis.com',
    'firebase.googleapis.com',
    'firebaseio.com',
    'www.gstatic.com',
    'nominatim.openstreetmap.org',
    // fonts.gstatic.com and cdnjs intentionally NOT in bypass – we cache them
  ];
  if (bypassHosts.some((h) => url.hostname.includes(h))) {
    // Still let the browser cache Google Font files
    if (url.hostname === 'fonts.gstatic.com') {
      event.respondWith(
        caches.open(CACHE).then((cache) =>
          cache.match(event.request).then((cached) => {
            if (cached) return cached;
            return fetch(event.request).then((res) => {
              if (res && res.status === 200) cache.put(event.request, res.clone());
              return res;
            });
          })
        )
      );
    }
    return; // everything else from those hosts goes straight to the network
  }

  // Cache-first strategy for all other requests (app shell)
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;

      return fetch(event.request)
        .then((response) => {
          // Cache successful, non-opaque responses
          if (response && response.status === 200 && response.type !== 'opaque') {
            const clone = response.clone();
            caches.open(CACHE).then((c) => c.put(event.request, clone));
          }
          return response;
        })
        .catch(() => {
          // If navigation request fails, serve cached index.html (SPA fallback)
          if (event.request.mode === 'navigate') {
            return caches.match('/index.html');
          }
        });
    })
  );
});
