import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { constants, copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { cameraEase, cameraPose } from "../src/prompt/camera.mjs";
import { captionLayout, captionTop, wrap } from "./render-ffmpeg-text.mjs";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { hyperframesAssets, hyperframesPackage, runHyperframes, runHyperframesJob } from "./engine.mjs";
import { checkLocalAssets } from "./local-assets.mjs";
import { inspectTool, preflightRender, verifyMp4Profile, unverifiedPath, verifyVideoExport } from "./render-preflight.mjs";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { renderTiers } from "../src/prompt/render-contract.mjs";
import { heroModels, motionHeroBackend } from "../src/prompt/hero-models.mjs";
import { loadHeroAsset } from "./hero-assets.mjs";
import { heroRuntimeFiles, heroScript } from "./hyperframes-hero-assets.mjs";
import { loadMotionCore } from "./motion-sdk.mjs";
import { resolveModelLayer } from "../src/hero3d/scene-presets.mjs";
import { effectSeed } from "../src/effects/cinematic.mjs";
import { effectParameters } from "../src/prompt/techniques.mjs";
import { loadSequenceAsset, planSequences } from "./sequence-assets.mjs";

const colors = {
  cinema: ["#10171c", "#fff4dd", "#a98159"],
  editorial: ["#f3eee3", "#221d1c", "#a84033"],
  bold: ["#202db2", "#fffbed", "#c7d875"],
};

export function styleGroundColor(style = "cinema") {
  return (colors[style] ?? colors.cinema)[0];
}

// Binds the HyperFrames CLI/runtime, local browser + FFmpeg versions, Studio adapters,
// Hero3D/shader patches and style fonts into a deterministic producer source_sha256.
export function hyperframesRendererFingerprint({style = "cinema", backend = "chromium-dom"} = {}) {
  const hash = createHash("sha256");
  const hf = hyperframesPackage();
  hash.update(`hyperframes:${hf.version}\0`);
  hash.update(`browser:${inspectTool("browser") ?? ""}\0`);
  hash.update(`ffmpeg:${inspectTool("ffmpeg") ?? ""}\0`);
  hash.update(`backend:${backend}\0`);
  const sourcesList = [
    "./render-hyperframes.mjs",
    "./hyperframes-hero-assets.mjs",
    "./render-ffmpeg-text.mjs",
    "../src/prompt/camera.mjs",
    "../src/effects/cinematic.mjs",
    "../src/hero3d/frame-lifecycle.mjs",
    "../src/hero3d/hyperframes-hero.mjs",
    "../src/hero3d/scene-presets.mjs",
    "../.agents/skills/motionmaxxing/runtime/hero3d/hero3d.js",
    "../.agents/skills/motionmaxxing/runtime/hero3d/vendor/addons/shaders/BokehShader.js",
    "../.agents/skills/motionmaxxing/runtime/hero3d/vendor/addons/shaders/OutputShader.js",
  ];
  for (const rel of sourcesList) {
    hash.update(readFileSync(new URL(rel, import.meta.url)));
  }
  if (backend === motionHeroBackend) {
    hash.update(loadMotionCore().data);
  }
  for (const asset of hyperframesAssets(style)) {
    hash.update(readFileSync(asset.source));
  }
  return hash.digest("hex");
}

function escapeText(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// Use generated filenames everywhere in HTML, including the CLI's media extractor.
function sources(plan, assetsDir) {
  const files = new Map();
  for (const path of [plan.logo, plan.music, plan.voiceover, ...plan.scenes.map(s => s.image ?? s.video)]) {
    if (!path || files.has(path)) continue;
    const ext = extname(path).toLowerCase();
    if (!/^\.[a-z0-9]+$/.test(ext)) throw new Error(`Media needs a filename extension: ${path}`);
    files.set(path, {source: join(assetsDir, path), name: `media-${files.size + 1}${ext}`});
  }
  for (const layer of heroModels(plan).filter(layer => layer.asset)) {
    // Every layer is verified, including its own manifest, even when another scene already staged the same GLB.
    const data = loadHeroAsset(layer, assetsDir, plan.slug);
    const key = "model:" + layer.asset;
    if (!files.has(key)) files.set(key, {data, name: `model-${files.size + 1}.glb`});
  }
  const sequenceMap = new Map();
  planSequences(plan).forEach((spec, idx) => {
    const loaded = loadSequenceAsset(spec, assetsDir, plan.slug);
    const dirName = `seq-${idx + 1}`;
    const key = `${spec.role}:${spec.sceneIndex}:${spec.id}`;
    sequenceMap.set(key, {dir: dirName, count: loaded.frames.length});
    loaded.frames.forEach((frameFile, f) => {
      const name = `${dirName}/frame-${String(f).padStart(6, "0")}.png`;
      files.set(`seq:${dirName}:${f}`, {source: frameFile, name});
    });
  });
  return {files, sequenceMap};
}

function documentFor({plan, copy, files, sequenceMap, metadata, quality, useMotion, alphaMode = "opaque"}) {
  const transparent = alphaMode === "straight";
  const {width, height, durationInFrames, fps} = metadata;
  const [ground, ink, accent] = colors[plan.style];
  const seconds = durationInFrames / fps;
  const cameraTweens = [];
  const heroScenes = [];
  const effects = [];
  const sequencePlayers = [];
  let frames = 0;
  const clips = plan.scenes.map(({id: sceneId, title, body, frames: count, image, video, sequence, technique, layers, captions}, i) => {
    const startFrame = frames;
    const start = frames / fps;
    frames += count;
    const timing = `class="clip" data-start="${start}" data-duration="${count / fps}"`;
    const path = video ?? image;
    const src = path ? `src="assets/${files.get(path).name}"` : "";
    let media = video ? `<video id="video-${i}" ${timing} data-track-index="0" ${src} muted playsinline loop></video>` :
      image ? `<img id="image-${i}" ${timing} data-track-index="0" ${src} alt="">` : "";
    if (sequence) {
      const seqInfo = sequenceMap.get(`background:${i}:${sceneId ?? `Scene ${i + 1}`}`);
      const seqCanvasId = `sequence-${i}`;
      media = `<canvas id="${seqCanvasId}" ${timing} data-track-index="0" width="${width}" height="${height}" style="position:absolute;inset:0;width:100%;height:100%"></canvas>`;
      sequencePlayers.push({element: seqCanvasId, dir: seqInfo.dir, count: seqInfo.count, sceneStart: startFrame, startFrame: 0, endFrame: count, clearOutside: false});
    }
    const model = layers?.find(layer => layer.kind === "model");
    const hasVisualMedia = Boolean(path || sequence);
    let shape = hasVisualMedia || model || transparent ? "" : `<div class="shape" style="transform:rotate(${i * 17 - 21}deg)"></div>`;
    if (technique) {
      const id = `${video ? "video" : image ? "image" : sequence ? "sequence" : model ? "hero" : "camera"}-${i}`;
      if (!hasVisualMedia && !model) shape = `<div id="${id}" data-camera style="position:absolute;inset:0">${shape}</div>`;
      const from = cameraPose(technique, 0);
      const to = { ...cameraPose(technique, count > 1 ? 1 : 0), duration: (count - 1) / fps, ease: cameraEase(technique) };
      cameraTweens.push(`timeline.fromTo("#${id}", ${JSON.stringify(from)}, ${JSON.stringify(to)}, ${start});`);
    }
    let titleSize = title ? Math.min(109, Math.floor((width * .78) / Math.ceil(Math.sqrt([...copy[title]].length * 1.45)))) : 0;
    let bodySize = body ? Math.min(48, Math.floor((width * .78) / Math.ceil(Math.sqrt([...copy[body]].length * 1.6)))) : 0;
    // Keep the words above the captions and below the top edge.
    const wordsBottom = Math.max(height * .12, height - captionTop(plan.scenes[i], copy, width, height) + (captions?.length ? height * .03 : 0));
    const lines = (key, size) => wrap(copy[key], width * .8 / size).length;
    const wordsHeight = () => (title ? lines(title, titleSize) * titleSize * 1.23 : 0) + (body ? (lines(body, bodySize) * 1.45 + .75) * bodySize : 0);
    while (wordsHeight() > height * .94 - wordsBottom && Math.max(titleSize, bodySize) > 1) {
      titleSize = titleSize && Math.max(1, Math.floor(titleSize * .95));
      bodySize = bodySize && Math.max(1, Math.floor(bodySize * .95));
    }
    let canvas = "";
    if (model) {
      const id = `hero-${i}`;
      canvas = `<canvas id="${id}" width="${width}" height="${height}" style="position:absolute;inset:0;width:100%;height:100%"></canvas>`;
      // The verified manifest digest binds compiler and contract versions into the snapshot cache key.
      heroScenes.push({canvas: id, start: startFrame, frames: count, ...resolveModelLayer(model),
        ...(model.asset && {asset: files.get("model:" + model.asset).name, manifestSha256: model.manifest?.sha256})});
    }
    // Adjustment effects and RGBA sequence overlays paint in layer order above the background and below the copy.
    let fxCount = 0;
    let ovCount = 0;
    const overlays = (layers ?? []).flatMap(layer => {
      if (layer.kind === "overlay") {
        const element = `ov-${i}-${ovCount++}`;
        const seqInfo = sequenceMap.get(`overlay:${i}:${layer.id}`);
        const opacity = layer.opacity ?? 1;
        sequencePlayers.push({
          element, dir: seqInfo.dir, count: seqInfo.count, sceneStart: startFrame,
          startFrame: layer.startFrame ?? 0, endFrame: layer.endFrame ?? count, clearOutside: true,
        });
        return [`<canvas id="${element}" width="${width}" height="${height}" style="position:absolute;inset:0;width:100%;height:100%;opacity:${opacity};pointer-events:none"></canvas>`];
      }
      return (layer.effects ?? []).map(effect => {
        const element = `fx-${i}-${fxCount++}`;
        effects.push({element, kind: effect.kind, params: effectParameters(effect), seed: effectSeed(plan.seed, effect.id),
          sceneStart: startFrame, startFrame: effect.startFrame ?? 0, endFrame: effect.endFrame ?? count});
        return effect.kind === "liquid-glass" ? `<div id="${element}" style="position:absolute;left:0;top:0;overflow:hidden"></div>` :
          `<canvas id="${element}" width="${width}" height="${height}" style="position:absolute;inset:0;width:100%;height:100%"></canvas>`;
      });
    }).join("");
    const subtitles = (captions ?? []).map(({key, startFrame: cueStart, endFrame}, j) => {
      const {size, text} = captionLayout(copy[key], width, height);
      return `<div id="caption-${i}-${j}" class="clip subtitle" data-track-kind="captions" data-track-index="5" data-start="${(startFrame + cueStart) / fps}" data-duration="${(endFrame - cueStart) / fps}" style="font-size:${size}px"><span>${escapeText(text)}</span></div>`;
    }).join("\n");
    const sectionBg = transparent || (hasVisualMedia && !title && !body) ? ' style="background:transparent"' : "";
    return `${media}
<section id="scene-${i}" ${timing} data-track-index="1" data-track-kind="graphics" data-media="${hasVisualMedia}"${sectionBg}>
  ${shape}${canvas}${overlays}
  <div class="words"${wordsBottom > height * .12 ? ` style="bottom:${Math.round(wordsBottom)}px"` : ""}>${title ? `<h1 style="font-size:${titleSize}px">${escapeText(copy[title])}</h1>` : ""}
  ${body ? `<p style="font-size:${bodySize}px">${escapeText(copy[body])}</p>` : ""}</div>
</section>
${subtitles}`;
  });
  if (plan.logo) {
    const last = plan.scenes.at(-1).frames / fps;
    const unit = Math.min(width, height);
    clips.push(`<img id="end-logo" class="clip" data-track-index="4" data-start="${(durationInFrames - plan.scenes.at(-1).frames) / fps}" data-duration="${last}" src="assets/${files.get(plan.logo).name}" alt="" style="inset:12% auto auto 8.5%;width:${unit * .18}px;height:${unit * .08}px;object-fit:contain;object-position:left top">`);
  }
  for (const [id, path, volume] of [["music", plan.music, plan.voiceover ? .2 : .55], ["voice", plan.voiceover, 1]]) {
    if (path) clips.push(`<audio id="${id}" class="clip" data-start="0" data-duration="${seconds}" data-track-index="${id === "music" ? 2 : 3}" data-volume="${volume}" src="assets/${files.get(path).name}"${id === "music" ? " loop" : ""}></audio>`);
  }
  const sequenceScript = sequencePlayers.length ? `<script>
window.__hf = window.__hf || {};
window.__hf.buildReady = window.__hf.buildReady || {};
window.__hf.buildReady.studioSequences = (async () => {
  const players = ${JSON.stringify(sequencePlayers)};
  const fps = ${fps}, W = ${width}, H = ${height};
  const loaded = new Map();
  for (const p of players) {
    if (loaded.has(p.dir)) continue;
    const imgs = await Promise.all(Array.from({length: p.count}, async (_, idx) => {
      const img = new Image();
      img.src = "./assets/" + p.dir + "/frame-" + String(idx).padStart(6, "0") + ".png";
      await img.decode();
      return img;
    }));
    loaded.set(p.dir, imgs);
  }
  function drawCover(ctx, img) {
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const scale = Math.max(W / iw, H / ih);
    const sw = W / scale, sh = H / scale;
    const sx = (iw - sw) * 0.5, sy = (ih - sh) * 0.5;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
  }
  function renderAt(index) {
    for (const p of players) {
      const node = document.getElementById(p.element);
      if (!node) continue;
      const ctx = node.getContext("2d");
      const local = index - p.sceneStart;
      if (local < p.startFrame || local >= p.endFrame) {
        if (p.clearOutside) ctx.clearRect(0, 0, W, H);
        continue;
      }
      const imgs = loaded.get(p.dir);
      const img = imgs[Math.min(imgs.length - 1, Math.max(0, local - p.startFrame))];
      drawCover(ctx, img);
    }
  }
  renderAt(0);
  window.addEventListener("hf-seek", event => renderAt(Math.round(event.detail.time * fps)));
})();
</script>` : "";
  const rootBg = transparent ? "transparent" : ground;
  const mediaRule = transparent ? 'section[data-media="true"]{color:white;background:transparent}' :
    'section[data-media="true"]{color:white;background:linear-gradient(0deg,rgba(6,8,12,.88),rgba(6,8,12,.18))}';
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
@font-face{font-family:StudioLatin;src:url("assets/latin.woff2")}
@font-face{font-family:StudioKorean;src:url("assets/korean.woff2")}
body{margin:0;font-family:StudioLatin,StudioKorean,sans-serif;color:${ink}}
#main{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:${rootBg}}
section,img,video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
section{background:${rootBg};overflow:hidden}
${mediaRule}
.shape{position:absolute;right:-8%;top:-7%;width:68%;height:110%;border-radius:50%;background:repeating-radial-gradient(ellipse at 82% 55%,${ground} 0 23px,${accent} 27px 37px,${ground} 46px 57px)}
.words{position:absolute;left:10%;bottom:12%;width:80%;overflow-wrap:anywhere;white-space:pre-wrap}
h1,p{margin:0;line-height:1.23;letter-spacing:-.04em;text-shadow:0 1px 15px ${ground}30}
p{margin-top:.75em;line-height:1.45}
.subtitle{position:absolute;z-index:5;left:0;right:0;bottom:6.5%;text-align:center;white-space:pre-line;color:#fff4e4;line-height:1.24;pointer-events:none}
.subtitle span{display:inline-block;max-width:87%;background:#211816e6;border-radius:.2em;padding:.24em .32em}
</style><script src="assets/gsap.min.js"></script></head><body>
<div id="main" data-composition-id="main" data-width="${width}" data-height="${height}" data-fps="${fps}" data-start="0" data-duration="${seconds}">
${clips.join("\n")}
</div><script>
const timeline = gsap.timeline({paused:true});
document.querySelectorAll("section.clip").forEach(scene => {
  const start = Number(scene.dataset.start), duration = Number(scene.dataset.duration);
  timeline.fromTo(scene.querySelector(".words"), {y:26}, {y:0,duration:Math.min(.55,duration),ease:"power2.out"}, start);
  const shape = scene.querySelector(".shape");
  if (shape${cameraTweens.length ? ' && !shape.closest("[data-camera]")' : ""}) timeline.fromTo(shape, {x:0}, {x:-48,duration,ease:"none"}, start);
});${cameraTweens.length ? "\n" + cameraTweens.join("\n") : ""}
timeline.to({}, {duration:${seconds}}, 0);
window.__timelines = window.__timelines || {};
window.__timelines.main = timeline;
</script>${heroScript(heroScenes, metadata, {seed: plan.seed, quality, useMotion, transparent})}${sequenceScript}${effects.length ? `<script>
window.__hf = window.__hf || {};
window.__hf.buildReady = window.__hf.buildReady || {};
window.__hf.buildReady.studioEffects = import("./assets/cinematic-effects.mjs")
  .then(module => module.installCinematicEffects(${JSON.stringify({effects, fps, width, height})}));
window.__hf.buildReady.studioEffects.catch(() => {});
</script>` : ""}</body></html>`;
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

// Reusing the same generated project preserves edits made in the preview. A new
// plan, copy or asset gets a new snapshot without replacing the previous one.
async function snapshot(plan, copy, assetsDir, quality, alphaMode = "opaque") {
  const metadata = validatePlan(plan);
  const preflight = preflightRender(plan, "hyperframes", {metadata});
  const useMotion = preflight.backend === motionHeroBackend;
  validateCopy(plan, copy);
  checkLocalAssets(plan, assetsDir);
  const {files: media, sequenceMap} = sources(plan, assetsDir);
  const html = documentFor({plan, copy, files: media, sequenceMap, metadata, quality, useMotion, alphaMode});
  const root = resolve("private", plan.slug, "hyperframes");
  await mkdir(root, {recursive: true});
  const staging = await mkdtemp(join(root, ".build-"));
  try {
    const assets = join(staging, "assets");
    await mkdir(assets);
    const files = [...media.values(), ...hyperframesAssets(plan.style), ...(heroModels(plan).length ? heroRuntimeFiles(useMotion) : []),
      ...(plan.scenes.some(scene => scene.layers?.some(layer => layer.effects?.length)) ?
        [{name: "cinematic-effects.mjs", source: new URL("../src/effects/cinematic.mjs", import.meta.url)}] : [])];
    const hash = createHash("sha256").update(html);
    for (const {source, name, data} of files) {
      const file = join(assets, name);
      await mkdir(dirname(file), {recursive: true});
      if (data) await writeFile(file, data);
      else await copyFile(source, file, constants.COPYFILE_FICLONE);
      hash.update(`\n${name}\0${(await stat(file)).size}\0`);
      for await (const chunk of createReadStream(file)) hash.update(chunk);
    }
    await writeFile(join(staging, "index.html"), html);
    const dest = join(root, hash.digest("hex").slice(0, 20));
    const editedFiles = [];
    try {
      await rename(staging, dest);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
      if (!(await stat(join(dest, "index.html"), {throwIfNoEntry: false}))?.isFile()) throw error;
      for (const name of ["index.html", ...files.map(file => join("assets", file.name))]) {
        const [generated, sha256] = await Promise.all([staging, dest].map(dir => digest(join(dir, name))));
        if (generated !== sha256) editedFiles.push({file: relative(process.cwd(), join(dest, name)), sha256});
      }
    }
    return {dir: dest, editedFiles};
  } finally {
    await rm(staging, {recursive: true, force: true});
  }
}

export async function renderHyperframesSequence({plan, copy, assetsDir, rawDir, alphaMode = "opaque"}) {
  const {dir, editedFiles} = await snapshot(plan, copy, assetsDir, "export", alphaMode);
  // The receipt names video.json and copy.md as the only source, so hand edits cannot be delivered under it.
  if (editedFiles.length) {
    throw new PlanError("SNAPSHOT_EDITED", `The generated HyperFrames project was edited by hand: ${relative(process.cwd(), dir)}. Move the change into video.json or copy.md, or rename that folder, then deliver again.`,
      {files: editedFiles.map(({file}) => file)});
  }
  const {workers, jobMs} = renderTiers.export;
  await runHyperframesJob([
    "render", dir,
    "--format", "png-sequence",
    "--fps", String(plan.fps),
    "--output", resolve(rawDir),
    "--workers", String(workers),
    "--sdr",
    "--no-best-effort",
    "--browser-timeout", "30",
    "--player-ready-timeout", "30000",
    "--protocol-timeout", "30000",
  // Studio deliver reserves stdout for the JSON receipt.
  ], {timeoutMs: jobMs, stdout: process.stderr});
  return dir;
}

export async function renderHyperframes({plan, copy, assetsDir, output, preview = false, engineArgs = []}) {
  if (!preview && plan.requirements?.output && engineArgs.length) {
    throw new PlanError("UNSUPPORTED_PROFILE", "HyperFrames render flags cannot override a declared output profile");
  }
  const models = heroModels(plan).length;
  const hasSequences = planSequences(plan).length > 0;
  const verified = models || plan.narrationSync || hasSequences;
  if (verified && !preview && engineArgs.length) {
    throw new PlanError("UNSUPPORTED_PROFILE", "Hero3D, sequence and narrated exports use fixed HyperFrames capture settings");
  }
  const {dir, editedFiles} = await snapshot(plan, copy, assetsDir, preview ? "preview" : "export");
  console.log(`HyperFrames project: ${dir}`);
  if (editedFiles.length) {
    console.log(`이 폴더에서 직접 고친 파일을 사용합니다. video.json과 copy.md의 내용과 다를 수 있습니다.\n${editedFiles.map(({file}) => `  ${file}`).join("\n")}`);
  }
  if (preview) return runHyperframes(["preview", dir, ...engineArgs]);
  await mkdir(dirname(resolve(output)), {recursive: true});
  if (verified) {
    const staging = await mkdtemp(join(dirname(resolve(output)), ".hero-render-"));
    try {
      const file = join(staging, "result.mp4");
      const {workers, jobMs} = renderTiers.export;
      await runHyperframesJob(["render", dir, "--fps", String(plan.fps), "--output", file, "--workers", String(workers),
        "--no-best-effort", "--browser-timeout", "30", "--player-ready-timeout", "30000", "--protocol-timeout", "30000"], {timeoutMs: jobMs});
      const metadata = validatePlan(plan);
      verifyVideoExport(file, metadata, {keepAs: unverifiedPath(resolve(output))});
      if (plan.narrationSync) {
        verifyMp4Profile(file, {container: "mp4", codec: "h264", pixelFormat: "yuv420p", audio: "aac"},
          {audioSeconds: metadata.durationInFrames / metadata.fps});
      }
      await rename(file, resolve(output));
      return {editedFiles};
    } finally {
      await rm(staging, {recursive: true, force: true});
    }
  }
  // Fail on media Chrome cannot load. The default publishes a blank frame with exit code 0.
  runHyperframes(["render", dir, "--fps", String(plan.fps), "--output", resolve(output),
    ...(engineArgs.includes("--best-effort") ? [] : ["--no-best-effort"]), ...engineArgs]);
  return {editedFiles};
}

export { documentFor as buildHyperframesDocument };
