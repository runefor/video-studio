import assert from "node:assert/strict";
import {execFile, spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {appendFile, cp, mkdtemp, readdir, readFile, rm, stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {requireEditingDelivery} from "../src/prompt/render-contract.mjs";
import {canonicalJson, verifyEditingBundle} from "./deliver.mjs";

const execute = promisify(execFile);
const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
const sha256 = data => createHash("sha256").update(data).digest("hex");
const haveFFmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);
const editingHome = process.env.STUDIO_VERIFY_EDITING === "1" ? process.env.VIDEO_EDITING_HOME : undefined;

async function workspace(t, env = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "video studio deliver-"));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const options = {cwd, env: {...process.env, VIDEO_EDITING_HOME: "", ...env}, maxBuffer: 16 * 1024 * 1024};
  return {cwd, run: (...args) => execute(process.execPath, [studio, ...args], options)};
}

test("Editing delivery accepts only silent 25 fps FFmpeg plans within the frame limit", () => {
  const plan = {fps: 25, scenes: []};
  const metadata = {durationInFrames: 1500};
  assert.doesNotThrow(() => requireEditingDelivery(plan, "ffmpeg", metadata));
  for (const [changes, engine, field] of [
    [{fps: 30}, "ffmpeg", "fps"],
    [{}, "hyperframes", "engine"],
    [{music: "music.mp3"}, "ffmpeg", "audio"],
    [{voiceover: "voice.wav"}, "ffmpeg", "audio"],
  ]) {
    assert.throws(() => requireEditingDelivery({...plan, ...changes}, engine, metadata),
      error => error.code === "UNSUPPORTED_PROFILE" && error.details.field === field);
  }
  assert.throws(() => requireEditingDelivery(plan, "ffmpeg", {durationInFrames: 1501}), {code: "RESOURCE_LIMIT"});
});

test("the sidecar uses Editing's canonical JSON form", () => {
  assert.equal(canonicalJson({b: 1, a: {d: "x", c: 2}}), '{"a":{"c":2,"d":"x"},"b":1}\n');
});

test("deliver writes exactly the hashed bundle and refuses unverified or unsupported hand-offs", {skip: !haveFFmpeg}, async t => {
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

test("Editing's verify-asset accepts the bundle and rejects a tampered copy", {skip: !(haveFFmpeg && editingHome)}, async t => {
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
