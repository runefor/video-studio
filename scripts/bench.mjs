// Renders synthetic fixtures, times them and checks decoded frames. Raw results go to
// out/bench/<run>/ (git-ignored). A fixture whose tool or browser is absent is "unverified".
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { validatePlan } from "../src/prompt/plan.mjs";
import { contactSheet, decodeFrames, inspectVideo, meanAbsoluteError, rerenderTolerance } from "./frame-qc.mjs";
import { verifyVideoExport } from "./render-preflight.mjs";
import { heroGlb } from "./test-fixtures/hero-model.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const studio = join(root, "scripts", "studio.mjs");
const fixtures = {
  "ffmpeg-card": {engine: "ffmpeg", fps: 30},
  "hyperframes-card": {engine: "hyperframes", fps: 30},
  "hyperframes-hero3d": {engine: "hyperframes", fps: 25, hero: [[-35, 48], [160, 96]]},
};

function text(command, args, options) {
  const run = spawnSync(command, args, {encoding: "utf8", timeout: 15_000, windowsHide: true, ...options});
  return run.status === 0 ? run.stdout.trim() : undefined;
}

function environment() {
  const gpus = process.platform === "win32" ? text("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress"]) : undefined;
  const cpus = os.cpus();
  return {
    os: `${os.type()} ${os.release()}`, osVersion: os.version(), arch: process.arch,
    cpu: {model: cpus[0]?.model.trim(), threads: cpus.length}, memoryBytes: os.totalmem(),
    // ponytail: GPU inventory is queried on Windows only; add lspci/system_profiler when those hosts are benchmarked.
    gpus: gpus ? [JSON.parse(gpus)].flat().map(({Name, DriverVersion}) => ({name: Name, driver: DriverVersion})) : "unverified",
    node: process.version,
    ffmpeg: text("ffmpeg", ["-version"])?.split(/\r?\n/, 1)[0] ?? "unverified",
    commit: text("git", ["rev-parse", "HEAD"], {cwd: root}) ?? "unverified",
    dirty: Boolean(text("git", ["status", "--porcelain"], {cwd: root})),
  };
}

function studioRun(cwd, args, onSample) {
  return new Promise(resolve => {
    const started = performance.now();
    const child = spawn(process.execPath, [studio, ...args], {cwd, windowsHide: true, timeout: 20 * 60_000,
      env: {...process.env, HYPERFRAMES_NO_TELEMETRY: "1"}});
    let log = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log += chunk; });
    const timer = onSample && setInterval(onSample, 100);
    child.on("close", status => {
      clearInterval(timer);
      resolve({status, log, ms: Math.round(performance.now() - started)});
    });
  });
}

// HyperFrames prints its own stage summary ("setup 1.4s · capture 8.9s ...") and WebGL probe.
function hyperframesStages(log) {
  const summary = log.match(/^\s*(\S+) capture · (.+ gpu) · (.+)$/m);
  const probe = log.match(/browserGpuMode probe → (\w+) \(WebGL renderer vendor="([^"]*)" renderer="([^"]*)"\)/);
  return {
    ...(summary && {capture: summary[1], browserGpu: summary[2],
      splitMs: Object.fromEntries([...summary[3].matchAll(/([a-z][a-z ()]*?) ([\d.]+)s/g)].map(([, name, s]) => [name, Math.round(s * 1000)]))}),
    ...(probe && {webgl: {mode: probe[1], vendor: probe[2], renderer: probe[3]}}),
  };
}

async function benchFixture(name, {engine, fps, hero}, runs, outDir) {
  const cwd = mkdtempSync(join(os.tmpdir(), "video-studio-bench-"));
  const slug = "bench-01";
  try {
    const make = await studioRun(cwd, ["make", "문구: 벤치마크 장면", "--slug", slug, "--engine", engine,
      "--seconds", "2", "--fps", String(fps), "--format", "square", "--draft"]);
    if (make.status !== 0) throw new Error(make.log.trim());
    const planFile = join(cwd, "private", slug, "video.json");
    const plan = JSON.parse(readFileSync(planFile, "utf8"));
    if (hero) {
      plan.scenes = hero.map((rotationY, i) => ({id: `scene-${i + 1}`, kind: "card", frames: fps,
        layers: [{id: `hero-${i + 1}`, kind: "model", asset: "hero.glb", rotationY}]}));
      writeFileSync(join(cwd, "public", slug, "hero.glb"), heroGlb());
      writeFileSync(planFile, JSON.stringify(plan));
    }
    const preflight = await studioRun(cwd, ["preflight", slug, "--engine", engine, "--json"]);
    if (preflight.status !== 0) {
      const {code, message} = JSON.parse(preflight.log.trim().split(/\r?\n/).at(-1));
      if (code === "TOOL_UNAVAILABLE") return {name, engine, status: "unverified", reason: message};
      throw new Error(`${code}: ${message}`);
    }
    const {backend, tools, width, height} = JSON.parse(preflight.log);
    const metadata = validatePlan(plan);
    const movie = join(cwd, "out", slug, `${engine}.mp4`);
    const results = [];
    let reference, rerenderError = 0;
    for (let run = 1; run <= runs; run++) {
      const baseline = os.totalmem() - os.freemem();
      let peak = baseline;
      const render = await studioRun(cwd, ["render", slug, "--engine", engine], () => {
        peak = Math.max(peak, os.totalmem() - os.freemem());
      });
      if (render.status !== 0) throw new Error(`render exited with ${render.status}: ${render.log.trim().slice(-2000)}`);
      const verifyStart = performance.now();
      verifyVideoExport(movie, metadata);
      const frames = decodeFrames(movie);
      const verifyMs = Math.round(performance.now() - verifyStart);
      if (reference) rerenderError = Math.max(rerenderError, ...frames.map((frame, i) => meanAbsoluteError(frame, reference[i])));
      reference ??= frames;
      const stages = hyperframesStages(render.log);
      results.push({run, wallMs: render.ms, verifyMs, ...stages,
        peakMemory: {bytes: peak - baseline, method: "estimate: system-wide used-memory increase sampled every 100 ms"}});
    }
    const qc = inspectVideo(movie, fps, reference);
    const tolerance = rerenderTolerance[backend];
    const video = join(outDir, `${name}.mp4`);
    const sheet = join(outDir, `${name}-sheet.png`);
    copyFileSync(movie, video);
    contactSheet(movie, sheet, qc.frames);
    const failures = [...qc.issues.map(issue => `${issue.position} frame ${issue.index} is ${issue.issue}`),
      ...(qc.seekError > 0 ? [`seek error ${qc.seekError}`] : []),
      ...(rerenderError > tolerance ? [`re-render error ${rerenderError} exceeds ${tolerance}`] : [])];
    const wall = results.map(result => result.wallMs).sort((a, b) => a - b);
    return {name, engine, backend, status: failures.length ? "failed" : "verified", ...(failures.length && {failures}),
      tools, width, height, fps: `${fps}/1`, frames: qc.frames, runs: results,
      summary: {wallMs: {min: wall[0], median: (wall[Math.floor((wall.length - 1) / 2)] + wall[Math.ceil((wall.length - 1) / 2)]) / 2, max: wall.at(-1)}},
      qc: {...qc, rerenderError, tolerance}, outputs: {video, contactSheet: sheet}};
  } catch (error) {
    return {name, engine, status: "failed", failures: [error.message]};
  } finally {
    rmSync(cwd, {recursive: true, force: true, maxRetries: 3});
  }
}

async function main() {
  const {values} = parseArgs({options: {
    runs: {type: "string", default: "2"}, fixture: {type: "string", multiple: true}, help: {type: "boolean"},
  }});
  if (values.help) return console.log(`npm run bench -- [--runs 2] [--fixture ${Object.keys(fixtures).join("|")}]`);
  const runs = Number(values.runs);
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("--runs must be 1 to 10");
  const names = values.fixture ?? Object.keys(fixtures);
  for (const name of names) if (!Object.hasOwn(fixtures, name)) throw new Error(`Unknown fixture ${name}`);
  const createdAt = new Date().toISOString();
  const outDir = join(root, "out", "bench", createdAt.replace(/[:.]/g, "-"));
  mkdirSync(outDir, {recursive: true});
  const report = {schemaVersion: 1, createdAt, environment: environment(), fixtures: []};
  for (const name of names) {
    const result = await benchFixture(name, fixtures[name], runs, outDir);
    report.fixtures.push(result);
    const timing = result.summary ? `median ${result.summary.wallMs.median} ms over ${runs} run(s)` : "";
    console.log(`${name}: ${result.status} ${timing} ${result.reason ?? result.failures?.join("; ") ?? ""}`.trim());
  }
  const file = join(outDir, "results.json");
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
  console.log(file);
  if (report.fixtures.some(result => result.status === "failed")) process.exitCode = 1;
}

main().catch(error => {
  console.error(`Benchmark: ${error.message}`);
  process.exitCode = 1;
});
