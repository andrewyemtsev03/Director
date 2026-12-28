// Shows Director's notifications on the phone. It keeps nothing: every page comes fresh from the computer.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'Director AI', { body: d.body || '', tag: d.tag || 'director', icon: '/phone.png', data: { project: d.project } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const id = e.notification.data?.project;
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (open) { open.postMessage({ project: id }); return open.focus(); }
    return self.clients.openWindow(id ? `/?game=${encodeURIComponent(id)}` : '/');
  })());
});
