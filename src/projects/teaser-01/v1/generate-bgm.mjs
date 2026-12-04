import fs from "node:fs";
import { Buffer as NodeBuffer } from "node:buffer";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_RATE = 44100;
const DURATION_SEC = 20.0;
const NUM_CHANNELS = 2;
const TOTAL_SAMPLES = Math.floor(SAMPLE_RATE * DURATION_SEC);

const OUTPUT_PATH = path.resolve(
  __dirname,
  "../../../../public/teaser-01/audio/teaser-bgm-action.wav"
);

// Deterministic PRNG so audio texture is 100% reproducible
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function softClip(x) {
  return Math.tanh(x * 1.15) / Math.tanh(1.15);
}

const left = new Float64Array(TOTAL_SAMPLES);
const right = new Float64Array(TOTAL_SAMPLES);
const rng = createRng(20261129);

// Simple one-pole lowpass state for filtered atmospheric air noise
let lpL = 0;
let lpR = 0;
let riserPhase = 0;
let boomPhase = 0;

for (let i = 0; i < TOTAL_SAMPLES; i++) {
  const t = i / SAMPLE_RATE;

  // Filtered breath noise (subtle cinema atmosphere)
  const nL = rng();
  const nR = rng();
  lpL = lpL * 0.985 + nL * 0.015;
  lpR = lpR * 0.985 + nR * 0.015;

  let sampleL = 0;
  let sampleR = 0;

  // Action-trailer pulse. A restrained, deterministic kick grid gives the
  // score forward motion while leaving the dialogue/title frequencies clear.
  const beat = (t - 0.25) % 0.5;
  const kick = beat >= 0 ? Math.exp(-beat * 28) * Math.sin(2 * Math.PI * (48 + 18 * Math.exp(-beat * 14)) * beat) : 0;
  const lowImpact = beat >= 0 ? Math.exp(-beat * 18) * 0.22 : 0;
  const pulseWindow = t < 14.3 ? 1 : 0;
  sampleL += (kick * 0.28 + lowImpact * 1.35) * pulseWindow;
  sampleR += (kick * 0.28 + lowImpact * 1.35) * pulseWindow;
  const hat = beat >= 0 ? Math.exp(-beat * 62) * rng() * 0.08 : 0;
  sampleL += hat * pulseWindow;
  sampleR += hat * pulseWindow;

  // ------------------------------------------------------------
  // 1. Cut 1 (0.00s - 4.50s): Deep obsidian sub-bass drone
  // ------------------------------------------------------------
  if (t < 4.6) {
    const envIn = smoothstep(0.05, 1.8, t);
    const envOut = 1 - smoothstep(4.2, 4.6, t);
    const env = envIn * envOut;

    const sub =
      Math.sin(2 * Math.PI * 45 * t) * 0.42 +
      Math.sin(2 * Math.PI * 90 * t + 0.3) * 0.14 +
      Math.sin(2 * Math.PI * 135 * t) * 0.04;

    // Gentle stereo breath
    const airL = lpL * 0.45 * smoothstep(1.2, 4.0, t);
    const airR = lpR * 0.45 * smoothstep(1.2, 4.0, t);

    sampleL += (sub + airL) * env * 0.65;
    sampleR += (sub + airR) * env * 0.65;
  }

  // ------------------------------------------------------------
  // 2. Cut 2 (4.50s - 9.50s): Vertical ascending shimmer & pulse
  // ------------------------------------------------------------
  if (t >= 4.35 && t < 9.6) {
    const envIn = smoothstep(4.35, 5.1, t);
    const envOut = 1 - smoothstep(9.2, 9.6, t);
    const rise = smoothstep(4.5, 9.5, t);
    const env = envIn * envOut;

    // Warm D-minor/open-fifth cinema brass/pad harmonics (D2, A2, D3, A3, E4)
    const bass =
      Math.sin(2 * Math.PI * 55 * t) * 0.34 +
      Math.sin(2 * Math.PI * 110 * t) * 0.16;

    const padL =
      Math.sin(2 * Math.PI * 146.83 * t) * 0.12 +
      Math.sin(2 * Math.PI * 220.0 * t + 0.2) * (0.08 + 0.12 * rise) +
      Math.sin(2 * Math.PI * 329.63 * t + 0.7) * (0.02 + 0.1 * rise);

    const padR =
      Math.sin(2 * Math.PI * 147.2 * t + 0.5) * 0.12 +
      Math.sin(2 * Math.PI * 220.4 * t + 1.1) * (0.08 + 0.12 * rise) +
      Math.sin(2 * Math.PI * 330.1 * t + 1.4) * (0.02 + 0.1 * rise);

    // Subtle heartbeat pulse every 1.25s
    const beatT = (t - 4.5) % 1.25;
    const pulse = beatT >= 0 ? Math.exp(-beatT * 7.5) * Math.sin(2 * Math.PI * 48 * beatT) * 0.28 : 0;

    sampleL += (bass + padL + pulse + lpL * 0.5 * rise) * env * 0.68;
    sampleR += (bass + padR + pulse + lpR * 0.5 * rise) * env * 0.68;

    // Short brass-like fifth stabs accent the ascent without becoming a melody.
    const stabT = (t - 4.5) % 1.0;
    const stab = stabT >= 0 ? Math.exp(-stabT * 9) * (0.17 + 0.15 * rise) : 0;
    sampleL += (Math.sin(2 * Math.PI * 146.83 * t) + Math.sin(2 * Math.PI * 220 * t)) * stab;
    sampleR += (Math.sin(2 * Math.PI * 147.15 * t + 0.3) + Math.sin(2 * Math.PI * 220.4 * t + 0.2)) * stab;
  }

  // ------------------------------------------------------------
  // 3. Cut 3 (9.50s - 14.35s): Eclipse tension riser & swell
  // ------------------------------------------------------------
  if (t >= 9.4 && t < 14.35) {
    const progress = clamp((t - 9.5) / (14.35 - 9.5), 0, 1);
    const envIn = smoothstep(9.4, 9.8, t);
    const cliff = 1 - smoothstep(14.32, 14.35, t);
    const swell = Math.pow(progress, 1.55);

    // Rising pitch tension sweep (73Hz -> 293Hz)
    const riserFreq = 73.42 * Math.pow(4.0, progress);
    riserPhase += (2 * Math.PI * riserFreq) / SAMPLE_RATE;

    const tensionOsc =
      Math.sin(riserPhase) * 0.24 +
      Math.sin(riserPhase * 1.5 + 0.4) * 0.14 +
      Math.sin(riserPhase * 2.0) * 0.08 * swell;

    const subSwell =
      Math.sin(2 * Math.PI * 42 * t) * (0.28 + 0.36 * swell) +
      Math.sin(2 * Math.PI * 84 * t) * (0.12 + 0.18 * swell);

    // High-energy airy whoosh right before cutoff
    const whoosh = Math.pow(progress, 3.2) * 0.9;

    sampleL += (subSwell + tensionOsc * (0.4 + 0.6 * swell) + lpL * whoosh) * envIn * cliff * 0.72;
    sampleR += (subSwell + tensionOsc * (0.4 + 0.6 * swell) + lpR * whoosh) * envIn * cliff * 0.72;
  }

  // ------------------------------------------------------------
  // 4. Silence Drop (14.35s - 14.93s): EXACT ZERO SILENCE
  // ------------------------------------------------------------
  if (t >= 14.35 && t < 14.93) {
    left[i] = 0;
    right[i] = 0;
    continue;
  }

  // ------------------------------------------------------------
  // 5. Cut 4A (14.93s - 16.50s): Ethereal whisper under sub-copy
  // ------------------------------------------------------------
  if (t >= 14.93 && t < 16.5) {
    const envIn = smoothstep(14.93, 15.35, t);
    const envOut = 1 - smoothstep(16.38, 16.5, t);
    const env = envIn * envOut;

    const shimmerL =
      Math.sin(2 * Math.PI * 293.66 * t) * 0.08 +
      Math.sin(2 * Math.PI * 440.0 * t + 0.6) * 0.05;
    const shimmerR =
      Math.sin(2 * Math.PI * 294.2 * t + 0.8) * 0.08 +
      Math.sin(2 * Math.PI * 440.7 * t + 1.3) * 0.05;

    sampleL += (shimmerL + lpL * 0.25) * env * 0.55;
    sampleR += (shimmerR + lpR * 0.25) * env * 0.55;
  }

  // ------------------------------------------------------------
  // 6. Cut 4B (16.50s - 20.00s): Theatrical Cinema Boom + Gold Tail
  // ------------------------------------------------------------
  if (t >= 16.5) {
    const bt = t - 16.5;

    // Pitch drop transient 118Hz -> 31Hz
    const boomFreq = 31 + 87 * Math.exp(-bt * 11.5);
    boomPhase += (2 * Math.PI * boomFreq) / SAMPLE_RATE;

    const punchEnv = Math.exp(-bt * 1.45);
    const subTailEnv = Math.exp(-bt * 0.65);
    const impactClick = Math.exp(-bt * 45.0) * (nL + nR) * 0.14;

    const boomCore =
      softClip(Math.sin(boomPhase) * 1.35) * punchEnv * 0.72 +
      Math.sin(2 * Math.PI * 36.71 * bt) * subTailEnv * 0.34 +
      impactClick;

    // Majestic open-fifth resonant brass/pad tail (D2, A2, D3, A3)
    const chordEnv = smoothstep(0.03, 0.35, bt) * (1 - smoothstep(2.2, 3.5, bt));
    const chordL =
      Math.sin(2 * Math.PI * 73.42 * bt) * 0.18 +
      Math.sin(2 * Math.PI * 110.0 * bt + 0.3) * 0.14 +
      Math.sin(2 * Math.PI * 146.83 * bt + 0.7) * 0.11 +
      Math.sin(2 * Math.PI * 220.0 * bt + 1.1) * 0.07;

    const chordR =
      Math.sin(2 * Math.PI * 73.55 * bt + 0.2) * 0.18 +
      Math.sin(2 * Math.PI * 110.25 * bt + 0.9) * 0.14 +
      Math.sin(2 * Math.PI * 147.15 * bt + 1.4) * 0.11 +
      Math.sin(2 * Math.PI * 220.4 * bt + 1.9) * 0.07;

    const airTail = lpL * Math.exp(-bt * 1.1) * 0.55;

    sampleL += boomCore + chordL * chordEnv + airTail;
    sampleR += boomCore + chordR * chordEnv + airTail;
  }

  left[i] = sampleL;
  right[i] = sampleR;
}

// Peak normalize to -1.5 dBFS (0.84) with zero clipping
let maxPeak = 0;
for (let i = 0; i < TOTAL_SAMPLES; i++) {
  const aL = Math.abs(left[i]);
  const aR = Math.abs(right[i]);
  if (aL > maxPeak) maxPeak = aL;
  if (aR > maxPeak) maxPeak = aR;
}

const gain = maxPeak > 0 ? 0.84 / maxPeak : 1;

// Encode 16-bit stereo PCM WAV
const dataByteLength = TOTAL_SAMPLES * NUM_CHANNELS * 2;
const buffer = NodeBuffer.alloc(44 + dataByteLength);

buffer.write("RIFF", 0);
buffer.writeUInt32LE(36 + dataByteLength, 4);
buffer.write("WAVE", 8);
buffer.write("fmt ", 12);
buffer.writeUInt32LE(16, 16); // PCM chunk size
buffer.writeUInt16LE(1, 20); // PCM format
buffer.writeUInt16LE(NUM_CHANNELS, 22);
buffer.writeUInt32LE(SAMPLE_RATE, 24);
buffer.writeUInt32LE(SAMPLE_RATE * NUM_CHANNELS * 2, 28);
buffer.writeUInt16LE(NUM_CHANNELS * 2, 32);
buffer.writeUInt16LE(16, 34);
buffer.write("data", 36);
buffer.writeUInt32LE(dataByteLength, 40);

let offset = 44;
for (let i = 0; i < TOTAL_SAMPLES; i++) {
  const sL = clamp(left[i] * gain, -1, 1);
  const sR = clamp(right[i] * gain, -1, 1);
  buffer.writeInt16LE(Math.round(sL * 32767), offset);
  buffer.writeInt16LE(Math.round(sR * 32767), offset + 2);
  offset += 4;
}

fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
fs.writeFileSync(OUTPUT_PATH, buffer);
globalThis.console.log(
  `Generated ${OUTPUT_PATH} (${(buffer.length / (1024 * 1024)).toFixed(2)} MB, peak norm gain=${gain.toFixed(3)})`
);
