import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

test("the shared preview fingerprint tracks effect presets, sampling and sequence loading independently", async t => {
  // Exercise the real module-relative reads without editing the checkout.
  const root = mkdtempSync(join(tmpdir(), "studio-preview-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  for (const entry of ["package.json", "scripts", "src"]) {
    cpSync(new URL("../" + entry, import.meta.url), join(root, entry), {recursive: true});
  }
  const {rendererFingerprint} = await import(pathToFileURL(join(root, "scripts/render-ffmpeg.mjs")));
  const original = rendererFingerprint();
  for (const dependency of ["src/prompt/techniques.mjs", "src/effects/cinematic.mjs", "scripts/sequence-assets.mjs"]) {
    await t.test(dependency, () => {
      const file = join(root, dependency);
      const saved = readFileSync(file);
      try {
        appendFileSync(file, "\n// simulated renderer update\n");
        assert.notEqual(rendererFingerprint(), original);
      } finally {
        writeFileSync(file, saved);
      }
      assert.equal(rendererFingerprint(), original);
    });
  }
});
