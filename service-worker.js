// Service worker hanya menyimpan "app shell" (tampilan aplikasi).
// Data laporan, foto, token login, dan semua permintaan ke Supabase
// TIDAK PERNAH disimpan di cache.
const CACHE_NAME = "monitoring-folder-glue-shell-v6";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  "./apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Hanya tangani GET dari origin sendiri. Permintaan ke Supabase (data,
  // foto, login) selalu langsung ke jaringan dan tidak di-cache.
  if (event.request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  // config.js selalu ambil versi terbaru dari jaringan supaya perubahan
  // konfigurasi langsung terpakai.
  if (url.pathname.endsWith("/config.js")) {
    event.respondWith(fetch(event.request));
    return;
  }

  const shellPaths = APP_SHELL.map((p) => new URL(p, self.location.href).pathname);
  const isShell =
    shellPaths.includes(url.pathname) || event.request.mode === "navigate";
  if (!isShell) return;

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      const network = fetch(event.request)
        .then((response) => {
          if (response.ok && shellPaths.includes(url.pathname)) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached || caches.match("./index.html"));
      return cached || network;
    })
  );
});
