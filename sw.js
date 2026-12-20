// 앱 껍데기(정적 파일)만 캐시: 네트워크 우선, 오프라인일 때만 캐시 사용
// - 같은 출처의 GET 중 성공(200) 응답만 저장. 오류 응답·다른 출처(Firebase·Google)·데이터는 저장하지 않음
// - 새 버전은 바로 바꾸지 않고 앱이 '새 버전' 안내를 띄움 → 사용자가 누르면 교체(입력 중인 내용 보호)
const CACHE = 'deaf-mission-v10';
const STATIC = /\.(?:html|js|css|webmanifest|png|svg|ico|json)$/;

self.addEventListener('install', () => {
  // 처음 설치(이전 버전 없음)면 바로 사용, 업데이트면 앱이 허락할 때까지 대기
  if (!self.registration.active) self.skipWaiting();
});
self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith('deaf-mission-') && k !== CACHE).map((k) => caches.delete(k)));
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const isPage = req.mode === 'navigate';
  if (!isPage && !STATIC.test(url.pathname)) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok && res.type === 'basic' && !/no-store/.test(res.headers.get('cache-control') || '')) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req) || await caches.match(req, { ignoreSearch: true })
        || (isPage ? await caches.match('index.html', { ignoreSearch: true }) || await caches.match('./', { ignoreSearch: true }) : null);
      if (hit) return hit;
      throw err;
    }
  })());
});

// 휴대폰 알림 (Firebase 클라우드 메시징 → 웹 푸시)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { data: { title: '농인선교부', body: e.data?.text() || '' } }; }
  const m = { ...(d.notification || {}), ...(d.data || {}) };
  e.waitUntil(self.registration.showNotification(m.title || '농인선교부', {
    body: m.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: m.tag || undefined,
    data: { url: m.url || '#/notify' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || '#/notify', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(self.registration.scope)) { await w.focus(); return w.navigate(target); }
    }
    return self.clients.openWindow(target);
  })());
});
