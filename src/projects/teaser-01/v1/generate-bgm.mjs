import { Buffer } from "node:buffer";
import fs from "node:fs";
import { fileURLToPath, URL } from "node:url";

const rate = 44100;
const samples = new Float64Array(20 * rate * 2); // Interleaved stereo
const output = new URL("../../../../public/teaser-01/audio/teaser-bgm-action.wav", import.meta.url);
const tau = 2 * Math.PI;
const tone = (time, hz, phase = 0) => Math.sin(tau * hz * time + phase);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function smooth(start, end, t) {
  const u = clamp01((t - start) / (end - start));
  return u * u * (3 - 2 * u);
}
function envelope(t, start, attackEnd, releaseStart, end) {
  return smooth(start, attackEnd, t) * (1 - smooth(releaseStart, end, t));
}

let seed = 20261129;
function noise() {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 4294967296 * 2 - 1;
}

let airL = 0, airR = 0, riserPhase = 0, boomPhase = 0;
let peak = 0;
for (let i = 0; i < samples.length; i += 2) {
  const t = i / (2 * rate);
  const noiseL = noise(), noiseR = noise();
  airL = airL * 0.985 + noiseL * 0.015;
  airR = airR * 0.985 + noiseR * 0.015;

  // Advance the seeded hi-hat even after the pulse grid cuts to silence.
  const beat = (t - 0.25) % 0.5;
  let pulse = 0;
  if (beat >= 0) {
    const kick = Math.exp(-beat * 28) * tone(beat, 48 + 18 * Math.exp(-beat * 14));
    const impact = Math.exp(-beat * 18) * 0.22;
    const hat = Math.exp(-beat * 62) * noise() * 0.08;
    if (t < 14.3) pulse = kick * 0.28 + impact * 1.35 + hat;
  }
  let left = pulse, right = pulse;

  // Low drone. Adjacent cuts overlap at their envelope boundaries.
  if (t < 4.6) {
    const env = envelope(t, 0.05, 1.8, 4.2, 4.6);
    const sub = tone(t, 45) * 0.42 + tone(t, 90, 0.3) * 0.14 + tone(t, 135) * 0.04;
    const breath = smooth(1.2, 4, t);
    left += (sub + airL * 0.45 * breath) * env * 0.65;
    right += (sub + airR * 0.45 * breath) * env * 0.65;
  }

  // Ascending brass pad with detuned stereo fifths and a 1.25s heartbeat.
  if (t >= 4.35 && t < 9.6) {
    const env = envelope(t, 4.35, 5.1, 9.2, 9.6);
    const rise = smooth(4.5, 9.5, t);
    const bass = tone(t, 55) * 0.34 + tone(t, 110) * 0.16;
    const fifth = 0.08 + 0.12 * rise, overtone = 0.02 + 0.1 * rise;
    const padL = tone(t, 146.83) * 0.12 + tone(t, 220, 0.2) * fifth + tone(t, 329.63, 0.7) * overtone;
    const padR = tone(t, 147.2, 0.5) * 0.12 + tone(t, 220.4, 1.1) * fifth + tone(t, 330.1, 1.4) * overtone;
    const beatT = (t - 4.5) % 1.25;
    const heart = beatT >= 0 ? Math.exp(-beatT * 7.5) * tone(beatT, 48) * 0.28 : 0;
    left += (bass + padL + heart + airL * 0.5 * rise) * env * 0.68;
    right += (bass + padR + heart + airR * 0.5 * rise) * env * 0.68;

    const stabT = (t - 4.5) % 1;
    const stab = stabT >= 0 ? Math.exp(-stabT * 9) * (0.17 + 0.15 * rise) : 0;
    left += (tone(t, 146.83) + tone(t, 220)) * stab;
    right += (tone(t, 147.15, 0.3) + tone(t, 220.4, 0.2)) * stab;
  }

  // Eclipse riser. The following 14.35–14.93s drop has no active voices.
  if (t >= 9.4 && t < 14.35) {
    const progress = clamp01((t - 9.5) / (14.35 - 9.5));
    const swell = progress ** 1.55;
    const attack = smooth(9.4, 9.8, t), cliff = 1 - smooth(14.32, 14.35, t);
    riserPhase += tau * (73.42 * 4 ** progress) / rate;
    const tension = Math.sin(riserPhase) * 0.24 + Math.sin(riserPhase * 1.5 + 0.4) * 0.14
      + Math.sin(riserPhase * 2) * 0.08 * swell;
    const sub = tone(t, 42) * (0.28 + 0.36 * swell) + tone(t, 84) * (0.12 + 0.18 * swell);
    const bed = sub + tension * (0.4 + 0.6 * swell);
    const whoosh = progress ** 3.2 * 0.9;
    left += (bed + airL * whoosh) * attack * cliff * 0.72;
    right += (bed + airR * whoosh) * attack * cliff * 0.72;
  }

  if (t >= 14.93 && t < 16.5) {
    const env = envelope(t, 14.93, 15.35, 16.38, 16.5);
    const shimmerL = tone(t, 293.66) * 0.08 + tone(t, 440, 0.6) * 0.05;
    const shimmerR = tone(t, 294.2, 0.8) * 0.08 + tone(t, 440.7, 1.3) * 0.05;
    left += (shimmerL + airL * 0.25) * env * 0.55;
    right += (shimmerR + airR * 0.25) * env * 0.55;
  }

  // Title impact with a 118 → 31 Hz pitch drop and open-fifth brass tail.
  if (t >= 16.5) {
    const bt = t - 16.5;
    boomPhase += tau * (31 + 87 * Math.exp(-bt * 11.5)) / rate;
    const punch = Math.tanh((Math.sin(boomPhase) * 1.35) * 1.15) / Math.tanh(1.15);
    const click = Math.exp(-bt * 45) * (noiseL + noiseR) * 0.14;
    const boom = punch * Math.exp(-bt * 1.45) * 0.72 + tone(bt, 36.71) * Math.exp(-bt * 0.65) * 0.34 + click;
    const chordEnv = envelope(bt, 0.03, 0.35, 2.2, 3.5);
    const chordL = tone(bt, 73.42) * 0.18 + tone(bt, 110, 0.3) * 0.14
      + tone(bt, 146.83, 0.7) * 0.11 + tone(bt, 220, 1.1) * 0.07;
    const chordR = tone(bt, 73.55, 0.2) * 0.18 + tone(bt, 110.25, 0.9) * 0.14
      + tone(bt, 147.15, 1.4) * 0.11 + tone(bt, 220.4, 1.9) * 0.07;
    const tail = airL * Math.exp(-bt * 1.1) * 0.55;
    left += boom + chordL * chordEnv + tail;
    right += boom + chordR * chordEnv + tail;
  }
  samples[i] = left;
  samples[i + 1] = right;
  peak = Math.max(peak, Math.abs(left), Math.abs(right));
}

// RIFF/WAVE header, stereo signed 16-bit little-endian PCM at 44.1 kHz.
const dataBytes = samples.length * 2;
const buffer = Buffer.alloc(44 + dataBytes);
buffer.write("RIFF", 0);
buffer.writeUInt32LE(36 + dataBytes, 4);
buffer.write("WAVEfmt ", 8);
buffer.writeUInt32LE(16, 16);
buffer.writeUInt16LE(1, 20);
buffer.writeUInt16LE(2, 22);
buffer.writeUInt32LE(rate, 24);
buffer.writeUInt32LE(rate * 4, 28);
buffer.writeUInt16LE(4, 32);
buffer.writeUInt16LE(16, 34);
buffer.write("data", 36);
buffer.writeUInt32LE(dataBytes, 40);
const gain = peak > 0 ? 0.84 / peak : 1;
for (let i = 0; i < samples.length; i++) {
  buffer.writeInt16LE(Math.round(samples[i] * gain * 32767), 44 + 2 * i);
}

fs.mkdirSync(new URL(".", output), { recursive: true });
fs.writeFileSync(output, buffer);
globalThis.console.log(`Generated ${fileURLToPath(output)} (${(buffer.length / (1024 * 1024)).toFixed(2)} MB, peak norm gain=${gain.toFixed(3)})`);
