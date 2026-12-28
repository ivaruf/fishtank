// Makes the tank installable and playable with no network. A tank you host
// runs entirely in your own tab whether or not anyone joins it, so the only
// thing standing between a cold start and offline play was fetching the files.
//
// Two strategies, chosen so that going offline never costs freshness:
//
//   Code and markup   network first, falling back to cache. Online you always
//                     get the build that is deployed, which is what the "build
//                     <sha>" line on the menu is for; offline you get the last
//                     one that worked.
//   Assets            cache first, revalidated in the background. Fish models
//                     are megabytes and change only when they are rebuilt, so
//                     serving them instantly and refreshing behind the scenes
//                     costs one stale load after a rebuild and nothing else.
//
// The name is what retires old entries, so it carries the version. BUMP IT
// WITH EVERY DEPLOY (hub CLAUDE.md section 3), together with BUILD in
// js/build.js and "version" in version.json - tests/release.test.js fails if
// the three disagree. Pages serves main as it is since 2026-11-29; until then
// tools/build-static.mjs stamped the commit here in an Actions build.
const CACHE = "fishtank-v2.1.0"; // Multiplayer goes straight into an open tank; codes are for private games
// Enough to boot the menu and start a solo game with no network at all.
const SHELL = [
  "./",
  "index.html",
  // Has to be IN the cache, not merely deployed: the players this rescues
  // are the ones whose browser has stopped asking this origin for anything.
  "moved.js",
  "css/style.css",
  // The title art and the in-game corner logo. Both are brand, both are on
  // screen within a second of a cold start, and a menu or a HUD with a hole
  // where its logo goes is not one that works offline.
  "assets/brand/fishtank-title.webp",
  "assets/brand/fishtank-wordmark.webp",
  "js/main.js",
  // Every word the tank says, in both languages. Without it offline the
  // module graph would fail to load at all, not merely fall back to English.
  "js/i18n.js",
  "js/build.js",
  "js/codes.js",
  "js/names.js",
  "js/quick.js",
  "js/peer.js",
  "js/webrtc.js",
  "js/rendezvous.js",
  "js/host-worker.js",
  "js/world.js",
  "js/environment.js",
  "js/fish.js",
  "js/scenery.js",
  "js/sand.js",
  "js/controls.js",
  "js/effects.js",
  "js/filter.js",
  "js/audio.js",
  "js/quality.js",
  "js/screen.js",
  "js/touch-guard.js",
  // The opening sting. Not needed to play, but it is the first thing on
  // screen, and a cold offline start should open the same way.
  "js/intro.js",
  "../shared/config.js",
  "../shared/movement.js",
  "../shared/world.js",
  "../shared/scenery.js",
  "../shared/snapshot-codec.js",
  "manifest.webmanifest",
];
// Big, rarely-changing things: models, sounds, thumbnails, icons, and the
// Babylon bundles whether they come from the CDN or the /vendor/ fallback.
const isAsset = (url) =>
  /\/(assets|vendor)\//.test(url.pathname) ||
  url.hostname.endsWith("jsdelivr.net");

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      // One miss must not fail the whole install, or a single renamed file
      // would leave the game with no offline support at all.
      await Promise.all(
        // cache: "reload" so the install reads past the browser's HTTP
        // cache and never files a stale copy under a new version (hub §3).
        SHELL.map((url) =>
          cache
            .add(new Request(url, { cache: "reload" }))
            .catch(() => undefined),
        ),
      );
      await self.skipWaiting();
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Ours, and only ours. CacheStorage is per ORIGIN rather than per
      // scope, and every game in this hub is served from the one origin - so
      // the obvious `name !== CACHE` this used to say was deleting swirls'
      // cache on every visit to fishtank, and supermine's, and dam_break's,
      // taking their offline support with them until each was opened online
      // again. The build stamps CACHE as `fishtank-<version>`, so the slug
      // and its dash are what make this filter mean "mine".
      for (const name of await caches.keys())
        if (name !== CACHE && name.startsWith("fishtank-"))
          await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

// "Network first" is only as fresh as the network it asks. GitHub Pages sends
// `max-age=600` with no revalidation, so a plain fetch can be answered from the
// browser's own HTTP cache with ten-minute-old code and look like a hit — which
// is how a phone kept running a build that had already been replaced. Asking
// for a revalidation makes it a conditional request instead: a 304 costs
// nothing and cannot be stale.
function revalidating(request) {
  try {
    return new Request(request, { cache: "no-cache" });
  } catch {
    // A navigation request cannot be reconstructed. Its own document is the
    // cheapest thing here to be stale about, and the code it pulls in is
    // covered above.
    return request;
  }
}

async function networkFirst(request, cache) {
  try {
    const response = await fetch(revalidating(request));
    // Store under the original request, or the cache key carries the
    // revalidation mode and later lookups miss.
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    const hit = await cache.match(request);
    if (hit) return hit;
    // A navigation with nothing cached still deserves the menu, not a crash.
    if (request.mode === "navigate") {
      const shell = await cache.match("index.html");
      if (shell) return shell;
    }
    throw error;
  }
}

async function cacheFirst(request, cache) {
  const hit = await cache.match(request);
  const update = fetch(request)
    .then((response) => {
      // Only same-origin, non-opaque responses can be stored or trusted.
      if (response.ok && response.type !== "opaque")
        cache.put(request, response.clone());
      return response;
    })
    .catch(() => hit);
  // Serve what we have at once and let the refresh land for next time. If
  // there is no hit we must await the network: returning the bare promise
  // would hand respondWith an undefined when it rejects, which fails the
  // request outright instead of merely missing the cache.
  return hit || (await update) || fetch(request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Never cache the build report or anything that is not http(s):
  // version.json is how the menu proves which build is running, and a cached
  // copy of it would make the "you are running old code" warning the stalest
  // thing on the page. It used to be /healthz, back when a server answered.
  // Suffix, not equality: under a project Pages site everything lives beneath
  // /<repo>/, so this is not at the origin root.
  if (
    url.pathname.endsWith("/version.json") ||
    !url.protocol.startsWith("http")
  )
    return;
  if (url.origin !== self.location.origin && !isAsset(url)) return;
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) =>
        isAsset(url)
          ? cacheFirst(request, cache)
          : networkFirst(request, cache),
      )
      // A worker must never be the reason the game fails to load. Anything
      // unexpected in here falls back to the plain request, which is exactly
      // what would have happened with no worker installed at all.
      .catch(() => fetch(request)),
  );
});
