// Resolve the pinned local CLI directly so spaces and shell metacharacters stay literal on all platforms.
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { PlanError } from "../src/prompt/scene-schema.mjs";

const require = createRequire(import.meta.url);
const studioPackage = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

export const isHeadlessShellBinary = filePath =>
  Boolean(filePath) && /^(?:chrome-headless-shell|headless_shell)(?:\.exe)?$/i.test(basename(filePath));

export const isBrowserHeaded = (env = process.env) =>
  ["1", "true", "yes", "on"].includes(String(env.STUDIO_BROWSER_HEADED ?? "").trim().toLowerCase());

function findCachedHeadlessShell(dir, depth = 0) {
  if (depth > 4 || !statSync(dir, {throwIfNoEntry: false})?.isDirectory()) return undefined;
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const full = join(dir, entry.name);
    if (entry.isFile() && isHeadlessShellBinary(full)) return full;
    if (entry.isDirectory()) {
      const nested = findCachedHeadlessShell(full, depth + 1);
      if (nested) return nested;
    }
  }
  return undefined;
}

export function hyperframesPackage() {
  const file = require.resolve("hyperframes/package.json");
  const {version, bin} = JSON.parse(readFileSync(file, "utf8"));
  return {version, expected: studioPackage.devDependencies.hyperframes, cli: resolve(dirname(file), bin.hyperframes)};
}

export function hyperframesAssets(style) {
  const font = style === "cinema" ? "noto-serif-kr" : "noto-sans-kr";
  const fontDir = new URL(`../node_modules/@fontsource/${font}/`, import.meta.url);
  return [
    {source: new URL("../node_modules/gsap/dist/gsap.min.js", import.meta.url), name: "gsap.min.js"},
    {source: new URL("LICENSE", fontDir), name: "FONT-LICENSE.txt"},
    ...["latin", "korean"].map(subset => ({
      source: new URL(`files/${font}-${subset}-400-normal.woff2`, fontDir), name: `${subset}.woff2`,
    })),
  ];
}

export function localBrowser(env = process.env, {gui = false} = {}) {
  if (!gui) {
    const configured = env.PRODUCER_HEADLESS_SHELL_PATH || env.HYPERFRAMES_BROWSER_PATH || env.PUPPETEER_EXECUTABLE_PATH;
    if (configured) return configured;
    const cacheDir = env.HYPERFRAMES_CACHE_DIR || resolve("node_modules", ".cache", "hyperframes");
    const headlessShell = findCachedHeadlessShell(join(cacheDir, "chrome"));
    if (headlessShell) return headlessShell;
  } else {
    const guiConfigured = [
      env.HYPERFRAMES_GUI_BROWSER_PATH,
      env.CHROME_PATH,
      env.HYPERFRAMES_BROWSER_PATH,
      env.PUPPETEER_EXECUTABLE_PATH,
    ].find(candidate => candidate && !isHeadlessShellBinary(candidate) && existsSync(candidate));
    if (guiConfigured) return guiConfigured;
  }
  const paths = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const names = process.platform === "win32" ? ["chrome.exe", "chromium.exe"] : ["chromium", "chromium-browser", "google-chrome"];
  const candidates = paths.flatMap(dir => names.map(name => join(dir, name)));
  if (process.platform === "darwin") candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium");
  if (process.platform === "win32") {
    for (const dir of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push(join(dir, "Google", "Chrome", "Application", "chrome.exe"));
    }
  }
  return candidates.find(path => (!gui || !isHeadlessShellBinary(path)) && existsSync(path));
}

function hyperframesEnv() {
  const env = {...process.env, HYPERFRAMES_NO_TELEMETRY: "1"};
  if (!env.HYPERFRAMES_CACHE_DIR) {
    env.HYPERFRAMES_CACHE_DIR = resolve("node_modules", ".cache", "hyperframes");
    mkdirSync(env.HYPERFRAMES_CACHE_DIR, {recursive: true, mode: 0o700});
  }
  if (!env.HYPERFRAMES_BROWSER_PATH && !env.PRODUCER_HEADLESS_SHELL_PATH && !env.PUPPETEER_EXECUTABLE_PATH) {
    const browser = localBrowser(env);
    if (browser) env.HYPERFRAMES_BROWSER_PATH = browser;
  }
  return env;
}

export function runHyperframes(args) {
  const {cli} = hyperframesPackage();
  const result = spawnSync(process.execPath, [cli, ...args], {
    stdio: "inherit",
    env: hyperframesEnv(),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw Object.assign(new Error(`hyperframes exited with ${result.signal ?? result.status}`), {exitCode: result.status ?? 1});
  }
}

function terminateRenderTree(child) {
  if (process.platform === "win32") {
    return new Promise(resolve => {
      execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {windowsHide: true, timeout: 5000},
        error => {
          if (error && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          resolve(!error);
        });
    });
  }
  try {
    process.kill(-child.pid, "SIGKILL");
    return Promise.resolve(true);
  } catch (error) {
    if (error.code !== "ESRCH") child.kill("SIGKILL");
    return Promise.resolve(error.code === "ESRCH");
  }
}

export async function runHyperframesJob(args, {timeoutMs = 15 * 60_000, stdout = "inherit"} = {}) {
  const {cli} = hyperframesPackage();
  const child = spawn(process.execPath, [cli, ...args], {
    stdio: ["inherit", stdout, "inherit"], env: hyperframesEnv(), detached: process.platform !== "win32", windowsHide: true,
  });
  let interruption, terminated;
  function interrupt(code, message, exitCode) {
    if (interruption || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
    interruption = Object.assign(new PlanError(code, message), {exitCode});
    terminated = terminateRenderTree(child);
  }
  const sigint = () => interrupt("RENDER_CANCELLED", "HyperFrames render cancelled", 130);
  const sigterm = () => interrupt("RENDER_CANCELLED", "HyperFrames render terminated", 143);
  const timer = setTimeout(() => interrupt("RENDER_TIMEOUT", "HyperFrames render exceeded its job deadline", 124), timeoutMs);
  process.once("SIGINT", sigint);
  process.once("SIGTERM", sigterm);
  try {
    const [status, signal] = await once(child, "exit");
    if (interruption) {
      if (!await terminated) {
        throw new PlanError("CLEANUP_FAILED", `${interruption.message}. Could not confirm termination of the entire render process tree.`);
      }
      throw interruption;
    }
    if (status !== 0) throw Object.assign(new Error(`hyperframes exited with ${signal ?? status}`), {exitCode: status ?? 1});
  } finally {
    clearTimeout(timer);
    process.removeListener("SIGINT", sigint);
    process.removeListener("SIGTERM", sigterm);
  }
}
