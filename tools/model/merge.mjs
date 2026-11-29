/*
 * merge.mjs — the fish and the scenery in fewer draw calls, by colouring the
 * vertices instead of the materials.
 *
 *   cd tools/model && npm install && npm run merge
 *
 * Run it after tools/blender/create_fish.py or create_scenery.py has written
 * new models: it rewrites the shipped files in client/assets/ in place, and is
 * safe to run twice (a merged file merges to itself). Blender stays the source
 * of truth; this is a packaging step that changes how a model is drawn, never
 * what it looks like.
 *
 * WHY. At Sharper the tank was 718 draw calls (2026-11-29), and two kinds of
 * model were most of them. The scenery pack is static props built from dozens
 * of little meshes — the wreck alone was 73, in four colours — and costs ~220
 * draws for 15k triangles. Every fish part carries several materials that
 * differ only in colour (and a little in roughness), so an angelfish was 19
 * draws where its animation needs 6. On a phone a draw call costs more than a
 * triangle, and the glow layer is not even in this: only the lamps glow.
 * neonfox's fox went the same way (neonfox/tools/model/lighten.mjs), and the
 * arcade's islands before it ("colour by vertex, not by material").
 *
 * WHAT IT DOES.
 *  - Bakes each primitive's base colour into a COLOR_0 attribute (linear, as
 *    glTF wants; fish.js and scenery.js turn it to gamma for StandardMaterial,
 *    the same conversion they gave the material colour). An existing COLOR_0 is
 *    multiplied, so a second run changes nothing. VEC3 and never VEC4: Babylon
 *    reads a four-component vertex colour as vertex alpha, and a mesh with
 *    vertex alpha is drawn as transparent — sorted, without depth writes.
 *  - Gives each mesh ONE white material whose roughness is its parts' average,
 *    weighted by triangles — the only property besides colour the game reads
 *    (fish.js and scenery.js turn it into a highlight). Fish roughness spans
 *    0.24–0.45, a specular power of 65–85, which nobody can tell apart on a
 *    fish; the props' highlights are fainter still.
 *  - Drops UVs: no material in either pack has a texture.
 *  - Joins primitives. Scenery is flattened first, so each prop becomes one
 *    primitive. Fish join only WITHIN each mesh, because a fish's moving parts
 *    hang under their own animated pivots (Tail, pectoral, dorsal…) and the
 *    swim clip turns those nodes. A single skin, as the fox got, would have
 *    merged further, but instances of a skinned mesh share one skeleton, and
 *    every fish here is an instance with its own swim phase and its own dash.
 *
 * Fish tiers -low, standard and -high are merged; -hd is Ultra's, which the
 * game no longer loads, and is left as Blender wrote it.
 *
 * SELF-CHECKS: every file keeps its triangle count, and a fish keeps every
 * animated node and channel. Any failure throws before the file is written.
 */
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Logger, NodeIO } from "@gltf-transform/core";
import { flatten, join, prune, dedup } from "@gltf-transform/functions";

const ASSETS = fileURLToPath(new URL("../../client/assets/", import.meta.url));
const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.WARN));

const triangles = (doc) =>
  doc
    .getRoot()
    .listMeshes()
    .flatMap((m) => m.listPrimitives())
    .reduce(
      (n, p) =>
        n +
        (p.getIndices()
          ? p.getIndices().getCount()
          : p.getAttribute("POSITION").getCount()) /
          3,
      0,
    );
const drawCalls = (doc) =>
  doc
    .getRoot()
    .listMeshes()
    .reduce((n, m) => n + m.listPrimitives().length, 0);
const animatedNodes = (doc) =>
  doc
    .getRoot()
    .listAnimations()
    .flatMap((a) =>
      a
        .listChannels()
        .map((c) => `${c.getTargetNode()?.getName()}.${c.getTargetPath()}`),
    )
    .sort()
    .join(",");

/** Base colour into COLOR_0, multiplied with any colour already there. */
function bakeColour(doc, prim) {
  const material = prim.getMaterial();
  if (
    material &&
    (material.getBaseColorTexture() ||
      material.getEmissiveTexture() ||
      material.getNormalTexture())
  )
    throw new Error(
      `material "${material.getName()}" has a texture; vertex colour cannot stand in for it`,
    );
  if (material && material.getAlphaMode() !== "OPAQUE")
    throw new Error(`material "${material.getName()}" is not opaque`);
  const [r, g, b, a] = material ? material.getBaseColorFactor() : [1, 1, 1, 1];
  const count = prim.getAttribute("POSITION").getCount();
  if (a !== 1)
    throw new Error(`material "${material.getName()}" has alpha ${a}`);
  const old = prim.getAttribute("COLOR_0");
  const out = new Float32Array(count * 3);
  const el = [];
  for (let i = 0; i < count; i++) {
    const c = old ? old.getElement(i, el) : [1, 1, 1];
    if (c.length > 3 && c[3] !== 1)
      throw new Error("a vertex colour already carries alpha");
    out.set([c[0] * r, c[1] * g, c[2] * b], i * 3);
  }
  const accessor = doc
    .createAccessor()
    .setType("VEC3")
    .setArray(out)
    .setBuffer(doc.getRoot().listBuffers()[0]);
  prim.setAttribute("COLOR_0", accessor);
  for (const semantic of prim.listSemantics())
    if (semantic.startsWith("TEXCOORD_")) prim.setAttribute(semantic, null);
}

/** One white material per mesh, its roughness the parts' triangle-weighted mean. */
function unifyMaterial(doc, mesh, name) {
  const prims = mesh.listPrimitives();
  let weight = 0,
    rough = 0,
    doubleSided = null;
  for (const p of prims) {
    const m = p.getMaterial();
    const tris =
      (p.getIndices()?.getCount() ?? p.getAttribute("POSITION").getCount()) / 3;
    weight += tris;
    rough += tris * (m ? m.getRoughnessFactor() : 1);
    const ds = m ? m.getDoubleSided() : false;
    if (doubleSided === null) doubleSided = ds;
    else if (doubleSided !== ds)
      throw new Error(`${name}: parts disagree on double-sidedness`);
  }
  const material = doc
    .createMaterial(name)
    .setBaseColorFactor([1, 1, 1, 1])
    .setRoughnessFactor(weight ? rough / weight : 1)
    .setMetallicFactor(0)
    .setDoubleSided(Boolean(doubleSided));
  for (const p of prims) {
    bakeColour(doc, p);
    p.setMaterial(material);
  }
}

async function mergeFile(file, kind) {
  const doc = await io.read(file);
  const before = {
    tris: triangles(doc),
    draws: drawCalls(doc),
    anims: animatedNodes(doc),
  };
  const base = path.basename(file, ".glb");
  if (kind === "scenery") {
    if (doc.getRoot().listAnimations().length)
      throw new Error(
        `${base}: scenery is animated; flattening would break it`,
      );
    // One material for the whole prop, then one primitive.
    const prims = doc
      .getRoot()
      .listMeshes()
      .flatMap((m) => m.listPrimitives());
    const holder = { listPrimitives: () => prims };
    unifyMaterial(doc, holder, base);
    await doc.transform(
      flatten(),
      join({ keepMeshes: false, keepNamed: false }),
      dedup(),
      prune(),
    );
  } else {
    for (const mesh of doc.getRoot().listMeshes())
      unifyMaterial(doc, mesh, `${base} ${mesh.getName()}`);
    await doc.transform(
      join({ keepMeshes: true, keepNamed: true }),
      dedup(),
      prune(),
    );
  }
  const after = {
    tris: triangles(doc),
    draws: drawCalls(doc),
    anims: animatedNodes(doc),
  };
  if (after.tris !== before.tris)
    throw new Error(`${base}: ${before.tris} triangles became ${after.tris}`);
  if (after.anims !== before.anims)
    throw new Error(`${base}: the animated nodes changed`);
  await io.write(file, doc);
  return `${base.padEnd(26)} ${String(before.draws).padStart(3)} -> ${String(after.draws).padStart(2)} draws, ${before.tris} tris`;
}

const fish = readdirSync(path.join(ASSETS, "models"))
  .filter((f) => f.endsWith(".glb") && !f.endsWith("-hd.glb"))
  .sort();
const scenery = readdirSync(path.join(ASSETS, "scenery"))
  .filter((f) => f.endsWith(".glb"))
  .sort();
for (const f of fish)
  console.log(await mergeFile(path.join(ASSETS, "models", f), "fish"));
for (const f of scenery)
  console.log(await mergeFile(path.join(ASSETS, "scenery", f), "scenery"));
