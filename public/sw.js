/* كشات — service worker.
 *
 * Offline contract: after ONE online visit the whole app must load offline.
 * Vite emits hashed asset names (/assets/index-<hash>.js), so the shell list
 * alone is not enough — on install we fetch index.html, parse every
 * same-origin script/link URL out of it, and precache those exact hashed
 * files plus the manifest and its icons. (v1 only precached the HTML shell;
 * the JS/CSS were runtime-cached only if the page happened to load under SW
 * control, so a first-visit-then-offline reload stuck on the boot screen.)
 *
 * Bump VERSION on every release that must bust old caches. A new index.html
 * points at new hashed assets; navigations are network-first, so updates
 * land on the next online load and the freshly referenced assets are
 * precached in the background for offline use.
 */
const VERSION = 'keshat-v18';
const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/logo-identity.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];

function isApiPath(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/** Same-origin asset URLs referenced by an HTML document (script/link/img). */
function assetUrlsFromHtml(html) {
  const urls = new Set();
  const attrRe = /(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = attrRe.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('data:') || raw.startsWith('blob:')) continue;
    let url;
    try {
      url = new URL(raw, self.location.origin);
    } catch {
      continue;
    }
    if (url.origin !== self.location.origin) continue;
    if (url.pathname === '/sw.js') continue; // never cache the worker itself
    if (isApiPath(url.pathname)) continue; // never cache dynamic API routes
    urls.add(url.pathname + url.search);
  }
  return urls;
}

/** Icon URLs declared in the web app manifest (best effort). */
async function iconUrlsFromManifest() {
  try {
    const res = await fetch('/manifest.webmanifest', { cache: 'reload' });
    if (!res.ok) return [];
    const manifest = await res.json();
    if (!Array.isArray(manifest.icons)) return [];
    return manifest.icons
      .map((icon) => icon && icon.src)
      .filter((src) => typeof src === 'string' && src.length > 0)
      .map((src) => new URL(src, self.location.origin))
      .filter((url) => url.origin === self.location.origin)
      .map((url) => url.pathname + url.search);
  } catch {
    return [];
  }
}

/**
 * Cache every URL, tolerating individual failures (one missing icon must not
 * nuke the whole precache the way cache.addAll would). Returns the URLs that
 * failed so the caller can decide whether the precache is good enough.
 */
async function cacheAll(cache, urls) {
  const results = await Promise.allSettled(
    [...urls].map(async (url) => {
      const res = await fetch(url, { cache: 'reload' });
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      await cache.put(url, res);
    }),
  );
  const failed = [];
  results.forEach((result, i) => {
    if (result.status === 'rejected') failed.push([...urls][i]);
  });
  return failed;
}

/**
 * Precache the app shell and everything index.html references.
 * Throws if the shell document or any JS/CSS it references cannot be cached:
 * installing a half-cached worker would strand the user on the boot screen
 * offline, whereas a failed install simply retries on the next visit (and
 * any previous worker keeps serving meanwhile).
 */
async function precache() {
  const cache = await caches.open(VERSION);
  const indexRes = await fetch('/index.html', { cache: 'reload' });
  if (!indexRes.ok) throw new Error(`index.html: HTTP ${indexRes.status}`);
  const html = await indexRes.clone().text();
  await cache.put('/index.html', indexRes.clone());
  await cache.put('/', indexRes);

  const referenced = assetUrlsFromHtml(html);
  const icons = await iconUrlsFromManifest();
  const urls = new Set([...SHELL, ...referenced, ...icons]);
  urls.delete('/');
  urls.delete('/index.html'); // already stored above, byte-identical
  const failed = await cacheAll(cache, urls);

  const critical = failed.filter(
    (url) => referenced.has(url) && /\.(?:js|css)(?:\?|$)/.test(url),
  );
  if (critical.length > 0) {
    throw new Error(`precache failed for critical assets: ${critical.join(', ')}`);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => (key.startsWith('keshat-') || key.startsWith('majlis-chess-')) && key !== VERSION)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(async () => {
        // Defense in depth: remove any previously cached /api/ entries in the current cache.
        const cache = await caches.open(VERSION);
        if (typeof cache.keys === 'function' && typeof cache.delete === 'function') {
          const entries = await cache.keys();
          await Promise.all(
            entries
              .filter((req) => {
                try {
                  return isApiPath(new URL(req.url || req, self.location.origin).pathname);
                } catch {
                  return false;
                }
              })
              .map((req) => cache.delete(req)),
          );
        }
      })
      .then(() => self.clients.claim()),
  );
});

// Let the page force an update to take over immediately if it ever needs to.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept or cache dynamic API requests (auth, profile, tables, tickets, games).
  if (isApiPath(url.pathname)) return;

  // Page navigations: network first so updates land, cached shell offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const forCache = res.clone();
            const forParse = res.clone();
            event.waitUntil(
              (async () => {
                const cache = await caches.open(VERSION);
                await cache.put('/index.html', forCache);
                // A deploy may have renamed the hashed assets: precache the
                // ones this fresh shell references so the next offline load
                // still boots, even if this load is interrupted.
                const html = await forParse.text();
                const missing = [];
                for (const asset of assetUrlsFromHtml(html)) {
                  if (!(await cache.match(asset, { ignoreVary: true }))) missing.push(asset);
                }
                if (missing.length > 0) await cacheAll(cache, missing);
              })().catch(() => {}),
            );
          }
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(VERSION);
          const shell =
            (await cache.match('/index.html', { ignoreSearch: true, ignoreVary: true })) ||
            (await cache.match('/', { ignoreSearch: true, ignoreVary: true }));
          return (
            shell ||
            new Response('كشات غير متاح دون اتصال بعد. / Keshat is not available offline yet.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          );
        }),
    );
    return;
  }

  // Everything else same-origin (hashed assets, icons, manifest):
  // cache-first, then network and store for next time. Hashed asset names
  // make cache-first safe; a new deploy references new names.
  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: false, ignoreVary: true });
      if (cached) return cached;
      try {
        const res = await fetch(request);
        if (res.ok && !isApiPath(url.pathname)) {
          event.waitUntil(cache.put(request, res.clone()));
        }
        return res;
      } catch {
        return new Response('', { status: 504, statusText: 'Offline and not cached' });
      }
    }),
  );
});
