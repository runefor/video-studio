import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import * as hero3d from "../.agents/skills/motionmaxxing/runtime/hero3d/hero3d.js";
import { cameraTracks, heroScene, resolveCamera, resolveModelLayer, scenePresets, trackPose } from "../src/hero3d/scene-presets.mjs";
import { validatePlan } from "../src/prompt/plan.mjs";
import { discoverTechniques } from "../src/prompt/techniques.mjs";

const {THREE} = hero3d;
const plan = layer => ({schemaVersion: 1, seed: 7, slug: "scene-01", format: "square", style: "cinema", fps: 25,
  scenes: [{id: "scene-1", kind: "card", frames: 24, layers: [{id: "set-1", kind: "model", ...layer}]}]});
const distance = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));
const samples = Array.from({length: 21}, (_, i) => i / 20);

test("spatial camera tracks are pure, clamped and stay on their path", () => {
  for (const track of Object.keys(cameraTracks)) {
    const camera = resolveCamera({track, target: [1, 2, -3]});
    for (const progress of samples) assert.deepEqual(trackPose(camera, progress), trackPose(camera, progress));
    assert.deepEqual(trackPose(camera, -1), trackPose(camera, 0));
    assert.deepEqual(trackPose(camera, 2), trackPose(camera, 1));
    assert.ok(samples.every(progress => trackPose(camera, progress).position.every(Number.isFinite)));
  }
  const orbit = resolveCamera({track: "orbit", target: [1, 0, 0], radius: 5, height: 2, fromAzimuth: -90, toAzimuth: 90});
  for (const progress of samples) {
    const [x, y, z] = trackPose(orbit, progress).position;
    assert.ok(Math.abs(Math.hypot(x - 1, z) - 5) < 1e-9 && y === 2);
  }
  assert.ok(Math.abs(trackPose(orbit, 0).position[0] - -4) < 1e-9 && Math.abs(trackPose(orbit, 1).position[0] - 6) < 1e-9);
  const dolly = resolveCamera({track: "dolly", fromDistance: 12, toDistance: 4, height: 0});
  const gaps = samples.map(progress => distance(trackPose(dolly, progress).position, dolly.target));
  assert.ok(gaps.every((gap, i) => gap <= 12 + 1e-9 && gap >= 4 - 1e-9 && (i === 0 || gap <= gaps[i - 1])));
  const crane = resolveCamera({track: "crane", fromHeight: -1, toHeight: 6});
  assert.ok(samples.every(progress => {
    const [x, y, z] = trackPose(crane, progress).position;
    return y >= -1 && y <= 6 && Math.abs(Math.hypot(x, z) - crane.radius) < 1e-9;
  }));
  const rack = resolveCamera({track: "rack-focus", fromFocus: 3, toFocus: 9, ease: "linear"});
  assert.deepEqual(trackPose(rack, 0).position, trackPose(rack, 1).position);
  assert.deepEqual(samples.map(progress => trackPose(rack, progress).focus), samples.map(progress => 3 + 6 * progress));
});

test("registry separates 2D frame moves from spatial camera tracks and lists presets", () => {
  const entries = discoverTechniques("hyperframes");
  assert.ok(entries.filter(entry => entry.kind === "camera").every(entry => entry.space === "frame"));
  assert.deepEqual(entries.filter(entry => entry.kind === "camera-3d").map(entry => [entry.id, entry.space]),
    Object.keys(cameraTracks).map(id => [id, "world"]));
  assert.deepEqual(entries.filter(entry => entry.kind === "scene-preset").map(entry => entry.id), Object.keys(scenePresets));
  assert.ok(discoverTechniques("ffmpeg").every(entry => entry.kind !== "camera-3d" && entry.kind !== "scene-preset"));
});

test("schema validates presets, import transforms, lighting and bounded camera parameters", () => {
  for (const id of Object.keys(scenePresets)) validatePlan(plan({preset: id}));
  validatePlan(plan({preset: "product-reveal", material: "satin", color: "#336699", lighting: "daylight",
    camera: {track: "rack-focus", target: [0, 1, 0], fromFocus: 4, toFocus: 8, ease: "linear"}}));
  validatePlan(plan({asset: "models/set.glb", transform: "physical", lighting: "studio", camera: {track: "crane"}}));
  const cases = [
    [{}, "INVALID_PLAN"],
    [{preset: "mechanical-hero", asset: "models/set.glb"}, "INVALID_PLAN"],
    [{preset: "robot"}, "UNKNOWN_PRESET"],
    [{preset: "architecture", transform: "physical"}, "UNKNOWN_PRESET"],
    [{preset: "architecture", manifest: {path: "set/manifest.json", sha256: "0".repeat(64)}}, "UNKNOWN_PRESET"],
    [{asset: "models/set.glb", transform: "stretch"}, "INVALID_PLAN"],
    [{asset: "models/set.glb", material: "chrome"}, "INVALID_PLAN"],
    [{preset: "architecture", lighting: "neon"}, "INVALID_PARAMETER"],
    [{preset: "architecture", color: "red"}, "INVALID_PARAMETER"],
    [{preset: "architecture", camera: {track: "pan-right"}}, "UNKNOWN_CAMERA"],
    [{preset: "architecture", camera: {target: [0, 0, 0]}}, "UNKNOWN_CAMERA"],
    [{preset: "architecture", camera: {track: "orbit", radius: 0}}, "INVALID_PARAMETER"],
    [{preset: "architecture", camera: {track: "orbit", target: [0, 0]}}, "INVALID_PARAMETER"],
    [{preset: "architecture", camera: {track: "dolly", ease: "bounce"}}, "INVALID_PARAMETER"],
    [{preset: "architecture", camera: {track: "crane", fromFocus: 2}}, "INVALID_PLAN"],
  ];
  for (const [layer, code] of cases) assert.throws(() => validatePlan(plan(layer)), {code}, JSON.stringify(layer));
});

test("import transform policy: fit is an explicit single-object option, physical keeps the authored frame", () => {
  const model = () => {
    const root = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 1, 2));
    mesh.position.set(10, 0.5, -3);
    root.add(mesh);
    return root;
  };
  const fitted = new THREE.Box3().setFromObject(hero3d.placeModel(model(), 2));
  assert.deepEqual(fitted.getSize(new THREE.Vector3()).toArray(), [2, 0.5, 1]);
  assert.ok(fitted.getCenter(new THREE.Vector3()).length() < 1e-9);
  const physical = new THREE.Box3().setFromObject(hero3d.placeModel(model(), false));
  assert.deepEqual([physical.min.toArray(), physical.max.toArray()], [[8, 0, -4], [12, 1, -2]]);
  assert.throws(() => hero3d.placeModel(new THREE.Group(), false), /no drawable extent/);

  const data = new ArrayBuffer(4);
  const glb = layer => heroScene(hero3d, {frames: 2, ...resolveModelLayer(layer)}, 0, data).options;
  assert.deepEqual(glb({asset: "a.glb"}).objects, [{id: "hero", kind: "gltf", data, fit: 2}]);
  assert.equal(glb({asset: "a.glb", transform: "physical"}).objects[0].fit, false);
  // A GLB layer without a camera or lighting keeps the previous hero3d defaults.
  assert.deepEqual(resolveModelLayer({asset: "a.glb", rotationY: [-25, 35]}), {transform: "fit", rotationY: [-25, 35]});
  assert.deepEqual(Object.keys(glb({asset: "a.glb"})), ["objects"]);
});

function buildPreset(preset, seed) {
  const scene = {frames: 48, ...resolveModelLayer({preset})};
  const {options, state} = heroScene(hero3d, scene, seed);
  const objects = options.build();
  let triangles = 0, meshes = 0;
  const hash = createHash("sha256");
  for (const root of Object.values(objects).filter(object => !object.parent)) {
    root.updateMatrixWorld(true);
    root.traverse(object => {
      if (!object.isMesh) return;
      const {index, attributes: {position}} = object.geometry;
      meshes++;
      triangles += (index ? index.count : position.count) / 3;
      hash.update(new Uint8Array(position.array.buffer)).update(new Float64Array(object.matrixWorld.elements));
    });
  }
  return {objects, state, scene, triangles, meshes, hash: hash.digest("hex")};
}

test("presets are deterministic for a seed, vary across seeds and stay within the scene budget", () => {
  for (const preset of Object.keys(scenePresets)) {
    const seeds = Array.from({length: 12}, (_, seed) => buildPreset(preset, seed * 977));
    assert.equal(buildPreset(preset, 977).hash, seeds[1].hash, preset);
    assert.ok(new Set(seeds.map(result => result.hash)).size > 1, `${preset} uses its seed`);
    for (const {triangles, meshes} of seeds) assert.ok(triangles <= 20_000 && meshes <= 24, `${preset}: ${triangles} triangles, ${meshes} meshes`);
    const {state} = seeds[3];
    const frames = [0, 47, 12, 0, 47].map(index => state({index, time: index / 25}));
    assert.deepEqual([frames[3], frames[4]], [frames[0], frames[1]]);
    assert.notDeepEqual(frames[0].camera.position, frames[1].camera.position);
  }
});

test("meshing gears keep tooth contact at every frame and non-meshing gears clear", () => {
  for (let seed = 0; seed < 64; seed++) {
    const {gears: [first, , third], module} = scenePresets["mechanical-hero"].layout(hero3d.rng(seed));
    const gap = Math.hypot(first.center[0] - third.center[0], first.center[1] - third.center[1]);
    assert.ok(gap >= (first.teeth + third.teeth + 4) * module / 2, `seed ${seed}`);
  }
  const {scene} = buildPreset("mechanical-hero", 5);
  const {state} = heroScene(hero3d, scene, 5);
  const {gears} = scenePresets["mechanical-hero"].layout(hero3d.rng(5));
  for (const index of [0, 13, 29, 47]) {
    const angles = gears.map((_, i) => state({index, time: index / 25}).objects[`gear-${i + 1}`].rotation[2]);
    for (let i = 1; i < gears.length; i++) {
      const [a, b] = [gears[i - 1], gears[i]];
      const toward = Math.atan2(b.center[1] - a.center[1], b.center[0] - a.center[0]);
      // Fraction of a tooth pitch between the nearest tooth of A and the nearest gap of B on the centre line.
      const phase = (angle, direction, teeth, offset) => {
        const value = ((direction - angle) * teeth / (2 * Math.PI) + offset) % 1;
        return (value + 1) % 1;
      };
      // Rolling contact moves them in opposite directions, so the offsets cancel.
      const offset = (phase(angles[i - 1], toward, a.teeth, 0) + phase(angles[i], toward + Math.PI, b.teeth, -0.5)) % 1;
      assert.ok(Math.min(offset, 1 - offset) < 1e-6, `gears ${i}/${i + 1} at frame ${index}`);
    }
  }
});
