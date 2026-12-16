// 오프라인에서도 열리도록 앱 파일을 저장해 둠 (상담 기록은 여기 저장하지 않음 — IndexedDB에 암호화해서 둠)
const CACHE = 'sgb-counsel-v3';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'sync.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-192.png', 'icon-maskable-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('oauth.html')) return; // 구글·드라이브 요청은 그대로
  // 새 버전을 먼저 받아 보고, 안 되면(오프라인) 저장해 둔 것
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
