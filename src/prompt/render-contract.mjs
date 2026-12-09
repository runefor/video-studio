import { checkShape, PlanError } from "./scene-schema.mjs";
import { findTechnique } from "./techniques.mjs";
import { heroBackend, heroModels, maxHeroScenes, motionHeroBackend, supportsHeroModel } from "./hero-models.mjs";

const adapters = {
  ffmpeg: {backend: "ffmpeg-filtergraph", geometry: [], tools: ["ffmpeg", "ffprobe"]},
  hyperframes: {backend: "chromium-dom", geometry: [], tools: ["hyperframes", "browser", "ffmpeg", "ffprobe"]},
};

const mp4 = {
  kind: "studio-mp4", container: "mp4", codec: "h264", pixelFormat: "yuv420p",
  alphaMode: "opaque", bitDepth: 8,
  color: {primaries: "unspecified", transfer: "unspecified", matrix: "unspecified", range: "unspecified"},
};
const colorKeys = Object.keys(mp4.color);
const toolKeys = [...new Set(Object.values(adapters).flatMap(adapter => adapter.tools)), "motion"];

export function checkRequirements(requirements) {
  if (requirements === undefined) return;
  checkShape(requirements, ["backend", "tools", "output", "maxPixels"], "Plan requirements");
  const {backend, tools, output, maxPixels} = requirements;
  if (backend !== undefined && (typeof backend !== "string" || !/^[a-z][a-z0-9-]*$/.test(backend))) {
    throw new PlanError("INVALID_PLAN", "requirements.backend must be a backend ID");
  }
  if (maxPixels !== undefined && (!Number.isSafeInteger(maxPixels) || maxPixels < 1)) {
    throw new PlanError("INVALID_PLAN", "requirements.maxPixels must be a positive integer");
  }
  if (tools !== undefined) {
    checkShape(tools, toolKeys, "requirements.tools");
    for (const [name, version] of Object.entries(tools)) {
      if (typeof version !== "string" || !/^[a-z0-9][a-z0-9.+_-]*$/i.test(version)) {
        throw new PlanError("INVALID_PLAN", `requirements.tools.${name} needs an exact version token`);
      }
    }
  }
  if (output === undefined) return;
  checkShape(output, [...Object.keys(mp4), "audio"], "requirements.output");
  if (typeof output.kind !== "string" || !output.kind) {
    throw new PlanError("INVALID_PLAN", "requirements.output.kind is required");
  }
  if (output.color !== undefined) checkShape(output.color, colorKeys, "requirements.output.color");
}

function requireTechnique(kind, id, context) {
  const {engines} = findTechnique(kind, id);
  if (!engines.includes(context.engine)) {
    const code = kind === "effect" ? "UNSUPPORTED_EFFECT" : "UNSUPPORTED_CAMERA";
    throw new PlanError(code, `Technique ${id} requires one of: ${engines.join(", ")}`, {
      ...context, [kind]: id, eligible: engines,
    });
  }
}

export function requireRenderCapabilities(plan, engine, metadata) {
  const adapter = adapters[engine];
  const {backend, tools = {}, output, maxPixels} = plan.requirements ?? {};
  const models = heroModels(plan);
  const hasHeroBackend = models.length > 0 && engine === "hyperframes";
  const useMotion = hasHeroBackend && backend === motionHeroBackend;
  const selectedBackend = hasHeroBackend ? useMotion ? motionHeroBackend : heroBackend : adapter.backend;
  const toolNames = useMotion ? [...adapter.tools, "motion"] : adapter.tools;
  if (backend !== undefined && backend !== selectedBackend) {
    const eligible = backend === heroBackend || backend === motionHeroBackend ? (models.length ? ["hyperframes"] : []) :
      Object.entries(adapters).filter(([, value]) => value.backend === backend).map(([name]) => name);
    throw new PlanError("UNSUPPORTED_BACKEND", `${engine} uses ${selectedBackend}, requested ${backend}`, {engine, backend, eligible});
  }
  const {width, height} = metadata;
  if (maxPixels !== undefined && width * height > maxPixels) {
    throw new PlanError("RESOURCE_LIMIT", `${width}×${height} exceeds the requested limit of ${maxPixels} pixels`, {engine, width, height, maxPixels});
  }
  for (const name of Object.keys(tools)) {
    if (!toolNames.includes(name)) {
      throw new PlanError("UNSUPPORTED_TOOL", `${engine} does not use ${name}`, {engine, tool: name});
    }
  }
  for (const scene of plan.scenes) {
    if (scene.technique) requireTechnique("camera", scene.technique, {engine, sceneId: scene.id});
    for (const layer of scene.layers ?? []) {
      if (layer.kind === "model") {
        if (engine !== "hyperframes" || !supportsHeroModel(layer)) {
          throw new PlanError("UNSUPPORTED_GEOMETRY", `${layer.id} needs a static, self-contained GLB and a color pass in HyperFrames. Choose HyperFrames or supply a locally composited image or video.`, {
            engine, backend: selectedBackend, sceneId: scene.id, layerId: layer.id,
            features: layer.features ?? [], passes: layer.passes ?? ["color"],
            eligible: supportsHeroModel(layer) ? ["hyperframes"] : [],
          });
        }
        continue;
      }
      for (const effect of layer.effects) {
        requireTechnique("effect", effect.kind, {engine, sceneId: scene.id, effectId: effect.id});
      }
    }
  }
  if (models.length > maxHeroScenes || plan.scenes.some(scene => (scene.layers ?? []).filter(layer => layer.kind === "model").length > 1)) {
    throw new PlanError("RESOURCE_LIMIT", `Hero3D supports up to ${maxHeroScenes} model scenes with one model layer per scene`);
  }
  const profile = engine === "ffmpeg"
    ? {...mp4, audio: plan.music || plan.voiceover ? "aac" : "none"}
    : {kind: "studio-mp4", container: "mp4"};
  if (output !== undefined) {
    const {color, ...fields} = output;
    for (const [name, requested] of [
      ...Object.entries(fields), ...Object.entries(color ?? {}).map(([name, value]) => [`color.${name}`, value]),
    ]) {
      const available = name.startsWith("color.") ? profile.color?.[name.slice(6)] : profile[name];
      if (requested !== available || available === undefined) {
        throw new PlanError("UNSUPPORTED_PROFILE", `${engine} cannot provide ${name}=${JSON.stringify(requested)}`, {
          engine, field: name, requested, available: available ?? null,
        });
      }
    }
  }
  return {engine, backend: selectedBackend, geometry: hasHeroBackend ? ["static-glb-color"] : adapter.geometry,
    profile, width, height, toolNames};
}
