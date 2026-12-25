/* Keeps the desk usable without internet and shows alerts while the page is closed. */
const FILES = self.__FILES__;
const CACHE = `turnwise-${FILES.join('').split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)}`;
const SHELL = '/desk';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([SHELL, '/icon.svg', ...FILES])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    // Fresh page when there is internet, saved page when there is not.
    event.respondWith(fetch(request).catch(() => caches.match(SHELL)));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((hit) => hit || fetch(request)));
  }
});

self.addEventListener('push', (event) => {
  const { title, body, url, tag } = event.data.json();
  event.waitUntil(self.registration.showNotification(title, {
    body, tag, data: { url }, icon: '/icon-192.png', badge: '/icon-192.png', requireInteraction: true, vibrate: [300, 150, 300],
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url } = event.notification.data;
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then((open) => {
    const page = open.find((c) => new URL(c.url).pathname === url);
    return page ? page.focus() : self.clients.openWindow(url);
  }));
});
