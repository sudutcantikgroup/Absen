// Service worker Absen Online: menyimpan tampilan aplikasi supaya cepat terbuka,
// dan menampilkan notifikasi (tugas, pengajuan, cashbon, slip gaji) walaupun aplikasi sedang ditutup.
// Data absen selalu diambil langsung dari server (tidak disimpan di cache).
// Naikkan angka VERSI setiap kali file aplikasi diubah.
const VERSI = 'absen-v4-10-0';
const FILES = ['./', './index.html', './config.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSI).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSI).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Ambil versi terbaru dari internet dulu; kalau offline, pakai yang tersimpan.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.indexOf('/api/') === 0) return;
  e.respondWith(
    fetch(e.request).then(res => {
      const salin = res.clone();
      caches.open(VERSI).then(c => c.put(e.request, salin));
      return res;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});

// ---------- notifikasi ----------
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { judul: 'Absen Online', isi: e.data ? e.data.text() : '' }; }
  const judul = d.judul || 'Absen Online';
  const tugas = [
    self.registration.showNotification(judul, {
      body: d.isi || '',
      icon: 'icons/icon-192.png',
      tag: d.tag || d.id || undefined,
      renotify: !!d.tag,
      data: { tab: d.tab || '', id: d.id || '' },
    }),
    // aplikasi yang sedang terbuka ikut memperbarui lonceng
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => cs.forEach(c => c.postMessage({ notif: d }))),
  ];
  if (d.belum && self.navigator && self.navigator.setAppBadge) tugas.push(self.navigator.setAppBadge(d.belum).catch(() => {}));
  e.waitUntil(Promise.all(tugas));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const tab = (e.notification.data || {}).tab || '';
  const url = new URL('./index.html' + (tab ? '#' + tab : ''), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.filter(x => x.url.indexOf(self.registration.scope) === 0)[0];
    if (c) { c.postMessage({ buka: tab }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
