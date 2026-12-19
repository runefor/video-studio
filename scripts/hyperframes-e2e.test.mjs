import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isHeadlessShellBinary, localBrowser } from "./engine.mjs";
import {
  analyzeRgbaAlphaEdge,
  buildChromeSmokeFlags,
  resolveSmokeBrowser,
  resolveSmokeOptions,
  runHyperframesSmoke,
} from "./smoke-hyperframes.mjs";

test("smoke options default to focus-safe headless mode and only enable GUI window on explicit request", () => {
  const def = resolveSmokeOptions([], {});
  assert.equal(def.headed, false);
  assert.equal(def.holdSeconds, 0);
  assert.equal(def.waitClose, false);
  assert.equal(def.keep, false);

  const fromFlag = resolveSmokeOptions(["--headed", "--hold-seconds", "3"], {});
  assert.equal(fromFlag.headed, true);
  assert.equal(fromFlag.holdSeconds, 3);

  const fromEnv = resolveSmokeOptions([], { STUDIO_BROWSER_HEADED: "1" });
  assert.equal(fromEnv.headed, true);
  assert.equal(fromEnv.holdSeconds, 5);

  // Explicit --headless overrides STUDIO_BROWSER_HEADED=1
  const forcedHeadless = resolveSmokeOptions(["--headless"], { STUDIO_BROWSER_HEADED: "1" });
  assert.equal(forcedHeadless.headed, false);
  assert.equal(forcedHeadless.holdSeconds, 0);

  assert.throws(() => resolveSmokeOptions(["--headed", "--headless"], {}), { code: "INVALID_ARGS" });
  assert.throws(() => resolveSmokeOptions(["--wait-close"], {}), { code: "INVALID_ARGS" });
  assert.throws(() => resolveSmokeOptions(["--hold-seconds", "-1"], {}), { code: "INVALID_ARGS" });
});

test("buildChromeSmokeFlags prevents focus stealing by default and enables window bringToFront only when headed", () => {
  const headless = buildChromeSmokeFlags({ headed: false, userDataDir: "/tmp/p", width: 1080, height: 1080 });
  assert.equal(headless.bringToFront, false);
  assert.equal(headless.windowsHide, true);
  assert.ok(headless.flags.includes("--headless=new"));
  assert.ok(headless.flags.includes("--no-startup-window"));
  assert.ok(headless.flags.includes("--silent-launch"));

  const headed = buildChromeSmokeFlags({ headed: true, userDataDir: "/tmp/p", width: 1080, height: 1080 });
  assert.equal(headed.bringToFront, true);
  assert.equal(headed.windowsHide, false);
  assert.ok(!headed.flags.includes("--headless=new"));
  assert.ok(!headed.flags.includes("--no-startup-window"));
  assert.ok(!headed.flags.includes("--silent-launch"));
});

test("browser resolution prefers cached chrome-headless-shell in headless mode and requires full GUI Chrome when headed", t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-browser-pick-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const shellDir = join(dir, "cache", "chrome", "mac_arm-158.0.8127.88", "chrome-headless-shell-mac-arm64");
  mkdirSync(shellDir, { recursive: true });
  const shellBin = join(shellDir, "chrome-headless-shell");
  writeFileSync(shellBin, "#!/bin/sh\n");

  const guiBin = join(dir, "Google Chrome");
  writeFileSync(guiBin, "#!/bin/sh\n");

  assert.equal(isHeadlessShellBinary(shellBin), true);
  assert.equal(isHeadlessShellBinary(guiBin), false);

  const envWithCache = { HYPERFRAMES_CACHE_DIR: join(dir, "cache"), PATH: "" };
  assert.equal(localBrowser(envWithCache, { gui: false }), shellBin);

  const headlessResolved = resolveSmokeBrowser(
    { ...envWithCache, HYPERFRAMES_GUI_BROWSER_PATH: guiBin },
    { headed: false },
  );
  assert.equal(headlessResolved.captureBrowserPath, shellBin);
  assert.equal(headlessResolved.inspectBrowserPath, shellBin);

  const headedResolved = resolveSmokeBrowser(
    { PRODUCER_HEADLESS_SHELL_PATH: shellBin, HYPERFRAMES_GUI_BROWSER_PATH: guiBin, PATH: "" },
    { headed: true },
  );
  assert.equal(headedResolved.captureBrowserPath, shellBin);
  assert.equal(headedResolved.inspectBrowserPath, guiBin);

  // If only chrome-headless-shell exists and no GUI Chrome exists anywhere, --headed fails explicitly:
  assert.throws(
    () => resolveSmokeBrowser({ HYPERFRAMES_BROWSER_PATH: shellBin, PATH: "" }, { headed: true }),
    error => !localBrowser({ PATH: "" }, { gui: true }) ? error.code === "TOOL_UNAVAILABLE" : true,
  );
});

test("analyzeRgbaAlphaEdge counts transparent, semi-transparent, dirty zero-alpha and white-halo blowout pixels", () => {
  const pixels = Buffer.from([
    0, 0, 0, 0,         // clean transparent
    12, 0, 0, 0,        // dirty zero-alpha
    180, 140, 110, 128, // clean shaded semi-transparent DOF edge
    255, 255, 255, 64,  // blown-out pure white semi-transparent pixel
    40, 90, 200, 255,   // opaque foreground
    30, 80, 190, 255,   // opaque foreground
  ]);
  const report = analyzeRgbaAlphaEdge(pixels, 3, 2);
  assert.deepEqual(report, {
    transparentPixels: 2,
    semiTransparentPixels: 2,
    opaquePixels: 2,
    dirtyZeroAlphaPixels: 1,
    pureWhiteSemiPixels: 1,
    whiteHaloBlowoutRatio: 0.5,
  });
});

test(
  "Chrome HyperFrames E2E smoke delivers lossless Hero3D + rain Straight RGBA8 and composites in FFmpeg gbrp",
  { skip: process.env.STUDIO_VERIFY_HYPERFRAMES_E2E !== "1", timeout: 300_000 },
  async () => {
    const headed = truthy(process.env.STUDIO_BROWSER_HEADED);
    const result = await runHyperframesSmoke({ headed, holdSeconds: headed ? 3 : 0 });
    assert.equal(result.status, "ok");
    assert.equal(result.focusSafeHeadless, !headed);
    assert.equal(result.movRgbaBitExact, true);
    assert.equal(result.shuffledSeekDeterministic, true);
  },
);

function truthy(v) {
  return ["1", "true", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());
}
