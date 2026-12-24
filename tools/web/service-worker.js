/*
 * Lets the till open without the internet. The build fills in VERSION and FILES (tools/web/build.mjs).
 * It keeps only the app's own files: never an answer from the API, so nothing on the screen can be an old one in disguise.
 */
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `till-${VERSION}`;
/** How long opening the till waits for a slow connection before it uses the saved copy. */
const PATIENCE_MS = 4000;

self.addEventListener('install', (event) => {
  // All files or none: a half-saved version is thrown away and the previous one stays.
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith('till-') && name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

async function openPage(request) {
  const saved = () => caches.match('/', { cacheName: CACHE });
  const giveUp = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS));
  try {
    const answer = await Promise.race([fetch(request), giveUp]);
    if (answer && answer.ok) return answer;
    return (await saved()) || answer || fetch(request);
  } catch {
    return (await saved()) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') event.respondWith(openPage(request));
  else if (FILES.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then((saved) => saved || fetch(request)));
  }
});
