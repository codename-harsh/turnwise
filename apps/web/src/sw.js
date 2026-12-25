/* Keeps the desk usable without internet and shows alerts while the page is closed. */
const FILES = self.__FILES__;
const CACHE = `turnwise-${FILES.join('').split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)}`;
const SHELL = '/desk';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([SHELL, '/icon.svg', '/badge.png', ...FILES])).then(() => self.skipWaiting()));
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
  event.waitUntil(show(event.data.json()));
});

async function show({ title, body, url, tag, loud = true, at = 0, number = null, quiet = '' }) {
  const [shown] = await self.registration.getNotifications({ tag });
  // A slow older line must not replace a newer one. Something is already on the screen, as browsers require.
  if (!loud && shown && shown.data.at > at) return;
  const picture = { icon: '/icon-192.png', badge: '/badge.png' };
  try {
    if (number) Object.assign(picture, { icon: await draw(number, '#04130c', '#38f2a5'), badge: await draw(number, '#fff') });
  } catch { /* the plain icons are fine */ }
  await self.registration.showNotification(title, {
    body, tag, ...picture, data: { url, at }, requireInteraction: true,
    ...(loud ? { renotify: true, vibrate: [300, 150, 300] } : { silent: true }),
    ...(quiet && !loud && { actions: [{ action: 'quiet', title: quiet }] }),
  });
}

/** The current token number as an icon, so it can be read at the top of the phone without opening anything. */
async function draw(text, ink, ground) {
  const canvas = new OffscreenCanvas(96, 96), pen = canvas.getContext('2d');
  if (ground) { pen.fillStyle = ground; pen.fillRect(0, 0, 96, 96); }
  pen.fillStyle = ink;
  pen.textAlign = 'center';
  pen.textBaseline = 'middle';
  pen.font = `800 ${text.length < 3 ? 76 : text.length < 4 ? 54 : 40}px sans-serif-condensed, sans-serif`;
  pen.fillText(text, 48, 52, 92);
  const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url } = event.notification.data;
  if (event.action === 'quiet') {
    event.waitUntil(fetch(`/api${url}/alerts/quiet`, { method: 'POST' }));
    return;
  }
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then((open) => {
    const page = open.find((c) => new URL(c.url).pathname === url);
    return page ? page.focus() : self.clients.openWindow(url);
  }));
});
