import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reviewVoiceMix } from "./voice-review.mjs";

const ffmpegAvailable = spawnSync("ffmpeg", ["-version"]).status === 0;

test("review measures ducked music against active voice windows on the render timeline", { skip: !ffmpegAvailable }, t => {
  const dir = mkdtempSync(join(tmpdir(), "voice-qc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const makeTrack = (name, expression, duration) => {
    const source = `aevalsrc='${expression}':s=16000:d=${duration}`;
    const result = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", source, join(dir, name)], {encoding: "utf8"});
    assert.equal(result.status, 0, result.stderr);
  };
  makeTrack("music.wav", "0.7*sin(2*PI*900*t)", 0.25);
  makeTrack("voice.wav", "if(between(t,0.5,1.5),0.04,0)*sin(2*PI*900*t)", 2);
  makeTrack("soft.wav", "0.08*sin(2*PI*900*t)", 0.25);
  makeTrack("silence.wav", "0", 2);
  const plan = { scenes: [{ frames: 120 }], fps: 30, music: "music.wav", voiceover: "voice.wav" };
  const [issue, ...others] = reviewVoiceMix(plan, dir);
  assert.equal(issue.code, "voice-masking");
  assert.equal(issue.time, 0.5);
  assert.equal(issue.endTime, 1.5);
  assert.equal(others.length, 0);
  // After the renderer lowers this music by 14 dB the voice has over 6 dB clearance.
  assert.deepEqual(reviewVoiceMix({ ...plan, music: "soft.wav" }, dir), []);
  assert.deepEqual(reviewVoiceMix({ ...plan, voiceover: "silence.wav" }, dir), []);
  assert.deepEqual(reviewVoiceMix({ ...plan, voiceover: undefined }, dir), []);
  assert.equal(reviewVoiceMix({ ...plan, music: "missing.wav" }, dir)[0].code, "audio-unmeasured");
});
