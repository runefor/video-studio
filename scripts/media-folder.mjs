import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {closeSync, constants, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, readSync} from "node:fs";
import {basename, extname, join, relative, resolve} from "node:path";

const photos = new Set(["jpg", "jpeg", "jfif", "png", "webp", "avif", "heic", "heif", "bmp", "tif", "tiff", "gif"]);
const videos = new Set(["mp4", "mov", "m4v", "mkv", "webm", "avi", "mts", "m2ts", "mpg", "mpeg", "3gp"]);
const stillDemux = new Set(["jpg", "jpeg", "jfif", "png", "webp", "bmp", "tif", "tiff"]);
const formats = "image2,jpeg_pipe,png_pipe,webp_pipe,tiff_pipe,bmp_pipe,gif,mov,matroska,webm,avi,mpegts,mpeg";
// Only the named local file can be an input; never let a renamed playlist fetch URLs.
const input = (file, ext) => ["-protocol_whitelist", "file,pipe", "-format_whitelist", formats,
  ...(stillDemux.has(ext) ? ["-f", "image2", "-pattern_type", "none"] : []), "-i", file];

function run(binary, args) {
  const result = spawnSync(binary, ["-v", "error", ...args], {timeout: 45000, maxBuffer: 1024 * 1024});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("디코딩할 수 없는 파일");
  return result.stdout;
}

export function digest(file) {
  const hash = createHash("sha256"), chunk = Buffer.allocUnsafe(512 * 1024);
  const fd = openSync(file, "r");
  try {
    let bytes;
    while ((bytes = readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, bytes));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

function info(file, ext, kind) {
  const data = JSON.parse(run("ffprobe", ["-select_streams", "V:0", "-read_intervals", "%+#1",
    "-show_entries", "stream=index,width,height,duration:stream_tags=rotate:stream_side_data=rotation:frame_side_data=rotation:frame_tags=Orientation:format=duration",
    "-of", "json", ...input(file, ext)]));
  const stream = data.streams?.[0], frame = data.frames?.[0];
  if (!stream?.width || !stream.height) throw new Error("영상 트랙 또는 해상도를 찾을 수 없음");
  const rotation = stream.side_data_list?.find(s => s.rotation != null)?.rotation ??
    frame?.side_data_list?.find(s => s.rotation != null)?.rotation ?? stream.tags?.rotate;
  const sideways = rotation != null ? Math.abs(Math.round(rotation / 90)) % 2 === 1 :
    [5, 6, 7, 8].includes(Number(frame?.tags?.Orientation));
  const [width, height] = sideways ? [stream.height, stream.width] : [stream.width, stream.height];
  if (kind === "image") return {width, height};
  const seconds = [stream.duration, data.format?.duration].map(Number).find(n => Number.isFinite(n) && n > 0);
  if (!seconds) throw new Error("재생 길이를 확인할 수 없음");
  return {width, height, seconds};
}

function visualSample(file, ext, time = 0) {
  const rgba = run("ffmpeg", ["-nostdin", "-threads", "1", ...(time ? ["-ss", String(time)] : []),
    ...input(file, ext), "-map", "0:V:0", "-frames:v", "1", "-vf", "scale=16:16:flags=area",
    "-threads", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"]);
  if (!rgba.length) return;
  if (rgba.length !== 16 * 16 * 4) throw new Error("프레임을 읽을 수 없음");
  const rgb = [];
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3] / 255;
    for (let c = 0; c < 3; c++) rgb.push(rgba[i + c] * alpha + 128 * (1 - alpha));
  }
  const channels = [0, 0, 0];
  rgb.forEach((v, i) => { channels[i % 3] += v / 256; });
  const mean = (channels[0] + channels[1] + channels[2]) / 3;
  const contrast = Math.sqrt(rgb.reduce((sum, v, i) => sum + (v - channels[i % 3]) ** 2, 0) / rgb.length);
  return {rgb, mean, contrast};
}

function alike(a, b) {
  const delta = b.mean - a.mean;
  if (Math.abs(delta) > 26) return false;
  // Flat pictures have no geometry to compare. Require nearly identical colours.
  const flat = Math.min(a.contrast, b.contrast) < 10;
  const gain = flat ? 1 : b.contrast / a.contrast;
  if (gain < 0.82 || gain > 1.22) return false;
  const error = a.rgb.reduce((sum, v, i) => {
    const expected = flat ? v : (v - a.mean) * gain + b.mean;
    return sum + (expected - b.rgb[i]) ** 2;
  }, 0) / a.rgb.length;
  return error < (flat ? 2.5 : 5) ** 2;
}

function logoName(file) {
  const name = basename(file, extname(file)).replace(/([a-z])([A-Z])/g, "$1-$2");
  return /(?:^|[^\p{L}])(?:logo|logotype|wordmark|로고)(?:$|[^\p{L}])/iu.test(name);
}

export function scanMediaFolder(directory) {
  const root = resolve(directory), assets = [], notes = [], files = [];
  const note = (file, message) => notes.push(`${relative(root, file)} — ${message}`);
  if (!lstatSync(root, {throwIfNoEntry: false})?.isDirectory()) throw new Error(`미디어 폴더를 찾을 수 없습니다: ${root}`);
  function walk(dir) {
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      if (entry.name.startsWith(".")) continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) {
        try { walk(file); } catch (error) { note(file, error.message); }
      }
      else if (entry.isFile()) files.push(file);
      else if (entry.isSymbolicLink()) note(file, "심볼릭 링크 제외");
    }
  }
  walk(root);
  const hashes = new Map(), seen = [];
  for (const source of files.sort()) {
    const ext = extname(source).slice(1).toLowerCase();
    const kind = photos.has(ext) ? "image" : videos.has(ext) ? "video" : null;
    if (!kind) { note(source, "지원하지 않는 형식"); continue; }
    try {
      const hash = digest(source), logo = kind === "image" && logoName(source);
      if (hashes.has(hash)) {
        const original = hashes.get(hash);
        if (logo) original.role = "logo";
        note(source, `동일 파일 제외 (${relative(root, original.source)})`);
        continue;
      }
      const asset = {source, file: `media/asset-${String(assets.length + 1).padStart(3, "0")}.${ext}`,
        kind, ...info(source, ext, kind), ...(logo && {role: "logo"})};
      const samples = [visualSample(source, ext)];
      if (!samples[0]) throw new Error("첫 프레임을 읽을 수 없음");
      if (kind === "video") {
        for (const t of [0.45, 0.8]) samples.push(visualSample(source, ext, asset.seconds * t));
      }
      const match = seen.find(({asset: other, samples: previous}) =>
        kind === other.kind && Math.abs(Math.log((asset.width / asset.height) / (other.width / other.height))) < 0.02 &&
        (kind === "image" || Math.abs(asset.seconds - other.seconds) <= 0.08) &&
        samples.length === previous.length && samples.every((s, i) => s && previous[i] && alike(s, previous[i])));
      if (match) asset.similarTo = match.asset.file;
      seen.push({asset, samples});
      hashes.set(hash, asset);
      assets.push(asset);
    } catch (error) {
      if (error.code === "ENOENT" && error.syscall?.startsWith("spawnSync")) throw new Error(`FFmpeg와 ffprobe가 필요합니다: ${error.path}`);
      note(source, error.message);
    }
  }
  return {assets, notes: notes.sort()};
}

export function stageMedia(assets, destPublicDir) {
  if (!assets.length) return;
  const folder = join(destPublicDir, "media");
  mkdirSync(destPublicDir, {recursive: true});
  if (!lstatSync(destPublicDir).isDirectory()) throw new Error("공개 미디어 대상은 디렉터리여야 합니다.");
  mkdirSync(folder, {recursive: true});
  if (!lstatSync(folder).isDirectory()) throw new Error("미디어 대상 폴더를 확인하세요.");
  for (const {source, file} of assets) {
    if (!/^media\/asset-\d+\.[a-z0-9]+$/.test(file) || !lstatSync(source).isFile()) throw new Error(`잘못된 미디어 경로: ${file}`);
    copyFileSync(source, join(destPublicDir, file), constants.COPYFILE_EXCL);
  }
}
