import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PlanError } from "../src/prompt/scene-schema.mjs";

const release = {
  version: "0.1.0",
  file: "runefor-motion-0.1.0.tgz",
  sha256: "b730616a2bb8567d838ab7b13db97a7176074f4c682bf2b63fdb60e06c80e202",
  bytes: 31_957,
};
const defaultArchive = fileURLToPath(new URL(`../private/.motion-sdk/${release.file}`, import.meta.url));

export function loadMotionCore() {
  const archive = process.env.MOTION_SDK_TARBALL ? resolve(process.env.MOTION_SDK_TARBALL) : defaultArchive;
  const stat = statSync(archive, {throwIfNoEntry: false});
  if (!stat?.isFile()) {
    throw new PlanError("TOOL_UNAVAILABLE",
      `Download ${release.file} from the private Motion v${release.version} release and set MOTION_SDK_TARBALL`);
  }
  if (stat.size !== release.bytes) throw new PlanError("SDK_INTEGRITY", "Motion SDK archive size does not match the pinned release");
  const bytes = readFileSync(archive);
  if (createHash("sha256").update(bytes).digest("hex") !== release.sha256) {
    throw new PlanError("SDK_INTEGRITY", "Motion SDK archive SHA-256 does not match the pinned release");
  }
  const result = spawnSync("tar", ["-xOzf", "-", "package/dist/core/index.js"], {
    input: bytes, maxBuffer: 256 * 1024, timeout: 5000, windowsHide: true,
  });
  if (result.error?.code === "ENOENT") throw new PlanError("TOOL_UNAVAILABLE", "Install tar to read the local Motion SDK archive");
  if (result.error || result.status !== 0 || !result.stdout.length) {
    throw new PlanError("SDK_INTEGRITY", "Cannot read the verified Motion Core from the release archive");
  }
  return {version: release.version, data: result.stdout};
}
