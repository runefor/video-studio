import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { PlanError, planVersion } from "../src/prompt/scene-schema.mjs";
import { updatePlan } from "./history.mjs";
import { resolveLocalAsset } from "./local-assets.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function normalizeProjectAssetPath(raw, slug) {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("시퀀스 폴더 경로를 지정하세요.");
  const normalized = raw.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  const prefix = `public/${slug}/`;
  return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized;
}

function resolveVerificationPin(assetsDir, slug, sequenceRel, verificationOpt, noVerification) {
  if (noVerification) return undefined;
  let candidate = verificationOpt ? normalizeProjectAssetPath(verificationOpt, slug) : undefined;
  if (!candidate && /(?:^|\/)bundle\/frames$/.test(sequenceRel)) {
    const parent = posix.dirname(posix.dirname(sequenceRel));
    const auto = parent === "." ? "verification.json" : `${parent}/verification.json`;
    if (existsSync(join(assetsDir, auto))) candidate = auto;
  }
  if (!candidate) return undefined;
  const resolved = resolveLocalAsset(assetsDir, candidate, slug);
  return {path: candidate, sha256: sha256(readFileSync(resolved))};
}

export function placeSequence(project, sceneNumber, sequenceInput, options = {}) {
  if (project.kind !== "prompt") throw new Error("프롬프트로 만든 프로젝트를 선택하세요.");
  const assetsDir = resolve("public", project.slug);
  const sequence = normalizeProjectAssetPath(sequenceInput, project.slug);
  const verification = resolveVerificationPin(
    assetsDir, project.slug, sequence, options.verification, Boolean(options.noVerification),
  );
  const isOverlay = Boolean(options.overlay);

  let summary;
  updatePlan(project, plan => {
    if (plan.schemaVersion !== planVersion) {
      throw new PlanError("INVALID_PLAN", `Sequences need scene plan v${planVersion}. Run studio migrate ${plan.slug} first.`);
    }
    if (!Number.isSafeInteger(sceneNumber) || sceneNumber < 1 || sceneNumber > plan.scenes.length) {
      throw new Error(`장면 번호는 1부터 ${plan.scenes.length}까지입니다.`);
    }
    const scene = plan.scenes[sceneNumber - 1];
    if (!isOverlay) {
      if (options.from !== undefined || options.to !== undefined || options.opacity !== undefined || options.id !== undefined) {
        throw new PlanError("INVALID_PARAMETER", "--from, --to, --opacity, --id options apply only with --overlay.");
      }
      delete scene.image;
      delete scene.video;
      scene.kind = "sequence";
      scene.sequence = sequence;
      if (verification) scene.verification = verification;
      else delete scene.verification;
      summary = {
        slug: project.slug,
        scene: sceneNumber,
        role: "background",
        sequence,
        ...(verification && {verification}),
      };
      return plan;
    }

    const layerId = options.id ?? `${scene.id}-overlay`;
    const previous = scene.layers?.find(item => item.kind === "overlay" && item.id === layerId);
    const layer = {id: layerId, kind: "overlay", sequence};
    if (verification) layer.verification = verification;
    for (const [field, seconds] of [["startFrame", options.from], ["endFrame", options.to]]) {
      const frame = seconds === undefined ? previous?.[field] : Math.round(Number(seconds) * plan.fps);
      if (frame !== undefined) layer[field] = frame;
    }
    const opacity = options.opacity === undefined ? previous?.opacity : Number(options.opacity);
    if (opacity !== undefined) layer.opacity = opacity;
    scene.layers = previous
      ? scene.layers.map(item => item === previous ? layer : item)
      : [...(scene.layers ?? []), layer];
    summary = {
      slug: project.slug,
      scene: sceneNumber,
      role: "overlay",
      layerId,
      sequence,
      ...(verification && {verification}),
      startFrame: layer.startFrame ?? 0,
      endFrame: layer.endFrame ?? scene.frames,
      opacity: layer.opacity ?? 1,
    };
    return plan;
  });
  return summary;
}
