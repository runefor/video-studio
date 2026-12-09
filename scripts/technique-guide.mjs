import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => entities[c]);
const khronosModels = "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/";
const thumbnailSources = [
  "https://api.openverse.org/v1/images/",
  "https://i.pinimg.com/",
  khronosModels,
];

function externalUrl(value) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* A provider can return a missing or invalid URL. */ }
}

function clipUrl(file) {
  if (typeof file !== "string" || !/\.mp4$/i.test(file) || /[\\:\p{Cc}]/u.test(file)) return;
  const parts = file.replace(/^\.\//, "").split("/");
  if (parts.every(part => part && part !== "." && part !== "..")) return "./" + parts.map(encodeURIComponent).join("/");
}

function thumbnailUrl(item) {
  const thumbnail = externalUrl(item.thumbnail);
  if (!thumbnail) return;
  const url = new URL(thumbnail);
  const openverseThumb = /^\/v1\/images\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/thumb\/?$/i;
  if (url.origin === "https://api.openverse.org" && openverseThumb.test(url.pathname)) return thumbnail;
  if (url.origin === "https://i.pinimg.com" && /pinterest/i.test(item.source)) return thumbnail;
  if (thumbnail.startsWith(khronosModels)) return thumbnail;
}

const categories = { camera: "카메라", lighting: "조명·색", material: "재질", vfx: "VFX", "3d": "3D" };

function techniqueCard(technique, clips) {
  const { id, name, description, useWhen, prompt, applicable, category, engines, parameters, provenance, cost, command } = technique;
  const url = Object.hasOwn(clips, id) && clipUrl(clips[id]);
  const facts = [["분류", categories[category] ?? category], ["파라미터", parameters], ["지원 엔진", engines?.join(", ")],
    ["예시 영상", url && "로컬 FFmpeg로 만든 합성 예시"], ["출처", provenance], ["렌더 비용", cost]]
    .filter(([, value]) => value).map(([term, value]) => `<dt>${term}</dt><dd>${escape(value)}</dd>`).join("");
  return `<article class="technique">
    <header><h3>${escape(name)}</h3><span class="mode">${applicable ? "바로 적용 가능" : "연출 학습용"}</span></header>
    ${url ? `<video controls playsinline preload="metadata" aria-label="${escape(name)} 미리보기" src="${escape(url)}"></video>` : ""}
    ${description ? `<p>${escape(description)}</p>` : ""}
    ${useWhen ? `<dl><dt>어울리는 장면</dt><dd>${escape(useWhen)}</dd></dl>` : ""}
    ${prompt ? `<dl class="example"><dt>이렇게 요청해 보세요</dt><dd>${escape(prompt)}</dd></dl>` : ""}
    ${facts ? `<dl class="facts">${facts}</dl>` : ""}
    ${command ? `<dl><dt>적용 예시</dt><dd><code>${escape(command)}</code></dd></dl>` : ""}
  </article>`;
}

function referenceLink(item, withCredit) {
  const url = externalUrl(item.url);
  if (!url) return "";
  const title = item.title || new URL(url).hostname;
  const credit = withCredit && [item.source, item.artist && `제작 ${item.artist}`, item.license].filter(Boolean).join(" · ");
  const thumbnail = withCredit && thumbnailUrl(item);
  const image = thumbnail
    ? `<img src="${escape(thumbnail)}" alt="${escape(title)} 미리보기" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : "";
  return `<li><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${image}${escape(title)}</a>
    ${credit ? `<small>${escape(credit)}</small>` : ""}
    ${withCredit && item.tip ? `<p class="tip"><b>감상 포인트</b> ${escape(item.tip)}</p>` : ""}</li>`;
}

const css = `
:root{color-scheme:light;font-family:"Noto Sans CJK KR","Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#202a27;background:#f8f7f2;line-height:1.65}
*{box-sizing:border-box}body{margin:0}main{max-width:75rem;margin:auto;padding:clamp(1.2rem,5vw,4.5rem)}
h1,h2,h3,p,dl,dd,ul{margin:0}h1,h2,h3{font-family:"Noto Serif CJK KR","AppleMyungjo",serif;line-height:1.3;word-break:keep-all}
h1{font-size:clamp(2.3rem,7vw,5.3rem);letter-spacing:-.055em}h2{font-size:clamp(1.5rem,4vw,2.4rem);letter-spacing:-.035em}
h3{font-size:1.35rem}a{color:#17523c;text-underline-offset:.2em}a:focus-visible,video:focus-visible{outline:3px solid #b34225;outline-offset:3px}
.intro{border-top:.45rem solid #234f3d;padding-top:1.8rem}.query{margin-top:1rem;max-width:65ch;font-size:1.15rem;white-space:pre-wrap}
nav{display:flex;flex-wrap:wrap;gap:1rem;margin-top:1.3rem}section{margin-top:3rem}section>h2{margin-bottom:1.2rem}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,21rem),1fr));gap:1.35rem}
.technique{padding:1.3rem;border:1px solid #b9bdb1;background:#fffef9;min-width:0}.technique header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:.6rem}
.mode,dt,small{font-size:.84rem;color:#3e554a}.mode{font-weight:650}p,dd,li,.mode{overflow-wrap:anywhere}.technique p,.technique dl{margin-top:1rem}
dt{font-weight:700}dd{white-space:pre-line}.facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:.15rem .8rem}code{overflow-wrap:anywhere}.example{border-left:.2rem solid #b75e39;padding-left:.8rem}.technique video{display:block;margin-top:1rem;width:100%;max-height:20rem;background:#16211d}
.references{border-top:1px solid #b9bdb1;padding-top:2rem}.references h3{margin:1.4rem 0 .65rem}.references ul{list-style:none;padding:0}
.references li{min-width:0}.references small{display:block}.references p{margin:.65rem 0;color:#44554e}.tip b{font-size:.87rem}
.references ul.grid>li{border-top:1px solid #b9bdb1;padding:.75rem 0}.references img{display:block;max-width:100%;height:9rem;object-fit:contain;object-position:left center;margin-bottom:.5rem}
@media(max-width:34rem){.technique{padding:1rem}section{margin-top:2rem}}
`;

export function writeGuide({ directory, query, techniques = [], recommended = [], references = {}, clips = {} }) {
  const selected = new Set(recommended.map(t => t.id));
  const remaining = techniques.filter(t => !selected.has(t.id));
  const curated = (references.curated ?? []).map(item => referenceLink(item, true)).join("");
  const items = references.items ?? [];
  const pins = items.filter(item => item.kind === "저장한 핀").map(item => referenceLink(item, true)).join("");
  const sources = items.filter(item => item.kind !== "저장한 핀").map(item => referenceLink(item, true)).join("");
  const keyword = references.keyword ? `<p>공개 자료 검색어 <b>${escape(references.keyword)}</b></p>` : "";
  const searches = (references.searches ?? []).map(item => referenceLink(item, false)).join("");
  const notes = (references.notes ?? []).map(note => `<p>${escape(note)}</p>`).join("");
  const sections = [
    ["recommended", "추천 기법", recommended],
    ["catalog", recommended.length ? "다른 제작 기법" : "제작 기법", remaining],
  ].filter(([, , items]) => items.length).map(([id, title, items]) => ({
    id, title, content: `<div class="grid">${items.map(t => techniqueCard(t, clips)).join("")}</div>`,
  }));
  if (curated || pins || sources || searches || notes || keyword) {
    const list = (title, links, grid = true) => links ? `<div><h3>${title}</h3><ul class="${grid ? "grid" : ""}">${links}</ul></div>` : "";
    sections.push({ id: "references", title: "레퍼런스", content:
      keyword + list("선정 작품", curated) + list("직접 추가한 핀", pins) + list("온라인에서 찾은 자료", sources) + list("더 찾아보기", searches, false) + notes });
  }
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src ${thumbnailSources.join(" ")}; media-src 'self' file:; base-uri 'none'; form-action 'none'">
<title>영상 기법 가이드</title><style>${css}</style></head><body><main>
<header class="intro"><h1>영상 기법 가이드</h1>${query ? `<p class="query">${escape(query)}</p>` : ""}
<nav aria-label="가이드 목차">${sections.map(({id, title}) => `<a href="#${id}">${title}</a>`).join("")}</nav></header>
${sections.map(({id, title, content}) => `<section id="${id}" class="${id}"><h2>${title}</h2>${content}</section>`).join("")}
</main></body></html>`;
  const root = resolve(directory);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const target = join(root, "index.html");
  const temp = join(root, `.guide-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, html, { mode: 0o600, flag: "wx" });
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
  return target;
}
