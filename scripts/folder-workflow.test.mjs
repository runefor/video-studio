import assert from "node:assert/strict";
import {execFile, spawnSync} from "node:child_process";
import {access, mkdir, mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {promisify} from "node:util";

const execute = promisify(execFile);
const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
const toolsAvailable = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);

test("folder brief produces two choices, selected full movie, revision and mobile review through the CLI", {skip: !toolsAvailable}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), "studio-folder-"));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const folder = join(cwd, "제품 사진");
  await mkdir(folder);
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x160", "-frames:v", "1", join(folder, "상품.jpg")]);
  const run = (...args) => execute(process.execPath, [studio, ...args], {cwd, timeout: 45_000});
  const read = async file => JSON.parse(await readFile(join(cwd, file), "utf8"));
  const slug = "video-01";
  const planFile = "private/video-01/video.json";
  await run("make", "1초 세로 제품 소개. 문구: 새 잔", "--fps", "25", "--media", folder);
  const {id} = await read("private/video-01/choices.json");
  for (const file of ["a.mp4", "b.mp4", "index.html"]) await access(join(cwd, "out", slug, "choices", id, file));
  // Comparing only produces samples. The first full render is made on selection.
  const movie = join("out", slug, "ffmpeg.mp4");
  await assert.rejects(access(join(cwd, movie)), {code: "ENOENT"});
  await run("choose", slug, "B", "--id", id);
  const chosen = await read(planFile);
  assert.equal(chosen.template, "product");
  assert.equal(chosen.scenes[0].technique, "pan-right");
  const report = await read("out/video-01/ffmpeg-review.json");
  assert.equal(report.duration, 1);
  assert.ok(Array.isArray(report.issues));
  const {stdout} = await execute("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,nb_frames", "-of", "json", movie], {cwd});
  assert.deepEqual(JSON.parse(stdout).streams[0], {width: 1080, height: 1920, nb_frames: "25"});
  const rendered = await readFile(join(cwd, movie));
  await run("edit", slug, "1", "--add-seconds", "1", "--no-compare");
  const edited = await read(planFile);
  assert.equal(edited.scenes[0].frames, chosen.scenes[0].frames + 25);
  await assert.rejects(run("choose", slug, "A", "--id", id), /바뀌었/);
  assert.deepEqual(await read(planFile), edited);
  assert.deepEqual(await readFile(join(cwd, movie)), rendered);
  // A requested technique is kept: no A/B step may replace it.
  await assert.rejects(run("make", "문구: 새 잔", "--technique", "locked", "--choices"), /--choices/);
  await run("make", "1초 세로 제품 소개. 문구: 새 잔", "--slug", "video-02", "--fps", "25", "--media", folder, "--technique", "locked");
  assert.deepEqual((await read("private/video-02/video.json")).scenes.map(scene => scene.technique), ["locked"]);
  await access(join(cwd, "out/video-02/ffmpeg.mp4"));
  await run("undo", slug);
  assert.deepEqual(await read(planFile), chosen);
});
