import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import test from "node:test";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("./studio.mjs", import.meta.url));

test("a project can discover references offline and change just the selected scene", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "guide-cli-"));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const run = (...args) => exec(process.execPath, [cli, ...args], {cwd});
  await run("make", "문구: 카페의 첫 잔. 둘째 잔.", "--technique", "locked", "--draft");
  const planFile = join(cwd, "private/video-01/video.json");
  const before = JSON.parse(await readFile(planFile, "utf8"));
  assert.deepEqual(before.scenes.map(scene => scene.technique), ["locked", "locked"]);
  const {stdout} = await run("guide", "--project", "video-01", "--offline", "--no-clips", "--json");
  const {path, keyword, references, recommended} = JSON.parse(stdout);
  assert.equal(keyword, "teacup");
  assert.ok(recommended.length && references.curated.length && references.searches.length);
  assert.deepEqual(recommended.filter(item => item.applicable).map(item => [item.category, item.engines]),
    recommended.filter(item => item.applicable).map(() => ["camera", ["ffmpeg", "hyperframes"]]));
  const html = await readFile(path, "utf8");
  for (const text of ["Background color tint", "조명·색", "3D 모델", "apply &lt;slug&gt; &lt;장면 번호&gt; tint --param color=#ec9a48"]) {
    assert.ok(html.includes(text), text);
  }
  assert.ok((await readFile(path, "utf8")).includes("Pinterest"));
  await run("apply", "video-01", "2", "push-in");
  const after = JSON.parse(await readFile(planFile, "utf8"));
  const expected = JSON.parse(JSON.stringify(before));
  expected.scenes[1].technique = "push-in";
  assert.deepEqual(after, expected);
  await assert.rejects(run("apply", "video-01", "2", "j-cut"));
  await assert.rejects(run("apply", "video-01", "3", "locked"));
  assert.deepEqual(JSON.parse(await readFile(planFile, "utf8")), expected);
  await run("apply", "video-01", "2", "default");
  delete expected.scenes[1].technique;
  assert.deepEqual(JSON.parse(await readFile(planFile, "utf8")), expected);

  await run("apply", "video-01", "2", "tint", "--param", "opacity=0.3", "--from", "0.2", "--to", "0.6");
  const tinted = JSON.parse(await readFile(planFile, "utf8"));
  assert.deepEqual(tinted.scenes[1].layers[0].effects, [{id: "scene-2-fx-tint", kind: "tint", startFrame: 6, endFrame: 18,
    parameters: {color: "#ec9a48", opacity: 0.3}}]);
  await assert.rejects(run("apply", "video-01", "2", "tint", "--param", "strength=1"), /color=#rrggbb opacity=0~1/);
  await run("undo", "video-01");
  assert.deepEqual(JSON.parse(await readFile(planFile, "utf8")), expected);
  await writeFile(planFile, JSON.stringify({...expected, engine: "hyperframes"}));
  await assert.rejects(run("apply", "video-01", "2", "tint"), /UNSUPPORTED_EFFECT.*"engine": "ffmpeg"/);
});
