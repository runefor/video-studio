import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { narrationFingerprint } from "../src/prompt/plan.mjs";
import { planVersion } from "../src/prompt/scene-schema.mjs";
import { updatePlan } from "./history.mjs";
import { loadProject, readJSON } from "./projects.mjs";

const rate = 48000;
const bytesPerSample = 2;

function wavHeader(size) {
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(size + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * bytesPerSample, 28);
  header.writeUInt16LE(bytesPerSample, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(size, 40);
  return header;
}

export function assembleNarration(plan, speech) {
  const bytesPerFrame = rate / plan.fps * bytesPerSample;
  const lead = Math.round(plan.fps * 0.4);
  const gap = Math.round(plan.fps * 0.32);
  const duration = plan.scenes.reduce((sum, scene) => sum + scene.frames, 0);
  const size = duration * bytesPerFrame;
  if (!Number.isSafeInteger(size) || size > rate * bytesPerSample * 3600) {
    throw new Error("Narration WAV supports up to one hour per project.");
  }
  let sceneOffset = 0;
  const placements = [];
  const captions = plan.scenes.map(scene => {
    let startFrame = lead;
    const cues = (scene.narration ?? []).map(key => {
      const pcm = speech.get(key);
      if (!pcm?.length || pcm.length % bytesPerSample) throw new Error(`Missing or invalid PCM for copy.md key ${key}`);
      const endFrame = startFrame + Math.ceil(pcm.length / bytesPerFrame);
      if (endFrame > scene.frames) throw new Error(`${scene.id} narration needs at least ${endFrame} frames (has ${scene.frames}).`);
      const caption = {key, startFrame, endFrame};
      placements.push({pcm, offset: (sceneOffset + startFrame) * bytesPerFrame});
      startFrame = endFrame + gap;
      return caption;
    });
    sceneOffset += scene.frames;
    return cues;
  });
  const audio = Buffer.alloc(size + 44);
  wavHeader(size).copy(audio);
  for (const {pcm, offset} of placements) pcm.copy(audio, offset + 44);
  return {audio, captions};
}

function run(command, args) {
  const result = spawnSync(command, args, {windowsHide: true, maxBuffer: 16 * 1024 * 1024});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr.toString("utf8").trim() || result.status}`);
  return result.stdout;
}

function synthesize(keys, copy) {
  const temp = mkdtempSync(join(tmpdir(), "studio-narration-"));
  const input = join(temp, "input.json");
  const files = keys.map((_, index) => join(temp, `cue-${index}.wav`));
  try {
    writeFileSync(input, JSON.stringify(keys.map(key => copy[key])), {mode: 0o600});
    const script = fileURLToPath(new URL("./synthesize-korean.ps1", import.meta.url));
    run("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", script, "-InputFile", input, "-Directory", temp]);
    return new Map(keys.map((key, index) => [key, run("ffmpeg", [
      "-nostdin", "-v", "error", "-i", files[index], "-vn", "-ac", "1", "-ar", String(rate), "-f", "s16le", "pipe:1",
    ])]));
  } finally {
    for (const file of [input, ...files]) rmSync(file, {force: true});
    rmdirSync(temp);
  }
}

export function narrateProject(project) {
  if (project.kind !== "prompt") throw new Error("Narration requires a prompt project.");
  if (process.platform !== "win32") throw new Error("Korean narration synthesis requires Windows with Microsoft Heami Desktop.");
  const original = readJSON(project.file);
  if (original.schemaVersion !== planVersion) throw new Error("Run studio migrate before generating narration.");
  const source = structuredClone(original);
  delete source.narrationSync;
  if (original.narrationSync) delete source.voiceover;
  for (const scene of source.scenes) {
    if (scene.narration || original.narrationSync) delete scene.captions;
    else if (scene.captions?.length) throw new Error("A project mixing generated and manually timed captions needs one combined voiceover.");
  }
  const {copy, assetsDir} = loadProject(project, source);
  const keys = [...new Set(source.scenes.flatMap(scene => scene.narration ?? []))];
  if (!keys.length) throw new Error("Add copy.md keys to at least one scene.narration array.");
  const {audio, captions} = assembleNarration(source, synthesize(keys, copy));
  const voiceover = `narration-${randomUUID()}.wav`;
  const path = join(assetsDir, voiceover);
  writeFileSync(path, audio, {mode: 0o600, flag: "wx"});
  try {
    updatePlan(project, current => {
      if (!isDeepStrictEqual(current, original) || !isDeepStrictEqual(loadProject(project, source).copy, copy)) {
        throw new Error("The project changed during synthesis. Run studio narrate again.");
      }
      const plan = {...source, voiceover, scenes: source.scenes.map((scene, index) => ({...scene, captions: captions[index]}))};
      plan.narrationSync = narrationFingerprint(plan, copy);
      return plan;
    });
  } catch (error) {
    rmSync(path, {force: true});
    throw error;
  }
  return {path, cueCount: captions.flat().length};
}
