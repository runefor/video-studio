import { closeSync, existsSync, openSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { formatCopyTable, parseCopyTable } from "../src/shared/copy-table.mjs";

const locations = {
  remotion: ["src/projects", "project.json"],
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
  return ["private", "public", "hyperframes", "src/projects", "out"].some(root => existsSync(join(root, slug)));
}

export const readJSON = (file) => JSON.parse(readFileSync(file, "utf8"));

export function createProject(brief, engine, requestedSlug) {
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
      const scenes = brief.scenes.map(({title, body, frames, technique}, i) => {
        const key = `scene-${i + 1}`;
        copy[key] = title;
        if (body) copy[key + "-body"] = body;
        return {title: key, ...(body && {body: key + "-body"}), frames, ...(technique !== undefined && {technique})};
      });
      const plan = {...brief, scenes, engine, slug};
      validatePlan(plan);
      validateCopy(plan, copy);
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

export function loadProject(project) {
  const plan = readJSON(project.file);
  if (plan.slug !== project.slug) throw new Error(`video.json slug must match its directory: ${project.slug}`);
  validatePlan(plan);
  const assetsDir = resolve("public", project.slug);
  const copy = parseCopyTable(readFileSync(join(assetsDir, "copy.md"), "utf8"));
  validateCopy(plan, copy);
  for (const path of [plan.music, plan.voiceover, ...plan.scenes.flatMap(scene => [scene.image, scene.video])]) {
    if (path && !statSync(join(assetsDir, path), {throwIfNoEntry: false})?.isFile()) {
      throw new Error(`Missing media: public/${project.slug}/${path}`);
    }
  }
  return {plan, copy, assetsDir};
}

export function setSceneTechnique(project, number, technique) {
  if (project.kind !== "prompt") throw new Error("장면별 기법은 프롬프트로 만든 프로젝트에서 선택할 수 있습니다.");
  const file = project.file;
  const lock = file + ".lock";
  const fd = openSync(lock, "wx", 0o600);
  try {
    try {
      const plan = readJSON(file);
      validatePlan(plan);
      if (!Number.isSafeInteger(number) || number < 1 || number > plan.scenes.length) {
        throw new Error(`장면 번호는 1부터 ${plan.scenes.length}까지입니다.`);
      }
      if (technique === "default") delete plan.scenes[number - 1].technique;
      else plan.scenes[number - 1].technique = technique;
      validatePlan(plan);
      writeFileSync(fd, JSON.stringify(plan, null, 2) + "\n");
    } finally {
      closeSync(fd);
    }
    renameSync(lock, file);
  } catch (error) {
    rmSync(lock, {force: true});
    throw error;
  }
}
