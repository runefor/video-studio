// Seeded cinematic effects. Every sample is a pure function of the effect-local
// time, the effect seed and its resolved parameters: no clock, Math.random or
// state carried between frames, so any seek order produces the same frame.
// Original Studio implementation; positions are normalized and sizes scale with
// the short edge, so previews and exports share one look. This module has no
// imports and is served verbatim to HyperFrames.

function mix(h) {
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

// Uniform in [0, 1) for a seed and integer keys.
export function random(seed, ...keys) {
  let h = mix((seed ^ 0x2545f491) >>> 0);
  for (const key of keys) h = mix((h + Math.imul(key | 0, 0x9e3779b1)) >>> 0);
  return h / 4294967296;
}

// Each effect gets its own stream from the plan seed and its stable id.
export function effectSeed(planSeed, id) {
  let h = 0x811c9dc5;
  for (const char of id) h = Math.imul(h ^ char.charCodeAt(0), 0x01000193);
  return mix((h ^ planSeed) >>> 0);
}

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const smooth = (a, b, x) => { const u = clamp((x - a) / (b - a)); return u * u * (3 - 2 * u); };
const frac = x => x - Math.floor(x);
const TAU = 2 * Math.PI;

// Screen-space surface drops, accumulating over `buildUp` seconds, some running
// down as drips, plus falling streaks at three pseudo-depths. Not a fluid simulation.
export function sampleRain(p, t, seed) {
  const drops = [];
  const count = Math.round(p.drops * 240);
  for (let i = 0; i < count; i++) {
    const first = p.buildUp * random(seed, 1, i);
    if (t < first) continue;
    const life = 5 + 7 * random(seed, 2, i);
    const g = Math.floor((t - first) / life);
    const age = t - first - g * life;
    const size = random(seed, 3, i, g) ** 3;
    const x = random(seed, 4, i, g), y0 = random(seed, 5, i, g) * 1.1 - 0.05;
    let y = y0, running = false;
    if (size > 0.3 && random(seed, 6, i, g) < p.drips) {
      const tau = Math.max(0, age - 0.5 - 2.5 * random(seed, 7, i, g));
      y += 0.5 * p.speed * tau * tau;
      running = tau > 0;
    }
    const r = (0.004 + 0.016 * size) * smooth(0, 0.15, age);
    if (y - r > 1.05) continue;
    drops.push({x, y, y0, r, running, alpha: 1 - smooth(life - 0.6, life, age), key: mix((seed ^ (i * 65536 + g)) >>> 0)});
  }
  const streaks = [];
  const lines = Math.round(p.streaks * 360);
  for (let j = 0; j < lines; j++) {
    const z = 1 + Math.floor(3 * random(seed, 10, j));
    const length = (0.05 + 0.05 * random(seed, 11, j)) * p.speed / z;
    const fall = random(seed, 12, j) + t * p.speed * (2.2 + 0.6 * random(seed, 13, j)) / z;
    const g = Math.floor(fall);
    const y = (fall - g) * (1 + length);
    const x = random(seed, 14, j, g) * 1.2 - 0.1 + p.wind * 0.3 * y;
    streaks.push({x, y, dx: p.wind * 0.3 * length, length, z, alpha: 0.55 / z});
  }
  return {drops, streaks};
}

// World-space flakes in a projected volume with a static camera: depth sets
// parallax speed, size and defocus. Far flakes come first in paint order.
export function sampleSnow(p, t, seed) {
  const flakes = [];
  const count = Math.round(p.density * 900);
  const focus = 0.6 + 5.4 * p.focus;
  for (let k = 0; k < count; k++) {
    const z = 0.6 + 5.4 * Math.sqrt(random(seed, 20, k));
    const fall = p.speed * (0.1 + 0.06 * random(seed, 21, k)) / z;
    const y = frac(random(seed, 22, k) + t * fall) * 1.1 - 0.05;
    const sway = 0.02 * Math.sin(t * (0.6 + 0.8 * random(seed, 23, k)) + TAU * random(seed, 24, k));
    const x = frac(random(seed, 25, k) + (p.wind * 0.12 * t + sway) / z) * 1.1 - 0.05;
    const r = (0.006 + 0.008 * random(seed, 26, k)) / z;
    const blur = Math.abs(1 / z - 1 / focus) * 0.02;
    flakes.push({x, y, z, r, blur, alpha: p.opacity * (1.1 - z / 6) / (1 + blur / r)});
  }
  return flakes.sort((a, b) => b.z - a.z);
}

// Screen-space scan band and scanlines along one axis. `u` is the normalized
// pixel center along the motion axis. FFmpeg evaluates the same formula.
export function scanBand(p, t, u) {
  const w = p.width;
  const along = p.direction === "up" || p.direction === "left" ? 1 - u : u;
  const head = -2 * w + (1 + 4 * w) * frac(t / p.period);
  const d = along - head;
  const glow = Math.exp(-((d / w) ** 2)) * 0.5 + Math.exp(-((d / (0.12 * w)) ** 2)) * 0.5;
  return clamp(p.intensity * (glow + (d < 0 ? 0.35 * Math.exp(d / (4 * w)) : 0)));
}
export const scanSpacing = length => Math.max(2, Math.round(length / 270));
export const scanLine = (p, index, length) => index % scanSpacing(length) === 0 ? p.lines * 0.35 : 0;

// Screen-space liquid lens drifting on a Lissajous path. Offsets are in pixels
// and point to where the lens samples the image beneath it.
export function glassCenter(p, t, seed) {
  const phase = TAU * t / p.period;
  return {
    x: 0.5 + p.travel * 0.32 * Math.sin(phase + TAU * random(seed, 30)),
    y: 0.5 + p.travel * 0.22 * Math.sin(2 * phase + TAU * random(seed, 31)),
  };
}
export function glassOffset(p, dx, dy, radius) {
  const r = Math.hypot(dx, dy) / radius;
  if (r >= 1) return [0, 0];
  // The offset fades out over the outer 4% so the edge stays smooth at any scale.
  const k = p.strength * (0.12 + 0.6 * r ** 4) * clamp((1 - r) / 0.04);
  return [-dx * k, -dy * k];
}
export function glassHighlight(p, dx, dy, radius) {
  const r = Math.hypot(dx, dy) / radius;
  if (r >= 1) return 0;
  const lit = clamp((-dx - dy) / (Math.SQRT2 * radius * Math.max(r, 1e-6)));
  const ring = Math.exp(-(((r - 0.94) / 0.045) ** 2)) * (0.35 + 0.65 * lit);
  const gloss = 0.18 * Math.exp(-(((dx / radius + 0.35) ** 2 + (dy / radius + 0.45) ** 2) / 0.04));
  return clamp(p.highlight * (ring + gloss));
}

// Browser side: canvas drawing and the HyperFrames seek binding.

function drawRain(ctx, {drops, streaks}, p, width, height) {
  const unit = Math.min(width, height);
  ctx.lineCap = "round";
  for (const s of streaks) {
    const x = s.x * width, y = s.y * height;
    const gradient = ctx.createLinearGradient(x - s.dx * width, y - s.length * height, x, y);
    gradient.addColorStop(0, "rgba(205,218,232,0)");
    gradient.addColorStop(1, `rgba(205,218,232,${s.alpha * p.opacity})`);
    ctx.strokeStyle = gradient;
    ctx.lineWidth = Math.max(1, unit * 0.0022 / s.z);
    ctx.beginPath();
    ctx.moveTo(x - s.dx * width, y - s.length * height);
    ctx.lineTo(x, y);
    ctx.stroke();
  }
  for (const d of drops) {
    const x = d.x * width, y = d.y * height, r = d.r * unit, a = d.alpha * p.opacity;
    if (r < 0.5) continue;
    if (d.running && y - d.y0 * height > r) {
      // The trail is a thin film with beads left behind by the drop.
      ctx.strokeStyle = `rgba(225,235,245,${0.1 * a})`;
      ctx.lineWidth = r * 0.5;
      ctx.beginPath(); ctx.moveTo(x, d.y0 * height); ctx.lineTo(x, y - r); ctx.stroke();
      for (let b = 0, by = d.y0 * height; by < y - 2 * r; b++, by += unit * 0.03) {
        const br = r * 0.3 * random(d.key, 40, b);
        ctx.fillStyle = `rgba(235,242,250,${0.35 * a})`;
        ctx.beginPath(); ctx.arc(x + r * 0.2 * (random(d.key, 41, b) - 0.5), by, br, 0, TAU); ctx.fill();
      }
    }
    // A backlit drop: dark refracting rim, brighter lower half, one specular.
    const stretch = d.running ? 1.25 : 0.9 + 0.1 * random(d.key, 42);
    const body = ctx.createRadialGradient(x, y + r * 0.3, 0, x, y, r);
    body.addColorStop(0, `rgba(255,255,255,${0.2 * a})`);
    body.addColorStop(0.6, `rgba(225,232,240,${0.08 * a})`);
    body.addColorStop(0.88, `rgba(0,0,0,${0.28 * a})`);
    body.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = body;
    ctx.beginPath(); ctx.ellipse(x, y, r, r * stretch, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = `rgba(255,255,255,${0.28 * a})`;
    ctx.lineWidth = Math.max(0.6, r * 0.14);
    ctx.beginPath(); ctx.ellipse(x, y, r * 0.66, r * stretch * 0.66, 0, Math.PI * 0.25, Math.PI * 0.75); ctx.stroke();
    ctx.fillStyle = `rgba(255,255,255,${0.85 * a})`;
    ctx.beginPath(); ctx.ellipse(x - r * 0.35, y - r * 0.4 * stretch, r * 0.2, r * 0.13, -0.6, 0, TAU); ctx.fill();
  }
}

function drawSnow(ctx, flakes, width, height) {
  const unit = Math.min(width, height);
  for (const f of flakes) {
    const x = f.x * width, y = f.y * height, r = (f.r + f.blur) * unit;
    const core = f.r / (f.r + f.blur);
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, Math.max(r, 0.5));
    gradient.addColorStop(0, `rgba(255,255,255,${f.alpha})`);
    gradient.addColorStop(core * 0.6, `rgba(250,252,255,${f.alpha * 0.85})`);
    gradient.addColorStop(1, "rgba(250,252,255,0)");
    ctx.fillStyle = gradient;
    ctx.beginPath(); ctx.arc(x, y, Math.max(r, 0.5), 0, TAU); ctx.fill();
  }
}

function drawScan(ctx, p, t, width, height) {
  const vertical = p.direction === "down" || p.direction === "up";
  const length = vertical ? height : width;
  const [red, green, blue] = [1, 3, 5].map(i => parseInt(p.color.slice(i, i + 2), 16));
  for (let i = 0; i < length; i++) {
    const line = scanLine(p, i, length);
    const band = scanBand(p, t, (i + 0.5) / length);
    const [x, y, w, h] = vertical ? [0, i, width, 1] : [i, 0, 1, height];
    if (line) { ctx.fillStyle = `rgba(0,0,0,${line})`; ctx.fillRect(x, y, w, h); }
    if (band) { ctx.fillStyle = `rgba(${red},${green},${blue},${band})`; ctx.fillRect(x, y, w, h); }
  }
}

// One element per lens: a backdrop displacement filter plus a canvas highlight.
async function prepareGlass(effect, width, height) {
  const document = globalThis.document;
  const radius = Math.round(effect.params.radius * Math.min(width, height));
  const size = 2 * radius;
  const map = document.createElement("canvas");
  const shine = document.createElement("canvas");
  map.width = map.height = shine.width = shine.height = size;
  const mapData = map.getContext("2d").createImageData(size, size);
  const shineData = shine.getContext("2d").createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - radius, dy = y + 0.5 - radius, i = 4 * (y * size + x);
      const [ox, oy] = glassOffset(effect.params, dx, dy, radius);
      mapData.data.set([clamp(Math.round(128 + ox), 0, 255), clamp(Math.round(128 + oy), 0, 255), 128, 255], i);
      shineData.data.set([255, 255, 255, Math.round(255 * glassHighlight(effect.params, dx, dy, radius))], i);
    }
  }
  map.getContext("2d").putImageData(mapData, 0, 0);
  shine.getContext("2d").putImageData(shineData, 0, 0);
  const href = map.toDataURL("image/png");
  const image = new globalThis.Image();
  image.src = href;
  await image.decode();
  const id = `${effect.element}-filter`;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("style", "position:absolute;width:0;height:0");
  svg.innerHTML = `<filter id="${id}" x="0" y="0" width="${size}" height="${size}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feImage href="${href}" x="0" y="0" width="${size}" height="${size}" preserveAspectRatio="none" result="map"/><feDisplacementMap in="SourceGraphic" in2="map" scale="255" xChannelSelector="R" yChannelSelector="G"/></filter>`;
  document.body.append(svg);
  const lens = document.getElementById(effect.element);
  Object.assign(lens.style, {width: `${size}px`, height: `${size}px`, borderRadius: "50%", backdropFilter: `url(#${id})`});
  shine.style.cssText = "width:100%;height:100%;display:block";
  lens.append(shine);
  return radius;
}

export function installCinematicEffects({effects, fps, width, height}) {
  const document = globalThis.document;
  const radii = new Map();
  function renderAt(index) {
    for (const effect of effects) {
      const node = document.getElementById(effect.element);
      const local = index - effect.sceneStart;
      const active = local >= effect.startFrame && local < effect.endFrame;
      node.style.visibility = active ? "visible" : "hidden";
      if (!active) continue;
      const t = (local - effect.startFrame) / fps;
      if (effect.kind === "liquid-glass") {
        const radius = radii.get(effect.element), center = glassCenter(effect.params, t, effect.seed);
        // Whole pixels, as FFmpeg places the same map.
        node.style.transform = `translate(${Math.round(center.x * width - radius)}px,${Math.round(center.y * height - radius)}px)`;
        continue;
      }
      const ctx = node.getContext("2d");
      ctx.clearRect(0, 0, width, height);
      if (effect.kind === "rain") drawRain(ctx, sampleRain(effect.params, t, effect.seed), effect.params, width, height);
      else if (effect.kind === "snow") drawSnow(ctx, sampleSnow(effect.params, t, effect.seed), width, height);
      else drawScan(ctx, effect.params, t, width, height);
    }
  }
  return Promise.all(effects.filter(effect => effect.kind === "liquid-glass")
    .map(async effect => radii.set(effect.element, await prepareGlass(effect, width, height))))
    .then(() => {
      renderAt(0);
      globalThis.addEventListener("hf-seek", event => renderAt(Math.round(event.detail.time * fps)));
    });
}
