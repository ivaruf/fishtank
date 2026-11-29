// Which build this code *is*, as opposed to which build the host is offering.
//
// The two can differ, and that is the whole point of this file: a browser or a
// service worker can still be running yesterday's JavaScript while the server
// happily reports today's version. GitHub Pages serves everything with
// `max-age=600` and no revalidation, so there is a ten-minute window after
// every deploy where a phone runs old code — and the build line on the menu,
// which reads version.json with `cache: "no-store"`, was showing the new
// number the whole time. Comparing the two is what catches it.
//
// Bumped by hand with every release, with the cache name in sw.js and the
// version in version.json (tests/release.test.js holds the three together).
// It was stamped by tools/build-static.mjs until Pages started serving main
// directly (2026-11-29). "dev" would turn the comparison off.
export const BUILD = "v2.0.0";
