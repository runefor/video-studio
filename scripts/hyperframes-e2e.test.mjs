import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildCdpLaunchConfig, findChrome } from "../.agents/skills/motionmaxxing/scripts/_cdp.mjs";
import { isBrowserHeaded, isHeadlessShellBinary, localBrowser } from "./engine.mjs";
import {
  analyzeRgbaAlphaEdge,
  buildChromeSmokeFlags,
  resolveSmokeBrowser,
  resolveSmokeOptions,
  runHyperframesSmoke,
} from "./smoke-hyperframes.mjs";

test("smoke options default to focus-safe headless mode and only enable GUI window on explicit request", () => {
  assert.equal(isBrowserHeaded({}), false);
  assert.equal(isBrowserHeaded({ STUDIO_BROWSER_HEADED: "0" }), false);
  assert.equal(isBrowserHeaded({ STUDIO_BROWSER_HEADED: "1" }), true);
  assert.equal(isBrowserHeaded({ STUDIO_BROWSER_HEADED: "true" }), true);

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

test("both smoke-hyperframes and _cdp.mjs omit Page.bringToFront and apply headless focus protection by default", () => {
  const smokeHeadless = buildChromeSmokeFlags({ headed: false, userDataDir: "/tmp/p", width: 1080, height: 1080 });
  const cdpHeadless = buildCdpLaunchConfig({ headless: true, userDataDir: "/tmp/p", width: 1080, height: 1080 });
  for (const cfg of [smokeHeadless, cdpHeadless]) {
    assert.equal(cfg.bringToFront, false);
    assert.equal(cfg.windowsHide, true);
    assert.ok(cfg.flags.includes("--headless=new"));
    assert.ok(cfg.flags.includes("--no-startup-window"));
    assert.ok(cfg.flags.includes("--silent-launch"));
  }

  const smokeHeaded = buildChromeSmokeFlags({ headed: true, userDataDir: "/tmp/p", width: 1080, height: 1080 });
  const cdpHeaded = buildCdpLaunchConfig({ headless: false, userDataDir: "/tmp/p", width: 1080, height: 1080 });
  for (const cfg of [smokeHeaded, cdpHeaded]) {
    assert.equal(cfg.bringToFront, true);
    assert.equal(cfg.windowsHide, false);
    assert.ok(!cfg.flags.includes("--headless=new"));
    assert.ok(!cfg.flags.includes("--no-startup-window"));
    assert.ok(!cfg.flags.includes("--silent-launch"));
  }
});

test("browser resolution prefers cached chrome-headless-shell in headless mode and requires full GUI Chrome when headed", t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-browser-pick-"));
  const savedChromePath = process.env.CHROME_PATH;
  t.after(() => {
    if (savedChromePath === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = savedChromePath;
    rmSync(dir, { recursive: true, force: true });
  });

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

  // _cdp.mjs findChrome accepts headless-shell when headless=true, and skips headless-shell when headless=false:
  process.env.CHROME_PATH = shellBin;
  assert.equal(findChrome({ headless: true }), shellBin);
  if (localBrowser({ PATH: "" }, { gui: true })) {
    assert.notEqual(findChrome({ headless: false }), shellBin);
  }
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
    const headed = isBrowserHeaded(process.env);
    const result = await runHyperframesSmoke({ headed, holdSeconds: headed ? 3 : 0 });
    assert.equal(result.status, "ok");
    assert.equal(result.focusSafeHeadless, !headed);
    assert.equal(result.movRgbaBitExact, true);
    assert.equal(result.shuffledSeekDeterministic, true);
  },
);

test("HyperFrames refuses undecodable media, records hand edits and never delivers them", {
  skip: process.env.STUDIO_VERIFY_HYPERFRAMES_E2E !== "1", timeout: 300_000,
}, t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-hf-edits-"));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [studio, ...args], {cwd, encoding: "utf8"});
  const make = slug => assert.equal(run("make", "문구: 원본 문구", "--slug", slug, "--engine", "hyperframes", "--seconds", "1",
    "--fps", "25", "--format", "square", "--draft").status, 0);
  const verify = slug => JSON.parse(run("verify", slug, "--json").stdout)[0];

  make("edit-01");
  assert.equal(run("render", "edit-01").status, 0);
  assert.equal(verify("edit-01").status, "verified");
  const root = join(cwd, "private/edit-01/hyperframes");
  const page = join(root, readdirSync(root)[0], "index.html");
  const original = readFileSync(page, "utf8");
  writeFileSync(page, original.replace("원본 문구", "수정된 문구"));
  const edited = run("render", "edit-01");
  assert.equal(edited.status, 0, edited.stderr);
  assert.match(edited.stdout, /직접 고친 파일/);
  const record = JSON.parse(readFileSync(join(cwd, "out/edit-01/hyperframes.record.json"), "utf8"));
  assert.deepEqual(record.inputs.filter(input => input.role === "edited-snapshot").map(input => input.path), [relative(cwd, page).split(sep).join("/")]);
  writeFileSync(page, original);
  assert.equal(verify("edit-01").errors[0].code, "STALE_INPUT");
  writeFileSync(page, original.replace("원본 문구", "수정된 문구"));
  const delivered = run("deliver", "edit-01", "--target", "render-result", "--engine", "hyperframes");
  assert.notEqual(delivered.status, 0);
  assert.match(delivered.stderr, /edited by hand/);

  make("bad-01");
  const file = join(cwd, "private/bad-01/video.json");
  const plan = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(plan.scenes[0], {kind: "image", image: "broken.png"});
  writeFileSync(file, JSON.stringify(plan));
  writeFileSync(join(cwd, "public/bad-01/broken.png"), "not a picture");
  assert.notEqual(run("render", "bad-01").status, 0);
  assert.equal(existsSync(join(cwd, "out/bad-01/hyperframes.mp4")), false);
});
