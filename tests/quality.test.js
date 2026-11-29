import test from "node:test";
import assert from "node:assert/strict";

// The governor reads document.hidden and remembers its level in localStorage,
// and nothing else of the page. Both are stood in for here.
globalThis.document = { hidden: false };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
};
const { createGovernor, quality, LADDER, FPS_LINE, ULTRA_FPS } =
  await import("../client/js/quality.js");

// A stand-in for `quality` that records the steps, so each test starts at the
// top of the ladder and the real module's single value is not shared.
const level = (value = "sharp") => {
  const steps = [];
  return {
    get value() {
      return value;
    },
    set(id) {
      value = id;
      steps.push(id);
    },
    steps,
  };
};
// Feed `seconds` of frames at a steady interval.
const run = (gov, ms, seconds) => {
  for (let t = 0; t < seconds * 1000; t += ms) gov.sample(ms);
};

test("a fresh touch device starts at Sharper, and the ladder ends at Simplest", () => {
  assert.deepEqual(LADDER, ["ultra", "sharp", "balanced", "battery", "potato"]);
  // No matchMedia here, so no mouse: Ultra is a desk machine's start only.
  assert.equal(quality.value, "sharp", "nothing stored, no mouse: Sharper");
  assert.equal(FPS_LINE, 30);
  assert.equal(ULTRA_FPS, 55);
});

test("Ultra must hold nearly the display's rate, and missing it costs one step", () => {
  const smooth = level("ultra");
  run(createGovernor(smooth), 1000 / 58, 20);
  assert.deepEqual(smooth.steps, [], "58 fps keeps Ultra");
  const fair = level("ultra");
  run(createGovernor(fair), 1000 / 45, 5);
  assert.deepEqual(
    fair.steps,
    ["sharp"],
    "45 fps would do for Sharper, not Ultra",
  );
});

test("a device that misses even 30 on Ultra is judged from Sharper", () => {
  const slow = level("ultra");
  run(createGovernor(slow), 1000 / 24, 5);
  assert.deepEqual(slow.steps, ["balanced"], "24 fps: one below Sharper");
  const crawling = level("ultra");
  run(createGovernor(crawling), 1000 / 10, 5);
  assert.deepEqual(
    crawling.steps,
    ["potato"],
    "10 fps: still one step to the floor",
  );
});

test("a device that holds 30 fps is left where it is", () => {
  const target = level();
  const gov = createGovernor(target);
  run(gov, 1000 / 31, 20);
  assert.deepEqual(target.steps, []);
});

test("one slow level is one step down, judged after the scene settles", () => {
  const target = level();
  const gov = createGovernor(target);
  run(gov, 1000 / 24, 1.4);
  assert.deepEqual(target.steps, [], "nothing is judged while settling");
  run(gov, 1000 / 24, 3);
  assert.deepEqual(target.steps, ["balanced"]);
});

test("far below the line it drops several levels at once", () => {
  const target = level();
  run(createGovernor(target), 1000 / 10, 5);
  assert.deepEqual(target.steps, ["potato"], "10 fps: straight to the floor");
  const middling = level();
  run(createGovernor(middling), 1000 / 16, 5);
  assert.deepEqual(middling.steps, ["battery"], "16 fps: two levels");
});

test("the slowest quarter decides, so one hitch does not cost a level", () => {
  const target = level();
  const gov = createGovernor(target);
  run(gov, 1000 / 60, 1.6); // settle
  for (let i = 0; i < 400; i++) gov.sample(i % 50 === 0 ? 200 : 1000 / 60);
  assert.deepEqual(
    target.steps,
    [],
    "a hitch now and then is not a slow device",
  );
  // One window, after settling again: every other frame at 45 ms puts the
  // slowest quarter at 22 fps, which is one level down.
  gov.hold();
  run(gov, 1000 / 60, 1.6);
  for (let i = 0; i < 84; i++) gov.sample(i % 2 ? 45 : 1000 / 60);
  assert.deepEqual(target.steps, ["balanced"], "every other frame slow is");
});

test("it never climbs back, and stops at the floor", () => {
  const target = level("potato");
  const gov = createGovernor(target);
  run(gov, 1000 / 5, 10);
  run(gov, 1000 / 120, 30);
  assert.deepEqual(target.steps, []);
});

test("a hidden page or a long gap starts the settling again", () => {
  const target = level();
  const gov = createGovernor(target);
  run(gov, 1000 / 24, 2);
  gov.sample(3000); // the tab came back
  run(gov, 1000 / 24, 1.4);
  assert.deepEqual(target.steps, [], "settling again after the gap");
  document.hidden = true;
  run(gov, 1000 / 24, 5);
  document.hidden = false;
  assert.deepEqual(target.steps, [], "nothing judged while hidden");
});

test("a step is remembered under the new key", () => {
  run(createGovernor(), 1000 / 24, 5);
  assert.equal(quality.value, "balanced");
  assert.equal(store.get("fishtank.quality.v2"), "balanced");
});
