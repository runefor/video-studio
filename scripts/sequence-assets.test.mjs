import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { editingProfile } from "../src/prompt/render-contract.mjs";
import { formatCopyTable } from "../src/shared/copy-table.mjs";
import { choose, createChoices } from "./choices.mjs";
import { deliver } from "./deliver.mjs";
import { repairProject } from "./repair.mjs";
import { undoPlan } from "./history.mjs";
import { receiveMotionResult } from "./motion-result.mjs";
import { placeSequence } from "./place-sequence.mjs";
import { renderFFmpeg } from "./render-ffmpeg.mjs";
import { verifyProject, writeRecord } from "./render-record.mjs";
import { loadSequenceAsset } from "./sequence-assets.mjs";

const blob = bytes => ({bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")});

function pngChunk(tag, data) {
  const buf = Buffer.alloc(data.length + 12);
  buf.writeUInt32BE(data.length);
  buf.write(tag, 4);
  data.copy(buf, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
  return buf;
}

// Build a deterministic non-interlaced 8-bit RGB or RGBA solid-color PNG.
function makeSolidPng(width, height, [r, g, b, a]) {
  const rgba = a !== undefined;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = rgba ? 6 : 2;
  const channels = rgba ? 4 : 3;
  const stride = width * channels + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const offset = y * stride + 1 + x * channels;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      if (rgba) raw[offset + 3] = a;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeMotionSource(dir, colors, {rgba = false, width = 16, height = 16, fps = 25} = {}) {
  mkdirSync(join(dir, "frames"), {recursive: true});
  const profile = rgba ? "png-sequence-rgba/1" : "png-sequence-rgb/1";
  const frames = colors.map((color, index) => {
    const png = makeSolidPng(width, height, color);
    const path = `frames/frame-${String(index).padStart(6, "0")}.png`;
    writeFileSync(join(dir, path), png);
    return {index, pts: String(index), duration: "1", file: {path, ...blob(png)}};
  });
  const artifact = blob(Buffer.from("synthetic"));
  const receipt = {
    schema: "render-result/1", status: "complete", jobId: "test-job", attemptId: "one",
    producer: {
      id: "motion", version: "0.2.0", backend: "dom-chromium", source: {artifact},
      distribution: {id: "runefor-motion", kind: "sdk", version: "0.2.0", artifact},
      tools: [{id: "test", version: "1", artifact}],
    },
    inputs: {job: artifact, project: artifact, assets: []},
    requested: {profile, quality: "fixed-export"},
    readiness: {status: "all-frames-ready", readyFrameCount: frames.length, policy: "dom-frame-ready-v1"},
    output: {
      id: "frames", kind: "sequence",
      media: {
        profile, width, height, container: "png-sequence",
        video: {codec: "png", pixelFormat: rgba ? "rgba" : "rgb24", bitDepth: 8, alpha: rgba ? "straight" : "none"},
        color: {matrix: "gbr", range: "full", primaries: "unspecified", transfer: "unspecified"},
        audio: {mode: "none", streams: 0},
      },
      timing: {fps: `${fps}/1`, timeBase: `1/${fps}`, frameCount: frames.length, durationTicks: String(frames.length)},
      frames,
    },
  };
  writeFileSync(join(dir, "render-result.json"), JSON.stringify(receipt));
}

test("receive-motion -> place-sequence pins verification/1, catches tampering and supports undo", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-seq-pin-"));
  const previous = process.cwd();
  process.chdir(cwd);
  t.after(() => {
    process.chdir(previous);
    rmSync(cwd, {recursive: true, force: true});
  });

  const slug = "video-01";
  mkdirSync(join(cwd, "private", slug), {recursive: true});
  mkdirSync(join(cwd, "public", slug), {recursive: true});
  const planFile = join(cwd, "private", slug, "video.json");
  const initial = {
    schemaVersion: 1, seed: 0, slug, engine: "ffmpeg", format: "square", style: "cinema", fps: 25,
    scenes: [{id: "scene-1", kind: "card", frames: 3, title: "s1"}],
  };
  writeFileSync(planFile, JSON.stringify(initial, null, 2) + "\n");
  writeFileSync(join(cwd, "public", slug, "copy.md"), formatCopyTable({s1: "시퀀스 검증"}));

  const extSource = join(cwd, "external-motion");
  makeMotionSource(extSource, [[240, 20, 20], [20, 240, 20], [20, 20, 240]]);
  await receiveMotionResult(extSource, join(cwd, "public", slug, "shot-01"));

  const project = {kind: "prompt", slug, file: planFile};
  const placed = placeSequence(project, 1, "shot-01/bundle/frames");
  assert.equal(placed.role, "background");
  assert.equal(placed.verification?.path, "shot-01/verification.json");

  const updated = JSON.parse(readFileSync(planFile, "utf8"));
  assert.equal(updated.scenes[0].kind, "sequence");
  assert.equal(updated.scenes[0].sequence, "shot-01/bundle/frames");

  // Tampering with one byte of a verified PNG frame fails before capture with FRAME_INTEGRITY_MISMATCH.
  const frame1 = join(cwd, "public", slug, "shot-01/bundle/frames/frame-000001.png");
  const cleanBytes = readFileSync(frame1);
  const tampered = Buffer.from(cleanBytes);
  tampered[tampered.length - 1] ^= 1;
  writeFileSync(frame1, tampered);
  assert.throws(() => loadSequenceAsset({
    sequence: updated.scenes[0].sequence,
    verification: updated.scenes[0].verification,
    requiredFrames: 3,
    fps: 25,
  }, join(cwd, "public", slug), slug), {code: "FRAME_INTEGRITY_MISMATCH"});
  writeFileSync(frame1, cleanBytes);

  undoPlan(project);
  assert.deepEqual(JSON.parse(readFileSync(planFile, "utf8")), initial);
});

test("sequence loader rejects gaps, short sequences, mixed sizes and opaque full-opacity overlays", t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-seq-rules-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  mkdirSync(join(dir, "gap"));
  writeFileSync(join(dir, "gap/0001.png"), makeSolidPng(8, 8, [10, 20, 30]));
  writeFileSync(join(dir, "gap/0003.png"), makeSolidPng(8, 8, [10, 20, 30]));
  assert.throws(() => loadSequenceAsset({sequence: "gap", requiredFrames: 2}, dir, "video-01"), {code: "INCOMPLETE_SEQUENCE"});

  mkdirSync(join(dir, "short"));
  writeFileSync(join(dir, "short/0000.png"), makeSolidPng(8, 8, [10, 20, 30]));
  assert.throws(() => loadSequenceAsset({sequence: "short", requiredFrames: 3}, dir, "video-01"), {code: "INCOMPLETE_SEQUENCE"});

  mkdirSync(join(dir, "mixed"));
  writeFileSync(join(dir, "mixed/0000.png"), makeSolidPng(8, 8, [10, 20, 30]));
  writeFileSync(join(dir, "mixed/0001.png"), makeSolidPng(16, 8, [10, 20, 30]));
  assert.throws(() => loadSequenceAsset({sequence: "mixed", requiredFrames: 2}, dir, "video-01"), {code: "PNG_PROFILE_MISMATCH"});

  mkdirSync(join(dir, "opaque"));
  writeFileSync(join(dir, "opaque/0000.png"), makeSolidPng(8, 8, [10, 20, 30]));
  assert.throws(() => loadSequenceAsset({sequence: "opaque", requiredFrames: 1, isOverlay: true, opacity: 1}, dir, "video-01"),
    {code: "MISSING_OVERLAY_ALPHA"});
});

const hasFfmpeg = ["ffmpeg", "ffprobe"].every(tool => spawnSync(tool, ["-version"]).status === 0);

test("FFmpeg renders RGB sequence backgrounds and windowed RGBA overlays accurately and records frame hashes", {
  skip: !hasFfmpeg,
}, async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "studio-seq-render-")));
  const previous = process.cwd();
  process.chdir(cwd);
  t.after(() => {
    process.chdir(previous);
    rmSync(cwd, {recursive: true, force: true});
  });

  const slug = "video-01";
  const assetsDir = join(cwd, "public", slug);
  mkdirSync(join(cwd, "private", slug), {recursive: true});
  mkdirSync(join(assetsDir, "ink-bg"), {recursive: true});

  // 4-frame pure blue background sequence (Ink Studio style external sequence, 1-based numbering).
  for (let i = 1; i <= 4; i++) {
    writeFileSync(join(assetsDir, "ink-bg", `shot_${String(i).padStart(4, "0")}.png`), makeSolidPng(32, 32, [0, 0, 255]));
  }
  // 2-frame receipt-verified RGBA overlay (semi/opaque pure red on frames [1, 3)).
  const extOverlay = join(cwd, "motion-overlay");
  makeMotionSource(extOverlay, [[255, 0, 0, 255], [0, 255, 0, 200]], {rgba: true, width: 32, height: 32});
  await receiveMotionResult(extOverlay, join(assetsDir, "hud"));

  const planFile = join(cwd, "private", slug, "video.json");
  const basePlan = {
    schemaVersion: 1, seed: 0, slug, engine: "ffmpeg", format: "square", style: "cinema", fps: 25,
    scenes: [{id: "scene-1", kind: "card", frames: 4, title: "s1"}],
  };
  writeFileSync(planFile, JSON.stringify(basePlan, null, 2) + "\n");
  writeFileSync(join(assetsDir, "copy.md"), formatCopyTable({s1: "문구"}));

  const project = {kind: "prompt", slug, file: planFile};
  placeSequence(project, 1, "ink-bg");
  placeSequence(project, 1, "hud/bundle/frames", {overlay: true, id: "hud-1", from: "0.04", to: "0.12"});

  // Remove title key so render works even on core FFmpeg builds without drawtext, and test lossless RGB24 editingProfile!
  const plan = JSON.parse(readFileSync(planFile, "utf8"));
  delete plan.scenes[0].title;
  writeFileSync(planFile, JSON.stringify(plan, null, 2) + "\n");

  const losslessMov = join(cwd, "out", slug, "delivery.mov");
  renderFFmpeg({plan, copy: {}, assetsDir, output: losslessMov, scale: 32 / 1080, showText: false, profile: editingProfile});

  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", losslessMov, "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
  assert.equal(raw.length, 4 * 3);
  const frameRgb = index => [...raw.subarray(index * 3, index * 3 + 3)];
  // Frame 0: pure blue background (overlay inactive before startFrame=1)
  assert.ok(frameRgb(0)[2] > 240 && frameRgb(0)[0] < 10);
  // Frame 1: pure red overlay (alpha=255)
  assert.ok(frameRgb(1)[0] > 240 && frameRgb(1)[2] < 10);
  // Frame 2: green alpha=200 blended over blue background (green > 180, blue ~ 55)
  assert.ok(frameRgb(2)[1] > 180 && frameRgb(2)[2] > 35 && frameRgb(2)[2] < 80);
  // Frame 3: back to pure blue background (overlay inactive at endFrame=3)
  assert.ok(frameRgb(3)[2] > 240 && frameRgb(3)[0] < 10);

  // Verify reproduction record tracks individual sequence PNGs.
  const mp4Out = join(cwd, "out", slug, "ffmpeg.mp4");
  renderFFmpeg({plan, copy: {}, assetsDir, output: mp4Out, scale: 32 / 1080, showText: false});
  writeRecord({output: mp4Out, project, plan, engine: "ffmpeg", stage: "render", command: ["render", slug, "--engine", "ffmpeg"]});
  assert.equal(verifyProject(project, "ffmpeg")[0].status, "verified");

  // Mutating a single background PNG invalidates verifyProject with STALE_INPUT.
  writeFileSync(join(assetsDir, "ink-bg", "shot_0003.png"), makeSolidPng(32, 32, [255, 255, 0]));
  const rejected = verifyProject(project, "ffmpeg")[0];
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.errors[0].code, "STALE_INPUT");
  assert.ok(rejected.errors[0].paths.includes(`public/${slug}/ink-bg/shot_0003.png`));
});

function sequenceFixture(t, scenes) {
  const cwd = mkdtempSync(join(tmpdir(), "studio-layers-"));
  const previous = process.cwd();
  process.chdir(cwd);
  t.after(() => {
    process.chdir(previous);
    rmSync(cwd, {recursive: true, force: true});
  });
  const slug = "video-01";
  const assetsDir = join(cwd, "public", slug);
  const file = join(cwd, "private", slug, "video.json");
  mkdirSync(join(cwd, "private", slug), {recursive: true});
  const plan = {schemaVersion: 1, seed: 0, slug, engine: "ffmpeg", format: "square", style: "cinema", fps: 25, scenes};
  writeFileSync(file, JSON.stringify(plan));
  for (const [dir, color] of [["blue", [0, 0, 255]], ["red", [255, 0, 0, 255]], ["green", [0, 255, 0, 255]]]) {
    mkdirSync(join(assetsDir, dir), {recursive: true});
    for (let i = 0; i < 4; i++) writeFileSync(join(assetsDir, dir, i + ".png"), makeSolidPng(32, 32, color));
  }
  writeFileSync(join(assetsDir, "copy.md"), formatCopyTable({s1: "문구"}));
  return {project: {kind: "prompt", slug, file}, assetsDir, plan, cwd};
}

const background = {id: "scene-1", kind: "sequence", sequence: "blue", frames: 4};
const red = {id: "red-layer", kind: "overlay", sequence: "red"};

test("a verified sequence at another frame rate is refused at placement, render and repair", async t => {
  const card = {id: "scene-1", kind: "card", frames: 4, title: "s1"};
  const {project, plan, assetsDir, cwd} = sequenceFixture(t, [card]);
  const place = (source, options) => placeSequence(project, 1, `${source}/bundle/frames`, options);
  for (const [name, fps] of [["fast", 60], ["match", 25]]) {
    const source = join(cwd, `motion-${name}`);
    makeMotionSource(source, Array(150).fill([255, 0, 0, 200]), {rgba: true, fps});
    await receiveMotionResult(source, join(assetsDir, name));
  }

  for (const options of [{}, {overlay: true}]) {
    assert.throws(() => place("fast", options),
      {code: "SEQUENCE_FPS_MISMATCH", message: /60\/1 fps but the plan is 25 fps/});
  }
  assert.deepEqual(JSON.parse(readFileSync(project.file)), plan);

  // A plan saved before this check, or edited by hand, fails before rendering.
  const verification = {path: "fast/verification.json", ...blob(readFileSync(join(assetsDir, "fast/verification.json")))};
  delete verification.bytes;
  const saved = {...plan, scenes: [{id: "scene-1", kind: "sequence", sequence: "fast/bundle/frames", verification, frames: 4}]};
  assert.throws(() => renderFFmpeg({plan: saved, copy: {}, assetsDir, output: join(cwd, "out.mp4")}), {code: "SEQUENCE_FPS_MISMATCH"});

  place("match");
  place("match", {overlay: true, from: "0", to: "0.16"});
  // Repair checks the longer scene against the same plan rate.
  const {applied} = repairProject(project, {dryRun: true});
  assert.deepEqual(applied.map(action => action.code), ["extend-scene"]);
});

test("sequence previews remain selectable until a source frame changes", {skip: !hasFfmpeg}, async t => {
  const {project, assetsDir} = sequenceFixture(t, [{...background, layers: [red]}]);
  const {id} = createChoices(project);
  assert.deepEqual(await choose(project, "a", {id}), {id, choice: "a"});
  writeFileSync(join(assetsDir, "red", "1.png"), makeSolidPng(32, 32, [0, 255, 0, 255]));
  await assert.rejects(choose(project, "b", {id}), /비교 영상을 만든 뒤/);
});

test("adjacent overlays composite in order and restore the lower layer after the window", {skip: !hasFfmpeg}, t => {
  const green = {id: "green-layer", kind: "overlay", sequence: "green", startFrame: 1, endFrame: 3};
  const {plan, assetsDir, cwd} = sequenceFixture(t, [{...background, layers: [red, green]}]);
  const output = join(cwd, "out", "layers.mov");
  renderFFmpeg({plan, copy: {}, assetsDir, output, scale: 32 / 1080, showText: false, profile: editingProfile});
  const pixels = execFileSync("ffmpeg", ["-v", "error", "-i", output, "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
  assert.deepEqual([0, 1, 2, 3].map(i => pixels[i * 3 + 1] > 240), [false, true, true, false]);
  assert.ok(pixels[0] > 240 && pixels[9] > 240);
});

test("RGBA overlay compositing uses full-chroma planar RGB without 4:2:0 subsampling bleed", {skip: !hasFfmpeg}, t => {
  const {plan, assetsDir, cwd} = sequenceFixture(t, [{...background, frames: 1, layers: [{id: "stripe", kind: "overlay", sequence: "stripe"}]}]);
  mkdirSync(join(assetsDir, "stripe"), {recursive: true});
  const width = 32, height = 32, stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x === 15) {
        const off = y * stride + 1 + x * 4;
        raw[off] = 255;
        raw[off + 3] = 255;
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stripePng = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  writeFileSync(join(assetsDir, "stripe", "0.png"), stripePng);
  const output = join(cwd, "out", "full-chroma.mov");
  renderFFmpeg({plan, copy: {}, assetsDir, output, scale: 32 / 1080, showText: false, profile: editingProfile});
  const pixels = execFileSync("ffmpeg", ["-v", "error", "-i", output, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
  const pixelAt = (x, y) => [...pixels.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
  assert.deepEqual(pixelAt(14, 16), [0, 0, 255]);
  assert.deepEqual(pixelAt(15, 16), [255, 0, 0]);
  assert.deepEqual(pixelAt(16, 16), [0, 0, 255]);
});

test("repair skips short sequences and open overlays but extends scenes with fixed overlays", t => {
  const card = {kind: "card", frames: 4, title: "s1"};
  const {project} = sequenceFixture(t, [
    {...background, title: "s1"},
    {...card, id: "scene-2", layers: [red]},
    {...card, id: "scene-3", layers: [{...red, id: "fixed", endFrame: 4}]},
  ]);
  for (const dryRun of [true, false]) {
    const result = repairProject(project, {dryRun});
    assert.deepEqual(result.skipped.filter(a => a.code === "extend-scene").map(a => a.scene), [1, 2]);
    assert.deepEqual(result.applied.map(a => a.scene), [3]);
    const scenes = JSON.parse(readFileSync(project.file)).scenes;
    assert.deepEqual(scenes.map(s => s.frames), [4, 4, dryRun ? 4 : result.applied[0].toFrames]);
  }
});

test("render-result delivery refuses too many input files before rendering", {skip: !hasFfmpeg}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-seq-limit-"));
  const previous = process.cwd();
  t.after(() => { process.chdir(previous); rmSync(cwd, {recursive: true, force: true}); });
  const slug = "video-01", frames = 751;
  mkdirSync(join(cwd, "private", slug), {recursive: true});
  for (const [name, color] of [["back", [10, 20, 30]], ["over", [10, 20, 30, 128]]]) {
    mkdirSync(join(cwd, "public", slug, name), {recursive: true});
    const png = makeSolidPng(8, 8, color);
    for (let i = 0; i < frames; i++) writeFileSync(join(cwd, "public", slug, name, `${String(i).padStart(4, "0")}.png`), png);
  }
  writeFileSync(join(cwd, "public", slug, "copy.md"), formatCopyTable({t: "제목"}));
  const file = join(cwd, "private", slug, "video.json");
  writeFileSync(file, JSON.stringify({schemaVersion: 1, seed: 0, slug, engine: "ffmpeg", format: "square", style: "cinema", fps: 25,
    scenes: [{id: "scene-1", kind: "sequence", frames, sequence: "back", layers: [{id: "o", kind: "overlay", sequence: "over"}]}]}));
  process.chdir(cwd);
  await assert.rejects(deliver({kind: "prompt", slug, file}, {target: "render-result"}), {code: "RESOURCE_LIMIT", details: {assets: 1502, limit: 1500}});
});
