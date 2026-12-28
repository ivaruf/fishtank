import {
  CONFIG as C,
  radius,
  direction,
  clamp,
  wrap,
  SPECIES,
  PREDATORS,
  DIFFICULTY,
  tier,
  inCover,
  outweighs,
  FILTER,
  onButton,
} from "./config.js";
import { movementVector, parseInput } from "./movement.js";
import { pushOutOfScenery } from "./scenery.js";
// Wire precision, applied only when encoding a snapshot. The simulation itself
// keeps full doubles, so this can never feed back into movement or into who
// outweighs whom. Positions land on 1 cm and angles on ~0.06 degrees, both
// finer than the client draws, and short decimals cost far less than a
// 17-digit float once snapshot-codec.js packs them: ~90% off the wire. Mass
// stays at 2dp so a guest's food-or-danger tint still matches the host's own
// comparison for fish of nearly equal size.
const wire = (n, places) => {
  if (typeof n !== "number" || !Number.isFinite(n)) return n;
  const scale = 10 ** places;
  return Math.round(n * scale) / scale;
};
export function canEat(a, b) {
  if (
    !a.alive ||
    !b.alive ||
    !outweighs(a, b) ||
    a.protection > 0 ||
    b.protection > 0
  )
    return false;
  const d = direction(a),
    r = radius(a.mass);
  return (
    Math.hypot(
      a.x + d.x * r * 0.8 - b.x,
      a.y + d.y * r * 0.8 - b.y,
      a.z + d.z * r * 0.8 - b.z,
    ) <
    r * 0.75 + radius(b.mass) * 0.65
  );
}
export class World {
  // A lobby room waits in phase "lobby" until everyone is ready and the host
  // (the first player in) presses start; solo rooms play straight away.
  constructor(random = Math.random, { lobby = false } = {}) {
    this.random = random;
    this.players = new Map();
    this.npcs = [];
    this.events = [];
    this.roundLength = C.roundLength;
    // The level the round is being played at. In a lobby room the host sets it
    // and start() copies it across, exactly as it does the duration; a room
    // with no lobby just keeps the default.
    this.difficulty = C.difficulty;
    this.lobby = lobby
      ? { duration: C.roundLength, difficulty: C.difficulty, ready: new Set() }
      : null;
    this.phase = lobby ? "lobby" : "playing";
    // Only ever true for a tank with one fish in it - see setPaused.
    this.paused = false;
    this.remaining = C.roundLength;
    this.round = 1;
    this.filter = { armed: false, cooldown: 0, on: [] };
    this.seedNPCs();
  }
  get host() {
    return this.players.keys().next().value ?? null;
  }
  removePlayer(id) {
    this.players.delete(id);
    this.lobby?.ready.delete(id);
  }
  // Any time, lobby or round. The codec notices and tells every guest.
  setName(id, name) {
    const player = this.players.get(id);
    if (player) player.name = name;
  }
  setReady(id, ready) {
    if (!this.lobby || this.phase !== "lobby" || !this.players.has(id))
      return false;
    if (ready) this.lobby.ready.add(id);
    else this.lobby.ready.delete(id);
    return true;
  }
  // Host only: match length between one and five minutes.
  setDuration(id, seconds) {
    if (!this.lobby || this.phase !== "lobby" || id !== this.host) return false;
    if (!Number.isFinite(seconds)) return false;
    this.lobby.duration = clamp(Math.round(seconds), 60, 300);
    return true;
  }
  // A tank with one fish in it stops when that fish opens the menu, which is
  // what "pause" has to mean when you are alone: the round's clock was running
  // and the wild fish were still hunting while a solo player read the graphics
  // settings, so the menu could get you eaten.
  //
  // Only ever alone. Freezing the tank because someone went to look at a
  // setting is not a pause for the other fifteen players, and there is no vote
  // to hold, so with anyone else in the water this refuses and the menu stays
  // what it was: a panel over a tank that keeps swimming. addPlayer clears it
  // for the same reason - a guest arriving must not find the water stopped.
  setPaused(id, on) {
    if (this.players.size !== 1 || !this.players.has(id)) return false;
    this.paused = !!on;
    return true;
  }
  // Host only: which DIFFICULTY tier the next round is seeded from. Set in the
  // lobby and applied by start(), so it never changes the tank underneath a
  // round in progress.
  setDifficulty(id, level) {
    if (!this.lobby || this.phase !== "lobby" || id !== this.host) return false;
    if (!Number.isFinite(level)) return false;
    this.lobby.difficulty = clamp(Math.round(level), 1, DIFFICULTY.length);
    return true;
  }
  // Host only, and only once every player in the lobby is ready.
  start(id) {
    if (!this.lobby || this.phase !== "lobby" || id !== this.host) return false;
    if ([...this.players.keys()].some((k) => !this.lobby.ready.has(k)))
      return false;
    this.roundLength = this.lobby.duration;
    this.difficulty = this.lobby.difficulty;
    this.lobby.ready.clear();
    this.beginRound();
    return true;
  }
  beginRound() {
    this.phase = "playing";
    this.remaining = this.roundLength;
    this.filter = { armed: false, cooldown: 0, on: [] };
    this.seedNPCs();
    for (const p of this.players.values()) {
      p.mass = C.startMass;
      p.score = 0;
      this.spawn(p);
    }
  }
  spawn(fish) {
    Object.assign(fish, {
      x: (this.random() - 0.5) * 55,
      y: 4 + this.random() * 20,
      z: (this.random() - 0.5) * 55,
      yaw: this.random() * Math.PI * 2,
      pitch: 0,
      alive: true,
      protection: fish.npc ? 0 : C.spawnProtection,
      respawn: 0,
    });
    // Spawns are a random point in the water, and the water now has a wreck
    // and an arch in it. Nobody starts inside one.
    pushOutOfScenery(fish);
    if (!fish.npc) {
      fish.yaw = Math.atan2(-fish.x, -fish.z);
      fish.input = { forward: 0, strafe: 0, yaw: fish.yaw, pitch: 0 };
      fish.inputAge = 0;
    }
  }
  seedNPCs() {
    const level = tier(this.difficulty);
    this.npcs = Array.from({ length: level.npcs }, (_, i) => {
      // See DIFFICULTY: fry with a climbing tail, so there is always something
      // in the tank that outweighs you and always plenty that does not.
      //
      // One draw per percentile rather than one free draw per fish. The shape
      // is the whole point - a tank with nothing left above the player is the
      // bug being fixed, and a tier that seeds no big fish is that bug back
      // for one round with nothing to show why - and free draws leave it to
      // luck: they miss the top of the tail outright about one round in five
      // hundred, and vary the count every round for no reason anyone would
      // enjoy. Stratifying holds each tier to its own counts, within one
      // either way, since the boundary percentile can still land either side
      // of a given mass. It also keeps the population honest under a constant
      // RNG, which is how the tests seed a world: a hundred free draws of 0.5
      // would be a hundred identical fish.
      const mass = Math.pow(
        level.heaviest,
        Math.pow((i + this.random()) / level.npcs, level.tail),
      );
      const f = {
        id: `npc-${i}`,
        npc: true,
        mass,
        color: i % 5,
        // The heavy end draws from the species that read as predators. A
        // sixteen-unit clownfish would undercut the whole point of the ladder:
        // the thing above you has to look like a thing above you.
        species:
          mass > 60
            ? PREDATORS[i % PREDATORS.length]
            : SPECIES[i % SPECIES.length],
        decision: 0,
      };
      this.spawn(f);
      return f;
    });
  }
  addPlayer(
    id,
    name,
    species = SPECIES[this.players.size % SPECIES.length],
    outfit = [],
  ) {
    const p = {
      id,
      name,
      species,
      // Roster data, never per-frame: it is fixed for as long as they stay.
      outfit,
      mass: C.startMass,
      score: 0,
      color: this.players.size % 8,
    };
    this.spawn(p);
    if (this.phase === "lobby") p.alive = false;
    this.players.set(id, p);
    // Whoever was alone in here can no longer hold the tank still: a guest
    // arriving to find the water stopped, with no way to start it, would have
    // no idea why.
    this.paused = false;
    return p;
  }
  setInput(id, message) {
    const player = this.players.get(id),
      input = parseInput(message);
    if (!player || !input || !player.alive || this.phase !== "playing") return;
    player.input = input;
    player.inputAge = 0;
  }
  move(f, dt, speed, d = direction(f)) {
    const r = radius(f.mass);
    f.x = clamp(f.x + d.x * speed * dt, -C.width / 2 + r, C.width / 2 - r);
    f.y = clamp(f.y + d.y * speed * dt, r + 0.5, C.height - r);
    f.z = clamp(f.z + d.z * speed * dt, -C.depth / 2 + r, C.depth / 2 - r);
    // Hard scenery last, and then the tank again: a rock can stand close
    // enough to the glass that being shoved out of it would otherwise put a
    // fish through the pane.
    const push = pushOutOfScenery(f, r);
    if (!push) return;
    f.x = clamp(f.x, -C.width / 2 + r, C.width / 2 - r);
    f.y = clamp(f.y, r + 0.5, C.height - r);
    f.z = clamp(f.z, -C.depth / 2 + r, C.depth / 2 - r);
    // A wild fish turns away from what it hit. Without this a hundred of them
    // spend the round pressed into the wreck, and the tank looks broken from
    // the outside even though the collision is working perfectly.
    if (f.npc && Math.hypot(push.x, push.z) > 0.001) {
      f.yaw = Math.atan2(push.x, push.z);
      f.decision = 0.5 + this.random();
    }
  }
  // Nearest player this wild fish could eat and is close enough to bother
  // with. Players tucked into the kelp are not hunted, though a fish that
  // blunders into them still eats them.
  huntTarget(npc) {
    let best = null,
      reach = C.npcHuntRange + radius(npc.mass) * 0.5;
    for (const p of this.players.values()) {
      if (!p.alive || p.protection > 0 || !outweighs(npc, p) || inCover(p))
        continue;
      const distance = Math.hypot(p.x - npc.x, p.y - npc.y, p.z - npc.z);
      if (distance < reach) {
        best = p;
        reach = distance;
      }
    }
    return best;
  }
  eat(predator, prey) {
    const before = predator.mass;
    // See CONFIG.bite: a meal is a mouthful, so a fish far bigger than you
    // feeds you well without multiplying you. Score is the whole animal
    // though - the hunt earned that, and the scoreboard is not the food chain.
    const bite = Math.min(prey.mass, predator.mass * C.bite);
    predator.mass = Math.min(C.massCap, predator.mass + bite * C.growth);
    if (!predator.npc) predator.score += Math.round(prey.mass * 10);
    prey.alive = false;
    if (prey.chunk) prey.gone = true;
    prey.respawn = prey.npc ? 2 + this.random() * 3 : C.respawnDelay;
    // Who did it, as an id and never as a sentence. It used to be the words
    // "a wild pufferfish", which had two faults: it was English on every
    // device whatever language the player chose, and the snapshot codec
    // packs this field as a fish's SLOT - it looks the value up as an id - so
    // a guest never received it at all and read "Eaten by undefined". Each
    // device now names the fish itself, in its own language.
    prey.killedBy = predator.id;
    this.events.push({
      type: prey.npc ? "NPC_EATEN" : "PLAYER_EATEN",
      predator: predator.id,
      prey: prey.id,
      // What was eaten and how much the eater grew, for the eater's toast:
      // a species for a wild fish and a name for a player, never a phrase, so
      // the eater can say it in its own language.
      ...(prey.npc ? { species: prey.species } : { name: prey.name }),
      grew: +(predator.mass - before).toFixed(1),
    });
  }
  // The filter arms a minute into the round. A press is a fish arriving on
  // its button; when live it zaps, otherwise it just buzzes.
  pressFilter(dt) {
    const f = this.filter;
    f.cooldown = Math.max(0, f.cooldown - dt);
    if (!f.armed && C.roundLength - this.remaining >= FILTER.armAfter) {
      f.armed = true;
      this.events.push({ type: "FILTER_ARMED" });
    }
    const players = [...this.players.values()].filter((p) => p.alive);
    const now = players.filter((p) => onButton(p)).map((p) => p.id);
    const arrivals = now.filter((id) => !f.on.includes(id));
    f.on = now;
    for (const id of arrivals) {
      if (f.armed && f.cooldown <= 0) this.zap(id);
      else this.events.push({ type: "BUZZ", by: id });
    }
  }
  // The heaviest player takes the hit, or the heaviest wild fish when alone.
  zap(by) {
    this.filter.cooldown = FILTER.cooldown;
    const players = [...this.players.values()].filter((p) => p.alive);
    const pool =
      players.length > 1
        ? players
        : this.npcs.filter((n) => n.alive && !n.chunk);
    const target = pool.reduce((a, b) => (b.mass > a.mass ? b : a), pool[0]);
    if (!target) return;
    const lost =
      target.mass - Math.max(C.startMass, target.mass * FILTER.shrink);
    target.mass -= lost;
    target.stunned = FILTER.stun;
    if (!target.npc) {
      target.input.forward = 0;
      target.input.strafe = 0;
    }
    // The lost mass scatters as minnows of the same species that anyone can
    // eat (capped small enough for a fresh spawn); they never respawn.
    const count = Math.min(
      12,
      Math.max(2, Math.round(lost / FILTER.chunkMass)),
    );
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + this.random(),
        r = radius(target.mass) + 2 + this.random() * 2;
      const f = {
        id: `chunk-${this.round}-${this.remaining.toFixed(2)}-${i}`,
        npc: true,
        chunk: true,
        mass: Math.min(FILTER.chunkMass, Math.max(0.6, lost / count)),
        color: i % 5,
        species: target.species,
        decision: 0,
      };
      this.spawn(f);
      Object.assign(f, {
        x: clamp(target.x + Math.cos(a) * r, -34, 34),
        y: clamp(target.y + (this.random() - 0.5) * 3, 1.5, 28),
        z: clamp(target.z + Math.sin(a) * r, -34, 34),
      });
      this.npcs.push(f);
    }
    this.events.push({
      type: "ZAP",
      target: target.id,
      by,
      lost: +lost.toFixed(1),
    });
  }
  // Results stay up until a player asks for the next round.
  // Results stay up until someone asks for the next round. Lobby rooms go back
  // to the lobby to ready up again; solo rooms start straight away.
  nextRound() {
    if (this.phase !== "results") return false;
    this.round++;
    if (this.lobby) {
      this.phase = "lobby";
      this.lobby.ready.clear();
      for (const p of this.players.values()) p.alive = false;
      return true;
    }
    this.beginRound();
    return true;
  }
  // Wild fish wander, and the big ones drift toward a lighter player nearby.
  steerNPC(f, dt) {
    f.decision -= dt;
    if (f.decision <= 0) {
      f.turn = (this.random() - 0.5) * 1.5;
      f.vertical = (this.random() - 0.5) * 0.4;
      f.decision = 1 + this.random() * 3;
    }
    const prey = this.phase === "playing" ? this.huntTarget(f) : null;
    f.hunting = !!prey;
    if (prey) {
      const dx = prey.x - f.x,
        dy = prey.y - f.y,
        dz = prey.z - f.z;
      f.turn = clamp(wrap(Math.atan2(dx, dz) - f.yaw) * 3, -1.5, 1.5);
      f.vertical = clamp(
        (Math.atan2(dy, Math.hypot(dx, dz)) - f.pitch) * 2,
        -0.6,
        0.6,
      );
    }
    if (Math.abs(f.x) > 29 || Math.abs(f.z) > 29) {
      const target = Math.atan2(-f.x, -f.z);
      f.turn = clamp(wrap(target - f.yaw), -1.5, 1.5);
    }
    f.yaw += f.turn * dt;
    f.pitch = clamp(f.pitch + f.vertical * dt, -0.45, 0.45);
    if (f.y < 3) f.pitch = 0.35;
    if (f.y > 26) f.pitch = -0.35;
  }
  tick(dt) {
    // An empty tank stops, and so does a tank whose only fish is reading the
    // menu - see setPaused. Both stop everything: the clock, the wild fish and
    // the filter, because a round that carries on without you is not paused.
    if (!this.players.size || this.paused) return;
    if (this.phase === "lobby") {
      // The tank keeps living behind the lobby: wild fish swim, nothing eats.
      this.remaining = this.lobby.duration;
      for (const f of this.npcs)
        if (f.alive) {
          this.steerNPC(f, dt);
          this.move(f, dt, 2.4 + 1 / radius(f.mass));
        }
      return;
    }
    if (this.phase !== "playing") return;
    this.remaining -= dt;
    if (this.remaining <= 0) {
      this.phase = "results";
      this.remaining = 0;
      this.events.push({ type: "ROUND_END" });
      return;
    }
    for (const f of [...this.players.values(), ...this.npcs]) {
      if (!f.alive) {
        f.respawn -= dt;
        if (f.respawn <= 0) {
          if (!f.npc) f.mass = C.startMass;
          this.spawn(f);
        }
        continue;
      }
      f.protection = Math.max(0, f.protection - dt);
      if (f.stunned > 0) {
        f.stunned = Math.max(0, f.stunned - dt);
        continue;
      }
      if (f.npc) this.steerNPC(f, dt);
      else {
        f.inputAge += dt;
        if (f.inputAge > C.inputTimeout) {
          f.input.forward = 0;
          f.input.strafe = 0;
        }
        // Aiming is immediate for movement/camera; the visible fish turns gradually.
        const angle = wrap(f.input.yaw - f.yaw);
        f.yaw += clamp(angle, -C.turnSpeed * dt, C.turnSpeed * dt);
        f.pitch += clamp(
          f.input.pitch - f.pitch,
          -C.turnSpeed * dt,
          C.turnSpeed * dt,
        );
      }
      const speed = f.npc
        ? (2.4 + 1 / radius(f.mass)) * (f.hunting ? C.npcHuntSpeed : 1)
        : C.speed / (1 + Math.max(0, radius(f.mass) - 1) * 0.08);
      this.move(f, dt, speed, f.npc ? direction(f) : movementVector(f.input));
    }
    this.pressFilter(dt);
    const players = [...this.players.values()];
    for (const p of players)
      for (const f of [...this.npcs, ...players])
        if (p.id !== f.id && canEat(p, f)) this.eat(p, f);
    // Wild fish only ever eat players, so the food supply stays steady.
    for (const n of this.npcs)
      for (const p of players) if (canEat(n, p)) this.eat(n, p);
    if (this.npcs.some((n) => n.gone))
      this.npcs = this.npcs.filter((n) => !n.gone);
  }
  snapshot() {
    const encode = (f) => ({
      id: f.id,
      npc: !!f.npc,
      name: f.name,
      species: f.species,
      outfit: f.outfit,
      x: wire(f.x, 2),
      y: wire(f.y, 2),
      z: wire(f.z, 2),
      yaw: wire(f.yaw, 3),
      pitch: wire(f.pitch, 3),
      mass: wire(f.mass, 2),
      score: f.score,
      color: f.color,
      alive: f.alive,
      protection: wire(f.protection, 2),
      respawn: wire(f.respawn, 2),
      killedBy: f.killedBy,
      hidden: f.npc ? undefined : inCover(f),
      stunned: f.stunned > 0 ? wire(f.stunned, 2) : undefined,
    });
    return {
      type: "WORLD_STATE",
      round: this.round,
      phase: this.phase,
      remaining: this.remaining,
      players: [...this.players.values()].map(encode),
      npcs: this.npcs.map(encode),
      filter: {
        armed: this.filter.armed,
        cooldown: Math.ceil(this.filter.cooldown),
      },
      lobby: this.lobby
        ? {
            host: this.host,
            duration: this.lobby.duration,
            difficulty: this.lobby.difficulty,
            ready: [...this.lobby.ready],
          }
        : undefined,
    };
  }
}
