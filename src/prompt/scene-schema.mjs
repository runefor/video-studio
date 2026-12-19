import { findTechnique } from "./techniques.mjs";
import { cameraTracks, presetParameters, scenePresets } from "../hero3d/scene-presets.mjs";

export const planVersion = 1;

export class PlanError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "PlanError";
    this.code = code;
    this.details = details;
  }
}

export function checkShape(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PlanError("INVALID_PLAN", `${label} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw new PlanError("INVALID_PLAN", `${label} has an unknown field: ${key}`);
  }
}

export function checkAsset(path, {portable = true} = {}) {
  if (path === undefined) return;
  const local = typeof path === "string" && !path.includes("\0") && !/[:\\]/.test(path) &&
    path.split("/").every(part => part.trim() && part !== "." && part !== "..");
  const windowsSafe = !portable || (local && !/[<>"|?*]/.test(path) && [...path].every(char => char.charCodeAt(0) >= 32) &&
    path.split("/").every(part => !/[ .]$/.test(part) &&
      !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[ .]|$)/i.test(part)));
  if (!local || !windowsSafe) {
    throw new PlanError("INVALID_ASSET_PATH", `Expected a relative media path inside public/<slug>, received ${JSON.stringify(path)}`);
  }
}

const sceneKind = scene => scene.image !== undefined ? "image"
  : scene.video !== undefined ? "video"
    : scene.sequence !== undefined ? "sequence" : "card";

// Reading old files and advancing their schema are separate operations. The
// caller decides whether to persist this new value; existing history is intact.
export function migratePlan(plan) {
  if (plan.schemaVersion === planVersion) return plan;
  if (plan.schemaVersion !== undefined && plan.schemaVersion !== 0) {
    throw new PlanError("UNSUPPORTED_SCHEMA", `Unsupported scene plan schema version: ${JSON.stringify(plan.schemaVersion)}`);
  }
  return {
    ...plan, ...(plan.engine === "remotion" && {engine: "ffmpeg"}), schemaVersion: planVersion, seed: 0,
    scenes: plan.scenes.map((scene, index) => ({...scene, id: `scene-${index + 1}`, kind: sceneKind(scene)})),
  };
}

const planFields = ["schemaVersion", "seed", "slug", "format", "style", "fps", "scenes", "engine", "template", "logo", "music", "voiceover", "narrationSync", "requirements"];
const sceneFields = ["id", "kind", "frames", "title", "body", "role", "image", "video", "sequence", "verification", "technique", "layers", "narration", "captions"];
const geometryFeatures = ["skinning", "morph-targets", "transparency", "alpha-test", "uv-sets", "vertex-colors", "textures", "shadows"];

function claimId(value, ids, label) {
  if (typeof value !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 64) {
    throw new PlanError("INVALID_PLAN", `${label} needs an id of up to 64 lowercase letters, digits and hyphens`);
  }
  if (ids.has(value)) throw new PlanError("DUPLICATE_ID", `Duplicate plan id: ${value}`);
  ids.add(value);
}

function checkPinnedJson(pin, label) {
  checkShape(pin, ["path", "sha256"], label);
  checkAsset(pin.path);
  if (!/\.json$/i.test(pin.path) || !/^[a-f0-9]{64}$/.test(pin.sha256)) {
    throw new PlanError("INVALID_PLAN", `${label} needs a local .json path and its lowercase SHA-256`);
  }
}

function checkFrameWindow(item, frames, label) {
  const start = item.startFrame ?? 0;
  const end = item.endFrame ?? frames;
  if ((item.startFrame !== undefined && !Number.isSafeInteger(item.startFrame)) ||
      (item.endFrame !== undefined && !Number.isSafeInteger(item.endFrame)) ||
      start < 0 || end <= start || end > frames) {
    throw new PlanError("INVALID_TIMING", `${label} needs 0 <= startFrame < endFrame <= ${frames}`);
  }
}

function checkEffect(effect, ids, frames, label) {
  checkShape(effect, ["id", "kind", "startFrame", "endFrame", "parameters"], label);
  claimId(effect.id, ids, label);
  const entry = findTechnique("effect", effect.kind);
  if (!entry) throw new PlanError("UNKNOWN_EFFECT", `${label} has unknown effect kind ${JSON.stringify(effect.kind)}`);
  checkFrameWindow(effect, frames, label);
  checkParameters(effect.parameters === undefined ? {} : effect.parameters, entry.parameters, `${label}.parameters`);
}

function checkParameters(values, rules, label) {
  checkShape(values, Object.keys(rules), label);
  const inRange = (value, rule) => Number.isFinite(value) && value >= rule.min && value <= rule.max;
  for (const [name, rule] of Object.entries(rules)) {
    const value = values[name];
    if (value === undefined && !rule.required) continue;
    const valid = rule.type === "hex-rgb" ? typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
      : rule.type === "enum" ? rule.values.includes(value)
        : rule.type === "vec3" ? Array.isArray(value) && value.length === 3 && value.every(item => inRange(item, rule))
          : inRange(value, rule);
    if (!valid) throw new PlanError("INVALID_PARAMETER", `Invalid ${label}.${name}`);
  }
}

const modelFields = ["id", "kind", "asset", "manifest", "preset", "transform", "features", "passes", "rotationY", "camera", "lighting", "material", "color"];
const overlayFields = ["id", "kind", "sequence", "verification", "startFrame", "endFrame", "opacity"];

// One model layer is either a local GLB (asset + import transform) or a
// procedural preset. Camera, lighting and preset fields are bounded data.
function checkModel(layer, label) {
  if ((layer.asset === undefined) === (layer.preset === undefined)) {
    throw new PlanError("INVALID_PLAN", `${label} needs either a local asset or a scene preset`);
  }
  if (layer.asset !== undefined) {
    checkAsset(layer.asset);
    if (layer.manifest !== undefined) checkPinnedJson(layer.manifest, `${label}.manifest`);
    if (!/\.(?:glb|gltf)$/i.test(layer.asset) || layer.material !== undefined || layer.color !== undefined ||
        (layer.transform !== undefined && !["fit", "physical"].includes(layer.transform))) {
      throw new PlanError("INVALID_PLAN", `${label} needs a local GLB/glTF asset, a fit or physical transform and no preset material`);
    }
  } else if (!Object.hasOwn(scenePresets, layer.preset) || layer.transform !== undefined || layer.manifest !== undefined) {
    throw new PlanError("UNKNOWN_PRESET", `${label} needs a scene preset from ${Object.keys(scenePresets).join(", ")} and no import transform or manifest`);
  }
  const {lighting, material, color} = layer;
  checkParameters(Object.fromEntries(Object.entries({lighting, material, color}).filter(([, value]) => value !== undefined)),
    presetParameters, label);
  if (layer.camera === undefined) return;
  if (!Object.hasOwn(cameraTracks, layer.camera?.track)) {
    throw new PlanError("UNKNOWN_CAMERA", `${label}.camera needs a track from ${Object.keys(cameraTracks).join(", ")}`);
  }
  const {track, ...parameters} = layer.camera;
  checkParameters(parameters, cameraTracks[track].parameters, `${label}.camera`);
}

function checkOverlay(layer, frames, label) {
  if (layer.sequence === undefined) {
    throw new PlanError("INVALID_PLAN", `${label} needs a local PNG sequence directory inside public/<slug>`);
  }
  checkAsset(layer.sequence);
  if (layer.verification !== undefined) checkPinnedJson(layer.verification, `${label}.verification`);
  checkFrameWindow(layer, frames, label);
  if (layer.opacity !== undefined && (!Number.isFinite(layer.opacity) || layer.opacity <= 0 || layer.opacity > 1)) {
    throw new PlanError("INVALID_PARAMETER", `Invalid ${label}.opacity (expected 0 < opacity <= 1)`);
  }
}

function checkLayer(layer, ids, frames, label) {
  switch (layer?.kind) {
    case "adjustment":
      checkShape(layer, ["id", "kind", "effects"], label);
      claimId(layer.id, ids, label);
      if (!Array.isArray(layer.effects) || !layer.effects.length) throw new PlanError("INVALID_PLAN", `${label} needs at least one effect`);
      layer.effects.forEach((effect, i) => checkEffect(effect, ids, frames, `${label} effect ${i + 1}`));
      break;
    case "overlay":
      checkShape(layer, overlayFields, label);
      claimId(layer.id, ids, label);
      checkOverlay(layer, frames, label);
      break;
    case "model":
      checkShape(layer, modelFields, label);
      claimId(layer.id, ids, label);
      checkModel(layer, label);
      if ((layer.features !== undefined && (!Array.isArray(layer.features) || layer.features.some(feature => !geometryFeatures.includes(feature)))) ||
          (layer.passes !== undefined && (!Array.isArray(layer.passes) || layer.passes.some(pass => !["color", "alpha", "depth"].includes(pass))))) {
        throw new PlanError("INVALID_PLAN", `${label} needs recognized geometry features and passes`);
      }
      if (layer.rotationY !== undefined && (!Array.isArray(layer.rotationY) || layer.rotationY.length !== 2 ||
          layer.rotationY.some(value => !Number.isFinite(value) || Math.abs(value) > 360))) {
        throw new PlanError("INVALID_PLAN", `${label}.rotationY needs two angles in degrees between -360 and 360`);
      }
      break;
    default:
      throw new PlanError("UNKNOWN_LAYER", `${label} has unknown layer kind ${JSON.stringify(layer?.kind)}`);
  }
}

const isCopyKey = key => typeof key === "string" && key.trim().length > 0;

function checkNarratedScene(scene, label) {
  if (scene.narration !== undefined &&
      (!Array.isArray(scene.narration) || !scene.narration.length || !scene.narration.every(isCopyKey))) {
    throw new PlanError("INVALID_PLAN", `${label}.narration needs one or more copy.md keys`);
  }
  if (scene.captions === undefined) return;
  if (!Array.isArray(scene.captions)) throw new PlanError("INVALID_PLAN", `${label}.captions must be an array`);
  let previousEnd = 0;
  for (const cue of scene.captions) {
    checkShape(cue, ["key", "startFrame", "endFrame"], `${label} caption`);
    if (!isCopyKey(cue.key)) throw new PlanError("INVALID_PLAN", `${label} caption needs a copy.md key`);
    if (!Number.isSafeInteger(cue.startFrame) || !Number.isSafeInteger(cue.endFrame) ||
        cue.startFrame < previousEnd || cue.endFrame <= cue.startFrame || cue.endFrame > scene.frames) {
      throw new PlanError("INVALID_TIMING", `${label} captions must be ordered, non-overlapping frame windows within ${scene.frames} frames`);
    }
    previousEnd = cue.endFrame;
  }
}

export function checkVersionedPlan(plan) {
  if (plan.schemaVersion === undefined || plan.schemaVersion === 0) {
    if (plan.scenes.some(scene => scene?.layers !== undefined || scene?.narration !== undefined ||
        scene?.captions !== undefined || scene?.sequence !== undefined || scene?.verification !== undefined) ||
        plan.requirements !== undefined || plan.narrationSync !== undefined) {
      throw new PlanError("INVALID_PLAN", "Scene layers, sequences, narration, captions and requirements need schemaVersion 1");
    }
    return;
  }
  if (plan.schemaVersion !== planVersion) {
    throw new PlanError("UNSUPPORTED_SCHEMA", `Unsupported scene plan schema version: ${JSON.stringify(plan.schemaVersion)}`);
  }
  checkShape(plan, planFields, "Plan");
  if (plan.narrationSync !== undefined && (typeof plan.narrationSync !== "string" || !/^[a-f\d]{64}$/.test(plan.narrationSync) || !plan.voiceover)) {
    throw new PlanError("INVALID_PLAN", "Generated narration needs a voiceover and a valid narrationSync");
  }
  if (!Number.isInteger(plan.seed) || plan.seed < 0 || plan.seed > 0xffffffff) {
    throw new PlanError("INVALID_PLAN", "Plan seed must be an unsigned 32-bit integer");
  }
  const ids = new Set();
  plan.scenes.forEach((scene, i) => {
    const label = `Scene ${i + 1}`;
    checkShape(scene, sceneFields, label);
    claimId(scene.id, ids, label);
    if (scene.kind !== sceneKind(scene)) throw new PlanError("INVALID_PLAN", `${label} kind must match its background: ${sceneKind(scene)}`);
    if (scene.verification !== undefined) {
      if (scene.sequence === undefined) throw new PlanError("INVALID_PLAN", `${label}.verification requires a sequence background`);
      checkPinnedJson(scene.verification, `${label}.verification`);
    }
    checkNarratedScene(scene, label);
    if (scene.layers === undefined) return;
    if (!Array.isArray(scene.layers)) throw new PlanError("INVALID_PLAN", `${label}.layers must be an array`);
    scene.layers.forEach((layer, j) => checkLayer(layer, ids, scene.frames, `${label} layer ${j + 1}`));
  });
}
