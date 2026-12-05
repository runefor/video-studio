import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProject, readJSON, setSceneTechnique } from "./projects.mjs";
import { editScene, undoPlan, updatePlan } from "./history.mjs";

function fixture(t) {
  const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), "studio-history-"));
  process.chdir(dir);
  t.after(() => { process.chdir(cwd); rmSync(dir, {recursive: true, force: true}); });
  return createProject({format: "landscape", style: "cinema", fps: 25,
    scenes: [{title: "첫 장면", frames: 10}, {title: "마지막 장면", frames: 15}]}, "ffmpeg", "video-01");
}

test("timing, style and camera edits undo in order, skipping no-ops and invalid edits", t => {
  const project = fixture(t), original = readJSON(project.file);
  const copyFile = "public/video-01/copy.md", copy = readFileSync(copyFile, "utf8");
  updatePlan(project, p => ({...p, style: "bold"}));
  const first = editScene(project, 2, {addSeconds: ".4", compare: false}).plan;
  assert.equal(first.scenes[1].frames, 25);
  setSceneTechnique(project, 2, "pull-back");
  setSceneTechnique(project, 2, "pull-back");
  assert.throws(() => editScene(project, 2, {addSeconds: -4, compare: false}), /프레임/);
  assert.throws(() => updatePlan(project, p => ({...p, music: "missing.mp3"})), /Missing media/);
  assert.deepEqual(undoPlan(project), first);
  assert.equal(undoPlan(project).style, "bold");
  assert.deepEqual(undoPlan(project), original);
  assert.throws(() => undoPlan(project), /내역/);
  assert.equal(readFileSync(copyFile, "utf8"), copy);
});

test("active writers are excluded and external edits survive undo", t => {
  const project = fixture(t);
  updatePlan(project, p => {
    assert.throws(() => updatePlan(project, q => q), /다른 수정/);
    return {...p, style: "bold"};
  });
  const manual = {...readJSON(project.file), format: "square"};
  writeFileSync(project.file, JSON.stringify(manual));
  assert.throws(() => undoPlan(project), /직접 변경/);
  assert.deepEqual(readJSON(project.file), manual);
  const lock = project.file + ".lock";
  mkdirSync(lock);
  writeFileSync(join(lock, "2147483647-dead"), "");
  const next = updatePlan(project, p => ({...p, format: "portrait"}));
  assert.equal(next.format, "portrait");
  assert.deepEqual(undoPlan(project), manual);
});

test("a failed preview keeps the current revision and partially saved journals recover", t => {
  const project = fixture(t), original = readJSON(project.file);
  const first = updatePlan(project, p => ({...p, style: "bold"}));
  const historyFile = "private/video-01/history.json";
  const history = readJSON(historyFile);
  const font = process.env.VIDEO_STUDIO_FONT;
  try {
    process.env.VIDEO_STUDIO_FONT = "missing-test-font.ttf";
    assert.throws(() => editScene(project, 1, {seconds: 2}), /ENOENT/);
  } finally {
    if (font === undefined) delete process.env.VIDEO_STUDIO_FONT;
    else process.env.VIDEO_STUDIO_FONT = font;
  }
  assert.deepEqual(readJSON(project.file), first);
  assert.deepEqual(readJSON(historyFile), history);
  writeFileSync(historyFile, JSON.stringify([...history, {before: first, after: "unpublished"}]));
  assert.deepEqual(undoPlan(project), original);
});

const ffmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);
test("scene comparisons contain the selected clip at both timings and omit full-film audio", {skip: !ffmpeg}, t => {
  const project = fixture(t);
  writeFileSync("public/video-01/narration.wav", "deliberately not decodable as audio");
  updatePlan(project, p => ({...p, voiceover: "narration.wav"}));
  const result = editScene(project, 2, {seconds: 1, technique: "push-in"});
  for (const [file, expected] of [[result.before, "15"], [result.after, "25"]]) {
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,nb_frames", "-of", "json", file], {encoding: "utf8"});
    assert.equal(probe.status, 0);
    assert.deepEqual(JSON.parse(probe.stdout).streams, [{codec_type: "video", nb_frames: expected}]);
  }
  assert.match(readFileSync(result.page, "utf8"), /무음/);
  assert.equal(undoPlan(project).scenes[1].frames, 15);
  assert.ok(existsSync(result.page));
});
