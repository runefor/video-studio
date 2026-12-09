import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkVersionedPlan } from "../src/prompt/scene-schema.mjs";
import { loadHeroAsset } from "./hero-assets.mjs";
import { heroGlb, heroManifest } from "./test-fixtures/hero-model.mjs";

const sha256 = data => createHash("sha256").update(data).digest("hex");

async function bundle(t, {glb = heroGlb(), edit, manifestBytes} = {}) {
  const dir = await mkdtemp(join(tmpdir(), "studio-manifest-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await mkdir(join(dir, "prop"));
  const bytes = manifestBytes ?? heroManifest(glb, edit);
  await writeFile(join(dir, "prop", "asset.glb"), glb);
  await writeFile(join(dir, "prop", "manifest.json"), bytes);
  const layer = {id: "hero-prop", kind: "model", asset: "prop/asset.glb", manifest: {path: "prop/manifest.json", sha256: sha256(bytes)}};
  return {dir, layer, load: (override = layer) => loadHeroAsset(override, dir, "demo")};
}

test("a pinned v1 manifest stages the exact GLB it lists, and plain GLB layers still work", async t => {
  const glb = heroGlb();
  const {load} = await bundle(t, {glb});
  assert.deepEqual(load(), glb);
  assert.deepEqual(load({id: "plain", asset: "prop/asset.glb"}), glb);
});

test("corrupted bundles fail before staging", async t => {
  const glb = heroGlb();
  const {dir, layer, load} = await bundle(t, {glb});
  assert.throws(() => load({...layer, manifest: {...layer.manifest, sha256: "0".repeat(64)}}), {code: "MANIFEST_HASH_MISMATCH"});
  const tampered = Buffer.from(glb);
  tampered[tampered.length - 1] ^= 1;
  await writeFile(join(dir, "prop", "asset.glb"), tampered);
  assert.throws(load, {code: "ASSET_HASH_MISMATCH"});
  assert.throws(() => load({...layer, manifest: {...layer.manifest, path: "prop/missing.json"}}), {code: "MISSING_ASSET"});

  const malformed = await bundle(t, {manifestBytes: Buffer.from('{"manifest_version": 1,')});
  assert.throws(malformed.load, {code: "INVALID_MANIFEST"});
  const failedCheck = await bundle(t, {edit: m => ({...m, validation: {...m.validation, glb_import: {status: "fail", evidence: "reports/geometry.json"}}})});
  assert.throws(failedCheck.load, {code: "INVALID_MANIFEST"});
  const wrongColorSpace = await bundle(t, {edit: m => ({...m, materials: {metal: {name: "metal", maps: {base_color: "textures/base.png"}}},
    files: {...m.files, "textures/base.png": {sha256: "0".repeat(64), size_bytes: 1, kind: "texture", color_space: "Non-Color"}}})});
  assert.throws(wrongColorSpace.load, {code: "INVALID_MANIFEST"});
});

test("unsupported manifest versions, spaces, tools, provenance and features fail explicitly", async t => {
  const cases = [
    ["manifest_version", m => ({...m, manifest_version: 2})],
    ["morph_targets", m => ({...m, morph_targets: []})],
    ["coordinate_space", m => ({...m, coordinate_space: {...m.coordinate_space, up: "+Z"}})],
    ["coordinate_space", m => ({...m, coordinate_space: {...m.coordinate_space, meters_per_unit: 0.01}})],
    ["provenance.blender.version", m => ({...m, provenance: {...m.provenance, blender: {version: "4.2.0", build_hash: "000000000000"}}})],
    ["provenance.license", m => ({...m, provenance: {...m.provenance, license: "CC-BY-4.0"}})],
    ["textures", m => ({...m, materials: {metal: {name: "metal", maps: {base_color: "textures/base.png", orm: "textures/orm.png"}}},
      files: {...m.files, "textures/base.png": {sha256: "0".repeat(64), size_bytes: 1, kind: "texture", color_space: "sRGB"},
        "textures/orm.png": {sha256: "0".repeat(64), size_bytes: 1, kind: "texture", color_space: "Non-Color"}}})],
    ["lod", m => ({...m, components: [{id: "body", node: "body", pivot_m: [0, 0, 0], lods: ["lod/body-1.glb"]}]})],
    ["collider", m => ({...m, components: [{id: "hull", node: "hull", pivot_m: [0, 0, 0], role: "collision"}]})],
    ["rig", m => ({...m, rig: {kind: "skinned", pose: "animated", joints: []}})],
  ];
  for (const [field, edit] of cases) {
    const {load} = await bundle(t, {edit});
    assert.throws(load, error => error.code === "UNSUPPORTED_MANIFEST" && error.details.field === field, field);
  }
  const rigid = await bundle(t, {edit: m => ({...m, rig: {kind: "rigid_hierarchy", pose: "authored_static", joints: []}})});
  assert.ok(rigid.load());
});

test("the layer must reference the GLB that its manifest lists", async t => {
  const {dir, layer, load} = await bundle(t);
  await writeFile(join(dir, "other.glb"), heroGlb());
  assert.throws(() => load({...layer, asset: "other.glb"}), {code: "INVALID_PLAN"});
});

test("plan schema accepts a pinned manifest reference and rejects malformed ones", () => {
  const plan = manifest => ({schemaVersion: 1, seed: 0, fps: 25, scenes: [{id: "scene-1", kind: "card", frames: 6,
    layers: [{id: "hero", kind: "model", asset: "prop/asset.glb", ...(manifest && {manifest})}]}]});
  checkVersionedPlan(plan());
  checkVersionedPlan(plan({path: "prop/manifest.json", sha256: "a".repeat(64)}));
  for (const manifest of [{path: "prop/manifest.json"}, {path: "../manifest.json", sha256: "a".repeat(64)},
    {path: "prop/manifest.txt", sha256: "a".repeat(64)}, {path: "prop/manifest.json", sha256: "A".repeat(64)},
    {path: "prop/manifest.json", sha256: "a".repeat(64), url: "https://example.com/m.json"}]) {
    assert.throws(() => checkVersionedPlan(plan(manifest)), {name: "PlanError"}, JSON.stringify(manifest));
  }
});
