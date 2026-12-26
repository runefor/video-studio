import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { OutputShader } from "../.agents/skills/motionmaxxing/runtime/hero3d/vendor/addons/shaders/OutputShader.js";
import { heroScene, resolveModelLayer } from "../src/hero3d/scene-presets.mjs";
import { validatePlan } from "../src/prompt/plan.mjs";
import { renderResultProfiles } from "../src/prompt/render-contract.mjs";
import { buildMovDerivationReceipt, buildRenderResultReceipt, canonicalJson } from "./deliver.mjs";
import { inspectPng, receiveMotionResult } from "./motion-result.mjs";
import {
  decodePngPixels,
  muxPngSequenceToMov,
  normalizeCapturedSequence,
  normalizePngFrame,
  parseHexRgb,
} from "./png-canonical.mjs";
import { buildHyperframesDocument } from "./render-hyperframes.mjs";
import { captionTop, wrap } from "./render-ffmpeg-text.mjs";

const haveFFmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);

function makeChunk(tag, data) {
  const buf = Buffer.alloc(data.length + 12);
  buf.writeUInt32BE(data.length, 0);
  buf.write(tag, 4, 4, "latin1");
  data.copy(buf, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, 8 + data.length)), 8 + data.length);
  return buf;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Encode a PNG using all 5 scanline filters (cycling per row), split IDAT chunks, and ancillary metadata chunks.
function encodeFilteredAncillaryPng(width, height, rgba, pixels) {
  const bpp = rgba ? 4 : 3;
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  const filtered = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    filtered[y * stride] = filter;
    for (let i = 0; i < rowBytes; i++) {
      const x = pixels[y * rowBytes + i];
      const left = i >= bpp ? pixels[y * rowBytes + i - bpp] : 0;
      const up = y > 0 ? pixels[(y - 1) * rowBytes + i] : 0;
      const upLeft = y > 0 && i >= bpp ? pixels[(y - 1) * rowBytes + i - bpp] : 0;
      const pred = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, upLeft);
      filtered[y * stride + 1 + i] = (x - pred) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = rgba ? 6 : 2;
  const compressed = deflateSync(filtered);
  const split = Math.max(1, Math.floor(compressed.length / 2));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk("IHDR", ihdr),
    makeChunk("sRGB", Buffer.from([0])),
    makeChunk("pHYs", Buffer.alloc(9)),
    makeChunk("tEXt", Buffer.from("Software\0Chromium")),
    makeChunk("IDAT", compressed.subarray(0, split)),
    makeChunk("IDAT", compressed.subarray(split)),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("decodePngPixels and normalizePngFrame unfilter all 5 PNG scanline modes and strip ancillary chunks", () => {
  assert.deepEqual(parseHexRgb("#10171c"), [16, 23, 28]);
  const width = 8, height = 10;
  const rgbaPixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgbaPixels[i * 4] = (i * 37) & 255;
    rgbaPixels[i * 4 + 1] = (i * 73 + 19) & 255;
    rgbaPixels[i * 4 + 2] = (i * 131 + 55) & 255;
    rgbaPixels[i * 4 + 3] = i === 0 ? 0 : i % 7 === 0 ? 128 : 255;
  }
  const messyPng = encodeFilteredAncillaryPng(width, height, true, rgbaPixels);
  // Raw Chromium-style PNG with sRGB/pHYs/tEXt is rejected by inspectPng before canonicalization:
  assert.throws(() => inspectPng(messyPng, {profile: "png-sequence-rgba/1", width, height}, true), /UNSUPPORTED_PNG_CHUNK/);

  const decoded = decodePngPixels(messyPng);
  assert.deepEqual(decoded.pixels, rgbaPixels);

  const normRgba = normalizePngFrame(messyPng, {profile: "png-sequence-rgba/1", width, height});
  assert.equal(normRgba.nonOpaquePixelsObserved, true);
  assert.equal(inspectPng(normRgba.bytes, {profile: "png-sequence-rgba/1", width, height}, true), true);
  const redecoded = decodePngPixels(normRgba.bytes);
  // Alpha=0 pixels must have RGB zeroed cleanly while non-zero alpha pixels stay bit-exact:
  assert.deepEqual([...redecoded.pixels.subarray(0, 4)], [0, 0, 0, 0]);
  assert.deepEqual(redecoded.pixels.subarray(4), rgbaPixels.subarray(4));

  // Opaque RGBA capture (alpha=255 everywhere) converts losslessly to 24-bit RGB:
  const opaqueRgba = Buffer.from(rgbaPixels);
  for (let i = 0; i < width * height; i++) opaqueRgba[i * 4 + 3] = 255;
  const opaquePng = encodeFilteredAncillaryPng(width, height, true, opaqueRgba);
  const normRgb = normalizePngFrame(opaquePng, {profile: "png-sequence-rgb/1", width, height});
  assert.equal(inspectPng(normRgb.bytes, {profile: "png-sequence-rgb/1", width, height}, false), false);
  const rgbDecoded = decodePngPixels(normRgb.bytes);
  assert.equal(rgbDecoded.colorType, 2);
  for (let i = 0; i < width * height; i++) {
    assert.deepEqual(
      [...rgbDecoded.pixels.subarray(i * 3, i * 3 + 3)],
      [...opaqueRgba.subarray(i * 4, i * 4 + 3)],
    );
  }
});

test("Premul8 -> Straight8 -> Straight-Over re-compositing has 0 LSB loss across all 32,385 valid pairs", () => {
  for (let a = 1; a <= 254; a++) {
    const halfA = a >> 1;
    const invA = 255 - a;
    for (let p = 0; p <= a; p++) {
      // Chromium / Skia / libpng unpremultiply from WebGL premultiplied drawingBuffer:
      const s = Math.floor((255 * p + halfA) / a);
      assert.ok(s >= 0 && s <= 255);
      // Re-premultiplying Straight8 back to Premul8 recovers p with 0 LSB error across all 32,385 pairs:
      const recoveredP = Math.floor((a * s + 127) / 255);
      assert.equal(recoveredP, p, `Mismatch at A=${a}, P=${p}: S=${s}, recovered=${recoveredP}`);
      // Premultiplied-Over using recoveredP is 0 LSB identical, and fused single-rounding Straight-Over is within 1 LSB:
      for (const bg of [0, 28, 128, 243, 255]) {
        const bgTerm = Math.floor((invA * bg + 127) / 255);
        const premulOver = p + bgTerm;
        assert.equal(recoveredP + bgTerm, premulOver);
        const straightOver = Math.floor((a * s + invA * bg + 127) / 255);
        assert.ok(Math.abs(straightOver - premulOver) <= 1);
      }
    }
  }
});

test("OutputShader unpremultiplies before sRGB OETF to eliminate semi-transparent white halos", () => {
  assert.match(OutputShader.fragmentShader, /texel\.rgb\s*\/\s*alpha/);
  assert.match(OutputShader.fragmentShader, /min\(\s*gl_FragColor\.rgb\s*\*\s*alpha,\s*vec3\(\s*alpha\s*\)\s*\)/);

  const srgbOetf = c => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  // At alpha = 1.0, patched OutputShader is bit-identical to stock OutputShader:
  for (const c of [0, 0.02, 0.18, 0.5, 0.85, 1.0]) {
    const stock = Math.round(255 * srgbOetf(c));
    const patched = Math.round(255 * Math.min(srgbOetf(c / 1.0) * 1.0, 1.0));
    assert.equal(patched, stock);
  }
  // At alpha = 0.25 and straight linear RGB = 0.8 (premul linear = 0.2):
  // Stock wrongly evaluated sRGB(0.2) = 0.4845 (> alpha 0.25!), clamping straight RGB to 255 (+26 LSB white halo).
  // Patched evaluates sRGB(0.2 / 0.25) * 0.25 = sRGB(0.8) * 0.25, recovering straight sRGB(0.8) = 231 (0 LSB error).
  const alpha = 0.25, straightLinear = 0.8, premulLinear = straightLinear * alpha;
  const expectedStraight8 = Math.round(255 * srgbOetf(straightLinear));
  const patchedPremul8 = Math.round(255 * Math.min(srgbOetf(premulLinear / alpha) * alpha, alpha));
  const alpha8 = Math.round(255 * alpha);
  const unpremul8 = Math.floor((255 * patchedPremul8 + (alpha8 >> 1)) / alpha8);
  assert.ok(Math.abs(unpremul8 - expectedStraight8) <= 1);
});

test("heroScene and buildHyperframesDocument strip opaque backgrounds only in straight-alpha mode", () => {
  const archDefault = resolveModelLayer({id: "m1", kind: "model", preset: "architecture"});
  const fakeHero = {THREE: {}, rng: () => () => 0.5, makeMaterial: () => ({})};
  assert.equal(heroScene(fakeHero, {...archDefault, frames: 25}, 0).options.background, "#9eacb6");
  assert.equal(heroScene(fakeHero, {...archDefault, frames: 25, transparent: true}, 0).options.background, undefined);

  const plan = {
    schemaVersion: 1, seed: 7, slug: "starter-01", engine: "hyperframes", format: "square", style: "cinema", fps: 25,
    scenes: [{id: "scene-1", kind: "card", frames: 25, layers: [{id: "m1", kind: "model", preset: "architecture"}]}],
  };
  const metadata = validatePlan(plan);
  const opaqueHtml = buildHyperframesDocument({
    plan, copy: {}, files: new Map(), sequenceMap: new Map(), metadata, quality: "export", useMotion: false, alphaMode: "opaque",
  });
  assert.match(opaqueHtml, /#main\{[^}]*background:#10171c\}/);
  assert.doesNotMatch(opaqueHtml, /"transparent":true/);

  const straightHtml = buildHyperframesDocument({
    plan, copy: {}, files: new Map(), sequenceMap: new Map(), metadata, quality: "export", useMotion: false, alphaMode: "straight",
  });
  assert.match(straightHtml, /#main\{[^}]*background:transparent\}/);
  assert.match(straightHtml, /section\{background:transparent;overflow:hidden\}/);
  assert.match(straightHtml, /"transparent":true/);
  assert.doesNotMatch(straightHtml, /<div class="shape"/);
});

test("normalizeCapturedSequence, muxPngSequenceToMov, derivation/1 and receive-motion round-trip losslessly", {
  skip: !haveFFmpeg,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-png-canonical-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  const width = 16, height = 16, frameCount = 3, fps = 25;
  const rawDir = join(dir, "raw-capture");
  mkdirSync(rawDir, {recursive: true});

  // Simulate HyperFrames 1-based frame_000001.png RGBA screenshots with ancillary chunks.
  const expectedPixels = [];
  for (let f = 0; f < frameCount; f++) {
    const buf = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const transparent = i % 4 === 0;
      buf[i * 4] = transparent ? 0 : (40 + f * 60) & 255;
      buf[i * 4 + 1] = transparent ? 0 : (100 + i) & 255;
      buf[i * 4 + 2] = transparent ? 0 : 220;
      buf[i * 4 + 3] = transparent ? 0 : i % 4 === 1 ? 128 : 255;
    }
    expectedPixels.push(buf);
    const name = `frame_${String(f + 1).padStart(6, "0")}.png`;
    writeFileSync(join(rawDir, name), encodeFilteredAncillaryPng(width, height, true, buf));
  }

  // Verify png-sequence-rgba/1 rejects all-opaque captures with MISSING_OVERLAY_ALPHA:
  const opaqueRaw = join(dir, "raw-opaque");
  mkdirSync(opaqueRaw, {recursive: true});
  const solidOpaque = Buffer.alloc(width * height * 4, 255);
  writeFileSync(join(opaqueRaw, "frame_000001.png"), encodeFilteredAncillaryPng(width, height, true, solidOpaque));
  assert.throws(() => normalizeCapturedSequence({
    rawDir: opaqueRaw, outFramesDir: join(dir, "fail-rgba"), frameCount: 1, width, height, profile: "png-sequence-rgba/1",
  }), {code: "MISSING_OVERLAY_ALPHA"});

  // Chromium saves a fully opaque frame as RGB24. One such frame inside a transparent sequence becomes alpha 255.
  const mixedRaw = join(dir, "raw-mixed");
  mkdirSync(mixedRaw);
  const rgb = Buffer.from(Array.from({length: width * height * 3}, (_, i) => i & 255));
  writeFileSync(join(mixedRaw, "frame_000001.png"), readFileSync(join(rawDir, "frame_000001.png")));
  writeFileSync(join(mixedRaw, "frame_000002.png"), encodeFilteredAncillaryPng(width, height, false, rgb));
  const mixed = {rawDir: mixedRaw, frameCount: 2, width, height, profile: "png-sequence-rgba/1"};
  normalizeCapturedSequence({...mixed, outFramesDir: join(dir, "mixed")});
  const [, opaqueFrame] = readdirSync(join(dir, "mixed")).sort();
  const opaquePixels = spawnSync("ffmpeg", ["-v", "error", "-i", join(dir, "mixed", opaqueFrame), "-pix_fmt", "rgba", "-f", "rawvideo", "-"]).stdout;
  assert.deepEqual(opaquePixels, Buffer.from(Array.from({length: width * height * 4}, (_, i) => i % 4 === 3 ? 255 : (Math.floor(i / 4) * 3 + i % 4) & 255)));

  // Canonicalize 1-based raw RGBA captures into a render-result/1 bundle + packet-copied RGBA MOV:
  const bundleDir = join(dir, "rgba-bundle");
  const outFramesDir = join(bundleDir, "frames");
  const normalized = normalizeCapturedSequence({
    rawDir, outFramesDir, frameCount, width, height, profile: "png-sequence-rgba/1",
  });
  assert.equal(normalized.nonOpaquePixelsObserved, true);
  assert.equal(normalized.frames[0].file.path, "frames/frame-000000.png");

  const plan = {fps, scenes: [{id: "s1", kind: "card", frames: frameCount}]};
  const metadata = {width, height, fps, durationInFrames: frameCount};
  const profileSpec = renderResultProfiles["png-sequence-rgba/1"];
  const receipt = buildRenderResultReceipt({
    slug: "starter-01",
    plan,
    metadata,
    profileSpec,
    backend: "hero3d-webgl2",
    sourceSha256: "a".repeat(64),
    sourceBytesLength: 1024,
    jobBytes: Buffer.from(JSON.stringify(plan)),
    copyBytes: Buffer.from("# Copy\n"),
    assets: [],
    preflightTools: {hyperframes: "0.9.106", browser: "136.0.0.0", ffmpeg: "7.1"},
    frames: normalized.frames,
    engine: "hyperframes",
  });
  const receiptBytes = Buffer.from(canonicalJson(receipt), "utf8");
  writeFileSync(join(bundleDir, "render-result.json"), receiptBytes);

  const movFile = join(bundleDir, "movie.mov");
  const ffmpegArgs = muxPngSequenceToMov({framesDir: outFramesDir, frameCount, fps, outputMov: movFile});
  const derivation = buildMovDerivationReceipt({
    slug: "starter-01",
    plan,
    metadata,
    profileSpec,
    receipt,
    receiptBytes,
    ffmpegVersion: "7.1",
    ffmpegArgs,
    movFile,
  });
  assert.equal(derivation.output.media.profile, "png-mov-rgba/1");

  // Verify remuxed MOV stream metadata and bit-exact pixel identity with canonical PNG frames:
  const probe = JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_name,pix_fmt,nb_frames,time_base", "-of", "json", movFile,
  ], {encoding: "utf8"}));
  assert.deepEqual(probe.streams, [{codec_name: "png", pix_fmt: "rgba", time_base: "1/25", nb_frames: "3"}]);

  const decodedMovRgba = execFileSync("ffmpeg", [
    "-v", "error", "-i", movFile, "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1",
  ]);
  assert.deepEqual(decodedMovRgba, Buffer.concat(expectedPixels));

  // Verify receive-motion accepts Studio's own hero3d-webgl2 render-result/1 bundle!
  const intakeDir = join(dir, "received-hero3d");
  const verificationFile = await receiveMotionResult(bundleDir, intakeDir);
  const verification = JSON.parse(readFileSync(verificationFile, "utf8"));
  assert.equal(verification.verdict, "verified");
  assert.equal(verification.profile, "png-sequence-rgba/1");
  assert.equal(verification.observations.nonOpaquePixelsObserved, true);
});

test("HyperFrames keeps long copy inside the frame and above the captions, and loops a short clip", () => {
  const plan = {
    schemaVersion: 1, seed: 0, slug: "video-01", engine: "hyperframes", format: "landscape", style: "cinema", fps: 25,
    scenes: [{id: "scene-1", kind: "video", frames: 50, video: "clip.mp4", title: "t", body: "b", captions: [{key: "c", startFrame: 0, endFrame: 50}]}],
  };
  const copy = {t: "가나다라 ".repeat(18).trim(), b: "본문 문장입니다 ".repeat(22).trim(), c: "자막 문장입니다 ".repeat(18).trim()};
  const build = scenes => buildHyperframesDocument({plan: {...plan, scenes}, copy, files: new Map([["clip.mp4", {name: "clip.mp4"}]]),
    sequenceMap: new Map(), metadata: validatePlan({...plan, scenes}), quality: "export", useMotion: false, alphaMode: "opaque"});
  const {captions, ...bare} = plan.scenes[0];
  assert.equal(captions.length, 1);
  for (const [scenes, captioned] of [[plan.scenes, true], [[bare], false]]) {
    const html = build(scenes);
    const [h1, p] = [/<h1 style="font-size:(\d+)px/, /<p style="font-size:(\d+)px/].map(rule => Number(rule.exec(html)[1]));
    const bottom = Number(/class="words" style="bottom:(\d+)px"/.exec(html)?.[1] ?? 1080 * 0.12);
    const height = wrap(copy.t, 1920 * 0.8 / h1).length * h1 * 1.23 + (wrap(copy.b, 1920 * 0.8 / p).length * 1.45 + 0.75) * p;
    assert(bottom + height <= 1080 * 0.94 + 1, `${bottom} + ${height}`);
    assert.equal(bottom > 1080 * 0.12, captioned);
    if (captioned) assert(1080 - bottom <= captionTop(plan.scenes[0], copy, 1920, 1080));
    assert.match(html, /<video [^>]* loop>/);
  }
});
