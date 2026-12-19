// Chrome-based HyperFrames E2E smoke test:
// - Default: strictly headless (`--headless=new --no-startup-window --silent-launch`, no bringToFront)
//   so running tests never steals window or keyboard focus from the user.
// - Explicit visible mode: pass `--headed` or set `STUDIO_BROWSER_HEADED=1` to inspect the live
//   Hero3D rack-focus + rain composition, Straight RGBA8 checkerboard frames and gbrp composite.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { hyperframesAssets, hyperframesPackage, isHeadlessShellBinary, localBrowser } from "./engine.mjs";
import { heroRuntimeFiles } from "./hyperframes-hero-assets.mjs";
import { inspectPng } from "./motion-result.mjs";
import { decodePngPixels, encodeCanonicalPng } from "./png-canonical.mjs";

const execFileAsync = promisify(execFile);
const studioCli = fileURLToPath(new URL("./studio.mjs", import.meta.url));

export const smokeUsage = `npm run smoke:hyperframes -- [옵션]

기본 동작은 100% 헤드리스(포커스 탈취 없음)입니다. 브라우저 창을 직접 눈으로 확인하려면 --headed 또는 STUDIO_BROWSER_HEADED=1을 지정하세요.

옵션:
  --headed               GUI Chrome 창을 띄워 실시간 WebGL2 탐색·알파 체커보드·합성 결과를 표시
  --headless             STUDIO_BROWSER_HEADED 환경 변수가 있어도 강제로 헤드리스 실행
  --hold-seconds <초>    --headed 모드에서 시각 모니터 창 유지 시간 (기본 5초)
  --wait-close           --headed 모드에서 사용자가 탭/창을 닫을 때까지 대기
  --out <폴더>           임시 작업 폴더 대신 지정한 경로에 스모크 산출물 보존
  --keep                 종료 후에도 임시 스모크 폴더 삭제 생략
  --json                 결과 요약을 JSON으로 출력
  --help                 이 도움말 표시`;

const truthyEnv = value => ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());

export function resolveSmokeOptions(argv = [], env = process.env) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        headed: { type: "boolean" },
        headless: { type: "boolean" },
        "hold-seconds": { type: "string" },
        "wait-close": { type: "boolean" },
        out: { type: "string" },
        keep: { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean" },
      },
    }));
  } catch (error) {
    throw new PlanError("INVALID_ARGS", `${error.message}\n${smokeUsage}`);
  }
  if (positionals.length) {
    throw new PlanError("INVALID_ARGS", `Unexpected positional argument(s): ${positionals.join(" ")}\n${smokeUsage}`);
  }
  if (values.headed && values.headless) {
    throw new PlanError("INVALID_ARGS", "Specify either --headed or --headless, not both.");
  }
  const headed = values.headless ? false : Boolean(values.headed || truthyEnv(env.STUDIO_BROWSER_HEADED));
  if (values["wait-close"] && !headed) {
    throw new PlanError("INVALID_ARGS", "--wait-close requires --headed (or STUDIO_BROWSER_HEADED=1).");
  }
  let holdSeconds = headed ? 5 : 0;
  if (values["hold-seconds"] !== undefined) {
    const parsed = Number(values["hold-seconds"]);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 600) {
      throw new PlanError("INVALID_ARGS", "--hold-seconds must be a number between 0 and 600.");
    }
    holdSeconds = headed ? parsed : 0;
  }
  const outDir = values.out?.trim() ? resolve(values.out.trim()) : undefined;
  return {
    help: Boolean(values.help),
    headed,
    holdSeconds,
    waitClose: Boolean(values["wait-close"]),
    outDir,
    keep: Boolean(values.keep || outDir),
    json: Boolean(values.json),
  };
}

export function resolveSmokeBrowser(env = process.env, { headed = false } = {}) {
  const headlessPath = localBrowser(env, { gui: false });
  if (!headed) {
    if (!headlessPath || !statSync(headlessPath, { throwIfNoEntry: false })?.isFile()) {
      throw new PlanError(
        "TOOL_UNAVAILABLE",
        "Chrome/Chromium executable not found. Install Chrome or set HYPERFRAMES_BROWSER_PATH.",
      );
    }
    return { captureBrowserPath: headlessPath, inspectBrowserPath: headlessPath };
  }
  const guiPath = localBrowser(env, { gui: true });
  if (!guiPath || isHeadlessShellBinary(guiPath) || !statSync(guiPath, { throwIfNoEntry: false })?.isFile()) {
    throw new PlanError(
      "TOOL_UNAVAILABLE",
      "--headed mode requires a full GUI Google Chrome or Chromium executable (chrome-headless-shell has no window UI). Set HYPERFRAMES_GUI_BROWSER_PATH or CHROME_PATH.",
    );
  }
  return {
    captureBrowserPath: headlessPath && statSync(headlessPath, { throwIfNoEntry: false })?.isFile() ? headlessPath : guiPath,
    inspectBrowserPath: guiPath,
  };
}

export function buildChromeSmokeFlags({ headed = false, userDataDir, width = 1080, height = 1080, extraArgs = [] }) {
  const winW = headed ? Math.max(width, 1280) : width;
  const winH = headed ? Math.max(height, 860) : height;
  const flags = [
    ...(headed ? [] : ["--headless=new", "--no-startup-window", "--silent-launch"]),
    "--remote-debugging-port=0",
    ...(userDataDir ? [`--user-data-dir=${userDataDir}`] : []),
    `--window-size=${winW},${winH}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-notifications",
    "--disable-popup-blocking",
    "--hide-scrollbars",
    "--mute-audio",
    "--force-color-profile=srgb",
    "--disable-dev-shm-usage",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-features=Translate,MediaRouter,OptimizationHints,DialMediaRouteProvider",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--enable-unsafe-swiftshader",
    ...extraArgs,
    "about:blank",
  ];
  return {
    flags,
    bringToFront: Boolean(headed),
    windowsHide: !headed,
  };
}

export function analyzeRgbaAlphaEdge(pixels, width, height) {
  assert.equal(pixels.length, width * height * 4, "RGBA pixel buffer size mismatch");
  let transparentPixels = 0;
  let semiTransparentPixels = 0;
  let opaquePixels = 0;
  let dirtyZeroAlphaPixels = 0;
  let pureWhiteSemiPixels = 0;

  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const a = pixels[i + 3];
    if (a === 0) {
      transparentPixels++;
      if (r !== 0 || g !== 0 || b !== 0) dirtyZeroAlphaPixels++;
    } else if (a === 255) {
      opaquePixels++;
    } else {
      semiTransparentPixels++;
      if (r >= 252 && g >= 252 && b >= 252) pureWhiteSemiPixels++;
    }
  }
  const whiteHaloBlowoutRatio = semiTransparentPixels > 0 ? pureWhiteSemiPixels / semiTransparentPixels : 0;
  return {
    transparentPixels,
    semiTransparentPixels,
    opaquePixels,
    dirtyZeroAlphaPixels,
    pureWhiteSemiPixels,
    whiteHaloBlowoutRatio,
  };
}

class FocusSafeCdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = [];
    ws.addEventListener("message", event => {
      const msg = JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8"));
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(`${entry.method}: ${msg.error.message}`));
        else entry.resolve(msg.result ?? {});
      } else {
        for (const h of [...this.handlers]) {
          if (h.method === msg.method && (!h.sessionId || h.sessionId === msg.sessionId)) {
            h.fn(msg.params ?? {}, msg);
          }
        }
      }
    });
    ws.addEventListener("close", () => {
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`${entry.method}: CDP socket closed`));
      }
      this.pending.clear();
      this.closed = true;
    });
  }

  static async connect(wsUrl) {
    const WS = globalThis.WebSocket;
    if (typeof WS !== "function") {
      throw new Error("Node.js 22+ global WebSocket is required for Chrome CDP smoke inspection.");
    }
    const ws = new WS(wsUrl);
    await new Promise((resolveOpen, rejectOpen) => {
      ws.addEventListener("open", resolveOpen, { once: true });
      ws.addEventListener("error", () => rejectOpen(new Error(`Failed to connect CDP WebSocket: ${wsUrl}`)), { once: true });
    });
    return new FocusSafeCdp(ws);
  }

  send(method, params = {}, sessionId, timeoutMs = 45_000) {
    return new Promise((resolveSend, rejectSend) => {
      if (this.closed) {
        rejectSend(new Error(`${method}: CDP connection is already closed`));
        return;
      }
      const id = ++this.id;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectSend(new Error(`${method}: timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend, method, timer });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(method, fn, sessionId) {
    const handler = { method, fn, sessionId };
    this.handlers.push(handler);
    return () => {
      this.handlers = this.handlers.filter(item => item !== handler);
    };
  }
}

export async function launchSmokeBrowser({
  executablePath,
  headed = false,
  width = 1080,
  height = 1080,
  extraArgs = [],
}) {
  const userDataDir = mkdtempSync(join(tmpdir(), "studio-hf-smoke-chrome-"));
  const { flags, bringToFront, windowsHide } = buildChromeSmokeFlags({
    headed,
    userDataDir,
    width,
    height,
    extraArgs,
  });
  const proc = spawn(executablePath, flags, {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide,
  });
  let exited = false;
  let stderrTail = "";
  proc.once("exit", () => {
    exited = true;
  });

  let wsUrl;
  try {
    wsUrl = await new Promise((resolveWs, rejectWs) => {
      const timer = setTimeout(() => {
        rejectWs(new Error(`Chrome did not expose a DevTools WebSocket within 25s.\n${stderrTail.slice(-600)}`));
      }, 25_000);
      proc.stderr.on("data", chunk => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderrTail);
        if (match) {
          clearTimeout(timer);
          resolveWs(match[1]);
        }
      });
      proc.once("exit", code => {
        clearTimeout(timer);
        rejectWs(new Error(`Chrome exited before DevTools startup (code ${code}).\n${stderrTail.slice(-600)}`));
      });
    });
  } catch (error) {
    try { proc.kill("SIGKILL"); } catch { /* already dead */ }
    rmSync(userDataDir, { recursive: true, force: true });
    throw error;
  }

  const cdp = await FocusSafeCdp.connect(wsUrl);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { await cdp.send("Browser.close", {}, undefined, 2500); } catch { /* ignore */ }
    try { cdp.ws.close(); } catch { /* ignore */ }
    if (!exited) {
      try { proc.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise(done => {
        proc.once("exit", done);
        setTimeout(() => {
          try { proc.kill("SIGKILL"); } catch { /* ignore */ }
          done();
        }, 1500);
      });
    }
    rmSync(userDataDir, { recursive: true, force: true });
  };

  const { product: version } = await cdp.send("Browser.getVersion");

  async function newPage({ viewportWidth = width, viewportHeight = height } = {}) {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params, timeoutMs) => cdp.send(method, params, sessionId, timeoutMs);
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", {
      width: viewportWidth,
      height: viewportHeight,
      deviceScaleFactor: 1,
      mobile: false,
    });
    // CRITICAL: Never call Page.bringToFront in default headless mode so user focus stays untouched.
    if (bringToFront) {
      await send("Page.bringToFront").catch(() => {});
    }
    return {
      targetId,
      sessionId,
      async goto(url, timeoutMs = 20_000) {
        const loaded = new Promise(done => {
          const off = cdp.on("Page.loadEventFired", () => {
            off();
            done(true);
          }, sessionId);
          setTimeout(() => {
            off();
            done(false);
          }, timeoutMs);
        });
        const nav = await send("Page.navigate", { url });
        if (nav.errorText) throw new Error(`Navigation failed (${nav.errorText}): ${url}`);
        return loaded;
      },
      async evaluate(expression, timeoutMs = 45_000) {
        const res = await send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        }, timeoutMs);
        if (res.exceptionDetails) {
          const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Runtime.evaluate error";
          throw new Error(detail.split("\n")[0]);
        }
        return res.result?.value;
      },
      waitUntilClosed() {
        return new Promise(done => {
          const offTarget = cdp.on("Target.targetDestroyed", params => {
            if (params.targetId === targetId) {
              offTarget();
              done();
            }
          });
          proc.once("exit", () => {
            offTarget();
            done();
          });
        });
      },
    };
  }

  return { proc, version, bringToFront, newPage, close };
}

function checkSmokePrerequisites(env, headed) {
  for (const bin of ["ffmpeg", "ffprobe"]) {
    const res = spawnSync(bin, ["-version"], { env, stdio: "ignore" });
    if (res.status !== 0) {
      throw new PlanError("TOOL_UNAVAILABLE", `Install ${bin} and put it on PATH before running smoke:hyperframes.`);
    }
  }
  const hf = hyperframesPackage();
  if (hf.version !== hf.expected) {
    throw new PlanError("TOOL_VERSION_MISMATCH", `Expected HyperFrames ${hf.expected}, found ${hf.version}. Run npm ci.`);
  }
  const missingAssets = hyperframesAssets("cinema").filter(({ source }) => !existsSync(source));
  if (missingAssets.length) {
    throw new PlanError(
      "TOOL_UNAVAILABLE",
      `Missing local HyperFrames runtime assets (${missingAssets.map(a => a.name).join(", ")}). Run npm ci first.`,
    );
  }
  // Validates vendor/dist/three.module.js, three.core.js, opentype.module.js prepared by postinstall.
  heroRuntimeFiles(false);
  return resolveSmokeBrowser(env, { headed });
}

function buildMonitorHtml(summary) {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>Video Studio · HyperFrames Headed Smoke Monitor</title>
<style>
  body { margin: 0; background: #0d1117; color: #e6edf3; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 20px; }
  h1 { font-size: 18px; margin: 0 0 6px; }
  p.meta { margin: 0 0 16px; font-size: 13px; color: #8b949e; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
  .card { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 12px; }
  .card h2 { font-size: 13px; margin: 0 0 10px; color: #79c0ff; }
  .stage { width: 100%; aspect-ratio: 1 / 1; border-radius: 8px; overflow: hidden; position: relative; }
  .checker {
    background-image:
      linear-gradient(45deg, #2a2f3a 25%, transparent 25%),
      linear-gradient(-45deg, #2a2f3a 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #2a2f3a 75%),
      linear-gradient(-45deg, transparent 75%, #2a2f3a 75%);
    background-size: 24px 24px;
    background-position: 0 0, 0 12px, 12px -12px, -12px 0;
    background-color: #1b2028;
  }
  .stage img, .stage iframe { width: 100%; height: 100%; border: 0; display: block; object-fit: contain; }
  .stats { margin-top: 16px; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; background: #161b22; border: 1px solid #30363d; border-radius: 10px; padding: 12px; white-space: pre-wrap; }
</style></head><body>
  <h1>HyperFrames E2E Smoke Monitor (명시적 --headed 모드)</h1>
  <p class="meta">기본 실행은 헤드리스로 포커스를 빼앗지 않으며, 현재 창은 --headed 요청에 의해 열렸습니다.</p>
  <div class="grid">
    <div class="card">
      <h2>1. 실시간 WebGL2 컴포지션 (hf-seek 루프)</h2>
      <div class="stage checker"><iframe id="live" src="/composition/index.html"></iframe></div>
    </div>
    <div class="card">
      <h2>2. Straight RGBA8 (render-result/1)</h2>
      <div class="stage checker"><img id="rgba-img" src="/rgba/frames/frame-000000.png" alt="RGBA frame"></div>
    </div>
    <div class="card">
      <h2>3. FFmpeg format=gbrp 무손실 합성</h2>
      <div class="stage"><img id="comp-img" src="/composite/frame-000000.png" alt="Composited frame"></div>
    </div>
  </div>
  <div class="stats">${JSON.stringify(summary, null, 2)}</div>
  <script>
    const total = ${summary.frames};
    const fps = 25;
    let idx = 0;
    const rgbaImg = document.getElementById("rgba-img");
    const compImg = document.getElementById("comp-img");
    const live = document.getElementById("live");
    setInterval(() => {
      idx = (idx + 1) % total;
      const name = "frame-" + String(idx).padStart(6, "0") + ".png";
      rgbaImg.src = "/rgba/frames/" + name;
      compImg.src = "/composite/" + name;
      try {
        live.contentWindow?.dispatchEvent(new CustomEvent("hf-seek", { detail: { time: idx / fps, waitUntil() {} } }));
      } catch {}
    }, 650);
  </script>
</body></html>`;
}

async function startLoopbackServer(mounts, monitorHtmlGetter) {
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".glb": "model/gltf-binary",
    ".woff2": "font/woff2",
  };
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/monitor") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(monitorHtmlGetter());
      return;
    }
    const [, mount, ...rest] = pathname.split("/");
    try {
      const root = mounts[mount];
      if (!root) throw new Error("Unknown mount");
      const file = resolve(root, ...rest.map(decodeURIComponent));
      const rel = relative(root, file);
      if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("Path traversal blocked");
      const bytes = await readFile(file);
      res.writeHead(200, { "Content-Type": mime[extname(file).toLowerCase()] ?? "application/octet-stream" });
      res.end(bytes);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(done => server.close(() => done())),
  };
}

export async function runHyperframesSmoke(rawOptions = {}, env = process.env) {
  const options = {
    headed: false,
    holdSeconds: 0,
    waitClose: false,
    keep: false,
    ...rawOptions,
  };
  const { captureBrowserPath, inspectBrowserPath } = checkSmokePrerequisites(env, options.headed);
  const cwd = options.outDir ?? await mkdtemp(join(tmpdir(), "studio-hf-e2e-"));
  await mkdir(cwd, { recursive: true });

  const childEnv = {
    ...env,
    VIDEO_EDITING_HOME: "",
    HYPERFRAMES_NO_TELEMETRY: "1",
    HYPERFRAMES_BROWSER_PATH: captureBrowserPath,
  };
  const runStudio = (...args) =>
    execFileAsync(process.execPath, [studioCli, ...args], {
      cwd,
      env: childEnv,
      timeout: 240_000,
      maxBuffer: 16 * 1024 * 1024,
    });

  try {
    // Stage 1: Hero3D (architecture daylight + rack-focus DOF) & rain -> Straight RGBA8 render-result/1 + derivation/1 MOV
    const heroSlug = "handoff-01";
    await runStudio("make", "문구: 스모크", "--slug", heroSlug, "--engine", "hyperframes", "--format", "square", "--fps", "25", "--draft");
    const heroPlanFile = join(cwd, "private", heroSlug, "video.json");
    const heroPlan = {
      schemaVersion: 1,
      seed: 7,
      slug: heroSlug,
      engine: "hyperframes",
      format: "square",
      style: "cinema",
      fps: 25,
      scenes: [
        {
          id: "scene-1",
          kind: "card",
          frames: 2,
          layers: [{
            id: "arch-dof",
            kind: "model",
            preset: "architecture",
            lighting: "daylight",
            camera: {
              track: "rack-focus",
              target: [0, 1.5, 0],
              azimuth: 26,
              radius: 16,
              height: 1.6,
              fromFocus: 11,
              toFocus: 18,
              aperture: 0.014,
              maxBlur: 0.018,
            },
          }],
        },
        {
          id: "scene-2",
          kind: "card",
          frames: 2,
          layers: [
            { id: "product-main", kind: "model", preset: "product-reveal", rotationY: [-20, 25] },
            { id: "rain-fx", kind: "adjustment", effects: [{ id: "rain-1", kind: "rain", parameters: { preset: "storm", buildUp: 0 } }] },
          ],
        },
      ],
    };
    await writeFile(heroPlanFile, JSON.stringify(heroPlan, null, 2) + "\n");

    const rgbaDeliver = JSON.parse(
      (await runStudio("deliver", heroSlug, "--target", "render-result", "--engine", "hyperframes", "--profile", "png-sequence-rgba/1", "--derive-mov")).stdout,
    );
    assert.equal(rgbaDeliver.schema, "render-result/1");
    assert.equal(rgbaDeliver.profile, "png-sequence-rgba/1");
    assert.equal(rgbaDeliver.frames, 4);
    assert.equal(rgbaDeliver.nonOpaquePixelsObserved, true);
    assert.equal(rgbaDeliver.derivation?.profile, "png-mov-rgba/1");

    const rgbaDir = join(cwd, "out", heroSlug, "render-result");
    const decodedFrames = [];
    const alphaStats = [];
    for (let i = 0; i < 4; i++) {
      const name = `frame-${String(i).padStart(6, "0")}.png`;
      const pngBytes = await readFile(join(rgbaDir, "frames", name));
      inspectPng(pngBytes, { profile: "png-sequence-rgba/1", width: 1080, height: 1080 }, true);
      const decoded = decodePngPixels(pngBytes, name);
      decodedFrames.push(decoded.pixels);
      const edge = analyzeRgbaAlphaEdge(decoded.pixels, decoded.width, decoded.height);
      assert.equal(edge.dirtyZeroAlphaPixels, 0, `Frame ${i} has non-zero RGB on alpha=0 pixels`);
      assert.ok(edge.transparentPixels > 1000, `Frame ${i} did not preserve transparent background (daylight sky leak)`);
      assert.ok(edge.opaquePixels > 500, `Frame ${i} rendered no opaque Hero3D geometry`);
      assert.ok(edge.semiTransparentPixels > 50, `Frame ${i} rendered no semi-transparent DOF/AA/rain edge pixels`);
      assert.ok(edge.whiteHaloBlowoutRatio < 0.35, `Frame ${i} shows excessive white halo blowout (${edge.whiteHaloBlowoutRatio})`);
      alphaStats.push(edge);
    }

    const movRgbaRaw = (await execFileAsync("ffmpeg", [
      "-v", "error", "-i", join(rgbaDir, "movie.mov"), "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1",
    ], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 })).stdout;
    assert.equal(Buffer.compare(movRgbaRaw, Buffer.concat(decodedFrames)), 0, "Packet-copied RGBA MOV differs from canonical PNG frames");

    // Stage 2: HyperFrames Opaque editing.external-asset/1 Delivery (`-c:v copy` RGB24 MOV)
    const hfEditingDir = join(cwd, "out", heroSlug, "editing-hf");
    const hfEditing = JSON.parse(
      (await runStudio("deliver", heroSlug, "--target", "editing", "--engine", "hyperframes", "--out", hfEditingDir, "--no-verify")).stdout,
    );
    assert.equal(hfEditing.schema, "editing.external-asset/1");
    assert.equal(hfEditing.backend, "hero3d-webgl2");

    // Stage 3: receive-motion + place-sequence --overlay + FFmpeg format=gbrp lossless composite
    const compSlug = "video-01";
    await runStudio("make", "문구: 배경", "--slug", compSlug, "--engine", "ffmpeg", "--format", "square", "--fps", "25", "--draft");
    const bgSeqDir = join(cwd, "public", compSlug, "cobalt-bg");
    await mkdir(bgSeqDir, { recursive: true });
    const stride = 32 * 3 + 1;
    const cobaltScanlines = Buffer.alloc(32 * stride);
    for (let y = 0; y < 32; y++) {
      cobaltScanlines[y * stride] = 0;
      for (let x = 0; x < 32; x++) {
        const off = y * stride + 1 + x * 3;
        cobaltScanlines[off] = 16;
        cobaltScanlines[off + 1] = 36;
        cobaltScanlines[off + 2] = 88;
      }
    }
    const cobaltPng = encodeCanonicalPng({ width: 32, height: 32, rgba: false, scanlines: cobaltScanlines });
    for (let i = 0; i < 4; i++) {
      await writeFile(join(bgSeqDir, `bg-${String(i).padStart(4, "0")}.png`), cobaltPng);
    }

    const compPlanFile = join(cwd, "private", compSlug, "video.json");
    await writeFile(compPlanFile, JSON.stringify({
      schemaVersion: 1,
      seed: 0,
      slug: compSlug,
      engine: "ffmpeg",
      format: "square",
      style: "cinema",
      fps: 25,
      scenes: [{ id: "scene-1", kind: "sequence", sequence: "cobalt-bg", frames: 4 }],
    }, null, 2) + "\n");

    await runStudio("receive-motion", rgbaDir, "--out", join(cwd, "public", compSlug, "hero-ov"));
    await runStudio("place-sequence", compSlug, "1", "hero-ov/bundle/frames", "--overlay", "--id", "hero-ov-1");
    const ffEditingDir = join(cwd, "out", compSlug, "delivery");
    const ffEditing = JSON.parse(
      (await runStudio("deliver", compSlug, "--target", "editing", "--engine", "ffmpeg", "--no-verify")).stdout,
    );
    assert.equal(ffEditing.schema, "editing.external-asset/1");

    const compositePreviewDir = join(cwd, "out", compSlug, "composite-frames");
    await mkdir(compositePreviewDir, { recursive: true });
    await execFileAsync("ffmpeg", [
      "-v", "error", "-y", "-i", join(ffEditingDir, "asset.mov"), "-start_number", "0",
      join(compositePreviewDir, "frame-%06d.png"),
    ]);

    // Stage 4: Focus-safe Chrome CDP composition verification (headless by default; visible monitor only on --headed)
    const snapshotsRoot = join(cwd, "private", heroSlug, "hyperframes");
    const snapshotNames = (await readdir(snapshotsRoot)).filter(name => !name.startsWith("."));
    assert.ok(snapshotNames.length >= 1, "Expected generated HyperFrames snapshot directory");
    // Find the transparent snapshot so live preview matches Straight RGBA8 mode
    let compositionDir = join(snapshotsRoot, snapshotNames[0]);
    for (const candidate of snapshotNames) {
      const html = await readFile(join(snapshotsRoot, candidate, "index.html"), "utf8");
      if (html.includes('"transparent":true')) {
        compositionDir = join(snapshotsRoot, candidate);
        break;
      }
    }

    let summary = {
      status: "ok",
      mode: options.headed ? "headed" : "headless",
      focusSafeHeadless: !options.headed,
      browser: inspectBrowserPath,
      frames: 4,
      renderResultProfile: rgbaDeliver.profile,
      derivationProfile: rgbaDeliver.derivation.profile,
      movRgbaBitExact: true,
      alphaFrame0: alphaStats[0],
      alphaFrame2: alphaStats[2],
      shuffledSeekDeterministic: false,
      ...(options.keep && { workspace: cwd }),
    };

    const server = await startLoopbackServer(
      {
        composition: compositionDir,
        rgba: rgbaDir,
        composite: compositePreviewDir,
      },
      () => buildMonitorHtml(summary),
    );
    let browser;
    try {
      browser = await launchSmokeBrowser({
        executablePath: inspectBrowserPath,
        headed: options.headed,
        width: 1080,
        height: 1080,
      });
      const page = await browser.newPage({
        viewportWidth: options.headed ? 1280 : 1080,
        viewportHeight: options.headed ? 860 : 1080,
      });
      await page.goto(`${server.origin}/composition/index.html`);
      const seeks = [0, 1, 2, 3, 2, 0, 3, 1];
      const seekHashes = await page.evaluate(`(async () => {
        await window.__hf.buildReady.studioHero3d;
        if (window.__hf.buildReady.studioEffects) await window.__hf.buildReady.studioEffects;
        const out = [];
        for (const index of ${JSON.stringify(seeks)}) {
          const waits = [];
          window.dispatchEvent(new CustomEvent("hf-seek", { detail: { time: index / 25, waitUntil: p => waits.push(p) } }));
          await Promise.all(waits);
          const heroCanvas = document.querySelector("#hero-" + (index < 2 ? 0 : 1));
          const blobBuf = await (await fetch(heroCanvas.toDataURL("image/png"))).arrayBuffer();
          const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", blobBuf)))
            .map(b => b.toString(16).padStart(2, "0")).join("");
          out.push(hash);
        }
        return out;
      })()`);
      assert.equal(new Set(seekHashes.slice(0, 4)).size, 4, "Expected distinct Hero3D frames across timeline");
      assert.deepEqual(
        seekHashes.slice(4),
        [seekHashes[2], seekHashes[0], seekHashes[3], seekHashes[1]],
        "Shuffled WebGL2 seeks did not reproduce exact frame pixels",
      );
      summary = { ...summary, browserVersion: browser.version, shuffledSeekDeterministic: true };

      if (options.headed) {
        await page.goto(`${server.origin}/monitor`);
        if (options.waitClose) {
          await page.waitUntilClosed();
        } else if (options.holdSeconds > 0) {
          await new Promise(done => setTimeout(done, Math.round(options.holdSeconds * 1000)));
        }
      }
    } finally {
      await browser?.close();
      await server.close();
    }

    if (options.keep) {
      await writeFile(join(cwd, "smoke-report.json"), JSON.stringify(summary, null, 2) + "\n");
    }
    return summary;
  } finally {
    if (!options.keep) {
      await rm(cwd, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

async function main() {
  const options = resolveSmokeOptions(process.argv.slice(2), process.env);
  if (options.help) {
    console.log(smokeUsage);
    return;
  }
  const summary = await runHyperframesSmoke(options, process.env);
  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log(
    `HyperFrames E2E 스모크 통과 (${summary.mode} · 포커스 보호=${summary.focusSafeHeadless})\n` +
    `  브라우저: ${summary.browserVersion ?? summary.browser}\n` +
    `  전달 검증: ${summary.renderResultProfile} + ${summary.derivationProfile} (MOV RGBA 비트 일치=${summary.movRgbaBitExact})\n` +
    `  알파 경계: 투명=${summary.alphaFrame0.transparentPixels}px, 반투명 DOF=${summary.alphaFrame0.semiTransparentPixels}px, alpha=0 오염=${summary.alphaFrame0.dirtyZeroAlphaPixels}px\n` +
    `  셔플 탐색: WebGL2 SHA-256 결정성=${summary.shuffledSeekDeterministic}` +
    (summary.workspace ? `\n  보존 경로: ${summary.workspace}` : ""),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof PlanError ? `${error.code}: ${error.message}` : error.message);
    process.exitCode = error.exitCode ?? 1;
  });
}
