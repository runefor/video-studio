// GemJam-referenced optional audio-marker pipeline for Video Studio (phases 1-3):
// 1. Exact BigInt rational mapping of source ticks onto a global shot-scoped timeline (audio-markers/1).
// 2. Optional zero-dependency local PCM WAV onset detector with per-event uncertainty & fail-closed gates.
// 3. Before/after preview & MP4 comparison with preserved original audio, PTS/cut QA, and repeat-render determinism.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { withStagedMotionCli } from "./motion-cli.mjs";
import { receiveMotionResult } from "./motion-result.mjs";
import { formatRatio, parseRatio } from "./segmented-render.mjs";

export const AUDIO_MARKERS_SCHEMA = "audio-markers/1";
export const AUDIO_MARKERS_PLAN_SCHEMA = "studio.audio-markers-plan/1";
export const AUDIO_MARKERS_COMPARISON_SCHEMA = "studio.audio-markers-comparison/1";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const NONNEG_INT_RE = /^(?:0|[1-9][0-9]{0,17})$/;
const sha256Bytes = bytes => createHash("sha256").update(bytes).digest("hex");

function assertId(value, label) {
  if (typeof value !== "string" || !ID_RE.test(value)) {
    throw new PlanError("INVALID_MARKER_SPEC", `${label} must match ${ID_RE.source}`);
  }
  return value;
}

function assertNonNegTick(value, label) {
  if (typeof value !== "string" || !NONNEG_INT_RE.test(value)) {
    throw new PlanError("INVALID_MARKER_SPEC", `${label} must be a canonical nonnegative integer string`);
  }
  return BigInt(value);
}

function assertPositiveSafeInt(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new PlanError("INVALID_MARKER_SPEC", `${label} must be a positive safe integer`);
  }
  return value;
}

function assertIntRange(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new PlanError("INVALID_MARKER_SPEC", `${label} must be an integer in [${min}, ${max}]`);
  }
  return value;
}

// Euclidean floor division for b > 0n.
function floorDiv(a, b) {
  return a >= 0n ? a / b : -((-a + b - 1n) / b);
}

// Exact ceiling division for b > 0n: smallest integer q with q >= a / b.
function ceilDiv(a, b) {
  return a >= 0n ? (a + b - 1n) / b : -((-a) / b);
}

function normalizeShots(shots) {
  if (!Array.isArray(shots) || !shots.length) {
    throw new PlanError("INVALID_MARKER_SPEC", "shots must be a non-empty array");
  }
  const seen = new Set();
  const normalized = shots.map((shot, idx) => {
    const id = assertId(shot?.id, `shots[${idx}].id`);
    if (seen.has(id)) throw new PlanError("INVALID_MARKER_SPEC", `Duplicate shot id: ${id}`);
    seen.add(id);
    const startFrame = assertIntRange(shot.startFrame, 0, 1_000_000, `shots[${idx}].startFrame`);
    const endFrame = assertIntRange(shot.endFrame, startFrame + 1, 1_000_001, `shots[${idx}].endFrame`);
    return { id, startFrame, endFrame };
  }).sort((a, b) => a.startFrame - b.startFrame);
  for (let i = 1; i < normalized.length; i++) {
    if (normalized[i].startFrame < normalized[i - 1].endFrame) {
      throw new PlanError("INVALID_MARKER_SPEC", `Overlapping shots: ${normalized[i - 1].id} and ${normalized[i].id}`);
    }
  }
  return normalized;
}

function parseRationalObject(value, label, { allowZero = false } = {}) {
  if (!value || typeof value !== "object") {
    throw new PlanError("INVALID_MARKER_SPEC", `${label} must be { numerator, denominator }`);
  }
  const num = value.numerator;
  const den = value.denominator;
  if (!Number.isSafeInteger(num) || (!allowZero && num <= 0)) {
    throw new PlanError("INVALID_MARKER_SPEC", `${label}.numerator is invalid`);
  }
  assertPositiveSafeInt(den, `${label}.denominator`);
  return { num: BigInt(num), den: BigInt(den), numerator: num, denominator: den };
}

function computeCueFramePosition(tick, trimStart, tb, offset, fpsNum, fpsDen) {
  const delta = tick - trimStart;
  // Exact timeline time = delta * tb.num / tb.den + offset.num / offset.den
  const num = delta * tb.num * offset.den + offset.num * tb.den;
  const den = tb.den * offset.den;
  return {
    timelineTick: delta,
    timeNum: num,
    timeDen: den,
    ownerFrame: floorDiv(num * fpsNum, den * fpsDen),
    candidateFrame: ceilDiv(num * fpsNum, den * fpsDen),
  };
}

// Phase 1: Map source-sample/rational cues onto exact global rational shot timeline.
export function mapAudioMarkersToTimeline(spec, { fps, shots } = {}) {
  if (!spec || typeof spec !== "object") {
    throw new PlanError("INVALID_MARKER_SPEC", "Marker spec must be an object");
  }
  const id = assertId(spec.id, "id");
  const targetFpsRaw = fps ?? spec.fps;
  const [fpsNum, fpsDen] = parseRatio(targetFpsRaw);
  const fpsString = formatRatio(fpsNum, fpsDen);
  const normalizedShots = normalizeShots(shots ?? spec.shots);

  const source = spec.source;
  if (!source || typeof source !== "object") {
    throw new PlanError("INVALID_MARKER_SPEC", "source metadata is required");
  }
  const sourceId = assertId(source.id, "source.id");
  if (typeof source.sha256 !== "string" || !SHA_RE.test(source.sha256.toLowerCase())) {
    throw new PlanError("INVALID_MARKER_SPEC", "source.sha256 must be a 64-char hex digest");
  }
  const sourceSha256 = source.sha256.toLowerCase();
  const tb = parseRationalObject(source.timeBase, "source.timeBase");
  const durationTicks = assertNonNegTick(source.durationTicks, "source.durationTicks");
  const sampleRate = source.sampleRate !== undefined ? assertPositiveSafeInt(source.sampleRate, "source.sampleRate") : undefined;

  const analyzer = spec.analyzer;
  if (!analyzer || typeof analyzer !== "object") {
    throw new PlanError("INVALID_MARKER_SPEC", "analyzer { id, version } is required");
  }
  const analyzerId = assertId(analyzer.id, "analyzer.id");
  const analyzerVersion = assertId(analyzer.version, "analyzer.version");
  const analyzerConfig = analyzer.config && typeof analyzer.config === "object" ? analyzer.config : {};

  const placement = spec.placement ?? { trimStartTicks: "0" };
  const trimStart = assertNonNegTick(placement.trimStartTicks ?? "0", "placement.trimStartTicks");
  if (trimStart > durationTicks) {
    throw new PlanError("INVALID_MARKER_SPEC", "placement.trimStartTicks exceeds source.durationTicks");
  }
  const trimEnd = placement.trimEndTicks !== undefined
    ? assertNonNegTick(placement.trimEndTicks, "placement.trimEndTicks")
    : null;
  if (trimEnd !== null && (trimEnd < trimStart || trimEnd > durationTicks)) {
    throw new PlanError("INVALID_MARKER_SPEC", "placement.trimEndTicks must be in [trimStartTicks, durationTicks]");
  }
  const offset = placement.timelineOffset
    ? parseRationalObject(placement.timelineOffset, "placement.timelineOffset", { allowZero: true })
    : { num: 0n, den: 1n, numerator: 0, denominator: 1 };

  const cues = spec.cues;
  if (!Array.isArray(cues)) {
    throw new PlanError("INVALID_MARKER_SPEC", "cues must be an array");
  }
  const shotMap = new Map(normalizedShots.map(s => [s.id, s]));
  const seenCues = new Set();
  const confirmed = [];
  const trimmedOut = [];
  const unrepresentable = [];
  const negativeControlWithoutTrim = [];
  const seenConfirmedAtFrame = new Set();

  for (const [index, cue] of cues.entries()) {
    const cueId = assertId(cue?.id, `cues[${index}].id`);
    if (seenCues.has(cueId)) throw new PlanError("INVALID_MARKER_SPEC", `Duplicate cue id: ${cueId}`);
    seenCues.add(cueId);
    const tick = assertNonNegTick(cue.tick, `cues[${index}].tick`);
    if (tick > durationTicks) {
      throw new PlanError("INVALID_MARKER_SPEC", `cues[${index}].tick exceeds source.durationTicks`);
    }
    const kind = assertId(cue.kind, `cues[${index}].kind`);
    if (cue.strength !== undefined && (typeof cue.strength !== "number" || !Number.isFinite(cue.strength) || cue.strength < 0 || cue.strength > 1)) {
      throw new PlanError("INVALID_MARKER_SPEC", `cues[${index}].strength must be in [0, 1]`);
    }
    const uncertaintyTicks = cue.uncertaintyTicks !== undefined
      ? assertNonNegTick(cue.uncertaintyTicks, `cues[${index}].uncertaintyTicks`)
      : undefined;
    if (cue.shotId !== undefined && !shotMap.has(cue.shotId)) {
      throw new PlanError("INVALID_MARKER_SPEC", `cues[${index}].shotId references undeclared shot ${cue.shotId}`);
    }

    // Negative control: what frame the cue lands on if trimStartTicks is mistakenly ignored.
    const noTrimPos = computeCueFramePosition(tick, 0n, tb, offset, fpsNum, fpsDen);
    negativeControlWithoutTrim.push({
      id: cueId,
      sourceTick: cue.tick,
      candidateFrameIgnoringTrim: Number(noTrimPos.candidateFrame),
    });

    if (tick < trimStart || (trimEnd !== null && tick >= trimEnd)) {
      trimmedOut.push({ id: cueId, sourceTick: cue.tick, reason: "OUTSIDE_TRIM_WINDOW" });
      continue;
    }

    const pos = computeCueFramePosition(tick, trimStart, tb, offset, fpsNum, fpsDen);
    if (pos.timeNum < 0n) {
      trimmedOut.push({ id: cueId, sourceTick: cue.tick, timelineTick: String(pos.timelineTick), reason: "BEFORE_TIMELINE_START" });
      continue;
    }

    const ownerShot = cue.shotId
      ? shotMap.get(cue.shotId)
      : normalizedShots.find(s => pos.ownerFrame >= BigInt(s.startFrame) && pos.ownerFrame < BigInt(s.endFrame));
    if (!ownerShot) {
      trimmedOut.push({ id: cueId, sourceTick: cue.tick, timelineTick: String(pos.timelineTick), reason: "OUTSIDE_SHOTS" });
      continue;
    }
    if (pos.ownerFrame < BigInt(ownerShot.startFrame) || pos.ownerFrame >= BigInt(ownerShot.endFrame)) {
      unrepresentable.push({
        id: cueId,
        sourceTick: cue.tick,
        timelineTick: String(pos.timelineTick),
        ownerShotId: ownerShot.id,
        ownerFrame: Number(pos.ownerFrame),
        candidateFrame: Number(pos.candidateFrame),
        code: "SHOT_OWNERSHIP_MISMATCH",
      });
      continue;
    }
    // Causal start-frame guard: never leak a Shot A cue into Shot B when ceil pushes past Shot A's end.
    if (pos.candidateFrame >= BigInt(ownerShot.endFrame)) {
      unrepresentable.push({
        id: cueId,
        sourceTick: cue.tick,
        timelineTick: String(pos.timelineTick),
        ownerShotId: ownerShot.id,
        ownerFrame: Number(pos.ownerFrame),
        candidateFrame: Number(pos.candidateFrame),
        code: "SHOT_START_FRAME_UNREPRESENTABLE",
      });
      continue;
    }

    const confirmedFrame = Number(pos.candidateFrame);
    const dedupeKey = `${ownerShot.id}:${confirmedFrame}:${kind}:${cueId}`;
    if (seenConfirmedAtFrame.has(dedupeKey)) continue;
    seenConfirmedAtFrame.add(dedupeKey);
    confirmed.push({
      id: cueId,
      sourceTick: cue.tick,
      timelineTick: String(pos.timelineTick),
      kind,
      shotId: ownerShot.id,
      confirmedFrame,
      ...(cue.strength !== undefined && { strength: cue.strength }),
      ...(uncertaintyTicks !== undefined && { uncertaintyTicks: String(uncertaintyTicks) }),
      ...(typeof cue.label === "string" && cue.label.length > 0 && { label: cue.label }),
    });
  }

  confirmed.sort((a, b) => a.confirmedFrame - b.confirmedFrame || a.id.localeCompare(b.id));
  const totalFrames = normalizedShots.at(-1).endFrame;

  const markersDoc = {
    schema: AUDIO_MARKERS_SCHEMA,
    id,
    // Express confirmed frames directly on the exact rational frame clock so Motion triggers each marker once.
    timeBase: { numerator: Number(fpsDen), denominator: Number(fpsNum) },
    source: {
      id: sourceId,
      sha256: sourceSha256,
      ...(sampleRate !== undefined && { sampleRate }),
      durationTicks: String(totalFrames),
      analyzer: { id: analyzerId, version: analyzerVersion },
    },
    placement: { trimStartTicks: "0" },
    shots: normalizedShots,
    markers: confirmed.map(entry => ({
      id: entry.id,
      tick: String(entry.confirmedFrame),
      kind: entry.kind,
      ...(entry.strength !== undefined && { strength: entry.strength }),
      ...(entry.label !== undefined && { label: entry.label }),
      shotId: entry.shotId,
    })),
  };

  const markersBytes = Buffer.from(JSON.stringify(markersDoc, null, 2) + "\n", "utf8");
  const plan = {
    schema: AUDIO_MARKERS_PLAN_SCHEMA,
    id,
    fps: fpsString,
    source: {
      id: sourceId,
      sha256: sourceSha256,
      timeBase: { numerator: tb.numerator, denominator: tb.denominator },
      durationTicks: String(durationTicks),
      ...(sampleRate !== undefined && { sampleRate }),
      ...(source.origin && { origin: String(source.origin) }),
      ...(source.license && { license: String(source.license) }),
    },
    placement: {
      trimStartTicks: String(trimStart),
      ...(trimEnd !== null && { trimEndTicks: String(trimEnd) }),
      timelineOffset: { numerator: offset.numerator, denominator: offset.denominator },
    },
    analyzer: { id: analyzerId, version: analyzerVersion, config: analyzerConfig },
    shots: normalizedShots,
    confirmed,
    trimmedOut,
    unrepresentable,
    negativeControlWithoutTrim,
    markersSha256: sha256Bytes(markersBytes),
  };
  return { markersDoc, markersBytes, plan };
}

function easeOutExpo(t) {
  return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

// Pure stateless evaluator: identical output regardless of sequential, reverse, or random seek order.
export function evaluateMarkerReactionAtFrame(markersDoc, frame, fps, {
  releaseSeconds = 0.25,
  clampToShot = true,
  kinds,
} = {}) {
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw new PlanError("INVALID_TIMING", `frame must be a nonnegative integer: ${frame}`);
  }
  const [fpsNum, fpsDen] = parseRatio(fps);
  const fpsScalar = Number(fpsNum) / Number(fpsDen);
  const tbNum = BigInt(markersDoc.timeBase.numerator);
  const tbDen = BigInt(markersDoc.timeBase.denominator);
  const trimStart = BigInt(markersDoc.placement?.trimStartTicks ?? "0");
  const activeShot = (markersDoc.shots ?? []).find(s => frame >= s.startFrame && frame < s.endFrame) ?? null;
  const kindFilter = kinds ? new Set(kinds) : null;
  const frameTime = BigInt(frame);
  const triggered = [];
  let envelope = 0;

  for (const marker of markersDoc.markers ?? []) {
    if (kindFilter && !kindFilter.has(marker.kind)) continue;
    if (clampToShot && activeShot && marker.shotId && marker.shotId !== activeShot.id) continue;
    const tick = BigInt(marker.tick) - trimStart;
    if (tick < 0n) continue;
    // Exact half-open frame membership: frame / fps <= tick * tb < (frame + 1) / fps.
    const left = frameTime * fpsDen * tbDen;
    const mid = tick * tbNum * fpsNum;
    const right = (frameTime + 1n) * fpsDen * tbDen;
    if (mid >= left && mid < right) {
      triggered.push(marker);
    }
    if (mid < right) {
      const markerFrame = floorDiv(tick * tbNum * fpsNum, tbDen * fpsDen);
      if (clampToShot && activeShot && markerFrame < BigInt(activeShot.startFrame)) continue;
      const elapsedSeconds = Number(frameTime - markerFrame) / fpsScalar;
      if (elapsedSeconds >= 0 && (releaseSeconds === 0 ? elapsedSeconds === 0 : elapsedSeconds <= releaseSeconds)) {
        const strength = marker.strength ?? 1;
        const decay = releaseSeconds === 0 ? 1 : 1 - easeOutExpo(elapsedSeconds / releaseSeconds);
        const value = strength * decay;
        if (value > envelope) envelope = value;
      }
    }
  }
  const clamped = Math.min(1, Math.max(0, envelope));
  return {
    frame,
    activeShot,
    triggered,
    envelope: clamped,
    cameraZoom: 1 + clamped * 0.08,
    lightExposure: clamped * 0.35,
    colorAccentShift: clamped * 32,
  };
}

export function buildMotionMarkerReactionProject({
  id = "marker-reaction",
  width = 320,
  height = 180,
  fps = "30000/1001",
  frameCount = 62,
  shots,
  markersDoc,
  profile = "png-sequence-rgb/1",
  background = "#101418",
  react = true,
}) {
  const [fpsNum, fpsDen] = parseRatio(fps);
  const markersBytes = Buffer.from(JSON.stringify(markersDoc, null, 2) + "\n", "utf8");
  const markersSha = sha256Bytes(markersBytes);
  const transparent = profile === "png-sequence-rgba/1";
  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${transparent ? "transparent" : background}; }
      #stage { width: 100%; height: 100%; position: relative; display: flex; align-items: center; justify-content: center; }
      #card { width: 62%; height: 58%; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-family: sans-serif; color: #f8fafc; font-weight: 700; font-size: ${Math.max(12, Math.round(height * 0.14))}px; letter-spacing: 0.04em; background: #1e293b; border: 2px solid #334155; transform-origin: center; }
      #badge-a, #badge-b { position: absolute; top: 0; width: 16px; height: 16px; z-index: 10; }
      #badge-a { left: 0; }
      #badge-b { right: 0; }
    </style>
  </head>
  <body>
    <div id="stage">
      <div id="badge-a"></div>
      <div id="badge-b"></div>
      <div id="card"></div>
    </div>
    <script>
      const REACT = ${JSON.stringify(react)};
      const SHOTS = ${JSON.stringify(shots)};
      window.__motionScene = {
        totalFrames: ${frameCount},
        fps: { numerator: ${Number(fpsNum)}, denominator: ${Number(fpsDen)} },
        seekMode: "stateless",
        renderAtFrame(frame, context) {
          const shot = context.markers?.activeShot ?? SHOTS.find(s => frame >= s.startFrame && frame < s.endFrame) ?? null;
          const triggered = REACT ? (context.markers?.triggered ?? []) : [];
          const hitA = triggered.some(m => m.shotId === "shot-a");
          const hitB = triggered.some(m => m.shotId === "shot-b");
          const pulse = triggered.reduce((acc, m) => Math.max(acc, m.strength ?? 1), 0);
          const badgeA = document.getElementById("badge-a");
          const badgeB = document.getElementById("badge-b");
          const card = document.getElementById("card");
          badgeA.style.background = hitA ? "rgb(0, 255, 0)" : "transparent";
          badgeB.style.background = hitB ? "rgb(255, 0, 0)" : "transparent";
          const isB = shot?.id === "shot-b";
          const scale = REACT ? 1 + pulse * 0.1 : 1;
          const r = isB ? Math.round(30 + pulse * 140) : Math.round(24 + pulse * 20);
          const g = isB ? Math.round(41 + pulse * 30) : Math.round(60 + pulse * 120);
          const b = isB ? Math.round(59 + pulse * 40) : Math.round(108 + pulse * 80);
          card.style.background = "rgb(" + r + "," + g + "," + b + ")";
          card.style.borderColor = pulse > 0 ? "#f8fafc" : "#334155";
          card.style.transform = "scale(" + scale.toFixed(4) + ")";
          card.textContent = (shot?.id ?? "timeline").toUpperCase() + " F" + frame;
        }
      };
    </script>
  </body>
</html>
`;
  const htmlBytes = Buffer.from(html, "utf8");
  const htmlSha = sha256Bytes(htmlBytes);
  const manifest = {
    schemaVersion: 2,
    id,
    video: {
      width,
      height,
      fps: { numerator: Number(fpsNum), denominator: Number(fpsDen) },
      frameCount,
    },
    ...(transparent ? {} : { background }),
    assets: [
      { id: "scene", path: "scene.html", mediaType: "text/html", sha256: htmlSha },
      { id: "markers", path: "markers.json", mediaType: "application/json", sha256: markersSha },
    ],
    markers: { assetId: "markers" },
    layers: [{ id: "stage", kind: "html", assetId: "scene" }],
  };
  return { manifest, htmlBytes, markersBytes };
}

function decodeWavMono(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44) {
    throw new PlanError("UNSUPPORTED_AUDIO_FORMAT", "Input is not a valid RIFF/WAVE file");
  }
  const riff = bytes.toString("ascii", 0, 4);
  const wave = bytes.toString("ascii", 8, 12);
  if (riff !== "RIFF" || wave !== "WAVE") {
    throw new PlanError("UNSUPPORTED_AUDIO_FORMAT", "Only uncompressed RIFF/WAVE PCM or IEEE float WAV inputs are supported");
  }
  let pos = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataLength = 0;
  while (pos + 8 <= bytes.length) {
    const tag = bytes.toString("ascii", pos, pos + 4);
    const length = bytes.readUInt32LE(pos + 4);
    const start = pos + 8;
    const end = start + length;
    if (end > bytes.length) {
      throw new PlanError("CORRUPT_AUDIO_DATA", `Truncated WAV chunk "${tag}"`);
    }
    if (tag === "fmt ") {
      if (length < 16) throw new PlanError("CORRUPT_AUDIO_DATA", "WAV fmt chunk is too short");
      audioFormat = bytes.readUInt16LE(start);
      channels = bytes.readUInt16LE(start + 2);
      sampleRate = bytes.readUInt32LE(start + 4);
      bitsPerSample = bytes.readUInt16LE(start + 14);
    } else if (tag === "data") {
      dataStart = start;
      dataLength = length;
    }
    pos = end + (length % 2);
  }
  if (!channels || !sampleRate || dataStart < 0 || dataLength === 0) {
    throw new PlanError("CORRUPT_AUDIO_DATA", "WAV file is missing required fmt or data chunk");
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new PlanError("UNSUPPORTED_AUDIO_FORMAT", `Unsupported WAV audio format code ${audioFormat} (expected PCM 1 or IEEE float 3)`);
  }
  if (
    (audioFormat === 1 && ![8, 16, 24, 32].includes(bitsPerSample)) ||
    (audioFormat === 3 && bitsPerSample !== 32)
  ) {
    throw new PlanError("UNSUPPORTED_AUDIO_FORMAT", `Unsupported WAV bit depth ${bitsPerSample} for format ${audioFormat}`);
  }
  const bytesPerSample = bitsPerSample / 8;
  const frameStride = channels * bytesPerSample;
  const sampleCount = Math.floor(dataLength / frameStride);
  if (sampleCount <= 0) {
    throw new PlanError("CORRUPT_AUDIO_DATA", "WAV data chunk contains zero complete audio frames");
  }
  const mono = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    let sum = 0;
    const base = dataStart + i * frameStride;
    for (let ch = 0; ch < channels; ch++) {
      const off = base + ch * bytesPerSample;
      let val = 0;
      if (audioFormat === 3) val = bytes.readFloatLE(off);
      else if (bitsPerSample === 8) val = (bytes[off] - 128) / 128;
      else if (bitsPerSample === 16) val = bytes.readInt16LE(off) / 32768;
      else if (bitsPerSample === 24) {
        const raw = bytes[off] | (bytes[off + 1] << 8) | (bytes.readInt8(off + 2) << 16);
        val = raw / 8388608;
      } else {
        val = bytes.readInt32LE(off) / 2147483648;
      }
      sum += Number.isFinite(val) ? val : 0;
    }
    mono[i] = sum / channels;
  }
  return { sampleRate, channels, bitsPerSample, audioFormat, samples: mono };
}

// Phase 2: Optional zero-dependency local WAV onset extractor.
// Never falls back to a guessed constant BPM when input is silent, corrupt, or unlicensed.
export function analyzeWavAudioMarkers(wavBytes, {
  id = "wav-onsets",
  sourceId = "licensed-audio",
  audioSource,
  audioLicense,
  threshold = 0.25,
  minGapSeconds = 0.12,
  windowMs = 20,
  hopMs = 10,
} = {}) {
  if (!audioSource?.trim() || !audioLicense?.trim() || audioLicense.trim().toLowerCase() === "unknown") {
    throw new PlanError(
      "UNKNOWN_LICENSE",
      "Confirm audio rights before running onset extraction: pass --audio-source and --audio-license.",
    );
  }
  assertId(id, "id");
  assertId(sourceId, "sourceId");
  if (!Number.isFinite(threshold) || threshold < 0.05 || threshold > 1) {
    throw new PlanError("INVALID_MARKER_SPEC", "threshold must be in [0.05, 1]");
  }
  if (!Number.isFinite(minGapSeconds) || minGapSeconds < 0.02 || minGapSeconds > 10) {
    throw new PlanError("INVALID_MARKER_SPEC", "minGapSeconds must be in [0.02, 10]");
  }

  const buf = Buffer.isBuffer(wavBytes) ? wavBytes : Buffer.from(wavBytes);
  const { sampleRate, samples } = decodeWavMono(buf);
  const windowSize = Math.max(16, Math.round(sampleRate * (windowMs / 1000)));
  const hopSize = Math.max(8, Math.round(sampleRate * (hopMs / 1000)));
  const minGapSamples = Math.round(sampleRate * minGapSeconds);
  if (samples.length < windowSize) {
    throw new PlanError("NO_RELIABLE_ONSETS", "WAV input is shorter than one analysis window");
  }

  const frameCount = Math.floor((samples.length - windowSize) / hopSize) + 1;
  const flux = new Float32Array(frameCount);
  let prevRms = 0;
  let maxFlux = 0;
  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    let energy = 0;
    for (let i = 0; i < windowSize; i++) {
      const s = samples[start + i];
      energy += s * s;
    }
    const rms = Math.sqrt(energy / windowSize);
    const diff = Math.max(0, rms - prevRms);
    flux[f] = diff;
    if (diff > maxFlux) maxFlux = diff;
    prevRms = rms;
  }
  if (maxFlux <= 1e-4) {
    throw new PlanError("NO_RELIABLE_ONSETS", "WAV input contains no detectable energy-flux onsets (silent or flat signal)");
  }

  const cutoff = maxFlux * threshold;
  const cues = [];
  let lastTick = -minGapSamples - 1;
  for (let f = 0; f < frameCount; f++) {
    const val = flux[f];
    if (val < cutoff) continue;
    const left = f > 0 ? flux[f - 1] : 0;
    const right = f + 1 < frameCount ? flux[f + 1] : 0;
    if (val < left || val < right) continue;
    const tick = f * hopSize;
    const strength = Math.min(1, Math.max(1e-6, Number((val / maxFlux).toFixed(6))));
    if (tick - lastTick < minGapSamples) {
      if (cues.length && strength > cues.at(-1).strength) {
        cues[cues.length - 1] = {
          ...cues.at(-1),
          tick: String(tick),
          strength,
        };
        lastTick = tick;
      }
      continue;
    }
    cues.push({
      id: `onset-${cues.length}`,
      tick: String(tick),
      kind: "onset",
      strength,
      uncertaintyTicks: String(hopSize),
    });
    lastTick = tick;
  }
  if (!cues.length) {
    throw new PlanError("NO_RELIABLE_ONSETS", "No onset peaks exceeded the configured threshold");
  }

  const intervals = [];
  for (let i = 1; i < cues.length; i++) {
    intervals.push(Number(BigInt(cues[i].tick) - BigInt(cues[i - 1].tick)));
  }
  let tempoRegime = "single";
  if (intervals.length >= 2) {
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const variance = intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / intervals.length;
    tempoRegime = Math.sqrt(variance) / mean > 0.08 ? "irregular" : "steady";
  }

  return {
    id,
    source: {
      id: sourceId,
      sha256: sha256Bytes(buf),
      timeBase: { numerator: 1, denominator: sampleRate },
      durationTicks: String(samples.length),
      sampleRate,
      origin: audioSource.trim(),
      license: audioLicense.trim(),
    },
    placement: { trimStartTicks: "0" },
    analyzer: {
      id: "studio-wav-energy-flux",
      version: "1.0.0",
      config: { threshold, minGapSeconds, windowMs, hopMs, windowSize, hopSize, tempoRegime },
    },
    cues,
  };
}

function runFfmpegChecked(args, cwd) {
  const run = spawnSync("ffmpeg", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 120_000 });
  if (run.error?.code === "ENOENT") throw new PlanError("TOOL_UNAVAILABLE", "Install FFmpeg and put it on PATH.");
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new PlanError("OUTPUT_UNREADABLE", `FFmpeg failed: ${(run.stderr || "").trim()}`);
  }
  return run.stdout;
}

function probeMediaTiming(mp4Path, { expectedFrames, fpsNum, fpsDen, expectAudio }) {
  const run = spawnSync("ffprobe", [
    "-v", "error", "-count_frames",
    "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,time_base,duration,sample_rate:frame=media_type,pts",
    "-of", "json", mp4Path,
  ], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  if (run.error || run.status !== 0) {
    throw new PlanError("OUTPUT_UNREADABLE", `ffprobe failed on ${mp4Path}`);
  }
  const payload = JSON.parse(run.stdout);
  const video = payload.streams?.find(s => s.codec_type === "video");
  const audio = payload.streams?.find(s => s.codec_type === "audio");
  if (!video || Number(video.nb_read_frames) !== expectedFrames) {
    throw new PlanError("INCOMPLETE_RENDER", `Expected ${expectedFrames} video frames, found ${video?.nb_read_frames}`);
  }
  const [tbNum, tbDen] = video.time_base.split("/").map(Number);
  const fpsScalar = Number(fpsNum) / Number(fpsDen);
  const videoFrames = (payload.frames ?? []).filter(f => f.media_type === "video");
  let maxPtsErrorFrames = 0;
  for (let i = 0; i < videoFrames.length; i++) {
    const err = Math.abs((videoFrames[i].pts * tbNum / tbDen) * fpsScalar - i);
    if (err > maxPtsErrorFrames) maxPtsErrorFrames = err;
  }
  if (maxPtsErrorFrames >= 0.5) {
    throw new PlanError("INCOMPLETE_RENDER", `PTS drift detected (${maxPtsErrorFrames.toFixed(4)} frames)`);
  }
  if (expectAudio && !audio) {
    throw new PlanError("INCOMPLETE_RENDER", "Expected preserved audio stream in output MP4");
  }
  const videoDuration = expectedFrames / fpsScalar;
  const audioDuration = audio?.duration !== undefined ? Number(audio.duration) : null;
  const audioDriftSeconds = audioDuration !== null ? Math.abs(audioDuration - videoDuration) : 0;
  if (expectAudio && audioDriftSeconds > 0.15) {
    throw new PlanError("INCOMPLETE_RENDER", `Audio duration drift exceeded 0.15s (${audioDriftSeconds.toFixed(4)}s)`);
  }
  return {
    decodedFrames: Number(video.nb_read_frames),
    maxPtsErrorFrames: Number(maxPtsErrorFrames.toFixed(6)),
    videoDurationSeconds: Number(videoDuration.toFixed(6)),
    audioPresent: Boolean(audio),
    audioSampleRate: audio?.sample_rate ? Number(audio.sample_rate) : null,
    audioDriftSeconds: Number(audioDriftSeconds.toFixed(6)),
  };
}

function frameHashes(mp4Path) {
  const out = runFfmpegChecked([
    "-nostdin", "-v", "error", "-i", mp4Path,
    "-map", "0:v:0", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "framehash", "-",
  ]);
  return out.split(/\r?\n/).filter(line => line && !line.startsWith("#")).map(line => line.split(",")[5]?.trim());
}

function renderLocalSyntheticSequence({ outDir, width, height, frameCount, shots, markersDoc, fps, react }) {
  mkdirSync(outDir, { recursive: true });
  const totalBytes = width * height * 3;
  for (let frame = 0; frame < frameCount; frame++) {
    const state = evaluateMarkerReactionAtFrame(markersDoc, frame, fps, { releaseSeconds: 0.25, clampToShot: true });
    const shot = state.activeShot ?? shots[0];
    const isB = shot?.id === "shot-b";
    const pulse = react ? state.envelope : 0;
    const baseR = isB ? Math.min(255, Math.round(30 + pulse * 145)) : Math.min(255, Math.round(22 + pulse * 18));
    const baseG = isB ? Math.min(255, Math.round(42 + pulse * 30)) : Math.min(255, Math.round(64 + pulse * 120));
    const baseB = isB ? Math.min(255, Math.round(64 + pulse * 45)) : Math.min(255, Math.round(112 + pulse * 85));
    const buf = Buffer.allocUnsafe(totalBytes);
    const hitA = react && state.triggered.some(m => m.shotId === "shot-a");
    const hitB = react && state.triggered.some(m => m.shotId === "shot-b");
    const margin = Math.max(2, Math.round((isB ? 0.22 : 0.26) * Math.min(width, height) * (1 - pulse * 0.2)));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 3;
        let r = isB ? 18 : 12, g = isB ? 20 : 18, b = isB ? 28 : 26;
        if (y >= margin && y < height - margin && x >= margin && x < width - margin) {
          r = baseR; g = baseG; b = baseB;
        }
        if (y < 10 && x < 12 && hitA) { r = 0; g = 255; b = 0; }
        if (y < 10 && x >= width - 12 && hitB) { r = 255; g = 0; b = 0; }
        buf[idx] = r; buf[idx + 1] = g; buf[idx + 2] = b;
      }
    }
    writeFileSync(join(outDir, `frame-${String(frame).padStart(6, "0")}.raw`), buf);
  }
}

function encodeMp4FromRaw({ framesDir, mp4Path, width, height, fpsString, frameCount, audioPath }) {
  const concat = Buffer.concat(
    Array.from({ length: frameCount }, (_, i) => readFileSync(join(framesDir, `frame-${String(i).padStart(6, "0")}.raw`))),
  );
  const rawFile = join(framesDir, "all.raw");
  writeFileSync(rawFile, concat);
  const args = [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`, "-r", fpsString, "-i", rawFile,
    ...(audioPath ? ["-i", audioPath, "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-shortest"] : ["-an"]),
    "-frames:v", String(frameCount),
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    mp4Path,
  ];
  runFfmpegChecked(args);
}

function encodeMp4FromPngDir({ pngDir, mp4Path, fpsString, frameCount, audioPath }) {
  const args = [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-framerate", fpsString, "-start_number", "0", "-i", join(pngDir, "frame-%06d.png"),
    ...(audioPath ? ["-i", audioPath, "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-shortest"] : ["-an"]),
    "-frames:v", String(frameCount),
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    mp4Path,
  ];
  runFfmpegChecked(args);
}

// Phase 3: Before/after preview & MP4 comparison with preserved audio, PTS/cut QA, and repeat-render check.
export async function compareAudioMarkerRender({
  spec,
  outDir,
  engine = "ffmpeg",
  width = 320,
  height = 180,
  fps,
  audioPath,
  audioSource,
  audioLicense,
  archivePath,
  expectedSha256,
  motionHome,
  browserPath,
}) {
  if (!["ffmpeg", "motion"].includes(engine)) {
    throw new PlanError("UNSUPPORTED_ENGINE", `Unsupported marker comparison engine: ${engine}`);
  }
  if (audioPath && (!audioSource?.trim() || !audioLicense?.trim() || audioLicense.trim().toLowerCase() === "unknown")) {
    throw new PlanError("UNKNOWN_LICENSE", "Pass --audio-source and --audio-license when muxing original audio.");
  }
  const absOut = resolve(outDir);
  if (existsSync(absOut)) {
    throw new PlanError("OUTPUT_EXISTS", `${absOut} already exists. Remove it or choose another --out.`);
  }
  const mapped = mapAudioMarkersToTimeline(spec, { fps: fps ?? spec.fps });
  const [fpsNum, fpsDen] = parseRatio(mapped.plan.fps);
  const fpsString = mapped.plan.fps;
  const frameCount = mapped.plan.shots.at(-1).endFrame;
  const absAudio = audioPath ? resolve(audioPath) : undefined;
  const audioSha256 = absAudio ? sha256Bytes(readFileSync(absAudio)) : null;

  mkdirSync(dirname(absOut), { recursive: true });
  const stage = mkdtempSync(join(dirname(absOut), ".marker-compare-"));
  const work = mkdtempSync(join(dirname(absOut), ".marker-work-"));
  try {
    const beforeMp4 = join(stage, "before.mp4");
    const afterMp4 = join(stage, "after.mp4");
    const afterRepeatMp4 = join(work, "after-repeat.mp4");

    if (engine === "ffmpeg") {
      const bDir = join(work, "before-raw");
      const aDir = join(work, "after-raw");
      const rDir = join(work, "repeat-raw");
      renderLocalSyntheticSequence({ outDir: bDir, width, height, frameCount, shots: mapped.plan.shots, markersDoc: mapped.markersDoc, fps: fpsString, react: false });
      renderLocalSyntheticSequence({ outDir: aDir, width, height, frameCount, shots: mapped.plan.shots, markersDoc: mapped.markersDoc, fps: fpsString, react: true });
      renderLocalSyntheticSequence({ outDir: rDir, width, height, frameCount, shots: mapped.plan.shots, markersDoc: mapped.markersDoc, fps: fpsString, react: true });
      encodeMp4FromRaw({ framesDir: bDir, mp4Path: beforeMp4, width, height, fpsString, frameCount, audioPath: absAudio });
      encodeMp4FromRaw({ framesDir: aDir, mp4Path: afterMp4, width, height, fpsString, frameCount, audioPath: absAudio });
      encodeMp4FromRaw({ framesDir: rDir, mp4Path: afterRepeatMp4, width, height, fpsString, frameCount, audioPath: absAudio });
    } else {
      await withStagedMotionCli(
        { archivePath, expectedSha256, motionHome, browserPath, stageParent: dirname(absOut) },
        async ({ info, run }) => {
          for (const [label, react, targetMp4] of [["before", false, beforeMp4], ["after", true, afterMp4], ["after-repeat", true, afterRepeatMp4]]) {
            const pDir = join(work, `${label}-proj`);
            const rawOut = join(work, `${label}-raw`);
            const rxOut = join(work, `${label}-rx`);
            mkdirSync(pDir, { recursive: true });
            const built = buildMotionMarkerReactionProject({
              id: `${mapped.plan.id}-${label}`,
              width,
              height,
              fps: fpsString,
              frameCount,
              shots: mapped.plan.shots,
              markersDoc: mapped.markersDoc,
              profile: "png-sequence-rgb/1",
              react,
            });
            writeFileSync(join(pDir, "scene.html"), built.htmlBytes);
            writeFileSync(join(pDir, "markers.json"), built.markersBytes);
            writeFileSync(join(pDir, "project.json"), JSON.stringify(built.manifest, null, 2) + "\n");
            run([
              "render-result", join(pDir, "project.json"),
              "--profile", "png-sequence-rgb/1",
              "--output", rawOut,
              "--sdk-archive", info.archive,
              "--sdk-sha256", info.sha256,
            ]);
            await receiveMotionResult(rawOut, rxOut);
            encodeMp4FromPngDir({ pngDir: join(rxOut, "bundle", "frames"), mp4Path: targetMp4, fpsString, frameCount, audioPath: absAudio });
          }
        },
      );
    }

    const sampleFrame = mapped.plan.confirmed[0]?.confirmedFrame ?? Math.floor(frameCount / 2);
    const sampleSeconds = (sampleFrame * Number(fpsDen)) / Number(fpsNum);
    runFfmpegChecked(["-nostdin", "-v", "error", "-y", "-ss", String(sampleSeconds), "-i", beforeMp4, "-frames:v", "1", join(stage, "preview-before.png")]);
    runFfmpegChecked(["-nostdin", "-v", "error", "-y", "-ss", String(sampleSeconds), "-i", afterMp4, "-frames:v", "1", join(stage, "preview-after.png")]);

    const beforeQa = probeMediaTiming(beforeMp4, { expectedFrames: frameCount, fpsNum, fpsDen, expectAudio: Boolean(absAudio) });
    const afterQa = probeMediaTiming(afterMp4, { expectedFrames: frameCount, fpsNum, fpsDen, expectAudio: Boolean(absAudio) });
    const beforeHashes = frameHashes(beforeMp4);
    const afterHashes = frameHashes(afterMp4);
    const repeatHashes = frameHashes(afterRepeatMp4);
    const repeatRenderIdentical = afterHashes.length === repeatHashes.length && afterHashes.every((h, i) => h === repeatHashes[i]);
    if (!repeatRenderIdentical) {
      throw new PlanError("NON_DETERMINISTIC_RENDER", "Repeat render of marker-reactive scene produced different frame hashes");
    }
    const changedFrames = beforeHashes.reduce((count, h, i) => count + (h !== afterHashes[i] ? 1 : 0), 0);

    writeFileSync(join(stage, "markers.json"), mapped.markersBytes);
    writeFileSync(join(stage, "markers-plan.json"), JSON.stringify(mapped.plan, null, 2) + "\n");
    if (absAudio) copyFileSync(absAudio, join(stage, "source-audio.wav"));

    const report = {
      schema: AUDIO_MARKERS_COMPARISON_SCHEMA,
      engine,
      fps: fpsString,
      frameCount,
      width,
      height,
      sampleFrame,
      changedFrames,
      repeatRenderIdentical,
      markersSha256: mapped.plan.markersSha256,
      confirmedCount: mapped.plan.confirmed.length,
      unrepresentableCount: mapped.plan.unrepresentable.length,
      audio: absAudio ? { sha256: audioSha256, origin: audioSource.trim(), license: audioLicense.trim(), preserved: true } : null,
      before: { file: "before.mp4", sha256: sha256Bytes(readFileSync(beforeMp4)), qa: beforeQa },
      after: { file: "after.mp4", sha256: sha256Bytes(readFileSync(afterMp4)), qa: afterQa },
    };
    writeFileSync(join(stage, "comparison.json"), JSON.stringify(report, null, 2) + "\n");
    writeFileSync(join(stage, "comparison.html"), `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Audio Marker Comparison</title>
  <style>body{font-family:sans-serif;background:#0f172a;color:#f8fafc;margin:24px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}video,img{width:100%;border:1px solid #334155;border-radius:8px}</style></head>
  <body>
    <h1>Audio Marker Before / After (${fpsString}, ${frameCount} frames)</h1>
    <p>Changed frames: ${changedFrames} · Repeat render identical: ${repeatRenderIdentical}</p>
    <div class="grid">
      <div><h2>Before</h2><video controls src="before.mp4"></video><img alt="Before frame ${sampleFrame}" src="preview-before.png"></div>
      <div><h2>After</h2><video controls src="after.mp4"></video><img alt="After frame ${sampleFrame}" src="preview-after.png"></div>
    </div>
  </body>
</html>
`);
    renameSync(stage, absOut);
    return { outDir: absOut, report };
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
