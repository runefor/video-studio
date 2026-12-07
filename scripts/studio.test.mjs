import assert from "node:assert/strict";
import {execFile, spawnSync} from "node:child_process";
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {formatCopyTable, parseCopyTable} from "../src/shared/copy-table.mjs";

const execute = promisify(execFile);
const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
async function workspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), "video studio test-"));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  return {cwd, run: (...args) => execute(process.execPath, [studio, ...args], {cwd})};
}

test("a draft keeps raw captions in the copy table and requires its keys to render", async t => {
  const {cwd, run} = await workspace(t);
  const caption = String.raw`새 메뉴 | A\B`;
  const privateText = /새 메뉴|둘째 장면/;
  const make = await run("make", `2초 세로 릴스 문구: ${caption}\n둘째 장면`, "--draft");
  const plan = JSON.parse(await readFile(join(cwd, "private/video-01/video.json"), "utf8"));
  assert.equal(plan.engine, "ffmpeg");
  assert.equal(plan.format, "portrait");
  assert.deepEqual(plan.scenes, [{title: "scene-1", frames: 30}, {title: "scene-2", frames: 30}]);
  assert.doesNotMatch(JSON.stringify(plan), privateText);
  const copyFile = join(cwd, "public/video-01/copy.md");
  const copy = parseCopyTable(await readFile(copyFile, "utf8"));
  assert.equal(copy["scene-1"], caption);
  copy["scene-2"] = String.raw`다음 | C:\studio\folder`;
  await writeFile(copyFile, formatCopyTable(copy));
  assert.deepEqual(parseCopyTable(await readFile(copyFile, "utf8")), copy);
  const list = await run("list");
  assert.match(list.stdout, /^prompt\s+video-01$/m);
  assert.doesNotMatch(make.stdout + make.stderr + list.stdout + list.stderr, privateText);
  delete copy["scene-1"];
  await writeFile(copyFile, formatCopyTable(copy));
  await assert.rejects(run("render", "video-01"), /Missing copy\.md key scene-1/);
});

test("existing files are preserved and concurrent auto IDs have separate plans and copy", async t => {
  const {cwd, run} = await workspace(t);
  const reserved = join(cwd, "public/video-01");
  await mkdir(reserved, {recursive: true});
  await writeFile(join(reserved, "copy.md"), "existing copy");
  await assert.rejects(run("make", "one", "--slug", "video-01", "--draft"), /already exist/);
  const titles = ["one", "two", "three"];
  await Promise.all(titles.map(title => run("make", title, "--draft")));
  const ids = (await readdir(join(cwd, "private"))).sort();
  assert.deepEqual(ids, ["video-02", "video-03", "video-04"]);
  const actualTitles = [];
  for (const id of ids) {
    const plan = JSON.parse(await readFile(join(cwd, "private", id, "video.json"), "utf8"));
    assert.equal(plan.slug, id);
    const copy = parseCopyTable(await readFile(join(cwd, "public", id, "copy.md"), "utf8"));
    actualTitles.push(copy[plan.scenes[0].title]);
  }
  assert.deepEqual(actualTitles.sort(), titles.sort());
  assert.equal(await readFile(join(reserved, "copy.md"), "utf8"), "existing copy");
});

test("invalid prompts and options produce no project", async t => {
  const {cwd, run} = await workspace(t);
  for (const args of [[""], ["여름", "--seconds", "0"], ["여름", "--engine", "unknown"], ["여름", "--slug", "../outside"]]) {
    await assert.rejects(run("make", ...args, "--draft"));
  }
  assert.equal((await run("list")).stdout.trim(), "");
  await assert.rejects(run("make", "여름", "--engine", "remotion", "--draft"), /Choose ffmpeg or hyperframes/);
  for (const root of await readdir(cwd)) assert.deepEqual(await readdir(join(cwd, root)), []);
});

const haveFFmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);
test("a one-second no-media brief renders the requested number of frames", {skip: !haveFFmpeg}, async t => {
  const {cwd, run} = await workspace(t);
  await run("make", "1초 정사각형 25fps 문구: 하나\n둘");
  const {stdout} = await execute("ffprobe", ["-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,nb_frames,avg_frame_rate", "-of", "json",
    join(cwd, "out/video-01/ffmpeg.mp4")]);
  assert.deepEqual(JSON.parse(stdout).streams[0],
    {codec_name: "h264", width: 1080, height: 1080, nb_frames: "25", avg_frame_rate: "25/1"});
});

test("older prompt plans still render without rewriting their saved engine", {skip: !haveFFmpeg}, async t => {
  const {cwd, run} = await workspace(t);
  await run("make", "1초 정사각형 문구: 예시", "--draft");
  const planFile = join(cwd, "private/video-01/video.json");
  const plan = JSON.parse(await readFile(planFile, "utf8"));
  delete plan.engine;
  await writeFile(planFile, JSON.stringify(plan));

  await run("preview", "video-01");
  assert.deepEqual(await readdir(join(cwd, "out/video-01")), ["ffmpeg-preview.mp4"]);
  plan.engine = "remotion";
  const previousPlan = JSON.stringify(plan);
  await writeFile(planFile, previousPlan);
  await assert.rejects(run("preview", "video-01", "--engine", "remotion"), /Choose ffmpeg or hyperframes/);
  await run("render", "video-01");
  assert.deepEqual((await readdir(join(cwd, "out/video-01"))).sort(), ["ffmpeg-preview.mp4", "ffmpeg.mp4"]);
  assert.equal(await readFile(planFile, "utf8"), previousPlan);
});
