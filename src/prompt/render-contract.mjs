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
// Video Editing intake (editing.external-asset/1, opaque): lossless RGB PNG in MOV, video only.
export const editingProfile = Object.freeze({
  kind: "editing-external-asset", container: "mov", codec: "png", pixelFormat: "rgb24",
  alphaMode: "opaque", bitDepth: 8, audio: "none",
  color: Object.freeze({primaries: "unspecified", transfer: "unspecified", matrix: "gbr", range: "full"}),
});
export const renderResultProfiles = Object.freeze({
  "png-sequence-rgb/1": Object.freeze({
    kind: "render-result-sequence", profile: "png-sequence-rgb/1", container: "png-sequence",
    codec: "png", pixelFormat: "rgb24", alphaMode: "opaque", alpha: "none", bitDepth: 8, audio: "none",
    color: Object.freeze({primaries: "unspecified", transfer: "unspecified", matrix: "gbr", range: "full"}),
  }),
  "png-sequence-rgba/1": Object.freeze({
    kind: "render-result-sequence", profile: "png-sequence-rgba/1", container: "png-sequence",
    codec: "png", pixelFormat: "rgba", alphaMode: "straight", alpha: "straight", bitDepth: 8, audio: "none",
    color: Object.freeze({primaries: "unspecified", transfer: "unspecified", matrix: "gbr", range: "full"}),
  }),
});
const editingMaxFrames = 1500;
const sequenceMaxPixels = 4 * 1024 ** 3;

function requireSilentBoundedDelivery(plan, engine, metadata, target) {
  const {durationInFrames, width = 1080, height = 1080} = metadata;
  const refuse = (field, requested, message, extra = {}) => {
    throw new PlanError("UNSUPPORTED_PROFILE", message, {target, engine, field, requested, ...extra});
  };
  if (!Object.hasOwn(adapters, engine)) {
    refuse("engine", engine, `Unsupported engine ${engine}. Deliver with --engine ffmpeg or --engine hyperframes.`);
  }
  const audio = ["music", "voiceover"].filter(role => plan[role]);
  if (plan.scenes?.some(scene => scene.narration?.length) && !audio.includes("narration")) audio.push("narration");
  if (audio.length) {
    refuse("audio", audio, `${target} delivery accepts silent video with no audio streams. Remove ${audio.join(" and ")} from video.json for the hand-off and add sound in the editor; Studio does not drop audio silently.`);
  }
  if (durationInFrames > editingMaxFrames) {
    throw new PlanError("RESOURCE_LIMIT", `${target} accepts up to ${editingMaxFrames} frames per asset; this plan has ${durationInFrames}. Split it into shorter projects.`, {
      target, engine, frames: durationInFrames, maxFrames: editingMaxFrames,
    });
  }
  if (durationInFrames * width * height > sequenceMaxPixels) {
    throw new PlanError("RESOURCE_LIMIT", `${width}×${height} over ${durationInFrames} frames exceeds the 4 GiPx lossless sequence budget`, {
      target, engine, width, height, frames: durationInFrames, maxPixels: sequenceMaxPixels,
    });
  }
  if (plan.scenes?.length) requireRenderCapabilities({...plan, requirements: {...plan.requirements, output: undefined}}, engine, {durationInFrames, width, height});
  return refuse;
}

// Studio never retimes, transcodes or drops audio to fit the hand-off; it refuses before rendering.
export function requireEditingDelivery(plan, engine, metadata) {
  const refuse = requireSilentBoundedDelivery(plan, engine, metadata, "editing");
  if (plan.fps !== 25) {
    refuse("fps", plan.fps, `Shotcut hand-off renders must be 25 fps, this plan is ${plan.fps} fps. Set "fps": 25 in video.json (or make with --fps 25) and retime the scenes; Studio does not retime.`);
  }
}

export function requireRenderResultDelivery(plan, engine, metadata, profileName = "png-sequence-rgb/1") {
  const refuse = requireSilentBoundedDelivery(plan, engine, metadata, "render-result");
  if (!Object.hasOwn(renderResultProfiles, profileName)) {
    refuse("profile", profileName, `Unsupported render-result profile ${JSON.stringify(profileName)}. Choose png-sequence-rgb/1 or png-sequence-rgba/1.`);
  }
  const spec = renderResultProfiles[profileName];
  if (spec.alphaMode === "straight") {
    if (engine !== "hyperframes") {
      refuse("profile", profileName, `${engine} cannot render transparent RGBA sequences; deliver with --engine hyperframes.`, {eligible: ["hyperframes"]});
    }
    const opaqueScene = plan.scenes?.find(scene => scene.image || scene.video);
    if (opaqueScene) {
      refuse("background", opaqueScene.id ?? "scene",
        `Scene ${opaqueScene.id ?? ""} uses an opaque image or video background, which fills alpha=255 everywhere. Remove background media or use png-sequence-rgb/1.`);
    }
  }
  return spec;
}
// Raster is the only shading method: each frame is drawn once, without sample accumulation.
// Both tiers bound browser work with setup/frame deadlines; export adds the producer job deadline.
export const renderTiers = Object.freeze({
  preview: Object.freeze({rendering: "raster", setupMs: 20_000, frameMs: 5_000, lateFrames: "skip"}),
  export: Object.freeze({rendering: "raster", setupMs: 20_000, frameMs: 5_000, lateFrames: "fail", jobMs: 15 * 60_000, workers: 1}),
});
const toolKeys = [...new Set(Object.values(adapters).flatMap(adapter => adapter.tools)), "motion"];

export function checkRequirements(requirements) {
  if (requirements === undefined) return;
  checkShape(requirements, ["backend", "tools", "output", "maxPixels", "rendering"], "Plan requirements");
  const {backend, tools, output, maxPixels, rendering} = requirements;
  if (rendering !== undefined && (typeof rendering !== "string" || !/^[a-z][a-z0-9-]*$/.test(rendering))) {
    throw new PlanError("INVALID_PLAN", "requirements.rendering must be a rendering method ID such as raster");
  }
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
  const {backend, tools = {}, output, maxPixels, rendering = "raster"} = plan.requirements ?? {};
  if (rendering !== "raster") {
    throw new PlanError("UNSUPPORTED_RENDERING", `${rendering} rendering is not available. Studio renders raster frames only; remove requirements.rendering, or render the shot elsewhere and use it as a scene video.`, {
      engine, rendering, available: ["raster"], eligible: [],
    });
  }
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
      if (layer.kind === "overlay") continue;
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
  return {engine, backend: selectedBackend, geometry: hasHeroBackend ? ["static-glb-color", "procedural-preset"] : adapter.geometry,
    rendering, ...(engine === "hyperframes" && {quality: renderTiers}), profile, width, height, toolNames};
}
