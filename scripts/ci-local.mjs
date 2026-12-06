import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const browserVariables = {
  remotion: "REMOTION_BROWSER_EXECUTABLE",
  hyperframes: "HYPERFRAMES_BROWSER_PATH",
};

function run(command, args, {capture = false, cwd = root, env = process.env} = {}) {
  const result = spawnSync(command, args, {
    cwd, env, encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = capture && result.stderr.trim();
    throw new Error(`${command} ${args[0]} failed (${result.signal ?? result.status})${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout;
}

function checkMediaTools() {
  for (const tool of ["ffmpeg", "ffprobe"]) {
    let version;
    try {
      version = run(tool, ["-version"], {capture: true});
    } catch {
      throw new Error(`Install ${tool} and put it on PATH before running local CI. Render tests may otherwise be skipped.`);
    }
    console.log(version.split(/\r?\n/, 1)[0]);
  }
  const filters = run("ffmpeg", ["-hide_banner", "-filters"], {capture: true});
  const encoders = run("ffmpeg", ["-hide_banner", "-encoders"], {capture: true});
  const names = output => new Set(output.split(/\r?\n/).map(line => line.trim().split(/\s+/)[1]));
  const availableFilters = names(filters);
  const availableEncoders = names(encoders);
  const missing = ["drawtext", "perspective"].filter(name => !availableFilters.has(name))
    .concat(["libx264", "aac"].filter(name => !availableEncoders.has(name)));
  if (missing.length) {
    throw new Error(`FFmpeg on PATH is missing ${missing.join(", ")}. Install a build that provides those filters and encoders.`);
  }
}

function checkExport(cwd, slug, engine) {
  const target = join(cwd, "out", slug, `${engine}.mp4`);
  const probe = JSON.parse(run("ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-count_frames",
    "-show_entries", "stream=codec_name,width,height,r_frame_rate,nb_read_frames,duration",
    "-of", "json", target,
  ], {capture: true}));
  const video = probe.streams?.[0];
  if (video?.codec_name !== "h264" || video.width !== 1080 || video.height !== 1080 ||
      video.r_frame_rate !== "30/1" || Number(video.nb_read_frames) !== 30 ||
      Number(video.duration) !== 1) {
    throw new Error(`${engine} smoke export must be 1080×1080 H.264, 30 fps, 30 frames and 1 second. Got ${JSON.stringify(video)}.`);
  }
  console.log(`${engine} smoke export verified: 1080×1080, 30 fps, 30 decoded frames, 1 second.`);
}

function main() {
  const {values} = parseArgs({options: {
    engine: {type: "string", multiple: true},
    help: {type: "boolean"},
  }});
  if (values.help) {
    console.log("npm run ci:local -- [--engine remotion] [--engine hyperframes]");
    return;
  }
  const browserEngines = [...new Set(values.engine ?? [])];
  const env = {...process.env, HYPERFRAMES_NO_TELEMETRY: "1"};
  for (const engine of browserEngines) {
    if (!Object.hasOwn(browserVariables, engine)) throw new Error("Use --engine remotion or hyperframes. FFmpeg always runs.");
    const variable = browserVariables[engine];
    const browser = env[variable];
    if (!browser || !isAbsolute(browser) || !statSync(browser, {throwIfNoEntry: false})?.isFile()) {
      throw new Error(`Set ${variable} to the absolute path of a locally installed Chrome/Chromium executable.`);
    }
    console.log(`${engine} browser: ${browser}`);
  }
  if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Install Node.js 22 or newer.");
  if (!process.env.npm_execpath) throw new Error("Run this command as npm run ci:local.");
  console.log(`Local CI on ${process.platform}/${process.arch} with Node.js ${process.version}`);
  checkMediaTools();
  run(process.execPath, [process.env.npm_execpath, "ci", "--no-audit", "--no-fund"], {env});
  run(process.execPath, [process.env.npm_execpath, "run", "verify"], {env});

  const slug = "ci-smoke";
  const cwd = mkdtempSync(join(tmpdir(), "video-studio-ci-"));
  const studio = join(root, "scripts", "studio.mjs");
  try {
    // Remotion bundles public/ from the working directory. Use only the fixture's assets.
    if (browserEngines.includes("remotion")) {
      const kind = process.platform === "win32" ? "junction" : "dir";
      for (const directory of ["src", "node_modules"]) {
        symlinkSync(join(root, directory), join(cwd, directory), kind);
      }
      for (const file of ["remotion.config.ts", "tsconfig.json"]) {
        copyFileSync(join(root, file), join(cwd, file));
      }
    }
    run(process.execPath, [studio, "make", "문구: 검증용 장면", "--slug", slug,
      "--seconds", "1", "--fps", "30", "--format", "square", "--draft"], {cwd, env});
    run(process.execPath, [studio, "render", slug], {cwd, env});
    checkExport(cwd, slug, "ffmpeg");
    for (const engine of browserEngines) {
      run(process.execPath, [studio, "render", slug, "--engine", engine], {cwd, env});
      checkExport(cwd, slug, engine);
    }
  } finally {
    rmSync(cwd, {recursive: true, force: true, maxRetries: 3});
  }
}

try {
  main();
} catch (error) {
  console.error(`Local CI: ${error.message}`);
  process.exitCode = 1;
}
