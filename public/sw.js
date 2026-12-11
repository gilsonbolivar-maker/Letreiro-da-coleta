/* Service worker do Letreiro de Coletas URA (GitHub Pages: /Letreiro-da-coleta/) */
const VERSION = 'v2';
const CACHE = 'ura-letreiro-' + VERSION;
const SCOPE_URL = new URL(self.registration.scope);
const rel = (p) => new URL(p, SCOPE_URL).href;

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
].map(rel);

async function precacheShell() {
  const cache = await caches.open(CACHE);
  await Promise.all(
    SHELL.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res.ok) await cache.put(url, res);
      } catch (e) {
        /* offline durante a instalação */
      }
    })
  );
  try {
    const res = await fetch(rel('./index.html'), { cache: 'reload' });
    if (res.ok) {
      const html = await res.text();
      const urls = [];
      const re = /(?:src|href)="([^"]+)"/g;
      let m;
      while ((m = re.exec(html))) {
        const u = new URL(m[1], rel('./index.html'));
        if (u.origin === self.location.origin && u.pathname.startsWith(SCOPE_URL.pathname)) urls.push(u.href);
      }
      await Promise.all(
        urls.map(async (u) => {
          try {
            const r = await fetch(u, { cache: 'reload' });
            if (r.ok) await cache.put(u, r);
          } catch (e) {}
        })
      );
    }
  } catch (e) {}
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ura-letreiro-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function networkFirstNavigation(request) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) cache.put(rel('./index.html'), fresh.clone());
    return fresh;
  } catch (e) {
    const cached = (await cache.match(rel('./index.html'))) || (await cache.match(rel('./')));
    if (cached) return cached;
    return new Response('Sem conexão e sem cópia salva.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((res) => {
      if (res && res.ok) cache.put(request, res.clone());
      return res;
    })
    .catch(() => undefined);
  if (cached) return cached;
  const fresh = await network;
  if (fresh) return fresh;
  return new Response('', { status: 504, statusText: 'Offline' });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    if (url.origin === self.location.origin) event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (url.origin === self.location.origin && url.pathname.startsWith(SCOPE_URL.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
