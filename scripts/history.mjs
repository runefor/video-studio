import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { validatePlan } from "../src/prompt/plan.mjs";
import { PlanError, planVersion } from "../src/prompt/scene-schema.mjs";
import { discoverTechniques, findTechnique } from "../src/prompt/techniques.mjs";
import { loadProject, readJSON } from "./projects.mjs";
import { renderFFmpeg } from "./render-ffmpeg.mjs";
import { projectEngine } from "./render-preflight.mjs";

// Values for a guide clip or a first application, derived from the registry rules.
export function exampleParameters(entry) {
  return Object.fromEntries(Object.entries(entry.parameters).map(([name, rule]) => [name, rule.example ?? rule.default ??
    (rule.type === "hex-rgb" ? "#ec9a48" : rule.type === "number" ? (rule.min + rule.max) / 2 : undefined)])
    .filter(([, value]) => value !== undefined));
}

export const describeParameters = entry => Object.entries(entry.parameters).map(([name, rule]) =>
  `${name}=${rule.type === "hex-rgb" ? "#rrggbb" : rule.type === "number" ? `${rule.min}~${rule.max}` : rule.type === "enum" ? rule.values.join("|") : rule.type}`).join(" ");

export const effectId = (scene, kind) => `${scene.id}-fx-${kind}`;

// Apply one executable camera move or effect to a single scene, in place. Each
// effect kind has one slot in the scene's own adjustment layer, so applying it
// again replaces that slot and keeps earlier parameters that were not given.
export function applyTechnique(plan, number, {technique, parameters = {}, from, to} = {}) {
  if (!Number.isSafeInteger(number) || number < 1 || number > plan.scenes.length) throw new Error(`장면 번호는 1부터 ${plan.scenes.length}까지입니다.`);
  const scene = plan.scenes[number - 1];
  if (technique === "default" || findTechnique("camera", technique)) {
    if (Object.keys(parameters).length || from !== undefined || to !== undefined) {
      throw new PlanError("INVALID_PARAMETER", `Camera move ${technique} spans the whole scene and takes no parameters.`);
    }
    if (technique === "default") delete scene.technique;
    else scene.technique = technique;
    return plan;
  }
  const entry = findTechnique("effect", technique);
  if (!entry) {
    const ids = discoverTechniques().filter(item => ["camera", "effect"].includes(item.kind)).map(item => item.id).join(", ");
    throw new PlanError("UNKNOWN_TECHNIQUE", `${technique} cannot be applied to a scene. Use one of: ${ids}, default. Editing techniques such as match-cut are guidance in studio guide.`);
  }
  const engine = projectEngine(plan);
  if (!entry.engines.includes(engine)) {
    throw new PlanError("UNSUPPORTED_EFFECT", `${technique} renders only with ${entry.engines.join(", ")} but this project uses ${engine}. Set "engine": "${entry.engines[0]}" in video.json or pick one from studio techniques --engine ${engine}.`,
      {effect: technique, engine, eligible: entry.engines});
  }
  if (plan.schemaVersion !== planVersion) throw new PlanError("INVALID_PLAN", `Effects need scene plan v${planVersion}. Run studio migrate ${plan.slug} first.`);
  const unknown = Object.keys(parameters).filter(name => !Object.hasOwn(entry.parameters, name));
  if (unknown.length) throw new PlanError("INVALID_PARAMETER", `${technique} has no parameter ${unknown.join(", ")}. Use ${describeParameters(entry)}.`);
  const layerId = `${scene.id}-fx`;
  let layer = scene.layers?.find(item => item.id === layerId);
  if (!layer) {
    layer = {id: layerId, kind: "adjustment", effects: []};
    scene.layers = [...(scene.layers ?? []), layer];
  }
  const id = effectId(scene, technique);
  const previous = layer.effects.find(effect => effect.id === id);
  const effect = {id, kind: technique};
  for (const [field, seconds] of [["startFrame", from], ["endFrame", to]]) {
    const frame = seconds === undefined ? previous?.[field] : Math.round(Number(seconds) * plan.fps);
    if (frame !== undefined) effect[field] = frame;
  }
  // Effects with presets resolve defaults at render time, so a preset is not masked here.
  effect.parameters = {...(entry.presets ? {} : exampleParameters(entry)), ...previous?.parameters, ...parameters};
  layer.effects = previous ? layer.effects.map(item => item === previous ? effect : item) : [...layer.effects, effect];
  try { validatePlan(plan); } catch (error) {
    if (error.code === "INVALID_PARAMETER") error.message += `. Use ${describeParameters(entry)}.`;
    if (error.code === "INVALID_TIMING") error.message += `. Use --from/--to seconds within 0~${scene.frames / plan.fps}.`;
    throw error;
  }
  return plan;
}

function atomicJSON(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", {mode: 0o600, flag: "wx"});
    renameSync(temp, file);
  } finally { rmSync(temp, {force: true}); }
}

// Publish a populated lock directory atomically. A dead writer's unique marker
// can be removed without accidentally releasing a newer writer's lock.
function removeMarker(lock, marker) {
  rmSync(join(lock, marker), {force: true});
  try { rmdirSync(lock); } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

function withLock(project, work) {
  if (project.kind !== "prompt") throw new Error("프롬프트 프로젝트의 장면만 수정할 수 있습니다.");
  const lock = `${project.file}.lock`;
  const temp = mkdtempSync(join(dirname(project.file), ".lock-"));
  const marker = `${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(join(temp, marker), "", {mode: 0o600});
    if (existsSync(lock)) {
      let occupants;
      try { occupants = readdirSync(lock); } catch (error) { if (error.code !== "ENOENT") throw error; }
      const owner = occupants?.[0];
      if (owner && /^\d+-[a-f\d-]+$/.test(owner)) {
        try { process.kill(Number(owner.split("-")[0]), 0); } catch (error) {
          if (error.code === "ESRCH") removeMarker(lock, owner);
        }
      }
    }
    try { renameSync(temp, lock); } catch (error) {
      if (["EEXIST", "ENOTEMPTY", "EPERM", "ENOTDIR"].includes(error.code)) throw new Error("다른 수정 작업이 진행 중입니다. 완료 후 다시 시도하세요.");
      throw error;
    }
    try { return work(); } finally { removeMarker(lock, marker); }
  } finally { rmSync(temp, {recursive: true, force: true}); }
}

const fingerprint = plan => createHash("sha256").update(JSON.stringify(plan)).digest("hex");
function readHistory(file, current) {
  const history = existsSync(file) ? readJSON(file) : [];
  // A stopped process may have published only one half of a change or undo.
  if (history.length && isDeepStrictEqual(history.at(-1).before, current)) history.pop();
  return history;
}

function revise(project, transform, preview) {
  return withLock(project, () => {
    const current = readJSON(project.file);
    const plan = transform(globalThis.structuredClone(current));
    if (!plan || typeof plan !== "object") throw new Error("수정된 영상 계획이 필요합니다.");
    const context = loadProject(project, plan, {allowStaleNarration: true});
    if (isDeepStrictEqual(current, plan)) return {plan};
    const file = join(dirname(project.file), "history.json");
    const history = readHistory(file, current);
    const artifacts = preview?.(current, plan, context);
    try {
      if (!isDeepStrictEqual(readJSON(project.file), current)) throw new Error("프로젝트가 다른 편집기에서 변경되었습니다. 다시 시도하세요.");
      atomicJSON(file, [...history, {before: current, after: fingerprint(plan)}]);
      atomicJSON(project.file, plan);
    } catch (error) {
      if (artifacts) rmSync(dirname(artifacts.page), {recursive: true, force: true});
      throw error;
    }
    return {plan, ...artifacts};
  });
}

export const updatePlan = (project, transform) => revise(project, transform).plan;

export function undoPlan(project) {
  return withLock(project, () => {
    const current = readJSON(project.file);
    const file = join(dirname(project.file), "history.json");
    const history = readHistory(file, current);
    const last = history.at(-1);
    if (!last) throw new Error("되돌릴 수정 내역이 없습니다.");
    if (last.after !== fingerprint(current)) throw new Error("마지막 수정 이후 video.json이 직접 변경되었습니다. 현재 변경 사항을 확인하세요.");
    loadProject(project, last.before, {allowStaleNarration: true});
    // Keep the last transition until the next read observes the restored plan.
    // Replacing video.json is the only commit point for both forward edits and undo.
    atomicJSON(file, history);
    atomicJSON(project.file, last.before);
    return last.before;
  });
}

function compareScene(before, after, {assetsDir, copy}, number) {
  const root = resolve("out", before.slug, "revisions");
  mkdirSync(root, {recursive: true});
  const dir = mkdtempSync(join(root, `scene-${number}-`));
  const clips = [];
  try {
    for (const [name, plan] of [["before", before], ["after", after]]) {
      const scene = {...plan.scenes[number - 1]};
      delete scene.narration;
      const visual = {...plan, scenes: [scene], music: undefined, voiceover: undefined, narrationSync: undefined,
        logo: number === plan.scenes.length ? plan.logo : undefined};
      if (plan.requirements?.output) {
        const output = {...plan.requirements.output};
        delete output.audio;
        visual.requirements = {...plan.requirements, output};
      }
      const file = renderFFmpeg({plan: visual, copy, assetsDir, output: join(dir, name + ".mp4"),
        scale: 0.4, maxFrames: plan.fps * 6, sceneOffset: number - 1});
      clips.push({file, seconds: Number((scene.frames / plan.fps).toFixed(3))});
    }
    const page = join(dir, "index.html");
    const cards = clips.map(({seconds}, i) => `<section><h2>수정 ${i ? "후" : "전"}</h2><video controls muted playsinline preload="metadata" src="${i ? "after" : "before"}.mp4"></video><p>장면 길이 ${seconds}초</p></section>`).join("\n");
    writeFileSync(page, `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>장면 ${number} 수정 비교</title>
<style>body{background:#f6f4ef;color:#222;font:1rem/1.5 system-ui,sans-serif;margin:0}main{max-width:75rem;margin:auto;padding:clamp(1rem,4vw,4rem)}.clips{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:1.2rem}video{display:block;width:100%;max-height:60vh;background:#10171c}button{padding:.6rem 1rem;font:inherit;cursor:pointer}</style>
<main><h1>장면 ${number} 수정 비교</h1><p>각 장면의 처음 최대 6초를 FFmpeg로 렌더한 무음 미리보기입니다.</p><button type="button">두 영상 처음부터 재생</button><div class="clips">${cards}</div></main>
<script>document.querySelector('button').onclick=()=>{for(const video of document.querySelectorAll('video')){video.currentTime=0;video.play().catch(()=>{})}}</script></html>`, {mode: 0o600});
    return {before: clips[0].file, after: clips[1].file, page};
  } catch (error) { rmSync(dir, {recursive: true, force: true}); throw error; }
}

export function editScene(project, number, {seconds, addSeconds, technique, compare = true} = {}) {
  if (seconds !== undefined && addSeconds !== undefined) throw new Error("seconds와 addSeconds는 한 번에 하나만 지정하세요.");
  if (seconds === undefined && addSeconds === undefined && technique === undefined) throw new Error("장면 길이 또는 기법을 지정하세요.");
  return revise(project, plan => {
    if (!Number.isSafeInteger(number) || number < 1 || number > plan.scenes.length) throw new Error(`장면 번호는 1부터 ${plan.scenes.length}까지입니다.`);
    const scene = plan.scenes[number - 1];
    const value = seconds ?? addSeconds;
    if (value !== undefined) {
      if (!["string", "number"].includes(typeof value) || !String(value).trim() || !Number.isFinite(Number(value))) throw new Error("초 단위 숫자를 입력하세요.");
      const delta = Math.round(Number(value) * plan.fps);
      scene.frames = seconds !== undefined ? delta : scene.frames + delta;
      if (!Number.isSafeInteger(scene.frames) || scene.frames < 1) throw new Error("장면 길이는 한 프레임 이상이어야 합니다.");
      // narrate writes these captions again, so the ones past a shorter ending must not block the edit.
      if (plan.narrationSync && scene.captions) {
        scene.captions = scene.captions.filter(cue => cue.startFrame < scene.frames)
          .map(cue => ({...cue, endFrame: Math.min(cue.endFrame, scene.frames)}));
        if (!scene.captions.length) delete scene.captions;
      }
    }
    if (technique !== undefined) applyTechnique(plan, number, {technique});
    return plan;
  }, compare ? (before, after, context) => compareScene(before, after, context, number) : undefined);
}
