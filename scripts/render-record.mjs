// Studio's own reproduction record (studio.render-record/1), written next to each output.
// Motion receipt intake is implemented separately in motion-result.mjs.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { heroModels } from "../src/prompt/hero-models.mjs";
import { requireRenderCapabilities } from "../src/prompt/render-contract.mjs";
import { PlanError, planVersion } from "../src/prompt/scene-schema.mjs";
import { validatePlan } from "../src/prompt/plan.mjs";
import { inspectTool, projectEngine } from "./render-preflight.mjs";
import { readJSON } from "./projects.mjs";
import { collectSequenceAssets } from "./sequence-assets.mjs";

export const recordSchema = "studio.render-record/1";
const studioRoot = fileURLToPath(new URL("../", import.meta.url));
const kitDir = join(studioRoot, ".agents", "skills", "sound-effects");
const kitCode = ["scripts/sound_pass.py", "scripts/report.py", "sfx/manifest.json"];
// Loudness targets for the sound stage, measured on the exported MP4.
export const loudnessTarget = {integrated: -16, tolerance: 1, maxTruePeak: -4};

export const recordFile = output => output.replace(/\.mp4$/, ".record.json");

export function sha256File(file) {
  const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(1 << 20), fd = openSync(file, "r");
  try {
    for (let n; (n = readSync(fd, buffer)) > 0;) hash.update(buffer.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}
const hashOrNull = file => statSync(file, {throwIfNoEntry: false})?.isFile() ? sha256File(file) : null;

// Records hold paths relative to the working directory only, never absolute personal paths.
export function portablePath(file) {
  const path = relative(process.cwd(), resolve(file));
  if (!path || isAbsolute(path) || path === ".." || path.startsWith(".." + sep)) {
    throw new PlanError("INVALID_RECORD_PATH", "Record inputs and outputs must be inside the project working directory");
  }
  return path.split(sep).join("/");
}

function projectInputs(project, plan) {
  const sequenceFiles = collectSequenceAssets(plan, resolve("public", project.slug));
  const assets = [plan.logo, plan.music, plan.voiceover, ...plan.scenes.map(scene => scene.image ?? scene.video),
    ...sequenceFiles, ...heroModels(plan).flatMap(layer => [layer.asset, layer.manifest?.path])].filter(Boolean);
  return [{role: "plan", file: project.file}, {role: "copy", file: join("public", project.slug, "copy.md")},
    ...[...new Set(assets)].map(asset => ({role: "asset", file: join("public", project.slug, asset)}))];
}

export function soundKitIdentity(files = []) {
  const paths = [...new Set([...kitCode, ...files])].sort();
  return Object.fromEntries(paths.map(path => [path, hashOrNull(join(kitDir, path))]));
}

const currentTool = name => {
  if (name === "node") return process.version;
  if (name === "uvLock") return hashOrNull(join(studioRoot, "uv.lock"));
  try {
    return inspectTool(name) ?? null;
  } catch (error) {
    return error.details?.actual ?? null;
  }
};

export function measureLoudness(file) {
  const measure = mono => {
    const run = spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-nostats", "-i", file, ...(mono ? ["-ac", "1"] : []),
      "-af", "ebur128=peak=true", "-f", "null", "-"], {encoding: "utf8", windowsHide: true, maxBuffer: 64 << 20});
    const last = pattern => [...(run.stderr ?? "").matchAll(pattern)].at(-1)?.[1];
    const integrated = last(/I:\s+(-?[\d.]+|-inf) LUFS/g), truePeak = last(/Peak:\s+(-?[\d.]+|-inf) dBFS/g);
    if (run.status !== 0 || integrated === undefined || truePeak === undefined) {
      throw new PlanError("OUTPUT_UNREADABLE", "FFmpeg could not measure the MP4 loudness");
    }
    const value = text => text === "-inf" ? null : Number(text);
    return {integrated: value(integrated), truePeak: value(truePeak)};
  };
  return {...measure(false), mono: measure(true)};
}

// About -16 LUFS integrated (stereo) and true peak below -4 dBFS in stereo and in the mono downmix.
export function checkLoudness(loudness) {
  const {integrated, tolerance, maxTruePeak} = loudnessTarget;
  const misses = [];
  if (!(Math.abs(loudness.integrated - integrated) <= tolerance)) misses.push(`integrated ${loudness.integrated} LUFS (target ${integrated} ±${tolerance})`);
  for (const [label, peak] of [["stereo", loudness.truePeak], ["mono", loudness.mono.truePeak]]) {
    if (!(peak === null || peak < maxTruePeak)) misses.push(`${label} true peak ${peak} dBFS (must stay below ${maxTruePeak})`);
  }
  if (misses.length) {
    throw new PlanError("LOUDNESS_TARGET_MISSED", `The sound mix missed its targets: ${misses.join("; ")}. Nothing was published. ` +
      "Read the gain passes in out/<slug>/<engine>-sound-failed/SOUND.md, try a quieter or longer music track or fewer overlapping cues, and run studio sound again.", {loudness});
  }
}

export function probeOutput(file, {loudness} = {}) {
  const run = spawnSync("ffprobe", ["-v", "error", "-count_frames", "-show_entries",
    "format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,sample_rate,channels", "-of", "json", file],
  {encoding: "utf8", windowsHide: true, timeout: 120_000});
  if (run.error || run.status !== 0) throw new PlanError("OUTPUT_UNREADABLE", "ffprobe could not read the output");
  const {streams = [], format} = JSON.parse(run.stdout);
  const video = streams.find(stream => stream.codec_type === "video");
  const audio = streams.find(stream => stream.codec_type === "audio");
  return {
    duration: Number(format?.duration),
    video: video ? {codec: video.codec_name, width: video.width, height: video.height, fps: video.r_frame_rate, frames: Number(video.nb_read_frames)} : null,
    audio: audio ? {codec: audio.codec_name, sampleRate: Number(audio.sample_rate), channels: audio.channels, ...(loudness && {loudness})} : null,
  };
}

const hashInput = ({role, file}) => ({role, path: portablePath(file), sha256: sha256File(file)});

// Hash before rendering: a file saved while the render runs must show up as stale, not as this output's input.
// The renderer explains a missing file better than a failed hash would.
export const hashProjectInputs = (project, plan) => projectInputs(project, plan)
  .map(({role, file}) => ({role, path: portablePath(file), sha256: hashOrNull(file)}));

// toolNames defaults to the engine adapter's tools; extraTools adds identities such as the sound kit.
export function writeRecord({output, command, project, plan, engine, stage, inputs = hashProjectInputs(project, plan), extraInputs = [], toolNames, extraTools = {}, loudness}) {
  const metadata = validatePlan(plan);
  const capabilities = requireRenderCapabilities(plan, engine, metadata);
  const tools = {node: process.version};
  for (const name of toolNames ?? capabilities.toolNames) tools[name] = currentTool(name);
  const record = {
    schema: recordSchema,
    note: "Studio's own reproduction record. Not the cross-repository render-result contract.",
    createdAt: new Date().toISOString(),
    stage, project: project.slug, engine, backend: capabilities.backend,
    seed: plan.schemaVersion === planVersion ? plan.seed : 0,
    command: ["studio", ...command],
    inputs: [...inputs, ...extraInputs.map(hashInput)],
    tools: {...tools, ...extraTools},
    output: {path: portablePath(output), sha256: sha256File(output), bytes: statSync(output).size, ...probeOutput(output, {loudness})},
  };
  const file = recordFile(resolve(output));
  writeFileSync(file + ".tmp", JSON.stringify(record, null, 2) + "\n");
  renameSync(file + ".tmp", file);
  return file;
}

const near = (a, b) => a === b || (a !== null && b !== null && Math.abs(a - b) <= 0.05);

// Re-hashes inputs and output, re-probes the output and re-identifies every recorded tool.
export function verifyRecord(file) {
  const result = errors => ({record: relative(process.cwd(), file).split(sep).join("/"), status: errors.length ? "rejected" : "verified", errors});
  if (!existsSync(file)) return result([{code: "MISSING_RECORD", message: "No record. Run the render, preview or sound command again."}]);
  let record;
  try {
    record = readJSON(file);
    if (record.schema !== recordSchema) throw new Error(`schema ${record.schema}`);
    for (const {path} of [...record.inputs, record.output]) portablePath(path);
  } catch (error) {
    return result([{code: "INVALID_RECORD", message: `Not a ${recordSchema} record: ${error.message}`}]);
  }
  const errors = [];
  const stale = record.inputs.filter(input => hashOrNull(input.path) !== input.sha256).map(input => input.path);
  if (stale.length) {
    errors.push({code: "STALE_INPUT", message: `Inputs changed since this output was made. Run ${record.command.map(arg => /\s/.test(arg) ? JSON.stringify(arg) : arg).join(" ")} again.`, paths: stale});
  }
  const {path, sha256, duration, video, audio} = record.output;
  if (hashOrNull(path) !== sha256) {
    errors.push({code: "OUTPUT_CHANGED", message: "The output bytes differ from the record. Run the recorded command again.", path});
  } else {
    const loudness = audio?.loudness && measureLoudness(path);
    const facts = probeOutput(path, {loudness});
    const same = near(facts.duration, duration) && isDeepStrictEqual(facts.video, video) &&
      isDeepStrictEqual({...facts.audio, loudness: undefined}, {...audio, loudness: undefined}) &&
      (!loudness || ["integrated", "truePeak"].every(key => near(loudness[key], audio.loudness[key]) && near(loudness.mono[key], audio.loudness.mono[key])));
    if (!same) errors.push({code: "OUTPUT_CHANGED", message: "The re-probed output differs from the recorded facts.", path, recorded: record.output, actual: facts});
  }
  const tools = Object.entries(record.tools).flatMap(([tool, recorded]) => {
    const actual = tool === "soundKit" ? soundKitIdentity(Object.keys(recorded)) : currentTool(tool);
    return isDeepStrictEqual(actual, recorded) ? [] : [{tool, recorded, actual}];
  });
  if (tools.length) {
    errors.push({code: "TOOL_MISMATCH", message: `Tool versions differ from the record: ${tools.map(entry => entry.tool).join(", ")}.`, tools});
  }
  return result(errors);
}

// Every record for one prompt project and engine: render, preview and sound.
export function verifyProject(project, selected) {
  const engine = projectEngine(readJSON(project.file), selected);
  const files = ["", "-preview", "-sound"].map(suffix => resolve("out", project.slug, `${engine}${suffix}.record.json`));
  const present = files.filter(file => existsSync(file));
  return present.length ? present.map(verifyRecord) : [verifyRecord(files[0])];
}
