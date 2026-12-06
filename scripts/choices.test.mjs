import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { choose, createChoices } from "./choices.mjs";

const hasFFmpeg = ["ffmpeg", "ffprobe"].every(cmd => spawnSync(cmd, ["-version"], {stdio: "ignore"}).status === 0);
function run(command, args) {
  const result = spawnSync(command, args, {encoding: "utf8"});
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test("compares real clips at identical frame/audio boundaries and binds selection to the reviewed project", {skip: !hasFFmpeg}, async t => {
  const before = process.cwd();
  const work = mkdtempSync(join(tmpdir(), "studio-choices-"));
  process.chdir(work);
  t.after(() => { process.chdir(before); rmSync(work, {recursive: true, force: true}); });
  const slug = "video-01";
  const source = join("public", slug);
  const dir = join("private", slug);
  mkdirSync(source, {recursive: true});
  mkdirSync(dir, {recursive: true});
  const file = join(dir, "video.json");
  const project = {slug, kind: "prompt", file};
  const plan = {slug, format: "square", style: "cinema", fps: 25, engine: "ffmpeg", music: "tone.wav", scenes: [
    {title: "first", video: "plates.mp4", frames: 45}, {title: "second", video: "plates.mp4", frames: 84},
  ]};
  const copyFile = join(source, "copy.md");
  const copy = "| key | text |\n| --- | --- |\n| first | 조명 |\n| second | 움직임 |\n";
  writeFileSync(file, JSON.stringify(plan));
  writeFileSync(copyFile, copy);
  run("ffmpeg", ["-v","error","-f","lavfi","-i","testsrc2=s=200x160:r=25:d=0.5","-c:v","libx264","-threads","1",join(source, "plates.mp4")]);
  run("ffmpeg", ["-v","error","-f","lavfi","-i","sine=duration=1:frequency=331",join(source, "tone.wav")]);
  const result = createChoices(project);
  assert.deepEqual(JSON.parse(readFileSync(file)), plan);
  assert.equal(result.seconds, 4);
  const html = readFileSync(result.page, "utf8");
  const manifestFile = join(dir, "choices.json");
  assert.doesNotMatch(html + readFileSync(manifestFile, "utf8"), /조명|움직임/);
  assert.ok(html.includes(result.id));
  for (const clip of [result.a, result.b]) {
    const info = JSON.parse(run("ffprobe", ["-v","error","-show_entries","stream=codec_name,width,height,avg_frame_rate,nb_frames","-of","json",clip]));
    assert.deepEqual(info.streams[0], {codec_name:"h264",width:360,height:360,avg_frame_rate:"25/1",nb_frames:"100"});
    assert.equal(info.streams[1].codec_name, "aac");
  }
  const digest = (clip, stream) => run("ffmpeg", ["-v","error","-i",clip,"-map",stream,"-f","md5","-"]);
  assert.notEqual(digest(result.a, "0:v"), digest(result.b, "0:v"));
  assert.equal(digest(result.a, "0:a"), digest(result.b, "0:a"));
  await assert.rejects(choose(project, "c"), /a 또는 b/);
  await assert.rejects(choose(project, "a", {id: "old-page"}), /이전 버전/);

  writeFileSync(file, JSON.stringify({...plan, style: "editorial"}));
  await assert.rejects(choose(project, "a"), /바뀌었/);
  writeFileSync(file, JSON.stringify(plan));
  writeFileSync(copyFile, copy.replace("조명", "수정"));
  await assert.rejects(choose(project, "a"), /바뀌었/);
  assert.deepEqual(JSON.parse(readFileSync(file)), plan);
  writeFileSync(copyFile, copy);
  const selected = await choose(project, "b", {id:result.id});
  assert.deepEqual(selected, {id:result.id, choice:"b"});
  const expected = {...plan, scenes: plan.scenes.map((s,i) => ({...s, technique:i === 0 ? "pan-right" : "pull-back"}))};
  assert.deepEqual(JSON.parse(readFileSync(file)), expected);
  const history = readFileSync(join(dir, "history.json"), "utf8");
  assert.deepEqual(await choose(project, "b"), selected);
  assert.equal(readFileSync(join(dir, "history.json"), "utf8"), history);
  writeFileSync(copyFile, copy.replace("조명", "수정"));
  await assert.rejects(choose(project, "b", {id: result.id}), /바뀌었/);
  assert.deepEqual(JSON.parse(readFileSync(file)), expected);
  assert.equal(readFileSync(join(dir, "history.json"), "utf8"), history);
  writeFileSync(copyFile, copy);
  const yesterday = new Date(Date.now() - 86400000);
  utimesSync(join(source, "plates.mp4"), yesterday, yesterday);
  await assert.rejects(choose(project, "a"), /바뀌었/);
  assert.deepEqual(JSON.parse(readFileSync(file)), expected);
  writeFileSync(join(source, "plates.mp4"), "이 파일은 영상이 아닙니다.");
  assert.throws(() => createChoices(project), /FFmpeg failed/);
  assert.deepEqual(readdirSync(join("out", slug, "choices")), [result.id]);
  assert.equal(JSON.parse(readFileSync(manifestFile)).id, result.id);
});
