import { createHash } from "node:crypto";
import { constants, lstatSync, mkdirSync, renameSync, rmdirSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import Ajv2020 from "ajv/dist/2020.js";

const schemaBytes = await readFile(new URL("../src/contracts/render-result-v1.schema.json", import.meta.url));
// Motion contracts/render-result/v1/schema.json (approved Common Render Result v1).
if (createHash("sha256").update(schemaBytes).digest("hex") !== "529d136c88c122a5be34f61993f7429d2636d30a6c7f316064af2abff45fa44c")
  throw new Error("CONTRACT_DIGEST_MISMATCH");
const schema = JSON.parse(schemaBytes);
const validate = new Ajv2020({strict: false}).compile(schema);
const receiptName = "render-result.json";
const MiB = 1024 ** 2;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const blob = bytes => ({bytes: bytes.length, sha256: digest(bytes)});
function check(condition, code) {
  if (!condition) throw new Error(code);
}
function inside(parent, path) {
  const rel = relative(parent, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

// Read the descriptor we checked, including an extra byte to detect growth.
async function readInput(root, name, limit) {
  const path = join(root, name);
  check(relative(path, await realpath(path)) === "", "INVALID_INPUT_PATH");
  const before = await lstat(path);
  check(before.isFile() && before.size > 0 && before.size <= limit, "INVALID_FILE_SIZE");
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    check(stat.isFile() && stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size, "INPUT_CHANGED");
    const bytes = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const {bytesRead} = await handle.read(bytes, used, bytes.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    const after = await handle.stat();
    check(used === stat.size && after.mtimeMs === stat.mtimeMs && after.ctimeMs === stat.ctimeMs, "INPUT_CHANGED");
    const named = await lstat(path);
    check(named.dev === stat.dev && named.ino === stat.ino && relative(path, await realpath(path)) === "", "INPUT_CHANGED");
    return bytes.subarray(0, used);
  } finally { await handle.close(); }
}

function parseResult(bytes) {
  check(!bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])), "INVALID_JSON");
  const text = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
  const value = JSON.parse(text);
  const stack = [];
  for (const [token] of text.matchAll(/"(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|[{}]/g)) {
    if (token === "{") stack.push(new Set());
    else if (token === "}") stack.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1));
      check(!stack.at(-1).has(key), "DUPLICATE_JSON_KEY");
      stack.at(-1).add(key);
    }
  }
  check(value?.schema === "render-result/1" && validate(value), "INVALID_RENDER_RESULT");
  return value;
}

function ratio(value) {
  const [n, d] = value.split("/").map(BigInt);
  let a = n, b = d;
  while (b) [a, b] = [b, a % b];
  check(a === 1n, "INVALID_TIMING");
  return [n, d];
}

const motionBackendPolicies = Object.freeze({
  "dom-chromium": "dom-frame-ready-v1",
  "html-chromium": "html-seek-ready-v1",
});
const studioBackendPolicies = Object.freeze({
  "ffmpeg-filtergraph": "ffmpeg-filtergraph-v1",
  "chromium-dom": "hf-build-ready-fence-v1",
  "hero3d-webgl2": "hf-build-ready-fence-v1",
  "hero3d-webgl2-motion": "hf-build-ready-fence-v1",
});

function checkSequence(result) {
  const {frames, timing, media} = result.output;
  const {id, version, backend, distribution} = result.producer;
  const validMotion = id === "motion" && Object.hasOwn(motionBackendPolicies, backend) &&
    distribution.kind === "sdk" && distribution.id === "runefor-motion";
  const validStudio = id === "video-studio" && Object.hasOwn(studioBackendPolicies, backend) &&
    distribution.kind === "producer-package" && distribution.id === "video-studio";
  check((validMotion || validStudio) && version === distribution.version, "UNSUPPORTED_PRODUCER");
  const expectedPolicy = validMotion ? motionBackendPolicies[backend] : studioBackendPolicies[backend];
  check(result.readiness.policy === expectedPolicy, "UNSUPPORTED_READINESS_POLICY");
  check(result.requested.profile === media.profile && media.color.primaries === "unspecified" &&
    media.color.transfer === "unspecified", "UNSUPPORTED_PROFILE");
  const ids = new Set(), paths = new Set();
  for (const {id, file} of result.inputs.assets) {
    const key = file.path.toLowerCase();
    check(!ids.has(id) && !paths.has(key) && !key.split("/").some(part =>
      part.endsWith(".") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/.test(part)), "INVALID_ASSET_REFERENCE");
    ids.add(id);
    paths.add(key);
  }
  check(frames.length === timing.frameCount && frames.length === result.readiness.readyFrameCount, "INCOMPLETE_SEQUENCE");
  const [n, d] = ratio(timing.fps), [tn, td] = ratio(timing.timeBase);
  const step = d * td / (n * tn);
  check(step > 0n && step * n * tn === d * td && String(step * BigInt(frames.length)) === timing.durationTicks, "INVALID_TIMING");
  let size = 0;
  for (const [i, frame] of frames.entries()) {
    check(frame.index === i && frame.pts === String(BigInt(i) * step) && frame.duration === String(step), "INVALID_TIMING");
    check(frame.file.path === "frames/frame-" + String(i).padStart(6, "0") + ".png", "INVALID_FRAME_PATH");
    check(frame.file.bytes <= 80 * MiB, "FRAME_TOO_LARGE");
    size += frame.file.bytes;
  }
  check(size <= 2048 * MiB && frames.length * media.width * media.height <= 4 * 1024 ** 3, "SEQUENCE_TOO_LARGE");
}

export function validateCommonContract(document) {
  return Boolean(validate(document));
}

// Motion v1 emits non-interlaced RGB8/RGBA8 with IHDR, IDAT and IEND only.
export function inspectPng(bytes, media, inspectAlpha) {
  check(bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])), "INVALID_PNG");
  const parts = [];
  let ended = false;
  const rgba = media.profile === "png-sequence-rgba/1";
  for (let p = 8; p < bytes.length;) {
    check(p + 12 <= bytes.length, "INVALID_PNG");
    const size = bytes.readUInt32BE(p), end = p + size + 8;
    check(end + 4 <= bytes.length && crc32(bytes.subarray(p + 4, end)) === bytes.readUInt32BE(end), "INVALID_PNG");
    const tag = bytes.toString("latin1", p + 4, p + 8);
    if (p === 8) {
      check(tag === "IHDR" && size === 13 && bytes.readUInt32BE(16) === media.width && bytes.readUInt32BE(20) === media.height &&
        bytes[24] === 8 && bytes[25] === (rgba ? 6 : 2) && bytes[26] === 0 && bytes[27] === 0 && bytes[28] === 0, "PNG_PROFILE_MISMATCH");
    } else if (tag === "IDAT") {
      check(parts.length < 65536, "INVALID_PNG");
      parts.push(bytes.subarray(p + 8, end));
    } else {
      check(tag === "IEND" && size === 0 && end + 4 === bytes.length, "UNSUPPORTED_PNG_CHUNK");
      ended = true;
    }
    p = end + 4;
  }
  check(ended && parts.length, "INVALID_PNG");
  const stride = media.width * (rgba ? 4 : 3) + 1;
  const encoded = Buffer.concat(parts);
  const {buffer: pixels, engine} = inflateSync(encoded, {maxOutputLength: stride * media.height, info:true});
  check(engine.bytesWritten === encoded.length && pixels.length === stride * media.height, "INVALID_SCANLINES");
  let nonOpaque = false;
  for (let y = 0; y < media.height; y++) {
    const filter = pixels[y * stride];
    check(filter <= 4, "INVALID_SCANLINES");
    if (!rgba || !inspectAlpha || nonOpaque) continue;
    for (let x = 0; x < media.width; x++) {
      // Until the first nonopaque pixel, decoded alpha neighbours are all 255.
      const left = x ? 255 : 0, up = y ? 255 : 0;
      const predictor = [0, left, up, (left + up) >> 1, left || up][filter];
      if (((pixels[y * stride + 4 + x * 4] + predictor) & 255) !== 255) { nonOpaque = true; break; }
    }
  }
  return nonOpaque;
}

export async function receiveMotionResult(source, destination) {
  const root = await realpath(source);
  check((await lstat(resolve(source))).isDirectory(), "INVALID_INPUT_PATH");
  const receipt = await readInput(root, receiptName, 4 * MiB);
  const result = parseResult(receipt);
  checkSequence(result);
  const target = resolve(destination);
  // Resolve existing ancestors before creating anything, including beneath a directory alias.
  let ancestor = dirname(target);
  while (!(await lstat(ancestor).catch(e => { if (e.code !== "ENOENT") throw e; }))) ancestor = dirname(ancestor);
  const parent = resolve(await realpath(ancestor), relative(ancestor, dirname(target)));
  const final = join(parent, basename(target));
  check(!inside(root, final) && !inside(final,root), "OUTPUT_OVERLAPS_SOURCE");
  await mkdir(parent, {recursive: true});
  const stage = await mkdtemp(join(parent, ".motion-intake-"));
  let committed = false;
  try {
    const bundle = join(stage, "bundle");
    await mkdir(join(bundle, "frames"), {recursive:true});
    const {media, frames, timing} = result.output;
    let checkedBytes = 0, nonOpaquePixelsObserved = false;
    for (const {file} of frames) {
      const bytes = await readInput(root, file.path, file.bytes);
      check(bytes.length === file.bytes && digest(bytes) === file.sha256, "FRAME_INTEGRITY_MISMATCH");
      const alpha = inspectPng(bytes, media, !nonOpaquePixelsObserved);
      nonOpaquePixelsObserved ||= alpha;
      checkedBytes += bytes.length;
      await writeFile(join(bundle,file.path),bytes,{flag:"wx"});
    }
    check(media.profile !== "png-sequence-rgba/1" || nonOpaquePixelsObserved, "MISSING_OVERLAY_ALPHA");
    check((await readInput(root,receiptName,4*MiB)).equals(receipt), "INPUT_CHANGED");
    await writeFile(join(bundle,receiptName),receipt,{flag:"wx"});
    const consumer = {id:"video-studio-motion-intake",version:"1",artifact:blob(await readFile(new URL(import.meta.url)))};
    const report = {schema:"verification/1",consumer,policy:"media-inspection/1",
      subjects:[{schema:result.schema,sha256:digest(receipt),artifactId:result.output.id}],
      profile:media.profile,tools:[consumer],checks:{media:"pass",integrity:"pass",inputBinding:"unavailable",origin:"unavailable"},
      verdict:"verified",errors:[],limitations:["external-unsigned-receipt","inputs-not-supplied"],
      observations:{media,timing,checkedBytes,nonOpaquePixelsObserved}};
    check(validate(report),"INVALID_VERIFICATION");
    await writeFile(join(stage,"verification.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
    const lock = join(parent,".motion-intake-publish.lock");
    mkdirSync(lock);
    try {
      check(!lstatSync(final,{throwIfNoEntry:false}),"OUTPUT_EXISTS");
      renameSync(stage,final);
      committed = true;
    } finally {
      try { rmdirSync(lock); } catch (error) { process.emitWarning("Cannot remove intake lock: " + error.message); }
    }
    return join(final,"verification.json");
  } finally { if (!committed) await rm(stage,{recursive:true,force:true}); }
}
