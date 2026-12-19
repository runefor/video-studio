// Decoded-frame checks shared by the regression tests and the benchmark. Frames are
// compared after decoding to a small fixed RGB raster, never as encoded bytes.
import { spawnSync } from "node:child_process";

export const sampleSize = 64;
// Mean absolute RGB difference (8-bit code values) allowed between two renders of the
// same fixture on the same machine and backend. Seeks within one file must match exactly.
export const rerenderTolerance = {
  "ffmpeg-filtergraph": 0.5,
  "chromium-dom": 1.5,
  "hero3d-webgl2": 2,
  "hero3d-webgl2-motion": 2,
};

function ffmpeg(args) {
  const run = spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", ...args], {maxBuffer: 1 << 28, windowsHide: true});
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`FFmpeg failed: ${run.stderr.toString().trim() || run.signal}`);
  return run.stdout;
}

const rate = fps => typeof fps === "number" ? fps : Number(fps.split("/")[0]) / Number(fps.split("/")[1] ?? 1);

export function decodeFrames(file, {size = sampleSize, seconds} = {}) {
  const seek = seconds === undefined ? [] : ["-ss", seconds.toFixed(6)];
  const data = ffmpeg([...seek, "-i", file, ...(seek.length ? ["-frames:v", "1"] : []),
    "-vf", `scale=${size}:${size}:flags=area`, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
  const bytes = size * size * 3;
  if (!data.length || data.length % bytes) throw new Error(`Decoded ${data.length} bytes, not whole ${size}×${size} frames`);
  return Array.from({length: data.length / bytes}, (_, i) => data.subarray(i * bytes, (i + 1) * bytes));
}

// Input seeking discards frames before the requested time, so seek half a frame early.
export const seekFrame = (file, index, fps, size) => decodeFrames(file, {size, seconds: Math.max(0, (index - 0.5) / rate(fps))})[0];

// Decoded 8-bit frames cannot hold NaN; NaN shading arrives as black or flat output,
// and statistics that are not finite mean the frame itself is missing.
export function frameIssue(frame, {black = 24, flat = 2} = {}) {
  let sum = 0, squares = 0;
  const pixels = frame.length / 3;
  for (let i = 0; i < frame.length; i += 3) {
    const luma = 0.2126 * frame[i] + 0.7152 * frame[i + 1] + 0.0722 * frame[i + 2];
    sum += luma;
    squares += luma * luma;
  }
  const mean = sum / pixels;
  const deviation = Math.sqrt(Math.max(0, squares / pixels - mean * mean));
  if (!Number.isFinite(mean) || !Number.isFinite(deviation)) return "non-finite";
  if (deviation < flat) return mean < black ? "black" : "blank";
}

export function meanAbsoluteError(a, b) {
  if (a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// First/middle/last content and repeated, shuffled seeks against sequential decoding.
export function inspectVideo(file, fps, frames = decodeFrames(file)) {
  const last = frames.length - 1;
  const middle = Math.floor(last / 2);
  const issues = Object.entries({first: 0, middle, last}).flatMap(([position, index]) => {
    const issue = frameIssue(frames[index]);
    return issue ? [{position, index, issue}] : [];
  });
  const order = [middle, 0, last, Math.min(1, last), middle, last, 0];
  const seekError = Math.max(...order.map(index => meanAbsoluteError(seekFrame(file, index, fps), frames[index])));
  return {frames: frames.length, issues, seekError, motion: meanAbsoluteError(frames[0], frames[last])};
}

// One PNG of evenly spaced frames, first and last included, for human review.
export function contactSheet(file, output, frameCount, {count = 8, columns = 4, width = 270} = {}) {
  const length = Math.min(count, frameCount);
  const picks = Array.from({length}, (_, i) => Math.round(i * (frameCount - 1) / Math.max(1, length - 1)));
  const cols = Math.min(columns, picks.length);
  const select = picks.map(index => `eq(n\\,${index})`).join("+");
  ffmpeg(["-y", "-i", file, "-vf", `select=${select},scale=${width}:-2,tile=${cols}x${Math.ceil(picks.length / cols)}`,
    "-frames:v", "1", "-update", "1", output]);
  return picks;
}
