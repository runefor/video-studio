// Hands a prompt project to Video Editing as an editing.external-asset/1 bundle:
// exactly asset.json + asset.mov, then Editing's own `motion verify-asset` through the vedit bridge.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { editingProfile, requireEditingDelivery } from "../src/prompt/render-contract.mjs";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { digest } from "./media-folder.mjs";
import { loadProject } from "./projects.mjs";
import { projectEngine } from "./render-preflight.mjs";

const schema = "editing.external-asset/1";
const sortKeys = value => value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])])) : value;
// Editing requires its canonical form: sorted keys, compact separators, one final LF.
export const canonicalJson = value => JSON.stringify(sortKeys(value)) + "\n";

export function editingSidecar({plan, metadata, sha256, producer}) {
  return {
    schema, kind: "opaque", path: "asset.mov", sha256,
    frames: metadata.durationInFrames, fps: `${plan.fps}/1`, time_base: `1/${plan.fps}`,
    width: metadata.width, height: metadata.height,
    codec: editingProfile.codec, pix_fmt: editingProfile.pixelFormat, alpha: "none", audio_streams: 0,
    color_range: "pc", color_space: editingProfile.color.matrix,
    color_transfer: editingProfile.color.transfer, color_primaries: editingProfile.color.primaries,
    producer,
  };
}

export function verifyEditingBundle(dir) {
  const bridge = fileURLToPath(new URL("./vedit.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [bridge, "motion", "verify-asset", dir, "--json"], {encoding: "utf8", maxBuffer: 16 * 1024 * 1024});
  if (run.error) throw run.error;
  const output = (run.status === 0 ? run.stdout : run.stderr).trim();
  let report;
  try { report = JSON.parse(output.split(/\r?\n/).pop()); } catch { /* reported below */ }
  if (run.status !== 0 || report?.code !== "ok") {
    const reason = report?.code ? `${report.code}: ${report.message}` : output || `exit ${run.status}`;
    throw Object.assign(new Error(`Editing verify-asset rejected the bundle (${reason})`), {
      code: report?.code ?? "verification", details: report?.details, exitCode: run.status || 1,
    });
  }
  return report;
}

export async function deliver(project, {target, engine: selected, out, verify = true}) {
  if (target !== "editing") throw new PlanError("UNSUPPORTED_TARGET", `Unknown delivery target: ${target}. Use --target editing.`);
  if (project.kind !== "prompt") throw new Error("Choose a project made from a prompt.");
  if (verify && !process.env.VIDEO_EDITING_HOME) {
    throw new Error("unverified: set VIDEO_EDITING_HOME to a video-editing checkout so Editing can verify the bundle, or pass --no-verify to keep an unverified bundle.");
  }
  // The job digest covers the exact plan bytes this render reads.
  const job = readFileSync(project.file);
  const inputs = loadProject(project, JSON.parse(job));
  const engine = projectEngine(inputs.plan, selected);
  requireEditingDelivery(inputs.plan, engine, inputs.metadata);
  const dir = resolve(out ?? join("out", project.slug, "delivery"));
  if (existsSync(dir)) throw new Error(`${dir} already exists. Remove it or choose another --out.`);
  mkdirSync(dirname(dir), {recursive: true});
  const staging = mkdtempSync(join(dirname(dir), ".delivery-"));
  try {
    const movie = join(staging, "asset.mov");
    const {renderFFmpeg, rendererFingerprint} = await import("./render-ffmpeg.mjs");
    renderFFmpeg({...inputs, output: movie, profile: editingProfile});
    const sha256 = digest(movie);
    const {version} = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    // source_sha256 binds the FFmpeg build and this adapter's code (the same key previews use).
    const producer = {id: "video-studio", version, backend: "ffmpeg-filtergraph",
      source_sha256: rendererFingerprint(), job_sha256: createHash("sha256").update(job).digest("hex")};
    const sidecar = editingSidecar({...inputs, sha256, producer});
    writeFileSync(join(staging, "asset.json"), canonicalJson(sidecar));
    const report = verify ? verifyEditingBundle(staging) : undefined;
    renameSync(staging, dir);
    return {target, schema, bundle: dir, sha256, bytes: statSync(join(dir, "asset.mov")).size,
      frames: sidecar.frames, fps: sidecar.fps, verified: Boolean(report), ...(report && {editing: report.code})};
  } catch (error) {
    rmSync(staging, {recursive: true, force: true});
    throw error;
  }
}
