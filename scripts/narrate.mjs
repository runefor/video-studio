import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { narrationFingerprint } from "../src/prompt/plan.mjs";
import { PlanError, planVersion } from "../src/prompt/scene-schema.mjs";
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
  const result = spawnSync(command, args, {windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: process.env});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr.toString("utf8").trim() || result.status}`);
  return result.stdout;
}

// Prevent Apple Speech Synthesis embedded commands (such as [[rate ...]] or [[cmnt ...]])
// in user copy from altering speech synthesizer state.
export function sanitizeMacSpeechText(text) {
  return String(text).replaceAll("[[", "[\u200b[");
}

export function parseMacVoices(output) {
  return String(output ?? "").split(/\r?\n/).flatMap(line => {
    const match = /^\s*(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9]+)\s*(?:#.*)?$/.exec(line);
    return match ? [{name: match[1].trim(), locale: match[2]}] : [];
  });
}

export function discoverNarrationBackend({platform = process.platform, requested, listOutput} = {}) {
  const target = requested?.trim() || undefined;
  if (platform === "win32") {
    return {provider: "windows-sapi", voice: target ?? "Microsoft Heami Desktop"};
  }
  if (platform === "darwin") {
    let raw = listOutput;
    if (raw === undefined) {
      const probe = spawnSync("say", ["-v", "?"], {encoding: "utf8", timeout: 5000, env: process.env});
      if (probe.error || probe.status !== 0) {
        throw new PlanError("TOOL_UNAVAILABLE", "macOS speech utility `say` is unavailable.", {tool: "say"});
      }
      raw = probe.stdout;
    }
    const voices = parseMacVoices(raw);
    const korean = voices.filter(({locale}) => /^ko[_-]/i.test(locale));
    if (target) {
      const exact = voices.find(({name}) => name.toLowerCase() === target.toLowerCase());
      if (!exact) {
        const hint = korean.length ? ` Installed Korean voices: ${korean.map(v => v.name).join(", ")}.` : "";
        throw new PlanError("TOOL_UNAVAILABLE", `macOS voice ${JSON.stringify(target)} is not installed.${hint}`,
          {tool: "say", voice: target, available: korean.map(v => v.name)});
      }
      return {provider: "macos-say", voice: exact.name};
    }
    const preferred = ["Yuna (Premium)", "Yuna (Enhanced)", "Yuna"]
      .map(candidate => korean.find(({name}) => name.toLowerCase() === candidate.toLowerCase()))
      .find(Boolean) ?? korean[0];
    if (!preferred) {
      throw new PlanError("TOOL_UNAVAILABLE",
        "No Korean voice is installed on macOS. Install a Korean voice such as Yuna in System Settings > Accessibility > Spoken Content, or set VIDEO_STUDIO_VOICE.",
        {tool: "say"});
    }
    return {provider: "macos-say", voice: preferred.name};
  }
  if (platform === "linux") {
    let raw = listOutput;
    if (raw === undefined) {
      const probe = spawnSync("espeak-ng", ["--voices=ko"], {encoding: "utf8", timeout: 5000, env: process.env});
      if (probe.error || probe.status !== 0) {
        throw new PlanError("TOOL_UNAVAILABLE",
          "Install `espeak-ng` with Korean voice support on Linux, or synthesize narration on macOS (`say`) or Windows (Microsoft Heami Desktop).",
          {tool: "espeak-ng"});
      }
      raw = probe.stdout;
    }
    const hasKorean = /\bko\b/i.test(raw);
    if (!hasKorean && !target) {
      throw new PlanError("TOOL_UNAVAILABLE", "No Korean voice found in `espeak-ng --voices=ko`.", {tool: "espeak-ng"});
    }
    return {provider: "linux-espeak-ng", voice: target ?? "ko"};
  }
  throw new PlanError("TOOL_UNAVAILABLE", `Korean narration synthesis is not supported on platform ${platform}.`, {platform});
}

function decodePcm(file) {
  return run("ffmpeg", [
    "-nostdin", "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(rate), "-f", "s16le", "pipe:1",
  ]);
}

export function windowsSpeechArgs(input, directory, voice) {
  const script = fileURLToPath(new URL("./synthesize-korean.ps1", import.meta.url));
  return ["-NoProfile", "-NonInteractive", "-File", script, "-InputFile", input, "-Directory", directory, "-VoiceName", voice];
}

function synthesize(keys, copy, options = {}) {
  const requested = options.voice ?? process.env.VIDEO_STUDIO_VOICE;
  const backend = discoverNarrationBackend({requested});
  const temp = mkdtempSync(join(tmpdir(), "studio-narration-"));
  const cleanup = [];
  try {
    let files;
    if (backend.provider === "windows-sapi") {
      const input = join(temp, "input.json");
      cleanup.push(input);
      files = keys.map((_, index) => join(temp, `cue-${index}.wav`));
      cleanup.push(...files);
      writeFileSync(input, JSON.stringify(keys.map(key => copy[key])), {mode: 0o600});
      run("powershell.exe", windowsSpeechArgs(input, temp, backend.voice));
    } else if (backend.provider === "macos-say") {
      files = keys.map((key, index) => {
        const textFile = join(temp, `cue-${index}.txt`);
        const audioFile = join(temp, `cue-${index}.aiff`);
        cleanup.push(textFile, audioFile);
        writeFileSync(textFile, sanitizeMacSpeechText(copy[key]), {mode: 0o600});
        run("say", ["-v", backend.voice, "-f", textFile, "-o", audioFile]);
        return audioFile;
      });
    } else {
      files = keys.map((key, index) => {
        const textFile = join(temp, `cue-${index}.txt`);
        const audioFile = join(temp, `cue-${index}.wav`);
        cleanup.push(textFile, audioFile);
        writeFileSync(textFile, copy[key], {mode: 0o600});
        run("espeak-ng", ["-v", backend.voice, "-f", textFile, "-w", audioFile]);
        return audioFile;
      });
    }
    const speech = new Map(keys.map((key, index) => {
      const pcm = decodePcm(files[index]);
      if (backend.provider === "macos-say" && !pcm.length) {
        throw new PlanError("TOOL_UNAVAILABLE",
          "macOS `say` produced empty audio (SpeechSynthesis service is unavailable in this sandbox or headless session). Run `studio narrate` in a standard macOS terminal.",
          {tool: "say", voice: backend.voice});
      }
      return [key, pcm];
    }));
    return {speech, ...backend};
  } finally {
    for (const file of cleanup) rmSync(file, {force: true});
    rmdirSync(temp);
  }
}

export function narrateProject(project, options = {}) {
  if (project.kind !== "prompt") throw new Error("Narration requires a prompt project.");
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
  const {speech, provider, voice} = synthesize(keys, copy, options);
  const {audio, captions} = assembleNarration(source, speech);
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
  return {path, cueCount: captions.flat().length, provider, voice};
}
