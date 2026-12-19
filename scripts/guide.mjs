import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { discoverTechniques, techniques, recommendTechniques } from "../src/prompt/techniques.mjs";
import { describeParameters, exampleParameters } from "./history.mjs";
import { findReferences } from "./references.mjs";
import { findProject, readJSON } from "./projects.mjs";
import { parseCopyTable } from "../src/shared/copy-table.mjs";
import { writeGuide } from "./technique-guide.mjs";

// Choose a generic, public search term locally. Brand names, private copy and filenames stay local.
function publicSubject(text, technique) {
  const subjects = [
    [/카페|커피|찻잔|라테|라떼|coffee|café|teacup/i, "teacup"],
    [/식물|정원|꽃|plant|garden|flower/i, "plant"],
    [/조명|램프|lamp|lighting/i, "lamp"],
    [/자동차|드라이브|\bcars?\b/i, "car"],
    [/신발|운동화|shoe|sneaker/i, "shoe"],
    [/풍경|여행|산책|landscape|travel/i, "landscape"],
    [/공연|축제|무대|concert|festival|stage/i, "concert stage"],
    [/요리|디저트|음식|food|dessert/i, "food photography"],
    [/인터뷰|인물|portrait|interview/i, "portrait photography"],
    [/시계|watch/i, "watch"],
  ];
  const editing = {"j-cut": "J cut dialogue editing", "l-cut": "L cut dialogue editing",
    "cut-on-action": "cut on action film", "match-cut": "match cut film",
    "pan-right": "panoramic composition", "push-in": "close up photography", "pull-back": "wide shot landscape"};
  return subjects.find(([re]) => re.test(text))?.[1] ?? editing[technique] ?? "cinematography";
}

// Film pages are stable starting points for studying movement even with search disabled.
function filmExamples(recommended) {
  const cutting = recommended.some(t => ["j-cut", "l-cut", "cut-on-action", "match-cut"].includes(t.id));
  return [
    {title: "Spring", url: "https://studio.blender.org/films/spring/", source: "Blender Studio", kind: "단편 영화",
      tip: "같은 인물이 화면에서 작게 보이는 숏과 크게 보이는 숏을 찾아보세요. 어느 쪽에서 장소를 먼저 읽게 되나요?"},
    cutting
      ? {title: "Big Buck Bunny", url: "https://studio.blender.org/films/big-buck-bunny/", source: "Blender Studio", kind: "단편 영화",
        tip: "인물이 움직이는 중간에 화면이 바뀌는 순간을 골라 보세요. 앞뒤 숏에서 움직임의 방향을 비교해 보세요."}
      : {title: "Coffee Run", url: "https://studio.blender.org/films/coffee-run/", source: "Blender Studio", kind: "단편 영화",
        tip: "피사체가 화면을 가로지를 때 테두리 가까운 사물과 먼 배경이 각각 어떻게 움직이는지 살펴보세요."},
  ];
}

// The model layer is a plan layer rather than a registry entry; see docs/architecture.md.
const hero3d = {
  id: "hero3d-model", name: "3D 모델 회전 · Hero3D", applicable: true, category: "3d", engines: ["hyperframes"],
  description: "로컬 GLB 모델을 WebGL2로 렌더하고 장면 동안 Y축으로 돌립니다. 재질은 GLB의 PBR 값(색, 금속성, 거칠기)을 씁니다.",
  useWhen: "제품이나 사물을 입체적으로 돌려 보여줄 때",
  parameters: "asset=models/*.glb rotationY=[-360~360, -360~360] passes=[color]",
  provenance: "motionmaxxing hero3d 런타임(Apache-2.0), Three.js(MIT) · NOTICE.md",
  cost: "높음 · Chromium/WebGL2 렌더 필요",
  command: `"layers": [{"id": "hero-main", "kind": "model", "asset": "models/hero.glb", "rotationY": [-25, 35]}]`,
};

// Executable details come from the render registry, so the guide never lists a
// parameter, engine or command that the renderer would reject.
function catalogue() {
  const registry = discoverTechniques();
  const advice = new Set(techniques.map(item => item.id));
  return [...techniques, ...registry.filter(entry => !advice.has(entry.id)), hero3d].map(item => {
    const entry = registry.find(candidate => candidate.id === item.id);
    if (!entry) return item;
    const example = Object.entries(exampleParameters(entry)).map(([name, value]) => ` --param ${name}=${value}`).join("");
    return {...item, applicable: true, category: entry.category ?? (entry.kind === "camera" ? "camera" : "vfx"),
      engines: entry.engines, parameters: describeParameters(entry) || "없음",
      provenance: entry.provenance ?? "이 저장소의 자체 구현 · 외부 코드나 에셋 없음",
      cost: entry.engines.includes("ffmpeg") ? "낮음 · FFmpeg 필터, 브라우저 불필요" : "높음 · 브라우저 렌더 필요",
      // Spatial cameras and presets are model-layer fields, not scene-wide `apply` techniques.
      command: entry.kind === "scene-preset" ? `"layers": [{"id": "set-1", "kind": "model", "preset": "${entry.id}"}]`
        : entry.kind === "camera-3d" ? `"layers": [{"id": "set-1", "kind": "model", "preset": "product-reveal", "camera": {"track": "${entry.id}"}}]`
          : `npm run studio -- apply <slug> <장면 번호> ${entry.id}${example}`};
  });
}

export async function guide(args) {
  const {positionals, values} = parseArgs({args, allowPositionals: true, options: {
    project: {type: "string"}, search: {type: "string"}, pin: {type: "string", multiple: true}, board: {type: "string"},
    offline: {type: "boolean"}, "no-clips": {type: "boolean"}, json: {type: "boolean"},
  }});
  const query = positionals.join(" ").trim();
  let subject = query;
  if (values.project) {
    const project = findProject(values.project);
    if (project.kind !== "prompt") throw new Error("프로젝트별 가이드는 프롬프트 프로젝트에서 사용할 수 있습니다.");
    if (!subject) {
      const plan = readJSON(project.file);
      const copy = parseCopyTable(readFileSync(join("public", project.slug, "copy.md"), "utf8"));
      subject = plan.scenes.flatMap(scene => [copy[scene.title], copy[scene.body]]).filter(Boolean).join(" ");
    }
  }
  const cards = catalogue();
  const recommended = recommendTechniques(subject).map(item => cards.find(card => card.id === item.id));
  const keyword = values.search ?? publicSubject(subject, recommended[0].id);
  const references = await findReferences(keyword, {pins: values.pin, board: values.board, offline: values.offline});
  const search = new URL("https://vimeo.com/search");
  search.searchParams.set("q", `${keyword} ${recommended[0].id.replaceAll("-", " ")}`);
  references.searches.push({title: "Vimeo 영상 예시", url: search.href});
  references.keyword = keyword;
  references.curated = filmExamples(recommended);
  mkdirSync("references", {recursive: true});
  const directory = mkdtempSync(join("references", "guide-"));
  let clips = {};
  if (!values["no-clips"]) {
    const {makeTechniqueClips} = await import("./technique-clips.mjs");
    try { clips = makeTechniqueClips(directory); }
    catch (error) { references.notes.push(`로컬 동작 예시를 만들 수 없었습니다. ${error.message}`); }
  }
  const path = writeGuide({directory, query: query || values.project, techniques: cards, recommended, references, clips});
  if (values.json) return console.log(JSON.stringify({path, keyword, recommended, references, clips}, null, 2));
  console.log(recommended.map(t => `${t.name} — ${t.useWhen}`).join("\n"));
  console.log(`레퍼런스 검색어 “${keyword}” · 수집한 자료 ${references.items.length}개\n${path}`);
}
