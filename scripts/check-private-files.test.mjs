import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("./check-private-files.mjs", import.meta.url));
const ignore = fileURLToPath(new URL("../.gitignore", import.meta.url));

test("documents, subtitles and camera files are ignored by git and refused when forced in", t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-privacy-"));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => spawnSync("git", args, {cwd, encoding: "utf8"});
  git("init", "-q");
  cpSync(ignore, join(cwd, ".gitignore"));
  const add = file => {
    mkdirSync(dirname(join(cwd, file)), {recursive: true});
    writeFileSync(join(cwd, file), "synthetic");
  };
  const personal = ["deck.pptx", "brief.docx", "plan.hwp", "sheet.xlsx", "deck.pdf", "copy.srt", "copy.vtt", "clip.mts", "clip.mxf",
    "clip.3gp", "photo.heic", "photo.dng", "photo.cr3", "voice.caf", "logo.svg"].map(name => `hyperframes/teaser-01/${name}`);
  for (const file of [...personal, "hyperframes/teaser-01/index.html", ".agents/skills/x/node_modules/y.js", ".agents/skills/x/run.log"]) add(file);
  git("add", "-A");
  assert.deepEqual(git("ls-files").stdout.trim().split("\n"), [".gitignore", "hyperframes/teaser-01/index.html"]);
  const check = () => spawnSync(process.execPath, [checker], {cwd, encoding: "utf8"});
  assert.equal(check().status, 0);
  git("add", "-f", ...personal);
  const refused = check();
  assert.equal(refused.status, 1);
  for (const file of personal) assert.ok(refused.stderr.includes(JSON.stringify(file)), file);
});
