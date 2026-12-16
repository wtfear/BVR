import { describe, expect, it, vi } from 'vitest';

interface SwListenerMap {
  install: Array<(event: { waitUntil: (p: Promise<unknown>) => void }) => void>;
  activate: Array<(event: { waitUntil: (p: Promise<unknown>) => void }) => void>;
  fetch: Array<(event: { request: { method: string; url: string; mode?: string }; respondWith: (p: Promise<unknown>) => void }) => void>;
}

async function loadNodeFsAndPath() {
  const fsSpec = 'node:fs';
  const pathSpec = 'node:path';
  const fs = (await import(/* @vite-ignore */ fsSpec)) as {
    existsSync: (p: string) => boolean;
    readFileSync: {
      (p: string, enc: 'utf8'): string;
      (p: string): Uint8Array;
    };
  };
  const path = (await import(/* @vite-ignore */ pathSpec)) as {
    resolve: (...segs: string[]) => string;
  };
  // apps/web, found from this test file rather than the working folder: the root runs every project (BD-90).
  // (Under jsdom, import.meta.url is not a file: URL, so use the path Vitest reports.)
  const testPath = expect.getState().testPath;
  if (!testPath) throw new Error('Vitest did not report the test file path');
  return { fs, path, cwd: path.resolve(testPath, '..', '..', '..') };
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

// The built index.html keeps an empty #root; the shell test bodies carry it the same way.
const shellFor = (manifest: string) => `<!doctype html><html><head><link rel="manifest" href="/${manifest}.webmanifest" /></head><body><div id="root"></div></body></html>`;
const FRESH_SHELL = shellFor('manifest');
const DELIVERY_SHELL = shellFor('manifest-delivery');

function createSwHarness(swSource: string, initialCaches: Record<string, Record<string, unknown>> = {}) {
  const store = new Map<string, Map<string, unknown>>();
  for (const [name, entries] of Object.entries(initialCaches)) {
    store.set(name, new Map(Object.entries(entries)));
  }

  const keyFromReq = (reqOrUrl: string | { url: string }) =>
    typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;

  const mockCaches = {
    open: vi.fn(async (cacheName: string) => {
      let map = store.get(cacheName);
      if (!map) {
        map = new Map<string, unknown>();
        store.set(cacheName, map);
      }
      return {
        addAll: vi.fn(async (urls: string[]) => {
          for (const u of urls) {
            map!.set(u, { status: 200, type: 'basic', url: u, clone: () => ({ url: u, cached: true }) });
          }
        }),
        put: vi.fn(async (reqOrUrl: string | { url: string }, res: unknown) => {
          map!.set(keyFromReq(reqOrUrl), res);
        }),
      };
    }),
    keys: vi.fn(async () => [...store.keys()]),
    delete: vi.fn(async (name: string) => store.delete(name)),
    match: vi.fn(async (reqOrUrl: string | { url: string }) => {
      const k = keyFromReq(reqOrUrl);
      for (const map of store.values()) {
        if (map.has(k)) return map.get(k);
        // Also normalize same-origin pathname match like CacheStorage does for '/' and '/index.html'
        try {
          const pathname = new URL(k, 'https://bvr.test').pathname;
          if (map.has(pathname)) return map.get(pathname);
        } catch {
          // ignore relative parse error
        }
      }
      return undefined;
    }),
  };

  const listeners: SwListenerMap = { install: [], activate: [], fetch: [] };
  const skipWaiting = vi.fn(async () => undefined);
  const claim = vi.fn(async () => undefined);

  const mockSelf = {
    location: { origin: 'https://bvr.test' },
    skipWaiting,
    clients: { claim },
    addEventListener: (type: keyof SwListenerMap, fn: SwListenerMap[keyof SwListenerMap][number]) => {
      (listeners[type] as unknown[]).push(fn);
    },
  };

  class MockResponse {
    status: number;
    statusText: string;
    body: unknown;
    type: string;
    constructor(body: unknown = null, init: { status?: number; statusText?: string; type?: string } = {}) {
      this.body = body;
      this.status = init.status ?? 200;
      this.statusText = init.statusText ?? 'OK';
      this.type = init.type ?? 'basic';
    }
    async text() {
      return String(this.body);
    }
    clone() {
      return new MockResponse(this.body, { status: this.status, statusText: this.statusText, type: this.type });
    }
    static error() {
      return new MockResponse(null, { status: 0, statusText: 'error', type: 'error' });
    }
  }

  const mockFetch = vi.fn();
  const fn = new Function('self', 'caches', 'fetch', 'Response', swSource);
  fn(mockSelf, mockCaches, mockFetch, MockResponse);

  return { listeners, store, mockCaches, mockFetch, skipWaiting, claim, MockResponse };
}

describe('Phase F7 — Network-First PWA Service Worker & Brand Icons', () => {
  it('validates manifest.webmanifest icon targets exist with valid PNG headers (89 50 4E 47) and exact dimensions', async () => {
    const { fs, path, cwd } = await loadNodeFsAndPath();
    const manifestPath = path.resolve(cwd, 'public', 'manifest.webmanifest');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      icons: Array<{ src: string; sizes: string; type: string }>;
    };

    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    for (const icon of manifest.icons) {
      const rel = icon.src.replace(/^\//, '');
      const abs = path.resolve(cwd, 'public', rel);
      expect(fs.existsSync(abs)).toBe(true);
      const bytes = fs.readFileSync(abs);
      expect(bytes[0]).toBe(0x89);
      expect(bytes[1]).toBe(0x50); // P
      expect(bytes[2]).toBe(0x4e); // N
      expect(bytes[3]).toBe(0x47); // G
      const dims = readPngDimensions(bytes);
      const [wStr, hStr] = icon.sizes.split('x');
      expect(`${dims.width}x${dims.height}`).toBe(`${wStr}x${hStr}`);
    }

    const appleTouchPath = path.resolve(cwd, 'public', 'icons', 'apple-touch-icon.png');
    expect(fs.existsSync(appleTouchPath)).toBe(true);
    const appleBytes = fs.readFileSync(appleTouchPath);
    expect([appleBytes[0], appleBytes[1], appleBytes[2], appleBytes[3]]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(readPngDimensions(appleBytes)).toEqual({ width: 180, height: 180 });

    const faviconSvgPath = path.resolve(cwd, 'public', 'favicon.svg');
    expect(fs.existsSync(faviconSvgPath)).toBe(true);
    expect(fs.readFileSync(faviconSvgPath, 'utf8')).toContain('#302314');
  });

  it('pre-caches shell on install, prunes old bvr-shell-* caches on activate, hard-bypasses non-GET/cross-origin//api/*, and serves Network-First with /index.html fallback', async () => {
    const { fs, path, cwd } = await loadNodeFsAndPath();
    const swSource = fs.readFileSync(path.resolve(cwd, 'public', 'sw.js'), 'utf8');
    const { listeners, store, mockFetch, skipWaiting, claim, MockResponse } = createSwHarness(swSource, {
      'bvr-shell-v0': { '/old.js': {} },
      'other-unrelated': { '/keep': {} },
    });

    // Install + Activate lifecycle
    const waitPromises: Array<Promise<unknown>> = [];
    listeners.install[0]!({ waitUntil: (p) => waitPromises.push(p) });
    await Promise.all(waitPromises);
    expect(skipWaiting).toHaveBeenCalledTimes(1);
    expect([...store.get('bvr-shell-v1')!.keys()]).toEqual([
      '/',
      '/index.html',
      '/manifest.webmanifest',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/favicon.svg',
      '/logo.webp',
    ]);

    waitPromises.length = 0;
    listeners.activate[0]!({ waitUntil: (p) => waitPromises.push(p) });
    await Promise.all(waitPromises);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(store.has('bvr-shell-v0')).toBe(false);
    expect(store.has('other-unrelated')).toBe(true);

    // Hard bypasses must NOT invoke event.respondWith
    const bypassCases = [
      { method: 'POST', url: 'https://bvr.test/checkout', mode: 'cors' },
      { method: 'GET', url: 'https://sdk.cashfree.com/js/v3/cashfree.js', mode: 'cors' },
      { method: 'GET', url: 'https://bvr.test/api/sse/stream?channel=counter', mode: 'cors' },
      { method: 'GET', url: 'https://bvr.test/api/store/availability', mode: 'cors' },
    ];
    for (const req of bypassCases) {
      const respondWith = vi.fn();
      listeners.fetch[0]!({ request: req, respondWith });
      expect(respondWith).not.toHaveBeenCalled();
    }

    // Navigation to /checkout uses Network-First when online, updating /index.html
    const freshShell = new MockResponse(FRESH_SHELL);
    mockFetch.mockResolvedValueOnce(freshShell);
    let navPromise: Promise<unknown> | null = null;
    listeners.fetch[0]!({
      request: { method: 'GET', url: 'https://bvr.test/checkout', mode: 'navigate' },
      respondWith: (p) => {
        navPromise = p;
      },
    });
    expect(navPromise).not.toBeNull();
    expect(await navPromise!).toBe(freshShell);
    expect((store.get('bvr-shell-v1')!.get('/index.html') as { body: string }).body).toBe(FRESH_SHELL);

    // Navigation to /order/:id does NOT store /order/* key in CacheStorage (zero-cache token guard)
    mockFetch.mockResolvedValueOnce(new MockResponse('order-html'));
    let orderPromise: Promise<unknown> | null = null;
    listeners.fetch[0]!({
      request: { method: 'GET', url: 'https://bvr.test/order/123?t=secret', mode: 'navigate' },
      respondWith: (p) => {
        orderPromise = p;
      },
    });
    await orderPromise!;
    expect(store.get('bvr-shell-v1')!.has('https://bvr.test/order/123?t=secret')).toBe(false);

    // Offline navigation to /delivery, never opened online, falls back to cached /index.html
    mockFetch.mockRejectedValueOnce(new Error('Network down'));
    let offlineNavPromise: Promise<unknown> | null = null;
    listeners.fetch[0]!({
      request: { method: 'GET', url: 'https://bvr.test/delivery', mode: 'navigate' },
      respondWith: (p) => {
        offlineNavPromise = p;
      },
    });
    const offlineResp = (await offlineNavPromise!) as { body: string };
    expect(offlineResp.body).toBe(FRESH_SHELL);

    // Static asset (/assets/*) caches online and falls back offline
    const assetResp = new MockResponse('delivery-chunk');
    mockFetch.mockResolvedValueOnce(assetResp);
    let assetPromise: Promise<unknown> | null = null;
    listeners.fetch[0]!({
      request: { method: 'GET', url: 'https://bvr.test/assets/delivery-123.js', mode: 'no-cors' },
      respondWith: (p) => {
        assetPromise = p;
      },
    });
    expect(await assetPromise!).toBe(assetResp);

    mockFetch.mockRejectedValueOnce(new Error('Network down'));
    let offlineAssetPromise: Promise<unknown> | null = null;
    listeners.fetch[0]!({
      request: { method: 'GET', url: 'https://bvr.test/assets/delivery-123.js', mode: 'no-cors' },
      respondWith: (p) => {
        offlineAssetPromise = p;
      },
    });
    expect(((await offlineAssetPromise!) as { body: string }).body).toBe('delivery-chunk');
  });

  // Slice 3.6a audit fix (P1): since 3.5 the 5 KYC pages are their own static HTML (Caddy try_files, C2:L569). A
  // visit to one must never become the offline shell, or an offline reload of /delivery (RT-04 dead zone) would show
  // the About page.
  it('never stores a pre-rendered KYC page as the offline shell; the marker matches index.html and the KYC renderer', async () => {
    const { fs, path, cwd } = await loadNodeFsAndPath();
    const swSource = fs.readFileSync(path.resolve(cwd, 'public', 'sw.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.resolve(cwd, 'index.html'), 'utf8');
    const { renderKycDocument } = await import('../legal/prerenderEntry');
    const marker = '<div id="root"></div>';
    expect(swSource).toContain(`'${marker}'`);
    expect(indexHtml).toContain(marker);

    const { listeners, store, mockFetch, MockResponse } = createSwHarness(swSource);
    const navigate = async (url: string) => {
      let p: Promise<unknown> | null = null;
      listeners.fetch[0]!({ request: { method: 'GET', url, mode: 'navigate' }, respondWith: (r) => (p = r) });
      return (await p!) as { body: string };
    };

    mockFetch.mockResolvedValueOnce(new MockResponse(FRESH_SHELL));
    await navigate('https://bvr.test/');
    for (const view of ['about', 'contact', 'privacy-policy', 'terms', 'refund-policy'] as const) {
      const kycHtml = renderKycDocument(view, '/assets/index-abc.css');
      expect(kycHtml).not.toContain(marker);
      mockFetch.mockResolvedValueOnce(new MockResponse(kycHtml));
      expect((await navigate(`https://bvr.test/${view}`)).body).toBe(kycHtml);
    }
    expect((store.get('bvr-shell-v1')!.get('/index.html') as { body: string }).body).toBe(FRESH_SHELL);

    mockFetch.mockRejectedValueOnce(new Error('Network down'));
    expect((await navigate('https://bvr.test/delivery')).body).toBe(FRESH_SHELL);
  });

  // BD-131: four staff apps and the customer app share one worker; offline, each must get its own page.
  it('keeps one offline shell per app, stores no shell under the wrong app, and keeps the manifests for offline', async () => {
    const { fs, path, cwd } = await loadNodeFsAndPath();
    const { listeners, store, mockFetch, MockResponse } = createSwHarness(fs.readFileSync(path.resolve(cwd, 'public', 'sw.js'), 'utf8'));
    const get = async (url: string, answer: string | null, mode = 'navigate') => {
      if (answer === null) mockFetch.mockRejectedValueOnce(new Error('Network down'));
      else mockFetch.mockResolvedValueOnce(new MockResponse(answer));
      let p: Promise<unknown> | null = null;
      listeners.fetch[0]!({ request: { method: 'GET', url, mode }, respondWith: (r) => (p = r) });
      return ((await p!) as { body: string }).body;
    };
    await get('https://bvr.test/', FRESH_SHELL);
    await get('https://bvr.test/delivery/history', DELIVERY_SHELL);
    await get('https://bvr.test/admin', shellFor('manifest-admin'));
    expect(await get('https://bvr.test/delivery', null)).toBe(DELIVERY_SHELL);
    expect(await get('https://bvr.test/admin/menu', null)).toBe(shellFor('manifest-admin'));
    expect(await get('https://bvr.test/checkout', null)).toBe(FRESH_SHELL);

    // An unknown staff page gets the customer fallback from Caddy; the old sign-in pages carry no manifest at all.
    await get('https://bvr.test/delivery/no-such-page', FRESH_SHELL);
    await get('https://bvr.test/staff/login', '<html><body><div id="root"></div></body></html>');
    expect(await get('https://bvr.test/delivery', null)).toBe(DELIVERY_SHELL);
    expect(await get('https://bvr.test/', null)).toBe(FRESH_SHELL);
    // The live cache name must stay: a new one would delete a rider's offline files on update (RT-04).
    expect([...store.keys()]).toEqual(['bvr-shell-v1']);

    await get('https://bvr.test/manifest-delivery.webmanifest', '{"id":"/delivery"}', 'cors');
    expect(await get('https://bvr.test/manifest-delivery.webmanifest', null, 'cors')).toBe('{"id":"/delivery"}');
  });
});
