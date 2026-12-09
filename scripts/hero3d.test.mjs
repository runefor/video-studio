import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFrameLifecycle } from "../src/hero3d/frame-lifecycle.mjs";
import { loadHeroAsset } from "./hero-assets.mjs";
import { heroGlb } from "./test-fixtures/hero-model.mjs";

const config = {fps: {numerator: 30_000, denominator: 1001}, seed: 41, width: 320, height: 180, quality: "export"};

test("frame readiness waits for setup and current draw and carries rational timing through resize", async () => {
  const setup = Promise.withResolvers();
  const started = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const drawn = Promise.withResolvers();
  let resized;
  const job = createFrameLifecycle(config, () => {
    started.resolve();
    return setup.promise;
  });
  const resize = job.resize(640, 360);
  await started.promise;
  assert.equal(resized, undefined);
  setup.resolve({
    render(frame) { entered.resolve(frame); return drawn.promise; },
    resize(viewport) { resized = viewport; },
    dispose() {},
  });
  await resize;
  assert.deepEqual(resized, {width: 640, height: 360});

  const ready = job.renderAt(31);
  const frame = await entered.promise;
  assert.deepEqual(frame, {index: 31, time: 31 * 1001 / 30_000, fps: config.fps, seed: config.seed,
    quality: "export", viewport: {width: 640, height: 360}});
  assert.throws(() => job.assertReady(frame), {code: "FRAME_NOT_READY"});
  drawn.resolve();
  job.assertReady(await ready);
  job.dispose();
});

test("superseded frame and late draw cannot replace the current frame", async () => {
  const entered = Promise.withResolvers();
  const oldDraw = Promise.withResolvers();
  const job = createFrameLifecycle(config, async () => ({
    async render(frame) {
      if (frame.index === 25) {
        entered.resolve(frame);
        await oldDraw.promise;
      }
    },
    dispose() {},
  }));
  const rejected = assert.rejects(job.renderAt(25), {code: "FRAME_SUPERSEDED"});
  const oldFrame = await entered.promise;
  const capture = await job.renderAt(2);
  await rejected;
  oldDraw.resolve();
  await oldDraw.promise;
  assert.throws(() => job.assertReady(oldFrame), {code: "FRAME_NOT_READY"});
  job.assertReady(capture);
  job.dispose();
});

test("cancellation rejects setup and disposes a backend that resolves afterwards", async () => {
  const entered = Promise.withResolvers();
  const setup = Promise.withResolvers();
  const disposed = Promise.withResolvers();
  const controller = new AbortController();
  const job = createFrameLifecycle({...config, signal: controller.signal}, () => {
    entered.resolve();
    return setup.promise;
  });
  const failure = new Error("cancelled by caller");
  const rejected = assert.rejects(job.renderAt(0), error => error === failure);
  await entered.promise;
  controller.abort(failure);
  await rejected;
  setup.resolve({dispose: disposed.resolve});
  await disposed.promise;
});

test("setup and frame deadlines cannot produce a ready capture", async () => {
  const keepAlive = setInterval(() => {}, 500);
  try {
    const pending = new Promise(() => {});
    const setup = createFrameLifecycle({...config, setupMs: 10}, () => pending);
    await assert.rejects(setup.prepare(), {code: "FRAME_TIMEOUT"});
    setup.dispose();
    const lateDraw = createFrameLifecycle({...config, frameMs: 10}, async () => ({render: () => pending, dispose() {}}));
    await assert.rejects(lateDraw.renderAt(0), {code: "FRAME_TIMEOUT"});
    lateDraw.dispose();
  } finally {
    clearInterval(keepAlive);
  }
});

test("model staging accepts embedded GLB and rejects missing, corrupt, sidecar-dependent and unsupported-attribute assets", async t => {
  const dir = await mkdtemp(join(tmpdir(), "studio-glb-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const layer = {id: "hero-model", asset: "hero.glb"};
  const path = join(dir, layer.asset);
  assert.throws(() => loadHeroAsset(layer, dir, "demo"), {code: "MISSING_ASSET"});
  await writeFile(path, Buffer.alloc(28));
  assert.throws(() => loadHeroAsset(layer, dir, "demo"), {code: "INVALID_MODEL"});
  await writeFile(path, heroGlb(doc => {
    doc.buffers[0].uri = "mesh.bin";
    return doc;
  }));
  assert.throws(() => loadHeroAsset(layer, dir, "demo"), {code: "UNSUPPORTED_MODEL"});
  await writeFile(path, heroGlb(doc => {
    doc.nodes[0].children = [0];
    return doc;
  }));
  assert.throws(() => loadHeroAsset(layer, dir, "demo"), {code: "INVALID_MODEL"});
  // Blender exports keep UVs even for untextured materials; those stay inert and load.
  await writeFile(path, heroGlb(doc => {
    doc.meshes[0].primitives[0].attributes = {POSITION: 0, NORMAL: 1, TEXCOORD_0: 1};
    return doc;
  }));
  assert.ok(loadHeroAsset(layer, dir, "demo"));
  for (const attributes of [{POSITION: 0, NORMAL: 1, COLOR_0: 1},
    {POSITION: 0, NORMAL: 1, TANGENT: 1}, {POSITION: 0}]) {
    await writeFile(path, heroGlb(doc => {
      doc.meshes[0].primitives[0].attributes = attributes;
      return doc;
    }));
    assert.throws(() => loadHeroAsset(layer, dir, "demo"), {code: "UNSUPPORTED_MODEL", message: /only POSITION, NORMAL and unused TEXCOORD_n/});
  }
  await writeFile(path, heroGlb(doc => {
    doc.meshes[0].primitives[0].mode = 1;
    return doc;
  }));
  assert.throws(() => loadHeroAsset(layer, dir, "demo"), {code: "UNSUPPORTED_MODEL"});
  const valid = heroGlb();
  await writeFile(path, valid);
  assert.deepEqual(loadHeroAsset(layer, dir, "demo"), valid);
});
