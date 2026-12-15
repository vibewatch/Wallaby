/*
 * Wallaby service worker.
 *
 * Deliberately conservative about what it keeps: the build's static assets and
 * a small offline shell, never article HTML or API responses. A read-later
 * library is private, and the Cache API is unencrypted on-disk storage that
 * outlives sign-out, so user content is left to the network.
 */

const VERSION = "wallaby-v3";
const ASSETS = `${VERSION}-assets`;
const SHELL = `${VERSION}-shell`;
const OFFLINE_URL = "/offline";
/** The on-device voice model is public and large; it survives service worker upgrades. */
const KEPT_CACHE_PREFIXES = [VERSION, "ondevice-tts-"];

const SHELL_URLS = [OFFLINE_URL, "/icon-192.png", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => !KEPT_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix))).map((key) => caches.delete(key))))
      // Pages start loading while the worker wakes up, rather than after.
      .then(() => self.registration.navigationPreload?.enable())
      .catch(() => undefined)
      .then(() => self.clients.claim()),
  );
});

/** Immutable build output and app icons are the only things worth keeping. */
function isCacheableAsset(url) {
  return url.pathname.startsWith("/_next/static/")
    || url.pathname === "/manifest.webmanifest"
    || /^\/(apple-)?icon[-.]/.test(url.pathname);
}

/** Anything that can carry library content or credentials must stay uncached. */
function isPrivate(url) {
  return url.pathname.startsWith("/api/")
    || url.pathname.startsWith("/auth/")
    || url.pathname.startsWith("/media/")
    || url.pathname.startsWith("/feed/")
    || url.pathname.startsWith("/export/");
}

/** Builds pile up across deploys; the oldest files are dropped past a few hundred. */
const MAX_ASSETS = 400;
async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ASSETS)).map((key) => cache.delete(key)));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isPrivate(url)) {
    // Never cached; a navigation still uses the response navigation preload already asked for,
    // rather than having the browser ask for the page a second time.
    if (request.mode === "navigate") event.respondWith(Promise.resolve(event.preloadResponse).then((preloaded) => preloaded ?? fetch(request)));
    return;
  }

  if (request.mode === "navigate") {
    // Network-first: the library is always live when there is a connection,
    // and the offline shell only stands in when there is not.
    event.respondWith(
      Promise.resolve(event.preloadResponse)
        .then((preloaded) => preloaded ?? fetch(request))
        .catch(() => caches.match(OFFLINE_URL).then((cached) => cached ?? Response.error())),
    );
    return;
  }

  if (!isCacheableAsset(url)) return;

  // Build output has the hash of its content in its name, so a kept copy is served without
  // asking the network again. The manifest and icons are checked again in the background.
  const immutable = url.pathname.startsWith("/_next/static/");
  event.respondWith(
    caches.open(ASSETS).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached && immutable) return cached;
      const network = fetch(request)
        .then((response) => {
          if (response.ok && response.type === "basic") cache.put(request, response.clone()).then(() => trim(cache));
          return response;
        })
        .catch(() => cached ?? Response.error());
      if (cached) event.waitUntil(network);
      return cached ?? network;
    }),
  );
});
