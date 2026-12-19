import {createHash} from "node:crypto";
import {mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {discoverTechniques} from "../src/prompt/techniques.mjs";
import {exampleParameters} from "./history.mjs";
import {renderFFmpeg, rendererFingerprint} from "./render-ffmpeg.mjs";

// One scene change per FFmpeg-executable registry entry. An effect starts a
// little after the cut so its clip shows the frame before and after it.
function examples() {
  return discoverTechniques("ffmpeg").flatMap(entry => {
    if (entry.kind === "camera") return [[entry.id, {technique: entry.id}]];
    const parameters = exampleParameters(entry);
    if (Object.entries(entry.parameters).some(([name, rule]) => rule.required && parameters[name] === undefined)) return [];
    return [[entry.id, {layers: [{id: "example-layer", kind: "adjustment", effects: [{id: "example-effect", kind: entry.id, startFrame: 15, parameters}]}]}]];
  });
}

// Original coastal illustration. The beacon, distant sun and foreground headland
// give the viewer three distinct points to follow through each camera move.
function drawCoast() {
  const w = 960, h = 540;
  const pixels = Buffer.alloc(w * h * 3);
  function span(y, left, right, color) {
    const start = Math.max(0, Math.ceil(left)), end = Math.min(w, Math.ceil(right));
    if (start < end) pixels.fill(Buffer.from(color), (y * w + start) * 3, (y * w + end) * 3);
  }
  function polygon(points, color) {
    for (let y = 0; y < h; y++) {
      const xs = [];
      for (let i = 0; i < points.length; i++) {
        const [x1, y1] = points[i], [x2, y2] = points[(i + 1) % points.length];
        if ((y1 > y) !== (y2 > y)) xs.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i < xs.length; i += 2) span(y, xs[i], xs[i + 1], color);
    }
  }

  for (let y = 0; y < h; y++) {
    const t = y / 312;
    span(y, 0, w, y < 312 ? [119 + t * 126, 190 + t * 38, 208 - t * 33] : [52, 147, 161]);
    const sun = Math.sqrt(52 ** 2 - (y - 138) ** 2);
    if (sun > 0) span(y, 695 - sun, 695 + sun, [255, 225, 140]);
  }
  polygon([[0, 312], [144, 263], [230, 278], [393, 225], [562, 271], [680, 249], [863, 301], [959, 291], [959, 314], [0, 314]], [111, 158, 158]);
  polygon([[0, 312], [206, 282], [274, 296], [358, 270], [542, 315]], [78, 128, 133]);
  for (let y = 325; y < h; y += 17) {
    const start = (y * 19) % 103;
    for (let x = start; x < w; x += 103) span(y, x, x + 16 + y % 27, [155, 201, 188]);
  }

  const ivory = [253, 239, 200], red = [223, 85, 58], slate = [37, 63, 71];
  polygon([[309, 183], [342, 183], [361, 382], [288, 382]], ivory);
  polygon([[305, 226], [346, 226], [352, 279], [300, 279]], red);
  polygon([[321, 302], [330, 302], [330, 323], [321, 323]], slate);
  polygon([[303, 177], [348, 177], [348, 187], [303, 187]], slate);
  polygon([[311, 151], [340, 151], [340, 177], [311, 177]], slate);
  polygon([[315, 154], [336, 154], [336, 171], [315, 171]], [255, 207, 105]);
  polygon([[302, 151], [325, 128], [349, 151]], red);
  polygon([[0, 308], [137, 337], [231, 353], [358, 359], [403, 378], [542, 409], [574, 436], [756, 484], [819, 540], [0, 540]], slate);
  polygon([[0, 375], [165, 402], [265, 432], [435, 462], [526, 501], [687, 540], [0, 540]], [22, 47, 57]);
  return Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), pixels]);
}

export function makeTechniqueClips(directory) {
  // Publish each render atomically and reuse it until the artwork, examples,
  // renderer code or FFmpeg build changes.
  const changes = Object.fromEntries(examples());
  const hash = createHash("sha256").update(readFileSync(new URL(import.meta.url)))
    .update(rendererFingerprint()).update(JSON.stringify(changes));
  const relative = `clips/${hash.digest("hex").slice(0, 16)}`;
  const folder = join(directory, relative);
  const ids = Object.keys(changes);
  const paths = Object.fromEntries(ids.map(id => [id, `${relative}/${id}.mp4`]));
  const missing = ids.filter(id => {
    const file = statSync(join(directory, paths[id]), {throwIfNoEntry: false});
    return !file?.isFile() || file.size === 0;
  });
  if (!missing.length) return paths;

  mkdirSync(folder, {recursive: true});
  const work = mkdtempSync(join(folder, ".coast-"));
  try {
    writeFileSync(join(work, "coast.ppm"), drawCoast());
    for (const technique of missing) {
      const scene = {id: "example", kind: "image", frames: 50, title: "caption", image: "coast.ppm", ...changes[technique]};
      const plan = {schemaVersion: 1, seed: 0, slug: "technique-example", style: "cinema", fps: 25, format: "landscape", scenes: [scene]};
      renderFFmpeg({
        plan, copy: {caption: "등대"}, assetsDir: work, output: join(work, `${technique}.mp4`),
        showText: false, scale: 0.25,
      });
    }
    for (const technique of missing) renameSync(join(work, `${technique}.mp4`), join(directory, paths[technique]));
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
  return paths;
}
