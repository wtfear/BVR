/* Bangaru Vakili — Network-First PWA Service Worker
 * Policy: Strictly Network-First for navigations & static shell assets.
 * Hard bypass for non-GET requests, cross-origin origins, and all /api/* routes.
 */

const CACHE_NAME = 'bvr-shell-v1';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/favicon.svg',
];

function isCacheableBasicResponse(response) {
  return Boolean(
    response &&
      response.status === 200 &&
      (response.type === 'basic' || response.type === 'default'),
  );
}

// The SPA shell (index.html) has an empty #root. The pre-rendered KYC pages (/about, /contact, /privacy-policy,
// /terms, /refund-policy; Slice 3.5) are their own static HTML and must never become the offline shell, or an
// offline reload of /delivery (RT-04 dead zone) would show the About page (Slice 3.6a audit fix).
const SPA_SHELL_MARKER = '<div id="root"></div>';

async function isSpaShell(response) {
  try {
    return (await response.clone().text()).includes(SPA_SHELL_MARKER);
  } catch {
    return false;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('bvr-shell-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // 1. Hard bypass: non-GET requests
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  // 2. Hard bypass: cross-origin requests (Cashfree, Turnstile, external hosts)
  if (url.origin !== self.location.origin) {
    return;
  }

  // 3. Hard bypass: all /api/* endpoints including SSE /api/sse/stream
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return;
  }

  // 4. HTML Navigations: Network-First, fall back to cached /index.html offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (
            isCacheableBasicResponse(response) &&
            !url.pathname.startsWith('/order') &&
            !url.pathname.startsWith('/pay') &&
            (await isSpaShell(response))
          ) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put('/index.html', response.clone());
          }
          return response;
        })
        .catch(async () => {
          const cachedShell = (await caches.match('/index.html')) || (await caches.match('/'));
          return cachedShell || new Response('Offline', { status: 503, statusText: 'Offline' });
        }),
    );
    return;
  }

  // 5. Static same-origin assets: Network-First with cache fallback
  const isStaticAsset =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/favicon.svg';

  if (isStaticAsset) {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (isCacheableBasicResponse(response)) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
          }
          return response;
        })
        .catch(async () => {
          const cachedAsset = await caches.match(request);
          return cachedAsset || Response.error();
        }),
    );
  }
});
