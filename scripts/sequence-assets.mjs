import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import { PlanError } from "../src/prompt/scene-schema.mjs";

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const isObject = value => value && typeof value === "object" && !Array.isArray(value);

function insideRoot(root, resolved) {
  const rel = relative(root, resolved);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function resolveInside(root, assetPath, slug, expectDirectory = false) {
  const target = join(root, assetPath);
  const stat = statSync(target, {throwIfNoEntry: false});
  if (!stat || (expectDirectory ? !stat.isDirectory() : !stat.isFile())) {
    throw new PlanError("MISSING_ASSET", `Missing media: public/${slug}/${assetPath}`, {asset: assetPath});
  }
  const resolved = realpathSync(target);
  if (!insideRoot(root, resolved)) {
    throw new PlanError("INVALID_ASSET_PATH", `Media resolves outside public/${slug}: ${assetPath}`, {asset: assetPath});
  }
  return resolved;
}

export function inspectPngHeader(file, assetLabel) {
  const header = Buffer.alloc(29);
  const fd = openSync(file, "r");
  let bytesRead = 0;
  try {
    bytesRead = readSync(fd, header, 0, 29, 0);
  } finally {
    closeSync(fd);
  }
  if (bytesRead < 29 || !header.subarray(0, 8).equals(pngSignature) ||
      header.readUInt32BE(8) !== 13 || header.toString("latin1", 12, 16) !== "IHDR") {
    throw new PlanError("INVALID_PNG", `Invalid PNG frame header: ${assetLabel}`);
  }
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  const bitDepth = header[24];
  const colorType = header[25];
  const compression = header[26];
  const filter = header[27];
  const interlace = header[28];
  if (!width || !height || bitDepth !== 8 || ![2, 6].includes(colorType) || compression !== 0 || filter !== 0 || interlace !== 0) {
    throw new PlanError("PNG_PROFILE_MISMATCH",
      `PNG frame ${assetLabel} must be non-interlaced 8-bit RGB or RGBA`, {width, height, bitDepth, colorType, interlace});
  }
  return {width, height, colorType, rgba: colorType === 6};
}

function verifyPinnedSequence({verification, sequence, entries, requiredFrames, fps, root, slug, label}) {
  const fail = (code, message, details = {}) => new PlanError(code, `${label} verification public/${slug}/${verification.path}: ${message}`,
    {verification: verification.path, sequence, ...details});
  const verFile = resolveInside(root, verification.path, slug, false);
  const verBytes = readFileSync(verFile);
  const actualPin = sha256(verBytes);
  if (actualPin !== verification.sha256) {
    throw fail("VERIFICATION_HASH_MISMATCH", "does not match the pinned SHA-256", {expected: verification.sha256, actual: actualPin});
  }
  let report;
  try {
    report = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(verBytes));
  } catch {
    throw fail("INVALID_VERIFICATION", "is not valid UTF-8 JSON");
  }
  if (!isObject(report) || report.schema !== "verification/1" || report.verdict !== "verified") {
    throw fail("INVALID_VERIFICATION", "must be a verified verification/1 report");
  }
  const dir = posix.dirname(verification.path);
  const expectedSeq = dir === "." ? "bundle/frames" : `${dir}/bundle/frames`;
  const receiptRel = dir === "." ? "bundle/render-result.json" : `${dir}/bundle/render-result.json`;
  if (sequence !== expectedSeq) {
    throw fail("INVALID_PLAN", `expects sequence path ${JSON.stringify(expectedSeq)}, received ${JSON.stringify(sequence)}`,
      {expected: expectedSeq, actual: sequence});
  }
  const receiptFile = resolveInside(root, receiptRel, slug, false);
  const receiptBytes = readFileSync(receiptFile);
  const receiptHash = sha256(receiptBytes);
  const subjectHash = report.subjects?.[0]?.sha256;
  if (!subjectHash || receiptHash !== subjectHash) {
    throw fail("VERIFICATION_HASH_MISMATCH", "bundle/render-result.json does not match verification.json subject digest",
      {expected: subjectHash ?? null, actual: receiptHash});
  }
  let receipt;
  try {
    receipt = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(receiptBytes));
  } catch {
    throw fail("INVALID_VERIFICATION", "bundle/render-result.json is not valid UTF-8 JSON");
  }
  // Each PNG fills one plan frame, so another rate would change the playback speed.
  const sequenceFps = receipt?.output?.timing?.fps;
  if (sequenceFps !== `${fps}/1`) {
    throw fail("SEQUENCE_FPS_MISMATCH", `the sequence is ${sequenceFps} fps but the plan is ${fps} fps. Render the sequence again at ${fps}/1 fps`,
      {expected: `${fps}/1`, actual: sequenceFps ?? null});
  }
  const listed = receipt?.output?.frames;
  if (!Array.isArray(listed) || listed.length < requiredFrames) {
    throw fail("INCOMPLETE_SEQUENCE", `receipt lists ${listed?.length ?? 0} frame(s), needs at least ${requiredFrames}`);
  }
  for (let i = 0; i < requiredFrames; i++) {
    const expected = listed[i]?.file;
    const entry = entries[i];
    const expectedName = `frames/frame-${String(i).padStart(6, "0")}.png`;
    if (!expected || expected.path !== expectedName || `frames/${entry.name}` !== expectedName) {
      throw fail("INVALID_SEQUENCE", `frame ${i} does not match receipt path ${expectedName}`);
    }
    const bytes = readFileSync(entry.resolved);
    const actualHash = sha256(bytes);
    if (bytes.length !== expected.bytes || actualHash !== expected.sha256) {
      throw fail("FRAME_INTEGRITY_MISMATCH", `frame ${entry.rel} does not match the verified receipt digest`,
        {frame: entry.rel, expected: expected.sha256, actual: actualHash});
    }
  }
  return [verification.path, receiptRel];
}

// Validates and resolves a PNG sequence directory (plain or pinned via receive-motion verification.json).
export function loadSequenceAsset(spec, assetsDir, slug) {
  const {sequence, verification, requiredFrames, fps, isOverlay = false, opacity = 1, label = sequence} = spec;
  const root = realpathSync(assetsDir);
  const dir = resolveInside(root, sequence, slug, true);
  const pngNames = readdirSync(dir).filter(name => /\.png$/i.test(name));
  if (!pngNames.length) {
    throw new PlanError("INCOMPLETE_SEQUENCE", `No PNG frames found in public/${slug}/${sequence}`, {sequence});
  }
  const parsed = pngNames.map(name => {
    const match = /^(.*?)(\d+)\.png$/i.exec(name);
    if (!match) {
      throw new PlanError("INVALID_SEQUENCE", `PNG frame in public/${slug}/${sequence} must end with a frame number: ${name}`, {sequence, file: name});
    }
    const rel = `${sequence}/${name}`;
    const resolved = resolveInside(root, rel, slug, false);
    return {name, prefix: match[1], digits: match[2].length, index: Number(match[2]), rel, resolved};
  }).sort((a, b) => a.index - b.index || a.name.localeCompare(b.name));

  const {prefix, digits, index: startIndex} = parsed[0];
  if (![0, 1].includes(startIndex)) {
    throw new PlanError("INVALID_SEQUENCE", `PNG sequence public/${slug}/${sequence} must start at frame 0 or 1 (found ${startIndex})`,
      {sequence, startIndex});
  }
  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    if (entry.prefix !== prefix || entry.digits !== digits) {
      throw new PlanError("INVALID_SEQUENCE", `PNG sequence public/${slug}/${sequence} mixes naming patterns (${parsed[0].name} vs ${entry.name})`,
        {sequence});
    }
    if (entry.index !== startIndex + i) {
      throw new PlanError("INCOMPLETE_SEQUENCE", `PNG sequence public/${slug}/${sequence} is missing frame ${startIndex + i}`,
        {sequence, missingIndex: startIndex + i});
    }
  }
  if (parsed.length < requiredFrames) {
    throw new PlanError("INCOMPLETE_SEQUENCE",
      `${label} needs at least ${requiredFrames} PNG frame(s), but public/${slug}/${sequence} has ${parsed.length}`,
      {sequence, availableFrames: parsed.length, requiredFrames});
  }

  const used = parsed.slice(0, requiredFrames);
  const firstHeader = inspectPngHeader(used[0].resolved, `public/${slug}/${used[0].rel}`);
  for (let i = 1; i < used.length; i++) {
    const header = inspectPngHeader(used[i].resolved, `public/${slug}/${used[i].rel}`);
    if (header.width !== firstHeader.width || header.height !== firstHeader.height || header.colorType !== firstHeader.colorType) {
      throw new PlanError("PNG_PROFILE_MISMATCH",
        `PNG frame public/${slug}/${used[i].rel} differs in dimensions or color type from frame 0`, {sequence});
    }
  }
  if (isOverlay && !firstHeader.rgba && opacity === 1) {
    throw new PlanError("MISSING_OVERLAY_ALPHA",
      `Overlay ${label} uses an opaque RGB PNG sequence at opacity 1. Supply an RGBA sequence or set opacity < 1.`,
      {sequence});
  }

  const pinnedInputs = verification
    ? verifyPinnedSequence({verification, sequence, entries: used, requiredFrames, fps, root, slug, label})
    : [];

  return {
    sequence,
    width: firstHeader.width,
    height: firstHeader.height,
    rgba: firstHeader.rgba,
    frames: used.map(entry => entry.resolved),
    relativeInputs: [...used.map(entry => entry.rel), ...pinnedInputs],
  };
}

export function planSequences(plan) {
  const items = [];
  plan.scenes.forEach((scene, i) => {
    const sceneLabel = scene.id ?? `Scene ${i + 1}`;
    if (scene.sequence) {
      items.push({
        role: "background",
        sceneIndex: i,
        id: sceneLabel,
        label: `${sceneLabel} background`,
        sequence: scene.sequence,
        verification: scene.verification,
        requiredFrames: scene.frames,
        fps: plan.fps,
        isOverlay: false,
        opacity: 1,
      });
    }
    for (const layer of scene.layers ?? []) {
      if (layer.kind !== "overlay") continue;
      const startFrame = layer.startFrame ?? 0;
      const endFrame = layer.endFrame ?? scene.frames;
      items.push({
        role: "overlay",
        sceneIndex: i,
        id: layer.id,
        label: `Overlay ${layer.id}`,
        sequence: layer.sequence,
        verification: layer.verification,
        startFrame,
        endFrame,
        requiredFrames: endFrame - startFrame,
        fps: plan.fps,
        isOverlay: true,
        opacity: layer.opacity ?? 1,
      });
    }
  });
  return items;
}

export function collectSequenceAssets(plan, assetsDir) {
  const specs = planSequences(plan);
  if (!specs.length) return [];
  const inputs = new Set();
  for (const spec of specs) {
    const loaded = loadSequenceAsset(spec, assetsDir, plan.slug);
    for (const rel of loaded.relativeInputs) inputs.add(rel);
  }
  return [...inputs].sort();
}
