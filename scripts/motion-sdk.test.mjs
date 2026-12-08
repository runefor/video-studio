import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

test("Motion SDK verification fails closed for a missing or altered release archive", async t => {
  const directory = await mkdtemp(join(tmpdir(), "motion-sdk-check-"));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const archive = join(directory, "motion.tgz");
  const script = `
    import { loadMotionCore } from ${JSON.stringify(new URL("./motion-sdk.mjs", import.meta.url).href)};
    try { loadMotionCore(); } catch(error) { console.log(error.code); }
  `;
  const run = () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script],
    {env: {...process.env, MOTION_SDK_TARBALL: archive}});
  assert.equal((await run()).stdout.trim(), "TOOL_UNAVAILABLE");
  await writeFile(archive, Buffer.alloc(31_957));
  assert.equal((await run()).stdout.trim(), "SDK_INTEGRITY");
});
