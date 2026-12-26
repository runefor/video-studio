import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { validatePlan } from "../src/prompt/plan.mjs";
import { requireRenderCapabilities } from "../src/prompt/render-contract.mjs";
import { contactSheet, decodeFrames, frameIssue, inspectVideo, meanAbsoluteError, rerenderTolerance, sampleSize } from "./frame-qc.mjs";
import { renderFFmpeg } from "./render-ffmpeg.mjs";
import { decodeProbe, decodeTimeout, unverifiedPath, verifyVideoExport } from "./render-preflight.mjs";

const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
const haveFFmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);
const fixture = (fps, frames, extra = {}) => ({
  schemaVersion: 1, seed: 0, slug: "fixture-01", format: "square", style: "bold", fps,
  scenes: [{id: "scene-1", kind: "card", title: "scene-1", frames}], ...extra,
});

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "studio-regression-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const render = (plan, name, options) => renderFFmpeg({plan, copy: {"scene-1": "Fixture"}, assetsDir: dir,
    output: join(dir, name), ...options});
  return {dir, render};
}

test("frame checks flag black, flat and missing frames and measure differences", () => {
  const size = sampleSize * sampleSize * 3;
  const gradient = Buffer.from(Array.from({length: size}, (_, i) => i % 256));
  assert.equal(frameIssue(Buffer.alloc(size)), "black");
  assert.equal(frameIssue(Buffer.alloc(size, 128)), "blank");
  assert.equal(frameIssue(Buffer.alloc(0)), "non-finite");
  assert.equal(frameIssue(gradient), undefined);
  assert.equal(meanAbsoluteError(gradient, gradient), 0);
  assert.equal(meanAbsoluteError(Buffer.alloc(size), Buffer.alloc(size, 3)), 3);
  assert.equal(meanAbsoluteError(Buffer.alloc(3), Buffer.alloc(6)), Infinity);
});

// Clears PTS and DTS in every second video PES header, which MPEG-TS permits.
function dropTimestamps(file) {
  const data = readFileSync(file);
  let pictures = 0;
  for (let at = 0; at < data.length; at += 188) {
    const start = at + 4 + (data[at + 3] & 0x20 ? data[at + 4] + 1 : 0);
    if (!(data[at + 1] & 0x40) || data.readUIntBE(start, 3) !== 1 || data[start + 3] !== 0xe0 || pictures++ % 2 === 0) continue;
    data[start + 7] &= 0x3f;
    data.fill(0xff, start + 9, start + 9 + data[start + 8]);
  }
  assert.ok(pictures > 2);
  writeFileSync(file, data);
}

test("MPEG-TS and AVI clips with B-frames loop past their end instead of stalling", {skip: !haveFFmpeg, timeout: 120_000}, async t => {
  const {dir, render} = await workspace(t);
  const make = (file, format) => {
    const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=128x128:rate=25:duration=1",
      "-c:v", "libx264", "-bf", "2", "-pix_fmt", "yuv420p", "-f", format, join(dir, file)], {encoding: "utf8"});
    assert.equal(made.status, 0, made.stderr);
  };
  const frames = (file, count) => {
    const output = `${file}-${count}.mp4`;
    render(fixture(25, count, {scenes: [{id: "scene-1", kind: "video", video: file, frames: count}]}), output, {scale: 128 / 1080});
    return decodeFrames(join(dir, output));
  };
  make("clip.mp4", "mp4");
  const reference = frames("clip.mp4", 25);
  // Naming the source frame shown catches dropped, repeated and reordered frames.
  const shown = frame => {
    const errors = reference.map(source => meanAbsoluteError(frame, source));
    return errors.indexOf(Math.min(...errors));
  };
  // The extension does not matter: clip.mpg is MPEG-TS under another name.
  for (const [file, format] of [["clip.mts", "mpegts"], ["clip.mpg", "mpegts"], ["clip.avi", "avi"], ["gaps.mts", "mpegts"]]) {
    make(file, format);
    if (file === "gaps.mts") dropTimestamps(join(dir, file));
    for (const count of [10, 60]) {
      assert.deepEqual(frames(file, count).map(shown), Array.from({length: count}, (_, i) => i % 25), `${file}, ${count} frames`);
    }
  }
});

test("NTSC rates fail explicitly because prompt plans use integer 25 or 30 fps", async t => {
  for (const fps of [24_000 / 1001, 30_000 / 1001, 24]) {
    assert.throws(() => validatePlan(fixture(fps, 1)), /Use 25 or 30 for fps/);
  }
  const {dir} = await workspace(t);
  const make = promisify(execFile)(process.execPath, [studio, "make", "rate", "--fps", "29.97", "--draft"], {cwd: dir});
  await assert.rejects(make, /fps must be 25 or 30/);
});

test("path tracing is rejected with an actionable error and raster tiers are bounded", () => {
  const plan = fixture(30, 1, {requirements: {rendering: "path-traced"}});
  const metadata = validatePlan(plan);
  for (const engine of ["ffmpeg", "hyperframes"]) {
    assert.throws(() => requireRenderCapabilities(plan, engine, metadata), error =>
      error.code === "UNSUPPORTED_RENDERING" && /raster frames only/.test(error.message) &&
      error.details.rendering === "path-traced" && error.details.eligible.length === 0);
  }
  assert.throws(() => validatePlan(fixture(30, 1, {requirements: {rendering: 3}})), {code: "INVALID_PLAN"});
  const raster = requireRenderCapabilities(fixture(30, 1, {requirements: {rendering: "raster"}}), "hyperframes", metadata);
  assert.equal(raster.rendering, "raster");
  for (const tier of Object.values(raster.quality)) {
    assert.equal(tier.rendering, "raster");
    assert.ok(tier.setupMs > 0 && tier.frameMs > 0);
  }
  assert.ok(raster.quality.export.jobMs > 0);
  assert.equal(raster.quality.export.workers, 1);
});

for (const fps of [25, 30]) {
  test(`FFmpeg ${fps}/1 export keeps frame count, content and seek results`, {skip: !haveFFmpeg}, async t => {
    const {dir, render} = await workspace(t);
    const plan = fixture(fps, fps);
    const output = await render(plan, "result.mp4");
    verifyVideoExport(output, validatePlan(plan));
    const report = inspectVideo(output, fps);
    assert.deepEqual(report.issues, []);
    assert.equal(report.frames, fps);
    assert.equal(report.seekError, 0, "Repeated and shuffled seeks match sequential decoding");
    assert.ok(report.motion > 1, "The first and last frames differ");
    const first = decodeFrames(output);
    const again = decodeFrames(await render(plan, "again.mp4"));
    assert.ok(Math.max(...again.map((frame, i) => meanAbsoluteError(frame, first[i]))) <= rerenderTolerance["ffmpeg-filtergraph"]);

    const sheet = join(dir, "sheet.png");
    assert.deepEqual(contactSheet(output, sheet, report.frames), Array.from({length: 8}, (_, i) => Math.round(i * (fps - 1) / 7)));
    assert.equal(frameIssue(decodeFrames(sheet)[0]), undefined);
  });
}

test("a one-frame FFmpeg export decodes as one visible frame", {skip: !haveFFmpeg}, async t => {
  const {dir, render} = await workspace(t);
  const plan = fixture(30, 1);
  const output = await render(plan, "one.mp4");
  verifyVideoExport(output, validatePlan(plan));
  const report = inspectVideo(output, 30);
  assert.deepEqual([report.frames, report.issues, report.seekError], [1, [], 0]);
  assert.deepEqual(contactSheet(output, join(dir, "one.png"), 1), [0]);
});

test("short and corrupted FFmpeg outputs fail the export check", {skip: !haveFFmpeg}, async t => {
  const {dir, render} = await workspace(t);
  const plan = fixture(25, 25);
  const metadata = validatePlan(plan);
  const short = await render(plan, "short.mp4", {maxFrames: 20});
  assert.throws(() => verifyVideoExport(short, metadata), {code: "INCOMPLETE_RENDER"});
  const output = await render(plan, "full.mp4");
  const bytes = await readFile(output);
  const truncated = join(dir, "truncated.mp4");
  await writeFile(truncated, bytes.subarray(0, Math.floor(bytes.length * 0.6)));
  assert.throws(() => verifyVideoExport(truncated, metadata), {code: "INCOMPLETE_RENDER"});
  // Same frame count and rate, but the second half starts one second late.
  const hole = join(dir, "hole.mp4");
  const cut = spawnSync("ffmpeg", ["-v", "error", "-i", output, "-c", "copy", "-bsf:v", "setts=ts=TS+gte(N\\,12)/TB", hole], {encoding: "utf8"});
  assert.equal(cut.status, 0, cut.stderr);
  assert.throws(() => verifyVideoExport(hole, metadata), {code: "INCOMPLETE_RENDER", message: /wrong time/});
  const damaged = Buffer.from(bytes);
  damaged.fill(0, 0, 64);
  const corrupt = join(dir, "corrupt.mp4");
  await writeFile(corrupt, damaged);
  assert.throws(() => verifyVideoExport(corrupt, metadata), {code: "INCOMPLETE_RENDER"});
});

test("one source colour stays the same across PNG, JPEG and video scenes", {skip: !haveFFmpeg, timeout: 60_000}, async t => {
  const {dir, render} = await workspace(t);
  const make = (file, ...args) => {
    const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=0xE03020:s=1280x720:r=25:d=0.4", ...args, join(dir, file)], {encoding: "utf8"});
    assert.equal(made.status, 0, made.stderr);
  };
  make("a.jpg", "-frames:v", "1", "-q:v", "2");
  make("b.png", "-frames:v", "1");
  const bt709 = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p";
  make("tagged.mp4", "-vf", `${bt709},setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709`, "-c:v", "libx264");
  make("untagged.mp4", "-vf", `${bt709},setparams=colorspace=unknown`, "-c:v", "libx264");
  const scenes = [["image", "a.jpg"], ["image", "b.png"], ["video", "tagged.mp4"], ["video", "untagged.mp4"]]
    .map(([kind, file], i) => ({id: `scene-${i + 1}`, kind, [kind]: file, frames: 4}));
  // A JPEG first scene used to make the whole file full range and fail the declared profile.
  const plan = fixture(25, 16, {scenes, requirements: {output: {kind: "studio-mp4", pixelFormat: "yuv420p"}}});
  render(plan, "colour.mp4", {scale: 128 / 1080});
  const raw = spawnSync("ffmpeg", ["-v", "error", "-i", join(dir, "colour.mp4"), "-vf", "crop=2:2:64:64", "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1"]).stdout;
  const colours = [0, 4, 8, 12].map(frame => [...raw.subarray(frame * 6 + 3, frame * 6 + 6)]);
  // BT.709 limited-range values of #E03020.
  for (const [i, colour] of colours.entries()) {
    [0x58, 0x67, 0xcd].forEach((value, channel) => assert.ok(Math.abs(colour[channel] - value) <= 2, `scene ${i + 1}: ${colour}`));
  }
});

test("copy the font cannot draw stops the render and names the characters", {skip: !haveFFmpeg}, async t => {
  const {render} = await workspace(t);
  const plan = fixture(25, 2, {scenes: [{id: "scene-1", kind: "card", frames: 2, title: "s1"}]});
  assert.throws(() => render(plan, "glyph.mp4", {copy: {s1: "가격 😀　안내"}, showText: true}),
    error => error.code === "MISSING_GLYPH" && error.details.characters.join() === "😀");
});

test("a slow decode check reports a timeout, not a broken video", {skip: process.platform === "win32"}, async t => {
  assert.equal(decodeTimeout({width: 1920, height: 1080, frames: 25}), 60_000);
  assert.equal(decodeTimeout({width: 1920, height: 1080, frames: 9000}), 900_000);
  const {dir} = await workspace(t);
  await writeFile(join(dir, "ffprobe"), "#!/bin/sh\nexec sleep 30\n", {mode: 0o755});
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  t.after(() => { process.env.PATH = path; });
  assert.throws(() => decodeProbe("x.mp4", [], {width: 0, height: 0, frames: 0}, 200), {code: "VERIFICATION_TIMEOUT"});
  const movie = join(dir, "movie.mp4"), keepAs = unverifiedPath(movie);
  await writeFile(movie, "finished");
  assert.throws(() => verifyVideoExport(movie, {width: 1, height: 1, fps: 25, durationInFrames: 1}, {keepAs, timeout: 200}),
    {code: "VERIFICATION_TIMEOUT", details: {file: join(dir, "movie-unverified.mp4")}});
  assert.equal(await readFile(keepAs, "utf8"), "finished");
});
