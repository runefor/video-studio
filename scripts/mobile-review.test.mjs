import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearTimeout, setTimeout } from "node:timers";
import { reviewMobile } from "./mobile-review.mjs";
import { renderFFmpeg, sceneTextLayout } from "./render-ffmpeg.mjs";
import { captionTop } from "./render-ffmpeg-text.mjs";

const base = {slug: "test", format: "portrait", fps: 25, style: "cinema"};
test("mobile review timestamps Korean reading, wrapping and app-safe-area risks", () => {
  const plan = {...base, scenes: [{frames: 50, image: "clip.png"}, {frames: 20, title: "t", body: "d"}]};
  const copy = {t: "제품 출시를 기다리는 분들과 함께한 지난 일 년의 이야기".repeat(2), d: "자세히 보려면 화면을 밀어 다음 내용을 확인해 보세요. ".repeat(6)};
  const result = reviewMobile({plan, copy, assetsDir: "."});
  const codes = new Set(result.issues.map(issue => issue.code));
  for (const code of ["reading-speed", "long-caption", "unsafe-text"]) assert(codes.has(code), code);
  assert(result.issues.every(issue => issue.time === 2 && issue.scene === 2));
  const short = reviewMobile({plan: {...base, scenes: [{frames: 60, title: "t"}]}, copy: {t: "봄"}, assetsDir: "."});
  assert.deepEqual(short.issues, []);
});

const codecs = ["ffmpeg", "ffprobe"].every(tool => spawnSync(tool, ["-version"]).status === 0);
test("prefixes preserve camera progress and sound length; only the true last cut receives the logo", {skip: !codecs}, t => {
  const dir = mkdtempSync(join(tmpdir(), "mobile-qc-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  function run(tool, args) {
    const r = spawnSync(tool, args, {maxBuffer: 8 * 1024 * 1024});
    assert.equal(r.status, 0, r.stderr.toString());
    return r.stdout;
  }
  // A bright vertical marker in the source is easy to track as the camera moves.
  const edge = 270, pixels = Buffer.alloc(edge * edge * 3);
  for (let y = 0; y < edge; y++) pixels.fill(255, (y * edge + 188) * 3, (y * edge + 196) * 3);
  writeFileSync(join(dir, "image.ppm"), Buffer.concat([Buffer.from("P6\n270 270\n255\n"), pixels]));
  writeFileSync(join(dir, "logo.ppm"), Buffer.concat([Buffer.from("P6\n60 12\n255\n"), Buffer.alloc(60 * 12 * 3, 255)]));
  run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=0.2", join(dir, "music.wav")]);
  const plan = {...base, format: "square", logo: "logo.ppm", music: "music.wav", scenes:
    [["locked", 15], ["pan-right", 12], ["locked", 3]].map(([technique, frames]) => ({technique, frames, image: "image.ppm"}))};
  const project = {assetsDir: dir, copy: {}, plan};
  function render(name, limit) {
    const output = join(dir, name);
    renderFFmpeg({...project, scale: 0.25, maxFrames: limit, output});
    const raw = run("ffmpeg", ["-v", "error", "-i", output, "-map", "0:v", "-threads", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"]);
    const streams = JSON.parse(run("ffprobe", ["-v", "error", "-show_streams", "-of", "json", output])).streams;
    const frames = limit ?? 30;
    assert.equal(raw.length, frames * edge * edge);
    assert(Math.abs(Number(streams.find(s => s.codec_type === "audio").duration) - frames / base.fps) < 0.002);
    return (frame, x, y) => raw[(frame * edge + y) * edge + x];
  }
  const full = render("full.mp4");
  const preview = render("preview.mp4", 21);
  assert(full(0, 190, 10) > 245, "media-only cuts should retain source brightness");
  assert(full(26, 30, 35) < 8 && full(27, 30, 35) > 245 && full(29, 30, 35) > 245);
  assert(preview(20, 30, 35) < 8);
  const marker = (sample) => {
    const row = Array.from({length: edge}, (_, x) => sample(20, x, 10));
    return row.reduce((a, px, x) => a + x * px, 0) / row.reduce((a, px) => a + px, 0);
  };
  assert(Math.abs(marker(full) - marker(preview)) < 1);
  assert(!reviewMobile(project, join(dir, "full.mp4")).issues.length);
  const badShape = reviewMobile({...project, plan: {...plan, format: "portrait"}}, join(dir, "preview.mp4"));
  assert(badShape.issues.some(i => i.code === "output-shape"));
  assert(badShape.issues.some(i => i.code === "output-duration"));
});

test("single JPEG and PNG inputs finish promptly with literal filenames", {skip: !codecs}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "still-render-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scenes = ["jpg", "png"].map(ext => {
    const image = `photo%03d.${ext}`;
    const r = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=96x64",
      "-frames:v", "1", "-threads", "1", "-update", "1", join(dir, image)]);
    assert.equal(r.status, 0, r.stderr.toString());
    return {frames: 7, image};
  });
  const output = join(dir, "photos.mp4");
  const args = {assetsDir: dir, copy: {}, output, scale: 0.125, plan: {...base, scenes}};
  const program = `import {renderFFmpeg} from ${JSON.stringify(new URL("./render-ffmpeg.mjs", import.meta.url).href)}; renderFFmpeg(${JSON.stringify(args)});`;
  const posix = process.platform !== "win32";
  const child = spawn(process.execPath, ["--input-type=module", "-e", program], {detached: posix, stdio: ["ignore", "ignore", "pipe"]});
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  // Kill the render subprocess as well as Node if a demuxer ever spins again.
  const timer = setTimeout(() => {
    if (posix) process.kill(-child.pid, "SIGKILL");
    else spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
  }, 15_000);
  try {
    const [status, signal] = await once(child, "exit");
    assert.equal(status, 0, stderr || `render timed out (${signal})`);
  } finally { clearTimeout(timer); }
  const probe = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames",
    "-of", "default=nw=1:nk=1", output], {encoding: "utf8"});
  assert.equal(Number(probe.stdout), 14);
});

test("mobile review checks captions, and words stay above them", () => {
  const scene = {id: "scene-1", kind: "card", frames: 100, title: "t", body: "b", captions: [{key: "c", startFrame: 25, endFrame: 35}]};
  const copy = {t: "제목", b: "본문 문장입니다 ".repeat(6).trim(), c: "자막 문장입니다 ".repeat(14).trim()};
  const {issues} = reviewMobile({plan: {...base, schemaVersion: 1, seed: 0, slug: "video-01", scenes: [scene]}, copy, assetsDir: "."});
  for (const code of ["reading-speed", "long-caption"]) assert(issues.some(issue => issue.code === code && issue.time === 1), code);
  assert.equal(issues.filter(issue => issue.code === "unsafe-text" && issue.scene === undefined).length, 1);
  for (const [w, h] of [[1080, 1920], [1920, 1080], [1080, 1080]]) {
    const last = sceneTextLayout(scene, copy, "cinema", w, h).at(-1);
    assert(last.y + last.height < captionTop(scene, copy, w, h), `${w}x${h}`);
  }
});
