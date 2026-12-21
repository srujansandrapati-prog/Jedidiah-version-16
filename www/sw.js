const CACHE_NAME = 'jedidiah-shell-v16';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './assets/icons/app-icon-192.png',
  './assets/icons/app-icon-512.png',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/favicon-64.png',
  './assets/icons/ai-assistant-192.png',
  './assets/icons/ai-assistant-512.png',
  './vendor/chart.umd.min.js',
  './vendor/jszip.min.js',
  './vendor/pdf.min.js',
  './vendor/pdf.worker.min.js',
  './vendor/tex-svg.js',
  './css/styles.css',
  './js/app.js',
  './js/core/db.js',
  './js/core/ui.js',
  './js/core/native-bridge.js',
  './js/core/audio-dock.js',
  './js/core/engine.js',
  './js/core/backup.js',
  './js/ai/companion.js',
  './js/ai/crisis-rules.js',
  './js/ai/command-rules.js',
  './js/ai/offline-engine.js',
  './js/ai/entity-parser.js',
  './js/ai/action-executor.js',
  './data/commands_kb.json',
  './data/guardrails_kb.json',
  './data/everyday_life_kb.json',
  './data/stories_kb.json',
  './data/verses_lookup.json',
  './data/christian_care_kb.json',
  './js/exams/prompts.js',
  './js/exams/cbt-engine.js',
  './js/tabs/today.js',
  './js/tabs/exams.js',
  './js/tabs/progress.js',
  './js/tabs/journal.js',
  './js/tabs/hub.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(CORE_ASSETS.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Cache-first for vendored offline libraries
  if (url.pathname.includes('/vendor/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // Network-first with instant cache fallback for local app shell
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
