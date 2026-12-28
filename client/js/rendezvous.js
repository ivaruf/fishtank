import {
  broadcastSignalling,
  relaySignalling,
  hostOverWebRTC,
  joinOverWebRTC,
  iceConfig,
} from "./webrtc.js";
// How two browsers find each other. The game itself never goes through any of
// this: once a connection is up, peers talk directly and none of it is
// involved again.
//
// Three ways, tried in this order:
//
//   relay    an explicit meta[name="signal-url"], if you want to run your own.
//   broker   PeerJS's public broker. No infrastructure of ours at all, which
//            matters because the game is on GitHub Pages and the Node server
//            sleeps: relying on it would mean multiplayer only works when
//            somebody had already woken it.
//   tabs     BroadcastChannel. Reaches other tabs in this browser and nothing
//            else, so it is a last resort and says so.
//
// A public broker is a real trade: it is a third party with no promises, it
// sees room codes and connection metadata (never game data), and it offers no
// TURN of its own we rely on — that comes from Cloudflare, with its own trade
// written down at the top of webrtc.js. Against that, it needs nothing running
// and nothing paid for.
const PEERJS = {
  url: "https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js",
  integrity:
    "sha384-x0YgkOr/3UOZP2CRDxGW9e0Q+2Qjyr3uJrm4xU32Y7ZCNAo7Cc7bjhrZMi/dwczu",
};
// The broker's id space is shared with every other PeerJS app in the world, so
// codes are namespaced and long enough that a collision is a curiosity rather
// than an expectation.
const brokerId = (code) => `fishtank-v1-${code}`;

// Every failure here is shown to a player, in whichever language they chose -
// and may still be on screen when they choose the other one. So an error
// carries what happened as an i18n key and its arguments, `error.i18n`, which
// main.js renders and re-renders; the English message is for the console.
export const fail = (english, key, ...args) =>
  Object.assign(new Error(english), { i18n: [key, ...args] });
// A peer that never got going still holds a socket to the broker and a
// heartbeat - one more for every mistyped code. Let go of it, then pass the
// failure on.
const dropping = (peer) => (error) => {
  peer.destroy();
  throw error;
};

let loading = null;
function loadBroker() {
  if (window.Peer) return Promise.resolve(window.Peer);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = PEERJS.url;
    script.integrity = PEERJS.integrity;
    script.crossOrigin = "anonymous";
    // Answered below, and said where the player is looking — so index.html's
    // crash bar leaves this one alone rather than throwing a fatal-looking
    // red strip over a game that still plays perfectly well alone.
    script.dataset.handled = "loadBroker";
    script.onload = () =>
      window.Peer
        ? resolve(window.Peer)
        : reject(fail("Broker script loaded but is unusable.", "net.broken"));
    // A blocked script and a dead network are the same event here, and which
    // one it was is the whole of what the player should do next. The old
    // wording blamed the network for both, so the one cause somebody can
    // actually fix went unmentioned: an ad blocker refusing a CDN, on a page
    // with nothing for it to catch. onLine is trusted only when it says no.
    script.onerror = () =>
      reject(
        navigator.onLine === false
          ? fail(
              "You are offline, so matchmaking is out of reach.",
              "net.offline",
            )
          : fail(
              "A content blocker is stopping the matchmaking code from loading.",
              "net.blocked",
            ),
      );
    document.head.appendChild(script);
  }).catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

// Wrap a PeerJS data connection as the plain channel peer.js expects.
function wrapConnection(connection) {
  const channel = {
    // Packed frames go as an ArrayBuffer, which is the one binary type PeerJS
    // documents carrying, rather than trusting its packer to round-trip a
    // typed array. slice() first: a subarray shares the packer's whole
    // allocation, and sending .buffer directly would send all of it.
    send: (value) =>
      connection.send(
        value instanceof Uint8Array ? value.slice().buffer : value,
      ),
    close: () => connection.close(),
    onMessage: null,
    onClose: null,
  };
  // PeerJS serialises structured data for us, so nothing is stringified here.
  // Binary comes back as an ArrayBuffer — or a Blob on some paths, which has
  // to be read asynchronously. Either is safe to delay: every frame is a whole
  // snapshot, so a late one is simply the next one.
  connection.on("data", (value) => {
    if (value instanceof ArrayBuffer)
      channel.onMessage?.(new Uint8Array(value));
    else if (typeof Blob !== "undefined" && value instanceof Blob)
      value
        .arrayBuffer()
        .then((buffer) => channel.onMessage?.(new Uint8Array(buffer)))
        .catch(() => {});
    else channel.onMessage?.(value);
  });
  connection.on("close", () => channel.onClose?.());
  connection.on("error", () => channel.onClose?.());
  return channel;
}

const configured = () =>
  document.querySelector('meta[name="signal-url"]')?.content?.trim() || "";

// Take the code the player was given and start listening for guests. `claim` is
// quick.js's: hold the id at the broker or throw, because a tank opened over
// BroadcastChannel would be a second tank with the same name.
// shortcut: a relay of your own cannot say a tank is taken, so quick join needs
// the broker; teach the relay to answer if one is ever configured.
export async function hostRendezvous(code, onPeer, { claim = false } = {}) {
  const relay = configured();
  if (relay) {
    const signalling = relaySignalling(code, relay);
    const rtc = hostOverWebRTC(signalling, onPeer);
    return {
      mode: "relay",
      detail: ["net.relay"],
      close: rtc.close,
    };
  }
  try {
    const Peer = await loadBroker();
    // On this path the PeerJS connection IS the game connection, so it gets
    // our TURN; left alone, PeerJS falls back on its own public relay. PeerJS
    // reads this once, so a tank left open past the credentials' hour relays
    // new guests no longer — direct ones are unaffected, and hosting again
    // fixes it.
    const peer = new Peer(brokerId(code), { config: await iceConfig() });
    await new Promise((resolve, reject) => {
      peer.on("open", resolve);
      peer.on("error", (error) =>
        reject(
          error.type === "unavailable-id"
            ? fail("That code is already in use.", "net.taken")
            : fail(
                `Matchmaking failed (${error.type}).`,
                "net.failed",
                error.type,
              ),
        ),
      );
      setTimeout(
        () => reject(fail("Matchmaking timed out.", "net.timeout")),
        20000,
      );
    }).catch(dropping(peer));
    peer.on("connection", (connection) =>
      connection.on("open", () =>
        onPeer(connection.peer, wrapConnection(connection)),
      ),
    );
    // Holding the code is not a one-off. The broker drops any peer whose
    // heartbeat stops and releases its id with it, and a locked screen or a
    // switched-to app is enough to stop the heartbeat. Nothing tells the host:
    // the page still looks like an open tank while the code has quietly
    // stopped resolving, which is exactly what a friend's "no tank found" is.
    // Measured: 90 seconds frozen was plenty to lose it.
    //
    // So reclaim the id whenever we notice it is gone. The event alone is not
    // enough — it can fire while the page is frozen, where the reconnect
    // cannot get out — so a slow beat and the return to visibility both look
    // again. reconnect() asks for the same id back, so the code survives.
    let watchers = new Set();
    // `note` is an i18n key and its arguments, or null when all is well.
    let health = { reachable: true, note: null };
    const report = (reachable, note) => {
      health = { reachable, note };
      for (const watcher of watchers) watcher(health);
    };
    const revive = () => {
      if (peer.destroyed || !peer.disconnected) return;
      report(false, ["net.reopening"]);
      try {
        peer.reconnect();
      } catch {
        /* The next beat tries again. */
      }
    };
    // At once the first time, then only on the beat: a broker that says no
    // disconnects us again, and answering that at once asks it many times a
    // second for as long as somebody else holds the id.
    let held = true;
    peer.on("disconnected", () => {
      if (held) revive();
      held = false;
    });
    // Emitted again each time reconnect() succeeds, so this is the all-clear.
    peer.on("open", () => {
      held = true;
      report(true, null);
    });
    peer.on("error", (error) =>
      report(
        false,
        error.type === "unavailable-id"
          ? ["net.stolen"]
          : ["net.trouble", error.type],
      ),
    );
    const beat = setInterval(revive, 5000);
    document.addEventListener("visibilitychange", revive);
    return {
      mode: "broker",
      detail: ["net.broker"],
      // Lets the lobby say whether the code is actually live, rather than
      // assume it stayed live because it once was.
      watch(fn) {
        watchers.add(fn);
        fn(health);
        return () => watchers.delete(fn);
      },
      close: () => {
        clearInterval(beat);
        document.removeEventListener("visibilitychange", revive);
        watchers = new Set();
        peer.destroy();
      },
    };
  } catch (error) {
    if (claim) throw error;
    // Offline or blocked: still useful for two tabs on this device, and the
    // caller tells the player exactly that rather than failing silently.
    const signalling = broadcastSignalling(code);
    const rtc = hostOverWebRTC(signalling, onPeer);
    return {
      mode: "tabs",
      detail: error.i18n ?? ["raw", error.message],
      close: rtc.close,
    };
  }
}

// Join the tank behind a code. Resolves with a channel, or throws an error
// whose `i18n` is worth showing. `patience` is how long a host may take to
// pick up.
export async function joinRendezvous(code, { patience = 20000 } = {}) {
  const relay = configured();
  if (relay) {
    const signalling = relaySignalling(code, relay);
    const channel = await joinOverWebRTC(signalling);
    return { mode: "relay", channel, close: signalling.close };
  }
  const Peer = await loadBroker();
  // Our TURN for the connection; see hostRendezvous.
  const peer = new Peer({ config: await iceConfig() });
  await new Promise((resolve, reject) => {
    peer.on("open", resolve);
    peer.on("error", (error) =>
      reject(
        fail(`Matchmaking failed (${error.type}).`, "net.failed", error.type),
      ),
    );
    setTimeout(
      () => reject(fail("Matchmaking timed out.", "net.timeout")),
      20000,
    );
  }).catch(dropping(peer));
  const connection = peer.connect(brokerId(code), { reliable: true });
  await new Promise((resolve, reject) => {
    connection.on("open", resolve);
    // peer-unavailable is a mistyped code, a finished game — or a host whose
    // screen went to sleep, which drops it off the broker. Worth saying,
    // because from here the three are indistinguishable and only one of them
    // is the player's own fault.
    peer.on("error", (error) =>
      reject(
        error.type === "peer-unavailable"
          ? fail(`No tank found with code ${code}.`, "net.noTank", code)
          : fail(
              `Could not reach the tank (${error.type}).`,
              "net.unreachable",
              error.type,
            ),
      ),
    );
    setTimeout(
      () => reject(fail("The tank did not answer.", "net.noAnswer")),
      patience,
    );
  }).catch(dropping(peer));
  return {
    mode: "broker",
    channel: wrapConnection(connection),
    close: () => peer.destroy(),
  };
}
