export const textStyles = {
  cinema: { ink: "fff2df", accent: "e5d6bf", serif: true, anchor: 0.66 },
  editorial: { ink: "29231c", accent: "534333", serif: true, anchor: 0.56 },
  bold: { ink: "fffce8", accent: "e6eea9", serif: false, anchor: 0.66 },
};
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Allow enough width for proportional Latin type, CJK syllables and emoji.
function emWidth(char) {
  if (char === " ") return 0.36;
  if (/^[ijl.,!:'|]$/.test(char)) return 0.42;
  if (/^[a-z0-9-]$/.test(char) && !/[mw]/.test(char)) return 0.68;
  return 1.05;
}

const lineWidth = (s) => Array.from(graphemes.segment(s), ({ segment }) => emWidth(segment)).reduce((a, b) => a + b, 0);

export function wrap(text, maxEm) {
  return text.split(/\r?\n/).flatMap((paragraph) => {
    const lines = [];
    let line = "", used = 0;
    for (const word of paragraph.trim().split(/\s+/)) {
      if (line && used + emWidth(" ") + lineWidth(word) <= maxEm) {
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

export function captionLayout(text, w, h) {
  const size = Math.max(1, Math.round(Math.min(w, h) * 0.042));
  return {size, text: wrap(text, w * 0.82 / size).join("\n")};
}

// Top edge of the tallest caption box in a scene. 1.7 em per line covers the font's own line height in both engines.
export function captionTop(scene, copy, w, h) {
  if (!scene.captions?.length) return h;
  return h * 0.935 - Math.max(...scene.captions.map(({key}) => {
    const {size, text} = captionLayout(copy[key], w, h);
    return size * (text.split("\n").length * 1.7 + 0.5);
  }));
}

export function sceneTextLayout(scene, copy, style, w, h) {
  const title = scene.title && copy[scene.title], body = scene.body && copy[scene.body];
  if (!title && !body) return [];
  const { anchor } = textStyles[style];
  const x = Math.round(w * 0.085);
  const short = Math.min(w, h);
  const gap = Math.round(short * 0.034);
  const bottom = Math.min(h * 0.91, captionTop(scene, copy, w, h) - gap);
  let size = Math.round(Math.min(short * 0.098, w * 0.085));
  while (size >= 1) {
    const blocks = [[title, size, "title"], [body, Math.max(1, Math.round(size * 0.48)), "body"]]
      .filter(([value]) => value)
      .map(([value, px, role]) => {
        const lines = wrap(value, w * 0.81 / px);
        const leading = Math.round(px * 1.28);
        return { role, lines, px, leading, height: px + (lines.length - 1) * leading,
          width: Math.max(...lines.map(lineWidth)) * px, travel: Math.round(px * 0.2) };
      });
    const total = blocks.reduce((sum, block) => sum + block.height, (blocks.length - 1) * gap);
    if (total <= Math.min(h * 0.78, bottom - h * 0.06)) {
      let top = Math.round(Math.min(bottom - total, h * anchor - total / 2));
      return blocks.map((block) => {
        const y = top;
        top += block.height + gap;
        return { ...block, x, y };
      });
    }
    size = Math.min(size - 1, Math.max(1, Math.floor(size * 0.92)));
  }
  throw new Error("Scene text exceeds the available frame. Split the copy across scenes.");
}
