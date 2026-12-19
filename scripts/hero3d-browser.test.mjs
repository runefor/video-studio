import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { launchChrome } from "../.agents/skills/motionmaxxing/scripts/_cdp.mjs";
import { isBrowserHeaded, localBrowser } from "./engine.mjs";
import { createHash } from "node:crypto";
import { heroGlb, heroManifest } from "./test-fixtures/hero-model.mjs";

const exec = promisify(execFile);
const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
const legacy = fileURLToPath(new URL("../.agents/skills/motionmaxxing/", import.meta.url));
const mime = {".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css"};

async function serve(t, roots) {
  const server = createServer(async (req, res) => {
    const [, mount, ...path] = new URL(req.url, "http://localhost").pathname.split("/");
    try {
      const root = roots[mount];
      if (!Object.hasOwn(roots, mount)) throw new Error("Unknown fixture");
      const file = resolve(root, ...path.map(decodeURIComponent));
      const inside = relative(root, file);
      if (inside.startsWith("..") || isAbsolute(inside)) throw new Error("Invalid fixture path");
      const data = await readFile(file);
      res.writeHead(200, {"Content-Type": mime[extname(file)] ?? "application/octet-stream"});
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

const enabled = process.env.STUDIO_VERIFY_HERO3D === "1";
const verifyMotion = process.env.STUDIO_VERIFY_MOTION === "1";
for (const useMotion of [false, true]) {
  const name = useMotion ? "released Motion Core captures deterministic Hero3D frames in HyperFrames" :
    "real HyperFrames render and legacy demo preserve Hero3D pixels across shuffled seeks";
  test(name, {skip: !enabled || (useMotion && !verifyMotion), timeout: 120_000}, t => verifyHero(t, useMotion));
}

async function verifyHero(t, useMotion) {
  const headed = isBrowserHeaded();
  const browserPath = localBrowser(process.env, {gui: false});
  const inspectBrowserPath = localBrowser(process.env, {gui: headed});
  assert.ok(browserPath && inspectBrowserPath, "Install Chrome or set HYPERFRAMES_BROWSER_PATH");
  const cwd = await mkdtemp(join(tmpdir(), "studio-hero-browser-"));
  t.after(() => rm(cwd, {recursive: true, force: true, maxRetries: 5}));
  const slug = "hero-01";
  const env = {...process.env, HYPERFRAMES_BROWSER_PATH: browserPath, HYPERFRAMES_NO_TELEMETRY: "1"};
  const run = (...args) => exec(process.execPath, [studio, ...args], {cwd, env, timeout: 80_000});
  await run("make", "문구: 테스트", "--slug", slug, "--engine", "hyperframes", "--format", "square", "--fps", "25", "--draft");
  const planFile = join(cwd, "private", slug, "video.json");
  const plan = JSON.parse(await readFile(planFile, "utf8"));
  if (useMotion) plan.requirements = {backend: "hero3d-webgl2-motion", tools: {motion: "0.1.0"}};
  // The first shot references the GLB through its pinned bundle manifest, the second uses the plain path
  // and the third is a procedural preset with a spatial camera track.
  const manifest = heroManifest(heroGlb());
  const pinned = {path: "prop/manifest.json", sha256: createHash("sha256").update(manifest).digest("hex")};
  plan.scenes = [
    {asset: "prop/asset.glb", rotationY: [-35, 48], manifest: pinned},
    {asset: "prop/asset.glb", rotationY: [160, 96]},
    {preset: "product-reveal", rotationY: [0, 40]},
  ].map((layer, i) => ({
    id: `scene-${i + 1}`, kind: "card", frames: 6, layers: [{id: `hero-${i + 1}`, kind: "model", ...layer}],
  }));
  const asset = join(cwd, "public", slug, "prop", "asset.glb");
  await mkdir(join(cwd, "public", slug, "prop"));
  await writeFile(asset, heroGlb());
  await writeFile(join(cwd, "public", slug, "prop", "manifest.json"), manifest);
  await writeFile(planFile, JSON.stringify(plan));

  const preflight = JSON.parse((await run("preflight", slug, "--json")).stdout);
  assert.equal(preflight.backend, useMotion ? "hero3d-webgl2-motion" : "hero3d-webgl2");
  if (useMotion) assert.equal(preflight.tools.motion, "0.1.0");
  await run("render", slug);
  const movie = join(cwd, "out", slug, "hyperframes.mp4");
  const {stdout: decoded} = await exec("ffmpeg", ["-v", "error", "-i", movie, "-vf", "scale=96:96",
    "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], {encoding: "buffer"});
  const frameSize = 96 * 96 * 3;
  assert.equal(decoded.length, 18 * frameSize);
  for (const index of [0, 5, 6, 11, 12, 17]) {
    const frame = decoded.subarray(index * frameSize, (index + 1) * frameSize);
    let colored = 0;
    for (let i = 0; i < frame.length; i += 3) if (frame[i] > frame[i + 2] + 12) colored++;
    assert.ok(colored > 20, `Frame ${index} has a visible PBR model in the exported MP4`);
  }
  assert.notDeepEqual(decoded.subarray(0, frameSize), decoded.subarray(6 * frameSize, 7 * frameSize));
  assert.notDeepEqual(decoded.subarray(6 * frameSize, 7 * frameSize), decoded.subarray(12 * frameSize, 13 * frameSize));
  const original = await readFile(movie);
  await rm(asset);
  await assert.rejects(run("render", slug), /MISSING_ASSET/);
  assert.deepEqual(await readFile(movie), original);

  const snapshots = join(cwd, "private", slug, "hyperframes");
  const generated = join(snapshots, (await readdir(snapshots))[0]);
  const origin = await serve(t, {generated, legacy});
  process.env.CHROME_PATH = inspectBrowserPath;
  const chrome = await launchChrome({headless: !headed, args: ["--use-angle=swiftshader"]});
  t.after(() => chrome.close());
  const page = await chrome.newPage();
  await page.goto(origin + "/generated/index.html", {timeout: 7000});
  const seeks = [0, 5, 6, 11, 12, 17, 5, 0, 17, 12, 11, 6];
  const result = await page.eval(`(async () => {
    await window.__hf.buildReady.studioHero3d;
    const frames = [];
    for (const index of ${JSON.stringify(seeks)}) {
      const waits = [];
      window.dispatchEvent(new CustomEvent("hf-seek", {detail: {time: index / 25, waitUntil: p => waits.push(p)}}));
      if (waits.length !== 1) throw Error("Missing frame readiness");
      await Promise.all(waits);
      const canvas = document.querySelector("#hero-" + Math.floor(index / 6));
      const buffer = await (await fetch(canvas.toDataURL())).arrayBuffer();
      frames.push(Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))).join(","));
    }
    if (${useMotion}) {
      const pixelCanvas = document.querySelector("#hero-0");
      const rendered = pixelCanvas.getContext("2d")?.getImageData(0, 0, pixelCanvas.width, pixelCanvas.height).data;
      const painted = rendered?.some((byte, index) => index % 4 === 3 && byte !== 0);
      window.dispatchEvent(new Event("pagehide"));
      return {frames, painted};
    }
    const canvas = document.querySelector("#hero-0");
    const gl = canvas.getContext("webgl2");
    const other = document.querySelector("#hero-1").getContext("webgl2");
    const lost = new Promise(resolve => canvas.addEventListener("webglcontextlost", resolve, {once: true}));
    gl.getExtension("WEBGL_lose_context").loseContext();
    await lost;
    const waits = [];
    window.dispatchEvent(new CustomEvent("hf-seek", {detail: {time: 0, waitUntil: p => waits.push(p)}}));
    const failed = await Promise.all(waits).then(() => null, error => error.code);
    window.dispatchEvent(new Event("pagehide"));
    return {frames, disposed: gl.isContextLost() && other.isContextLost(), failed};
  })()`);
  const firstPass = Object.fromEntries(seeks.slice(0, 6).map((index, i) => [index, result.frames[i]]));
  assert.equal(new Set(Object.values(firstPass)).size, 6);
  assert.deepEqual(result.frames.slice(6), seeks.slice(6).map(index => firstPass[index]));
  if (useMotion) {
    assert.equal(result.painted, true);
    return;
  }
  assert.equal(result.disposed, true);
  assert.equal(result.failed, "DEVICE_LOST");

  await page.goto(origin + "/legacy/examples/3d-hero/index.html", {timeout: 7000});
  const old = await page.eval(`(async () => {
    await window.__ready;
    const canvas = document.querySelector("#gl");
    window.__seek(0.4); const first = canvas.toDataURL();
    window.__seek(2.4); const cut = canvas.toDataURL();
    window.__seek(0.4); return {moved: first !== cut, repeated: canvas.toDataURL() === first};
  })()`);
  assert.deepEqual(old, {moved: true, repeated: true});
}
