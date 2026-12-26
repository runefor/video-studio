// Sound stage: derive cues from the saved plan, run the sound-effects skill's sound pass on
// the rendered MP4, check licences and loudness, then publish next to the render.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveModelLayer } from "../src/hero3d/scene-presets.mjs";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { resolveLocalAsset } from "./local-assets.mjs";
import { loadProject } from "./projects.mjs";
import { projectEngine, verifyMp4Profile, unverifiedPath, verifyVideoExport } from "./render-preflight.mjs";
import { checkLoudness, hashProjectInputs, measureLoudness, portablePath, recordFile, soundKitIdentity, verifyRecord, writeRecord } from "./render-record.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const skill = join(root, ".agents", "skills", "sound-effects");
// When several events share a frame, one cue is kept: the first type in this list.
const priority = ["reveal", "scene_cut", "appear", "movement"];

// Cues on the plan's frame clock: t is exactly frame / fps.
export function deriveCues(plan) {
  const events = [];
  let start = 0;
  plan.scenes.forEach((scene, i) => {
    const id = scene.id ?? `scene-${i + 1}`;
    if (plan.logo && i === plan.scenes.length - 1) events.push([start, "reveal", `${id} closing logo`]);
    if (i > 0) events.push([start, "scene_cut", `cut to ${id}`]);
    if (scene.title || scene.body) events.push([start, "appear", `${id} copy`]);
    for (const [j, cue] of (scene.captions ?? []).entries()) events.push([start + cue.startFrame, "appear", `${id} caption ${j + 1}`]);
    // A 2D camera technique or a moving 3D camera track; rack focus only moves the focus plane.
    const moves = (scene.technique && scene.technique !== "locked") || (scene.layers ?? []).some(layer =>
      layer.kind === "model" && ![undefined, "rack-focus"].includes(resolveModelLayer(layer).camera?.track));
    if (moves) events.push([start, "movement", `${id} camera move`]);
    start += scene.frames;
  });
  const cues = new Map();
  events.sort((a, b) => a[0] - b[0] || priority.indexOf(a[1]) - priority.indexOf(b[1]));
  for (const [frame, type, desc] of events) if (!cues.has(frame)) cues.set(frame, {t: frame / plan.fps, frame, type, desc});
  return [...cues.values()];
}

export function soundProject(project, options = {}) {
  if (project.kind !== "prompt") throw new Error("The sound stage needs a prompt project.");
  const {plan, assetsDir, metadata} = loadProject(project);
  const {slug} = project;
  const engine = projectEngine(plan, options.engine);
  const video = resolve("out", slug, `${engine}.mp4`);
  const base = verifyRecord(recordFile(video));
  if (base.status !== "verified") {
    throw new PlanError("STALE_RENDER", `Run studio render ${slug} --engine ${engine} first; its record is ${base.errors.map(error => error.code).join(", ")}.`);
  }
  const inputs = hashProjectInputs(project, plan);
  const music = options.music ?? plan.music;
  if (music && !options["music-license"]) {
    throw new PlanError("UNKNOWN_LICENSE", `The music track ${music} has no confirmed licence. Check its source, then pass --music-source "<track, artist, link>" and --music-license "<licence>".`);
  }
  // Paths stay project-relative in the record: --music names a file in public/<slug>/, --swaps a file in the project.
  const musicFile = music && resolveLocalAsset(assetsDir, music, slug);
  const voiceFile = plan.voiceover && resolveLocalAsset(assetsDir, plan.voiceover, slug);
  const swaps = options.swaps && portablePath(options.swaps);
  const allow = Boolean(options["allow-download"]);
  const licence = Object.entries({"--music-source": options["music-source"], "--music-license": options["music-license"],
    "--use-case": options["use-case"]}).filter(([, value]) => value !== undefined).flat();
  const command = ["sound", slug, "--engine", engine, ...(options.music ? ["--music", options.music] : []), ...licence,
    ...(swaps ? ["--swaps", swaps] : []), ...(allow ? ["--allow-download"] : [])];
  const out = resolve("out", slug);
  const stage = mkdtempSync(join(out, ".sound-"));
  try {
    writeFileSync(join(stage, "cues.json"), JSON.stringify(deriveCues(plan), null, 2) + "\n");
    const run = spawnSync("uv", ["run", "--project", root, "python", join(skill, "scripts", "sound_pass.py"),
      "--manifest", join(skill, "sfx", "manifest.json"), "--video", video, "--cues", join(stage, "cues.json"), "--out", stage,
      ...(musicFile ? ["--music", musicFile] : []), ...(voiceFile ? ["--voice", voiceFile] : []), ...licence,
      ...(swaps ? ["--swaps", swaps] : []), ...(allow ? [] : ["--bundled-only"])],
    {encoding: "utf8", windowsHide: true, maxBuffer: 64 << 20, env: {...process.env, PYTHONUTF8: "1"}});
    if (run.error?.code === "ENOENT") throw new Error("Install uv and run uv sync once at the repository root to enable the sound stage.");
    if (run.error || run.status !== 0) {
      throw new Error(`Sound pass failed: ${(run.stderr || run.stdout || String(run.error)).trim().split(/\r?\n/).slice(-6).join("\n")}`);
    }
    const result = JSON.parse(readFileSync(join(stage, "sound.json"), "utf8"));
    if (result.unknown_licences.length || result.use_case_conflicts.length) {
      throw new PlanError("UNKNOWN_LICENSE", `Swap these sounds before publishing: ${[...result.unknown_licences, ...result.use_case_conflicts].join("; ")}`);
    }
    const staged = join(stage, "after.mp4");
    verifyVideoExport(staged, metadata, {keepAs: unverifiedPath(join(out, `${engine}-sound.mp4`))});
    verifyMp4Profile(staged, {container: "mp4", codec: "h264", pixelFormat: "yuv420p", audio: "aac"});
    // Measured again here, on the exact file that will be published.
    const loudness = measureLoudness(staged);
    checkLoudness(loudness);

    const target = join(out, `${engine}-sound.mp4`), folder = join(out, `${engine}-sound`), previous = `${stage}-previous`;
    rmSync(recordFile(target), {force: true});
    const report = join(stage, "report.html");
    writeFileSync(report, readFileSync(report, "utf8").replace('src="after.mp4"', `src="../${engine}-sound.mp4"`));
    renameSync(staged, target);
    if (existsSync(folder)) renameSync(folder, previous);
    renameSync(stage, folder);
    rmSync(previous, {recursive: true, force: true});
    const record = writeRecord({output: target, project, plan, engine, stage: "sound", loudness, command, inputs,
      extraInputs: [{role: "render", file: video},
        ...(options.music ? [{role: "asset", file: join("public", slug, options.music)}] : []),
        ...(swaps ? [{role: "swaps", file: swaps}] : []),
        ...result.downloads.map(([, file]) => ({role: "download", file: join(folder, file)}))],
      toolNames: ["ffmpeg", "ffprobe", "uvLock"],
      extraTools: {soundKit: soundKitIdentity(result.sounds.map(file => `sfx/${file}`))}});
    return {output: target, folder, record, loudness};
  } finally {
    // A run that produced a report but was not published stays inspectable; a later success removes it.
    const failed = join(out, `${engine}-sound-failed`);
    rmSync(failed, {recursive: true, force: true});
    if (existsSync(join(stage, "SOUND.md"))) renameSync(stage, failed);
    rmSync(stage, {recursive: true, force: true});
  }
}
