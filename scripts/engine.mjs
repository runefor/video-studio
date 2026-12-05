// Resolve the pinned local CLI directly so spaces and shell metacharacters stay literal on all platforms.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
function hyperframesEnv() {
  const env = {...process.env, HYPERFRAMES_NO_TELEMETRY: "1"};
  if (!env.HYPERFRAMES_CACHE_DIR) {
    env.HYPERFRAMES_CACHE_DIR = resolve("node_modules", ".cache", "hyperframes");
    mkdirSync(env.HYPERFRAMES_CACHE_DIR, {recursive: true, mode: 0o700});
  }
  if (!env.HYPERFRAMES_BROWSER_PATH && !env.PRODUCER_HEADLESS_SHELL_PATH && !env.PUPPETEER_EXECUTABLE_PATH) {
    const paths = (env.PATH ?? "").split(delimiter).filter(Boolean);
    const names = process.platform === "win32" ? ["chrome.exe", "chromium.exe"] : ["chromium", "chromium-browser", "google-chrome"];
    const candidates = paths.flatMap(dir => names.map(name => join(dir, name)));
    if (process.platform === "darwin") candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium");
    const browser = candidates.find(path => existsSync(path));
    if (browser) env.HYPERFRAMES_BROWSER_PATH = browser;
  }
  return env;
}

export function runEngine(engine, args) {
  const pkg = require.resolve(engine === "remotion" ? "@remotion/cli/package.json" : "hyperframes/package.json");
  const bin = JSON.parse(readFileSync(pkg, "utf8")).bin[engine];
  const result = spawnSync(process.execPath, [resolve(dirname(pkg), bin), ...args], {
    stdio: "inherit",
    env: engine === "hyperframes" ? hyperframesEnv() : process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw Object.assign(new Error(`${engine} exited with ${result.signal ?? result.status}`), {exitCode: result.status ?? 1});
  }
}
