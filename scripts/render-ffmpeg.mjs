import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import { cameraEase, cameraPose } from "../src/prompt/camera.mjs";
import { effectSeed, random, scanSpacing } from "../src/effects/cinematic.mjs";
import { effectParameters } from "../src/prompt/techniques.mjs";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { checkLocalAssets } from "./local-assets.mjs";
import { preflightRender, verifyMp4Profile, unverifiedPath, verifyVideoExport } from "./render-preflight.mjs";
import { captionLayout, sceneTextLayout, textStyles } from "./render-ffmpeg-text.mjs";
import { loadSequenceAsset } from "./sequence-assets.mjs";

export { sceneTextLayout };

const even = (n) => Math.max(2, 2 * Math.round(n / 2));

// Inputs that change pixels without changing the plan or media: the FFmpeg
// build, this adapter's code and an explicit font. Previews bind to this key.
export function rendererFingerprint() {
  const hash = createHash("sha256").update(spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).stdout ?? "");
  for (const source of [
    "./render-ffmpeg.mjs", "./render-ffmpeg-text.mjs", "./sequence-assets.mjs",
    "../src/prompt/camera.mjs", "../src/prompt/techniques.mjs", "../src/effects/cinematic.mjs",
  ]) {
    hash.update(readFileSync(new URL(source, import.meta.url)));
  }
  return hash.update(process.env.VIDEO_STUDIO_FONT ?? "").digest("hex");
}

// A stalled FFmpeg must end in an error. SIGKILL also stops one that ignores SIGTERM.
function ffmpeg(cwd, args, frames) {
  // ponytail: fixed allowance per frame, watch FFmpeg progress if a real render needs longer
  const timeout = 600_000 + frames * 2_000;
  const run = spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], {
    cwd, encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout, killSignal: "SIGKILL",
  });
  if (run.error?.code === "ENOENT") throw new Error("Install FFmpeg with drawtext, libx264 and AAC support.");
  if (run.error?.code === "ETIMEDOUT") throw new Error(`FFmpeg did not finish within ${Math.round(timeout / 60_000)} minutes.`);
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`FFmpeg failed: ${run.stderr.trim() || run.signal}`);
}

function stageFont(cwd, family) {
  let source = process.env.VIDEO_STUDIO_FONT;
  if (!source && process.platform === "win32") {
    // Use native font files; some Windows FFmpeg builds cannot open WOFF.
    const directory = join(process.env.SystemRoot || "C:\\Windows", "Fonts");
    const sans = ["NotoSansKR-Regular.ttf", "malgun.ttf", "NotoSansKR-VF.ttf"];
    const serif = ["NotoSerifKR-Regular.ttf", "NotoSerifKR-VF.ttf", "batang.ttc"];
    const candidates = family === "serif" ? [...serif, ...sans] : [...sans, ...serif];
    source = candidates.map(name => join(directory, name)).find(path => existsSync(path));
    if (!source) {
      throw new Error("Install Noto Sans/Serif KR or the Windows Korean supplemental fonts, or set VIDEO_STUDIO_FONT to a TTF file.");
    }
  }

  const pkg = family === "serif" ? "noto-serif-kr" : "noto-sans-kr";
  const local = new URL(`../node_modules/@fontsource/${pkg}/files/${pkg}-korean-400-normal.woff`, import.meta.url);
  const file = `font-${family}`;
  if (source || existsSync(local)) {
    copyFileSync(source || local, join(cwd, file));
    return `fontfile=${file}`;
  }
  return `font=Noto ${family === "serif" ? "Serif" : "Sans"} CJK KR`;
}

// A single deterministic RGB plate gives each scene its own camera move, without a browser.
const unit = (n) => Math.max(0, Math.min(1, n));
function paint(style, x, y, aspect, offset) {
  if (style === "cinema") {
    // A rim-lit arc falls off into a cool shadow; preserve the foreground copy area.
    const edge = Math.hypot((x - 1.09 + offset) * aspect, y + 0.30) - 0.92;
    const rim = Math.exp(-Math.abs(edge) * 98);
    const haze = Math.exp(-Math.abs(edge) * 9);
    const shade = edge < 0 ? 0.12 : 0.32;
    const light = (0.38 + 0.62 * x) * (1.04 - 0.30 * y);
    return [10 + light * (158 * rim + 77 * haze),
      18 + light * (103 * rim + 66 * haze) + 11 * shade,
      29 + light * (54 * rim + 56 * haze) + 28 * shade];
  }
  if (style === "editorial") {
    // Engraved oval contours on warm paper, with a clear margin around the title.
    const r = Math.hypot((x - 1.04 + offset) * aspect, (y + 0.04) * 1.28);
    const stroke = Math.max(0, Math.cos(r * 100)) ** 6;
    const contour = (r < 0.78 ? 1 : 0) * unit((x - 0.16) * 3);
    const ink = contour * (0.2 + 0.8 * stroke);
    return [243 - ink * 106 - 10 * y, 233 - ink * 137 - 10 * y, 208 - ink * 121 - 8 * y];
  }
  // Overlapping cobalt, indigo and turquoise folded planes.
  const fold = x + (1 - y) * 0.73 + offset;
  if (fold > 1.45) return [123 - 29 * y, 208 - 24 * y, 193 - 22 * y];
  if (fold > 1.27) return [11, 102 + 43 * (fold - 1.27), 141];
  if (fold > 1.03) return [65 - 16 * y, 76 - 14 * y, 214 - 34 * y];
  return [28 - 12 * y, 43 - 17 * y, 125 - 43 * y];
}

function makePlate(cwd, style, w, h, index) {
  const header = Buffer.from(`P6\n${w} ${h}\n255\n`);
  const pixels = Buffer.allocUnsafe(header.length + 3 * w * h);
  header.copy(pixels);
  let pos = header.length;
  const offset = 0.06 * Math.sin(index * 1.7);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      for (const channel of paint(style, col / w, row / h, w / h, offset)) {
        pixels[pos++] = Math.round(channel);
      }
    }
  }
  writeFileSync(join(cwd, "backdrop.ppm"), pixels);
}

// Map a moving rectangle in the source onto the output frame. Subpixel interpolation
// keeps slow pans smooth, and each input frame retains its timestamp.
function cameraWindow(technique, frames) {
  // The perspective filter counts output frames from one.
  const linear = `((on-1)/${Math.max(1, frames - 1)})`;
  const progress = cameraEase(technique) === "none" ? linear : `(1-(1-${linear})^3)`;
  const start = cameraPose(technique, 0), end = cameraPose(technique, 1);
  const interpolate = (a, b) => a === b ? String(a) : `(${a}+(${b}-${a})*${progress})`;
  const zoom = interpolate(start.scale, end.scale);
  const offset = interpolate(start.xPercent, end.xPercent);
  const left = `(W-W/${zoom})*0.5-W*(${offset})/(100*${zoom})`;
  const top = `(H-H/${zoom})*0.5`;
  const right = `(${left})+W/${zoom}`;
  const bottom = `(${top})+H/${zoom}`;
  return `perspective=x0=${left}:y0=${top}:x1=${right}:y1=${top}:x2=${left}:y2=${bottom}:x3=${right}:y3=${bottom}:sense=source:eval=frame`;
}

// The expressions below mirror scanBand/scanLine and glassCenter/glassOffset/
// glassHighlight in src/effects/cinematic.mjs; the parity test decodes both.
export function scanFilter(p, time, enable, label, w, h) {
  const vertical = p.direction === "down" || p.direction === "up";
  const length = vertical ? h : w;
  const index = vertical ? "Y" : "X";
  const u = `((${index}+0.5)/${length})`;
  const along = p.direction === "up" || p.direction === "left" ? `(1-${u})` : u;
  const phase = `(${time}/${p.period})`;
  const d = `(${along}-(${-2 * p.width}+${1 + 4 * p.width}*(${phase}-floor(${phase}))))`;
  const band = `clip(${p.intensity}*(0.5*exp(-pow(${d}/${p.width},2))+0.5*exp(-pow(${d}/${0.12 * p.width},2))+lt(${d},0)*0.35*exp(${d}/${4 * p.width})),0,1)`;
  const line = `eq(mod(${index},${scanSpacing(length)}),0)*${p.lines * 0.35}`;
  // One straight-alpha layer equals a black scanline under the colored band.
  const alpha = `(1-(1-${line})*(1-st(0,${band})))`;
  const channel = value => `'st(1,${alpha});if(gt(ld(1),0),${value}*ld(0)/ld(1),0)'`;
  const [red, green, blue] = [1, 3, 5].map(i => parseInt(p.color.slice(i, i + 2), 16));
  return `split[${label}a][${label}b];[${label}b]scale=${vertical ? `2:${h}` : `${w}:2`},format=rgba,` +
    `geq=r=${channel(red)}:g=${channel(green)}:b=${channel(blue)}:a='255*${alpha.replace("st(0,", "(")}',` +
    `scale=${w}:${h}[${label}c];[${label}a][${label}c]overlay=format=gbrp:${enable}`;
}

// The lens maps and highlight are computed once in lens coordinates, then moved
// each frame by overlay onto a neutral map, like the HyperFrames lens element.
export function glassFilter(p, start, fps, enable, label, w, h, seed) {
  const radius = Math.round(p.radius * Math.min(w, h));
  const size = 2 * radius;
  // Overlay counts n from 1 on current FFmpeg; the timestamp is exact here.
  const phase = `(${2 * Math.PI}*(t-${start / fps})/${p.period})`;
  const x = `floor(${w}*(0.5+${p.travel * 0.32}*sin(${phase}+${2 * Math.PI * random(seed, 30)}))-${radius}+0.5)`;
  const y = `floor(${h}*(0.5+${p.travel * 0.22}*sin(2*${phase}+${2 * Math.PI * random(seed, 31)}))-${radius}+0.5)`;
  const place = `x='${x}':y='${y}':eval=frame:format=gbrp`;
  // ld(0), ld(1): pixel center relative to the lens center; ld(2): radius ratio.
  const lens = `st(0,X+0.5-${radius});st(1,Y+0.5-${radius});st(2,hypot(ld(0),ld(1))/${radius});`;
  const map = axis => `'${lens}clip(floor(128.5-ld(${axis})*clip((1-ld(2))/0.04,0,1)*${p.strength}*(0.12+0.6*pow(ld(2),4))),0,255)'`;
  const lit = `clip((-ld(0)-ld(1))/(${Math.SQRT2 * radius}*max(ld(2),0.000001)),0,1)`;
  const shine = `'${lens}floor(0.5+255*lt(ld(2),1)*clip(${p.highlight}*(exp(-pow((ld(2)-0.94)/0.045,2))*(0.35+0.65*${lit})+` +
    `0.18*exp(-(pow(ld(0)/${radius}+0.35,2)+pow(ld(1)/${radius}+0.45,2))/0.04)),0,1))'`;
  const once = `trim=end_frame=1,scale=${size}:${size}`;
  const [main, ...rest] = ["a", "b", "c", "d", "e", "f"].map(name => `[${label}${name}]`);
  const [mapX, mapY, shineSource, flatX, flatY] = rest;
  return `format=gbrp,split=6${main}${rest.join("")};` +
    `${mapX}${once},geq=r=${map(0)}:g=${map(0)}:b=${map(0)}:a=255[${label}mx];` +
    `${mapY}${once},geq=r=${map(1)}:g=${map(1)}:b=${map(1)}:a=255[${label}my];` +
    `${flatX}lutrgb=r=128:g=128:b=128[${label}nx];[${label}nx][${label}mx]overlay=${place}[${label}x];` +
    `${flatY}lutrgb=r=128:g=128:b=128[${label}ny];[${label}ny][${label}my]overlay=${place}[${label}y];` +
    `${shineSource}${once},format=rgba,geq=r=255:g=255:b=255:a=${shine}[${label}h];` +
    `${main}[${label}x][${label}y]displace=edge=smear:${enable}[${label}z];[${label}z][${label}h]overlay=${place}:${enable}`;
}

function stillInput(file) {
  const image2 = /\.(?:jpe?g|jfif|png|webp|bmp|tiff?|ppm)$/i.test(file);
  return ["-protocol_whitelist", "file,pipe", ...(image2 ? ["-f", "image2", "-pattern_type", "none"] : []), "-i", file];
}

// Stage contiguous 0-based PNG names in the render scratch folder so FFmpeg image2
// patterns never interpret literal `%` characters or non-zero start indices in user paths.
function stageSequenceFrames(cwd, folder, files) {
  const dir = join(cwd, folder);
  mkdirSync(dir, {recursive: true});
  files.forEach((source, i) => {
    const dest = join(dir, `frame-${String(i).padStart(6, "0")}.png`);
    // Hard links change source ctime and invalidate A/B comparisons.
    copyFileSync(source, dest, constants.COPYFILE_FICLONE);
  });
  return `${folder}/frame-%06d.png`;
}

export function logoBox(w, h) {
  const edge = Math.min(w, h);
  return { x: Math.round(w * 0.085), y: Math.round(h * 0.12), width: even(edge * 0.18), height: even(edge * 0.08) };
}

function effectFilter(effect, i, plan, sceneFrames, w, h) {
  const start = effect.startFrame ?? 0;
  const end = effect.endFrame ?? sceneFrames;
  const enable = `enable='gte(n,${start})*lt(n,${end})'`;
  const time = `((N-${start})/${plan.fps})`;
  switch (effect.kind) {
    case "tint": {
      const {color, opacity} = effect.parameters;
      return `drawbox=color=0x${color.slice(1)}@${opacity}:t=fill:${enable}`;
    }
    case "optical-scan":
      return scanFilter(effectParameters(effect), time, enable, `fx${i}`, w, h);
    case "liquid-glass":
      return glassFilter(effectParameters(effect), start, plan.fps, enable, `fx${i}`, w, h, effectSeed(plan.seed, effect.id));
    default:
      throw new Error(`No FFmpeg adapter for effect ${effect.kind}`);
  }
}

// drawtext has no fallback font and draws a crossed box for a character its font lacks.
function checkGlyphs(cwd, plan, copy, fonts) {
  const missing = new Set();
  const lookups = new Map();
  const check = (font, text) => {
    if (!text || !font.startsWith("fontfile=")) return;
    if (!lookups.has(font)) lookups.set(font, glyphLookup(join(cwd, font.slice(9))));
    const has = lookups.get(font);
    // Line wrapping turns every space into a plain one. HarfBuzz composes decomposed Hangul and drops invisible joiners.
    for (const character of has ? text.normalize("NFC") : "") {
      if (!/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(character) && !has(character)) missing.add(character);
    }
  };
  for (const scene of plan.scenes) {
    check(textStyles[plan.style].serif ? fonts.serif : fonts.sans, copy[scene.title]);
    for (const key of [scene.body, ...(scene.captions ?? []).map(cue => cue.key)]) check(fonts.sans, copy[key]);
  }
  if (missing.size) {
    const characters = [...missing];
    throw new PlanError("MISSING_GLYPH", `The font cannot draw ${characters.join(" ")}. Set VIDEO_STUDIO_FONT to a font file that has these characters, or change them in copy.md.`,
      {characters});
  }
}

// Undefined when the font cannot be read, for example a .ttc collection or a checkout without npm packages.
function glyphLookup(file) {
  try {
    const {parse} = createRequire(import.meta.url)("opentype.js");
    const data = readFileSync(file);
    const font = parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
    return character => font.charToGlyphIndex(character) > 0;
  } catch {
    return undefined;
  }
}

function probeClip(file) {
  const {stdout} = spawnSync("ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "v:0", "-show_entries",
    "format=format_name:stream=width,height,pix_fmt,color_space,color_transfer,color_primaries", "-of", "json", file], {encoding: "utf8", timeout: 30_000});
  const {format, streams} = JSON.parse(stdout || "{}");
  return {format: format?.format_name, ...streams?.[0]};
}

// Segments are joined without re-encoding, so each one needs the same range and matrix.
const rec709 = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709";
// ponytail: HDR and wide-gamut clips keep their own colours and tags, convert them when mixing them with SDR scenes matters
const keepColor = "scale=out_range=tv,format=yuv420p";
const keepsColor = clip => ["smpte2084", "arib-std-b67"].includes(clip?.color_transfer) || ["bt2020", "smpte432", "smpte431"].includes(clip?.color_primaries);
// Players read untagged HD as BT.709 while FFmpeg assumes BT.601.
const isUntaggedHd = clip => /^(?:yuv|nv|p0)/.test(clip?.pix_fmt ?? "") && [undefined, "unknown"].includes(clip.color_space) &&
  (clip.width >= 1280 || clip.height > 576);

// Looping an MPEG-TS (MTS, M2TS, TS) or AVI clip with B-frames never ends in FFmpeg, so loop a copy in Matroska.
function loopableVideo(cwd, file, format, index, scene, fps) {
  if (!["mpegts", "avi"].includes(format)) return file;
  const copy = `clip-${index}.mkv`;
  // One spare second keeps every frame a scene shorter than the clip needs.
  const remux = codec => ffmpeg(cwd, ["-protocol_whitelist", "file,pipe", "-i", file, "-map", "0:v:0",
    ...codec, "-t", String(scene.frames / fps + 1), copy], scene.frames);
  try {
    remux(["-c", "copy"]);
  } catch {
    // Matroska refuses packets without timestamps (AVI has none for B-frames). Decode those as a plain render would:
    // genpts would misplace frames, and without the plan rate FFmpeg may guess half of it.
    remux(["-vf", `fps=${fps}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "10"]);
  }
  return copy;
}

function sceneVideo({ cwd, scene, plan, copy, assetsDir, w, h, index, fonts, showText, logo, frames, skip, png }) {
  const { ink, accent, serif } = textStyles[plan.style];
  const visual = scene.image || scene.video || scene.sequence;
  const cover = [`scale=${w}:${h}:force_original_aspect_ratio=increase`, `crop=${w}:${h}`];
  let input, filters, clip;
  if (scene.sequence) {
    const seq = loadSequenceAsset({
      sequence: scene.sequence,
      verification: scene.verification,
      requiredFrames: scene.frames,
      fps: plan.fps,
      label: `${scene.id ?? `Scene ${index + 1}`} background`,
    }, assetsDir, plan.slug);
    const pattern = stageSequenceFrames(cwd, `seq-bg-${index}`, seq.frames);
    input = ["-framerate", String(plan.fps), "-start_number", "0", "-protocol_whitelist", "file,pipe", "-i", pattern];
    filters = [`fps=${plan.fps}`, ...cover];
  } else if (visual) {
    const file = join(assetsDir, visual);
    if (scene.video) clip = probeClip(file);
    input = scene.image ? stillInput(file) : ["-stream_loop", "-1", "-protocol_whitelist", "file,pipe",
      "-i", loopableVideo(cwd, file, clip.format, index, scene, plan.fps)];
    // Loop a decoded still, including images in containers (HEIF/AVIF). Looping
    // the input demuxer instead can spin forever on an ordinary single JPEG.
    filters = scene.image
      ? ["trim=end_frame=1", ...cover, "loop=loop=-1:size=1:start=0", `settb=1/${plan.fps}`, "setpts=N", `fps=${plan.fps}`]
      : [...(isUntaggedHd(clip) ? ["setparams=colorspace=bt709"] : []), `fps=${plan.fps}`, ...cover];
  } else {
    makePlate(cwd, plan.style, even(w * 0.5), even(h * 0.5), index);
    input = ["-framerate", String(plan.fps), "-loop", "1", "-i", "backdrop.ppm"];
    const drift = `n/${Math.max(1, scene.frames - 1)}`;
    filters = scene.technique ? [`scale=${w}:${h}:flags=bicubic`]
      : [`scale=${even(w * 1.10)}:${even(h * 1.10)}:flags=bicubic`, `crop=${w}:${h}:x='(iw-ow)*${drift}':y='(ih-oh)*(1-${drift})'`];
  }
  if (scene.technique && scene.technique !== "locked") filters.push(cameraWindow(scene.technique, scene.frames));

  const hasOverlays = (scene.layers ?? []).some(layer => layer.kind === "overlay");
  let nextInput = 1;
  let effectIndex = 0;
  let overlayIndex = 0;
  const graphChains = [];
  let currentPad = "0:v:0";

  if (!hasOverlays) {
    for (const effect of (scene.layers ?? []).flatMap(layer => layer.effects ?? [])) {
      filters.push(effectFilter(effect, effectIndex++, plan, scene.frames, w, h));
    }
  } else {
    filters.push(`settb=1/${plan.fps}`, "setpts=N");
    for (const layer of scene.layers ?? []) {
      if (layer.kind === "adjustment") {
        for (const effect of layer.effects ?? []) {
          filters.push(effectFilter(effect, effectIndex++, plan, scene.frames, w, h));
        }
      } else if (layer.kind === "overlay") {
        const start = layer.startFrame ?? 0;
        const end = layer.endFrame ?? scene.frames;
        const opacity = layer.opacity ?? 1;
        const seq = loadSequenceAsset({
          sequence: layer.sequence,
          verification: layer.verification,
          requiredFrames: end - start,
          fps: plan.fps,
          isOverlay: true,
          opacity,
          label: `Overlay ${layer.id}`,
        }, assetsDir, plan.slug);
        const pattern = stageSequenceFrames(cwd, `seq-ov-${index}-${overlayIndex}`, seq.frames);
        const inputId = nextInput++;
        input.push("-framerate", String(plan.fps), "-start_number", "0", "-protocol_whitelist", "file,pipe", "-i", pattern);
        const basePad = `vbase${overlayIndex}`;
        const ovPad = `vov${overlayIndex}`;
        const outPad = `vcmp${overlayIndex}`;
        graphChains.push(`[${currentPad}]${filters.join(",") || "null"}[${basePad}]`);
        filters = [];
        const alphaFilter = opacity < 1 ? `,colorchannelmixer=aa=${opacity}` : "";
        graphChains.push(`[${inputId}:v:0]${cover.join(",")},format=rgba${alphaFilter},settb=1/${plan.fps},setpts=N+${start}[${ovPad}]`);
        graphChains.push(`[${basePad}][${ovPad}]overlay=x=0:y=0:eof_action=pass:repeatlast=0:format=gbrp:enable='gte(n,${start})*lt(n,${end})'[${outPad}]`);
        currentPad = outPad;
        overlayIndex++;
      }
    }
  }

  const blocks = showText ? sceneTextLayout(scene, copy, plan.style, w, h) : [];
  if (blocks.length && visual) filters.push("drawbox=color=black@0.62:t=fill");
  filters.push("setsar=1");
  for (const [i, { role, lines, px, leading, x, y, travel }] of blocks.entries()) {
    const isTitle = role === "title";
    const font = isTitle && serif ? fonts.serif : fonts.sans;
    const color = visual ? (isTitle ? "ffffff" : "e6e5df") : (isTitle ? ink : accent);
    const enter = Math.max(1, Math.min(scene.frames / 3, plan.fps * 0.45));
    for (const [j, line] of lines.entries()) {
      // Each line has an explicit baseline spacing. Prompt text never enters the filter language.
      const file = `text-${i}-${j}.txt`;
      writeFileSync(join(cwd, file), line, { mode: 0o600 });
      const top = y + j * leading;
      filters.push(`drawtext=${font}:textfile=${file}:expansion=none:fontcolor=0x${color}:fontsize=${px}:x=${x}:y='${top}+${travel}*max(0,1-n/${enter})^2'`);
    }
  }
  if (showText) {
    for (const [i, cue] of (scene.captions ?? []).entries()) {
      const {size, text} = captionLayout(copy[cue.key], w, h);
      const file = `caption-${i}.txt`;
      writeFileSync(join(cwd, file), text, {mode: 0o600});
      const position = `x=(w-tw)/2:y=h-th-${Math.round(h * 0.065)}`;
      const box = `box=1:boxcolor=0x211816@0.90:boxborderw=${Math.max(2, Math.round(size * 0.32))}`;
      filters.push(`drawtext=${fonts.sans}:textfile=${file}:expansion=none:fontcolor=0xfff4e4:fontsize=${size}:line_spacing=${Math.round(size * 0.24)}:${position}:${box}:enable='gte(n,${cue.startFrame})*lt(n,${cue.endFrame})'`);
    }
  }
  // Drop leading frames only after every scene-clock expression has been evaluated.
  if (skip) filters.push(`trim=start_frame=${skip}`, "setpts=PTS-STARTPTS");
  const segment = `scene-${index}.${png ? "mov" : "mp4"}`;
  const color = png ? [] : [keepsColor(clip) ? keepColor : rec709];
  let stream;
  if (!hasOverlays && !logo) {
    stream = ["-map", "0:v:0", "-vf", [...filters, ...color].join(",")];
  } else {
    if (logo) {
      const box = logoBox(w, h);
      const logoInputId = nextInput++;
      input.push(...stillInput(join(assetsDir, logo)));
      graphChains.push(`[${currentPad}]${filters.join(",")}[base]`);
      graphChains.push(`[${logoInputId}:v:0]scale=${box.width}:${box.height}:force_original_aspect_ratio=decrease[logo]`);
      graphChains.push(`[base][logo]overlay=x=${box.x}:y=${box.y}:repeatlast=1:format=gbrp${color.map(filter => `,${filter}`).join("")}[out]`);
    } else {
      graphChains.push(`[${currentPad}]${[...filters, ...color].join(",")}[out]`);
    }
    stream = ["-filter_complex_threads", "2", "-filter_complex", graphChains.join(";"), "-map", "[out]"];
  }
  // A PNG delivery stays lossless RGB with one timescale tick per frame.
  const encode = png ? ["-c:v", "png", "-pix_fmt", "rgb24", "-video_track_timescale", String(plan.fps)]
    : ["-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", "-bf", "0", "-video_track_timescale", "90000"];
  ffmpeg(cwd, ["-filter_threads", "2", ...input, ...stream, "-an", "-frames:v", String(frames), ...encode, segment], frames);
  return segment;
}

// `profile` replaces the plan's MP4 output profile (e.g. editingProfile) and is always verified.
export function renderFFmpeg({ plan, copy, assetsDir, output, scale = 1, showText = true, maxFrames, sceneOffset = 0, startFrame = 0, profile: requested, allowHighRate = false, resolution }) {
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1) throw new Error("scale must be in (0, 1].");
  const metadata = validatePlan(plan, { allowHighRate, resolution });
  const { width, height, durationInFrames } = metadata;
  const {profile: planned} = preflightRender(plan, "ffmpeg", {metadata});
  const profile = requested ?? planned;
  const png = profile.codec === "png";
  validateCopy(plan, copy);
  checkLocalAssets(plan, assetsDir);
  if (maxFrames !== undefined && (!Number.isSafeInteger(maxFrames) || maxFrames < 1)) throw new Error("maxFrames must be a positive integer.");
  if (!Number.isSafeInteger(sceneOffset) || sceneOffset < 0) throw new Error("sceneOffset must be a nonnegative integer.");
  if (!Number.isSafeInteger(startFrame) || startFrame < 0 || startFrame >= durationInFrames) throw new Error("startFrame must be a frame of the plan.");
  const renderedFrames = Math.min(durationInFrames - startFrame, maxFrames ?? durationInFrames);
  const w = even(width * scale), h = even(height * scale);
  const target = resolve(output);
  mkdirSync(dirname(target), { recursive: true });
  const cwd = mkdtempSync(join(dirname(target), ".render-"));
  try {
    const needsFonts = showText && plan.scenes.some(scene => scene.title || scene.body || scene.captions?.length);
    const fonts = needsFonts ? { serif: stageFont(cwd, "serif"), sans: stageFont(cwd, "sans") } : null;
    if (fonts) checkGlyphs(cwd, plan, copy, fonts);
    const entries = [];
    let remaining = renderedFrames, skip = startFrame;
    for (const [i, scene] of plan.scenes.entries()) {
      if (skip >= scene.frames) {
        skip -= scene.frames;
        continue;
      }
      const frames = Math.min(remaining, scene.frames - skip);
      const logo = i === plan.scenes.length - 1 ? plan.logo : undefined;
      const segment = sceneVideo({ cwd, scene, plan, copy, assetsDir: resolve(assetsDir), w, h,
        index: sceneOffset + i, fonts, showText, logo, frames, skip, png });
      skip = 0;
      entries.push(`file ${segment}\nduration ${(frames / plan.fps).toFixed(9)}`);
      remaining -= frames;
      if (!remaining) break;
    }
    writeFileSync(join(cwd, "scenes.txt"), entries.join("\n") + "\n");
    const args = ["-f", "concat", "-safe", "1", "-i", "scenes.txt"];
    const duration = renderedFrames / plan.fps;
    const tracks = [];
    for (const [role, file] of [["music", plan.music], ["voiceover", plan.voiceover]]) {
      if (!file) continue;
      if (role === "music") args.push("-stream_loop", "-1");
      args.push("-protocol_whitelist", "file,pipe", "-i", resolve(assetsDir, file));
      const gain = role === "music" ? (plan.voiceover ? 0.2 : 0.55) : 1;
      tracks.push(`[${tracks.length + 1}:a:0]aresample=48000,aformat=channel_layouts=stereo,volume=${gain},apad[${role}]`);
    }
    if (tracks.length) {
      // An interval preview hears the same mix the full export plays at that point.
      const trim = startFrame ? `atrim=start=${(startFrame / plan.fps).toFixed(9)}:duration=${duration},asetpts=PTS-STARTPTS` : `atrim=duration=${duration}`;
      const mix = tracks.length === 2 ? "[music][voiceover]amix=inputs=2:normalize=0" : `[${plan.music ? "music" : "voiceover"}]anull`;
      args.push("-filter_complex", [...tracks, `${mix},alimiter=limit=0.97:level=0:latency=1,${trim}[audio]`].join(";"),
        "-map", "0:v:0", "-map", "[audio]", "-c:a", "aac", "-b:a", "192k");
    }
    const result = join(cwd, `result.${png ? "mov" : "mp4"}`);
    ffmpeg(cwd, [...args, "-c:v", "copy", ...(png ? ["-video_track_timescale", String(plan.fps)] : []), "-movflags", "+faststart", result], renderedFrames);
    if (requested || plan.requirements?.output || plan.narrationSync) {
      verifyMp4Profile(result, profile, {audioSeconds: plan.narrationSync ? duration : undefined});
    }
    if (plan.narrationSync) verifyVideoExport(result, {width: w, height: h, fps: plan.fps, durationInFrames: renderedFrames}, {keepAs: scale === 1 ? unverifiedPath(target) : undefined});
    renameSync(result, target);
    return target;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
