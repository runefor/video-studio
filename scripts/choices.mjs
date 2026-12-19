import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadProject, readJSON } from "./projects.mjs";
import { isDeepStrictEqual } from "node:util";
import { findTechnique } from "../src/prompt/techniques.mjs";
import { renderFFmpeg, rendererFingerprint } from "./render-ffmpeg.mjs";
import { applyTechnique, effectId, updatePlan } from "./history.mjs";
import { collectSequenceAssets } from "./sequence-assets.mjs";

const options = {
  a: {name: "가까이 보고 멈추기", summary: "첫 장면은 중앙으로 다가가고 다음 장면은 구도를 고정합니다.", moves: ["push-in", "locked"]},
  b: {name: "옆으로 훑고 넓히기", summary: "첫 장면은 오른쪽으로 훑고 다음 장면은 뒤로 물러나 주변을 보여줍니다.", moves: ["pan-right", "pull-back"]},
};

// A targeted change compares the current plan (A) against one scene with one
// technique applied (B). Media, copy, timing and audio stay identical.
function variant(plan, letter, change) {
  if (change) return letter === "a" ? plan : applyTechnique(structuredClone(plan), change.scene, change);
  const moves = options[letter].moves;
  return {...plan, scenes: plan.scenes.map((scene, index) => ({...scene, technique: moves[index % moves.length]}))};
}

// Copy is small enough to hash in full. Device, inode, size and nanosecond change
// times detect replaced/edited media without re-reading hours of source video.
// The renderer fingerprint covers FFmpeg upgrades, adapter code and font changes.
function sourceKey({plan, copy, assetsDir}) {
  const hash = createHash("sha256").update(rendererFingerprint()).update(JSON.stringify(copy)).update(readFileSync(join(assetsDir, "copy.md")));
  const files = new Set([plan.logo, plan.music, plan.voiceover,
    ...plan.scenes.map(scene => scene.image ?? scene.video),
    ...collectSequenceAssets(plan, assetsDir)]);
  for (const name of [...files].filter(Boolean).sort()) {
    const stat = statSync(join(assetsDir, name), {bigint: true});
    hash.update(JSON.stringify([name, ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)]));
  }
  return hash.digest("hex");
}

const planKey = (plan, source) => createHash("sha256").update(source).update(JSON.stringify(plan)).digest("hex");
const manifestPath = project => join(dirname(project.file), "choices.json");
const stale = () => new Error("비교 영상을 만든 뒤 프로젝트나 렌더 환경(장면표, 문구, 소재, FFmpeg)이 바뀌었습니다. 현재 소스로 두 안을 다시 만들어 주세요.");

// Labels for a targeted change. The plan schema has already validated every value shown.
function changeTarget(plan, change) {
  const after = variant(plan, "b", change);
  const scene = after.scenes[change.scene - 1];
  const effect = scene.layers?.flatMap(layer => layer.effects ?? []).find(item => item.id === effectId(scene, change.technique));
  return {after, scene, effect};
}

function changeOptions(plan, change) {
  const {effect} = changeTarget(plan, change);
  const entry = findTechnique(effect ? "effect" : "camera", change.technique);
  const settings = effect ? Object.entries(effect.parameters).map(([name, value]) => `${name}=${value}`).join(" ") : "";
  return {
    a: {name: "현재 장면표", summary: `장면 ${change.scene}을 지금 설정 그대로 둡니다.`},
    b: {name: entry?.name ?? "엔진 기본 연출", summary: `장면 ${change.scene}에만 ${change.technique} ${settings}을 적용합니다. 나머지는 A와 같습니다.`},
  };
}

function comparisonPage(slug, id, labels, range) {
  const cards = Object.entries(labels).map(([letter, option]) => `<article>
<h2>${letter.toUpperCase()} · ${option.name}</h2><p>${option.summary}</p>
<video controls playsinline preload="metadata" ${letter === "b" ? "muted" : ""} src="${letter}.mp4"></video>
<code>npm run studio -- choose ${slug} ${letter} --id ${id}</code></article>`).join("\n");
  return `<!doctype html>
<html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>A/B 연출 비교</title>
<style>body{margin:0 auto;padding:3vw;max-width:1440px;background:#f4f0e7;color:#211d19;font:1rem/1.6 system-ui,sans-serif}h1,h2{line-height:1.2}button{font:inherit;padding:.5em 1em;cursor:pointer}main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2rem}video{display:block;width:100%;max-height:62vh;background:#151311}code{display:block;margin:1em 0;overflow-wrap:anywhere} @media(max-width:700px){main{grid-template-columns:1fr;gap:0}}</style>
<h1>같은 장면, 두 가지 연출</h1><p>${range}의 저해상도 FFmpeg 미리보기입니다. 동시에 재생하면 A의 소리만 들립니다.</p>
<button type="button">두 안 처음부터 재생</button><main>${cards}</main>
<script>document.querySelector("button").onclick=()=>{const videos=document.querySelectorAll("video");videos[1].muted=true;videos.forEach(video=>{video.currentTime=0;video.play().catch(()=>{});});};</script></html>`;
}

export function createChoices(project, {seconds = 4, change} = {}) {
  if (project.kind !== "prompt") throw new Error("프롬프트 프로젝트에서 A/B 연출을 비교할 수 있습니다.");
  if (!change && (!Number.isFinite(seconds) || seconds < 3 || seconds > 5)) throw new Error("비교 구간은 3~5초로 설정하세요.");
  const inputs = loadProject(project);
  const {plan} = inputs;
  const source = sourceKey(inputs);
  const base = planKey(plan, source);
  let startFrame = 0, maxFrames, labels = options;
  if (change) {
    // Preview the changed interval itself: the effect window, or the whole scene for a camera move.
    const {after, scene, effect} = changeTarget(plan, change);
    if (isDeepStrictEqual(after, plan)) throw new Error("이미 적용된 설정입니다. 다른 기법이나 값을 고르세요.");
    const start = effect?.startFrame ?? 0;
    startFrame = plan.scenes.slice(0, change.scene - 1).reduce((total, s) => total + s.frames, start);
    maxFrames = Math.min((effect?.endFrame ?? scene.frames) - start, Math.round(5 * plan.fps));
    labels = changeOptions(plan, change);
  } else {
    maxFrames = Math.min(Math.round(seconds * plan.fps), plan.scenes.reduce((total, s) => total + s.frames, 0));
  }
  seconds = maxFrames / plan.fps;
  const range = change ? `${(startFrame / plan.fps).toFixed(2)}~${((startFrame + maxFrames) / plan.fps).toFixed(2)}초 구간` : `처음 ${seconds.toFixed(2)}초`;
  const id = randomUUID();
  const root = resolve("out", project.slug, "choices");
  mkdirSync(root, {recursive: true});
  const staging = mkdtempSync(join(root, ".build-"));
  const dir = join(root, id);
  const manifest = manifestPath(project);
  const pending = manifest + "." + id;
  const variants = {};
  let published = false;
  try {
    for (const letter of ["a", "b"]) {
      const candidate = variant(plan, letter, change);
      variants[letter] = planKey(candidate, source);
      renderFFmpeg({...inputs, plan: candidate, output: join(staging, letter + ".mp4"), scale: 1 / 3, maxFrames, startFrame});
    }
    writeFileSync(join(staging, "index.html"), comparisonPage(plan.slug, id, labels, range));
    const current = loadProject(project);
    if (planKey(current.plan, sourceKey(current)) !== base) throw stale();
    writeFileSync(pending, JSON.stringify({id, base, variants, seconds, startFrame, change}) + "\n", {flag: "wx", mode: 0o600});
    renameSync(staging, dir);
    published = true;
    renameSync(pending, manifest);
    return {id, a: join(dir, "a.mp4"), b: join(dir, "b.mp4"), page: join(dir, "index.html"), seconds, startFrame};
  } catch (error) {
    if (published) rmSync(dir, {recursive: true, force: true});
    throw error;
  } finally {
    rmSync(staging, {recursive: true, force: true});
    rmSync(pending, {force: true});
  }
}

export async function choose(project, choice, {id} = {}) {
  if (project.kind !== "prompt") throw new Error("프롬프트 프로젝트에서 A/B 연출을 선택할 수 있습니다.");
  if (!Object.hasOwn(options, choice)) throw new Error("연출을 a 또는 b로 선택하세요.");
  const manifest = manifestPath(project);
  if (!existsSync(manifest)) throw new Error("먼저 이 프로젝트의 A/B 비교 영상을 만드세요.");
  let selected;
  await updatePlan(project, current => {
    const saved = readJSON(manifest);
    if (id !== undefined && saved.id !== id) throw new Error("이 비교 페이지는 이전 버전입니다. 최신 비교 페이지를 열어 주세요.");
    if (!/^[0-9a-f-]{36}$/.test(saved.id) || !existsSync(resolve("out", project.slug, "choices", saved.id, choice + ".mp4"))) {
      throw new Error("비교 영상 파일이 없습니다. 두 안을 다시 만들어 주세요.");
    }
    const source = sourceKey(loadProject(project, current));
    const now = planKey(current, source);
    if (![saved.base, saved.variants.a, saved.variants.b].includes(now)) throw stale();
    if (saved.change && choice === "a" && now === saved.variants.b) {
      throw new Error(`B안이 이미 적용되어 있습니다. undo ${project.slug}로 A안을 복원하세요.`);
    }
    const next = variant(current, choice, saved.change);
    if (planKey(next, source) !== saved.variants[choice]) throw stale();
    selected = {id: saved.id, choice};
    return now === saved.variants[choice] ? current : next;
  });
  return selected;
}
