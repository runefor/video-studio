// Explicit staged CLI adapter for the pinned @runefor/motion 0.2.0 SDK tarball.
// Never imports Motion or Video Editing internal source modules.
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { buildMovDerivationReceipt, canonicalJson, verifyEditingRenderResult } from "./deliver.mjs";
import { localBrowser } from "./engine.mjs";
import { receiveMotionResult } from "./motion-result.mjs";
import { verifyMotionSdkArchive } from "./motion-sdk.mjs";
import { muxPngSequenceToMov } from "./png-canonical.mjs";
import { inspectTool } from "./render-preflight.mjs";

const motionCliAdapterFile = fileURLToPath(import.meta.url);

function findPlaywrightNodeModules(motionHome) {
  const roots = motionHome !== undefined
    ? [resolve(motionHome)]
    : process.env.MOTION_SDK_HOME
      ? [resolve(process.env.MOTION_SDK_HOME)]
      : [];
  for (const root of roots) {
    let current = root;
    while (true) {
      const candidate = join(current, "node_modules");
      if (existsSync(join(candidate, "playwright", "package.json"))) return candidate;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return null;
}

export function preflightMotionCli({
  archivePath, expectedSha256, motionHome, browserPath, preferredVersion = "0.2.0",
} = {}) {
  const verified = verifyMotionSdkArchive({ archivePath, expectedSha256, preferredVersion });
  if (verified.pkg.bin?.motion?.replace(/^\.\//, "") !== "dist/cli/motion.js" || !verified.files.has("dist/cli/motion.js")) {
    throw new PlanError("SDK_INTEGRITY", "Motion SDK archive is missing the expected dist/cli/motion.js entry point");
  }
  const nodeModules = findPlaywrightNodeModules(motionHome);
  if (!nodeModules) {
    throw new PlanError(
      "TOOL_UNAVAILABLE",
      "Set MOTION_SDK_HOME to a directory whose node_modules provides playwright (matching the pinned Motion SDK).",
    );
  }
  const browser = browserPath ?? process.env.MOTION_CHROMIUM ?? process.env.HYPERFRAMES_BROWSER_PATH ?? localBrowser();
  if (!browser || !statSync(browser, { throwIfNoEntry: false })?.isFile()) {
    throw new PlanError("TOOL_UNAVAILABLE", "Set MOTION_CHROMIUM or HYPERFRAMES_BROWSER_PATH to a local Chromium/Chrome executable.");
  }
  return {
    ...verified,
    nodeModules,
    browserPath: realpathSync(browser),
    nodePath: realpathSync(process.execPath),
  };
}

function writeVerifiedArchive(files, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  for (const [relPath, content] of files) {
    const dest = join(targetDir, ...relPath.split("/"));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content, { flag: "wx" });
  }
}

export async function withStagedMotionCli(options, callback) {
  const info = preflightMotionCli(options);
  const stageRoot = options.stageParent
    ? (mkdirSync(options.stageParent, { recursive: true }), mkdtempSync(join(resolve(options.stageParent), ".motion-cli-")))
    : mkdtempSync(join(resolve("out"), ".motion-cli-"));
  try {
    const sdkDir = join(stageRoot, "sdk");
    // No symlinks inside sdkDir: Motion's identifySdk checks regular files strictly inside installedRoot.
    writeVerifiedArchive(info.files, sdkDir);
    symlinkSync(info.nodeModules, join(stageRoot, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    const cliEntry = join(sdkDir, "dist", "cli", "motion.js");
    const env = {
      ...process.env,
      MOTION_CHROMIUM: info.browserPath,
    };
    const doctor = spawnSync(process.execPath, [cliEntry, "doctor", "--format", "json"], {
      env, encoding: "utf8", timeout: 30_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
    });
    if (doctor.error || doctor.status !== 0) {
      throw new PlanError(
        "TOOL_UNAVAILABLE",
        `Motion CLI doctor preflight failed: ${(doctor.stderr || doctor.stdout || doctor.error?.message || "").trim()}`,
      );
    }
    const doctorReport = JSON.parse(doctor.stdout);
    if (!doctorReport.ok) {
      throw new PlanError("TOOL_UNAVAILABLE", `Motion CLI environment is missing required tools: ${doctor.stdout.trim()}`);
    }
    const run = (cliArgs, runOptions = {}) => {
      const result = spawnSync(process.execPath, [cliEntry, ...cliArgs], {
        env,
        encoding: "utf8",
        timeout: runOptions.timeout ?? 15 * 60_000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        cwd: runOptions.cwd,
      });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || `exit ${result.status}`).trim();
        throw new PlanError("MOTION_CLI_FAILED", `Motion CLI failed (${cliArgs[0]}): ${detail}`);
      }
      return result;
    };
    return await callback({ info, cliEntry, doctor: doctorReport, run, stageRoot });
  } finally {
    rmSync(stageRoot, { recursive: true, force: true });
  }
}

export async function renderMotionProject({
  manifestPath, outDir, profile = "png-sequence-rgba/1", jobId, concurrency,
  deriveMov = false, verifyEditing = false, editingPolicy = "strict-handoff/1",
  archivePath, expectedSha256, motionHome, browserPath,
}) {
  if (!["png-sequence-rgba/1", "png-sequence-rgb/1"].includes(profile)) {
    throw new PlanError("UNSUPPORTED_PROFILE", `Unsupported Motion render-result profile: ${profile}`);
  }
  if (verifyEditing && !deriveMov) {
    throw new PlanError("UNSUPPORTED_PROFILE", "--verify-editing on render-motion requires --derive-mov.");
  }
  if (verifyEditing && !["media-inspection/1", "strict-handoff/1"].includes(editingPolicy)) {
    throw new PlanError("UNSUPPORTED_POLICY", `Unsupported --editing-policy: ${editingPolicy}`);
  }
  if (verifyEditing && !process.env.VIDEO_EDITING_HOME) {
    throw new PlanError("TOOL_UNAVAILABLE", "Set VIDEO_EDITING_HOME to a video-editing checkout so Editing can verify the render result.");
  }
  const absManifest = resolve(manifestPath);
  const absOut = resolve(outDir);
  if (existsSync(absOut)) {
    throw new PlanError("OUTPUT_EXISTS", `${absOut} already exists. Remove it or choose another --out.`);
  }
  mkdirSync(dirname(absOut), { recursive: true });
  const workDir = mkdtempSync(join(dirname(absOut), ".motion-run-"));
  let verificationReportPath;
  try {
    return await withStagedMotionCli(
      { archivePath, expectedSha256, motionHome, browserPath, stageParent: dirname(absOut) },
      async ({ info, run }) => {
        const rawDir = join(workDir, "raw");
        const receivedDir = join(workDir, "received");
        const args = [
          "render-result", absManifest,
          "--profile", profile,
          "--output", rawDir,
          "--sdk-archive", info.archive,
          "--sdk-sha256", info.sha256,
        ];
        if (jobId) args.push("--job-id", jobId);
        if (concurrency !== undefined) args.push("--concurrency", String(concurrency));
        run(args);

        const studioReportPath = await receiveMotionResult(rawDir, receivedDir);
        const studioReport = JSON.parse(readFileSync(studioReportPath, "utf8"));
        const bundleDir = join(workDir, "publish");
        renameSync(join(receivedDir, "bundle"), bundleDir);
        const receiptBytes = readFileSync(join(bundleDir, "render-result.json"));
        const receipt = JSON.parse(receiptBytes.toString("utf8"));

        let derivationSummary;
        let editingSummary;
        if (deriveMov) {
          const movFile = join(bundleDir, "movie.mov");
          const ffmpegArgs = muxPngSequenceToMov({
            framesDir: join(bundleDir, "frames"),
            frameCount: receipt.output.timing.frameCount,
            fps: receipt.output.timing.fps,
            outputMov: movFile,
          });
          const ffmpegVersion = inspectTool("ffmpeg") ?? "local";
          const derivation = buildMovDerivationReceipt({
            slug: receipt.jobId,
            plan: { fps: receipt.output.timing.fps },
            metadata: { durationInFrames: receipt.output.timing.frameCount, width: receipt.output.media.width, height: receipt.output.media.height },
            profileSpec: { alphaMode: profile === "png-sequence-rgba/1" ? "straight" : "opaque" },
            receipt,
            receiptBytes,
            ffmpegVersion,
            ffmpegArgs,
            movFile,
            timing: receipt.output.timing,
            transformerFile: motionCliAdapterFile,
            transformerId: "video-studio-motion-cli",
          });
          const derivationBytes = Buffer.from(canonicalJson(derivation), "utf8");
          writeFileSync(join(bundleDir, "derivation.json"), derivationBytes, { flag: "wx" });
          derivationSummary = {
            schema: derivation.schema,
            profile: derivation.output.media.profile,
            movie: join(absOut, "movie.mov"),
            sha256: derivation.output.file.sha256,
            bytes: derivation.output.file.bytes,
          };

          if (verifyEditing) {
            const reportPath = `${absOut}-verification.json`;
            const handoff = editingPolicy === "strict-handoff/1"
              ? {
                schema: "editing.render-result-trust/1",
                inputs: {
                  job_path: absManifest,
                  project_path: absManifest,
                  assets_root: dirname(absManifest),
                },
                origin: {
                  producer_id: receipt.producer.id,
                  producer_version: receipt.producer.version,
                  backend: receipt.producer.backend,
                  readiness_policy: receipt.readiness.policy,
                  distribution_path: info.archive,
                  expected_distribution_sha256: info.sha256,
                  transformer_path: motionCliAdapterFile,
                  expected_transformer_sha256: derivation.transformer.artifact.sha256,
                  tool_paths: {
                    node: info.nodePath,
                    chromium: info.browserPath,
                  },
                },
              }
              : undefined;
            editingSummary = verifyEditingRenderResult({
              bundleDir,
              reportPath,
              policy: editingPolicy,
              handoff,
            });
            verificationReportPath = reportPath;
          }
        }

        renameSync(bundleDir, absOut);
        return {
          bundle: absOut,
          schema: receipt.schema,
          profile,
          producer: receipt.producer.id,
          version: receipt.producer.version,
          backend: receipt.producer.backend,
          frames: receipt.output.timing.frameCount,
          fps: receipt.output.timing.fps,
          sdkSha256: info.sha256,
          studioVerification: studioReport.verdict,
          ...(derivationSummary && { derivation: derivationSummary }),
          ...(editingSummary && { editing: editingSummary.code, editingPolicy, editingReport: verificationReportPath }),
        };
      },
    );
  } catch (error) {
    if (verificationReportPath) rmSync(verificationReportPath, { force: true });
    throw error;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
