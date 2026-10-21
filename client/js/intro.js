/*
 * intro.js — the three-second sting that plays when the tank opens.
 *
 * Deep water, lit from above: a few slanting shafts of light, bubbles rising
 * from the sand, and a school of small fish sweeping across the glass on one
 * sinuous line. As the school passes the middle the title floats up out of
 * the deep with a little overshoot and a bob, the way anything buoyant
 * arrives, and then glides to the exact box it occupies on the menu while the
 * water thins away — so the hand-off is the title settling into its place
 * rather than one picture swapped for another. The only words in it are the
 * painted title art, which is the game's name and is never translated.
 *
 * WHAT IT MAY NOT DO
 *   - Cost anyone a run (hub §1). It only ever plays at page load, over the
 *     menu, and any tap or key skips straight to the hand-off.
 *   - Let the skipping press through. A key is swallowed in the capture
 *     phase on window — this script runs async from the top of <body>, long
 *     before Babylon and the module graph, so its listener is registered
 *     before main.js's and controls.js's and runs first — because the press
 *     that skips must not also be the menu's Escape (the way out to the
 *     arcade) or Enter. A tap lands on the curtain itself, which covers
 *     every button.
 *   - Delay the game. It is a curtain, not a gate: Babylon, the models and
 *     the menu load underneath while it plays, which is mostly time the
 *     player would otherwise spend watching an empty tank fill in.
 *   - Play for someone who has asked for less motion. prefers-reduced-motion
 *     means the script does nothing at all.
 *
 * A classic script, self-contained, importing nothing, for the reason
 * touch-guard.js and screen.js stand apart: if anything in the module graph
 * fails, the curtain must still lift. Every frame runs inside a try, a hard
 * timeout removes the curtain whatever happens, and a failure of this file
 * leaves the game exactly as it was without it. Modelled on neonfox's
 * js/intro.js, which set the contract every sting in the hub keeps.
 *
 * Canvas 2D, devicePixelRatio capped at 2, the school, the bubbles and the
 * water gradient built once (the gradient once per resize) and no allocation
 * in the frame loop (hub §10).
 */
(function () {
  "use strict";

  try {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  } catch (e) {
    /* No matchMedia: play it. */
  }

  // The water is the page's own background (#052b32, css/style.css :root),
  // a shade lighter where the light comes in and darker towards the sand, so
  // the curtain fading out reveals the same colour it was standing on.
  var WATER_TOP = "#0b4a50";
  var WATER = "#052b32";
  var WATER_DEEP = "#021a1f";
  // The fish wear the title art's colours: its cream, its sea greens, the
  // yellow-green where the light catches the letters.
  var FISH = ["#edf8ef", "#9fe0c0", "#4fc0b0", "#c8e07a", "#7fd6b0"];

  // The timeline, in milliseconds. The school crosses from SWIM_IN for
  // SWIM_MS; the title rises at TITLE_IN over TITLE_MS; LAND starts the
  // hand-off, which takes LAND_MS (or SKIP_MS when the player skipped).
  var SWIM_MS = 1900;
  var TITLE_IN = 1050;
  var TITLE_MS = 800;
  var LAND = 2350;
  var LAND_MS = 650;
  var SKIP_MS = 350;

  // The title art's own proportions (assets/brand/fishtank-title.webp).
  var ASPECT = 403 / 1200;

  var canvas = document.createElement("canvas");
  canvas.id = "intro";
  canvas.setAttribute("aria-hidden", "true");
  var ctx = canvas.getContext("2d");
  if (!ctx) return;

  var title = new Image();
  title.src = "assets/brand/fishtank-title.webp";

  var W = 0;
  var H = 0;
  var dpr = 1;
  var water = null;
  var shafts = null;

  // THE SCHOOL. Each fish keeps a fixed place in the shoal (along and across
  // the line), its own size, colour and tail phase; where the line itself is
  // is worked out per frame from these numbers alone. Positions are in units
  // of the screen so the school fits any shape of window.
  var N_FISH = 22;
  var fAlong = new Float32Array(N_FISH);
  var fAcross = new Float32Array(N_FISH);
  var fSize = new Float32Array(N_FISH);
  var fPhase = new Float32Array(N_FISH);
  var fColour = [];
  for (var i = 0; i < N_FISH; i++) {
    // Denser at the head of the shoal, straggling at the tail.
    fAlong[i] = -Math.pow(Math.random(), 1.6) * 0.55;
    fAcross[i] = (Math.random() - 0.5) * 0.22;
    fSize[i] = 0.7 + Math.random() * 0.6;
    fPhase[i] = Math.random() * Math.PI * 2;
    fColour.push(FISH[i % FISH.length]);
  }

  // THE BUBBLES, rising from below the bottom edge at their own pace and
  // wobbling as they go. Units of the screen again.
  var N_BUB = 34;
  var bX = new Float32Array(N_BUB);
  var bDelay = new Float32Array(N_BUB);
  var bSpeed = new Float32Array(N_BUB);
  var bR = new Float32Array(N_BUB);
  for (var j = 0; j < N_BUB; j++) {
    bX[j] = Math.random();
    bDelay[j] = Math.random() * 900;
    bSpeed[j] = 0.35 + Math.random() * 0.45; // screen heights per second
    bR[j] = 1.5 + Math.random() * 4.5;
  }

  function size() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    // Built here rather than per frame: a gradient is an object.
    water = ctx.createLinearGradient(0, 0, 0, H);
    water.addColorStop(0, WATER_TOP);
    water.addColorStop(0.55, WATER);
    water.addColorStop(1, WATER_DEEP);
    shafts = ctx.createLinearGradient(0, 0, 0, H * 0.9);
    shafts.addColorStop(0, "rgba(200, 255, 235, 0.16)");
    shafts.addColorStop(1, "rgba(200, 255, 235, 0)");
  }

  function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }
  function easeOutBack(x) {
    var c = 1.6;
    return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2);
  }
  function easeInOut(x) {
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  // The title's box at centre stage, in CSS pixels: big, but never wider
  // than the screen or taller than a good part of it.
  var stage = { x: 0, y: 0, w: 0, h: 0 };
  function stageBox() {
    var w = Math.min(W * 0.86, 620, (H * 0.42) / ASPECT);
    stage.w = w;
    stage.h = w * ASPECT;
    stage.x = (W - w) / 2;
    stage.y = (H - stage.h) / 2;
  }

  // Where the title lives on the menu (.title img). Looked up only at the
  // hand-off, because this script runs before the menu has been parsed. The
  // real one steps aside so the flying one lands on an empty spot, and is
  // given back the moment the curtain goes.
  var target = null;
  var realTitle = null;
  function findTarget() {
    realTitle = document.querySelector("#menu .title img");
    if (!realTitle) return null;
    var b = realTitle.getBoundingClientRect();
    // A menu not on screen (hidden, or not laid out yet): nothing to land
    // on, so leave the real one alone and simply fade.
    if (b.width < 2 || b.height < 2) {
      realTitle = null;
      return null;
    }
    realTitle.style.visibility = "hidden";
    return { x: b.left, y: b.top, w: b.width, h: b.height };
  }

  var t0 = 0;
  var landAt = LAND;
  var landMs = LAND_MS;
  var done = false;
  var raf = 0;

  function finish() {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", size);
    if (realTitle) realTitle.style.visibility = "";
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  function skip() {
    // Before the first frame there is no clock yet: hand off from zero.
    var now = t0 ? performance.now() - t0 : 0;
    if (now >= landAt) return;
    landAt = now;
    landMs = SKIP_MS;
  }

  function onKey(e) {
    // Skip, and let the press go no further: see the header.
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) skip();
  }

  // Three slanting shafts of light from the surface, swaying very slightly.
  function drawShafts(t, fade) {
    ctx.globalAlpha = fade;
    ctx.fillStyle = shafts;
    for (var k = 0; k < 3; k++) {
      var x = W * (0.18 + k * 0.3) + Math.sin(t / 900 + k * 2) * W * 0.02;
      var top = W * (0.04 + k * 0.015);
      var spread = H * 0.35;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + top, 0);
      ctx.lineTo(x + top + spread * 0.55, H * 0.9);
      ctx.lineTo(x + spread * 0.25, H * 0.9);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawBubbles(t, fade) {
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "#cfeee6";
    for (var k = 0; k < N_BUB; k++) {
      var age = (t - bDelay[k]) / 1000;
      if (age < 0) continue;
      var y = H + 10 - age * bSpeed[k] * H;
      if (y < -10) continue;
      var x = bX[k] * W + Math.sin(age * 5 + k) * 4;
      ctx.globalAlpha = 0.55 * fade;
      ctx.beginPath();
      ctx.arc(x, y, bR[k], 0, Math.PI * 2);
      ctx.stroke();
      // The glint that makes a ring a bubble.
      ctx.globalAlpha = 0.8 * fade;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x - bR[k] * 0.45, y - bR[k] * 0.55, 1.4, 1.4);
    }
    ctx.globalAlpha = 1;
  }

  // The shoal follows one line across the screen: left to right, gently
  // rising through the middle, with a slow S in it. u runs the line from 0
  // (well off the left) to 1 (well off the right).
  function drawSchool(t, fade) {
    var p = t / SWIM_MS;
    var unit = Math.min(W, H);
    var len = 14 * Math.max(0.6, unit / 700); // fish length in CSS px
    for (var k = 0; k < N_FISH; k++) {
      var u = p * 1.25 + fAlong[k] - 0.1;
      if (u < -0.05 || u > 1.05) continue;
      var x = -0.1 * W + u * 1.2 * W;
      var lineY = H * (0.62 - u * 0.18) + Math.sin(u * Math.PI * 2) * H * 0.06;
      var y = lineY + fAcross[k] * unit + Math.sin(t / 260 + fPhase[k]) * 3;
      // Heading: along the line's slope, so the shoal turns as one.
      var dy = -0.18 * H + Math.cos(u * Math.PI * 2) * Math.PI * 2 * H * 0.06;
      var ang = Math.atan2(dy, 1.2 * W);
      var c = Math.cos(ang);
      var s = Math.sin(ang);
      var L = len * fSize[k];
      var wag = Math.sin(t / 70 + fPhase[k]) * 0.35;
      ctx.setTransform(dpr * c, dpr * s, -dpr * s, dpr * c, dpr * x, dpr * y);
      ctx.globalAlpha = 0.92 * fade;
      ctx.fillStyle = fColour[k];
      ctx.beginPath();
      ctx.ellipse(0, 0, L * 0.5, L * 0.24, 0, 0, Math.PI * 2);
      ctx.fill();
      // The tail, flicking.
      ctx.beginPath();
      ctx.moveTo(-L * 0.4, 0);
      ctx.lineTo(-L * 0.85, -L * (0.26 - wag * 0.3));
      ctx.lineTo(-L * 0.85, L * (0.26 + wag * 0.3));
      ctx.closePath();
      ctx.fill();
      // An eye, so a lozenge reads as a fish.
      ctx.fillStyle = WATER_DEEP;
      ctx.fillRect(L * 0.22, -L * 0.08, L * 0.09, L * 0.09);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
  }

  function frame(now) {
    if (done) return;
    try {
      if (!t0) t0 = now;
      var t = now - t0;
      var land = clamp01((t - landAt) / landMs);
      if (land >= 1) {
        finish();
        return;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // The water itself, which thins away during the hand-off and lets the
      // menu and the tank show through.
      var veil = 1 - easeInOut(land);
      ctx.globalAlpha = veil;
      ctx.fillStyle = water;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;

      // Everything alive in the water goes faster than the water does, so the
      // title is the last thing standing when it lands.
      var life = veil * (1 - clamp01(land * 2));
      if (life > 0) {
        drawShafts(t, life);
        drawBubbles(t, life);
        drawSchool(t, life);
      }

      // The title: rises out of the deep, bobs, then glides home.
      var ti = (t - TITLE_IN) / TITLE_MS;
      if (land > 0 && ti < 1) ti = 1; // a skip before the rise lands it whole
      if (ti > 0 && title.complete && title.naturalWidth) {
        stageBox();
        var e = easeOutBack(clamp01(ti));
        var x = stage.x;
        var y = stage.y + (1 - e) * H * 0.45;
        var w = stage.w;
        var h = stage.h;
        // Buoyant: a slow bob once it has arrived, damped into the landing.
        y +=
          Math.sin((t - TITLE_IN) / 260) * 4 * clamp01(ti - 0.6) * (1 - land);
        var alpha = clamp01(ti * 3);
        if (land > 0) {
          if (target === null) target = findTarget() || false;
          var k = easeInOut(land);
          if (target) {
            x += (target.x - x) * k;
            y += (target.y - y) * k;
            w += (target.w - w) * k;
            h += (target.h - h) * k;
          } else {
            alpha *= 1 - k; // no title on screen to land on: just fade
          }
        }
        ctx.globalAlpha = alpha;
        ctx.drawImage(title, x, y, w, h);
        ctx.globalAlpha = 1;
      }
    } catch (err) {
      finish();
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  function start() {
    size();
    window.addEventListener("resize", size);
    window.addEventListener("keydown", onKey, true);
    canvas.addEventListener("pointerdown", function (e) {
      e.preventDefault();
      skip();
    });
    document.body.appendChild(canvas);
    raf = requestAnimationFrame(frame);
    // Whatever happens to the frame loop, the curtain does not outstay this.
    setTimeout(finish, 6000);
  }

  // Loaded from the top of <body>, so the body exists even though the rest
  // of the page may not have been parsed yet.
  try {
    start();
  } catch (e) {
    finish();
  }
})();
