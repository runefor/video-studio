import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { constants, copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { cameraPose } from "../src/prompt/camera.mjs";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { runEngine } from "./engine.mjs";

const colors = {
  cinema: ["#10171c", "#fff4dd", "#a98159"],
  editorial: ["#f3eee3", "#221d1c", "#a84033"],
  bold: ["#202db2", "#fffbed", "#c7d875"],
};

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
  return files;
}

function documentFor(plan, copy, files, {width, height, durationInFrames, fps}) {
  const [ground, ink, accent] = colors[plan.style];
  const seconds = durationInFrames / fps;
  const cameraTweens = [];
  let frames = 0;
  const clips = plan.scenes.map(({title, body, frames: count, image, video, technique}, i) => {
    const start = frames / fps;
    frames += count;
    const timing = `class="clip" data-start="${start}" data-duration="${count / fps}"`;
    const path = video ?? image;
    const src = path ? `src="assets/${files.get(path).name}"` : "";
    const media = video ? `<video id="video-${i}" ${timing} data-track-index="0" ${src} muted playsinline></video>` :
      image ? `<img id="image-${i}" ${timing} data-track-index="0" ${src} alt="">` : "";
    let shape = path ? "" : `<div class="shape" style="transform:rotate(${i * 17 - 21}deg)"></div>`;
    if (technique) {
      const id = `${video ? "video" : image ? "image" : "camera"}-${i}`;
      if (!path) shape = `<div id="${id}" data-camera style="position:absolute;inset:0">${shape}</div>`;
      const from = cameraPose(technique, 0);
      const to = { ...cameraPose(technique, count > 1 ? 1 : 0), duration: (count - 1) / fps, ease: "none" };
      cameraTweens.push(`timeline.fromTo("#${id}", ${JSON.stringify(from)}, ${JSON.stringify(to)}, ${start});`);
    }
    const titleSize = title ? Math.min(109, Math.floor((width * .78) / Math.ceil(Math.sqrt([...copy[title]].length * 1.45)))) : 0;
    const bodySize = body ? Math.min(48, Math.floor((width * .78) / Math.ceil(Math.sqrt([...copy[body]].length * 1.6)))) : 0;
    return `${media}
<section id="scene-${i}" ${timing} data-track-index="1" data-track-kind="graphics" data-media="${Boolean(path)}"${path && !title && !body ? ' style="background:transparent"' : ""}>
  ${shape}
  <div class="words">${title ? `<h1 style="font-size:${titleSize}px">${escapeText(copy[title])}</h1>` : ""}
  ${body ? `<p style="font-size:${bodySize}px">${escapeText(copy[body])}</p>` : ""}</div>
</section>`;
  });
  if (plan.logo) {
    const last = plan.scenes.at(-1).frames / fps;
    const unit = Math.min(width, height);
    clips.push(`<img id="end-logo" class="clip" data-track-index="4" data-start="${(durationInFrames - plan.scenes.at(-1).frames) / fps}" data-duration="${last}" src="assets/${files.get(plan.logo).name}" alt="" style="inset:12% auto auto 8.5%;width:${unit * .18}px;height:${unit * .08}px;object-fit:contain;object-position:left top">`);
  }
  for (const [id, path, volume] of [["music", plan.music, plan.voiceover ? .2 : .55], ["voice", plan.voiceover, 1]]) {
    if (path) clips.push(`<audio id="${id}" class="clip" data-start="0" data-duration="${seconds}" data-track-index="${id === "music" ? 2 : 3}" data-volume="${volume}" src="assets/${files.get(path).name}"${id === "music" ? " loop" : ""}></audio>`);
  }
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
@font-face{font-family:StudioLatin;src:url("assets/latin.woff2")}
@font-face{font-family:StudioKorean;src:url("assets/korean.woff2")}
body{margin:0;font-family:StudioLatin,StudioKorean,sans-serif;color:${ink}}
#main{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:${ground}}
section,img,video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
section{background:${ground};overflow:hidden}
section[data-media="true"]{color:white;background:linear-gradient(0deg,rgba(6,8,12,.88),rgba(6,8,12,.18))}
.shape{position:absolute;right:-8%;top:-7%;width:68%;height:110%;border-radius:50%;background:repeating-radial-gradient(ellipse at 82% 55%,${ground} 0 23px,${accent} 27px 37px,${ground} 46px 57px)}
.words{position:absolute;left:10%;bottom:12%;width:80%;overflow-wrap:anywhere;white-space:pre-wrap}
h1,p{margin:0;line-height:1.23;letter-spacing:-.04em;text-shadow:0 1px 15px ${ground}30}
p{margin-top:.75em;line-height:1.45}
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
</script></body></html>`;
}

// Reusing the same generated project preserves edits made in the preview. A new
// plan, copy or asset gets a new snapshot without replacing the previous one.
async function snapshot(plan, copy, assetsDir) {
  const metadata = validatePlan(plan);
  validateCopy(plan, copy);
  const media = sources(plan, assetsDir);
  const html = documentFor(plan, copy, media, metadata);
  const root = resolve("private", plan.slug, "hyperframes");
  await mkdir(root, {recursive: true});
  const staging = await mkdtemp(join(root, ".build-"));
  try {
    const assets = join(staging, "assets");
    await mkdir(assets);
    const font = plan.style === "cinema" ? "noto-serif-kr" : "noto-sans-kr";
    const fontDir = new URL(`../node_modules/@fontsource/${font}/`, import.meta.url);
    const files = [
      ...media.values(),
      {source: new URL("../.agents/skills/motionmaxxing/runtime/vendor/gsap.min.js", import.meta.url), name: "gsap.min.js"},
      {source: new URL("LICENSE", fontDir), name: "FONT-LICENSE.txt"},
      ...["latin", "korean"].map(subset => ({source: new URL(`files/${font}-${subset}-400-normal.woff2`, fontDir), name: subset + ".woff2"})),
    ];
    const hash = createHash("sha256").update(html);
    for (const {source, name} of files) {
      const file = join(assets, name);
      await copyFile(source, file, constants.COPYFILE_FICLONE);
      hash.update(`\n${name}\0${(await stat(file)).size}\0`);
      for await (const chunk of createReadStream(file)) hash.update(chunk);
    }
    await writeFile(join(staging, "index.html"), html);
    const dest = join(root, hash.digest("hex").slice(0, 20));
    try {
      await rename(staging, dest);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
      if (!(await stat(join(dest, "index.html"), {throwIfNoEntry: false}))?.isFile()) throw error;
    }
    return dest;
  } finally {
    await rm(staging, {recursive: true, force: true});
  }
}

export async function renderHyperframes({plan, copy, assetsDir, output, preview = false, engineArgs = []}) {
  const dir = await snapshot(plan, copy, assetsDir);
  console.log(`HyperFrames project: ${dir}`);
  if (preview) return runEngine("hyperframes", ["preview", dir, ...engineArgs]);
  await mkdir(dirname(resolve(output)), {recursive: true});
  return runEngine("hyperframes", ["render", dir, "--fps", String(plan.fps), "--output", resolve(output), ...engineArgs]);
}
