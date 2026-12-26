import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { cameraPose, cameraProgress } from "../src/prompt/camera.mjs";
import { narrationFingerprint, validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { formatCopyTable } from "../src/shared/copy-table.mjs";
import { editScene, undoPlan } from "./history.mjs";
import { loadProject } from "./projects.mjs";
import { assembleNarration, discoverNarrationBackend, narrateProject, parseMacVoices, sanitizeMacSpeechText, windowsSpeechArgs } from "./narrate.mjs";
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

test("cross-platform narration discovery selects Korean voices and neutralizes Apple speech directives", () => {
  const macList = [
    "Samantha            en_US    # Hello, my name is Samantha.",
    "Yuna                ko_KR    # 안녕하세요. 제 이름은 유나입니다.",
    "Yuna (Enhanced)     ko_KR    # 안녕하세요. 제 이름은 유나입니다.",
  ].join("\n");
  assert.equal(parseMacVoices(macList).length, 3);
  assert.deepEqual(discoverNarrationBackend({platform: "darwin", listOutput: macList}),
    {provider: "macos-say", voice: "Yuna (Enhanced)"});
  assert.deepEqual(discoverNarrationBackend({platform: "darwin", requested: "yuna", listOutput: macList}),
    {provider: "macos-say", voice: "Yuna"});
  assert.throws(() => discoverNarrationBackend({platform: "darwin", requested: "MissingVoice", listOutput: macList}),
    {code: "TOOL_UNAVAILABLE"});
  assert.throws(() => discoverNarrationBackend({platform: "darwin", listOutput: "Samantha en_US # Hello"}),
    {code: "TOOL_UNAVAILABLE"});
  assert.deepEqual(discoverNarrationBackend({platform: "win32"}),
    {provider: "windows-sapi", voice: "Microsoft Heami Desktop"});
  assert.deepEqual(discoverNarrationBackend({platform: "linux", listOutput: " 5  ko             M  korean"}),
    {provider: "linux-espeak-ng", voice: "ko"});
  assert.throws(() => discoverNarrationBackend({platform: "linux", listOutput: ""}), {code: "TOOL_UNAVAILABLE"});
  assert.ok(!sanitizeMacSpeechText("문구 [[rate 400]] 테스트").includes("[["));
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasDrawtext = hasFfmpeg && /drawtext/.test(spawnSync("ffmpeg", ["-hide_banner", "-filters"], {encoding: "utf8"}).stdout ?? "");

test("FFmpeg burns Korean captions only within the inclusive-start, exclusive-end frame window", {
  skip: !hasDrawtext,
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

test("narrateProject runs end to end on POSIX platforms, writes frame-synced captions and supports undo", {
  skip: !hasFfmpeg || process.platform === "win32",
}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-posix-narrate-"));
  const binDir = join(cwd, "bin");
  mkdirSync(binDir, {recursive: true});
  const toolName = process.platform === "darwin" ? "say" : "espeak-ng";
  const fakeTts = join(binDir, toolName);
  // Emit a deterministic 0.4 s 22050 Hz sine wave through ffmpeg whenever TTS synthesis is invoked.
  const script = process.platform === "darwin"
    ? `#!/bin/sh
if [ "$1" = "-v" ] && [ "$2" = "?" ]; then
  echo "Yuna                ko_KR    # 안녕하세요."
  exit 0
fi
OUT=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then OUT="$2"; shift 2; else shift; fi
done
exec ffmpeg -nostdin -v error -f lavfi -i "sine=frequency=440:duration=0.4:sample_rate=22050" -y "$OUT"
`
    : `#!/bin/sh
if [ "$1" = "--voices=ko" ]; then
  echo " 5  ko             M  korean"
  exit 0
fi
OUT=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-w" ]; then OUT="$2"; shift 2; else shift; fi
done
exec ffmpeg -nostdin -v error -f lavfi -i "sine=frequency=440:duration=0.4:sample_rate=22050" -y "$OUT"
`;
  writeFileSync(fakeTts, script);
  chmodSync(fakeTts, 0o755);

  const previousCwd = process.cwd();
  const previousPath = process.env.PATH;
  process.chdir(cwd);
  process.env.PATH = `${binDir}${delimiter}${previousPath}`;
  t.after(() => {
    process.env.PATH = previousPath;
    process.chdir(previousCwd);
    rmSync(cwd, {recursive: true, force: true});
  });

  const slug = "video-01";
  mkdirSync(join(cwd, "private", slug), {recursive: true});
  mkdirSync(join(cwd, "public", slug), {recursive: true});
  const planFile = join(cwd, "private", slug, "video.json");
  const initialPlan = {
    schemaVersion: 1, seed: 0, slug, engine: "ffmpeg", format: "square", style: "cinema", fps: 25,
    scenes: [{id: "scene-1", kind: "card", frames: 50, narration: ["line-1"]}],
  };
  writeFileSync(planFile, JSON.stringify(initialPlan, null, 2) + "\n");
  writeFileSync(join(cwd, "public", slug, "copy.md"), formatCopyTable({"line-1": "검증용 짧은 문장입니다."}));

  const project = {kind: "prompt", slug, file: planFile};
  const result = narrateProject(project);
  assert.equal(result.provider, process.platform === "darwin" ? "macos-say" : "linux-espeak-ng");
  assert.equal(result.cueCount, 1);
  assert.ok(existsSync(result.path));
  const updated = JSON.parse(readFileSync(planFile, "utf8"));
  assert.ok(updated.voiceover?.endsWith(".wav"));
  assert.match(updated.narrationSync, /^[a-f0-9]{64}$/);
  assert.deepEqual(updated.scenes[0].captions, [{key: "line-1", startFrame: 10, endFrame: 20}]);

  // Editing narrated scenes is allowed, but the stale plan does not render until narrate runs again.
  await editScene(project, 1, {addSeconds: "1", compare: false});
  assert.equal(JSON.parse(readFileSync(planFile, "utf8")).scenes[0].frames, 75);
  assert.throws(() => loadProject(project), {code: "STALE_NARRATION"});
  undoPlan(project);
  assert.deepEqual(JSON.parse(readFileSync(planFile, "utf8")), updated);

  // Shortening past a generated caption works too, and narrate then makes the plan renderable again.
  await editScene(project, 1, {seconds: "0.6", compare: false});
  assert.deepEqual(JSON.parse(readFileSync(planFile, "utf8")).scenes[0].captions, [{key: "line-1", startFrame: 10, endFrame: 15}]);
  undoPlan(project);
  await editScene(project, 1, {addSeconds: "1", compare: false});
  narrateProject(project);
  assert.equal(loadProject(project).plan.scenes[0].frames, 75);
  undoPlan(project);
  undoPlan(project);
  assert.deepEqual(JSON.parse(readFileSync(planFile, "utf8")), updated);

  // Copy edited after narrate must not lock the history either.
  const copyFile = join(cwd, "public", slug, "copy.md");
  await editScene(project, 1, {technique: "push-in", compare: false});
  writeFileSync(copyFile, formatCopyTable({"line-1": "다른 문장입니다."}));
  undoPlan(project);
  assert.throws(() => loadProject(project), {code: "STALE_NARRATION"});
  undoPlan(project);
  assert.deepEqual(JSON.parse(readFileSync(planFile, "utf8")), initialPlan);
});

test("Windows passes the requested SAPI name as a single PowerShell argument", () => {
  const backend = discoverNarrationBackend({platform: "win32", requested: " Microsoft Zira Desktop "});
  const args = windowsSpeechArgs("input.json", "audio", backend.voice);
  assert.deepEqual(args.slice(-2), ["-VoiceName", "Microsoft Zira Desktop"]);
});

test("Windows SAPI rejects an unavailable voice instead of recording Heami", {skip: process.platform !== "win32"}, t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-sapi-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const input = join(dir, "input.json");
  writeFileSync(input, JSON.stringify(["test"]));
  const result = spawnSync("powershell.exe", windowsSpeechArgs(input, dir, "Missing Studio Voice"), {encoding: "utf8"});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SAPI voice not installed: Missing Studio Voice/);
  assert.equal(existsSync(join(dir, "cue-0.wav")), false);
});
