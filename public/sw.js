const VERSION = 'qr-scanner-v7';
const ROUTES = [
  '/',
  '/about/',
  '/contact/',
  '/faq/',
  '/privacy/',
  '/terms/',
  '/guides/how-to-scan-qr-code/',
  '/guides/scan-qr-code-from-image/',
  '/guides/scan-qr-code-on-iphone/',
  '/guides/scan-qr-code-on-android/',
  '/guides/scan-qr-code-from-screenshot/'
];
const LOCALES = ['es', 'zh-cn', 'ja', 'fr', 'de', 'pt', 'ar', 'hi', 'ru'];
const LOCALIZED_ROUTES = LOCALES.flatMap((locale) =>
  ROUTES.map((route) => `/${locale}${route}`)
);
const IS_LOCAL_DEV = ['localhost', '127.0.0.1'].includes(self.location.hostname);
const LOCALIZED_ASSETS = IS_LOCAL_DEV ? [] : [
  '/i18n-runtime.js',
  '/i18n/es.json',
  '/i18n/zh-cn.json',
  '/i18n/ja.json',
  '/i18n/fr.json',
  '/i18n/de.json',
  '/i18n/pt.json',
  '/i18n/ar.json',
  '/i18n/hi.json',
  '/i18n/ru.json'
];
const APP_SHELL = [
  ...ROUTES,
  ...(IS_LOCAL_DEV ? [] : LOCALIZED_ROUTES),
  ...LOCALIZED_ASSETS,
  '/manifest.webmanifest',
  '/appstore-images/ios/32.png',
  '/appstore-images/ios/180.png',
  '/appstore-images/android/launchericon-192x192.png',
  '/appstore-images/android/launchericon-512x512.png',
  '/qr-scanner-svg-logos/qr-scanner-icon.svg',
  '/qr-scanner-svg-logos/qr-scanner-full.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never persist user-specific or decoded QR data in a cache.
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(async () => (await caches.match(request)) || (await caches.match('/')) || Response.error())
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
