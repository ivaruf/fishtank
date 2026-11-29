import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Pages serves main as it is, so a release is three hand-edited numbers that
// must move together: the cache name (what retires the old precache), BUILD
// (which code this is) and version.json (which build the host serves). If they
// disagree the menu reports a stale build that is not stale, or a cache that a
// deploy cannot evict. Bump all three; this fails until you have.
const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the cache name, BUILD and version.json name the same release", () => {
  const cache = read("client/sw.js").match(
    /const CACHE = "fishtank-([^"]+)";/,
  )?.[1];
  const build = read("client/js/build.js").match(
    /export const BUILD = "([^"]+)";/,
  )?.[1];
  const served = JSON.parse(read("client/version.json")).version;
  assert.ok(cache, "client/sw.js names its cache fishtank-<version>");
  assert.notEqual(cache, "dev", "a deployed cache name must carry a version");
  assert.equal(build, cache, "js/build.js BUILD matches the cache name");
  assert.equal(served, cache, "version.json matches the cache name");
});

test("version.json reports the protocol the code speaks", () => {
  const protocol = Number(
    read("shared/config.js").match(/export const PROTOCOL = (\d+)/)[1],
  );
  assert.equal(JSON.parse(read("client/version.json")).protocol, protocol);
});

test("the Babylon fallback the page names is committed", () => {
  for (const file of ["client/vendor/babylon.js", "client/vendor/loaders.js"])
    assert.ok(read(file).length > 100000, `${file} is there`);
});
