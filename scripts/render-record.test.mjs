import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {once} from "node:events";
import {appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {checkLoudness, recordSchema} from "./render-record.mjs";
import {deriveCues} from "./sound.mjs";

const studio = fileURLToPath(new URL("./studio.mjs", import.meta.url));
const haveFFmpeg = ["ffmpeg", "ffprobe"].every(bin => spawnSync(bin, ["-version"], {stdio: "ignore"}).status === 0);

test("cues follow the plan's frame clock, one per frame by priority, deterministically", () => {
  const plan = {fps: 25, logo: "logo.png", scenes: [
    {id: "open", frames: 25, layers: [{id: "set", kind: "model", preset: "product-reveal"}]},
    {id: "title", frames: 30, title: "t", technique: "push-in"},
    {id: "talk", frames: 31, captions: [{key: "c1", startFrame: 7, endFrame: 20}, {key: "c2", startFrame: 0, endFrame: 5}]},
    {id: "end", frames: 20, title: "e"},
  ]};
  const cues = deriveCues(plan);
  assert.deepEqual(cues, [
    {t: 0, frame: 0, type: "movement", desc: "open camera move"},
    {t: 1, frame: 25, type: "scene_cut", desc: "cut to title"},
    {t: 2.2, frame: 55, type: "scene_cut", desc: "cut to talk"},
    {t: 62 / 25, frame: 62, type: "appear", desc: "talk caption 1"},
    {t: 86 / 25, frame: 86, type: "reveal", desc: "end closing logo"},
  ]);
  for (const cue of cues) assert.equal(cue.t, cue.frame / plan.fps);
  assert.equal(JSON.stringify(deriveCues(structuredClone(plan))), JSON.stringify(cues));
  // Rack focus moves only the focus plane, and a locked shot does not move.
  assert.deepEqual(deriveCues({fps: 30, scenes: [
    {id: "a", frames: 10, layers: [{id: "m", kind: "model", preset: "product-reveal", camera: {track: "rack-focus"}}]},
    {id: "b", frames: 10, title: "b", technique: "locked"},
  ]}), [{t: 1 / 3, frame: 10, type: "scene_cut", desc: "cut to b"}]);
});

test("loudness gate: about -16 LUFS and true peak below -4 dBFS in stereo and mono", () => {
  const mix = (integrated, truePeak, monoPeak = truePeak) => ({integrated, truePeak, mono: {integrated, truePeak: monoPeak}});
  checkLoudness(mix(-16.4, -5.3));
  for (const bad of [mix(-12, -5), mix(-16, -3.5), mix(-16, -5, -3.9), mix(null, -5)]) {
    assert.throws(() => checkLoudness(bad), {code: "LOUDNESS_TARGET_MISSED"});
  }
});

test("render writes a portable record that verify accepts and that detects stale inputs, tampering and tool changes", {skip: !haveFFmpeg}, t => {
  const cwd = mkdtempSync(join(tmpdir(), "video studio record-"));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const run = (...args) => spawnSync(process.execPath, [studio, ...args], {cwd, encoding: "utf8"});
  assert.equal(run("make", "문구: 기록 검증", "--slug", "rec-01", "--seconds", "1", "--fps", "25", "--format", "square", "--draft").status, 0);
  const render = run("render", "rec-01");
  assert.equal(render.status, 0, render.stderr);
  const recordPath = join(cwd, "out/rec-01/ffmpeg.record.json");
  const text = readFileSync(recordPath, "utf8");
  const record = JSON.parse(text);
  assert.equal(record.schema, recordSchema);
  assert.deepEqual(record.inputs.map(input => input.path), ["private/rec-01/video.json", "public/rec-01/copy.md"]);
  assert.deepEqual(record.command, ["studio", "render", "rec-01", "--engine", "ffmpeg"]);
  assert.equal(record.output.path, "out/rec-01/ffmpeg.mp4");
  assert.deepEqual(record.output.video, {codec: "h264", width: 1080, height: 1080, fps: "25/1", frames: 25});
  assert.equal(record.tools.node, process.version);
  assert.ok(record.tools.ffmpeg && record.tools.ffprobe);
  assert.ok(!text.includes(JSON.stringify(cwd).slice(1, -1)) && !text.includes(cwd), "no absolute paths");

  const verify = () => {
    const result = run("verify", "rec-01", "--json");
    const [entry] = JSON.parse(result.stdout);
    return {exit: result.status, status: entry.status, codes: entry.errors.map(error => error.code), errors: entry.errors};
  };
  assert.deepEqual(verify(), {exit: 0, status: "verified", codes: [], errors: []});

  // A mistyped option must not cost the finished render its record.
  assert.notEqual(run("render", "rec-01", "--help").status, 0);
  assert.equal(readFileSync(recordPath, "utf8"), text);

  const copy = join(cwd, "public/rec-01/copy.md");
  const original = readFileSync(copy);
  writeFileSync(copy, original.toString().replace("기록 검증", "바뀐 문구"));
  const stale = verify();
  assert.deepEqual([stale.exit, stale.status, stale.codes], [1, "rejected", ["STALE_INPUT"]]);
  assert.deepEqual(stale.errors[0].paths, ["public/rec-01/copy.md"]);
  writeFileSync(copy, original);

  const movie = join(cwd, "out/rec-01/ffmpeg.mp4");
  const bytes = readFileSync(movie);
  appendFileSync(movie, "x");
  assert.deepEqual(verify().codes, ["OUTPUT_CHANGED"]);
  writeFileSync(movie, bytes);

  writeFileSync(recordPath, JSON.stringify({...record, tools: {...record.tools, ffmpeg: "0.0-other"}}));
  const tools = verify();
  assert.deepEqual(tools.codes, ["TOOL_MISMATCH"]);
  assert.deepEqual(tools.errors[0].tools, [{tool: "ffmpeg", recorded: "0.0-other", actual: record.tools.ffmpeg}]);
  writeFileSync(recordPath, text);
  assert.equal(verify().status, "verified");

  rmSync(recordPath);
  assert.deepEqual(verify().codes, ["MISSING_RECORD"]);
});

test("a file saved while the render runs leaves the output stale, not verified", {skip: !haveFFmpeg}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "video studio record-"));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const run = (...args) => spawnSync(process.execPath, [studio, ...args], {cwd, encoding: "utf8"});
  assert.equal(run("make", "문구: 이전 문구", "--slug", "rec-02", "--seconds", "4", "--fps", "25", "--draft").status, 0);
  const copy = join(cwd, "public/rec-02/copy.md");
  const render = spawn(process.execPath, [studio, "render", "rec-02"], {cwd, stdio: "ignore"});
  const done = once(render, "exit");
  const out = join(cwd, "out/rec-02");
  // The renderer's scratch folder appears after the inputs are read and hashed.
  while (render.exitCode === null && !(existsSync(out) && readdirSync(out).some(name => name.startsWith(".render-")))) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  writeFileSync(copy, readFileSync(copy, "utf8").replace("이전 문구", "새 문구"));
  assert.equal((await done)[0], 0);
  const [entry] = JSON.parse(run("verify", "rec-02", "--json").stdout);
  assert.deepEqual([entry.status, entry.errors[0].code, entry.errors[0].paths], ["rejected", "STALE_INPUT", ["public/rec-02/copy.md"]]);
});
