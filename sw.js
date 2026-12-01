// Offline support. The app shell is refreshed from the network when there is one;
// the large pose-model files never change, so they are served straight from the cache.
const VERSION = 'photo-coach-v6';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/style.css',
  'js/main.js', 'js/coach.js', 'js/camera.js', 'js/sensors.js', 'js/overlay.js', 'js/icons.js', 'js/demo.js', 'js/ai.js', 'js/i18n.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];
const VENDOR = [
  'vendor/anthropic/sdk.mjs',
  'vendor/mediapipe/vision_bundle.mjs',
  'vendor/mediapipe/wasm/vision_wasm_internal.js',
  'vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  'vendor/mediapipe/pose_landmarker_full.task',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll([...SHELL, ...VENDOR])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  if (url.pathname.includes('/vendor/')) {
    event.respondWith(caches.match(req).then((hit) => hit || fetchAndStore(req)));
    return;
  }
  event.respondWith(
    fetchAndStore(req).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))),
  );
});

async function fetchAndStore(req) {
  const res = await fetch(req);
  if (res.ok) {
    const cache = await caches.open(VERSION);
    cache.put(req, res.clone());
  }
  return res;
}
