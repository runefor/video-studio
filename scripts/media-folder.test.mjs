import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join} from "node:path";
import test from "node:test";
import {scanMediaFolder, stageMedia} from "./media-folder.mjs";

const available = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);
function ffmpeg(args) {
  const result = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-filter_threads", "1", ...args], {encoding: "utf8"});
  assert.equal(result.status, 0, result.stderr);
}

test("scan and stage mixed local media without changing originals", {skip: !available}, t => {
  const dir = mkdtempSync(join(tmpdir(), "media-scan-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const source = join(dir, "originals"), nested = join(source, "nested"), dest = join(dir, "stage");
  mkdirSync(nested, {recursive: true});
  const shot = "02 장면's [one] %d.png", path = name => join(source, name);
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=96x64", "-frames:v", "1", "-threads", "1", "-update", "1", path(shot)]);
  copyFileSync(path(shot), join(nested, "duplicate.png"));
  ffmpeg(["-f", "image2", "-pattern_type", "none", "-i", path(shot), "-vf", "eq=brightness=0.035", "-frames:v", "1", "-threads", "1", path("03-lighter.png")]);
  for (const [name, color] of [["04-catalogo.png", "red"], ["05-logo-final.png", "blue"]]) {
    ffmpeg(["-f", "lavfi", "-i", "color=" + color + ":s=96x64", "-frames:v", "1", "-threads", "1", path(name)]);
  }
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=96x64:rate=10", "-t", "1", "-c:v", "libx264", "-threads", "1", join(dir, "base.mp4")]);
  const rotation = spawnSync("ffmpeg", ["-hide_banner", "-h", "full"], {encoding: "utf8", maxBuffer: 4 * 1024 * 1024}).stdout.includes("-display_rotation");
  ffmpeg([...(rotation ? ["-display_rotation:v", "90"] : []), "-i", join(dir, "base.mp4"), "-c", "copy",
    ...(!rotation ? ["-metadata:s:v:0", "rotate=90"] : []), path("06-clip.mov")]);
  writeFileSync(path("bad.jpg"), "corrupted");
  writeFileSync(path("notes.txt"), "unrelated");
  symlinkSync(source, path("loop"), process.platform === "win32" ? "junction" : "dir");

  const {assets, notes} = scanMediaFolder(source);
  assert.deepEqual(assets.map(a => basename(a.source)), [shot, "03-lighter.png", "04-catalogo.png", "05-logo-final.png", "06-clip.mov"]);
  assert.deepEqual(assets.map(a => a.role), [undefined, undefined, undefined, "logo", undefined]);
  assert.deepEqual(assets.map(a => a.similarTo), [undefined, assets[0].file, undefined, undefined, undefined]);
  assert.deepEqual([assets[4].kind, assets[4].width, assets[4].height, assets[4].seconds], ["video", 64, 96, 1]);
  assert.equal(assets[0].source, path(shot));
  assert.deepEqual([assets[0].kind, assets[0].width, assets[0].height], ["image", 96, 64]);
  for (const name of ["duplicate.png", "bad.jpg", "notes.txt", "loop"]) assert.ok(notes.some(note => note.includes(name)));
  const before = assets.map(a => readFileSync(a.source));
  stageMedia(assets, dest);
  assert.deepEqual(readdirSync(join(dest, "media")).sort(), ["asset-001.png", "asset-002.png", "asset-003.png", "asset-004.png", "asset-005.mov"]);
  assets.forEach((a, i) => {
    assert.deepEqual(readFileSync(a.source), before[i]);
    assert.deepEqual(readFileSync(join(dest, a.file)), before[i]);
  });
  assert.throws(() => stageMedia(assets, dest), {code: "EEXIST"});
  assert.throws(() => stageMedia([{source: path(shot), file: "../originals/replaced.png"}], dest));
  assert.deepEqual(scanMediaFolder(source), {assets, notes});
});

test("an empty source is safe and a missing source has an actionable error", t => {
  const root = mkdtempSync(join(tmpdir(), "media-empty-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  assert.deepEqual(scanMediaFolder(root), {assets: [], notes: []});
  assert.throws(() => scanMediaFolder(join(root, "missing")), /미디어 폴더/);
});
