// Service Worker：离线缓存应用骨架
// 手机首次访问后，应用壳（HTML/CSS/JS）被缓存，
// 之后即使无网络或托管下线，仍可打开界面（XMPP 连接仍需网络）

const CACHE = 'matrix-chat-v3';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/db.js',
  './js/crypto.js',
  './js/xmpp.js',
  './js/app.js',
  './js/strophe.umd.js'
];

// 安装：预缓存应用骨架
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS).catch(() => {}))
  );
  self.skipWaiting();
});

// 激活：清理旧缓存
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// 请求：缓存优先，回退网络（Strophe/CDN 等外部资源走网络并缓存）
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  e.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        // 缓存同源 GET 与 CDN 资源
        const url = new URL(req.url);
        if (res.ok && (url.origin === location.origin || url.hostname.includes('cdn') || url.hostname.includes('unpkg'))) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
    })
  );
});
