// Runs the sibling `video-editing` CLI (EDL -> verified Shotcut MLT) from this repo.
// Uses its own env (.venv-video-editing) so the video-editing checkout's .venv is never touched.
// Usage: npm run vedit -- <video-edit args>   e.g. npm run vedit -- validate-edl edit/x.edl.json --json
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const home = process.env.VIDEO_EDITING_HOME ?? "";
if (!existsSync(resolve(home, "pyproject.toml"))) {
  console.error(`video-editing not found at ${home} (set VIDEO_EDITING_HOME)`);
  process.exit(2);
}
const env = { ...process.env, UV_PROJECT_ENVIRONMENT: resolve(".venv-video-editing") };
const r = spawnSync("uv", ["run", "--locked", "--project", home, "video-edit", ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
});
process.exit(r.status ?? 1);
