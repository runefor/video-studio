import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { recommendTechniques } from "../src/prompt/techniques.mjs";
import { planBrief } from "./brief.mjs";
import { runEngine } from "./engine.mjs";
import { createProject, findProject, isTaken, listProjects, loadProject, readJSON, setSceneTechnique } from "./projects.mjs";

const usage = `npm run studio -- make "프롬프트" [--engine ffmpeg|hyperframes|remotion] [--draft]
                  make --file <brief.txt|-> [--slug video-01] [--format portrait|landscape|square]
                       [--seconds 12] [--fps 25|30] [--style cinema|editorial|bold] [--technique <ID>]
                  guide "[요청]" [--project <slug>] [--search <공개 검색어>] [--pin <URL>] [--board <ID>] [--offline] [--no-clips] [--json]
                  apply <slug> <장면 번호> <locked|push-in|pull-back|pan-right|default>
                  list | preview <slug> [--engine <engine>] | render <slug> [variant] [engine options]
                  new hyperframes <slug> [init options] | new remotion <slug>`;
const string = {type: "string"};
function engineName(name = "ffmpeg") {
  if (!["ffmpeg", "hyperframes", "remotion"].includes(name)) throw new Error(`Unknown engine: ${name}`);
  return name;
}

async function runProject(project, cmd, args) {
  const {slug, kind, file} = project;
  if (kind === "hyperframes") {
    const dir = dirname(file);
    if (cmd === "preview") return runEngine(kind, ["preview", dir, ...args]);
    mkdirSync("out", {recursive: true});
    return runEngine(kind, ["render", dir, "-o", `out/${slug}.mp4`, ...args]);
  }
  if (kind === "remotion") {
    if (cmd === "preview") return runEngine(kind, ["studio", ...args]);
    const manifest = readJSON(file);
    const variant = args[0] && !args[0].startsWith("-") ? args.shift() : manifest.default;
    if (!Object.hasOwn(manifest.compositions, variant)) throw new Error(`Unknown variant: ${variant}. Run studio list.`);
    mkdirSync(join("out", slug), {recursive: true});
    return runEngine(kind, ["render", manifest.compositions[variant], `out/${slug}/${variant}.mp4`, ...args]);
  }

  // Consume our --engine option and pass native flags to the selected renderer unchanged.
  const engineIndex = args.findIndex(arg => arg === "--engine" || arg.startsWith("--engine="));
  let selected;
  if (engineIndex !== -1) {
    const arg = args[engineIndex];
    selected = arg === "--engine" ? args.splice(engineIndex, 2)[1] : args.splice(engineIndex, 1)[0].slice(9);
    if (!selected) throw new Error("--engine needs ffmpeg, hyperframes or remotion");
  }
  const inputs = loadProject(project);
  const engine = engineName(selected ?? inputs.plan.engine);
  const preview = cmd === "preview";
  const output = resolve("out", slug, `${engine}${preview ? "-preview" : ""}.mp4`);
  mkdirSync(dirname(output), {recursive: true});
  if (engine === "ffmpeg") {
    if (args.length) throw new Error("FFmpeg uses video.json for its render settings.");
    const {renderFFmpeg} = await import("./render-ffmpeg.mjs");
    await renderFFmpeg({...inputs, output, scale: preview ? 0.5 : 1});
  } else if (engine === "hyperframes") {
    const {renderHyperframes} = await import("./render-hyperframes.mjs");
    await renderHyperframes({...inputs, output, preview, engineArgs: args});
  } else {
    const entry = "src/prompt/index.tsx";
    const props = `--props=${file}`;
    runEngine(engine, preview ? ["studio", entry, props, ...args] : ["render", entry, "PromptVideo", output, props, ...args]);
  }
  if (!preview || engine === "ffmpeg") console.log(output);
}

async function main([command, ...args]) {
  if (!command || command === "help" || command === "--help") return console.log(usage);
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
      draft: {type: "boolean"}, help: {type: "boolean"},
    }});
    if (values.help) return console.log(usage);
    if (values.file !== undefined && positionals.length) throw new Error("Supply a prompt or --file, one at a time.");
    const prompt = values.file === undefined ? positionals.join(" ") : readFileSync(values.file === "-" ? 0 : values.file, "utf8");
    const brief = planBrief(prompt, values);
    if (values.technique !== undefined) {
      for (const scene of brief.scenes) scene.technique = values.technique;
    }
    const project = createProject(brief, engineName(values.engine), values.slug);
    console.log(`Project ${project.slug}\n  ${project.file}\n  public/${project.slug}/copy.md\n  npm run studio -- render ${project.slug}`);
    const picks = recommendTechniques(prompt, 2).map(item => item.name);
    console.log(`기법 후보 · ${picks.join(" / ")}\n  npm run studio -- guide --project ${project.slug}`);
    if (!values.draft) await runProject(project, "render", []);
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
