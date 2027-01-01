/**
 * Service worker regression tests. The bug: v1 precached only the HTML
 * shell, not Vite's hashed JS/CSS, so going offline after a single online
 * visit stuck on the boot screen. These tests run public/sw.js against
 * mocked Cache Storage + fetch and assert the one-visit offline contract.
 */
import { describe, expect, it } from 'vitest';
// Raw source of the real worker file (vite/client types cover ?raw).
import SW_SOURCE from '../public/sw.js?raw';

const ORIGIN = 'https://majlis.example';

function indexHtml(jsHash: string, cssHash: string): string {
  return `<!doctype html><html lang="ar" dir="rtl"><head>
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" href="/icons/icon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/icons/icon-192.png" />
    <script src="https://cdn.example.com/foreign.js"></script>
    <script type="module" crossorigin src="/assets/index-${jsHash}.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-${cssHash}.css">
  </head><body><div class="boot"><h1>كشات</h1></div></body></html>`;
}

const MANIFEST = JSON.stringify({
  name: 'كشات',
  icons: [
    { src: '/icons/icon.svg', sizes: 'any' },
    { src: '/icons/icon-192.png', sizes: '192x192' },
    { src: '/icons/icon-512.png', sizes: '512x512' },
    { src: '/icons/icon-maskable-512.png', sizes: '512x512' },
    { src: '/icons/icon-extra-96.png', sizes: '96x96' },
  ],
});

type Route = () => Response;

class MockCache {
  store = new Map<string, Response>();
  private keyOf(key: string | { url: string }, ignoreSearch = false): string {
    const raw = typeof key === 'string' ? key : key.url;
    const url = new URL(raw, ORIGIN);
    return ignoreSearch ? url.pathname : url.pathname + url.search;
  }
  async put(key: string | { url: string }, res: Response): Promise<void> {
    this.store.set(this.keyOf(key), res.clone());
  }
  async match(
    key: string | { url: string },
    opts?: { ignoreSearch?: boolean },
  ): Promise<Response | undefined> {
    const hit = this.store.get(this.keyOf(key, opts?.ignoreSearch));
    return hit?.clone();
  }
  async keys(): Promise<Array<{ url: string }>> {
    return [...this.store.keys()].map((k) => ({ url: `${ORIGIN}${k}` }));
  }
  async delete(key: string | { url: string }): Promise<boolean> {
    return this.store.delete(this.keyOf(key));
  }
  async add(url: string): Promise<void> {
    throw new Error(`cache.add not expected in this SW (${url})`);
  }
}

class MockCacheStorage {
  caches = new Map<string, MockCache>();
  async open(name: string): Promise<MockCache> {
    let cache = this.caches.get(name);
    if (!cache) {
      cache = new MockCache();
      this.caches.set(name, cache);
    }
    return cache;
  }
  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }
  async match(key: string): Promise<Response | undefined> {
    for (const cache of this.caches.values()) {
      const hit = await cache.match(key);
      if (hit) return hit;
    }
    return undefined;
  }
}

interface Harness {
  storage: MockCacheStorage;
  routes: Map<string, Route>;
  fetchCalls: string[];
  setOffline(value: boolean): void;
  dispatch(type: string, event: Record<string, unknown>): Promise<void>;
  fetchEvent(request: { url: string; method?: string; mode?: string }): Promise<Response | null>;
  skipWaitingCalled: () => boolean;
  claimCalled: () => boolean;
}

function loadServiceWorker(): Harness {
  const storage = new MockCacheStorage();
  const routes = new Map<string, Route>();
  const fetchCalls: string[] = [];
  let offline = false;
  let skipWaiting = false;
  let claimed = false;
  const listeners = new Map<string, (event: never) => void>();

  const fetchMock = async (input: string | { url: string }): Promise<Response> => {
    const raw = typeof input === 'string' ? input : input.url;
    const url = new URL(raw, ORIGIN);
    fetchCalls.push(url.pathname);
    if (offline) throw new TypeError('network offline');
    const route = routes.get(url.pathname);
    if (!route) return new Response('not found', { status: 404 });
    return route();
  };

  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (event: never) => void) => listeners.set(type, fn),
    skipWaiting: async () => {
      skipWaiting = true;
    },
    clients: {
      claim: async () => {
        claimed = true;
      },
    },
  };

  // Execute the worker source with only the SW globals it is allowed to see.
  const runWorker = new Function('self', 'caches', 'fetch', 'URL', 'Response', 'console', SW_SOURCE);
  runWorker(self, storage, fetchMock, URL, Response, console);

  async function dispatch(type: string, event: Record<string, unknown>): Promise<void> {
    const waits: Promise<unknown>[] = [];
    const evt = {
      ...event,
      waitUntil: (p: Promise<unknown>) => waits.push(Promise.resolve(p)),
    };
    const listener = listeners.get(type);
    if (!listener) throw new Error(`no ${type} listener registered`);
    listener(evt as never);
    await Promise.all(waits);
    // respondWith promises may schedule further waitUntil work; flush again.
    await Promise.all(waits);
  }

  return {
    storage,
    routes,
    fetchCalls,
    setOffline: (value) => {
      offline = value;
    },
    dispatch,
    async fetchEvent(request) {
      let response: Promise<Response> | null = null;
      await dispatch('fetch', {
        request: { method: 'GET', mode: 'cors', ...request },
        respondWith: (p: Promise<Response>) => {
          response = Promise.resolve(p);
        },
      });
      return response ? await response : null;
    },
    skipWaitingCalled: () => skipWaiting,
    claimCalled: () => claimed,
  };
}

function serveApp(harness: Harness, jsHash = 'AbC123', cssHash = 'XyZ789'): void {
  harness.routes.set('/index.html', () => new Response(indexHtml(jsHash, cssHash), { status: 200 }));
  harness.routes.set('/', () => new Response(indexHtml(jsHash, cssHash), { status: 200 }));
  harness.routes.set(`/assets/index-${jsHash}.js`, () => new Response(`JS:${jsHash}`, { status: 200 }));
  harness.routes.set(`/assets/index-${cssHash}.css`, () => new Response(`CSS:${cssHash}`, { status: 200 }));
  harness.routes.set('/manifest.webmanifest', () => new Response(MANIFEST, { status: 200 }));
  for (const icon of ['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'icon-extra-96.png']) {
    harness.routes.set(`/icons/${icon}`, () => new Response(`ICON:${icon}`, { status: 200 }));
  }
}

async function cachedPaths(harness: Harness): Promise<string[]> {
  const names = await harness.storage.keys();
  expect(names).toHaveLength(1);
  const cache = await harness.storage.open(names[0]!);
  return [...cache.store.keys()].sort();
}

describe('service worker precache (one online visit → offline boot)', () => {
  it('install precaches shell, hashed JS/CSS parsed from index.html, manifest and icons', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    await harness.dispatch('install', {});

    expect(harness.skipWaitingCalled()).toBe(true);
    expect(await harness.storage.keys()).toEqual(['keshat-v10']);
    const paths = await cachedPaths(harness);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/',
        '/index.html',
        '/assets/index-AbC123.js',
        '/assets/index-XyZ789.css',
        '/manifest.webmanifest',
        '/icons/icon.svg',
        '/icons/icon-192.png',
        '/icons/icon-512.png',
        '/icons/icon-maskable-512.png',
        '/icons/icon-extra-96.png', // only reachable via manifest parsing
      ]),
    );
    // Cross-origin references are never precached or fetched.
    expect(harness.fetchCalls).not.toContain('/foreign.js');
    expect(paths.some((p) => p.includes('foreign'))).toBe(false);
  });

  it('after one online visit, offline navigation and assets load from cache', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    await harness.dispatch('install', {});
    await harness.dispatch('activate', {});
    expect(harness.claimCalled()).toBe(true);

    harness.setOffline(true);
    const nav = await harness.fetchEvent({ url: `${ORIGIN}/`, mode: 'navigate' });
    expect(nav?.status).toBe(200);
    expect(await nav?.text()).toContain('كشات');

    // Deep-link navigation offline falls back to the cached shell too.
    const deep = await harness.fetchEvent({ url: `${ORIGIN}/table/42`, mode: 'navigate' });
    expect(deep?.status).toBe(200);
    expect(await deep?.text()).toContain('/assets/index-AbC123.js');

    const js = await harness.fetchEvent({ url: `${ORIGIN}/assets/index-AbC123.js` });
    expect(await js?.text()).toBe('JS:AbC123');
    const css = await harness.fetchEvent({ url: `${ORIGIN}/assets/index-XyZ789.css` });
    expect(await css?.text()).toBe('CSS:XyZ789');
  });

  it('install refuses to activate a half-cached shell (critical asset 404)', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    harness.routes.delete('/assets/index-AbC123.js'); // deploy race: asset missing
    await expect(harness.dispatch('install', {})).rejects.toThrow(/critical assets/);
    expect(harness.skipWaitingCalled()).toBe(false);
  });

  it('a missing icon does not block install', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    harness.routes.delete('/icons/icon-extra-96.png');
    await harness.dispatch('install', {});
    expect(harness.skipWaitingCalled()).toBe(true);
    const paths = await cachedPaths(harness);
    expect(paths).toContain('/assets/index-AbC123.js');
    expect(paths).not.toContain('/icons/icon-extra-96.png');
  });
});

describe('service worker updates and fetch strategy', () => {
  it('online navigation refreshes the shell and precaches newly hashed assets', async () => {
    const harness = loadServiceWorker();
    serveApp(harness, 'Old111', 'Old222');
    await harness.dispatch('install', {});

    // New deploy: index.html now references different hashed assets.
    serveApp(harness, 'New333', 'New444');
    const nav = await harness.fetchEvent({ url: `${ORIGIN}/`, mode: 'navigate' });
    expect(await nav?.text()).toContain('/assets/index-New333.js');

    harness.setOffline(true);
    const offlineNav = await harness.fetchEvent({ url: `${ORIGIN}/`, mode: 'navigate' });
    expect(await offlineNav?.text()).toContain('/assets/index-New333.js');
    const js = await harness.fetchEvent({ url: `${ORIGIN}/assets/index-New333.js` });
    expect(await js?.text()).toBe('JS:New333');
  });

  it('activate deletes old majlis caches, keeps current and unrelated caches', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    await harness.storage.open('majlis-chess-v1');
    await harness.storage.open('someone-elses-cache');
    await harness.dispatch('install', {});
    await harness.dispatch('activate', {});
    expect((await harness.storage.keys()).sort()).toEqual([
      'keshat-v10',
      'someone-elses-cache',
    ]);
    expect(harness.claimCalled()).toBe(true);
  });

  it('assets are cache-first: no network call on a hit', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    await harness.dispatch('install', {});
    const callsBefore = harness.fetchCalls.length;
    const js = await harness.fetchEvent({ url: `${ORIGIN}/assets/index-AbC123.js` });
    expect(await js?.text()).toBe('JS:AbC123');
    expect(harness.fetchCalls.length).toBe(callsBefore);
  });

  it('uncached asset offline returns 504 instead of rejecting', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    await harness.dispatch('install', {});
    harness.setOffline(true);
    const res = await harness.fetchEvent({ url: `${ORIGIN}/assets/index-Nope00.js` });
    expect(res?.status).toBe(504);
  });

  it('navigation offline with nothing cached returns an honest 503', async () => {
    const harness = loadServiceWorker();
    harness.setOffline(true);
    const res = await harness.fetchEvent({ url: `${ORIGIN}/`, mode: 'navigate' });
    expect(res?.status).toBe(503);
    expect(await res?.text()).toContain('غير متاح');
  });

  it('non-GET and cross-origin requests are not intercepted', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    await harness.dispatch('install', {});
    expect(await harness.fetchEvent({ url: `${ORIGIN}/api/move`, method: 'POST' })).toBeNull();
    expect(await harness.fetchEvent({ url: 'https://cdn.example.com/lib.js' })).toBeNull();
  });

  it('SKIP_WAITING message forces activation', async () => {
    const harness = loadServiceWorker();
    await harness.dispatch('message', { data: { type: 'SKIP_WAITING' } });
    expect(harness.skipWaitingCalled()).toBe(true);
  });

  it('never intercepts or caches /api/me, /api/tables, or /api/tables/:code across users', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    await harness.dispatch('install', {});
    await harness.dispatch('activate', {});

    const apiPaths = [
      `${ORIGIN}/api/me`,
      `${ORIGIN}/api/tables`,
      `${ORIGIN}/api/tables/ABC234`,
      `${ORIGIN}/api/games`,
    ];
    for (const url of apiPaths) {
      // Returning null means event.respondWith was NOT called — request goes straight to network.
      expect(await harness.fetchEvent({ url, method: 'GET' })).toBeNull();
    }
    const cache = await harness.storage.open('keshat-v10');
    const storedKeys = [...cache.store.keys()];
    expect(storedKeys.some((k) => k.startsWith('/api/'))).toBe(false);
  });

  it('activate purges legacy /api/* entries from the active cache', async () => {
    const harness = loadServiceWorker();
    serveApp(harness);
    const cache = await harness.storage.open('keshat-v10');
    await cache.put('/api/me', new Response('{"user":"alice"}', { status: 200 }));
    await cache.put('/api/tables', new Response('{"tables":[]}', { status: 200 }));
    await cache.put('/assets/keep.js', new Response('ok', { status: 200 }));

    await harness.dispatch('activate', {});
    expect(await cache.match('/api/me')).toBeUndefined();
    expect(await cache.match('/api/tables')).toBeUndefined();
    expect(await cache.match('/assets/keep.js')).toBeDefined();
  });
});
