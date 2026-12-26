import { spawnSync } from "node:child_process";
import { renameSync, statSync } from "node:fs";
import { requireRenderCapabilities } from "../src/prompt/render-contract.mjs";
import { PlanError, planVersion } from "../src/prompt/scene-schema.mjs";
import { hyperframesAssets, hyperframesPackage, localBrowser } from "./engine.mjs";
import { motionHeroBackend } from "../src/prompt/hero-models.mjs";
import { loadMotionCore } from "./motion-sdk.mjs";

export function engineName(name = "ffmpeg") {
  if (!["ffmpeg", "hyperframes"].includes(name)) {
    throw new PlanError("UNSUPPORTED_ENGINE", `Unsupported engine: ${name}. Choose ffmpeg or hyperframes.`);
  }
  return name;
}

export function projectEngine(plan, selected) {
  const saved = plan.engine === "remotion" && (plan.schemaVersion ?? 0) === 0 ? "ffmpeg" : plan.engine;
  return engineName(selected ?? saved);
}

function probe(command, args, options = {}) {
  const run = spawnSync(command, args, {encoding: "utf8", timeout: 5000, windowsHide: true, ...options});
  if (run.error || run.status !== 0) return undefined;
  return run.stdout.trim();
}

function browserVersion() {
  const browser = localBrowser();
  if (!browser || !statSync(browser, {throwIfNoEntry: false})?.isFile()) return undefined;
  if (process.platform === "win32") {
    return probe("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-Item -LiteralPath $env:STUDIO_BROWSER_FILE).VersionInfo.ProductVersion"],
    {env: {...process.env, STUDIO_BROWSER_FILE: browser}})?.match(/^\d+(?:\.\d+)+/)?.[0];
  }
  return probe(browser, ["--version"])?.match(/\d+(?:\.\d+)+/)?.[0];
}

export function inspectTool(name) {
  switch (name) {
    case "motion":
      return loadMotionCore().version;
    case "browser":
      return browserVersion();
    case "hyperframes": {
      let local;
      try {
        local = hyperframesPackage();
      } catch (error) {
        if (error.code !== "MODULE_NOT_FOUND") throw error;
        return undefined;
      }
      if (local.version !== local.expected) {
        throw new PlanError("TOOL_VERSION_MISMATCH", "Run npm ci to install the pinned HyperFrames version", {
          tool: name, expected: local.expected, actual: local.version,
        });
      }
      return local.version;
    }
    default:
      return probe(name, ["-version"])?.match(new RegExp(`^${name} version (\\S+)`))?.[1];
  }
}

export function preflightRender(plan, engine, {metadata, inspectRuntime = false}) {
  if (!plan.narrationSync && plan.scenes.some(scene => scene.narration?.length)) {
    throw new PlanError("MISSING_NARRATION", "Run studio narrate to generate the planned voiceover and caption timings.");
  }
  const {toolNames, ...capabilities} = requireRenderCapabilities(plan, engine, metadata);
  const expectedTools = plan.requirements?.tools ?? {};
  const requiredTools = new Set(inspectRuntime ? toolNames : Object.keys(expectedTools));
  if (engine === "hyperframes") requiredTools.add("hyperframes");
  if (capabilities.backend === motionHeroBackend) requiredTools.add("motion");
  if ((engine === "ffmpeg" && plan.requirements?.output) || plan.narrationSync) requiredTools.add("ffprobe");
  const tools = {};
  for (const name of requiredTools) {
    const version = inspectTool(name);
    if (!version) {
      const action = name === "browser" ? "Set HYPERFRAMES_BROWSER_PATH to a local Chrome or Chromium executable." :
        name === "hyperframes" ? "Run npm ci." : `Install ${name} and put it on PATH.`;
      throw new PlanError("TOOL_UNAVAILABLE", `Cannot identify the local ${name} version. ${action}`, {engine, tool: name});
    }
    if (Object.hasOwn(expectedTools, name) && version !== expectedTools[name]) {
      throw new PlanError("TOOL_VERSION_MISMATCH", `${name} version ${version} does not match ${expectedTools[name]}`, {
        engine, tool: name, expected: expectedTools[name], actual: version,
      });
    }
    tools[name] = version;
  }
  if (engine === "hyperframes") {
    const missing = hyperframesAssets(plan.style).filter(({source}) => !statSync(source, {throwIfNoEntry: false})?.isFile());
    if (missing.length) {
      throw new PlanError("TOOL_UNAVAILABLE", "Run npm ci to install the local HyperFrames runtime assets", {
        engine, files: missing.map(({name}) => name),
      });
    }
  }
  if (inspectRuntime && engine === "ffmpeg") checkFfmpegBuild(plan, capabilities.profile);
  return {
    schemaVersion: plan.schemaVersion ?? 0, currentSchemaVersion: planVersion, ...capabilities,
    fps: plan.fps, frames: metadata.durationInFrames, seed: plan.schemaVersion === planVersion ? plan.seed : 0, tools,
  };
}

function checkFfmpegBuild(plan, profile) {
  const filterNames = [];
  if (plan.scenes.some(scene => scene.title || scene.body || scene.captions?.length)) filterNames.push("drawtext");
  if (plan.scenes.some(scene => scene.technique && scene.technique !== "locked")) filterNames.push("perspective");
  const effectFilters = {tint: ["drawbox"], "optical-scan": ["geq", "overlay"], "liquid-glass": ["geq", "displace", "overlay"]};
  for (const scene of plan.scenes) {
    for (const layer of scene.layers ?? []) {
      if (layer.kind === "overlay") {
        filterNames.push("overlay", ...((layer.opacity ?? 1) < 1 ? ["colorchannelmixer"] : []));
        continue;
      }
      for (const effect of layer.effects ?? []) filterNames.push(...effectFilters[effect.kind] ?? []);
    }
  }
  const encoders = profile.audio === "aac" ? ["libx264", "aac"] : ["libx264"];
  for (const [flag, names] of [["-filters", filterNames], ["-encoders", encoders]]) {
    if (!names.length) continue;
    const result = probe("ffmpeg", ["-hide_banner", flag]);
    const available = new Set(result?.split(/\r?\n/).map(line => line.trim().split(/\s+/)[1]));
    const missing = names.filter(name => !available.has(name));
    if (missing.length) {
      throw new PlanError("TOOL_CAPABILITY_MISMATCH", `Install an FFmpeg build with ${missing.join(", ")}`, {tool: "ffmpeg", missing});
    }
  }
}

export function verifyMp4Profile(file, profile, {audioSeconds} = {}) {
  const result = probe("ffprobe", ["-v", "error", "-show_entries",
    "format=format_name:stream=codec_type,codec_name,pix_fmt,start_time,duration", "-of", "json", file]);
  if (!result) throw new PlanError("OUTPUT_PROFILE_MISMATCH", "Could not read the rendered MP4 profile");
  const {streams = [], format} = JSON.parse(result);
  const video = streams.filter(stream => stream.codec_type === "video");
  const audio = streams.filter(stream => stream.codec_type === "audio");
  if (!format?.format_name?.split(",").includes(profile.container) ||
      video.length !== 1 || video[0].codec_name !== profile.codec || video[0].pix_fmt !== profile.pixelFormat ||
      (profile.audio === "none" ? audio.length !== 0 : audio.length !== 1 || audio[0].codec_name !== profile.audio)) {
    throw new PlanError("OUTPUT_PROFILE_MISMATCH", "Rendered MP4 does not match the declared profile");
  }
  if (audioSeconds !== undefined && !(Math.abs(Number(audio[0]?.start_time)) < 0.05 &&
      Math.abs(Number(audio[0]?.duration) - audioSeconds) < 0.1)) {
    throw new PlanError("INCOMPLETE_RENDER", "The MP4 audio does not cover the expected narration timeline");
  }
}

// Only stops a stuck process: about four times the slowest decode measured, 25 ms per 1080p frame.
export const decodeTimeout = ({width, height, frames}) => Math.round(Math.max(60_000, frames * 100 * width * height / (1920 * 1080)));

export function decodeProbe(file, args, size, timeout = decodeTimeout(size)) {
  const run = spawnSync("ffprobe", ["-v", "error", "-count_frames", ...args, "-of", "json", file],
    {encoding: "utf8", windowsHide: true, timeout, maxBuffer: 256 << 20});
  if (run.error?.code === "ETIMEDOUT") {
    throw new PlanError("VERIFICATION_TIMEOUT", `Checking every frame of the video took longer than ${Math.round(timeout / 1000)} seconds. Try again when the computer is less busy.`);
  }
  return run.error || run.status !== 0 ? undefined : JSON.parse(run.stdout);
}

export const unverifiedPath = output => output.replace(/\.[^.]+$/, "-unverified$&");

// A check that ran out of time says nothing about the video, so the finished file moves to keepAs instead of being lost.
export function verifyVideoExport(file, {width, height, fps, durationInFrames}, {keepAs, timeout} = {}) {
  let result;
  try {
    result = decodeProbe(file, ["-select_streams", "v:0",
      "-show_entries", "stream=codec_name,width,height,r_frame_rate,nb_read_frames,time_base:frame=pts"], {width, height, frames: durationInFrames}, timeout);
  } catch (error) {
    if (error.code !== "VERIFICATION_TIMEOUT" || !keepAs) throw error;
    renameSync(file, keepAs);
    throw new PlanError(error.code, `${error.message} The unchecked video was kept at ${keepAs}`, {file: keepAs});
  }
  const {streams, frames} = result ?? {};
  const video = streams?.[0];
  if (!video || video.codec_name !== "h264" || video.width !== width || video.height !== height ||
      video.r_frame_rate !== `${fps}/1` || Number(video.nb_read_frames) !== durationInFrames) {
    throw new PlanError("INCOMPLETE_RENDER", "The staged MP4 does not contain the expected decoded frames");
  }
  const [num, den] = video.time_base.split("/").map(Number);
  const late = frames.findIndex(({pts}, i) => !(Math.abs(pts * num / den * fps - i) < 0.5));
  if (late !== -1) {
    throw new PlanError("INCOMPLETE_RENDER", `The staged MP4 shows frame ${late} at the wrong time`, {frame: late, seconds: frames[late].pts * num / den});
  }
}
