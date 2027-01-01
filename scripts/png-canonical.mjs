// Lossless PNG decoding, Straight RGB24/RGBA8 canonicalization (IHDR + IDAT + IEND only)
// and zero-reencode PNG-in-MOV packet muxing for render-result/1 and editing.external-asset/1.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { PlanError } from "../src/prompt/scene-schema.mjs";

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MiB = 1024 ** 2;
const maxFrameBytes = 80 * MiB;
const maxSequenceBytes = 2048 * MiB;

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export function parseHexRgb(hex = "#000000") {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new PlanError("INVALID_PLAN", `Expected a 6-digit hex RGB color, got ${JSON.stringify(hex)}`);
  }
  return [1, 3, 5].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16));
}

function makeChunk(tag, data) {
  const out = Buffer.allocUnsafe(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(tag, 4, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodeCanonicalPng({ width, height, rgba, scanlines }) {
  const colorType = rgba ? 6 : 2;
  const stride = width * (rgba ? 4 : 3) + 1;
  if (scanlines.length !== stride * height) {
    throw new Error(`Scanline buffer length ${scanlines.length} does not match ${width}x${height} stride ${stride}`);
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(scanlines);
  return Buffer.concat([
    pngSignature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePngPixels(bytes, label = "frame.png") {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || !bytes.subarray(0, 8).equals(pngSignature)) {
    throw new PlanError("INVALID_PNG", `Invalid PNG signature: ${label}`);
  }
  let width = 0, height = 0, colorType = 0, seenIhdr = false, ended = false;
  const idatParts = [];
  for (let pos = 8; pos < bytes.length;) {
    if (pos + 12 > bytes.length) throw new PlanError("INVALID_PNG", `Truncated PNG chunk in ${label}`);
    const length = bytes.readUInt32BE(pos);
    const dataEnd = pos + 8 + length;
    if (dataEnd + 4 > bytes.length) throw new PlanError("INVALID_PNG", `PNG chunk exceeds file bounds in ${label}`);
    const expectedCrc = bytes.readUInt32BE(dataEnd);
    if (crc32(bytes.subarray(pos + 4, dataEnd)) !== expectedCrc) {
      throw new PlanError("INVALID_PNG", `PNG chunk CRC mismatch in ${label}`);
    }
    const tag = bytes.toString("latin1", pos + 4, pos + 8);
    if (!seenIhdr) {
      if (tag !== "IHDR" || length !== 13) throw new PlanError("INVALID_PNG", `Missing valid IHDR in ${label}`);
      width = bytes.readUInt32BE(pos + 8);
      height = bytes.readUInt32BE(pos + 12);
      const bitDepth = bytes[pos + 16];
      colorType = bytes[pos + 17];
      const compression = bytes[pos + 18];
      const filter = bytes[pos + 19];
      const interlace = bytes[pos + 20];
      if (!width || !height || bitDepth !== 8 || ![2, 6].includes(colorType) ||
          compression !== 0 || filter !== 0 || interlace !== 0) {
        throw new PlanError("PNG_PROFILE_MISMATCH",
          `PNG ${label} must be non-interlaced 8-bit RGB or RGBA`, { width, height, bitDepth, colorType, interlace });
      }
      seenIhdr = true;
    } else if (tag === "IDAT") {
      if (ended) throw new PlanError("INVALID_PNG", `IDAT after IEND in ${label}`);
      idatParts.push(bytes.subarray(pos + 8, dataEnd));
    } else if (tag === "IEND") {
      if (length !== 0 || dataEnd + 4 !== bytes.length) {
        throw new PlanError("INVALID_PNG", `Invalid IEND termination in ${label}`);
      }
      ended = true;
    }
    // Ancillary chunks (sRGB, gAMA, cHRM, pHYs, tEXt, etc.) are intentionally skipped here
    // so canonical re-serialization emits strictly IHDR + IDAT + IEND.
    pos = dataEnd + 4;
  }
  if (!seenIhdr || !ended || !idatParts.length) {
    throw new PlanError("INVALID_PNG", `Incomplete PNG stream in ${label}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  const encoded = Buffer.concat(idatParts);
  let filtered;
  try {
    const { buffer, engine } = inflateSync(encoded, { maxOutputLength: stride * height, info: true });
    if (engine.bytesWritten !== encoded.length || buffer.length !== stride * height) {
      throw new Error("scanline length mismatch");
    }
    filtered = buffer;
  } catch {
    throw new PlanError("INVALID_SCANLINES", `Invalid compressed scanlines in ${label}`);
  }

  const pixels = Buffer.allocUnsafe(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const srcRow = y * stride;
    const dstRow = y * rowBytes;
    const prevRow = (y - 1) * rowBytes;
    const filter = filtered[srcRow];
    if (filter > 4) throw new PlanError("INVALID_SCANLINES", `Unsupported PNG filter ${filter} in ${label}`);
    if (filter === 0) {
      filtered.copy(pixels, dstRow, srcRow + 1, srcRow + 1 + rowBytes);
      continue;
    }
    for (let i = 0; i < rowBytes; i++) {
      const raw = filtered[srcRow + 1 + i];
      const left = i >= bpp ? pixels[dstRow + i - bpp] : 0;
      const up = y > 0 ? pixels[prevRow + i] : 0;
      const upLeft = y > 0 && i >= bpp ? pixels[prevRow + i - bpp] : 0;
      const predictor = filter === 0 ? 0 :
        filter === 1 ? left :
        filter === 2 ? up :
        filter === 3 ? (left + up) >> 1 :
        paeth(left, up, upLeft);
      pixels[dstRow + i] = (raw + predictor) & 255;
    }
  }
  return { width, height, colorType, bpp, pixels };
}

// Converts a decoded frame to canonical 3-chunk Straight RGB24 or Straight RGBA8.
export function normalizePngFrame(bytes, { profile, width: expectedWidth, height: expectedHeight, backgroundRgb = [0, 0, 0], label = "frame.png" }) {
  const wantRgba = profile === "png-sequence-rgba/1";
  if (!wantRgba && profile !== "png-sequence-rgb/1") {
    throw new PlanError("UNSUPPORTED_PROFILE", `Unsupported PNG sequence profile: ${profile}`);
  }
  const { width, height, colorType, bpp, pixels } = decodePngPixels(bytes, label);
  if ((expectedWidth !== undefined && width !== expectedWidth) ||
      (expectedHeight !== undefined && height !== expectedHeight)) {
    throw new PlanError("PNG_PROFILE_MISMATCH",
      `PNG ${label} size ${width}x${height} does not match expected ${expectedWidth}x${expectedHeight}`,
      { width, height, expectedWidth, expectedHeight });
  }
  let nonOpaquePixelsObserved = false;
  if (wantRgba) {
    const outStride = width * 4 + 1;
    const scanlines = Buffer.allocUnsafe(height * outStride);
    for (let y = 0; y < height; y++) {
      const dstOffset = y * outStride;
      const srcOffset = y * width * bpp;
      scanlines[dstOffset] = 0;
      for (let x = 0; x < width; x++) {
        const s = srcOffset + x * bpp;
        const d = dstOffset + 1 + x * 4;
        // Chromium writes a fully opaque frame as RGB24. The sequence check still needs one transparent pixel.
        const a = bpp === 4 ? pixels[s + 3] : 255;
        if (a < 255) nonOpaquePixelsObserved = true;
        if (a === 0) {
          scanlines[d] = 0;
          scanlines[d + 1] = 0;
          scanlines[d + 2] = 0;
          scanlines[d + 3] = 0;
        } else {
          scanlines[d] = pixels[s];
          scanlines[d + 1] = pixels[s + 1];
          scanlines[d + 2] = pixels[s + 2];
          scanlines[d + 3] = a;
        }
      }
    }
    const canonical = encodeCanonicalPng({ width, height, rgba: true, scanlines });
    return {
      bytes: canonical,
      size: canonical.length,
      sha256: sha256(canonical),
      width,
      height,
      rgba: true,
      nonOpaquePixelsObserved,
    };
  }

  const [bgR, bgG, bgB] = backgroundRgb;
  const outStride = width * 3 + 1;
  const scanlines = Buffer.allocUnsafe(height * outStride);
  if (colorType === 2) {
    const rowBytes = width * 3;
    for (let y = 0; y < height; y++) {
      const dstOffset = y * outStride;
      scanlines[dstOffset] = 0;
      pixels.copy(scanlines, dstOffset + 1, y * rowBytes, (y + 1) * rowBytes);
    }
  } else {
    for (let y = 0; y < height; y++) {
      const dstOffset = y * outStride;
      const srcOffset = y * width * 4;
      scanlines[dstOffset] = 0;
      for (let x = 0; x < width; x++) {
        const s = srcOffset + x * 4;
        const d = dstOffset + 1 + x * 3;
        const r = pixels[s], g = pixels[s + 1], b = pixels[s + 2], a = pixels[s + 3];
        if (a === 255) {
          scanlines[d] = r;
          scanlines[d + 1] = g;
          scanlines[d + 2] = b;
        } else if (a === 0) {
          scanlines[d] = bgR;
          scanlines[d + 1] = bgG;
          scanlines[d + 2] = bgB;
        } else {
          const inv = 255 - a;
          scanlines[d] = ((a * r + inv * bgR + 127) / 255) | 0;
          scanlines[d + 1] = ((a * g + inv * bgG + 127) / 255) | 0;
          scanlines[d + 2] = ((a * b + inv * bgB + 127) / 255) | 0;
        }
      }
    }
  }
  const canonical = encodeCanonicalPng({ width, height, rgba: false, scanlines });
  return {
    bytes: canonical,
    size: canonical.length,
    sha256: sha256(canonical),
    width,
    height,
    rgba: false,
    nonOpaquePixelsObserved: false,
  };
}

export function listRawPngFrames(rawDir) {
  const entries = readdirSync(rawDir)
    .filter(name => /\.png$/i.test(name))
    .map(name => {
      const match = /^(.*?)(\d+)\.png$/i.exec(name);
      if (!match) throw new PlanError("INVALID_SEQUENCE", `Raw frame does not end with an index: ${name}`);
      return { name, prefix: match[1], digits: match[2].length, index: Number(match[2]) };
    })
    .sort((a, b) => a.index - b.index || a.name.localeCompare(b.name));
  if (!entries.length) {
    throw new PlanError("INCOMPLETE_RENDER", "Capture directory contains no PNG frames");
  }
  const start = entries[0].index;
  if (![0, 1].includes(start)) {
    throw new PlanError("INVALID_SEQUENCE", `Captured PNG sequence must start at 0 or 1 (found ${start})`);
  }
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].prefix !== entries[0].prefix || entries[i].digits !== entries[0].digits || entries[i].index !== start + i) {
      throw new PlanError("INCOMPLETE_RENDER", `Captured PNG sequence is non-contiguous at index ${start + i}`);
    }
  }
  return entries.map(entry => join(rawDir, entry.name));
}

export function normalizeCapturedSequence({
  rawDir, outFramesDir, frameCount, width, height, profile, backgroundHex = "#000000",
}) {
  const rawFiles = listRawPngFrames(rawDir);
  if (rawFiles.length !== frameCount) {
    throw new PlanError("INCOMPLETE_RENDER",
      `Expected ${frameCount} captured PNG frame(s), found ${rawFiles.length}`,
      { expected: frameCount, actual: rawFiles.length });
  }
  const backgroundRgb = parseHexRgb(backgroundHex);
  mkdirSync(outFramesDir, { recursive: true });
  let totalBytes = 0;
  let nonOpaquePixelsObserved = false;
  const frames = [];

  for (let i = 0; i < frameCount; i++) {
    const rawBytes = readFileSync(rawFiles[i]);
    const normalized = normalizePngFrame(rawBytes, {
      profile, width, height, backgroundRgb, label: `frame ${i}`,
    });
    if (normalized.size > maxFrameBytes) {
      throw new PlanError("FRAME_TOO_LARGE", `Canonical PNG frame ${i} exceeds 80 MiB (${normalized.size} bytes)`);
    }
    totalBytes += normalized.size;
    if (totalBytes > maxSequenceBytes) {
      throw new PlanError("SEQUENCE_TOO_LARGE", `Canonical PNG sequence exceeds 2048 MiB`);
    }
    nonOpaquePixelsObserved ||= normalized.nonOpaquePixelsObserved;
    const relName = `frame-${String(i).padStart(6, "0")}.png`;
    writeFileSync(join(outFramesDir, relName), normalized.bytes, { flag: "wx" });
    frames.push({
      index: i,
      pts: String(i),
      duration: "1",
      file: {
        path: `frames/${relName}`,
        bytes: normalized.size,
        sha256: normalized.sha256,
      },
    });
  }

  if (profile === "png-sequence-rgba/1" && !nonOpaquePixelsObserved) {
    throw new PlanError("MISSING_OVERLAY_ALPHA",
      "png-sequence-rgba/1 requires at least one transparent pixel across the sequence. Remove opaque backgrounds or use png-sequence-rgb/1.");
  }

  return { frames, totalBytes, nonOpaquePixelsObserved };
}

// Lossless packet-copy muxing (derivation/1 `png-packet-copy`): never re-encodes pixels.
export function muxPngSequenceToMov({ framesDir, frameCount, fps, outputMov }) {
  const fpsStr = typeof fps === "number" ? `${fps}/1` : String(fps);
  const match = /^([1-9][0-9]{0,8})\/([1-9][0-9]{0,8})$/.exec(fpsStr);
  if (!match) {
    throw new PlanError("INVALID_TIMING", `Expected positive integer or rational FPS, got ${JSON.stringify(fps)}`);
  }
  const timescale = match[1];
  const args = [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-framerate", fpsStr,
    "-start_number", "0",
    "-protocol_whitelist", "file,pipe",
    "-i", "frame-%06d.png",
    "-frames:v", String(frameCount),
    "-an",
    "-c:v", "copy",
    "-video_track_timescale", timescale,
    "-movflags", "+faststart",
    outputMov,
  ];
  const run = spawnSync("ffmpeg", args, { cwd: framesDir, encoding: "utf8", maxBuffer: 4 * MiB });
  if (run.error?.code === "ENOENT") throw new PlanError("TOOL_UNAVAILABLE", "Install FFmpeg and put it on PATH.");
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new PlanError("OUTPUT_UNREADABLE", `FFmpeg PNG packet-copy failed: ${run.stderr.trim() || run.signal}`);
  }
  return args;
}
