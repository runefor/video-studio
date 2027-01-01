import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { preflightMotionCli, renderMotionProject } from "./motion-cli.mjs";
import { readMotionSdkArchive, verifyMotionSdkArchive } from "./motion-sdk.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function tarHeader(name, size, type = 48) {
  const header = Buffer.alloc(512, 0);
  Buffer.from(name, "utf8").copy(header, 0);
  Buffer.from("0000644\0", "ascii").copy(header, 100);
  Buffer.from("0000000\0", "ascii").copy(header, 108);
  Buffer.from("0000000\0", "ascii").copy(header, 116);
  Buffer.from(size.toString(8).padStart(11, "0") + "\0", "ascii").copy(header, 124);
  Buffer.from("00000000000\0", "ascii").copy(header, 136);
  header.fill(0x20, 148, 156);
  header[156] = type;
  Buffer.from("ustar\0", "ascii").copy(header, 257);
  Buffer.from("00", "ascii").copy(header, 263);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  Buffer.from(checksum.toString(8).padStart(6, "0") + "\0 ", "ascii").copy(header, 148);
  return header;
}

function buildSyntheticTgz(entries) {
  const chunks = [];
  for (const [name, content, type = 48] of entries) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    chunks.push(tarHeader(name, buf.length, type));
    if (buf.length) {
      chunks.push(buf);
      const pad = (512 - (buf.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

test("readMotionSdkArchive accepts valid USTAR packages and rejects unsafe archives", () => {
  const validTgz = buildSyntheticTgz([
    ["package/package.json", JSON.stringify({ name: "@runefor/motion", version: "0.2.0", bin: { motion: "dist/cli/motion.js" } })],
    ["package/dist/cli/motion.js", "export {};\n"],
    ["package/dist/cli/motion.d.ts", "export {};\n"],
  ]);
  const files = readMotionSdkArchive(validTgz);
  assert.ok(files.has("package.json"));
  assert.ok(files.has("dist/cli/motion.js"));

  assert.throws(() => readMotionSdkArchive(Buffer.from("not gzip")), { code: "SDK_INTEGRITY" });

  const traversal = buildSyntheticTgz([["package/../evil.js", "x"]]);
  assert.throws(() => readMotionSdkArchive(traversal), { code: "SDK_INTEGRITY" });

  const symlink = buildSyntheticTgz([["package/package.json", "", 50]]);
  assert.throws(() => readMotionSdkArchive(symlink), { code: "SDK_INTEGRITY" });

  const disallowed = buildSyntheticTgz([["package/dist/tests/bad.js", "x"]]);
  assert.throws(() => readMotionSdkArchive(disallowed), { code: "SDK_INTEGRITY" });
});

test("verifyMotionSdkArchive and renderMotionProject fail closed on missing tools, bad digests, and bad flags", async t => {
  const dir = await mkdtemp(join(tmpdir(), "motion-cli-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const tgz = buildSyntheticTgz([
    ["package/package.json", JSON.stringify({ name: "@runefor/motion", version: "0.2.0", bin: { motion: "dist/cli/motion.js" } })],
    ["package/dist/cli/motion.js", "export {};\n"],
    ["package/dist/cli/motion.d.ts", "export {};\n"],
  ]);
  const archivePath = join(dir, "runefor-motion-0.2.0.tgz");
  await writeFile(archivePath, tgz);
  const pin = sha256(tgz);

  assert.equal(verifyMotionSdkArchive({ archivePath, expectedSha256: pin, preferredVersion: "0.2.0" }).version, "0.2.0");
  assert.throws(() => verifyMotionSdkArchive({ archivePath, expectedSha256: "0".repeat(64) }), { code: "SDK_INTEGRITY" });
  assert.throws(() => preflightMotionCli({ archivePath, expectedSha256: pin, motionHome: dir }), { code: "TOOL_UNAVAILABLE" });

  const manifestPath = join(dir, "project.json");
  await writeFile(manifestPath, "{}");
  await assert.rejects(renderMotionProject({ manifestPath, outDir: join(dir, "out"), profile: "prores-4444/1" }), { code: "UNSUPPORTED_PROFILE" });
  await assert.rejects(renderMotionProject({ manifestPath, outDir: join(dir, "out"), verifyEditing: true, deriveMov: false }), { code: "UNSUPPORTED_PROFILE" });
  await assert.rejects(renderMotionProject({ manifestPath, outDir: join(dir, "out"), verifyEditing: true, deriveMov: true, editingPolicy: "legacy" }), { code: "UNSUPPORTED_POLICY" });
});

const realArchive = process.env.MOTION_SDK_TARBALL;
const realHome = process.env.MOTION_SDK_HOME;
const realEditing = process.env.STUDIO_VERIFY_EDITING === "1" ? process.env.VIDEO_EDITING_HOME : undefined;

test("real staged Motion 0.2.0 CLI renders 30000/1001 RGBA and passes Editing strict-handoff/1", {
  skip: !(realArchive && realHome && realEditing),
  timeout: 120_000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "motion-cli-e2e-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifestPath = join(dir, "project.json");
  await writeFile(manifestPath, JSON.stringify({
    schemaVersion: 2,
    id: "studio-cli-e2e",
    assets: [],
    video: { width: 32, height: 16, fps: { numerator: 30000, denominator: 1001 }, frameCount: 3 },
    layers: [{
      id: "patch",
      kind: "rect",
      x: 4,
      y: 2,
      width: 12,
      height: 12,
      fill: "#23c6c8",
      opacity: 0.75,
      transform: { x: [{ frame: 0, value: 0 }, { frame: 2, value: 8 }] },
    }],
  }, null, 2));
  const outDir = join(dir, "bundle");
  const summary = await renderMotionProject({
    manifestPath,
    outDir,
    profile: "png-sequence-rgba/1",
    jobId: "studio-cli-e2e",
    deriveMov: true,
    verifyEditing: true,
    editingPolicy: "strict-handoff/1",
    archivePath: realArchive,
    motionHome: realHome,
  });
  assert.equal(summary.producer, "motion");
  assert.equal(summary.version, "0.2.0");
  assert.equal(summary.fps, "30000/1001");
  assert.equal(summary.studioVerification, "verified");
  assert.equal(summary.derivation.schema, "derivation/1");
  assert.equal(summary.derivation.profile, "png-mov-rgba/1");
  assert.equal(summary.editing, "ok");

  const report = JSON.parse(await readFile(summary.editingReport, "utf8"));
  assert.equal(report.verdict, "verified");
  assert.equal(report.policy, "strict-handoff/1");
  assert.deepEqual(report.checks, { media: "pass", integrity: "pass", inputBinding: "pass", origin: "pass" });
});
