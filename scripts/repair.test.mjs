import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { narrationFingerprint } from "../src/prompt/plan.mjs";
import { formatCopyTable } from "../src/shared/copy-table.mjs";
import { undoPlan } from "./history.mjs";
import { reviewMobile } from "./mobile-review.mjs";
import { repairProject } from "./repair.mjs";

function makeTempProject(t, {plan, copy}) {
  const cwd = mkdtempSync(join(tmpdir(), "studio-repair-"));
  const previous = process.cwd();
  process.chdir(cwd);
  t.after(() => {
    process.chdir(previous);
    rmSync(cwd, {recursive: true, force: true});
  });
  const slug = plan.slug;
  mkdirSync(join(cwd, "private", slug), {recursive: true});
  mkdirSync(join(cwd, "public", slug), {recursive: true});
  const file = join(cwd, "private", slug, "video.json");
  writeFileSync(file, JSON.stringify(plan, null, 2) + "\n");
  writeFileSync(join(cwd, "public", slug, "copy.md"), formatCopyTable(copy));
  return {cwd, file, project: {kind: "prompt", slug, file}};
}

test("review flags static slideshow sequences and repair resolves reading-speed and motion warnings reversibly", t => {
  const plan = {
    schemaVersion: 1, seed: 0, slug: "video-01", engine: "ffmpeg", format: "landscape", style: "cinema", fps: 25,
    scenes: [
      {id: "scene-1", kind: "card", frames: 20, title: "s1"},
      {id: "scene-2", kind: "card", frames: 60, title: "s2"},
      {id: "scene-3", kind: "card", frames: 60, title: "s3"},
    ],
  };
  const copy = {
    s1: "새로운 계절을 여는 첫 번째 이야기",
    s2: "두 번째",
    s3: "세 번째",
  };
  const {file, project} = makeTempProject(t, {plan, copy});

  const before = reviewMobile({plan, copy, assetsDir: join("public", plan.slug)});
  const codes = new Set(before.issues.map(issue => issue.code));
  assert.ok(codes.has("reading-speed"));
  assert.ok(codes.has("static-sequence"));
  assert.ok(before.actions.some(a => a.code === "extend-scene" && a.scene === 1 && a.safeToAutoRun));
  assert.ok(before.actions.some(a => a.code === "apply-camera" && a.scene === 3 && a.technique === "cinematic-drift"));

  const dry = repairProject(project, {dryRun: true});
  assert.equal(dry.changed, false);
  assert.equal(dry.applied.length, 2);
  assert.equal(dry.afterIssueCount, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), plan);

  const applied = repairProject(project);
  assert.equal(applied.changed, true);
  assert.equal(applied.afterIssueCount, 0);
  const updated = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(updated.scenes[0].frames > plan.scenes[0].frames);
  assert.equal(updated.scenes[2].technique, "cinematic-drift");

  undoPlan(project);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), plan);
});

test("repair keeps scene lengths when a recorded voiceover carries hand-timed captions", t => {
  const copy = {s1: "새로운 계절을 여는 첫 번째 이야기", s2: "두 번째"};
  const plan = {
    schemaVersion: 1, seed: 0, slug: "video-03", engine: "ffmpeg", format: "landscape", style: "cinema", fps: 25,
    voiceover: "voice.wav",
    scenes: [
      {id: "scene-1", kind: "card", frames: 20, title: "s1"},
      {id: "scene-2", kind: "card", frames: 60, title: "s2", captions: [{key: "s2", startFrame: 5, endFrame: 30}]},
    ],
  };
  const {file, project} = makeTempProject(t, {plan, copy});
  writeFileSync(join("public", plan.slug, "voice.wav"), Buffer.alloc(64));

  const result = repairProject(project);
  assert.deepEqual(result.applied, []);
  const [blocked] = result.skipped.filter(action => action.code === "extend-scene");
  assert.equal(blocked.scene, 1);
  assert.match(blocked.reason, /voiceover/);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), plan);
});

test("repair never alters copy.md on wrapping warnings and preserves narrationSync locks", t => {
  const copy = {
    s1: "제품 출시를 기다리는 분들과 함께한 지난 일 년의 깊은 이야기를 시작합니다",
    s2: "두 번째",
    s3: "세 번째",
  };
  const plan = {
    schemaVersion: 1, seed: 0, slug: "video-02", engine: "ffmpeg", format: "landscape", style: "cinema", fps: 25,
    voiceover: "voice.wav",
    scenes: [
      {id: "scene-1", kind: "card", frames: 20, title: "s1", captions: [{key: "s1", startFrame: 2, endFrame: 18}]},
      {id: "scene-2", kind: "card", frames: 60, title: "s2"},
      {id: "scene-3", kind: "card", frames: 60, title: "s3"},
    ],
  };
  plan.narrationSync = narrationFingerprint(plan, copy);
  const {file, project} = makeTempProject(t, {plan, copy});
  const copyFile = join("public", plan.slug, "copy.md");
  const originalCopy = readFileSync(copyFile, "utf8");
  writeFileSync(join("public", plan.slug, "voice.wav"), Buffer.alloc(64));

  const result = repairProject(project);
  assert.equal(result.applied.length, 1);
  assert.equal(result.applied[0].code, "apply-camera");
  assert.ok(result.skipped.some(a => a.code === "extend-scene" && !a.safeToAutoRun));
  assert.ok(result.skipped.some(a => a.code === "edit-copy" && !a.safeToAutoRun));
  const updated = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(updated.scenes[0].frames, 20);
  assert.equal(updated.scenes[2].technique, "cinematic-drift");
  assert.equal(readFileSync(copyFile, "utf8"), originalCopy);
});

test("repair extends a video scene only as far as its clip plays without looping", {
  skip: spawnSync("ffmpeg", ["-version"]).status !== 0,
}, t => {
  const copy = {s1: "새로운 계절을 여는 첫 번째 이야기"};
  const plan = {
    schemaVersion: 1, seed: 0, slug: "video-04", engine: "ffmpeg", format: "landscape", style: "cinema", fps: 25,
    scenes: [{id: "scene-1", kind: "video", video: "short.mp4", frames: 20, title: "s1"}],
  };
  const {project, file} = makeTempProject(t, {plan, copy});
  for (const [name, seconds] of [["short", 1], ["long", 20]]) {
    assert.equal(spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc2=size=64x64:rate=25:duration=${seconds}`,
      join("public", plan.slug, `${name}.mp4`)]).status, 0);
  }
  const extension = ({applied, skipped}) => [applied, skipped].map(list => list.filter(action => action.code === "extend-scene"));
  const [applied, [blocked]] = extension(repairProject(project, {dryRun: true}));
  assert.deepEqual(applied, []);
  assert.match(blocked.reason, /배경 영상이 1\.0초.*반복/);
  plan.scenes[0].video = "long.mp4";
  writeFileSync(file, JSON.stringify(plan));
  assert.equal(extension(repairProject(project, {dryRun: true}))[0].length, 1);
});
