import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { PlanError } from "../src/prompt/scene-schema.mjs";

const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const FORBIDDEN_STEM = /(?:^|[-_/])(?:fixtures?|__tests__|tests?|spec|three(?:js)?|remotion|secrets?|credentials?|tokens?|private[-_]?key)(?:$|[-_/])/i;

export const PINNED_MOTION_RELEASES = Object.freeze([
  Object.freeze({
    version: "0.2.0",
    file: "runefor-motion-0.2.0.tgz",
    sha256: "4d37fbc13a82ebc0a594ac5d1d83b8ed68dcc66237248d1e2d2c67f4d3dddd6f",
    bytes: 134_966,
  }),
  Object.freeze({
    version: "0.1.0",
    file: "runefor-motion-0.1.0.tgz",
    sha256: "b730616a2bb8567d838ab7b13db97a7176074f4c682bf2b63fdb60e06c80e202",
    bytes: 31_957,
  }),
]);

export function allowedMotionArchivePath(path) {
  if (path === "README.md" || path === "package.json") return true;
  if (!/^dist\/(?:(?:core|project|export|markers|renderers\/(?:dom|html)|graphics|particles|typography|procedural|cli)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+|renderers\/(?:pool|frame|readiness))\.(?:js|d\.ts)$/.test(path)) {
    return false;
  }
  const stem = path.replace(/\.(?:js|d\.ts)$/, "");
  return !FORBIDDEN_STEM.test(stem) && (!path.startsWith("dist/cli/") || /^dist\/cli\/motion\.(?:js|d\.ts)$/.test(path));
}

// Pure-Node USTAR regular-file reader: never extracts paths, follows links, or executes archive code.
export function readMotionSdkArchive(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_ARCHIVE_BYTES) {
    throw new PlanError("SDK_INTEGRITY", "Motion SDK archive size exceeds safety bounds");
  }
  let tar;
  try {
    tar = gunzipSync(bytes, { maxOutputLength: MAX_ARCHIVE_BYTES });
  } catch {
    throw new PlanError("SDK_INTEGRITY", "Motion SDK archive is not valid gzip data");
  }
  const files = new Map();
  const field = (header, start, length) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "");
  const octal = value => {
    const trimmed = value.trim();
    if (!/^[0-7]+$/.test(trimmed)) throw new PlanError("SDK_INTEGRITY", "Invalid tar header number in Motion SDK archive");
    return Number.parseInt(trimmed, 8);
  };
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (sum !== octal(field(header, 148, 8))) {
      throw new PlanError("SDK_INTEGRITY", "Invalid tar header checksum in Motion SDK archive");
    }
    if (![0, 48].includes(header[156])) {
      throw new PlanError("SDK_INTEGRITY", "Motion SDK archive must contain regular files only");
    }
    const prefix = field(header, 345, 155);
    const name = (prefix ? `${prefix}/` : "") + field(header, 0, 100);
    if (!name.startsWith("package/") || name.includes("..")) {
      throw new PlanError("SDK_INTEGRITY", `Invalid Motion SDK archive prefix: ${name}`);
    }
    const relPath = name.slice("package/".length);
    if (!allowedMotionArchivePath(relPath)) {
      throw new PlanError("SDK_INTEGRITY", `Disallowed Motion SDK archive path: ${relPath}`);
    }
    if (files.has(relPath)) {
      throw new PlanError("SDK_INTEGRITY", `Duplicate Motion SDK archive path: ${relPath}`);
    }
    const size = octal(field(header, 124, 12));
    const end = offset + 512 + size;
    const next = offset + 512 + Math.ceil(size / 512) * 512;
    if (next > tar.length) throw new PlanError("SDK_INTEGRITY", "Truncated member in Motion SDK archive");
    files.set(relPath, Buffer.from(tar.subarray(offset + 512, end)));
    offset = next;
  }
  if (tar.length - offset < 1024 || !tar.subarray(offset).every(byte => byte === 0)) {
    throw new PlanError("SDK_INTEGRITY", "Invalid tar termination in Motion SDK archive");
  }
  return files;
}

export function locateMotionSdkArchive(preferredVersion) {
  if (process.env.MOTION_SDK_TARBALL) {
    return resolve(process.env.MOTION_SDK_TARBALL);
  }
  const candidates = preferredVersion
    ? PINNED_MOTION_RELEASES.filter(release => release.version === preferredVersion)
    : PINNED_MOTION_RELEASES;
  for (const release of candidates) {
    const candidate = fileURLToPath(new URL(`../private/.motion-sdk/${release.file}`, import.meta.url));
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
  }
  const fallback = candidates[0] ?? PINNED_MOTION_RELEASES[0];
  return fileURLToPath(new URL(`../private/.motion-sdk/${fallback.file}`, import.meta.url));
}

export function verifyMotionSdkArchive({ archivePath, expectedSha256, preferredVersion } = {}) {
  const archive = archivePath ? resolve(archivePath) : locateMotionSdkArchive(preferredVersion);
  const stat = statSync(archive, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    const target = preferredVersion
      ? PINNED_MOTION_RELEASES.find(release => release.version === preferredVersion) ?? PINNED_MOTION_RELEASES[0]
      : PINNED_MOTION_RELEASES[0];
    throw new PlanError(
      "TOOL_UNAVAILABLE",
      `Place ${target.file} in private/.motion-sdk/ or set MOTION_SDK_TARBALL`,
    );
  }
  const bytes = readFileSync(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let matched = null;
  if (expectedSha256) {
    if (!/^[a-f0-9]{64}$/.test(expectedSha256) || sha256 !== expectedSha256) {
      throw new PlanError("SDK_INTEGRITY", "Motion SDK archive SHA-256 does not match the pinned digest");
    }
    matched = PINNED_MOTION_RELEASES.find(release => release.sha256 === sha256) ?? null;
  } else {
    matched = PINNED_MOTION_RELEASES.find(release =>
      (!preferredVersion || release.version === preferredVersion) &&
      release.bytes === stat.size &&
      release.sha256 === sha256,
    );
    if (!matched) {
      throw new PlanError("SDK_INTEGRITY", "Motion SDK archive size or SHA-256 does not match any pinned release");
    }
  }
  const files = readMotionSdkArchive(bytes);
  const pkgBytes = files.get("package.json");
  if (!pkgBytes) throw new PlanError("SDK_INTEGRITY", "Motion SDK archive is missing package.json");
  const pkg = JSON.parse(pkgBytes.toString("utf8"));
  if (pkg.name !== "@runefor/motion" || !pkg.version) {
    throw new PlanError("SDK_INTEGRITY", "Unexpected package metadata inside Motion SDK archive");
  }
  if (preferredVersion && pkg.version !== preferredVersion) {
    throw new PlanError("SDK_INTEGRITY", `Expected Motion SDK ${preferredVersion}, found ${pkg.version}`);
  }
  return {
    archive,
    version: pkg.version,
    sha256,
    bytes: bytes.length,
    pinned: matched !== null,
    pkg,
    files,
  };
}

export function loadMotionCore() {
  const verified = verifyMotionSdkArchive();
  const coreBytes = verified.files.get("dist/core/index.js");
  if (!coreBytes?.length) {
    throw new PlanError("SDK_INTEGRITY", "Cannot read the verified Motion Core from the release archive");
  }
  return { version: verified.version, data: coreBytes };
}
