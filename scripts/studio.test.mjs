import assert from "node:assert/strict";
import {execFile, spawnSync} from "node:child_process";
import {mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from "node:fs/promises";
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
  assert.equal(plan.schemaVersion, 1);
  assert.deepEqual(plan.scenes, [
    {title: "scene-1", frames: 30, id: "scene-1", kind: "card"},
    {title: "scene-2", frames: 30, id: "scene-2", kind: "card"},
  ]);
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
  delete plan.schemaVersion;
  delete plan.seed;
  plan.scenes = plan.scenes.map(({title, frames}) => ({title, frames}));
  delete plan.engine;
  await writeFile(planFile, JSON.stringify(plan));

  await run("preview", "video-01");
  assert.deepEqual(await readdir(join(cwd, "out/video-01")), ["ffmpeg-preview.mp4", "ffmpeg-preview.record.json"]);
  plan.engine = "remotion";
  const previousPlan = JSON.stringify(plan);
  await writeFile(planFile, previousPlan);
  await assert.rejects(run("preview", "video-01", "--engine", "remotion"), /Choose ffmpeg or hyperframes/);
  await run("render", "video-01");
  assert.deepEqual((await readdir(join(cwd, "out/video-01"))).sort(), ["ffmpeg-preview.mp4", "ffmpeg-preview.record.json", "ffmpeg.mp4", "ffmpeg.record.json"]);
  assert.equal(await readFile(planFile, "utf8"), previousPlan);

  async function decodedFrames() {
    const {stdout} = await execute("ffmpeg", ["-v", "error", "-i", join(cwd, "out/video-01/ffmpeg.mp4"), "-f", "framemd5", "-"]);
    return stdout;
  }
  const legacyFrames = await decodedFrames();
  await run("migrate", "video-01");
  await run("render", "video-01");
  assert.equal(await decodedFrames(), legacyFrames);
});

async function draft(t) {
  const {cwd, run} = await workspace(t);
  const slug = "video-01";
  await run("make", "1초 정사각형 문구: 예시", "--draft");
  const file = join(cwd, "private", slug, "video.json");
  const plan = JSON.parse(await readFile(file, "utf8"));
  return {cwd, run, slug, file, plan, save: (value = plan) => writeFile(file, JSON.stringify(value))};
}

const adjustment = effect => ({id: "grade", kind: "adjustment", effects: [{
  id: "red-tint", kind: "tint", startFrame: 1, endFrame: 3, parameters: {color: "#ff0000", opacity: 1}, ...effect,
}]});

const failsWith = code => error => JSON.parse(error.stderr).code === code;

test("explicit migration assigns stable ids and can undo a legacy plan", async t => {
  const {run, slug, file, plan, save} = await draft(t);
  const legacyScene = {title: plan.scenes[0].title, frames: 25, technique: "push-in"};
  const legacy = {slug, engine: "remotion", format: "square", style: "cinema", fps: 25, scenes: [legacyScene]};
  await save(legacy);

  await run("migrate", slug);
  const migrated = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(migrated, {
    ...legacy, engine: "ffmpeg", schemaVersion: 1, seed: 0,
    scenes: [{...legacyScene, id: "scene-1", kind: "card"}],
  });
  await run("migrate", slug);
  await run("undo", slug);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), legacy);
});

test("registry discovery lists executable techniques and filters by engine", async t => {
  const {run} = await workspace(t);
  const all = JSON.parse((await run("techniques")).stdout);
  const hyperframes = JSON.parse((await run("techniques", "--engine", "hyperframes")).stdout);
  assert.deepEqual(all.find(entry => entry.id === "tint" && entry.kind === "effect")?.engines, ["ffmpeg"]);
  assert.ok(hyperframes.some(entry => entry.id === "push-in"));
  assert.ok(hyperframes.every(entry => entry.engines.includes("hyperframes")));
  assert.ok(all.every(entry => entry.id !== "match-cut"));
});

test("preflight rejects invalid versions, scene ids, frame windows and effect parameters", async t => {
  const {run, slug, plan, save} = await draft(t);
  const scene = plan.scenes[0];
  const withEffect = effect => ({...plan, scenes: [{...scene, layers: [adjustment(effect)]}]});
  const cases = [
    [{...plan, schemaVersion: 99}, "UNSUPPORTED_SCHEMA"],
    [{...plan, scenes: [scene, scene]}, "DUPLICATE_ID"],
    [withEffect({kind: "missing-effect"}), "UNKNOWN_EFFECT"],
    [withEffect({endFrame: scene.frames + 1}), "INVALID_TIMING"],
    [withEffect({startFrame: null}), "INVALID_TIMING"],
    [withEffect({parameters: {color: "#ff0000", opacity: 2}}), "INVALID_PARAMETER"],
    [withEffect({parameters: {color: "#ff0000", opacity: 1, strength: 1}}), "INVALID_PLAN"],
  ];
  for (const [invalid, code] of cases) {
    await save(invalid);
    await assert.rejects(run("preflight", slug, "--json"), failsWith(code));
  }
});

test("preflight rejects traversals in model paths and linked local media", async t => {
  const {cwd, run, slug, plan, save} = await draft(t);
  const scene = plan.scenes[0];
  scene.layers = [{id: "model-main", kind: "model", asset: "../model.glb"}];
  await save();
  await assert.rejects(run("preflight", slug, "--json"), failsWith("INVALID_ASSET_PATH"));

  const directory = join(cwd, "elsewhere");
  await mkdir(directory);
  await writeFile(join(directory, "still.ppm"), "P3\n1 1\n255\n0 0 0\n");
  await symlink(directory, join(cwd, "public", slug, "linked"), process.platform === "win32" ? "junction" : "dir");
  delete scene.layers;
  Object.assign(scene, {kind: "image", image: "linked/still.ppm"});
  await save();
  await assert.rejects(run("preflight", slug, "--json"), failsWith("INVALID_ASSET_PATH"));
});

test("unsupported effect, geometry and delivery profiles fail before capture", async t => {
  const {cwd, run, slug, plan, save} = await draft(t);
  const scene = plan.scenes[0];
  scene.layers = [adjustment()];
  await save();
  await assert.rejects(run("preflight", slug, "--engine", "hyperframes", "--json"), error => {
    const report = JSON.parse(error.stderr);
    return report.code === "UNSUPPORTED_EFFECT" && report.eligible.join() === "ffmpeg";
  });
  await assert.rejects(run("render", slug, "--engine", "hyperframes"), /UNSUPPORTED_EFFECT/);
  scene.layers = [{id: "model-main", kind: "model", asset: "models/main.glb", features: ["skinning"], passes: ["depth"]}];
  await save();
  await assert.rejects(run("render", slug), /UNSUPPORTED_GEOMETRY/);
  delete scene.layers;
  const requests = [
    {kind: "png-sequence"},
    {kind: "studio-mp4", alphaMode: "premultiplied"},
    {kind: "studio-mp4", color: {transfer: "smpte2084"}},
    {kind: "studio-mp4", audio: "aac"},
  ];
  for (const output of requests) {
    plan.requirements = {output};
    await save();
    await assert.rejects(run("preflight", slug, "--json"), failsWith("UNSUPPORTED_PROFILE"));
  }
  await assert.rejects(readdir(join(cwd, "out")), {code: "ENOENT"});
});

test("FFmpeg applies a tint exactly within the requested scene-local frame window", {skip: !haveFFmpeg}, async t => {
  const {cwd, run, slug, plan, save} = await draft(t);
  const scene = plan.scenes[0];
  const pic = "still.ppm";
  await writeFile(join(cwd, "public", slug, pic), "P3\n1 1\n255\n0 0 255\n");
  plan.engine = "hyperframes";
  plan.requirements = {output: {kind: "studio-mp4", pixelFormat: "yuv420p", audio: "none"}};
  Object.assign(scene, {frames: 4, kind: "image", image: pic, layers: [adjustment()]});
  delete scene.title;
  await save();
  const report = JSON.parse((await run("preflight", slug, "--engine", "ffmpeg", "--json")).stdout);
  assert.equal(report.backend, "ffmpeg-filtergraph");
  assert.equal(report.profile.alphaMode, "opaque");
  assert.ok(report.tools.ffmpeg);
  await run("render", slug, "--engine", "ffmpeg");
  const {stdout} = await execute("ffmpeg", ["-v", "error", "-i", join(cwd, "out", slug, "ffmpeg.mp4"),
    "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], {encoding: "buffer"});
  assert.equal(stdout.length, 12);
  assert.deepEqual([0, 3, 6, 9].map(i => stdout[i] > stdout[i + 2] ? "red" : "blue"), ["blue", "red", "red", "blue"]);
});

test("a requested version mismatch also blocks render before publication", {skip: !haveFFmpeg}, async t => {
  const {cwd, run, slug, plan, save} = await draft(t);
  plan.requirements = {tools: {ffmpeg: "0.0.0"}};
  await save();
  await assert.rejects(run("preflight", slug, "--json"), failsWith("TOOL_VERSION_MISMATCH"));
  await assert.rejects(run("render", slug), /TOOL_VERSION_MISMATCH/);
  await assert.rejects(readdir(join(cwd, "out")), {code: "ENOENT"});
});
