import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { launchChrome } from "../.agents/skills/motionmaxxing/scripts/_cdp.mjs";
import { effectSeed, glassCenter, glassHighlight, glassOffset, random, sampleRain, sampleSnow, scanBand, scanLine } from "../src/effects/cinematic.mjs";
import { validatePlan } from "../src/prompt/plan.mjs";
import { requireRenderCapabilities } from "../src/prompt/render-contract.mjs";
import { discoverTechniques, effectParameters } from "../src/prompt/techniques.mjs";
import { isBrowserHeaded, localBrowser } from "./engine.mjs";
import { applyTechnique } from "./history.mjs";
import { glassFilter, scanFilter } from "./render-ffmpeg.mjs";

const exec = promisify(execFile);
const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
const haveFFmpeg = !spawnSync("ffmpeg", ["-version"]).error;
const cinematic = discoverTechniques().filter(entry => entry.presets);
const seed = effectSeed(7, "fx-a");

function sample(kind, params, frame, fps = 30) {
  const t = frame / fps;
  if (kind === "rain") return sampleRain(params, t, seed);
  if (kind === "snow") return sampleSnow(params, t, seed);
  if (kind === "optical-scan") return Array.from({length: 64}, (_, i) => scanBand(params, t, (i + 0.5) / 64) + scanLine(params, i, 64));
  const center = glassCenter(params, t, seed);
  return {center, rim: [glassOffset(params, 90, 40, 100), glassHighlight(params, -60, -70, 100)]};
}

const planWith = effect => ({schemaVersion: 1, seed: 0, slug: "fx-01", format: "square", style: "cinema", fps: 30,
  scenes: [{id: "s", kind: "card", frames: 30, title: "t", layers: [{id: "l", kind: "adjustment", effects: [{id: "e", ...effect}]}]}]});

function finite(value) {
  if (typeof value === "number") return Number.isFinite(value);
  if (value && typeof value === "object") return Object.values(value).every(finite);
  return true;
}

test("registry entries declare space, engines, bounded defaults and valid presets", () => {
  assert.deepEqual(cinematic.map(entry => [entry.id, entry.space, entry.engines.join()]), [
    ["rain", "screen", "hyperframes"], ["liquid-glass", "screen", "ffmpeg,hyperframes"],
    ["optical-scan", "screen", "ffmpeg,hyperframes"], ["snow", "world", "hyperframes"],
  ]);
  for (const entry of cinematic) {
    assert.deepEqual(Object.keys(entry.presets), entry.parameters.preset.values);
    for (const preset of [undefined, ...entry.parameters.preset.values]) {
      validatePlan(planWith({kind: entry.id, parameters: {preset, ...entry.presets[preset]}}));
      assert.equal(Object.values(effectParameters({kind: entry.id, parameters: {preset}})).includes(undefined), false);
    }
  }
  assert.equal(effectParameters({kind: "rain", parameters: {preset: "storm", wind: -0.5}}).wind, -0.5);
  assert.equal(effectParameters({kind: "rain", parameters: {preset: "storm"}}).drops, 0.9);
  assert.equal(effectParameters({kind: "rain"}).drops, 0.5);
});

test("plans reject unknown, out-of-range and non-member effect parameters", () => {
  for (const parameters of [{density: 2}, {gravity: 1}, {preset: "hail"}, {wind: Number.NaN}]) {
    assert.throws(() => validatePlan(planWith({kind: "snow", parameters})), /INVALID|unknown field/i, JSON.stringify(parameters));
  }
});

test("apply keeps a chosen preset effective", () => {
  const plan = {...planWith({kind: "tint", parameters: {color: "#000000", opacity: 0}}), engine: "hyperframes"};
  delete plan.scenes[0].layers;
  applyTechnique(plan, 1, {technique: "rain", parameters: {preset: "storm"}});
  assert.deepEqual(plan.scenes[0].layers[0].effects[0].parameters, {preset: "storm"});
  assert.equal(effectParameters(plan.scenes[0].layers[0].effects[0]).drops, 0.9);
});

test("unsupported engines fail with the eligible engines", () => {
  const plan = planWith({kind: "rain"});
  assert.throws(() => requireRenderCapabilities(plan, "ffmpeg", validatePlan(plan)),
    error => error.code === "UNSUPPORTED_EFFECT" && error.details.eligible.join() === "hyperframes");
});

test("every preset samples finite, non-empty frames that ignore seek order", () => {
  const frames = Array.from({length: 150}, (_, i) => i * 3);
  const shuffled = [...frames].sort((a, b) => random(99, a) - random(99, b));
  for (const entry of cinematic) {
    for (const preset of [undefined, ...entry.parameters.preset.values]) {
      const params = effectParameters({kind: entry.id, parameters: {preset}});
      const ordered = frames.map(frame => JSON.stringify(sample(entry.id, params, frame)));
      const sought = new Map(shuffled.map(frame => [frame, JSON.stringify(sample(entry.id, params, frame))]));
      assert.deepEqual(frames.map(frame => sought.get(frame)), ordered, `${entry.id} ${preset}`);
      for (const frame of frames) assert.ok(finite(sample(entry.id, params, frame)), `${entry.id} frame ${frame}`);
      const late = sample(entry.id, params, 300);
      if (entry.id === "rain") assert.ok(late.drops.length > 20 && late.streaks.length > 20);
      if (entry.id === "snow") assert.ok(late.length > 100);
      if (entry.id === "optical-scan") assert.ok(frames.some(frame => Math.max(...sample(entry.id, params, frame)) > 0.2));
      if (entry.id === "liquid-glass") assert.notDeepEqual(sample(entry.id, params, 0).center, sample(entry.id, params, 45).center);
    }
  }
  const rain = effectParameters({kind: "rain", parameters: {buildUp: 4}});
  assert.ok(sampleRain(rain, 0.5, seed).drops.length < sampleRain(rain, 4, seed).drops.length, "drops accumulate");
  assert.ok(sampleRain({...rain, drips: 1}, 6, seed).drops.some(drop => drop.running && drop.y > drop.y0), "drops run");
});

async function decode(filter, width, height, frames) {
  const {stdout} = await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=gray:s=${width}x${height}:r=30`,
    "-vf", `format=gbrp,${filter}`, "-frames:v", String(frames), "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
  {encoding: "buffer", maxBuffer: 64 * 1024 * 1024});
  return stdout;
}

test("FFmpeg scan and lens filters match the sampled formulas", {skip: !haveFFmpeg}, async () => {
  const [w, h] = [64, 48];
  const scan = {...effectParameters({kind: "optical-scan"}), color: "#ffffff", lines: 0};
  const scanned = await decode(scanFilter(scan, "(N/30)", "enable=1", "fx0", w, h), w, h, 12);
  for (let frame = 0; frame < 12; frame++) {
    for (let row = 0; row < h; row++) {
      const value = scanned[3 * (frame * w * h + row * w + 5)];
      const expected = 128 + (255 - 128) * scanBand(scan, frame / 30, (row + 0.5) / h);
      assert.ok(Math.abs(value - expected) <= 3, `scan frame ${frame} row ${row}: ${value} vs ${expected}`);
    }
  }
  // A lens over a horizontal ramp shifts each sampled column by the offset.
  const [gw, gh] = [256, 128];
  const glass = {...effectParameters({kind: "liquid-glass"}), radius: 0.3, strength: 1, highlight: 0};
  const {stdout: lensed} = await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=black:s=${gw}x${gh}:r=30`,
    "-vf", `format=gbrp,geq=r='X':g='X':b='X',${glassFilter(glass, 0, 30, "enable=1", "fx0", gw, gh, seed)}`,
    "-frames:v", "8", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], {encoding: "buffer"});
  const radius = Math.round(glass.radius * gh);
  for (const frame of [0, 7]) {
    const center = glassCenter(glass, frame / 30, seed);
    const [left, top] = [Math.round(center.x * gw - radius), Math.round(center.y * gh - radius)];
    for (const [dx, dy] of [[0.6, 0], [-0.85, 0.05], [0, 0], [0.3, -0.5]]) {
      const [x, y] = [left + Math.floor(radius * (1 + dx)), top + Math.floor(radius * (1 + dy))];
      const [ox] = glassOffset(glass, x - left + 0.5 - radius, y - top + 0.5 - radius, radius);
      const value = lensed[3 * (frame * gw * gh + y * gw + x)];
      assert.ok(Math.abs(value - (x + Math.round(ox))) <= 1, `lens frame ${frame} at ${x},${y}: ${value} vs ${x + ox}`);
    }
  }
});

async function draft(t, ...args) {
  const cwd = await mkdtemp(join(tmpdir(), "studio-effects-"));
  t.after(() => rm(cwd, {recursive: true, force: true, maxRetries: 5}));
  const env = {...process.env, HYPERFRAMES_NO_TELEMETRY: "1"};
  const run = (...command) => exec(process.execPath, [studio, ...command], {cwd, env, timeout: 300_000});
  await run("make", "문구: 예시", "--slug", "fx-01", "--format", "square", "--fps", "25", "--draft", ...args);
  const file = join(cwd, "private", "fx-01", "video.json");
  const plan = JSON.parse(await readFile(file, "utf8"));
  plan.seed = 7;
  return {cwd, run, plan, save: () => writeFile(file, JSON.stringify(plan))};
}

async function rgbFrames(file, size) {
  const {stdout} = await exec("ffmpeg", ["-v", "error", "-i", file, "-vf", `scale=${size}:${size}`, "-pix_fmt", "rgb24",
    "-f", "rawvideo", "pipe:1"], {encoding: "buffer", maxBuffer: 64 * 1024 * 1024});
  const bytes = size * size * 3;
  return Array.from({length: stdout.length / bytes}, (_, i) => stdout.subarray(i * bytes, (i + 1) * bytes));
}
const meanDiff = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
// Contrast of the green channel, so a flat colored frame reads as zero.
function range(frame) {
  let min = 255, max = 0;
  for (let i = 1; i < frame.length; i += 3) [min, max] = [Math.min(min, frame[i]), Math.max(max, frame[i])];
  return max - min;
}

test("FFmpeg renders lens and scan only inside their windows, identically on repeat", {skip: !haveFFmpeg, timeout: 300_000}, async t => {
  const {cwd, run, plan, save} = await draft(t);
  const scene = plan.scenes[0];
  scene.frames = 8;
  const output = join(cwd, "out", "fx-01", "ffmpeg.mp4");
  const render = async layers => {
    scene.layers = layers;
    await save();
    await run("render", "fx-01");
    return rgbFrames(output, 128);
  };
  const baseline = await render(undefined);
  const layers = [{id: "fx", kind: "adjustment", effects: [
    {id: "lens", kind: "liquid-glass", startFrame: 2, endFrame: 6, parameters: {preset: "bubble", radius: 0.3}},
    {id: "scan", kind: "optical-scan", startFrame: 2, endFrame: 6, parameters: {period: 0.3}},
  ]}];
  const first = await render(layers);
  assert.deepEqual(await render(layers), first);
  assert.equal(first.length, 8);
  first.forEach((frame, i) => {
    assert.ok(range(frame) > 60, `frame ${i} is not blank`);
    if (i >= 2 && i < 6) assert.ok(meanDiff(frame, baseline[i]) > 3, `frame ${i} shows the effects`);
    // Outside the window only RGB conversion and inter-frame coding residue remain.
    else assert.ok(meanDiff(frame, baseline[i]) < 1, `frame ${i} is untouched`);
  });
});

// Opt-in: needs Chrome (HYPERFRAMES_BROWSER_PATH) and renders all four effects.
test("HyperFrames renders every effect and repeats its pixels across shuffled seeks",
  {skip: process.env.STUDIO_VERIFY_EFFECTS !== "1", timeout: 600_000}, async t => {
    const {cwd, run, plan, save} = await draft(t, "--engine", "hyperframes");
    await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=0x283848:s=64x64", "-frames:v", "1",
      join(cwd, "public", "fx-01", "flat.png")]);
    const kinds = ["rain", "liquid-glass", "optical-scan", "snow"];
    const settings = {rain: {buildUp: 0}, "optical-scan": {period: 0.25}};
    plan.scenes = kinds.map((kind, i) => ({id: `shot-${i + 1}`, kind: "image", image: "flat.png", frames: 6,
      layers: [{id: `fx-${i + 1}`, kind: "adjustment", effects: [{id: `effect-${i + 1}`, kind, startFrame: 1, parameters: settings[kind]}]}]}));
    await save();
    await run("render", "fx-01");
    const frames = await rgbFrames(join(cwd, "out", "fx-01", "hyperframes.mp4"), 180);
    assert.equal(frames.length, 24);
    // Each effect starts on its scene's second frame over a flat still and is visible from the third.
    frames.forEach((frame, i) => {
      if (i % 6 > 1) assert.ok(range(frame) > 20, `frame ${i} shows ${kinds[Math.floor(i / 6)]}`);
      else if (i % 6 === 0) assert.ok(range(frame) < 3, `frame ${i} precedes the effect window`);
    });

    const snapshots = join(cwd, "private", "fx-01", "hyperframes");
    const page = join(snapshots, (await readdir(snapshots))[0], "index.html");
    const headed = isBrowserHeaded();
    process.env.CHROME_PATH = localBrowser(process.env, {gui: headed});
    const chrome = await launchChrome({headless: !headed, args: ["--allow-file-access-from-files"]});
    t.after(() => chrome.close());
    const tab = await chrome.newPage();
    await tab.goto(pathToFileURL(page).href, {timeout: 15_000});
    const states = await tab.eval(`(async () => {
      await window.__hf.buildReady.studioEffects;
      const states = [];
      for (const index of [1, 3, 5, 7, 9, 13, 17, 20, 23, 17, 5, 23, 9, 1, 20, 13, 7, 3]) {
        window.dispatchEvent(new CustomEvent("hf-seek", {detail: {time: index / 25, waitUntil() {}}}));
        // Hidden overlays keep stale pixels; only the visible one is captured.
        states.push([...document.querySelectorAll("[id^=fx-]")].filter(node => node.style.visibility === "visible")
          .map(node => node.id + (node.toDataURL ? node.toDataURL() : node.style.transform)).join("|"));
      }
      return states;
    })()`);
    assert.deepEqual(states.slice(9), [states[6], states[2], states[8], states[4], states[0], states[7], states[5], states[3], states[1]]);
    assert.equal(new Set(states.slice(0, 9)).size, 9);
  });
