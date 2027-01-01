import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { migratePlan } from "../src/prompt/scene-schema.mjs";
import { checkLocalAssets, checkProjectCopyLocation } from "./local-assets.mjs";
import { stageMedia } from "./media-folder.mjs";
import { applyTechnique, updatePlan } from "./history.mjs";
import { formatCopyTable, parseCopyTable } from "../src/shared/copy-table.mjs";

const locations = {
  hyperframes: ["hyperframes", "hyperframes.json"],
  prompt: ["private", "video.json"],
};

function checkPromptSlug(slug) {
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error("Use a project ID such as video-01 (lowercase letters, digits, hyphens).");
  }
}

function lookup(slug) {
  return Object.entries(locations).flatMap(([kind, [root, name]]) => {
    const file = join(root, slug, name);
    return existsSync(file) ? [{kind, slug, file}] : [];
  });
}

export function listProjects() {
  const slugs = new Set(Object.values(locations).flatMap(([root]) => existsSync(root) ? readdirSync(root) : []));
  return [...slugs].sort().flatMap(lookup);
}

// Native projects created by earlier versions may contain spaces, underscores or capitals.
function checkProjectName(slug) {
  if (!slug || slug === "." || slug === ".." || slug.includes("\0") || /[/:\\]/.test(slug)) {
    throw new Error("Expected a project directory name. Run studio list.");
  }
}

export function findProject(slug) {
  checkProjectName(slug);
  const projects = lookup(slug);
  if (projects.length !== 1) {
    throw new Error(projects.length ? `Ambiguous project ID: ${slug}` : `Unknown project: ${slug}. Run studio list.`);
  }
  return projects[0];
}

export function isTaken(slug) {
  checkProjectName(slug);
  return ["private", "public", "hyperframes", "out"].some(root => existsSync(join(root, slug)));
}

export const readJSON = (file) => JSON.parse(readFileSync(file, "utf8"));

export function createProject(brief, engine, requestedSlug, media = []) {
  if (requestedSlug !== undefined) checkPromptSlug(requestedSlug);
  mkdirSync("private", {recursive: true});
  mkdirSync("public", {recursive: true});
  for (let n = 1; ; n++) {
    const slug = requestedSlug ?? `video-${String(n).padStart(2, "0")}`;
    if (isTaken(slug)) {
      if (!requestedSlug) continue;
      throw new Error(`Project or local files already exist: ${slug}`);
    }
    const dir = join("private", slug);
    const assets = join("public", slug);
    // This reservation also serializes concurrent creators. Only undo directories we created.
    try { mkdirSync(dir); } catch (error) {
      if (!requestedSlug && error.code === "EEXIST") continue;
      throw error;
    }
    let createdAssets = false;
    try {
      mkdirSync(assets);
      createdAssets = true;
      const copy = {};
      const scenes = brief.scenes.map(({title, body, ...shot}, i) => {
        const key = `scene-${i + 1}`;
        if (title !== undefined) copy[key] = title;
        if (body) copy[key + "-body"] = body;
        return {...shot, ...(title !== undefined && {title: key}), ...(body && {body: key + "-body"})};
      });
      const plan = migratePlan({...brief, scenes, engine, slug});
      validatePlan(plan);
      validateCopy(plan, copy);
      if (media.length) {
        stageMedia(media, assets);
        const inventory = media.map(({source, ...entry}) => ({...entry, name: basename(source)}));
        writeFileSync(join(dir, "media.json"), JSON.stringify(inventory, null, 2) + "\n");
      }
      writeFileSync(join(assets, "copy.md"), formatCopyTable(copy));
      const file = join(dir, "video.json");
      writeFileSync(file + ".tmp", JSON.stringify(plan, null, 2) + "\n");
      renameSync(file + ".tmp", file);
      return {slug, kind: "prompt", file};
    } catch (error) {
      if (createdAssets) rmSync(assets, {recursive: true, force: true});
      rmSync(dir, {recursive: true, force: true});
      throw error;
    }
  }
}

// Edits and undo may leave narration behind the plan. Rendering never does.
export function loadProject(project, plan = readJSON(project.file), {allowStaleNarration = false} = {}) {
  const metadata = validatePlan(plan);
  if (plan.slug !== project.slug) throw new Error(`video.json slug must match its directory: ${project.slug}`);
  const assetsDir = resolve("public", project.slug);
  checkProjectCopyLocation(assetsDir);
  const copy = parseCopyTable(readFileSync(join(assetsDir, "copy.md"), "utf8"));
  let staleNarration = false;
  // The narration check runs last in validateCopy, so nothing else is skipped here.
  try { validateCopy(plan, copy); } catch (error) {
    if (!allowStaleNarration || error.code !== "STALE_NARRATION") throw error;
    staleNarration = true;
  }
  checkLocalAssets(plan, assetsDir);
  return {plan, copy, assetsDir, metadata, staleNarration};
}

export function setSceneTechnique(project, number, technique, options = {}) {
  return updatePlan(project, plan => applyTechnique(plan, number, {...options, technique}));
}
