import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validatePlan } from "../src/prompt/plan.mjs";
import { requireEditingDelivery } from "../src/prompt/render-contract.mjs";
import { receiveMotionResult } from "./motion-result.mjs";
import { encodeCanonicalPng } from "./png-canonical.mjs";
import {
  checkCutSamples, compareSegmentedModes,
  mapSourceFrameToOutput, MAX_FRAME_BYTES, MAX_SEQUENCE_BYTES,
  planGlobalTimeline, planSegments, remapPlanToOutputClock,
  renderSegmentedProject, splitCapturedSegmentByBytes, verifySegmentsCoverage,
} from "./segmented-render.mjs";

const studioCli = fileURLToPath(new URL("./studio.mjs", import.meta.url));
const haveFFmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], { stdio: "ignore" }).status === 0);
const verify4k60 = process.env.STUDIO_VERIFY_4K60 === "1";

const solidPng = (width, height, [r, g, b]) => {
  const stride = width * 3 + 1;
  const scanlines = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    scanlines[row] = 0;
    for (let x = 0; x < width; x++) {
      const px = row + 1 + x * 3;
      scanlines[px] = r;
      scanlines[px + 1] = g;
      scanlines[px + 2] = b;
    }
  }
  return encodeCanonicalPng({ width, height, rgba: false, scanlines });
};

const syntheticReceipt = ({ width, height, frameCount, frameBytes, fps = "60/1", timeBase = "1/60" }) => {
  const sha = "a".repeat(64);
  const artifact = { bytes: 1, sha256: sha };
  const frames = Array.from({ length: frameCount }, (_, i) => ({
    index: i,
    pts: String(i),
    duration: "1",
    file: { path: `frames/frame-${String(i).padStart(6, "0")}.png`, bytes: frameBytes, sha256: sha },
  }));
  return {
    schema: "render-result/1",
    status: "complete",
    jobId: "limit-test",
    attemptId: "one",
    producer: {
      id: "video-studio",
      version: "1.0.0",
      backend: "ffmpeg-filtergraph",
      distribution: { id: "video-studio", kind: "producer-package", version: "1.0.0", artifact },
      source: { artifact },
      tools: [{ id: "ffmpeg", version: "6.1.1", artifact }],
    },
    inputs: { job: artifact, project: artifact, assets: [] },
    requested: { profile: "png-sequence-rgb/1", quality: "fixed-export" },
    readiness: { status: "all-frames-ready", readyFrameCount: frameCount, policy: "ffmpeg-filtergraph-v1" },
    output: {
      id: "frames",
      kind: "sequence",
      media: {
        profile: "png-sequence-rgb/1",
        width,
        height,
        container: "png-sequence",
        video: { codec: "png", pixelFormat: "rgb24", bitDepth: 8, alpha: "none" },
        color: { matrix: "gbr", range: "full", primaries: "unspecified", transfer: "unspecified" },
        audio: { mode: "none", streams: 0 },
      },
      timing: { fps, timeBase, frameCount, durationTicks: String(frameCount) },
      frames,
    },
  };
};

// Criterion 1: keep checkSequence 4K60 pixel & byte boundaries intact.
test("unmodified receiveMotionResult preserves 4K60 517/518 frame and byte limits", async t => {
  const dir = await mkdtemp(join(tmpdir(), "studio-4k60-limit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "src");
  const out = join(dir, "out");
  await mkdir(join(src, "frames"), { recursive: true });
  const manifest = join(src, "render-result.json");

  // 517 frames at 3840x2160 passes checkSequence (reaches missing frame ENOENT).
  await writeFile(manifest, JSON.stringify(syntheticReceipt({ width: 3840, height: 2160, frameCount: 517, frameBytes: 100 })));
  await assert.rejects(receiveMotionResult(src, out), /ENOENT/);

  // 518 frames at 3840x2160 fails pixel limit with SEQUENCE_TOO_LARGE.
  await writeFile(manifest, JSON.stringify(syntheticReceipt({ width: 3840, height: 2160, frameCount: 518, frameBytes: 100 })));
  await assert.rejects(receiveMotionResult(src, out), /SEQUENCE_TOO_LARGE/);

  // Per-frame > 80 MiB fails with FRAME_TOO_LARGE.
  await writeFile(manifest, JSON.stringify(syntheticReceipt({ width: 3840, height: 2160, frameCount: 1, frameBytes: MAX_FRAME_BYTES + 1 })));
  await assert.rejects(receiveMotionResult(src, out), /FRAME_TOO_LARGE/);

  // Sequence total > 2048 MiB fails with SEQUENCE_TOO_LARGE even with < 517 frames.
  await writeFile(manifest, JSON.stringify(syntheticReceipt({ width: 3840, height: 2160, frameCount: 30, frameBytes: 70 * 1024 * 1024 })));
  await assert.rejects(receiveMotionResult(src, out), /SEQUENCE_TOO_LARGE/);

  // Default plan validation and Editing target remain strictly unchanged.
  assert.throws(() => validatePlan({
    schemaVersion: 1, seed: 0, slug: "s-01", format: "landscape", style: "bold", fps: 60,
    scenes: [{ id: "s1", kind: "card", title: "t", frames: 60 }],
  }), /Use 25 or 30 for fps/);
  assert.throws(() => requireEditingDelivery({
    schemaVersion: 1, seed: 0, slug: "s-01", format: "landscape", style: "bold", fps: 60,
    scenes: [{ id: "s1", kind: "card", title: "t", frames: 60 }],
  }, "ffmpeg", { durationInFrames: 60, width: 3840, height: 2160 }), { code: "UNSUPPORTED_PROFILE" });
});

// Criterion 2: exact global rational timing (25 -> 60 non-integer + 30 -> 60 control) & cut QA.
test("global rational clock maps 25fps 49x10 shots to 1176 frames with exact cuts and catches rounding/ghosting", () => {
  const plan25 = {
    schemaVersion: 1, seed: 0, slug: "clock-25", format: "landscape", style: "cinema", fps: 25,
    scenes: Array.from({ length: 10 }, (_, i) => ({ id: `shot-${i + 1}`, kind: "card", title: `k-${i + 1}`, frames: 49 })),
  };
  const timeline = planGlobalTimeline(plan25, 60);
  assert.equal(timeline.totalSourceFrames, 490);
  assert.equal(timeline.totalOutputFrames, 1176);
  assert.notEqual(timeline.totalOutputFrames, 1180, "Per-shot rounding to 118x10=1180 must not happen");
  assert.deepEqual(timeline.cutFrames, [0, 118, 236, 353, 471, 588, 706, 824, 941, 1059, 1176]);
  // Cut 1 is 49/25 = 1.960s: frame 117 (1.950s) belongs to Shot 0, frame 118 (1.9667s) belongs to Shot 1.
  const cutSeconds = 49 / 25;
  const prevSeconds = 117 / 60;
  const nextSeconds = 118 / 60;
  assert.ok(prevSeconds < cutSeconds && nextSeconds >= cutSeconds);
  assert.equal(timeline.shots[0].outputEnd, 118);
  assert.equal(timeline.shots[1].outputStart, 118);

  // Budgeting at 4K60 never exceeds 517 frames and never crosses a shot cut.
  const budget = planSegments(timeline, { width: 3840, height: 2160 });
  assert.equal(budget.frameCap, 517);
  assert.equal(budget.maxFramesByPixels, 517);
  assert.equal(budget.byteLimit, MAX_SEQUENCE_BYTES);
  assert.equal(budget.segments.length, 10);
  verifySegmentsCoverage(budget.segments, 1176);

  // 30 -> 60 integer-ratio control.
  const plan30 = { ...plan25, fps: 30 };
  const tl30 = planGlobalTimeline(plan30, 60);
  assert.equal(tl30.totalOutputFrames, 980);
  assert.deepEqual(tl30.cutFrames, Array.from({ length: 11 }, (_, i) => i * 98));

  // Time-anchored cue: 25fps frame 50 is exactly 2.000s -> 60fps frame 120.
  assert.equal(mapSourceFrameToOutput(50, "25/1", "60/1"), 120);
  const cuedPlan = {
    schemaVersion: 1, seed: 0, slug: "cue-25", format: "landscape", style: "cinema", fps: 25,
    scenes: [{ id: "shot-1", kind: "card", title: "k-1", frames: 75, captions: [{ key: "c1", startFrame: 50, endFrame: 75 }] }],
  };
  const remapped = remapPlanToOutputClock(cuedPlan, planGlobalTimeline(cuedPlan, 60));
  assert.equal(remapped.fps, 60);
  assert.deepEqual(remapped.scenes[0].captions, [{ key: "c1", startFrame: 120, endFrame: 180 }]);

  // Synthetic cut-boundary QA: clean cuts pass; blended ghost frame and swapped/dropped frame fail.
  const shotA = Buffer.alloc(12, 0);
  const shotB = Buffer.alloc(12, 0);
  for (let i = 0; i < 12; i += 3) { shotA[i] = 220; shotA[i + 1] = 20; shotA[i + 2] = 20; shotB[i] = 20; shotB[i + 1] = 60; shotB[i + 2] = 220; }
  const blended = Buffer.alloc(12, 0);
  for (let i = 0; i < 12; i += 3) { blended[i] = 120; blended[i + 1] = 40; blended[i + 2] = 120; }
  const clean = [shotA, shotA, shotA, shotB, shotB, shotB];
  assert.equal(checkCutSamples(clean, [0, 3, 6]).length, 1);
  const ghosted = [shotA, shotA, blended, shotB, shotB, shotB];
  assert.throws(() => checkCutSamples(ghosted, [0, 3, 6]), { code: "CROSS_CUT_GHOSTING" });
  const swapped = [shotA, shotA, shotB, shotB, shotB, shotB];
  assert.throws(() => checkCutSamples(swapped, [0, 3, 6]), { code: "SEQUENCE_CONTINUITY_MISMATCH" });
  assert.throws(() => checkCutSamples(clean.slice(0, 5), [0, 3, 6]), { code: "SEQUENCE_CONTINUITY_MISMATCH" });

  // Missing / overlapping segment coverage fails explicitly.
  assert.throws(() => verifySegmentsCoverage([budget.segments[0], ...budget.segments.slice(2)], 1176), { code: "INCOMPLETE_SEQUENCE" });
  const overlap = [...budget.segments];
  overlap[1] = { ...overlap[1], globalStart: overlap[1].globalStart - 1, frameCount: overlap[1].frameCount + 1 };
  assert.throws(() => verifySegmentsCoverage(overlap, 1176), { code: "INCOMPLETE_SEQUENCE" });
});

test("splitCapturedSegmentByBytes re-splits on actual byte overflow and honors --no-resplit", () => {
  const frames = Array.from({ length: 5 }, (_, i) => ({ file: `f-${i}.png`, bytes: 400, sha256: "b".repeat(64) }));
  const split = splitCapturedSegmentByBytes(frames, 900, { allowResplit: true });
  assert.deepEqual(split.map(chunk => chunk.length), [2, 2, 1]);
  assert.throws(() => splitCapturedSegmentByBytes(frames, 900, { allowResplit: false }), { code: "SEQUENCE_TOO_LARGE" });
  assert.throws(() => splitCapturedSegmentByBytes([{ file: "huge.png", bytes: MAX_FRAME_BYTES + 1, sha256: "c".repeat(64) }], MAX_SEQUENCE_BYTES), { code: "FRAME_TOO_LARGE" });
});

async function makeTwoShotProject(t, { slug, shotFrames, fps = 25, withAudio = false, captionFromSourceFrame, width = 160, height = 90 }) {
  const root = await mkdtemp(join(tmpdir(), `studio-seg-${slug}-`));
  t.after(() => rm(root, { recursive: true, force: true }));
  const priv = join(root, "private", slug);
  const pub = join(root, "public", slug);
  await mkdir(priv, { recursive: true });
  await mkdir(pub, { recursive: true });
  await writeFile(join(pub, "shot-a.png"), solidPng(width, height, [220, 32, 32]));
  await writeFile(join(pub, "shot-b.png"), solidPng(width, height, [24, 96, 224]));
  const copyLines = ["| key | text |", "| --- | --- |"];
  const scene0 = { id: "shot-a", kind: "image", image: "shot-a.png", frames: shotFrames[0] };
  const scene1 = { id: "shot-b", kind: "image", image: "shot-b.png", frames: shotFrames[1] };
  if (captionFromSourceFrame !== undefined) {
    scene0.captions = [{ key: "cue-mark", startFrame: captionFromSourceFrame, endFrame: shotFrames[0] }];
    copyLines.push("| cue-mark | CUE |");
  }
  await writeFile(join(pub, "copy.md"), copyLines.join("\n") + "\n");
  const plan = {
    schemaVersion: 1, seed: 7, slug, format: "landscape", style: "cinema", fps,
    scenes: [scene0, scene1],
  };
  if (withAudio) {
    const dur = ((shotFrames[0] + shotFrames[1]) / fps).toFixed(3);
    const wav = join(pub, "marker.wav");
    const gen = spawnSync("ffmpeg", [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", `sine=frequency=440:duration=${dur}`,
      "-ar", "48000", "-ac", "2", wav,
    ], { encoding: "utf8" });
    assert.equal(gen.status, 0, gen.stderr);
    plan.voiceover = "marker.wav";
  }
  const file = join(priv, "video.json");
  await writeFile(file, JSON.stringify(plan, null, 2) + "\n");
  const prevCwd = process.cwd();
  return { root, slug, plan, file, project: { kind: "prompt", slug, file, assetsDir: pub }, prevCwd };
}

// Criterion 3: time-anchored cue at 25fps frame 50 (2.000s) remains frame 120 at 60fps with audio sync.
test("time-anchored cue stays at 2.000s (frame 120) when remapped from 25fps to 60fps with audio", { skip: !haveFFmpeg }, async t => {
  const { root, project } = await makeTwoShotProject(t, {
    slug: "cue-sync-01", shotFrames: [75, 25], fps: 25, withAudio: true, captionFromSourceFrame: 50,
  });
  const origCwd = process.cwd();
  process.chdir(root);
  try {
    const result = await renderSegmentedProject(project, {
      fps: 60, width: 160, height: 90, mode: "native", out: join(root, "out", "cue-sync"),
    });
    assert.equal(result.qa.timeline.cueFrames.find(c => c.sourceFrame === 50)?.outputFrame, 120);
    assert.equal(result.qa.output.decodedFrames, 240);
    assert.ok(result.qa.output.maxPtsErrorFrames < 0.01, `Unexpected PTS error: ${result.qa.output.maxPtsErrorFrames}`);
    assert.equal(result.qa.output.audio.present, true);
    assert.equal(result.qa.output.audio.sampleRate, 48000);
    assert.equal(result.qa.output.audio.channels, 2);
    assert.equal(result.lineage.losslessPacketCopy, false);

    // Confirm caption box appears at frame 120 and is absent at frame 119 in decoded pixels.
    const raw = spawnSync("ffmpeg", [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-i", result.output,
      "-vf", "select='eq(n,119)+eq(n,120)'", "-fps_mode", "passthrough",
      "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], { maxBuffer: 16 * 1024 * 1024 });
    assert.equal(raw.status, 0);
    const frameBytes = 160 * 90 * 3;
    assert.equal(raw.stdout.length, frameBytes * 2);
    const f119 = raw.stdout.subarray(0, frameBytes);
    const f120 = raw.stdout.subarray(frameBytes, frameBytes * 2);
    let diff = 0;
    for (let i = 0; i < frameBytes; i++) diff += Math.abs(f119[i] - f120[i]);
    assert.ok(diff / frameBytes > 0.3, `Expected caption to appear at frame 120 (mean diff ${(diff / frameBytes).toFixed(3)})`);
  } finally {
    process.chdir(origCwd);
  }
});

// Criterion 4 (default fast E2E): low-res 2-shot native / fps-convert+upscale / shot-isolated interpolate + re-split + CLI.
test("low-res 2-shot E2E verifies mode comparison, byte re-split, --no-resplit and missing interpolator", { skip: !haveFFmpeg, timeout: 120_000 }, async t => {
  const { root, slug, project } = await makeTwoShotProject(t, {
    slug: "seg-e2e-01", shotFrames: [20, 20], fps: 25, withAudio: true, width: 80, height: 46,
  });
  const origCwd = process.cwd();
  process.chdir(root);
  try {
    // Missing external AI tool must fail explicitly without fallback.
    await assert.rejects(renderSegmentedProject(project, {
      fps: 60, width: 160, height: 90, mode: "interpolate", interpolator: "nonexistent-rife-bin", upscale: "lanczos",
      out: join(root, "out", "bad-interp"),
    }), { code: "TOOL_UNAVAILABLE" });

    // Resolution change in fps-convert/interpolate requires explicit --upscale.
    await assert.rejects(renderSegmentedProject(project, {
      fps: 60, width: 160, height: 90, mode: "fps-convert", upscale: "none",
      out: join(root, "out", "no-upscale"),
    }), { code: "UNSUPPORTED_PROFILE" });

    // Mode comparison (native, fps-convert+lanczos upscale, shot-isolated mci interpolate).
    const compared = await compareSegmentedModes(project, {
      fps: 60, width: 160, height: 90, out: join(root, "out", "compare"),
    });
    assert.equal(compared.summary.modes.native.frames, 96);
    assert.equal(compared.summary.modes.upscale.frames, 96);
    assert.equal(compared.summary.modes.interpolate.frames, 96);
    assert.equal(compared.summary.modes.native.cutsPassed, 1);
    assert.equal(compared.summary.modes.upscale.cutsPassed, 1);
    assert.equal(compared.summary.modes.interpolate.cutsPassed, 1);
    assert.ok(existsSync(join(compared.outRoot, "COMPARISON-QA.md")));

    // Dynamic actual-byte re-split triggered by small maxSegmentBytes.
    const resplitRun = await renderSegmentedProject(project, {
      fps: 60, width: 160, height: 90, mode: "native", maxSegmentBytes: 1500, allowResplit: true,
      out: join(root, "out", "resplit"),
    });
    assert.ok(resplitRun.qa.resplitCount > 0, "Expected actual byte limit to trigger mid-shot re-split");
    assert.ok(resplitRun.qa.segments.length > 2);
    assert.equal(resplitRun.qa.output.decodedFrames, 96);

    // Same limit with allowResplit: false must fail explicitly without leaving partial output.
    await assert.rejects(renderSegmentedProject(project, {
      fps: 60, width: 160, height: 90, mode: "native", maxSegmentBytes: 1500, allowResplit: false,
      out: join(root, "out", "no-resplit"),
    }), { code: "SEQUENCE_TOO_LARGE" });
    assert.equal(existsSync(join(root, "out", "no-resplit")), false);

    // CLI smoke with --json.
    const cli = spawnSync(process.execPath, [
      studioCli, "render-segmented", slug, "--fps", "60", "--width", "160", "--height", "90",
      "--mode", "native", "--out", join(root, "out", "cli-run"), "--json",
    ], { cwd: root, encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    const cliJson = JSON.parse(cli.stdout);
    assert.equal(cliJson.frames, 96);
    assert.equal(cliJson.cuts, 1);
    const lineage = JSON.parse(await readFile(cliJson.lineage, "utf8"));
    assert.equal(lineage.losslessPacketCopy, false);
    assert.ok(!existsSync(join(root, "out", "cli-run", "derivation.json")));
    assert.equal(lineage.output.sha256, createHash("sha256").update(await readFile(cliJson.output)).digest("hex"));
  } finally {
    process.chdir(origCwd);
  }
});

// Criterion 4 (opt-in real 4K60 >517-frame multi-segment render & verification).
test("opt-in real 4K60 540-frame 2-shot render splits past 517 frames and verifies every segment and cut", {
  skip: !haveFFmpeg || !verify4k60,
  timeout: 600_000,
}, async t => {
  const { root, project } = await makeTwoShotProject(t, {
    slug: "seg-4k60-01", shotFrames: [260, 10], fps: 30, withAudio: true, width: 320, height: 180,
  });
  const origCwd = process.cwd();
  process.chdir(root);
  try {
    const result = await renderSegmentedProject(project, {
      fps: 60, width: 3840, height: 2160, mode: "native",
      out: join(root, "out", "real-4k60"),
    });
    assert.equal(result.qa.width, 3840);
    assert.equal(result.qa.height, 2160);
    assert.equal(result.qa.output.decodedFrames, 540);
    assert.ok(result.qa.output.maxPtsErrorFrames < 0.01, `Unexpected PTS error: ${result.qa.output.maxPtsErrorFrames}`);
    // Shot 0 has 520 frames (> 517 pixel cap at 4K), so it must split into 517 + 3, plus Shot 1 (20) = 3 verified segments.
    assert.deepEqual(result.qa.segments.map(s => s.frameCount), [517, 3, 20]);
    assert.equal(result.qa.cuts.length, 1);
    assert.equal(result.qa.cuts[0].cutFrame, 520);
    assert.equal(result.qa.output.audio.present, true);
    assert.equal(result.lineage.losslessPacketCopy, false);
    assert.equal(result.qa.telemetry.gpu, "unverified (CPU FFmpeg path)");
    console.log("4K60 VERIFIED TELEMETRY:", JSON.stringify({
      segments: result.qa.segments.map(s => s.frameCount),
      decodedFrames: result.qa.output.decodedFrames,
      maxPtsErrorFrames: result.qa.output.maxPtsErrorFrames,
      audioDriftSeconds: result.qa.output.audio.durationDriftSeconds,
      cuts: result.qa.cuts,
      telemetry: result.qa.telemetry,
    }));
  } finally {
    process.chdir(origCwd);
  }
});
