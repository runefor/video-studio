import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { cameraPose } from "../src/prompt/camera.mjs";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
const styles = {
  cinema: { ink: "fff2df", accent: "e5d6bf", serif: true, anchor: 0.66 },
  editorial: { ink: "29231c", accent: "534333", serif: true, anchor: 0.56 },
  bold: { ink: "fffce8", accent: "e6eea9", serif: false, anchor: 0.66 },
};
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const even = (n) => Math.max(2, 2 * Math.round(n / 2));

// Allow enough width for proportional Latin type, CJK syllables and emoji.
function emWidth(char) {
  if (char === " ") return 0.36;
  if (/^[ijl.,!:'|]$/.test(char)) return 0.42;
  if (/^[a-z0-9-]$/.test(char) && !/[mw]/.test(char)) return 0.68;
  return 1.05;
}

function wrap(text, maxEm) {
  const width = (s) => Array.from(graphemes.segment(s), ({ segment }) => emWidth(segment)).reduce((a, b) => a + b, 0);
  return text.split(/\r?\n/).flatMap((paragraph) => {
    const lines = [];
    let line = "", used = 0;
    for (const word of paragraph.trim().split(/\s+/)) {
      if (line && used + emWidth(" ") + width(word) <= maxEm) {
        line += " ";
        used += emWidth(" ");
      } else if (line) {
        lines.push(line);
        line = "";
        used = 0;
      }
      for (const { segment } of graphemes.segment(word)) {
        if (used + emWidth(segment) > maxEm && line) {
          lines.push(line);
          line = "";
          used = 0;
        }
        line += segment;
        used += emWidth(segment);
      }
    }
    return [...lines, line];
  });
}

function typography(title, body, w, h, anchor) {
  const short = Math.min(w, h);
  const gap = Math.round(short * 0.034);
  let size = Math.round(Math.min(short * 0.098, w * 0.085));
  while (size >= 1) {
    const blocks = [[title, size], [body, Math.max(1, Math.round(size * 0.48))]]
      .filter(([value]) => value)
      .map(([value, px]) => {
        const lines = wrap(value, w * 0.81 / px);
        const leading = Math.round(px * 1.28);
        return { lines, px, leading, height: px + (lines.length - 1) * leading };
      });
    const total = blocks.reduce((sum, block) => sum + block.height, (blocks.length - 1) * gap);
    if (total <= h * 0.78) {
      let top = Math.round(Math.min(h * 0.91 - total, h * anchor - total / 2));
      return blocks.map((block) => {
        const y = top;
        top += block.height + gap;
        return { ...block, y };
      });
    }
    size = Math.min(size - 1, Math.max(1, Math.floor(size * 0.92)));
  }
  throw new Error("Scene text exceeds the available frame. Split the copy across scenes.");
}

function ffmpeg(cwd, args) {
  const run = spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], {
    cwd, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
  });
  if (run.error?.code === "ENOENT") throw new Error("Install FFmpeg with drawtext, libx264 and AAC support.");
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`FFmpeg failed: ${run.stderr.trim() || run.signal}`);
}

function stageFont(cwd, family) {
  const pkg = family === "serif" ? "noto-serif-kr" : "noto-sans-kr";
  const local = new URL(`../node_modules/@fontsource/${pkg}/files/${pkg}-korean-400-normal.woff`, import.meta.url);
  const file = `font-${family}`;
  if (process.env.VIDEO_STUDIO_FONT || existsSync(local)) {
    copyFileSync(process.env.VIDEO_STUDIO_FONT || local, join(cwd, file));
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
  const progress = `((on-1)/${Math.max(1, frames - 1)})`;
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

function sceneVideo({ cwd, scene, plan, copy, assetsDir, w, h, index, fonts, showText }) {
  const { ink, accent, serif, anchor } = styles[plan.style];
  const visual = scene.image || scene.video;
  let input, filters;
  if (visual) {
    input = ["-stream_loop", "-1", "-protocol_whitelist", "file,pipe", "-i", join(assetsDir, visual)];
    filters = [`fps=${plan.fps}`, `scale=${w}:${h}:force_original_aspect_ratio=increase`, `crop=${w}:${h}`];
  } else {
    makePlate(cwd, plan.style, even(w * 0.5), even(h * 0.5), index);
    input = ["-framerate", String(plan.fps), "-loop", "1", "-i", "backdrop.ppm"];
    const drift = `n/${Math.max(1, scene.frames - 1)}`;
    filters = scene.technique ? [`scale=${w}:${h}:flags=bicubic`]
      : [`scale=${even(w * 1.10)}:${even(h * 1.10)}:flags=bicubic`, `crop=${w}:${h}:x='(iw-ow)*${drift}':y='(ih-oh)*(1-${drift})'`];
  }
  if (scene.technique && scene.technique !== "locked") filters.push(cameraWindow(scene.technique, scene.frames));
  if (showText && visual) filters.push("drawbox=color=black@0.62:t=fill");
  filters.push("setsar=1");
  const x = Math.round(w * 0.085);
  const blocks = showText ? typography(copy[scene.title], scene.body && copy[scene.body], w, h, anchor) : [];
  for (const [i, { lines, px, leading, y }] of blocks.entries()) {
    const font = i === 0 && serif ? fonts.serif : fonts.sans;
    const color = visual ? (i ? "e6e5df" : "ffffff") : (i ? accent : ink);
    const enter = Math.max(1, Math.min(scene.frames / 3, plan.fps * 0.45));
    const travel = Math.round(px * 0.2);
    for (const [j, line] of lines.entries()) {
      // Each line has an explicit baseline spacing. Prompt text never enters the filter language.
      const file = `text-${i}-${j}.txt`;
      writeFileSync(join(cwd, file), line, { mode: 0o600 });
      const top = y + j * leading;
      filters.push(`drawtext=${font}:textfile=${file}:expansion=none:fontcolor=0x${color}:fontsize=${px}:x=${x}:y='${top}+${travel}*max(0,1-n/${enter})^2'`);
    }
  }
  const segment = `scene-${index}.mp4`;
  ffmpeg(cwd, ["-filter_threads", "2", ...input, "-map", "0:v:0", "-an", "-vf", filters.join(","),
    "-frames:v", String(scene.frames), "-c:v", "libx264", "-threads", "2", "-preset", "veryfast",
    "-crf", "19", "-pix_fmt", "yuv420p", "-bf", "0", "-video_track_timescale", "90000", segment]);
  return segment;
}

export function renderFFmpeg({ plan, copy, assetsDir, output, scale = 1, showText = true }) {
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1) throw new Error("scale must be in (0, 1].");
  const { width, height, durationInFrames } = validatePlan(plan);
  validateCopy(plan, copy);
  const w = even(width * scale), h = even(height * scale);
  const target = resolve(output);
  mkdirSync(dirname(target), { recursive: true });
  const cwd = mkdtempSync(join(dirname(target), ".render-"));
  try {
    const fonts = showText ? { serif: stageFont(cwd, "serif"), sans: stageFont(cwd, "sans") } : null;
    const entries = plan.scenes.map((scene, index) => {
      const segment = sceneVideo({ cwd, scene, plan, copy, assetsDir: resolve(assetsDir), w, h, index, fonts, showText });
      return `file ${segment}\nduration ${(scene.frames / plan.fps).toFixed(9)}`;
    });
    writeFileSync(join(cwd, "scenes.txt"), entries.join("\n") + "\n");
    const args = ["-f", "concat", "-safe", "1", "-i", "scenes.txt"];
    const duration = durationInFrames / plan.fps;
    const tracks = [];
    for (const [role, file] of [["music", plan.music], ["voiceover", plan.voiceover]]) {
      if (!file) continue;
      if (role === "music") args.push("-stream_loop", "-1");
      args.push("-protocol_whitelist", "file,pipe", "-i", resolve(assetsDir, file));
      const gain = role === "music" ? (plan.voiceover ? 0.2 : 0.55) : 1;
      tracks.push(`[${tracks.length + 1}:a:0]aresample=48000,aformat=channel_layouts=stereo,volume=${gain},apad[${role}]`);
    }
    if (tracks.length) {
      const mix = tracks.length === 2 ? "[music][voiceover]amix=inputs=2:normalize=0" : `[${plan.music ? "music" : "voiceover"}]anull`;
      args.push("-filter_complex", [...tracks, `${mix},alimiter=limit=0.97:level=0:latency=1,atrim=duration=${duration}[audio]`].join(";"),
        "-map", "0:v:0", "-map", "[audio]", "-c:a", "aac", "-b:a", "192k");
    }
    ffmpeg(cwd, [...args, "-c:v", "copy", "-movflags", "+faststart", "result.mp4"]);
    renameSync(join(cwd, "result.mp4"), target);
    return target;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
