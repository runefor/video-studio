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

export function parseGpuInventory(platform, raw, source) {
  if (!raw?.trim()) return "unverified";
  try {
    if (platform === "win32") {
      const items = [JSON.parse(raw)].flat().map(({Name, DriverVersion}) => ({
        name: Name, ...(DriverVersion && {driver: DriverVersion}),
      })).filter(item => item.name);
      return items.length ? items : "unverified";
    }
    if (platform === "darwin") {
      const displays = JSON.parse(raw)?.SPDisplaysDataType;
      if (!Array.isArray(displays)) return "unverified";
      const items = displays.map(gpu => ({
        name: gpu.sppci_model ?? gpu._name,
        ...(gpu.sppci_cores && {cores: Number(gpu.sppci_cores) || gpu.sppci_cores}),
        ...(gpu.spdisplays_metal && {metal: gpu.spdisplays_metal}),
      })).filter(item => item.name);
      return items.length ? items : "unverified";
    }
    if (platform === "linux") {
      if (source === "nvidia-smi") {
        const items = raw.split(/\r?\n/).map(line => {
          const [name, driver] = line.split(",").map(part => part.trim());
          return name ? {name, ...(driver && {driver})} : null;
        }).filter(Boolean);
        return items.length ? items : "unverified";
      }
      const items = raw.split(/\r?\n/)
        .filter(line => /\b(?:VGA compatible controller|3D controller|Display controller)\b/i.test(line))
        .map(line => ({name: line.replace(/^[0-9a-fA-F:.]+\s+[^:]+:\s*/, "").trim()}))
        .filter(item => item.name);
      return items.length ? items : "unverified";
    }
  } catch {
    return "unverified";
  }
  return "unverified";
}

function queryGpus() {
  if (process.platform === "win32") {
    return parseGpuInventory("win32", text("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress"]));
  }
  if (process.platform === "darwin") {
    const profiler = text("/usr/sbin/system_profiler", ["SPDisplaysDataType", "-json"]) ??
      text("system_profiler", ["SPDisplaysDataType", "-json"]);
    return parseGpuInventory("darwin", profiler);
  }
  if (process.platform === "linux") {
    const nvidia = text("nvidia-smi", ["--query-gpu=name,driver_version", "--format=csv,noheader,nounits"]);
    if (nvidia) return parseGpuInventory("linux", nvidia, "nvidia-smi");
    return parseGpuInventory("linux", text("lspci", []), "lspci");
  }
  return "unverified";
}

// Sum RSS (in bytes) across rootPid and every descendant process from `ps -ax -o pid=,ppid=,rss=`.
export function processTreeRssBytes(rootPid, psOutput) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0 || !psOutput?.trim()) return null;
  const children = new Map();
  const rssByPid = new Map();
  for (const line of psOutput.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]), ppid = Number(parts[1]), rssKiB = Number(parts[2]);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || !Number.isFinite(rssKiB)) continue;
    rssByPid.set(pid, Math.max(0, rssKiB) * 1024);
    const list = children.get(ppid) ?? [];
    list.push(pid);
    children.set(ppid, list);
  }
  if (!rssByPid.has(rootPid)) return null;
  let total = 0;
  const queue = [rootPid];
  const seen = new Set(queue);
  while (queue.length) {
    const current = queue.shift();
    total += rssByPid.get(current) ?? 0;
    for (const child of children.get(current) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }
  return total;
}

function sampleProcessTreeRss(pid) {
  if (process.platform === "win32" || !pid) return null;
  const out = text("ps", ["-ax", "-o", "pid=,ppid=,rss="], {timeout: 2000});
  return processTreeRssBytes(pid, out);
}

function environment() {
  const cpus = os.cpus();
  return {
    os: `${os.type()} ${os.release()}`, osVersion: os.version(), arch: process.arch,
    cpu: {model: cpus[0]?.model.trim(), threads: cpus.length}, memoryBytes: os.totalmem(),
    gpus: queryGpus(),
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
    if (onSample) onSample(child.pid);
    const timer = onSample && setInterval(() => onSample(child.pid), 100);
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
      let peakSystem = baseline;
      let peakTreeRss = 0;
      const render = await studioRun(cwd, ["render", slug, "--engine", engine], pid => {
        peakSystem = Math.max(peakSystem, os.totalmem() - os.freemem());
        const treeRss = sampleProcessTreeRss(pid);
        if (treeRss !== null) peakTreeRss = Math.max(peakTreeRss, treeRss);
      });
      if (render.status !== 0) throw new Error(`render exited with ${render.status}: ${render.log.trim().slice(-2000)}`);
      const verifyStart = performance.now();
      verifyVideoExport(movie, metadata);
      const frames = decodeFrames(movie);
      const verifyMs = Math.round(performance.now() - verifyStart);
      if (reference) rerenderError = Math.max(rerenderError, ...frames.map((frame, i) => meanAbsoluteError(frame, reference[i])));
      reference ??= frames;
      const stages = hyperframesStages(render.log);
      const peakMemory = peakTreeRss > 0
        ? {bytes: peakTreeRss, method: "process-tree RSS sampled every 100 ms"}
        : {bytes: peakSystem - baseline, method: "estimate: system-wide used-memory increase sampled every 100 ms"};
      results.push({run, wallMs: render.ms, verifyMs, ...stages, peakMemory});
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

export async function runCli(argv = process.argv.slice(2)) {
  const {values} = parseArgs({args: argv, options: {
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCli().catch(error => {
    console.error(`Benchmark: ${error.message}`);
    process.exitCode = 1;
  });
}
