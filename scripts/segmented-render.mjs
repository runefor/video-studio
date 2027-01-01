// Segmented high-resolution / high-frame-rate rendering pipeline.
// Keeps single-sequence render-result/1 limits intact by partitioning shots along an
// exact rational global timeline, verifying every segment via receiveMotionResult(),
// running explicit shot-isolated transforms (no cross-cut blending), and recording honest lineage.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants, copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { editingProfile, renderResultProfiles } from "../src/prompt/render-contract.mjs";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { buildRenderResultReceipt, canonicalJson } from "./deliver.mjs";
import { checkLocalAssets } from "./local-assets.mjs";
import { receiveMotionResult } from "./motion-result.mjs";
import { listRawPngFrames, normalizePngFrame, parseHexRgb } from "./png-canonical.mjs";
import { loadProject } from "./projects.mjs";
import { renderFFmpeg, rendererFingerprint } from "./render-ffmpeg.mjs";
import { decodeProbe, inspectTool, verifyMp4Profile, verifyVideoExport } from "./render-preflight.mjs";
import { collectSequenceAssets } from "./sequence-assets.mjs";
import { deriveCues } from "./sound.mjs";

export const MAX_SEQUENCE_FRAMES = 1500;
export const MAX_FRAME_BYTES = 80 * 1024 ** 2;
export const MAX_SEQUENCE_BYTES = 2048 * 1024 ** 2;
export const MAX_SEQUENCE_PIXELS = 4 * 1024 ** 3;
export const SEGMENTED_LINEAGE_SCHEMA = "studio.segmented-lineage/1";
export const SEGMENTED_QA_SCHEMA = "studio.segmented-qa/1";

const supportedModes = new Set(["native", "fps-convert", "interpolate"]);
const supportedUpscales = new Set(["none", "lanczos", "bicubic"]);
const builtinInterpolators = new Set(["mci", "blend"]);
const sha256Bytes = bytes => createHash("sha256").update(bytes).digest("hex");
const sha256File = file => sha256Bytes(readFileSync(file));
const blobBytes = bytes => ({ bytes: Math.max(1, bytes.length), sha256: sha256Bytes(bytes) });

function gcdBig(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x || 1n;
}

export function formatRatio(num, den) {
  const n = BigInt(num);
  const d = BigInt(den);
  if (n <= 0n || d <= 0n) throw new PlanError("INVALID_TIMING", `FPS ratio must be positive: ${num}/${den}`);
  const g = gcdBig(n, d);
  return `${n / g}/${d / g}`;
}

export function parseRatio(value) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new PlanError("INVALID_TIMING", `Expected a positive integer or reduced ratio FPS, got ${JSON.stringify(value)}`);
    }
    return [BigInt(value), 1n];
  }
  if (typeof value !== "string" || !/^[1-9][0-9]{0,8}\/[1-9][0-9]{0,8}$/.test(value)) {
    throw new PlanError("INVALID_TIMING", `Expected a positive rational FPS string like "60/1", got ${JSON.stringify(value)}`);
  }
  const [n, d] = value.split("/").map(BigInt);
  const g = gcdBig(n, d);
  return [n / g, d / g];
}

// Exact ceiling mapping: first output frame m with m / F_out >= sourceFrame / F_in.
export function mapSourceFrameToOutput(sourceFrame, fpsIn, fpsOut) {
  if (!Number.isSafeInteger(sourceFrame) || sourceFrame < 0) {
    throw new PlanError("INVALID_TIMING", `sourceFrame must be a nonnegative integer: ${sourceFrame}`);
  }
  const [nIn, dIn] = parseRatio(fpsIn);
  const [nOut, dOut] = parseRatio(fpsOut);
  const num = BigInt(sourceFrame) * dIn * nOut;
  const den = nIn * dOut;
  return Number((num + den - 1n) / den);
}

// Exact floor mapping: latest source frame s with s / F_in <= outputFrame / F_out.
export function mapOutputFrameToSource(outputFrame, fpsOut, fpsIn) {
  if (!Number.isSafeInteger(outputFrame) || outputFrame < 0) {
    throw new PlanError("INVALID_TIMING", `outputFrame must be a nonnegative integer: ${outputFrame}`);
  }
  const [nOut, dOut] = parseRatio(fpsOut);
  const [nIn, dIn] = parseRatio(fpsIn);
  return Number((BigInt(outputFrame) * dOut * nIn) / (nOut * dIn));
}

export function planGlobalTimeline(plan, targetFps = plan.fps) {
  const fpsIn = formatRatio(...parseRatio(`${plan.fps}/1`));
  const [nOut, dOut] = parseRatio(targetFps);
  const fpsOut = `${nOut}/${dOut}`;
  const timeBase = dOut === 1n ? `1/${nOut}` : `${dOut}/${nOut}`;
  const fpsOutScalar = Number(nOut) / Number(dOut);

  let sourceCursor = 0;
  const sourceCutFrames = [0];
  const cutFrames = [0];
  const shots = [];

  for (const [index, scene] of plan.scenes.entries()) {
    const sourceStart = sourceCursor;
    const sourceEnd = sourceCursor + scene.frames;
    const outputStart = mapSourceFrameToOutput(sourceStart, fpsIn, fpsOut);
    const outputEnd = mapSourceFrameToOutput(sourceEnd, fpsIn, fpsOut);
    if (outputEnd <= outputStart) {
      throw new PlanError("INVALID_TIMING",
        `Scene ${index + 1} (${scene.id ?? `scene-${index + 1}`}) collapsed to 0 frames when mapping ${fpsIn} -> ${fpsOut}`);
    }
    shots.push({
      index,
      sceneId: scene.id ?? `scene-${index + 1}`,
      sourceStart,
      sourceEnd,
      sourceFrames: scene.frames,
      outputStart,
      outputEnd,
      outputFrames: outputEnd - outputStart,
      startSeconds: Number(BigInt(sourceStart) * parseRatio(fpsIn)[1]) / Number(parseRatio(fpsIn)[0]),
    });
    sourceCursor = sourceEnd;
    sourceCutFrames.push(sourceEnd);
    cutFrames.push(outputEnd);
  }

  const totalSourceFrames = sourceCursor;
  const totalOutputFrames = cutFrames.at(-1);
  const cueFrames = deriveCues(plan).map(cue => {
    const outFrame = mapSourceFrameToOutput(cue.frame, fpsIn, fpsOut);
    return {
      sourceFrame: cue.frame,
      sourceSeconds: cue.t,
      outputFrame: outFrame,
      outputSeconds: outFrame / fpsOutScalar,
      type: cue.type,
      desc: cue.desc,
    };
  });

  return {
    fpsIn,
    fpsOut,
    fpsOutNum: Number(nOut),
    fpsOutDen: Number(dOut),
    fpsOutScalar,
    timeBase,
    totalSourceFrames,
    totalOutputFrames,
    durationSeconds: totalOutputFrames / fpsOutScalar,
    sourceCutFrames,
    cutFrames,
    shots,
    cueFrames,
  };
}

function remapWindow(item, shot, fpsIn, fpsOut) {
  const localStart = item.startFrame ?? 0;
  const localEnd = item.endFrame ?? shot.sourceFrames;
  const gStart = Math.max(shot.outputStart, Math.min(shot.outputEnd - 1, mapSourceFrameToOutput(shot.sourceStart + localStart, fpsIn, fpsOut)));
  const gEnd = Math.max(gStart + 1, Math.min(shot.outputEnd, mapSourceFrameToOutput(shot.sourceStart + localEnd, fpsIn, fpsOut)));
  const remapped = { ...item };
  if (item.startFrame !== undefined) remapped.startFrame = gStart - shot.outputStart;
  if (item.endFrame !== undefined) remapped.endFrame = gEnd - shot.outputStart;
  return remapped;
}

export function remapPlanToOutputClock(plan, timeline) {
  if (timeline.fpsOutDen !== 1 || ![25, 30, 60].includes(timeline.fpsOutNum)) {
    throw new PlanError("UNSUPPORTED_PROFILE", `Native remapping requires integer fps 25, 30 or 60 (received ${timeline.fpsOut})`);
  }
  const remapped = structuredClone(plan);
  remapped.fps = timeline.fpsOutNum;
  remapped.scenes = plan.scenes.map((scene, i) => {
    const shot = timeline.shots[i];
    const next = { ...structuredClone(scene), frames: shot.outputFrames };
    if (next.captions) {
      let prevEnd = 0;
      next.captions = next.captions.map(cue => {
        const mapped = remapWindow(cue, shot, timeline.fpsIn, timeline.fpsOut);
        if (mapped.startFrame < prevEnd) mapped.startFrame = prevEnd;
        if (mapped.endFrame <= mapped.startFrame) {
          throw new PlanError("INVALID_TIMING", `Caption ${cue.key} in scene ${i + 1} collapsed during FPS remap`);
        }
        prevEnd = mapped.endFrame;
        return mapped;
      });
    }
    if (next.layers) {
      next.layers = next.layers.map(layer => {
        if (layer.kind === "adjustment" && layer.effects) {
          return { ...layer, effects: layer.effects.map(fx => remapWindow(fx, shot, timeline.fpsIn, timeline.fpsOut)) };
        }
        if (layer.kind === "overlay") return remapWindow(layer, shot, timeline.fpsIn, timeline.fpsOut);
        return layer;
      });
    }
    return next;
  });
  return remapped;
}

export function planSegments(timeline, { width, height, maxSegmentFrames, maxSegmentBytes, estimatedBytesPerFrame } = {}) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2 || height < 2) {
    throw new PlanError("INVALID_PLAN", `Invalid segment dimensions: ${width}x${height}`);
  }
  const maxFramesByPixels = Math.floor(MAX_SEQUENCE_PIXELS / (width * height));
  if (maxFramesByPixels < 1) {
    throw new PlanError("SEQUENCE_TOO_LARGE", `${width}x${height} exceeds the 4 GiPx single-frame budget`);
  }
  const byteLimit = maxSegmentBytes === undefined ? MAX_SEQUENCE_BYTES : maxSegmentBytes;
  if (!Number.isSafeInteger(byteLimit) || byteLimit < 1 || byteLimit > MAX_SEQUENCE_BYTES) {
    throw new PlanError("INVALID_PLAN", `maxSegmentBytes must be an integer between 1 and ${MAX_SEQUENCE_BYTES}`);
  }
  const requestedFrames = maxSegmentFrames === undefined ? MAX_SEQUENCE_FRAMES : maxSegmentFrames;
  if (!Number.isSafeInteger(requestedFrames) || requestedFrames < 1 || requestedFrames > MAX_SEQUENCE_FRAMES) {
    throw new PlanError("INVALID_PLAN", `maxSegmentFrames must be an integer between 1 and ${MAX_SEQUENCE_FRAMES}`);
  }
  const estFrames = estimatedBytesPerFrame && estimatedBytesPerFrame > 0
    ? Math.max(1, Math.floor(byteLimit / estimatedBytesPerFrame))
    : MAX_SEQUENCE_FRAMES;
  const frameCap = Math.min(MAX_SEQUENCE_FRAMES, maxFramesByPixels, requestedFrames, estFrames);

  const segments = [];
  for (const shot of timeline.shots) {
    for (let cursor = shot.outputStart; cursor < shot.outputEnd; cursor += frameCap) {
      const end = Math.min(shot.outputEnd, cursor + frameCap);
      segments.push({
        segmentIndex: segments.length,
        shotIndex: shot.index,
        sceneId: shot.sceneId,
        globalStart: cursor,
        globalEnd: end,
        frameCount: end - cursor,
        startPtsTicks: String(cursor),
        endPtsTicks: String(end),
        durationTicks: String(end - cursor),
      });
    }
  }
  return { frameCap, maxFramesByPixels, byteLimit, segments };
}

export function splitCapturedSegmentByBytes(frames, byteLimit = MAX_SEQUENCE_BYTES, { allowResplit = true } = {}) {
  let total = 0;
  for (const frame of frames) {
    if (frame.bytes > MAX_FRAME_BYTES) {
      throw new PlanError("FRAME_TOO_LARGE", `Canonical PNG frame exceeds 80 MiB (${frame.bytes} bytes)`);
    }
    total += frame.bytes;
  }
  if (total <= byteLimit) return [frames];
  if (!allowResplit || frames.length <= 1) {
    throw new PlanError("SEQUENCE_TOO_LARGE",
      `Segment encoded bytes (${total}) exceed byte limit (${byteLimit})${allowResplit ? " even for a single frame" : " with --no-resplit"}`,
      { totalBytes: total, byteLimit, frameCount: frames.length });
  }
  const chunks = [];
  let current = [];
  let currentBytes = 0;
  for (const frame of frames) {
    if (frame.bytes > byteLimit) {
      throw new PlanError("SEQUENCE_TOO_LARGE",
        `Single canonical PNG frame (${frame.bytes} bytes) exceeds max segment byte limit (${byteLimit})`,
        { frameBytes: frame.bytes, byteLimit });
    }
    if (current.length && currentBytes + frame.bytes > byteLimit) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(frame);
    currentBytes += frame.bytes;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export function verifySegmentsCoverage(segments, totalOutputFrames) {
  if (!Array.isArray(segments) || !segments.length) {
    throw new PlanError("INCOMPLETE_SEQUENCE", "No segments produced for segmented render");
  }
  const sorted = [...segments].sort((a, b) => a.globalStart - b.globalStart);
  let cursor = 0;
  for (const seg of sorted) {
    if (seg.globalStart !== cursor || seg.globalEnd <= seg.globalStart || seg.frameCount !== seg.globalEnd - seg.globalStart) {
      throw new PlanError("INCOMPLETE_SEQUENCE",
        `Segment coverage gap, duplicate, or overlap at global frame ${cursor} (found [${seg.globalStart}, ${seg.globalEnd}))`,
        { expectedStart: cursor, actualStart: seg.globalStart, actualEnd: seg.globalEnd });
    }
    cursor = seg.globalEnd;
  }
  if (cursor !== totalOutputFrames) {
    throw new PlanError("INCOMPLETE_SEQUENCE",
      `Segments cover ${cursor} frame(s), expected ${totalOutputFrames}`,
      { covered: cursor, expected: totalOutputFrames });
  }
  return sorted;
}

function meanRgb(buffer) {
  let r = 0, g = 0, b = 0;
  const count = buffer.length / 3;
  for (let i = 0; i < buffer.length; i += 3) {
    r += buffer[i];
    g += buffer[i + 1];
    b += buffer[i + 2];
  }
  return [r / count, g / count, b / count];
}

function maeBuffer(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function blendAlpha(sampleRgb, refA, refB) {
  const dx = refB[0] - refA[0];
  const dy = refB[1] - refA[1];
  const dz = refB[2] - refA[2];
  const denom = dx * dx + dy * dy + dz * dz;
  if (denom < 1) return null;
  return ((sampleRgb[0] - refA[0]) * dx + (sampleRgb[1] - refA[1]) * dy + (sampleRgb[2] - refA[2]) * dz) / denom;
}

export function checkCutSamples(samples, cutFrames, { minCutDelta = 12, maxGhostRatio = 0.25, expectedShotColors } = {}) {
  const totalFrames = cutFrames.at(-1);
  if (samples.length !== totalFrames) {
    throw new PlanError("SEQUENCE_CONTINUITY_MISMATCH",
      `Decoded ${samples.length} frame(s) for cut QA, expected ${totalFrames}`,
      { actual: samples.length, expected: totalFrames });
  }
  if (expectedShotColors) {
    for (let s = 0; s < cutFrames.length - 1; s++) {
      const target = expectedShotColors[s];
      for (let f = cutFrames[s]; f < cutFrames[s + 1]; f++) {
        const rgb = meanRgb(samples[f]);
        const dist = Math.max(Math.abs(rgb[0] - target[0]), Math.abs(rgb[1] - target[1]), Math.abs(rgb[2] - target[2]));
        if (dist > 35) {
          throw new PlanError("SEQUENCE_CONTINUITY_MISMATCH",
            `Frame ${f} does not match expected shot ${s} signature (max channel diff ${dist.toFixed(1)})`,
            { frame: f, shot: s, rgb, expected: target });
        }
      }
    }
  }
  const cuts = [];
  for (let k = 1; k < cutFrames.length - 1; k++) {
    const cut = cutFrames[k];
    const shotAStart = cutFrames[k - 1];
    const shotBEnd = cutFrames[k + 1];
    const shotALen = cut - shotAStart;
    const shotBLen = shotBEnd - cut;
    const prevIdx = cut - 1;
    const nextIdx = cut;
    const refAIdx = shotALen >= 3 ? cut - 2 : shotAStart;
    const refBIdx = shotBLen >= 3 ? cut + 1 : shotBEnd - 1;
    const refA = meanRgb(samples[refAIdx]);
    const refB = meanRgb(samples[refBIdx]);
    const prevRgb = meanRgb(samples[prevIdx]);
    const nextRgb = meanRgb(samples[nextIdx]);
    const shotDelta = maeBuffer(samples[refAIdx], samples[refBIdx]);
    const alphaPrev = blendAlpha(prevRgb, refA, refB);
    const alphaNext = blendAlpha(nextRgb, refA, refB);
    let status = "ok";
    if (shotDelta >= minCutDelta && alphaPrev !== null && alphaNext !== null) {
      if (alphaPrev > 1 - maxGhostRatio || alphaNext < maxGhostRatio) {
        status = "continuity-error";
        throw new PlanError("SEQUENCE_CONTINUITY_MISMATCH",
          `Cut ${k} at global frame ${cut} has swapped, duplicated, or shifted boundary frames (alphaPrev=${alphaPrev.toFixed(3)}, alphaNext=${alphaNext.toFixed(3)})`,
          { cutIndex: k, cutFrame: cut, alphaPrev, alphaNext });
      }
      if (alphaPrev > maxGhostRatio || alphaNext < 1 - maxGhostRatio) {
        status = "ghosting";
        throw new PlanError("CROSS_CUT_GHOSTING",
          `Cut ${k} at global frame ${cut} shows cross-cut blending/ghosting (alphaPrev=${alphaPrev.toFixed(3)}, alphaNext=${alphaNext.toFixed(3)})`,
          { cutIndex: k, cutFrame: cut, alphaPrev, alphaNext });
      }
    }
    cuts.push({
      cutIndex: k,
      cutFrame: cut,
      prevFrame: prevIdx,
      nextFrame: nextIdx,
      shotDelta: Number(shotDelta.toFixed(2)),
      alphaPrev: alphaPrev === null ? null : Number(alphaPrev.toFixed(4)),
      alphaNext: alphaNext === null ? null : Number(alphaNext.toFixed(4)),
      status,
    });
  }
  return cuts;
}

export function inspectCutBoundaries(mp4Path, timeline, { sampleSize = 32, minCutDelta = 12, maxGhostRatio = 0.25, expectedShotColors } = {}) {
  const run = spawnSync("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error",
    "-i", mp4Path,
    "-vf", `scale=${sampleSize}:${sampleSize}:flags=area`,
    "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
  ], { maxBuffer: Math.max(64 << 20, timeline.totalOutputFrames * sampleSize * sampleSize * 3 + 1024), windowsHide: true });
  if (run.error || run.status !== 0) {
    throw new PlanError("OUTPUT_UNREADABLE", `Failed to decode frames for cut QA: ${run.stderr?.toString() || run.error?.message}`);
  }
  const frameBytes = sampleSize * sampleSize * 3;
  const count = Math.floor(run.stdout.length / frameBytes);
  const samples = Array.from({ length: count }, (_, i) => run.stdout.subarray(i * frameBytes, (i + 1) * frameBytes));
  return checkCutSamples(samples, timeline.cutFrames, { minCutDelta, maxGhostRatio, expectedShotColors });
}

function runFfmpeg(args, label) {
  const run = spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true,
  });
  if (run.error?.code === "ENOENT") throw new PlanError("TOOL_UNAVAILABLE", "Install FFmpeg with drawtext, libx264, AAC and minterpolate support.");
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new PlanError("FFMPEG_FAILED", `${label} failed: ${run.stderr.trim() || run.signal}`);
  }
}

function silentCapturePlan(plan) {
  const copy = structuredClone(plan);
  delete copy.music;
  delete copy.voiceover;
  delete copy.narrationSync;
  for (const scene of copy.scenes) delete scene.narration;
  return copy;
}

function collectAssetsForReceipt(plan, assetsDir) {
  const entries = [];
  const seen = new Set();
  const add = (relPath, role) => {
    if (!relPath) return;
    const normalized = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(normalized) || normalized.length > 240) return;
    const full = join(assetsDir, normalized);
    if (!existsSync(full)) return;
    seen.add(key);
    entries.push({ id: `asset-${entries.length + 1}`, role, file: { path: normalized, ...blobBytes(readFileSync(full)) } });
  };
  add(plan.logo, "logo");
  for (const scene of plan.scenes) {
    if (scene.image) add(scene.image, "image");
    if (scene.video) add(scene.video, "video");
  }
  for (const seqFile of collectSequenceAssets(plan, assetsDir)) add(seqFile, "sequence");
  return entries.slice(0, 1500);
}

function canonicalizeRawFrames(rawDir, canonicalDir, { frameCount, width, height, backgroundHex = "#000000" }) {
  const rawFiles = listRawPngFrames(rawDir);
  if (rawFiles.length !== frameCount) {
    throw new PlanError("INCOMPLETE_RENDER", `Expected ${frameCount} PNG frame(s), found ${rawFiles.length}`, { expected: frameCount, actual: rawFiles.length });
  }
  mkdirSync(canonicalDir, { recursive: true });
  const backgroundRgb = parseHexRgb(backgroundHex);
  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    const rawBytes = readFileSync(rawFiles[i]);
    const normalized = normalizePngFrame(rawBytes, {
      profile: "png-sequence-rgb/1", width, height, backgroundRgb, label: `frame ${i}`,
    });
    if (normalized.size > MAX_FRAME_BYTES) {
      throw new PlanError("FRAME_TOO_LARGE", `Canonical PNG frame ${i} exceeds 80 MiB (${normalized.size} bytes)`);
    }
    const name = `frame-${String(i).padStart(6, "0")}.png`;
    const file = join(canonicalDir, name);
    writeFileSync(file, normalized.bytes);
    frames.push({ file, bytes: normalized.size, sha256: normalized.sha256 });
  }
  return frames;
}

function dirBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    total += entry.isDirectory() ? dirBytes(full) : statSync(full).size;
  }
  return total;
}

async function publishVerifiedSegment({
  slug, plan, width, height, fps, framesMeta, jobBytes, copyBytes, assets, preflightTools,
  sourceSha256, sourceBytesLength, stageRoot, destDir,
}) {
  const bundleStage = mkdtempSync(join(stageRoot, ".seg-src-"));
  try {
    const framesDir = join(bundleStage, "frames");
    mkdirSync(framesDir, { recursive: true });
    const clockFrames = framesMeta.map((meta, i) => {
      const rel = `frames/frame-${String(i).padStart(6, "0")}.png`;
      copyFileSync(meta.file, join(bundleStage, rel), constants.COPYFILE_FICLONE);
      return {
        index: i,
        pts: String(i),
        duration: "1",
        file: { path: rel, bytes: meta.bytes, sha256: meta.sha256 },
      };
    });
    const receipt = buildRenderResultReceipt({
      slug,
      plan: { ...plan, fps },
      metadata: { width, height, durationInFrames: framesMeta.length },
      profileSpec: renderResultProfiles["png-sequence-rgb/1"],
      backend: "ffmpeg-filtergraph",
      sourceSha256,
      sourceBytesLength,
      jobBytes,
      copyBytes,
      assets,
      preflightTools,
      frames: clockFrames,
      engine: "ffmpeg",
    });
    const receiptBytes = Buffer.from(canonicalJson(receipt), "utf8");
    writeFileSync(join(bundleStage, "render-result.json"), receiptBytes, { flag: "wx" });
    await receiveMotionResult(bundleStage, destDir);
    const verification = JSON.parse(readFileSync(join(destDir, "verification.json"), "utf8"));
    return {
      receiptSha256: sha256Bytes(receiptBytes),
      verificationSha256: sha256File(join(destDir, "verification.json")),
      verdict: verification.verdict,
      totalBytes: framesMeta.reduce((sum, f) => sum + f.bytes, 0),
    };
  } finally {
    rmSync(bundleStage, { recursive: true, force: true });
  }
}

function resolveInterpolatorArgs(interpolator, fpsOut) {
  if (builtinInterpolators.has(interpolator)) {
    return interpolator === "blend"
      ? `minterpolate=fps=${fpsOut}:mi_mode=blend:scd=none`
      : `minterpolate=fps=${fpsOut}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=none`;
  }
  const probe = spawnSync(interpolator, ["--version"], { encoding: "utf8", timeout: 5000, windowsHide: true });
  if (probe.error?.code === "ENOENT") {
    throw new PlanError("TOOL_UNAVAILABLE",
      `Requested interpolator "${interpolator}" is not installed on PATH. Use "mci", "blend", or install the tool explicitly; Studio does not fall back silently.`);
  }
  throw new PlanError("UNSUPPORTED_TOOL",
    `External interpolator "${interpolator}" is not wired into this CLI adapter. Use "mci" or "blend" explicitly.`);
}

function probeMp4TimingAndAudio(mp4Path, timeline, expectedAudio) {
  const probe = decodeProbe(mp4Path, [
    "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,time_base,sample_rate,channels,start_time,duration:frame=media_type,pts",
  ], { width: timeline.width ?? 1920, height: timeline.height ?? 1080, frames: timeline.totalOutputFrames });
  if (!probe?.streams) throw new PlanError("OUTPUT_UNREADABLE", "ffprobe could not inspect segmented MP4 output");
  const video = probe.streams.find(s => s.codec_type === "video");
  const audio = probe.streams.find(s => s.codec_type === "audio");
  const [tbNum, tbDen] = (video?.time_base ?? "1/1").split("/").map(Number);
  const frames = (probe.frames ?? []).filter(f => f.media_type === "video" && f.pts !== undefined);
  let maxPtsErrorFrames = 0;
  for (let i = 0; i < frames.length; i++) {
    const err = Math.abs(Number(frames[i].pts) * tbNum / tbDen * timeline.fpsOutScalar - i);
    if (err > maxPtsErrorFrames) maxPtsErrorFrames = err;
  }
  const audioCheck = expectedAudio
    ? {
        present: Boolean(audio),
        codec: audio?.codec_name ?? null,
        sampleRate: audio ? Number(audio.sample_rate) : null,
        channels: audio?.channels ?? null,
        duration: audio ? Number(audio.duration) : null,
        durationDriftSeconds: audio ? Number((Number(audio.duration) - timeline.durationSeconds).toFixed(4)) : null,
      }
    : { present: Boolean(audio), expected: false };
  if (expectedAudio && (!audio || audio.codec_name !== "aac" || Number(audio.sample_rate) !== 48000 || audio.channels !== 2)) {
    throw new PlanError("OUTPUT_PROFILE_MISMATCH", "Expected 48 kHz stereo AAC audio in segmented output");
  }
  if (expectedAudio && Math.abs(Number(audio.duration) - timeline.durationSeconds) > 0.15) {
    throw new PlanError("INCOMPLETE_RENDER", `Audio duration (${audio.duration}s) drifted from video duration (${timeline.durationSeconds}s)`);
  }
  return {
    duration: Number(probe.format?.duration ?? 0),
    decodedFrames: Number(video?.nb_read_frames ?? 0),
    rFrameRate: video?.r_frame_rate ?? null,
    maxPtsErrorFrames: Number(maxPtsErrorFrames.toFixed(6)),
    audio: audioCheck,
  };
}

function captureNativeSegmentFrames({ plan, copy, assetsDir, width, height, fps, globalStart, frameCount, scratchDir }) {
  const silentPlan = silentCapturePlan({ ...plan, fps });
  const tempMov = join(scratchDir, "seg.mov");
  renderFFmpeg({
    plan: silentPlan, copy, assetsDir, output: tempMov,
    startFrame: globalStart, maxFrames: frameCount,
    profile: editingProfile, allowHighRate: true, resolution: { width, height },
  });
  const rawDir = join(scratchDir, "raw");
  const canonDir = join(scratchDir, "canon");
  mkdirSync(rawDir, { recursive: true });
  runFfmpeg(["-i", tempMov, "-start_number", "0", "-compression_level", "1", "-pred", "none", join(rawDir, "frame_%06d.png")], "segment PNG extraction");
  return canonicalizeRawFrames(rawDir, canonDir, { frameCount, width, height });
}

function renderQaMarkdown(qa) {
  const lines = [
    `# Segmented Render QA (${qa.slug})`,
    "",
    `- Mode: \`${qa.mode}\` | Upscale: \`${qa.upscale}\` | Interpolator: \`${qa.interpolator ?? "none"}\``,
    `- Resolution: \`${qa.width}×${qa.height}\` | FPS: \`${qa.timeline.fpsIn}\` → \`${qa.timeline.fpsOut}\` (${qa.timeline.totalOutputFrames} frames, ${qa.timeline.durationSeconds.toFixed(4)} s)`,
    `- Segments verified: **${qa.segments.length}** (re-splits: ${qa.resplitCount})`,
    `- Decoded frames: ${qa.output.decodedFrames} | Max PTS error: ${qa.output.maxPtsErrorFrames} frames`,
    `- Cut checks: **${qa.cuts.length}** passed`,
    `- Wall time: ${(qa.telemetry.wallMs / 1000).toFixed(2)} s | Disk written: ${(qa.telemetry.diskBytesWritten / 1024 / 1024).toFixed(2)} MiB | Peak RSS: ${(qa.telemetry.peakRssBytes / 1024 / 1024).toFixed(1)} MiB`,
    `- GPU: ${qa.telemetry.gpu}`,
    "",
    "## Unverified",
    ...qa.unverified.map(item => `- ${item}`),
    "",
  ];
  return lines.join("\n");
}

export async function renderSegmentedProject(project, options = {}) {
  if (project.kind !== "prompt") throw new PlanError("INVALID_PLAN", "Choose a prompt project for render-segmented.");
  const startWall = Date.now();
  let peakRss = process.memoryUsage().rss;
  const sampleRss = () => { const rss = process.memoryUsage().rss; if (rss > peakRss) peakRss = rss; };

  const jobBytes = readFileSync(project.file);
  const loaded = loadProject(project, JSON.parse(jobBytes.toString("utf8")));
  const { plan, copy, assetsDir, metadata: sourceMeta } = loaded;
  validateCopy(plan, copy);
  checkLocalAssets(plan, assetsDir);

  const mode = options.mode ?? "native";
  if (!supportedModes.has(mode)) {
    throw new PlanError("UNSUPPORTED_MODE", `Unsupported mode "${mode}". Choose native, fps-convert or interpolate.`);
  }
  const upscale = options.upscale ?? "none";
  if (!supportedUpscales.has(upscale)) {
    throw new PlanError("UNSUPPORTED_PROFILE", `Unsupported upscale "${upscale}". Choose none, lanczos or bicubic.`);
  }
  const interpolator = mode === "interpolate" ? (options.interpolator ?? "mci") : undefined;

  const targetFps = options.fps ?? plan.fps;
  const timeline = planGlobalTimeline(plan, targetFps);
  const width = options.width ?? sourceMeta.width;
  const height = options.height ?? sourceMeta.height;
  validatePlan({ ...plan, fps: timeline.fpsOutNum }, { allowHighRate: timeline.fpsOutDen === 1 && [25, 30, 60].includes(timeline.fpsOutNum), resolution: { width, height } });

  const resolutionChanged = width !== sourceMeta.width || height !== sourceMeta.height;
  if (mode !== "native" && resolutionChanged && upscale === "none") {
    throw new PlanError("UNSUPPORTED_PROFILE",
      `Changing resolution from ${sourceMeta.width}×${sourceMeta.height} to ${width}×${height} in ${mode} mode requires explicit --upscale lanczos or --upscale bicubic.`);
  }
  if (mode === "native" && resolutionChanged && upscale !== "none") {
    throw new PlanError("UNSUPPORTED_PROFILE", "Native mode renders at the target resolution directly; omit --upscale or use fps-convert/interpolate.");
  }

  const budget = planSegments(timeline, {
    width, height,
    maxSegmentFrames: options.maxSegmentFrames,
    maxSegmentBytes: options.maxSegmentBytes,
    estimatedBytesPerFrame: options.estimatedBytesPerFrame,
  });
  const allowResplit = options.allowResplit !== false;

  const actualInterpolatorFilter = mode === "interpolate" ? resolveInterpolatorArgs(interpolator, timeline.fpsOut) : undefined;
  const copyBytes = readFileSync(join(assetsDir, "copy.md"));
  const ffmpegVersion = inspectTool("ffmpeg") ?? "local";
  const ffprobeVersion = inspectTool("ffprobe") ?? "local";
  const preflightTools = { ffmpeg: ffmpegVersion, ffprobe: ffprobeVersion };
  const sourceSha256 = rendererFingerprint();
  const sourceBytesLength = statSync(fileURLToPath(new URL("./render-ffmpeg.mjs", import.meta.url))).size;
  const receiptAssets = collectAssetsForReceipt(plan, assetsDir);

  const outDir = resolve(options.out ?? join("out", project.slug, `segmented-${mode}`));
  if (existsSync(outDir)) {
    throw new PlanError("OUTPUT_EXISTS", `${outDir} already exists. Remove it or choose another --out.`);
  }
  mkdirSync(dirname(outDir), { recursive: true });
  const staging = mkdtempSync(join(dirname(outDir), ".segmented-"));
  const scratch = mkdtempSync(join(dirname(outDir), ".segmented-work-"));
  const segmentsOut = join(staging, "segments");
  const sourceShotsOut = join(staging, "source-shots");
  mkdirSync(segmentsOut, { recursive: true });

  const verifiedSegments = [];
  const sourceReceipts = [];
  let resplitCount = 0;

  try {
    const publishPlannedChunk = async ({ shot, globalStart, framesMeta, capturePlan, captureWidth, captureHeight }) => {
      const chunks = splitCapturedSegmentByBytes(framesMeta, budget.byteLimit, { allowResplit });
      if (chunks.length > 1) resplitCount += chunks.length - 1;
      let cursor = globalStart;
      for (const chunkFrames of chunks) {
        const segIdx = verifiedSegments.length;
        const relDir = `segments/seg-${String(segIdx).padStart(4, "0")}`;
        const destDir = join(staging, relDir);
        const pub = await publishVerifiedSegment({
          slug: `${project.slug}-s${String(segIdx).padStart(4, "0")}`,
          plan: capturePlan,
          width: captureWidth,
          height: captureHeight,
          fps: timeline.fpsOutNum,
          framesMeta: chunkFrames,
          jobBytes,
          copyBytes,
          assets: receiptAssets,
          preflightTools,
          sourceSha256,
          sourceBytesLength,
          stageRoot: scratch,
          destDir,
        });
        verifiedSegments.push({
          segmentIndex: segIdx,
          shotIndex: shot.index,
          sceneId: shot.sceneId,
          globalStart: cursor,
          globalEnd: cursor + chunkFrames.length,
          frameCount: chunkFrames.length,
          startPtsTicks: String(cursor),
          endPtsTicks: String(cursor + chunkFrames.length),
          durationTicks: String(chunkFrames.length),
          totalBytes: pub.totalBytes,
          bundleDir: relDir,
          receiptSha256: pub.receiptSha256,
          verificationSha256: pub.verificationSha256,
          verdict: pub.verdict,
        });
        cursor += chunkFrames.length;
        sampleRss();
      }
    };

    if (mode === "native") {
      const remappedPlan = remapPlanToOutputClock(plan, timeline);
      // Refuse mismatched pinned sequences before rendering any segment.
      collectSequenceAssets(remappedPlan, assetsDir);
      for (const seg of budget.segments) {
        const shot = timeline.shots[seg.shotIndex];
        const segScratch = mkdtempSync(join(scratch, `native-${seg.segmentIndex}-`));
        try {
          const framesMeta = captureNativeSegmentFrames({
            plan: remappedPlan, copy, assetsDir, width, height, fps: timeline.fpsOutNum,
            globalStart: seg.globalStart, frameCount: seg.frameCount, scratchDir: segScratch,
          });
          await publishPlannedChunk({
            shot, globalStart: seg.globalStart, framesMeta,
            capturePlan: remappedPlan, captureWidth: width, captureHeight: height,
          });
        } finally {
          rmSync(segScratch, { recursive: true, force: true });
        }
      }
    } else {
      mkdirSync(sourceShotsOut, { recursive: true });
      for (const shot of timeline.shots) {
        const shotScratch = mkdtempSync(join(scratch, `shot-${shot.index}-`));
        try {
          const srcFrames = captureNativeSegmentFrames({
            plan, copy, assetsDir, width: sourceMeta.width, height: sourceMeta.height, fps: plan.fps,
            globalStart: shot.sourceStart, frameCount: shot.sourceFrames, scratchDir: join(shotScratch, "src"),
          });
          const srcRelDir = `source-shots/shot-${String(shot.index).padStart(4, "0")}`;
          const srcPub = await publishVerifiedSegment({
            slug: `${project.slug}-src-${shot.index}`,
            plan,
            width: sourceMeta.width,
            height: sourceMeta.height,
            fps: plan.fps,
            framesMeta: srcFrames,
            jobBytes,
            copyBytes,
            assets: receiptAssets,
            preflightTools,
            sourceSha256,
            sourceBytesLength,
            stageRoot: shotScratch,
            destDir: join(staging, srcRelDir),
          });
          sourceReceipts.push({
            shotIndex: shot.index,
            sceneId: shot.sceneId,
            sourceStart: shot.sourceStart,
            sourceEnd: shot.sourceEnd,
            fps: timeline.fpsIn,
            width: sourceMeta.width,
            height: sourceMeta.height,
            bundleDir: srcRelDir,
            receiptSha256: srcPub.receiptSha256,
            verificationSha256: srcPub.verificationSha256,
          });

          const verifiedSrcDir = join(staging, srcRelDir, "bundle", "frames");
          const outFramesDir = join(shotScratch, "out-frames");
          let outFramesMeta;

          if (mode === "fps-convert") {
            const rawOutDir = join(shotScratch, "raw-out");
            mkdirSync(rawOutDir, { recursive: true });
            const scaleNeeded = resolutionChanged && upscale !== "none";
            const scaledSrcDir = join(shotScratch, "scaled-src");
            if (scaleNeeded) {
              mkdirSync(scaledSrcDir, { recursive: true });
              runFfmpeg([
                "-framerate", String(plan.fps), "-start_number", "0",
                "-i", join(verifiedSrcDir, "frame-%06d.png"),
                "-vf", `scale=${width}:${height}:flags=${upscale}+accurate_rnd+full_chroma_int`,
                "-compression_level", "1", "-pred", "none",
                "-start_number", "0", join(scaledSrcDir, "frame-%06d.png"),
              ], `upscale shot ${shot.index}`);
            }
            const pickDir = scaleNeeded ? scaledSrcDir : verifiedSrcDir;
            for (let outIdx = 0; outIdx < shot.outputFrames; outIdx++) {
              const globalOut = shot.outputStart + outIdx;
              const srcGlobal = mapOutputFrameToSource(globalOut, timeline.fpsOut, timeline.fpsIn);
              const localSrc = Math.min(shot.sourceFrames - 1, Math.max(0, srcGlobal - shot.sourceStart));
              copyFileSync(
                join(pickDir, `frame-${String(localSrc).padStart(6, "0")}.png`),
                join(rawOutDir, `frame-${String(outIdx).padStart(6, "0")}.png`),
                constants.COPYFILE_FICLONE,
              );
            }
            outFramesMeta = canonicalizeRawFrames(rawOutDir, outFramesDir, { frameCount: shot.outputFrames, width, height });
          } else {
            // Strictly shot-isolated interpolation: clone final frame twice so minterpolate
            // covers the entire [C_k, C_{k+1}) window without seeing neighboring shots.
            const rawOutDir = join(shotScratch, "raw-out");
            mkdirSync(rawOutDir, { recursive: true });
            const [nIn, dIn] = parseRatio(timeline.fpsIn);
            const deltaSeconds = (shot.outputStart / timeline.fpsOutScalar) - (shot.sourceStart * Number(dIn) / Number(nIn));
            const filters = [
              "tpad=stop_mode=clone:stop=2",
              ...(deltaSeconds > 1e-6 ? [`setpts=PTS-${deltaSeconds.toFixed(9)}/TB`] : []),
              actualInterpolatorFilter,
              ...(resolutionChanged ? [`scale=${width}:${height}:flags=${upscale}+accurate_rnd+full_chroma_int`] : []),
            ];
            runFfmpeg([
              "-framerate", String(plan.fps), "-start_number", "0",
              "-i", join(verifiedSrcDir, "frame-%06d.png"),
              "-vf", filters.join(","),
              "-frames:v", String(shot.outputFrames),
              "-compression_level", "1", "-pred", "none",
              "-start_number", "0", join(rawOutDir, "frame-%06d.png"),
            ], `interpolate shot ${shot.index}`);
            outFramesMeta = canonicalizeRawFrames(rawOutDir, outFramesDir, { frameCount: shot.outputFrames, width, height });
          }

          // Partition this shot's output frames into budgeted segments before byte re-split.
          for (let offset = 0; offset < outFramesMeta.length; offset += budget.frameCap) {
            const slice = outFramesMeta.slice(offset, offset + budget.frameCap);
            await publishPlannedChunk({
              shot, globalStart: shot.outputStart + offset, framesMeta: slice,
              capturePlan: { ...plan, fps: timeline.fpsOutNum }, captureWidth: width, captureHeight: height,
            });
          }
        } finally {
          rmSync(shotScratch, { recursive: true, force: true });
        }
      }
    }

    const orderedSegments = verifySegmentsCoverage(verifiedSegments, timeline.totalOutputFrames);

    // Stage contiguous global frame references from the verified bundles only.
    const assembleDir = join(scratch, "assemble");
    mkdirSync(assembleDir, { recursive: true });
    let globalIdx = 0;
    for (const seg of orderedSegments) {
      const bundleFrames = join(staging, seg.bundleDir, "bundle", "frames");
      for (let i = 0; i < seg.frameCount; i++) {
        copyFileSync(
          join(bundleFrames, `frame-${String(i).padStart(6, "0")}.png`),
          join(assembleDir, `frame-${String(globalIdx).padStart(6, "0")}.png`),
          constants.COPYFILE_FICLONE,
        );
        globalIdx++;
      }
    }

    const outputMp4 = join(staging, "output.mp4");
    const args = ["-framerate", timeline.fpsOut, "-start_number", "0", "-i", join(assembleDir, "frame-%06d.png")];
    const tracks = [];
    for (const [role, file] of [["music", plan.music], ["voiceover", plan.voiceover]]) {
      if (!file) continue;
      if (role === "music") args.push("-stream_loop", "-1");
      args.push("-protocol_whitelist", "file,pipe", "-i", resolve(assetsDir, file));
      const gain = role === "music" ? (plan.voiceover ? 0.2 : 0.55) : 1;
      tracks.push(`[${tracks.length + 1}:a:0]aresample=48000,aformat=channel_layouts=stereo,volume=${gain},apad[${role}]`);
    }
    if (tracks.length) {
      const mix = tracks.length === 2 ? "[music][voiceover]amix=inputs=2:normalize=0" : `[${plan.music ? "music" : "voiceover"}]anull`;
      args.push(
        "-filter_complex",
        [...tracks, `${mix},alimiter=limit=0.97:level=0:latency=1,atrim=duration=${timeline.durationSeconds.toFixed(9)}[audio]`].join(";"),
        "-map", "0:v:0", "-map", "[audio]", "-c:a", "aac", "-b:a", "192k",
      );
    } else {
      args.push("-map", "0:v:0", "-an");
    }
    args.push(
      "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-bf", "0",
      "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
      "-video_track_timescale", "90000", "-frames:v", String(timeline.totalOutputFrames),
      "-movflags", "+faststart", outputMp4,
    );
    runFfmpeg(args, "final segmented MP4 assembly");

    verifyVideoExport(outputMp4, { width, height, fps: timeline.fpsOutScalar, durationInFrames: timeline.totalOutputFrames });
    verifyMp4Profile(outputMp4, {
      container: "mp4", codec: "h264", pixelFormat: "yuv420p", audio: tracks.length ? "aac" : "none",
    });
    const outputStats = probeMp4TimingAndAudio(outputMp4, { ...timeline, width, height }, tracks.length > 0);
    const cuts = options.skipCutQa ? [] : inspectCutBoundaries(outputMp4, timeline, { expectedShotColors: options.expectedShotColors });
    sampleRss();

    const outputSha = sha256File(outputMp4);
    const outputBytes = statSync(outputMp4).size;
    const diskBytesWritten = dirBytes(staging);
    const wallMs = Date.now() - startWall;
    const unverified = [
      "Hardware GPU encoding/interpolation not executed on this host.",
      ...(interpolator && !builtinInterpolators.has(interpolator) ? [] : ["External AI frame interpolation models (e.g., RIFE) were not executed."]),
      "Editing target 4K60 qualification is unchanged and not promoted by this command.",
    ];
    const transformKind = mode === "native"
      ? "native-segmented-render"
      : mode === "fps-convert"
        ? (upscale === "none" ? "rational-cadence-convert" : `rational-cadence-convert+upscale-${upscale}`)
        : (upscale === "none" ? `shot-isolated-interpolate-${interpolator}` : `shot-isolated-interpolate-${interpolator}+upscale-${upscale}`);

    const lineage = {
      schema: SEGMENTED_LINEAGE_SCHEMA,
      losslessPacketCopy: false,
      note: "Final MP4 is H.264 encoded from verified render-result/1 segments and is not a lossless png-packet-copy derivation.",
      transformKind,
      mode,
      upscale,
      interpolator: interpolator ?? null,
      sourcePlanSha256: sha256Bytes(jobBytes),
      sourceCopySha256: sha256Bytes(copyBytes),
      sourceReceipts,
      verifiedSegments: orderedSegments,
      resplitCount,
      tools: { node: process.version, ffmpeg: ffmpegVersion, ffprobe: ffprobeVersion },
      output: { path: "output.mp4", bytes: outputBytes, sha256: outputSha, width, height, fps: timeline.fpsOut, frames: timeline.totalOutputFrames },
    };
    const qa = {
      schema: SEGMENTED_QA_SCHEMA,
      slug: project.slug,
      mode,
      upscale,
      interpolator: interpolator ?? null,
      width,
      height,
      timeline,
      segments: orderedSegments,
      resplitCount,
      cuts,
      output: outputStats,
      telemetry: {
        wallMs,
        peakRssBytes: peakRss,
        diskBytesWritten,
        gpu: "unverified (CPU FFmpeg path)",
      },
      unverified,
    };
    writeFileSync(join(staging, "lineage.json"), canonicalJson(lineage));
    writeFileSync(join(staging, "qa-report.json"), canonicalJson(qa));
    writeFileSync(join(staging, "QA.md"), renderQaMarkdown(qa));
    renameSync(staging, outDir);
    return {
      outDir,
      output: join(outDir, "output.mp4"),
      lineagePath: join(outDir, "lineage.json"),
      qaPath: join(outDir, "qa-report.json"),
      qa,
      lineage,
    };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function compareSegmentedModes(project, options = {}) {
  const outRoot = resolve(options.out ?? join("out", project.slug, "segmented-compare"));
  if (existsSync(outRoot)) {
    throw new PlanError("OUTPUT_EXISTS", `${outRoot} already exists. Remove it or choose another --out.`);
  }
  mkdirSync(outRoot, { recursive: true });
  const loaded = loadProject(project);
  const targetWidth = options.width ?? loaded.metadata.width;
  const targetHeight = options.height ?? loaded.metadata.height;
  const targetFps = options.fps ?? 60;
  const runs = {};
  runs.native = await renderSegmentedProject(project, {
    ...options, mode: "native", upscale: "none", width: targetWidth, height: targetHeight, fps: targetFps,
    out: join(outRoot, "native"),
  });
  runs.upscale = await renderSegmentedProject(project, {
    ...options, mode: "fps-convert", upscale: "lanczos", width: targetWidth, height: targetHeight, fps: targetFps,
    out: join(outRoot, "upscale"),
  });
  runs.interpolate = await renderSegmentedProject(project, {
    ...options, mode: "interpolate", interpolator: options.interpolator ?? "mci",
    upscale: (targetWidth !== loaded.metadata.width || targetHeight !== loaded.metadata.height) ? "lanczos" : "none",
    width: targetWidth, height: targetHeight, fps: targetFps,
    out: join(outRoot, "interpolate"),
  });
  const summary = {
    schema: "studio.segmented-comparison/1",
    slug: project.slug,
    target: { width: targetWidth, height: targetHeight, fps: `${targetFps}/1` },
    modes: Object.fromEntries(Object.entries(runs).map(([name, result]) => [name, {
      transformKind: result.lineage.transformKind,
      frames: result.qa.output.decodedFrames,
      cutsPassed: result.qa.cuts.length,
      segments: result.qa.segments.length,
      wallMs: result.qa.telemetry.wallMs,
      diskBytesWritten: result.qa.telemetry.diskBytesWritten,
      outputSha256: result.lineage.output.sha256,
    }])),
  };
  writeFileSync(join(outRoot, "comparison-qa.json"), canonicalJson(summary));
  writeFileSync(join(outRoot, "COMPARISON-QA.md"), [
    `# Segmented Mode Comparison (${project.slug})`,
    "",
    "| Mode | Transform | Frames | Cuts | Segments | Wall (s) | Disk (MiB) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...Object.entries(summary.modes).map(([name, m]) =>
      `| ${name} | \`${m.transformKind}\` | ${m.frames} | ${m.cutsPassed} | ${m.segments} | ${(m.wallMs / 1000).toFixed(2)} | ${(m.diskBytesWritten / 1024 / 1024).toFixed(2)} |`),
    "",
  ].join("\n"));
  return { outRoot, summary };
}
