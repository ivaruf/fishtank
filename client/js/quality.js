// The graphics level: one value, found by watching the frame rate, and however
// many parts of the tank react to it.
//
// It is an EventTarget with a `value`, and that shape is deliberate. world.js,
// sand.js and environment.js were each handed the old `<select>` itself and
// listened to it for "change", so the same shape meant none of them had to
// learn that the dropdown became a row of buttons - or that the buttons became
// nobody's to press.
//
// NOBODY PICKS IT ANY MORE (2026-11-29). The owner, for every 3D game in the
// hub: "If a player can't run smooth 30fps we lower quality until it can
// (until we hit potato mode). Smooth and gameplay is more important than
// looks", and "if any menu has quality settings remove that menu and always
// auto select on load". So the five rows behind the menu plate are gone, and
// createGovernor below does what a player was asked to: the tank starts at the
// top of LADDER and steps down while this device cannot hold 30 fps, never back
// up, and remembers where it stopped (games/CLAUDE.md section 10;
// neonfox/js/quality.js is the reference this copies).
//
// ULTRA IS A LUXURY ON TOP, AND IT HAS TO EARN IT. It supersamples past the
// display's own density with the densest fish, seabed and office, and "the
// best level that holds 30 fps" would leave a phone that just manages it at 30
// instead of running Sharper at 60. So Ultra is held to ULTRA_FPS, nearly the
// display's own rate, and only a mouse-and-keyboard machine starts there: a
// phone or tablet would download the heaviest assets on its first visit only
// to drop them seconds later, so it starts at Sharper, where it always has.
// (Ultra left with the picker on 2026-11-29 and came back the same day, on
// these terms: "the ultra fish can probably run fine on the Mac".)
//
// A new key, because the old one ("fishtank.quality") holds a CHOICE made in a
// menu that no longer exists. Read as a starting level it would trap anyone
// who once picked Simplest for a laugh, since a governor that only steps down
// could never bring them back. The old key is left where it is (hub section 6).
// Ordered cheapest first, which is the order they were drawn in and the order
// `rank` counts. The labels are what the console says when a step is taken.
export const TIERS = Object.freeze(
  [
    // The tank as it looked in its first week: a wireframe frame, a grid on the
    // sand, flat colours and no room beyond the glass (world.js applyPotato).
    { id: "potato", label: "Simplest" },
    // One render pixel per screen pixel, and the lightest authored fish.
    { id: "battery", label: "Battery saver" },
    // Up to 1.5 render pixels per screen pixel, and the standard fish.
    { id: "balanced", label: "Balanced" },
    // Up to 2 render pixels per screen pixel, denser fish, and the authored
    // seabed, office and filter detail.
    { id: "sharp", label: "Sharper" },
    // Supersampled 1.5x past the display, the -hd fish and the densest
    // seabed and office. A mouse-and-keyboard machine's start, held to ULTRA_FPS.
    { id: "ultra", label: "Ultra" },
  ].map(Object.freeze),
);
// Best first: where a device starts, and the way down.
export const LADDER = Object.freeze(TIERS.map((t) => t.id).reverse());
const KEY = "fishtank.quality.v2";
// A mouse is the primary pointer: a desk machine, which starts at Ultra.
const DESK = Boolean(globalThis.matchMedia?.("(pointer: fine)").matches);
const known = (id) => TIERS.some((t) => t.id === id);
function saved() {
  try {
    const id = globalThis.localStorage?.getItem(KEY);
    if (known(id)) return id;
  } catch {
    /* Private mode or a blocked store: start at the top and find out again. */
  }
  return DESK ? "ultra" : "sharp";
}
class Quality extends EventTarget {
  #value = saved();
  get value() {
    return this.#value;
  }
  set(id) {
    if (!known(id) || id === this.#value) return;
    this.#value = id;
    try {
      globalThis.localStorage?.setItem(KEY, id);
    } catch {
      /* Not remembered this time; it will be found again next visit. */
    }
    // "change" rather than a callback list: the listeners predate this module
    // and were written against a DOM element.
    this.dispatchEvent(new Event("change"));
  }
  // Cheapest to dearest, as a number, for anything that wants to compare
  // tiers rather than name them.
  get rank() {
    return TIERS.findIndex((t) => t.id === this.#value);
  }
  atLeast(id) {
    return this.rank >= TIERS.findIndex((t) => t.id === id);
  }
}
export const quality = new Quality();

/*
 * THE GOVERNOR. main.js hands it every frame's interval. Nothing is judged
 * until the scene has settled: hold() after models arrive and after every
 * step, and a hidden page or a frame longer than a second (the tab coming
 * back) starts the wait again. Then each WINDOW_MS of frames is judged by its
 * slowest quarter - the 75th percentile interval, which one hitch cannot move
 * and a steady stutter can - against a line a little under 30 fps, so a phone
 * in battery saver that paces the page at exactly 30 is not read as
 * struggling. Far below the line it drops more than one level at once.
 *
 * Ultra's line is ULTRA_FPS instead: missing it costs one step, to Sharper,
 * and a device that misses even the 30 line there is judged as if it had
 * started at Sharper, so a slow machine still reaches Simplest in one step.
 *
 * Only down: a ladder that climbs and falls flickers between two looks, and a
 * frame rate that recovers after a step is the step working. The adaptive
 * resolution further down (reliefStep) still eases pixels within a level, in
 * both directions, and acts first: it reacts under 40 fps, this under 28.
 *
 * sample() allocates nothing per frame; the sort at the end of a window sorts
 * the buffer in place. `now` is injectable for the tests.
 */
export const FPS_LINE = 30;
export const ULTRA_FPS = 55;
const WINDOW_MS = 2500;
const SETTLE_MS = 1500;
const LINE_MS = 1000 / (FPS_LINE - 2);
const ULTRA_LINE_MS = 1000 / ULTRA_FPS;
export function createGovernor(target = quality) {
  const times = new Float32Array(1024); // a window at up to 400 Hz
  let count = 0;
  let elapsed = 0;
  let settle = SETTLE_MS;
  function hold() {
    settle = SETTLE_MS;
    count = 0;
    elapsed = 0;
  }
  function sample(ms) {
    let at = LADDER.indexOf(target.value);
    if (at < 0 || at === LADDER.length - 1) return;
    if (globalThis.document?.hidden || !(ms > 0) || ms > 1000) return hold();
    if (settle > 0) {
      settle -= ms;
      return;
    }
    if (count < times.length) times[count++] = ms;
    elapsed += ms;
    if (elapsed < WINDOW_MS) return;
    const slow = times.subarray(0, count).sort()[Math.floor(count * 0.75)];
    hold();
    if (slow <= (at === 0 ? ULTRA_LINE_MS : LINE_MS)) return;
    // Missing Ultra's line but not the 30 one is a step to Sharper; missing
    // both is judged from Sharper.
    if (at === 0 && slow > LINE_MS) at = 1;
    // Far below the line: skip the levels that obviously will not do.
    const drop = slow > 1000 / 12 ? 3 : slow > 1000 / 20 ? 2 : 1;
    const next = LADDER[Math.min(LADDER.length - 1, at + drop)];
    console.info(
      `fishtank: graphics down to ${TIERS.find((t) => t.id === next).label} (slowest quarter of frames ${Math.round(slow)} ms)`,
    );
    target.set(next);
  }
  return { sample, hold };
}
// Babylon scaling is inverse: 0.5 draws two pixels per CSS pixel. Ultra
// supersamples 1.5x beyond the display's own density, capped at 3x; potato
// goes the other way and renders fewer pixels than the page has, which on a
// tablet is the single biggest thing available to give up.
export function hardwareScaling(mode, devicePixelRatio = 1) {
  const dpr = Math.max(1, devicePixelRatio);
  if (mode === "potato") return 1.7;
  if (mode === "ultra") return 1 / Math.min(dpr * 1.5, 3);
  const cap = { battery: 1, balanced: 1.5, sharp: 2 }[mode] ?? 1.5;
  return 1 / Math.min(dpr, cap);
}
// Upgraded species have authored tiers; other fish keep standard/HD. Potato
// takes the lightest authored silhouette there is.
export const modelDetail = (mode) =>
  ({
    potato: "low",
    battery: "low",
    balanced: "standard",
    sharp: "high",
    ultra: "hd",
  })[mode] ?? "standard";
// Adaptive resolution. Older tablets are fill-rate bound long before they run
// out of CPU, so when frames get slow the cheapest thing to give up is pixels:
// this returns a relief factor multiplied into the chosen tier's scaling, 1
// meaning "the tier's own resolution". The gap between LOW and HIGH is a dead
// band, so a frame rate hovering near the target cannot oscillate, and relief
// only ever eases back when there is real headroom.
export const RELIEF = { LOW: 40, HIGH: 56, STEP: 0.15, MAX: 2 };
export function reliefStep(relief, fps, limits = RELIEF) {
  const { LOW, HIGH, STEP, MAX } = limits;
  // A zero or absent reading means we have not measured yet; change nothing.
  if (!(fps > 0)) return relief;
  if (fps < LOW) return Math.min(MAX, Math.round((relief + STEP) * 100) / 100);
  if (fps > HIGH) return Math.max(1, Math.round((relief - STEP) * 100) / 100);
  return relief;
}
