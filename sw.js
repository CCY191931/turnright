/* 離線快取：只快取 App 本體，地圖與 API 一律走網路 */
/* 版本號要跟 js/core.js 的 APP_VERSION 一致，release.sh 會自動同步 */
const CACHE = 'turnright-v2.0.0';
const SHELL = [
  './', './index.html', './css/app.css',
  './js/core.js', './js/time.js', './js/api.js', './js/ui.js',
  './data/signals.json',
  './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png',
  // 字型要一起快取，規格要求離線也能正常顯示門牌
  './fonts/noto-sans-tc-500.woff2', './fonts/noto-sans-tc-700.woff2',
  './fonts/barlow-semicondensed-700.woff2'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Google 的 API 與地圖圖磚一律走網路，條款不允許快取地圖內容
  if (/googleapis\.com|google\.com|gstatic\.com|ggpht\.com/.test(u.hostname)) return;

  if (u.origin === location.origin) {
    // App 本體：網路優先，失敗回快取（離線也打得開清單）
    e.respondWith(
      // no-cache：每次都跟網站確認有沒有新版，不然改版後最多要等十分鐘才看得到
      fetch(e.request, { cache: 'no-cache' })
        .then(r => {
          // 只收正常的檔案：錯誤頁和轉址不能存，否則離線時會打開到那一頁
          if (r.ok && !r.redirected && r.type === 'basic') {
            const copy = r.clone();
            caches.open(CACHE).then(c => c.put(e.request, copy));
          }
          return r;
        })
        .catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
    );
  }
});
