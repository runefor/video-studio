import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { collectSequenceAssets } from "./sequence-assets.mjs";

function localFile(root, file) {
  const inside = relative(root, file);
  return inside !== ".." && !inside.startsWith(".." + sep) && !isAbsolute(inside);
}

export function checkLocalAssets(plan, directory) {
  const assets = new Set([plan.logo, plan.music, plan.voiceover, ...plan.scenes.map(scene => scene.image ?? scene.video)]);
  assets.delete(undefined);
  if (assets.size) {
    const root = realpathSync(directory);
    for (const asset of assets) resolveAssetUnder(root, asset, plan.slug);
  }
  collectSequenceAssets(plan, directory);
}

export function resolveLocalAsset(directory, asset, slug) {
  return resolveAssetUnder(realpathSync(directory), asset, slug);
}

function resolveAssetUnder(root, asset, slug) {
  const file = join(root, asset);
  if (!statSync(file, {throwIfNoEntry: false})?.isFile()) {
    throw new PlanError("MISSING_ASSET", `Missing media: public/${slug}/${asset}`);
  }
  const resolved = realpathSync(file);
  if (!localFile(root, resolved)) {
    throw new PlanError("INVALID_ASSET_PATH", `Media resolves outside public/${slug}: ${asset}`);
  }
  return resolved;
}

export function checkProjectCopyLocation(directory) {
  const root = realpathSync(directory);
  const parent = realpathSync(join(directory, ".."));
  if (relative(join(parent, basename(directory)), root)) {
    throw new PlanError("INVALID_ASSET_PATH", "Project assets directory must resolve inside public/<slug>");
  }
  const file = join(root, "copy.md");
  if (statSync(file, {throwIfNoEntry: false})?.isFile() && !localFile(root, realpathSync(file))) {
    throw new PlanError("INVALID_ASSET_PATH", "copy.md must resolve inside the project assets directory");
  }
}
