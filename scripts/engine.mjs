// Resolve the pinned local CLI directly so spaces and shell metacharacters stay literal on all platforms.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const studioPackage = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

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

export function localBrowser(env = process.env) {
  const configured = env.HYPERFRAMES_BROWSER_PATH || env.PRODUCER_HEADLESS_SHELL_PATH || env.PUPPETEER_EXECUTABLE_PATH;
  if (configured) return configured;
  const paths = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const names = process.platform === "win32" ? ["chrome.exe", "chromium.exe"] : ["chromium", "chromium-browser", "google-chrome"];
  const candidates = paths.flatMap(dir => names.map(name => join(dir, name)));
  if (process.platform === "darwin") candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium");
  if (process.platform === "win32") {
    for (const dir of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push(join(dir, "Google", "Chrome", "Application", "chrome.exe"));
    }
  }
  return candidates.find(path => existsSync(path));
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
