import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp, readFile, rm} from "node:fs/promises";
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
});
