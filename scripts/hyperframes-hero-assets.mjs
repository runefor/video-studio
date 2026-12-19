import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { renderTiers } from "../src/prompt/render-contract.mjs";
import { loadMotionCore } from "./motion-sdk.mjs";

const upstream = new URL("../.agents/skills/motionmaxxing/", import.meta.url);
const runtime = fileURLToPath(new URL("runtime/hero3d/", upstream));
const adapters = ["frame-lifecycle.mjs", "hyperframes-hero.mjs", "scene-presets.mjs"];

export function heroRuntimeFiles(useMotion = false) {
  const vendor = ["three.module.js", "three.core.js", "opentype.module.js"];
  if (vendor.some(file => !existsSync(join(runtime, "vendor", "dist", file)))) {
    throw new PlanError("TOOL_UNAVAILABLE", "Run npm ci to prepare the pinned Hero3D runtime");
  }
  const files = readdirSync(runtime, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile() && /\.(?:js|LICENSE)$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name))
    .map(source => ({source, name: "hero3d/" + relative(runtime, source).split(sep).join("/")}));
  return [
    ...files,
    ...["LICENSE", "NOTICE"].map(file => ({name: "hero3d/" + file, source: new URL(file, upstream)})),
    ...adapters.map(name => ({name, source: new URL(`../src/hero3d/${name}`, import.meta.url)})),
    ...(useMotion ? [
      {name: "motion-capture.mjs", source: new URL("../src/hero3d/motion-capture.mjs", import.meta.url)},
      {name: "motion-core.mjs", data: loadMotionCore().data},
    ] : []),
  ];
}

export function heroScript(scenes, {width, height, fps}, {seed, quality, useMotion, transparent = false}) {
  if (!scenes.length) return "";
  const {setupMs, frameMs} = renderTiers[quality];
  const resolvedScenes = transparent ? scenes.map(scene => ({...scene, transparent: true})) : scenes;
  const config = {scenes: resolvedScenes, width, height, fps: {numerator: fps, denominator: 1}, seed, quality, setupMs, frameMs};
  return `<script>
window.__hf = window.__hf || {};
window.__hf.buildReady = window.__hf.buildReady || {};
window.__hf.buildReady.studioHero3d = Promise.all([
  import("./assets/hyperframes-hero.mjs"),
  import("./assets/hero3d/hero3d.js")${useMotion ? ', import("./assets/motion-capture.mjs"), import("./assets/motion-core.mjs")' : ""}
]).then(([adapter, hero, motion, sdk]) => adapter.installHeroLayers(
  ${JSON.stringify(config)}, hero, motion && (canvases => motion.createMotionCapture(sdk, canvases))
));
// The pinned runtime observes this rejection and stops capture.
window.__hf.buildReady.studioHero3d.catch(() => {});
</script>`;
}
