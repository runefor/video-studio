import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadProject, readJSON } from "./projects.mjs";
import { runEngine } from "./engine.mjs";

export function engineName(name = "ffmpeg") {
  if (!["ffmpeg", "hyperframes", "remotion"].includes(name)) throw new Error(`Unknown engine: ${name}`);
  return name;
}

export async function runProject(project, cmd, args) {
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
  if (!preview && inputs.plan.template) {
    const {reviewMobile} = await import("./mobile-review.mjs");
    const report = await reviewMobile(inputs, output);
    const reportFile = join(dirname(output), `${engine}-review.json`);
    writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
    console.log(`휴대폰 검수 · 확인할 항목 ${report.issues.length}개\n  ${reportFile}`);
    for (const issue of report.issues) console.log(`  ${issue.time ?? 0}s · ${issue.message}`);
  }
  return output;
}
