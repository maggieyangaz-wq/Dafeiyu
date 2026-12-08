/* 大肥鱼 PWA Service Worker（由 rspack.config.ts 在构建时生成 sw.js） */
const CACHE = __CACHE_NAME__
const PRECACHE = __PRECACHE__
const VERSION = __APP_VERSION__

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => undefined)
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key.startsWith('dafeiyu-') && key !== CACHE).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting()
  } else if (event.data === 'GET_VERSION') {
    event.source?.postMessage({ type: 'VERSION', version: VERSION })
  }
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') {
    return
  }
  const url = new URL(request.url)
  // 只处理本站资源；DeepSeek API 等跨域请求直接走网络
  if (url.origin !== self.location.origin) {
    return
  }
  if (request.mode === 'navigate') {
    // 页面：网络优先，离线时回退到缓存的首页
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone()
          caches.open(CACHE).then((cache) => cache.put('./', copy))
          return response
        })
        .catch(() => caches.match('./').then((cached) => cached || Response.error()))
    )
    return
  }
  if (
    url.pathname.includes('/static/') ||
    url.pathname.includes('/icons/') ||
    url.pathname.includes('/artwork/')
  ) {
    // 带内容哈希的静态资源，以及随版本预缓存的图标和配图：缓存优先
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone()
              caches.open(CACHE).then((cache) => cache.put(request, copy))
            }
            return response
          })
      )
    )
  }
})
