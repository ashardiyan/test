/* Al Rehman Electronics PWA service worker
 * v56 — reliable offline shell + runtime caching for static resources.
 *
 * Place this file in the SAME directory as index.html.
 */
'use strict';

const VERSION = 'v56';
const CACHE_PREFIX = 'are-electronics-pwa-';
const SHELL_CACHE = CACHE_PREFIX + 'shell-' + VERSION;
const RUNTIME_CACHE = CACHE_PREFIX + 'runtime-' + VERSION;
const APP_SHELL_URL = new URL('./index.html', self.registration.scope).href;
const MAX_RUNTIME_ENTRIES = 100;

function isStaticAsset(request, url) {
  const destination = request.destination;
  if (!['style', 'script', 'image', 'font', 'manifest'].includes(destination)) {
    return false;
  }

  // Never cache API endpoints or authenticated cloud data responses.
  if (url.hostname === 'api.github.com' ||
      url.pathname.includes('/repos/') && url.hostname.endsWith('github.com')) {
    return false;
  }

  return true;
}

async function trimRuntimeCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_RUNTIME_ENTRIES) return;
  const removeCount = keys.length - MAX_RUNTIME_ENTRIES;
  for (const key of keys.slice(0, removeCount)) {
    await cache.delete(key);
  }
}

async function cacheResponse(cacheName, request, response) {
  if (!response) return;
  const cacheable = response.type === 'opaque' ||
    (response.status === 200 && (response.type === 'basic' || response.type === 'cors'));
  if (!cacheable) return;

  const cache = await caches.open(cacheName);
  await cache.put(request, response.clone());
  if (cacheName === RUNTIME_CACHE) {
    await trimRuntimeCache(cache);
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const request = new Request(APP_SHELL_URL, { cache: 'reload' });
    const response = await fetch(request);
    if (!response || !response.ok) {
      throw new Error('Could not cache the app shell during installation.');
    }
    await cache.put(APP_SHELL_URL, response.clone());
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.map(name => {
      if ((name.startsWith(CACHE_PREFIX) &&
           name !== SHELL_CACHE &&
           name !== RUNTIME_CACHE) ||
          name.startsWith('local-dealer-cache-')) {
        return caches.delete(name);
      }
      return Promise.resolve(false);
    }));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Navigation: try the latest app online, then fall back to the cached HTML.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const networkRequest = new Request(request, { cache: 'no-cache' });
        const response = await fetch(networkRequest);
        if (response && response.ok && response.type === 'basic') {
          await cacheResponse(SHELL_CACHE, APP_SHELL_URL, response);
        }
        return response;
      } catch (_) {
        const shellCache = await caches.open(SHELL_CACHE);
        const cached = await shellCache.match(APP_SHELL_URL);
        if (cached) return cached;
        return new Response(
          '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title><body style="font:16px system-ui;padding:24px;background:#101820;color:#fff"><h2>Al Rehman Electronics</h2><p>The app has not been cached on this device yet. Connect to the internet once and reopen the app.</p></body></html>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' }, status: 503 }
        );
      }
    })());
    return;
  }

  // Static assets (same-origin or public cross-origin fonts/images) use
  // cache-first so previously viewed UI remains usable offline.
  if (isStaticAsset(request, url)) {
    event.respondWith((async () => {
      const runtimeCache = await caches.open(RUNTIME_CACHE);
      const cached = await runtimeCache.match(request);
      if (cached) {
        // Refresh the cache opportunistically while returning the saved asset.
        fetch(request).then(response => cacheResponse(RUNTIME_CACHE, request, response))
          .catch(() => {});
        return cached;
      }

      try {
        const response = await fetch(request);
        await cacheResponse(RUNTIME_CACHE, request, response);
        return response;
      } catch (_) {
        return new Response('', {
          status: 504,
          statusText: 'Offline resource unavailable'
        });
      }
    })());
    return;
  }

  // All other requests, including GitHub REST API and sync operations, stay
  // network-only. The app's IndexedDB data remains locally available offline.
});
