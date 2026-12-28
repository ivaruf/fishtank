import test from "node:test";
import assert from "node:assert/strict";
import { findRoom, QUICK_ROOMS } from "../client/js/quick.js";
import { parseCode } from "../client/js/codes.js";
import { CONFIG as C } from "../shared/config.js";

// The walk through the open tanks, against a pretend broker: the real one is a
// shared service and is never contacted from a test.
const fail = (key) => Object.assign(new Error(key), { i18n: [key] });

function broker() {
  const rooms = new Map(); // room -> { people, refuse }
  const player = (over = {}) =>
    findRoom({
      host: async (room) => {
        await null;
        if (rooms.has(room)) throw fail("net.taken");
        rooms.set(room, { people: 1 });
        return { kind: "host", room };
      },
      join: async (room) => {
        await null;
        const r = rooms.get(room);
        if (r.refuse) throw fail(r.refuse);
        if (r.people >= C.maxPlayers) throw fail("error.full");
        r.people++;
        return { kind: "guest", room };
      },
      cancelled: () => false,
      ...over,
    });
  return { rooms, player };
}

test("everybody pressing at once fills one tank after another, one host each", async () => {
  const { player } = broker();
  const all = await Promise.all(
    Array.from({ length: C.maxPlayers * QUICK_ROOMS.length }, () => player()),
  );
  for (const room of QUICK_ROOMS) {
    const here = all.filter((s) => s.room === room);
    assert.equal(here.length, C.maxPlayers);
    assert.equal(here.filter((s) => s.kind === "host").length, 1);
  }
  assert.equal(await player(), null, "and the next one hears they are full");
});

test("a silent tank is walked past, another build is not", async () => {
  const { rooms, player } = broker();
  rooms.set("quick-1", { people: 1, refuse: "net.noAnswer" });
  assert.deepEqual(await player(), { kind: "host", room: "quick-2" });
  rooms.get("quick-1").refuse = "conn.mismatch";
  await assert.rejects(player(), { i18n: ["conn.mismatch"] });
});

test("no broker is said at once, and walking away stops the walk", async () => {
  let tries = 0;
  const host = async () => {
    tries++;
    throw fail("net.offline");
  };
  await assert.rejects(broker().player({ host }), { i18n: ["net.offline"] });
  assert.equal(tries, 1);
  assert.equal(await broker().player({ cancelled: () => true }), null);
});

test("an open tank cannot be typed in as a code", () => {
  for (const room of QUICK_ROOMS)
    for (const typed of [
      room,
      room.toUpperCase(),
      room.replace("-", ""),
      room.replace("-", " "),
    ])
      assert.equal(parseCode(typed), null, typed);
});
