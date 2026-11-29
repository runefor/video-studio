// Runs the sibling `video-editing` CLI (EDL -> verified Shotcut MLT) from this repo.
// Uses its own env (.venv-video-editing) so the video-editing checkout's .venv is never touched.
// Usage: npm run vedit -- <video-edit args>   e.g. npm run vedit -- validate-edl edit/x.edl.json --json
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const home = process.env.VIDEO_EDITING_HOME;
const usage = "VIDEO_EDITING_HOME must point to a local checkout of the video-editing CLI repo.\nBash: export VIDEO_EDITING_HOME=/path/to/video-editing\nPowerShell: $env:VIDEO_EDITING_HOME=\"C:\\path\\to\\video-editing\"";
if (!home || !existsSync(resolve(home, "pyproject.toml"))) {
  console.error(usage);
  process.exit(2);
}
const env = { ...process.env, UV_PROJECT_ENVIRONMENT: resolve(".venv-video-editing") };
const r = spawnSync("uv", ["run", "--locked", "--project", home, "video-edit", ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
});
process.exit(r.status ?? 1);
