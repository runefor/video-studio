import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  AUDIO_MARKERS_COMPARISON_SCHEMA,
  AUDIO_MARKERS_PLAN_SCHEMA,
  AUDIO_MARKERS_SCHEMA,
  analyzeWavAudioMarkers,
  buildMotionMarkerReactionProject,
  compareAudioMarkerRender,
  evaluateMarkerReactionAtFrame,
  mapAudioMarkersToTimeline,
} from "./audio-markers.mjs";
import { withStagedMotionCli } from "./motion-cli.mjs";
import { receiveMotionResult } from "./motion-result.mjs";
import { decodePngPixels } from "./png-canonical.mjs";

const haveFFmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], { stdio: "ignore" }).status === 0);
const realArchive = process.env.MOTION_SDK_TARBALL;
const realHome = process.env.MOTION_SDK_HOME;

function benchmarkSpec() {
  return {
    id: "benchmark-30000-1001",
    fps: "30000/1001",
    source: {
      id: "silent-synth-48k",
      sha256: "a".repeat(64),
      timeBase: { numerator: 1, denominator: 48000 },
      durationTicks: "240000",
      sampleRate: 48000,
      origin: "synthetic-fixture",
      license: "CC0-1.0",
    },
    placement: { trimStartTicks: "24000" },
    analyzer: { id: "manual-markers", version: "1.0.0", config: {} },
    shots: [
      { id: "shot-a", startFrame: 0, endFrame: 60 },
      { id: "shot-b", startFrame: 60, endFrame: 120 },
    ],
    cues: [
      { id: "pre-trim", tick: "23999", kind: "beat", strength: 1 },
      { id: "a-boundary", tick: "120095", kind: "onset", strength: 1, shotId: "shot-a" },
      { id: "b-cut", tick: "120096", kind: "cut", strength: 1, shotId: "shot-b" },
      { id: "b-after-1", tick: "120097", kind: "onset", strength: 0.8, shotId: "shot-b" },
    ],
  };
}

function makePcmWav({ sampleRate = 48000, durationSeconds = 2.0, burstsSeconds = [] }) {
  const sampleCount = Math.round(sampleRate * durationSeconds);
  const dataBytes = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataBytes, 0);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (const t of burstsSeconds) {
    const start = Math.round(t * sampleRate);
    const len = Math.round(0.05 * sampleRate);
    for (let i = 0; i < len && start + i < sampleCount; i++) {
      const env = 1 - i / len;
      const sample = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * env * 28000);
      buf.writeInt16LE(sample, 44 + (start + i) * 2);
    }
  }
  return buf;
}

test("exact 30000/1001, 48 kHz, 24000-sample trim regression blocks Shot A leak and matches negative control", () => {
  const { markersDoc, plan } = mapAudioMarkersToTimeline(benchmarkSpec());
  assert.equal(markersDoc.schema, AUDIO_MARKERS_SCHEMA);
  assert.equal(plan.schema, AUDIO_MARKERS_PLAN_SCHEMA);
  assert.equal(plan.fps, "30000/1001");

  // Pre-trim cue is excluded.
  assert.deepEqual(plan.trimmedOut, [{ id: "pre-trim", sourceTick: "23999", reason: "OUTSIDE_TRIM_WINDOW" }]);

  // 120095 -> timeline 96095 -> Shot A owner, causal candidate frame 60 -> blocked from leaking into Shot B!
  assert.equal(plan.unrepresentable.length, 1);
  assert.deepEqual(plan.unrepresentable[0], {
    id: "a-boundary",
    sourceTick: "120095",
    timelineTick: "96095",
    ownerShotId: "shot-a",
    ownerFrame: 59,
    candidateFrame: 60,
    code: "SHOT_START_FRAME_UNREPRESENTABLE",
  });

  // 120096 -> 96096 -> frame 60 (Shot B); 120097 -> 96097 -> frame 61 (Shot B).
  assert.deepEqual(
    plan.confirmed.map(c => ({ id: c.id, timelineTick: c.timelineTick, shotId: c.shotId, frame: c.confirmedFrame })),
    [
      { id: "b-cut", timelineTick: "96096", shotId: "shot-b", frame: 60 },
      { id: "b-after-1", timelineTick: "96097", shotId: "shot-b", frame: 61 },
    ],
  );

  // Negative control: ignoring trimStartTicks wrongly maps all three boundary cues to frame 75.
  const noTrim = Object.fromEntries(plan.negativeControlWithoutTrim.map(item => [item.id, item.candidateFrameIgnoringTrim]));
  assert.equal(noTrim["a-boundary"], 75);
  assert.equal(noTrim["b-cut"], 75);
  assert.equal(noTrim["b-after-1"], 75);

  // Each confirmed cue fires exactly once across frames 0..119, and never on frame 59.
  const counts = new Map();
  for (let frame = 0; frame < 120; frame++) {
    const state = evaluateMarkerReactionAtFrame(markersDoc, frame, "30000/1001");
    if (frame === 59) assert.equal(state.triggered.length, 0);
    for (const marker of state.triggered) counts.set(marker.id, (counts.get(marker.id) ?? 0) + 1);
  }
  assert.equal(counts.get("a-boundary"), undefined);
  assert.equal(counts.get("b-cut"), 1);
  assert.equal(counts.get("b-after-1"), 1);

  // Sequential, reverse, and random seek orders return identical states.
  const frames = [0, 58, 59, 60, 61, 62, 75, 119];
  const sequential = new Map(frames.map(f => [f, evaluateMarkerReactionAtFrame(markersDoc, f, "30000/1001")]));
  for (const f of [...frames].reverse()) {
    assert.deepEqual(evaluateMarkerReactionAtFrame(markersDoc, f, "30000/1001"), sequential.get(f));
  }
  for (const f of [61, 59, 119, 60, 0, 62, 58, 75, 60]) {
    assert.deepEqual(evaluateMarkerReactionAtFrame(markersDoc, f, "30000/1001"), sequential.get(f));
  }
});

test("analyzeWavAudioMarkers detects irregular onsets with uncertainty and fails closed", () => {
  const bursts = [0.2, 0.52, 0.78, 1.33];
  const wav = makePcmWav({ sampleRate: 48000, durationSeconds: 2.0, burstsSeconds: bursts });
  const spec = analyzeWavAudioMarkers(wav, {
    id: "irregular-wav",
    sourceId: "synth-irregular",
    audioSource: "synthetic test tone",
    audioLicense: "CC0-1.0",
    threshold: 0.3,
    minGapSeconds: 0.15,
  });
  assert.equal(spec.cues.length, bursts.length);
  assert.equal(spec.analyzer.config.tempoRegime, "irregular");
  for (let i = 0; i < bursts.length; i++) {
    const expected = bursts[i] * 48000;
    const actual = Number(spec.cues[i].tick);
    assert.ok(Math.abs(actual - expected) <= 1200, `onset ${i} drifted: ${actual} vs ${expected}`);
    assert.ok(Number(spec.cues[i].uncertaintyTicks) > 0);
  }

  // Fail closed on missing/unknown license, non-WAV, corrupt chunk, and silence.
  assert.throws(() => analyzeWavAudioMarkers(wav, {}), { code: "UNKNOWN_LICENSE" });
  assert.throws(() => analyzeWavAudioMarkers(wav, { audioSource: "x", audioLicense: "unknown" }), { code: "UNKNOWN_LICENSE" });
  assert.throws(() => analyzeWavAudioMarkers(Buffer.from("not-a-wav"), { audioSource: "x", audioLicense: "CC0-1.0" }), { code: "UNSUPPORTED_AUDIO_FORMAT" });
  assert.throws(() => analyzeWavAudioMarkers(wav.subarray(0, 80), { audioSource: "x", audioLicense: "CC0-1.0" }), { code: "CORRUPT_AUDIO_DATA" });
  const silent = makePcmWav({ sampleRate: 48000, durationSeconds: 0.5, burstsSeconds: [] });
  assert.throws(() => analyzeWavAudioMarkers(silent, { audioSource: "x", audioLicense: "CC0-1.0" }), { code: "NO_RELIABLE_ONSETS" });
});

test("compareAudioMarkerRender preserves licensed audio, checks PTS, and proves repeat-render determinism", {
  skip: !haveFFmpeg,
  timeout: 60_000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "audio-markers-compare-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const bursts = [0.2, 0.52, 0.78, 1.33];
  const wavBytes = makePcmWav({ sampleRate: 48000, durationSeconds: 2.0, burstsSeconds: bursts });
  const wavPath = join(dir, "fixture.wav");
  writeFileSync(wavPath, wavBytes);

  const spec = analyzeWavAudioMarkers(wavBytes, {
    id: "cmp-markers",
    sourceId: "synth-fixture",
    audioSource: "synthetic test tone",
    audioLicense: "CC0-1.0",
  });
  spec.shots = [
    { id: "shot-a", startFrame: 0, endFrame: 25 },
    { id: "shot-b", startFrame: 25, endFrame: 50 },
  ];
  const outDir = join(dir, "compare");
  const { report } = await compareAudioMarkerRender({
    spec,
    outDir,
    engine: "ffmpeg",
    width: 160,
    height: 90,
    fps: "25/1",
    audioPath: wavPath,
    audioSource: "synthetic test tone",
    audioLicense: "CC0-1.0",
  });
  assert.equal(report.schema, AUDIO_MARKERS_COMPARISON_SCHEMA);
  assert.equal(report.repeatRenderIdentical, true);
  assert.ok(report.changedFrames > 0);
  assert.equal(report.audio.preserved, true);
  assert.equal(report.before.qa.decodedFrames, 50);
  assert.equal(report.after.qa.decodedFrames, 50);
  assert.equal(report.after.qa.maxPtsErrorFrames, 0);
  assert.equal(report.after.qa.audioPresent, true);
  for (const name of ["before.mp4", "after.mp4", "preview-before.png", "preview-after.png", "comparison.json", "comparison.html", "markers.json", "markers-plan.json", "source-audio.wav"]) {
    assert.ok(existsSync(join(outDir, name)), `missing ${name}`);
  }
});

test("real staged Motion 0.2.0 CLI renders audio-markers/1 boundary frames 59/60/61 with zero cross-cut bleed", {
  skip: !(realArchive && realHome),
  timeout: 120_000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "audio-markers-motion-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const spec = benchmarkSpec();
  // Frame 59 starts at 118494.4 source ticks; 118494 maps causally to frame 59 inside Shot A while 120095 stays blocked.
  spec.cues.push({ id: "a-f59", tick: "118494", kind: "onset", strength: 1, shotId: "shot-a" });
  const { markersDoc, plan } = mapAudioMarkersToTimeline(spec);
  assert.ok(plan.confirmed.some(c => c.id === "a-f59" && c.confirmedFrame === 59));
  assert.ok(plan.unrepresentable.some(u => u.id === "a-boundary"));
  const built = buildMotionMarkerReactionProject({
    id: "markers-motion-boundary",
    width: 64,
    height: 32,
    fps: "30000/1001",
    frameCount: 62,
    shots: spec.shots,
    markersDoc,
    profile: "png-sequence-rgb/1",
    react: true,
  });
  const projDir = join(dir, "proj");
  mkdirSync(projDir, { recursive: true });
  writeFileSync(join(projDir, "scene.html"), built.htmlBytes);
  writeFileSync(join(projDir, "markers.json"), built.markersBytes);
  writeFileSync(join(projDir, "project.json"), JSON.stringify(built.manifest, null, 2) + "\n");

  const rawOut = join(dir, "raw");
  const rxOut = join(dir, "rx");
  await withStagedMotionCli({ archivePath: realArchive, motionHome: realHome, stageParent: dir }, async ({ info, run }) => {
    run([
      "render-result", join(projDir, "project.json"),
      "--profile", "png-sequence-rgb/1",
      "--output", rawOut,
      "--sdk-archive", info.archive,
      "--sdk-sha256", info.sha256,
    ]);
  });
  await receiveMotionResult(rawOut, rxOut);

  const px = frame => {
    const raw = decodePngPixels(readFileSync(join(rxOut, "bundle", "frames", `frame-${String(frame).padStart(6, "0")}.png`)));
    const at = (x, y) => {
      const i = (y * raw.width + x) * raw.bpp;
      return [raw.pixels[i], raw.pixels[i + 1], raw.pixels[i + 2]];
    };
    return { leftBadge: at(4, 4), rightBadge: at(59, 4) };
  };

  const p59 = px(59);
  const p60 = px(60);
  const p61 = px(61);
  // Frame 59: Shot A green ON, Shot B red OFF.
  assert.deepEqual(p59.leftBadge, [0, 255, 0]);
  assert.notDeepEqual(p59.rightBadge, [255, 0, 0]);
  // Frame 60: Shot A green strictly OFF (no cross-cut leak!), Shot B red ON (`b-cut`).
  assert.notDeepEqual(p60.leftBadge, [0, 255, 0]);
  assert.deepEqual(p60.rightBadge, [255, 0, 0]);
  // Frame 61: Shot A green strictly OFF, Shot B red ON (`b-after-1`).
  assert.notDeepEqual(p61.leftBadge, [0, 255, 0]);
  assert.deepEqual(p61.rightBadge, [255, 0, 0]);
});

test("studio CLI markers analyze/map/compare runs end-to-end", {
  skip: !haveFFmpeg,
  timeout: 60_000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "audio-markers-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wavPath = join(dir, "fixture.wav");
  writeFileSync(wavPath, makePcmWav({ sampleRate: 48000, durationSeconds: 2.0, burstsSeconds: [0.25, 0.72, 1.15] }));
  const specPath = join(dir, "spec.json");
  const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));

  const analyzeRun = spawnSync(process.execPath, [
    studio, "markers", "analyze", wavPath,
    "--out", specPath,
    "--audio-source", "synthetic fixture",
    "--audio-license", "CC0-1.0",
    "--json",
  ], { encoding: "utf8" });
  assert.equal(analyzeRun.status, 0, analyzeRun.stderr);
  const spec = JSON.parse(analyzeRun.stdout);
  spec.shots = [{ id: "shot-a", startFrame: 0, endFrame: 25 }, { id: "shot-b", startFrame: 25, endFrame: 50 }];
  writeFileSync(specPath, JSON.stringify(spec, null, 2) + "\n");

  const mapDir = join(dir, "mapped");
  const mapRun = spawnSync(process.execPath, [studio, "markers", "map", specPath, "--out", mapDir, "--fps", "25/1", "--json"], { encoding: "utf8" });
  assert.equal(mapRun.status, 0, mapRun.stderr);
  const plan = JSON.parse(mapRun.stdout);
  assert.ok(plan.confirmed.length >= 2);
  assert.ok(existsSync(join(mapDir, "markers.json")));

  const cmpDir = join(dir, "cmp");
  const cmpRun = spawnSync(process.execPath, [
    studio, "markers", "compare", specPath,
    "--out", cmpDir, "--engine", "ffmpeg", "--width", "128", "--height", "72", "--fps", "25/1",
    "--audio", wavPath, "--audio-source", "synthetic fixture", "--audio-license", "CC0-1.0", "--json",
  ], { encoding: "utf8" });
  assert.equal(cmpRun.status, 0, cmpRun.stderr);
  const cmp = JSON.parse(cmpRun.stdout);
  assert.equal(cmp.repeatRenderIdentical, true);
  assert.equal(cmp.audio.preserved, true);
});

test("compareAudioMarkerRender supports staged Motion 0.2.0 engine end-to-end", {
  skip: !(haveFFmpeg && realArchive && realHome),
  timeout: 180_000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "audio-markers-motion-cmp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spec = benchmarkSpec();
  spec.shots = [{ id: "shot-a", startFrame: 0, endFrame: 5 }, { id: "shot-b", startFrame: 5, endFrame: 10 }];
  spec.cues = [
    { id: "a-hit", tick: "24000", kind: "onset", strength: 1, shotId: "shot-a" },
    { id: "b-hit", tick: "32008", kind: "cut", strength: 1, shotId: "shot-b" },
  ];
  const outDir = join(dir, "motion-cmp");
  const { report } = await compareAudioMarkerRender({
    spec,
    outDir,
    engine: "motion",
    width: 128,
    height: 72,
    fps: "30000/1001",
  });
  assert.equal(report.engine, "motion");
  assert.equal(report.repeatRenderIdentical, true);
  assert.ok(report.changedFrames > 0);
  assert.equal(report.after.qa.decodedFrames, 10);
  assert.equal(report.after.qa.maxPtsErrorFrames, 0);
});
