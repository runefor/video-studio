import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cameraPose, cameraProgress } from "../src/prompt/camera.mjs";
import { narrationFingerprint, validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { assembleNarration } from "./narrate.mjs";
import { preflightRender } from "./render-preflight.mjs";
import { renderFFmpeg } from "./render-ffmpeg.mjs";

const plan = {
  schemaVersion: 1, seed: 0, slug: "video-01", format: "landscape", style: "cinema", fps: 25,
  scenes: [
    {id: "scene-1", kind: "card", frames: 40, narration: ["cue-a", "cue-b"]},
    {id: "scene-2", kind: "card", frames: 35, narration: ["cue-c"]},
  ],
};

test("measured PCM determines caption boundaries without accumulating rounding across scenes", () => {
  const speech = Buffer.alloc(2 * 9601, 1);
  const {audio, captions} = assembleNarration(plan, new Map([["cue-a", speech], ["cue-b", speech], ["cue-c", speech]]));
  assert.deepEqual(captions, [
    [{key: "cue-a", startFrame: 10, endFrame: 16}, {key: "cue-b", startFrame: 24, endFrame: 30}],
    [{key: "cue-c", startFrame: 10, endFrame: 16}],
  ]);
  assert.equal(audio.length, 44 + 75 * 1920 * 2);
  assert.equal(audio[44 + (40 + 10) * 1920 * 2], 1);
  assert.equal(audio[44 + 40 * 1920 * 2], 0);
});

test("narration rejects an undersized shot instead of truncating speech", () => {
  const speech = Buffer.alloc(48000 * 2, 1);
  assert.throws(() => assembleNarration(plan, new Map([["cue-a", speech], ["cue-b", speech]])), /scene-1.*frames/i);
});

test("validates keyed Korean captions and half-open scene windows", () => {
  const input = structuredClone(plan);
  input.scenes[0].captions = [{key: "cue-a", startFrame: 10, endFrame: 18}];
  assert.equal(validatePlan(input).durationInFrames, 75);
  assert.throws(() => validateCopy(input, {"cue-a": "첫 번째 문장", "cue-b": "두 번째 문장"}), /cue-c/);
  input.scenes[0].captions.push({key: "cue-b", startFrame: 17, endFrame: 19});
  assert.throws(() => validatePlan(input), {code: "INVALID_TIMING"});
});

test("cinematic drift eases into a restrained push and horizontal shift", () => {
  const progress = cameraProgress("cinematic-drift", 0.5);
  assert(progress > 0.5 && progress < 1);
  assert.deepEqual(cameraPose("cinematic-drift", 0), {scale: 1, xPercent: 0});
  assert.deepEqual(cameraPose("cinematic-drift", 1), {scale: 1.075, xPercent: -2.4});
  assert.equal(cameraProgress("push-in", 0.5), 0.5);
});

test("changing the text or scene length invalidates generated audio, but applying a camera move does not", () => {
  const input = structuredClone(plan);
  const copy = {"cue-a": "첫 번째 문장", "cue-b": "두 번째 문장", "cue-c": "세 번째 문장"};
  input.voiceover = "narration.wav";
  input.narrationSync = narrationFingerprint(input, copy);
  input.scenes[0].technique = "cinematic-drift";
  validateCopy(input, copy);
  assert.throws(() => validateCopy(input, {...copy, "cue-b": "수정 문장"}), {code: "STALE_NARRATION"});
  input.scenes[0].frames += 1;
  assert.throws(() => validateCopy(input, copy), {code: "STALE_NARRATION"});
});

test("render preflight rejects narration that was planned but has not been generated", () => {
  assert.throws(() => preflightRender(plan, "ffmpeg", {metadata: validatePlan(plan)}), {code: "MISSING_NARRATION"});
});

test("FFmpeg burns Korean captions only within the inclusive-start, exclusive-end frame window", {
  skip: spawnSync("ffmpeg", ["-version"]).status !== 0,
}, () => {
  const directory = mkdtempSync(join(tmpdir(), "studio-caption-"));
  const output = join(directory, "clip.mp4");
  try {
    const input = {...plan, scenes: [{
      id: "scene-1", kind: "card", frames: 18, technique: "cinematic-drift",
      captions: [{key: "cue-a", startFrame: 4, endFrame: 11}],
    }]};
    renderFFmpeg({plan: input, copy: {"cue-a": "검증용 문장"}, assetsDir: directory, output, scale: 0.25});
    const gray = execFileSync("ffmpeg", ["-v", "error", "-i", output, "-vf", "crop=480:64:0:198,format=gray",
      "-f", "rawvideo", "pipe:1"]);
    const frameBytes = 480 * 64;
    assert.equal(gray.length, 18 * frameBytes);
    const brightPixels = frame => gray.subarray(frame * frameBytes, (frame + 1) * frameBytes).filter(value => value > 155).length;
    assert.equal(brightPixels(3), 0);
    assert(brightPixels(4) > 25);
    assert(brightPixels(10) > 25);
    assert.equal(brightPixels(11), 0);
  } finally {
    rmSync(output, {force: true});
    rmdirSync(directory);
  }
});
