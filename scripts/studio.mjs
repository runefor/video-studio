import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { recommendTechniques } from "../src/prompt/techniques.mjs";
import { planBrief } from "./brief.mjs";
import { engineName, runProject } from "./render-project.mjs";
import { runEngine } from "./engine.mjs";
import { createProject, findProject, isTaken, listProjects, loadProject, readJSON, setSceneTechnique } from "./projects.mjs";

const usage = `npm run studio -- make "프롬프트" [--engine ffmpeg|hyperframes|remotion] [--draft]
                  make --file <brief.txt|-> [--slug video-01] [--format portrait|landscape|square]
                       [--seconds 12] [--fps 25|30] [--style cinema|editorial|bold] [--technique <ID>]
                       [--media <자료 폴더>] [--template product|event|highlights] [--choices]
                  compare <slug> | choose <slug> A|B [--id <시안 ID>] [--draft]
                  edit <slug> <장면 번호> [--seconds <초> | --add-seconds <초>] [--technique <ID>] [--no-compare]
                  undo <slug> | review <slug> [--file <MP4>]
                  guide "[요청]" [--project <slug>] [--search <공개 검색어>] [--pin <URL>] [--board <ID>] [--offline] [--no-clips] [--json]
                  apply <slug> <장면 번호> <locked|push-in|pull-back|pan-right|default>
                  list | preview <slug> [--engine <engine>] | render <slug> [variant] [engine options]
                  new hyperframes <slug> [init options] | new remotion <slug>`;
const string = {type: "string"};
async function compare(project) {
  const {createChoices} = await import("./choices.mjs");
  const {id, a, b, page, seconds} = await createChoices(project);
  console.log(`A/B 시안 · ${seconds}초\n  A ${a}\n  B ${b}\n  ${page}\n  npm run studio -- choose ${project.slug} A --id ${id}`);
}

async function main([command, ...args]) {
  if (!command || command === "help" || command === "--help") return console.log(usage);
  if (["compare", "choose", "edit", "undo", "review"].includes(command)) {
    const options = {
      choose: {id: string, draft: {type: "boolean"}},
      edit: {seconds: string, "add-seconds": string, technique: string, "no-compare": {type: "boolean"}},
      review: {file: string},
    }[command] ?? {};
    const {values, positionals} = parseArgs({args, allowPositionals: true, options});
    const [slug, item] = positionals;
    if (positionals.length !== (["choose", "edit"].includes(command) ? 2 : 1)) throw new Error(usage);
    const project = findProject(slug);
    if (project.kind !== "prompt") throw new Error("프롬프트로 만든 프로젝트를 선택하세요.");
    if (command === "compare") return compare(project);
    if (command === "choose") {
      const {choose} = await import("./choices.mjs");
      const selection = await choose(project, item.toLowerCase(), {id: values.id});
      console.log(`${slug} · ${selection.choice.toUpperCase()}안 선택`);
      if (!values.draft) return runProject(project, "render", []);
      return;
    }
    if (command === "review") {
      const {reviewMobile} = await import("./mobile-review.mjs");
      return console.log(JSON.stringify(await reviewMobile(loadProject(project), values.file), null, 2));
    }
    const {editScene, undoPlan} = await import("./history.mjs");
    if (command === "undo") {
      undoPlan(project);
      return console.log(`${slug} · 이전 장면표로 복원했습니다.`);
    }
    const result = editScene(project, Number(item), {
      seconds: values.seconds, addSeconds: values["add-seconds"], technique: values.technique, compare: !values["no-compare"],
    });
    console.log(`${slug} · ${item}번 장면 수정`);
    if (result.page) console.log(`수정 전후 비교 · ${result.page}`);
    return;
  }
  if (command === "guide") {
    if (args.includes("--help")) return console.log(usage);
    return (await import("./guide.mjs")).guide(args);
  }
  if (command === "apply") {
    if (args.length !== 3) throw new Error(usage);
    const [slug, scene, technique] = args;
    setSceneTechnique(findProject(slug), Number(scene), technique);
    return console.log(`${slug} · 장면 ${scene} · ${technique}\n  npm run studio -- preview ${slug}`);
  }
  if (command === "make") {
    const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
      slug: string, engine: string, file: string, seconds: string, format: string, fps: string, style: string, technique: string,
      media: string, template: string, choices: {type: "boolean"}, draft: {type: "boolean"}, help: {type: "boolean"},
    }});
    if (values.help) return console.log(usage);
    if (values.file !== undefined && positionals.length) throw new Error("Supply a prompt or --file, one at a time.");
    const prompt = values.file === undefined ? positionals.join(" ") : readFileSync(values.file === "-" ? 0 : values.file, "utf8");
    let brief;
    let assets = [];
    if (values.media !== undefined || values.template !== undefined) {
      if (values.media !== undefined) {
        if (!values.media.trim()) throw new Error("--media에 자료 폴더 경로를 지정하세요.");
        const {scanMediaFolder} = await import("./media-folder.mjs");
        const scan = scanMediaFolder(values.media);
        for (const note of scan.notes) console.log(note);
        assets = scan.assets;
        if (!assets.length) throw new Error("폴더에서 읽을 수 있는 사진이나 영상을 찾지 못했습니다.");
      }
      const {buildStoryboard} = await import("./storyboard.mjs");
      const board = buildStoryboard(prompt, values, assets);
      brief = board.brief;
      console.log(`템플릿 · ${brief.template}`);
      for (const note of board.notes) console.log(note);
    } else {
      brief = planBrief(prompt, values);
    }
    if (values.technique !== undefined) {
      for (const scene of brief.scenes) scene.technique = values.technique;
    }
    const project = createProject(brief, engineName(values.engine), values.slug, assets);
    console.log(`Project ${project.slug}\n  ${project.file}\n  public/${project.slug}/copy.md\n  npm run studio -- render ${project.slug}`);
    const picks = recommendTechniques(prompt, 2).map(item => item.name);
    console.log(`기법 후보 · ${picks.join(" / ")}\n  npm run studio -- guide --project ${project.slug}`);
    if (values.draft) return;
    if (values.media !== undefined || values.choices) return compare(project);
    await runProject(project, "render", []);
    return;
  }
  if (command === "list") {
    for (const {kind, slug, file} of listProjects()) {
      const variants = kind === "remotion" ? Object.entries(readJSON(file).compositions).map(([key, id]) => `${key} -> ${id}`).join(", ") : "";
      console.log(`${kind.padEnd(12)} ${slug}  ${variants}`.trimEnd());
    }
    return;
  }
  const [first, second, ...rest] = args;
  if (command === "new" && second && ["hyperframes", "remotion"].includes(first)) {
    if (isTaken(second)) throw new Error(`Project or local files already exist: ${second}`);
    if (first === "remotion") {
      return console.log(`For an editable prompt project: npm run studio -- make "..." --slug ${second} --engine remotion --draft\nFor custom React scenes: register src/projects/${second}/project.json and its compositions in src/Root.tsx.`);
    }
    const dir = join("hyperframes", second);
    runEngine(first, ["init", dir, "--non-interactive", "--skip-skills", ...rest]);
    const pkg = join(dir, "package.json");
    if (existsSync(pkg)) {
      const data = readJSON(pkg);
      data.scripts = {dev: "hyperframes preview", check: "hyperframes check", render: "hyperframes render"};
      writeFileSync(pkg, JSON.stringify(data, null, 2) + "\n");
    }
    return;
  }
  if (["preview", "render"].includes(command) && first) {
    return runProject(findProject(first), command, args.slice(1));
  }
  throw new Error(usage);
}
main(process.argv.slice(2)).catch(error => {
  const missingPackage = error.code === "MODULE_NOT_FOUND" || (error.code === "ENOENT" && error.path?.includes("node_modules"));
  console.error(missingPackage ? `Run npm ci to install the local browser engines and fonts.\n${error.message}` : error.message);
  process.exitCode = error.exitCode ?? 2;
});
