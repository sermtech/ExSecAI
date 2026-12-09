/* Voice asset service worker (docs/plans/2026-10-01-hey-jarvis-resilience.md, A8).
 * Precaches the wake-word models (openWakeWord, and since v2 the sherpa KWS pack under
 * /models/kws-zh-en/), the ORT wasm runtime and the Silero VAD model, and
 * serves them cache-first so a flaky phone network cannot fail "wake word failed to load".
 * Since v3 it also serves the sherpa runtime, /assets/kws-<hash>.wasm (12.5 MB), cache-first:
 * Vite names it by content hash, so it cannot be listed for precache and is cached on its
 * first fetch instead. A new hash is a new URL, so it needs no bump (the old entry stays).
 * Since v5 it also serves trained wake-word heads, /api/voice/wake-heads/<id>.onnx, cache-first:
 * the manifest url carries ?v=<sha prefix> and the cache matches the full URL, so a retrained head
 * is a new entry. Everything else (API, SSE, WebSocket, app shell) is passed through untouched: no respondWith.
 * Bump the version suffix of CACHE_NAME when any listed asset changes. */
var CACHE_PREFIX = 'exsecai-voice-assets-';
var CACHE_NAME = CACHE_PREFIX + 'v5';

var PRECACHE_URLS = [
  '/models/melspectrogram.onnx',
  '/models/embedding_model.onnx',
  '/models/hey_jarvis_v0.1.onnx',
  '/ort/ort-wasm-simd.wasm',
  '/silero_vad_v5.onnx',
  '/models/kws-zh-en/preload.data',
  '/models/kws-zh-en/preload.js.metadata',
  '/models/kws-zh-en/en.phone',
  '/models/kws-zh-en/en.extra.phone',
];

/* The sherpa runtime as Vite emits it: directly under /assets/, named kws-<hash>.wasm.
 * Matched this narrowly so no other build output is ever served from this cache. */
var SHERPA_WASM = /^\/assets\/kws-[^\/]+\.wasm$/;

var WAKE_HEAD = /^\/api\/voice\/wake-heads\/[a-z0-9_]+\.onnx$/;

function isVoiceAsset(url) {
  return url.pathname.indexOf('/models/') === 0
    || WAKE_HEAD.test(url.pathname)
    || url.pathname.indexOf('/ort/') === 0
    || url.pathname === '/silero_vad_v5.onnx'
    || SHERPA_WASM.test(url.pathname);
}

self.addEventListener('install', function (event) {
  // addAll rejects on any non-2xx, so a missing file fails the install loudly.
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) { return cache.addAll(PRECACHE_URLS); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names
        .filter(function (n) { return n.indexOf(CACHE_PREFIX) === 0 && n !== CACHE_NAME; })
        .map(function (n) { return caches.delete(n); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!isVoiceAsset(url)) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.match(request).then(function (hit) {
        if (hit) return hit;
        return fetch(request).then(function (response) {
          // Cache the Response exactly as fetched (original headers kept for COEP).
          if (response.status === 200) cache.put(request, response.clone());
          return response;
        });
      });
    })
  );
});
