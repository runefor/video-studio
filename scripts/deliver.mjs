// Lossless cross-repository delivery:
// 1. `--target editing` -> Video Editing `editing.external-asset/1` bundle (`asset.json` + `asset.mov`)
//    from either FFmpeg or HyperFrames (canonical RGB24 PNG sequence -> zero-reencode packet copy).
// 2. `--target render-result` -> Common `render-result/1` sequence bundle (`render-result.json` + `frames/`)
//    supporting `png-sequence-rgb/1` and `png-sequence-rgba/1`, plus optional `derivation/1` MOV (`--derive-mov`).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { heroModels } from "../src/prompt/hero-models.mjs";
import { editingProfile, requireEditingDelivery, requireRenderResultDelivery } from "../src/prompt/render-contract.mjs";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { digest } from "./media-folder.mjs";
import { inspectPng, validateCommonContract } from "./motion-result.mjs";
import { muxPngSequenceToMov, normalizeCapturedSequence } from "./png-canonical.mjs";
import { loadProject } from "./projects.mjs";
import { preflightRender, projectEngine, verifyMp4Profile } from "./render-preflight.mjs";
import { collectSequenceAssets } from "./sequence-assets.mjs";

const editingSchema = "editing.external-asset/1";
const renderResultSchema = "render-result/1";
const derivationSchema = "derivation/1";
const packageFile = fileURLToPath(new URL("../package.json", import.meta.url));
const deliverScriptFile = fileURLToPath(import.meta.url);

const sortKeys = value => Array.isArray(value)
  ? value.map(sortKeys)
  : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]))
    : value;
// Editing requires its canonical form: sorted keys, compact separators, one final LF.
export const canonicalJson = value => JSON.stringify(sortKeys(value)) + "\n";
const sha256Bytes = bytes => createHash("sha256").update(bytes).digest("hex");
const blobBytes = bytes => ({ bytes: Math.max(1, bytes.length), sha256: sha256Bytes(bytes) });
const safeContractId = (text, fallback = "artifact") => {
  const cleaned = String(text ?? "").replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  return (cleaned || fallback).slice(0, 128);
};

export function editingSidecar({plan, metadata, sha256, producer}) {
  return {
    schema: editingSchema, kind: "opaque", path: "asset.mov", sha256,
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

function collectReferencedInputAssets(plan, assetsDir) {
  const entries = [];
  const seen = new Set();
  const add = (relPath, role) => {
    if (!relPath) return;
    const normalized = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(normalized) || normalized.length > 240) {
      throw new PlanError("INVALID_ASSET_PATH",
        `render-result/1 requires portable ASCII asset paths within public/${plan.slug}: ${normalized}`);
    }
    const full = join(assetsDir, normalized);
    const bytes = readFileSync(full);
    seen.add(key);
    entries.push({
      id: `asset-${entries.length + 1}`,
      role,
      file: { path: normalized, ...blobBytes(bytes) },
    });
  };
  add(plan.logo, "logo");
  for (const scene of plan.scenes) {
    if (scene.image) add(scene.image, "image");
    if (scene.video) add(scene.video, "video");
  }
  for (const layer of heroModels(plan)) {
    if (layer.asset) add(layer.asset, "model");
    if (layer.manifest?.path) add(layer.manifest.path, "manifest");
  }
  for (const seqFile of collectSequenceAssets(plan, assetsDir)) {
    add(seqFile, "sequence");
  }
  return entries;
}

function buildToolList(preflightTools) {
  const all = { node: process.version, ...preflightTools };
  return Object.entries(all).map(([name, ver]) => ({
    id: safeContractId(name, "tool"),
    version: String(ver),
    artifact: blobBytes(Buffer.from(`${name}@${ver}`)),
  }));
}

export function buildRenderResultReceipt({
  slug, plan, metadata, profileSpec, backend, sourceSha256, sourceBytesLength,
  jobBytes, copyBytes, assets, preflightTools, frames, engine,
}) {
  const pkgBytes = readFileSync(packageFile);
  const { version } = JSON.parse(pkgBytes.toString("utf8"));
  const rgba = profileSpec.alphaMode === "straight";
  const frameCount = metadata.durationInFrames;
  const media = {
    profile: profileSpec.profile,
    width: metadata.width,
    height: metadata.height,
    container: "png-sequence",
    video: {
      codec: "png",
      pixelFormat: rgba ? "rgba" : "rgb24",
      bitDepth: 8,
      alpha: rgba ? "straight" : "none",
    },
    color: {
      matrix: "gbr",
      range: "full",
      primaries: "unspecified",
      transfer: "unspecified",
    },
    audio: { mode: "none", streams: 0 },
  };
  const receipt = {
    schema: renderResultSchema,
    status: "complete",
    jobId: safeContractId(slug, "job"),
    attemptId: "attempt-1",
    producer: {
      id: "video-studio",
      version: safeContractId(version, "1.0.0"),
      backend: safeContractId(backend, "backend"),
      distribution: {
        kind: "producer-package",
        id: "video-studio",
        version: safeContractId(version, "1.0.0"),
        artifact: blobBytes(pkgBytes),
      },
      source: {
        artifact: { bytes: Math.max(1, sourceBytesLength), sha256: sourceSha256 },
      },
      tools: buildToolList(preflightTools),
    },
    inputs: {
      job: blobBytes(jobBytes),
      project: blobBytes(copyBytes.length ? copyBytes : Buffer.from("\n")),
      assets,
    },
    requested: {
      profile: profileSpec.profile,
      quality: "fixed-export",
    },
    readiness: {
      status: "all-frames-ready",
      readyFrameCount: frameCount,
      policy: engine === "hyperframes" ? "hf-build-ready-fence-v1" : "ffmpeg-filtergraph-v1",
    },
    output: {
      id: safeContractId(slug, "sequence"),
      kind: "sequence",
      media,
      timing: {
        fps: `${plan.fps}/1`,
        timeBase: `1/${plan.fps}`,
        frameCount,
        durationTicks: String(frameCount),
      },
      frames,
    },
  };
  if (!validateCommonContract(receipt)) {
    throw new PlanError("INVALID_RENDER_RESULT", "Generated render-result/1 receipt did not satisfy the common schema");
  }
  return receipt;
}

export function buildMovDerivationReceipt({
  slug, plan, metadata, profileSpec, receipt, receiptBytes, ffmpegVersion, ffmpegArgs, movFile,
  timing: explicitTiming, transformerFile = deliverScriptFile, transformerId = "video-studio-deliver",
}) {
  const pkgBytes = readFileSync(packageFile);
  const { version } = JSON.parse(pkgBytes.toString("utf8"));
  const transformerBytes = readFileSync(transformerFile);
  const movBytes = statSync(movFile).size;
  const movSha = digest(movFile);
  const rgba = profileSpec.alphaMode === "straight";
  const frameCount = explicitTiming?.frameCount ?? metadata.durationInFrames;
  const timing = explicitTiming ?? {
    fps: `${plan.fps}/1`,
    timeBase: `1/${plan.fps}`,
    frameCount,
    durationTicks: String(frameCount),
  };
  const trackTimescale = Number(String(timing.fps).split("/")[0]);
  const ffmpegVer = String(ffmpegVersion || "local");
  const derivation = {
    schema: derivationSchema,
    status: "complete",
    transformer: {
      id: safeContractId(transformerId, "transformer"),
      version: safeContractId(version, "1.0.0"),
      artifact: blobBytes(transformerBytes),
    },
    input: {
      schema: renderResultSchema,
      sha256: sha256Bytes(receiptBytes),
      artifactId: receipt.output.id,
      orderedFrames: receipt.output.frames.map(f => ({ bytes: f.file.bytes, sha256: f.file.sha256 })),
    },
    operation: {
      kind: "png-packet-copy",
      tool: {
        id: "ffmpeg",
        version: ffmpegVer,
        artifact: blobBytes(Buffer.from(`ffmpeg@${ffmpegVer}`)),
      },
      recipe: blobBytes(Buffer.from(JSON.stringify(ffmpegArgs))),
      trackTimescale,
    },
    output: {
      id: safeContractId(`${slug}-mov`, "movie"),
      kind: "movie",
      media: {
        profile: rgba ? "png-mov-rgba/1" : "png-mov-rgb/1",
        width: receipt.output.media.width,
        height: receipt.output.media.height,
        container: "mov",
        video: {
          codec: "png",
          pixelFormat: rgba ? "rgba" : "rgb24",
          bitDepth: 8,
          alpha: rgba ? "straight" : "none",
        },
        color: {
          matrix: "gbr",
          range: "full",
          primaries: "unspecified",
          transfer: "unspecified",
        },
        audio: { mode: "none", streams: 0 },
      },
      timing,
      file: {
        path: "movie.mov",
        bytes: movBytes,
        sha256: movSha,
      },
    },
  };
  if (!validateCommonContract(derivation)) {
    throw new PlanError("INVALID_DERIVATION", "Generated derivation/1 receipt did not satisfy the common schema");
  }
  return derivation;
}

export function verifyEditingRenderResult({
  bundleDir, reportPath, policy = "strict-handoff/1", handoff,
}) {
  if (!["media-inspection/1", "strict-handoff/1"].includes(policy)) {
    throw new PlanError("UNSUPPORTED_POLICY", `Unsupported Editing verification policy: ${policy}`);
  }
  if (!process.env.VIDEO_EDITING_HOME) {
    throw new PlanError("TOOL_UNAVAILABLE", "Set VIDEO_EDITING_HOME to a video-editing checkout so Editing can verify the render result.");
  }
  const bridge = fileURLToPath(new URL("./vedit.mjs", import.meta.url));
  let tempDir;
  try {
    const cliArgs = [bridge, "motion", "verify-result", resolve(bundleDir), "--policy", policy, "--report", resolve(reportPath)];
    if (handoff) {
      tempDir = mkdtempSync(join(dirname(resolve(reportPath)), ".handoff-"));
      const handoffFile = join(tempDir, "handoff.json");
      writeFileSync(handoffFile, canonicalJson(handoff));
      cliArgs.push("--handoff", handoffFile);
    }
    cliArgs.push("--json");
    const run = spawnSync(process.execPath, cliArgs, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (run.error) throw run.error;
    const output = (run.status === 0 ? run.stdout : run.stderr).trim();
    let report;
    try { report = JSON.parse(output.split(/\r?\n/).pop()); } catch { /* reported below */ }
    if (run.status !== 0 || report?.code !== "ok") {
      const reason = report?.code ? `${report.code}: ${report.message}` : output || `exit ${run.status}`;
      throw Object.assign(new Error(`Editing verify-result rejected the bundle (${reason})`), {
        code: report?.code ?? "verification", details: report?.details, exitCode: run.status || 1,
      });
    }
    return report;
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

async function captureCanonicalFrames({ engine, inputs, rawDir, outFramesDir, profileSpec }) {
  const { plan, metadata } = inputs;
  if (engine === "hyperframes") {
    const { hyperframesRendererFingerprint, renderHyperframesSequence, styleGroundColor } = await import("./render-hyperframes.mjs");
    await renderHyperframesSequence({ ...inputs, rawDir, alphaMode: profileSpec.alphaMode });
    const normalized = normalizeCapturedSequence({
      rawDir,
      outFramesDir,
      frameCount: metadata.durationInFrames,
      width: metadata.width,
      height: metadata.height,
      profile: profileSpec.profile,
      backgroundHex: styleGroundColor(plan.style),
    });
    const media = {
      profile: profileSpec.profile,
      width: metadata.width,
      height: metadata.height,
    };
    let alphaSeen = false;
    for (const frame of normalized.frames) {
      const frameBytes = readFileSync(join(outFramesDir, frame.file.path.slice("frames/".length)));
      alphaSeen ||= inspectPng(frameBytes, media, !alphaSeen);
    }
    return {
      ...normalized,
      sourceSha256: hyperframesRendererFingerprint({ style: plan.style, backend: inputs.backend }),
      sourceBytesLength: statSync(fileURLToPath(new URL("./render-hyperframes.mjs", import.meta.url))).size,
    };
  }

  const { renderFFmpeg, rendererFingerprint } = await import("./render-ffmpeg.mjs");
  mkdirSync(rawDir, { recursive: true });
  const tempMov = join(rawDir, "intermediate.mov");
  renderFFmpeg({ ...inputs, output: tempMov, profile: editingProfile });
  const extract = spawnSync("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-i", tempMov,
    "-start_number", "0",
    join(rawDir, "frame_%06d.png"),
  ], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  if (extract.error || extract.status !== 0) {
    throw new PlanError("OUTPUT_UNREADABLE", `Failed to extract lossless PNG frames: ${extract.stderr?.trim() || extract.error?.message}`);
  }
  const normalized = normalizeCapturedSequence({
    rawDir,
    outFramesDir,
    frameCount: metadata.durationInFrames,
    width: metadata.width,
    height: metadata.height,
    profile: profileSpec.profile,
  });
  return {
    ...normalized,
    sourceSha256: rendererFingerprint(),
    sourceBytesLength: statSync(fileURLToPath(new URL("./render-ffmpeg.mjs", import.meta.url))).size,
  };
}

export async function deliver(project, {
  target, engine: selected, out, verify = true, profile, deriveMov = false,
  verifyEditing = false, editingPolicy = "strict-handoff/1",
}) {
  if (!["editing", "render-result"].includes(target)) {
    throw new PlanError("UNSUPPORTED_TARGET", `Unknown delivery target: ${target}. Use --target editing or --target render-result.`);
  }
  if (project.kind !== "prompt") throw new Error("Choose a project made from a prompt.");
  if (target === "render-result" && verifyEditing) {
    if (!deriveMov) {
      throw new PlanError("UNSUPPORTED_PROFILE", "--verify-editing on render-result requires --derive-mov (Editing consumes the silent PNG MOV derivation).");
    }
    if (!["media-inspection/1", "strict-handoff/1"].includes(editingPolicy)) {
      throw new PlanError("UNSUPPORTED_POLICY", `Unsupported --editing-policy: ${editingPolicy}`);
    }
    if (!process.env.VIDEO_EDITING_HOME) {
      throw new PlanError("TOOL_UNAVAILABLE", "Set VIDEO_EDITING_HOME to a video-editing checkout so Editing can verify the render result.");
    }
  }
  if (target === "editing") {
    if (deriveMov) {
      throw new PlanError("UNSUPPORTED_PROFILE", "--derive-mov applies to --target render-result; --target editing always writes asset.mov.");
    }
    if (profile !== undefined && profile !== "png-sequence-rgb/1") {
      throw new PlanError("UNSUPPORTED_PROFILE",
        `Editing external-asset delivery uses opaque RGB24; ${profile} is not supported on --target editing.`);
    }
    if (verify && !process.env.VIDEO_EDITING_HOME) {
      throw new Error("unverified: set VIDEO_EDITING_HOME to a video-editing checkout so Editing can verify the bundle, or pass --no-verify to keep an unverified bundle.");
    }
  }

  // The job digest covers the exact plan bytes this render reads.
  const job = readFileSync(project.file);
  const inputs = loadProject(project, JSON.parse(job));
  const engine = projectEngine(inputs.plan, selected);

  if (target === "editing") {
    requireEditingDelivery(inputs.plan, engine, inputs.metadata);
    const preflight = engine === "hyperframes"
      ? preflightRender(inputs.plan, engine, { metadata: inputs.metadata, inspectRuntime: true })
      : { backend: "ffmpeg-filtergraph", tools: {} };
    const dir = resolve(out ?? join("out", project.slug, "delivery"));
    if (existsSync(dir)) throw new Error(`${dir} already exists. Remove it or choose another --out.`);
    mkdirSync(dirname(dir), { recursive: true });
    const staging = mkdtempSync(join(dirname(dir), ".delivery-"));
    const scratch = mkdtempSync(join(dirname(dir), ".delivery-frames-"));
    try {
      const movie = join(staging, "asset.mov");
      let sourceSha256;
      if (engine === "ffmpeg") {
        const { renderFFmpeg, rendererFingerprint } = await import("./render-ffmpeg.mjs");
        renderFFmpeg({ ...inputs, output: movie, profile: editingProfile });
        sourceSha256 = rendererFingerprint();
      } else {
        const rawDir = join(scratch, "raw");
        const canonicalDir = join(scratch, "frames");
        const captured = await captureCanonicalFrames({
          engine,
          inputs: { ...inputs, backend: preflight.backend },
          rawDir,
          outFramesDir: canonicalDir,
          profileSpec: { profile: "png-sequence-rgb/1", alphaMode: "opaque" },
        });
        muxPngSequenceToMov({
          framesDir: canonicalDir,
          frameCount: inputs.metadata.durationInFrames,
          fps: inputs.plan.fps,
          outputMov: movie,
        });
        verifyMp4Profile(movie, editingProfile);
        sourceSha256 = captured.sourceSha256;
      }
      const sha256 = digest(movie);
      const { version } = JSON.parse(readFileSync(packageFile, "utf8"));
      const producer = {
        id: "video-studio",
        version,
        backend: preflight.backend,
        source_sha256: sourceSha256,
        job_sha256: sha256Bytes(job),
      };
      const sidecar = editingSidecar({ ...inputs, sha256, producer });
      writeFileSync(join(staging, "asset.json"), canonicalJson(sidecar));
      const report = verify ? verifyEditingBundle(staging) : undefined;
      renameSync(staging, dir);
      return {
        target,
        schema: editingSchema,
        engine,
        backend: preflight.backend,
        bundle: dir,
        sha256,
        bytes: statSync(join(dir, "asset.mov")).size,
        frames: sidecar.frames,
        fps: sidecar.fps,
        verified: Boolean(report),
        ...(report && { editing: report.code }),
      };
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  // `--target render-result`
  const profileSpec = requireRenderResultDelivery(inputs.plan, engine, inputs.metadata, profile);
  const preflight = preflightRender(inputs.plan, engine, { metadata: inputs.metadata, inspectRuntime: true });
  const dir = resolve(out ?? join("out", project.slug, "render-result"));
  if (existsSync(dir)) throw new Error(`${dir} already exists. Remove it or choose another --out.`);
  mkdirSync(dirname(dir), { recursive: true });
  const staging = mkdtempSync(join(dirname(dir), ".render-result-"));
  const scratch = mkdtempSync(join(dirname(dir), ".render-result-raw-"));
  try {
    const outFramesDir = join(staging, "frames");
    const rawDir = join(scratch, "raw");
    const assets = collectReferencedInputAssets(inputs.plan, inputs.assetsDir);
    // The common receipt schema lists at most 1500 input files, and every sequence PNG is one.
    if (assets.length > 1500) {
      throw new PlanError("RESOURCE_LIMIT", `This plan uses ${assets.length} input files and a render-result receipt lists at most 1500. Shorten the PNG sequences or deliver the scenes separately.`,
        { assets: assets.length, limit: 1500 });
    }
    const copyBytes = readFileSync(join(inputs.assetsDir, "copy.md"));
    const captured = await captureCanonicalFrames({
      engine,
      inputs: { ...inputs, backend: preflight.backend },
      rawDir,
      outFramesDir,
      profileSpec,
    });
    const receipt = buildRenderResultReceipt({
      slug: project.slug,
      plan: inputs.plan,
      metadata: inputs.metadata,
      profileSpec,
      backend: preflight.backend,
      sourceSha256: captured.sourceSha256,
      sourceBytesLength: captured.sourceBytesLength,
      jobBytes: job,
      copyBytes,
      assets,
      preflightTools: preflight.tools,
      frames: captured.frames,
      engine,
    });
    const receiptBytes = Buffer.from(canonicalJson(receipt), "utf8");
    writeFileSync(join(staging, "render-result.json"), receiptBytes, { flag: "wx" });

    let derivationSummary;
    if (deriveMov) {
      const movFile = join(staging, "movie.mov");
      const ffmpegArgs = muxPngSequenceToMov({
        framesDir: outFramesDir,
        frameCount: inputs.metadata.durationInFrames,
        fps: inputs.plan.fps,
        outputMov: movFile,
      });
      const derivation = buildMovDerivationReceipt({
        slug: project.slug,
        plan: inputs.plan,
        metadata: inputs.metadata,
        profileSpec,
        receipt,
        receiptBytes,
        ffmpegVersion: preflight.tools.ffmpeg ?? "local",
        ffmpegArgs,
        movFile,
      });
      const derivationBytes = Buffer.from(canonicalJson(derivation), "utf8");
      writeFileSync(join(staging, "derivation.json"), derivationBytes, { flag: "wx" });
      derivationSummary = {
        schema: derivationSchema,
        profile: derivation.output.media.profile,
        movie: join(dir, "movie.mov"),
        sha256: derivation.output.file.sha256,
        bytes: derivation.output.file.bytes,
        transformerSha256: derivation.transformer.artifact.sha256,
      };
    }

    let verificationReportPath;
    let editingSummary;
    if (deriveMov && verifyEditing) {
      const reportPath = `${dir}-verification.json`;
      const copyFile = join(inputs.assetsDir, "copy.md");
      let tempProjectFile;
      try {
        const projectPath = copyBytes.length
          ? copyFile
          : (tempProjectFile = join(scratch, "project.md"), writeFileSync(tempProjectFile, "\n"), tempProjectFile);
        const handoff = editingPolicy === "strict-handoff/1"
          ? {
            schema: "editing.render-result-trust/1",
            inputs: {
              job_path: resolve(project.file),
              project_path: resolve(projectPath),
              assets_root: resolve(inputs.assetsDir),
            },
            origin: {
              producer_id: receipt.producer.id,
              producer_version: receipt.producer.version,
              backend: receipt.producer.backend,
              readiness_policy: receipt.readiness.policy,
              distribution_path: packageFile,
              expected_distribution_sha256: receipt.producer.distribution.artifact.sha256,
              expected_source_sha256: receipt.producer.source.artifact.sha256,
              transformer_path: deliverScriptFile,
              expected_transformer_sha256: derivationSummary.transformerSha256,
            },
          }
          : undefined;
        editingSummary = verifyEditingRenderResult({
          bundleDir: staging,
          reportPath,
          policy: editingPolicy,
          handoff,
        });
        verificationReportPath = reportPath;
      } catch (error) {
        if (verificationReportPath) rmSync(verificationReportPath, { force: true });
        throw error;
      }
    }

    renameSync(staging, dir);
    return {
      target,
      schema: renderResultSchema,
      profile: profileSpec.profile,
      engine,
      backend: preflight.backend,
      bundle: dir,
      sha256: sha256Bytes(receiptBytes),
      bytes: captured.totalBytes,
      frames: inputs.metadata.durationInFrames,
      fps: `${inputs.plan.fps}/1`,
      nonOpaquePixelsObserved: captured.nonOpaquePixelsObserved,
      verified: true,
      ...(derivationSummary && {
        derivation: {
          schema: derivationSummary.schema,
          profile: derivationSummary.profile,
          movie: derivationSummary.movie,
          sha256: derivationSummary.sha256,
          bytes: derivationSummary.bytes,
        },
      }),
      ...(editingSummary && {
        editing: editingSummary.code,
        editingPolicy,
        editingReport: verificationReportPath,
      }),
    };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
