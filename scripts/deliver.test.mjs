import assert from "node:assert/strict";
import {execFile, spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {appendFile, cp, mkdtemp, readdir, readFile, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {requireEditingDelivery, requireRenderResultDelivery} from "../src/prompt/render-contract.mjs";
import {canonicalJson, verifyEditingBundle} from "./deliver.mjs";
import {receiveMotionResult} from "./motion-result.mjs";
import {encodeCanonicalPng} from "./png-canonical.mjs";

const execute = promisify(execFile);
const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
const sha256 = data => createHash("sha256").update(data).digest("hex");
const haveFFmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);
const haveDrawtext = haveFFmpeg &&
  /\bdrawtext\b/.test(spawnSync("ffmpeg", ["-hide_banner", "-filters"], {encoding: "utf8"}).stdout ?? "");
const editingHome = process.env.STUDIO_VERIFY_EDITING === "1" ? process.env.VIDEO_EDITING_HOME : undefined;

async function workspace(t, env = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "video studio deliver-"));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const options = {cwd, env: {...process.env, VIDEO_EDITING_HOME: "", ...env}, maxBuffer: 16 * 1024 * 1024};
  return {cwd, run: (...args) => execute(process.execPath, [studio, ...args], options)};
}

test("Editing delivery accepts silent 25 fps FFmpeg and HyperFrames plans within the frame limit", () => {
  const plan = {fps: 25, scenes: []};
  const metadata = {durationInFrames: 1500, width: 1080, height: 1080};
  assert.doesNotThrow(() => requireEditingDelivery(plan, "ffmpeg", metadata));
  assert.doesNotThrow(() => requireEditingDelivery(plan, "hyperframes", metadata));
  for (const [changes, engine, field] of [
    [{fps: 30}, "ffmpeg", "fps"],
    [{fps: 30}, "hyperframes", "fps"],
    [{}, "remotion", "engine"],
    [{music: "music.mp3"}, "ffmpeg", "audio"],
    [{voiceover: "voice.wav"}, "hyperframes", "audio"],
    [{scenes: [{id: "s1", kind: "card", frames: 25, narration: ["line-1"]}]}, "hyperframes", "audio"],
  ]) {
    assert.throws(() => requireEditingDelivery({...plan, ...changes}, engine, metadata),
      error => error.code === "UNSUPPORTED_PROFILE" && error.details.field === field);
  }
  const rainPlan = {
    fps: 25,
    scenes: [{
      id: "s1", kind: "card", frames: 25,
      layers: [{id: "fx", kind: "adjustment", effects: [{id: "r1", kind: "rain"}]}],
    }],
  };
  assert.doesNotThrow(() => requireEditingDelivery(rainPlan, "hyperframes", metadata));
  assert.throws(() => requireEditingDelivery(rainPlan, "ffmpeg", metadata), {code: "UNSUPPORTED_EFFECT"});
  assert.throws(() => requireEditingDelivery(plan, "ffmpeg", {...metadata, durationInFrames: 1501}), {code: "RESOURCE_LIMIT"});
});

test("render-result delivery validates RGB24 and Straight RGBA8 profile constraints", () => {
  const plan = {fps: 30, scenes: [{id: "s1", kind: "card", frames: 30}]};
  const metadata = {durationInFrames: 30, width: 1080, height: 1080};
  assert.equal(requireRenderResultDelivery(plan, "ffmpeg", metadata, "png-sequence-rgb/1").pixelFormat, "rgb24");
  assert.equal(requireRenderResultDelivery(plan, "hyperframes", metadata, "png-sequence-rgb/1").pixelFormat, "rgb24");
  assert.equal(requireRenderResultDelivery(plan, "hyperframes", metadata, "png-sequence-rgba/1").alphaMode, "straight");

  assert.throws(() => requireRenderResultDelivery(plan, "ffmpeg", metadata, "png-sequence-rgba/1"),
    error => error.code === "UNSUPPORTED_PROFILE" && error.details.eligible?.[0] === "hyperframes");
  assert.throws(() => requireRenderResultDelivery(
    {fps: 25, scenes: [{id: "s1", kind: "image", image: "bg.png", frames: 25}]},
    "hyperframes", metadata, "png-sequence-rgba/1",
  ), error => error.code === "UNSUPPORTED_PROFILE" && error.details.field === "background");
  assert.throws(() => requireRenderResultDelivery(plan, "hyperframes", metadata, "prores-4444/1"),
    error => error.code === "UNSUPPORTED_PROFILE" && error.details.field === "profile");
});

test("the sidecar uses Editing's canonical JSON form", () => {
  assert.equal(canonicalJson({b: 1, a: {d: "x", c: 2}}), '{"a":{"c":2,"d":"x"},"b":1}\n');
});

test("deliver writes render-result/1 + derivation/1 bundles and round-trips through receive-motion", {skip: !haveFFmpeg}, async t => {
  const {cwd, run} = await workspace(t);
  await run("make", "handoff check", "--slug", "handoff-01", "--fps", "25", "--seconds", "1", "--format", "square", "--draft");
  const validBg = encodeCanonicalPng({
    width: 4, height: 4, rgba: false,
    scanlines: Buffer.from(Array.from({length: 4}, () => [0, ...Array(12).fill(40)]).flat()),
  });
  await writeFile(join(cwd, "public/handoff-01/bg.png"), validBg);

  const planFile = join(cwd, "private/handoff-01/video.json");
  const textless = {
    schemaVersion: 1,
    seed: 3,
    slug: "handoff-01",
    engine: "ffmpeg",
    format: "square",
    style: "cinema",
    fps: 25,
    scenes: [
      {id: "scene-1", kind: "image", image: "bg.png", frames: 12},
      {
        id: "scene-2", kind: "card", frames: 13,
        layers: [{id: "fx-1", kind: "adjustment", effects: [{id: "scan-1", kind: "optical-scan"}]}],
      },
    ],
  };
  await writeFile(planFile, JSON.stringify(textless, null, 2) + "\n");

  const rrDir = join(cwd, "out/handoff-01/render-result");
  const {stdout} = await run("deliver", "handoff-01", "--target", "render-result", "--derive-mov");
  const summary = JSON.parse(stdout);
  assert.equal(summary.schema, "render-result/1");
  assert.equal(summary.profile, "png-sequence-rgb/1");
  assert.equal(summary.frames, 25);
  assert.equal(summary.verified, true);
  assert.equal(summary.derivation.schema, "derivation/1");
  assert.equal(summary.derivation.profile, "png-mov-rgb/1");
  assert.deepEqual((await readdir(rrDir)).sort(), ["derivation.json", "frames", "movie.mov", "render-result.json"]);
  assert.equal((await readdir(join(rrDir, "frames"))).length, 25);

  const receipt = JSON.parse(await readFile(join(rrDir, "render-result.json"), "utf8"));
  assert.equal(receipt.inputs.assets.length, 1);
  assert.equal(receipt.inputs.assets[0].file.path, "bg.png");
  assert.equal(receipt.inputs.assets[0].file.sha256, sha256(validBg));

  const received = join(cwd, "out/received-01");
  const reportPath = await receiveMotionResult(rrDir, received);
  const report = JSON.parse(await readFile(reportPath, "utf8"));
  assert.equal(report.verdict, "verified");
  assert.equal(report.profile, "png-sequence-rgb/1");
});

test("deliver writes exactly the hashed bundle and refuses unverified or unsupported hand-offs", {skip: !haveDrawtext}, async t => {
  const {cwd, run} = await workspace(t);
  await run("make", "handoff check", "--slug", "handoff-01", "--fps", "25", "--seconds", "1", "--format", "square", "--draft");
  const bundle = join(cwd, "out/handoff-01/delivery");
  await assert.rejects(run("deliver", "handoff-01", "--target", "editing"), /unverified: set VIDEO_EDITING_HOME/);
  await assert.rejects(stat(join(cwd, "out")), {code: "ENOENT"});

  const {stdout, stderr} = await run("deliver", "handoff-01", "--target", "editing", "--no-verify");
  assert.match(stderr, /^unverified:/m);
  const result = JSON.parse(stdout);
  assert.equal(result.verified, false);
  assert.deepEqual((await readdir(bundle)).sort(), ["asset.json", "asset.mov"]);
  const movie = await readFile(join(bundle, "asset.mov"));
  const raw = await readFile(join(bundle, "asset.json"), "utf8");
  const sidecar = JSON.parse(raw);
  assert.equal(raw, canonicalJson(sidecar));
  assert.equal(sidecar.sha256, sha256(movie));
  assert.equal(result.sha256, sidecar.sha256);
  assert.equal(result.bytes, movie.length);
  assert.equal(sidecar.producer.job_sha256, sha256(await readFile(join(cwd, "private/handoff-01/video.json"))));
  assert.deepEqual({...sidecar, sha256: "", producer: undefined}, {
    schema: "editing.external-asset/1", kind: "opaque", path: "asset.mov", sha256: "", frames: 25, fps: "25/1",
    time_base: "1/25", width: 1080, height: 1080, codec: "png", pix_fmt: "rgb24", alpha: "none", audio_streams: 0,
    color_range: "pc", color_space: "gbr", color_transfer: "unspecified", color_primaries: "unspecified", producer: undefined,
  });
  const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,pix_fmt,nb_frames,time_base",
    "-of", "json", join(bundle, "asset.mov")], {encoding: "utf8"});
  assert.deepEqual(JSON.parse(probe.stdout).streams, [{codec_name: "png", codec_type: "video", pix_fmt: "rgb24", time_base: "1/25", nb_frames: "25"}]);
  await assert.rejects(run("deliver", "handoff-01", "--target", "editing", "--no-verify"), /already exists/);

  await run("make", "thirty", "--slug", "handoff-30", "--fps", "30", "--seconds", "1", "--format", "square", "--draft");
  await assert.rejects(run("deliver", "handoff-30", "--target", "editing", "--no-verify"), /UNSUPPORTED_PROFILE: .*25 fps/);
  await assert.rejects(run("deliver", "handoff-01", "--target", "nle", "--out", "out/other"), /--target editing/);
  await assert.rejects(stat(join(cwd, "out/handoff-30")), {code: "ENOENT"});
});

test("Editing's verify-asset accepts the bundle and rejects a tampered copy", {skip: !(haveDrawtext && editingHome)}, async t => {
  const {cwd, run} = await workspace(t, {VIDEO_EDITING_HOME: editingHome});
  await run("make", "handoff check", "--slug", "handoff-01", "--fps", "25", "--seconds", "1", "--format", "square", "--draft");
  const result = JSON.parse((await run("deliver", "handoff-01", "--target", "editing")).stdout);
  assert.equal(result.verified, true);
  assert.equal(result.editing, "ok");
  const tampered = join(cwd, "tampered");
  await cp(result.bundle, tampered, {recursive: true});
  await appendFile(join(tampered, "asset.mov"), "x");
  assert.throws(() => verifyEditingBundle(tampered), error => error.code === "verification" && error.exitCode === 6);
});

test("deliver --target render-result --verify-editing fails closed without --derive-mov or VIDEO_EDITING_HOME", {skip: !haveFFmpeg}, async t => {
  const {cwd, run} = await workspace(t);
  await run("make", "handoff check", "--slug", "handoff-rr", "--fps", "25", "--seconds", "1", "--format", "square", "--draft");
  await assert.rejects(run("deliver", "handoff-rr", "--target", "render-result", "--verify-editing"), /requires --derive-mov/);
  await assert.rejects(run("deliver", "handoff-rr", "--target", "render-result", "--derive-mov", "--verify-editing"), /VIDEO_EDITING_HOME/);
  assert.equal(await stat(join(cwd, "out")).catch(() => null), null);
});

test("Editing's verify-result accepts Studio render-result/1 + derivation/1 under strict-handoff/1", {
  skip: !(haveFFmpeg && editingHome),
}, async t => {
  const {cwd, run} = await workspace(t, {VIDEO_EDITING_HOME: editingHome});
  const {verifyEditingRenderResult} = await import("./deliver.mjs");
  await run("make", "handoff check", "--slug", "handoff-rr", "--fps", "25", "--seconds", "1", "--format", "square", "--draft");
  const validBg = encodeCanonicalPng({
    width: 4, height: 4, rgba: false,
    scanlines: Buffer.from(Array.from({length: 4}, () => [0, ...Array(12).fill(40)]).flat()),
  });
  await writeFile(join(cwd, "public/handoff-rr/bg.png"), validBg);
  await writeFile(join(cwd, "private/handoff-rr/video.json"), JSON.stringify({
    schemaVersion: 1, seed: 3, slug: "handoff-rr", engine: "ffmpeg", format: "square", style: "cinema", fps: 25,
    scenes: [{id: "scene-1", kind: "image", image: "bg.png", frames: 12}],
  }, null, 2) + "\n");

  const {stdout} = await run("deliver", "handoff-rr", "--target", "render-result", "--derive-mov", "--verify-editing", "--editing-policy", "strict-handoff/1");
  const result = JSON.parse(stdout);
  assert.equal(result.editing, "ok");
  assert.equal(result.editingPolicy, "strict-handoff/1");
  const report = JSON.parse(await readFile(result.editingReport, "utf8"));
  assert.deepEqual(report.checks, {media: "pass", integrity: "pass", inputBinding: "pass", origin: "pass"});

  const tampered = join(cwd, "tampered-rr");
  await cp(result.bundle, tampered, {recursive: true});
  await appendFile(join(tampered, "movie.mov"), "x");
  assert.throws(
    () => verifyEditingRenderResult({bundleDir: tampered, reportPath: join(cwd, "tampered-report.json"), policy: "media-inspection/1"}),
    error => error.code === "verification" && error.exitCode === 6,
  );
});
