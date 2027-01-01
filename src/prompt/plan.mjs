import { createHash } from "node:crypto";
import { discoverTechniques, findTechnique } from "./techniques.mjs";
import { checkAsset, checkVersionedPlan, PlanError, planVersion } from "./scene-schema.mjs";
import { checkRequirements } from "./render-contract.mjs";

const dimensions = {
  landscape: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 },
  square: { width: 1080, height: 1080 },
};

export const validatePlan = (props, { allowHighRate = false, resolution } = {}) => {
  if (!props || typeof props !== "object" || Array.isArray(props)) throw new PlanError("INVALID_PLAN", "Expected a video plan object");
  if (typeof props.slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(props.slug)) throw new Error("Expected a lowercase project slug such as video-01");
  if (!Object.hasOwn(dimensions, props.format)) throw new Error("Use landscape, portrait or square for format");
  if (!["cinema", "editorial", "bold"].includes(props.style)) throw new Error("Use cinema, editorial or bold for style");
  if (allowHighRate) {
    if (![25, 30, 60].includes(props.fps)) throw new Error("Use 25, 30 or 60 for fps");
  } else if (![25, 30].includes(props.fps)) {
    throw new Error("Use 25 or 30 for fps");
  }
  if (resolution !== undefined) {
    const valid = resolution && typeof resolution === "object" && !Array.isArray(resolution) &&
      [resolution.width, resolution.height].every(v => Number.isSafeInteger(v) && v >= 2 && v <= 4096 && v % 2 === 0);
    if (!valid) throw new PlanError("INVALID_PLAN", "Resolution requires even integer width and height between 2 and 4096");
  }
  if (!Array.isArray(props.scenes) || !props.scenes.length) throw new Error("Add at least one scene");
  const assetRules = {portable: props.schemaVersion === planVersion || process.platform === "win32"};
  checkAsset(props.logo, assetRules);
  checkAsset(props.music, assetRules);
  checkAsset(props.voiceover, assetRules);
  checkVersionedPlan(props);
  checkRequirements(props.requirements);
  const keys = props.scenes.flatMap((scene, i) => {
    const label = `Scene ${i + 1}`;
    if (!scene || !Number.isSafeInteger(scene.frames) || scene.frames < 1) throw new Error(`${label} needs a positive whole number of frames`);
    if (scene.technique !== undefined && !findTechnique("camera", scene.technique)) {
      const cameraIds = discoverTechniques().filter(entry => entry.kind === "camera").map(entry => entry.id);
      throw new PlanError("UNKNOWN_CAMERA", `${label}: use a camera technique from ${cameraIds.join(", ")}`);
    }
    const backgrounds = [scene.image, scene.video, scene.sequence].filter(value => value !== undefined);
    if (backgrounds.length > 1) throw new Error(`${label} can have one background image, video or sequence`);
    checkAsset(scene.image, assetRules);
    checkAsset(scene.video, assetRules);
    checkAsset(scene.sequence, assetRules);
    const fields = [scene.title, scene.body, ...(scene.narration ?? []), ...(scene.captions ?? []).map(cue => cue.key)].filter(key => key !== undefined);
    const generativeEffects = new Set(["rain", "snow", "optical-scan"]);
    const hasVisualLayer = scene.layers?.some(layer =>
      layer.kind === "model" || layer.kind === "overlay" ||
      (layer.kind === "adjustment" && layer.effects?.some(effect => generativeEffects.has(effect.kind))),
    );
    if (!fields.length && !backgrounds.length && !hasVisualLayer && !(props.logo && i === props.scenes.length - 1)) {
      throw new Error(`${label} needs text or media`);
    }
    if (fields.some(k => typeof k !== "string" || !k.trim())) throw new Error(`${label} needs copy.md keys for its text`);
    return fields;
  });
  const durationInFrames = props.scenes.reduce((sum, scene) => sum + scene.frames, 0);
  if (!Number.isSafeInteger(durationInFrames)) throw new Error("Total frame count is too large");
  const targetSize = resolution ? { width: resolution.width, height: resolution.height } : dimensions[props.format];
  return { ...targetSize, durationInFrames, fps: props.fps, keys };
};

export const validateCopy = (props, copy) => {
  for (const { title, body, narration, captions } of props.scenes) {
    const cues = [...(narration ?? []), ...(captions ?? []).map(cue => cue.key)];
    for (const [key, limit] of [[title, 96], [body, 220], ...cues.map(key => [key, 160])]) {
      if (key === undefined) continue;
      if (!Object.hasOwn(copy, key) || typeof copy[key] !== "string" || !copy[key].trim()) throw new Error(`Missing copy.md key ${key}`);
      if ([...copy[key]].length > limit) throw new Error(`Split copy.md key ${key} across scenes (maximum ${limit} characters)`);
    }
  }
  if (props.narrationSync !== undefined && props.narrationSync !== narrationFingerprint(props, copy)) {
    throw new PlanError("STALE_NARRATION", "Narration text or timing changed. Run studio narrate again.");
  }
};

export function narrationFingerprint(plan, copy) {
  const scenes = plan.scenes.map(({id, frames, narration, captions}) => [
    id, frames, (narration ?? []).map(key => [key, copy[key]]),
    (captions ?? []).map(({key, startFrame, endFrame}) => [key, startFrame, endFrame, copy[key]]),
  ]);
  return createHash("sha256").update(JSON.stringify([plan.fps, plan.voiceover, scenes])).digest("hex");
}
