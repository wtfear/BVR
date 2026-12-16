/* Bangaru Vakili — Network-First PWA Service Worker
 * Policy: Strictly Network-First for navigations & static shell assets.
 * Hard bypass for non-GET requests, cross-origin origins, and all /api/* routes.
 * One offline shell per app: the customer app and the four staff apps (BD-131). Keep the live cache name: a new one
 * deletes a rider's offline files on update.
 */

const CACHE_NAME = 'bvr-shell-v1';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/favicon.svg',
  '/logo.webp',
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

// The shell a path opens offline, and the manifest that page must carry. A page with any other manifest (an unknown
// staff path answered with the customer shell, or an old shared sign-in page) is never stored.
function shellFor(pathname) {
  const app = /^\/(admin|delivery|counter|kot)(\/|$)/.exec(pathname);
  return app
    ? { key: '/' + app[1], manifest: '"/manifest-' + app[1] + '.webmanifest"' }
    : { key: '/index.html', manifest: '"/manifest.webmanifest"' };
}

async function isSpaShell(response, manifest) {
  try {
    const html = await response.clone().text();
    return html.includes(SPA_SHELL_MARKER) && html.includes(manifest);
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

  // 4. HTML Navigations: Network-First, fall back offline to the app's own shell, then to /index.html
  if (request.mode === 'navigate') {
    const shell = shellFor(url.pathname);
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (
            isCacheableBasicResponse(response) &&
            !url.pathname.startsWith('/order') &&
            !url.pathname.startsWith('/pay') &&
            (await isSpaShell(response, shell.manifest))
          ) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(shell.key, response.clone());
          }
          return response;
        })
        .catch(async () => {
          const cachedShell =
            (await caches.match(shell.key)) || (await caches.match('/index.html')) || (await caches.match('/'));
          return cachedShell || new Response('Offline', { status: 503, statusText: 'Offline' });
        }),
    );
    return;
  }

  // 5. Static same-origin assets: Network-First with cache fallback
  const isStaticAsset =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    /^\/manifest(-[a-z]+)?\.webmanifest$/.test(url.pathname) ||
    url.pathname === '/logo.webp' ||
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
