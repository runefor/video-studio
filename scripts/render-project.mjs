import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadProject } from "./projects.mjs";
import { runHyperframes } from "./engine.mjs";
import { projectEngine } from "./render-preflight.mjs";

export async function runProject(project, cmd, args) {
  const {slug, kind, file} = project;
  if (kind === "hyperframes") {
    const dir = dirname(file);
    if (cmd === "preview") return runHyperframes(["preview", dir, ...args]);
    mkdirSync("out", {recursive: true});
    return runHyperframes(["render", dir, "-o", `out/${slug}.mp4`, ...args]);
  }

  // Consume our --engine option and pass native flags to the selected renderer unchanged.
  const engineIndex = args.findIndex(arg => arg === "--engine" || arg.startsWith("--engine="));
  let selected;
  if (engineIndex !== -1) {
    const arg = args[engineIndex];
    selected = arg === "--engine" ? args.splice(engineIndex, 2)[1] : args.splice(engineIndex, 1)[0].slice(9);
    if (!selected) throw new Error("--engine needs ffmpeg or hyperframes");
  }
  const inputs = loadProject(project);
  const engine = projectEngine(inputs.plan, selected);
  const preview = cmd === "preview";
  const output = resolve("out", slug, `${engine}${preview ? "-preview" : ""}.mp4`);
  const {hashProjectInputs, portablePath, recordFile, writeRecord} = await import("./render-record.mjs");
  rmSync(recordFile(output), {force: true});
  const recordInputs = hashProjectInputs(project, inputs.plan);
  let editedFiles = [];
  if (engine === "ffmpeg") {
    if (args.length) throw new Error("FFmpeg uses video.json for its render settings.");
    const {renderFFmpeg} = await import("./render-ffmpeg.mjs");
    await renderFFmpeg({...inputs, output, scale: preview ? 0.5 : 1});
  } else {
    const {renderHyperframes} = await import("./render-hyperframes.mjs");
    ({editedFiles = []} = await renderHyperframes({...inputs, output, preview, engineArgs: args}) ?? {});
  }
  if (!preview || engine === "ffmpeg") {
    console.log(output);
    // HyperFrames preview is an interactive server with no output file, so it has no record.
    console.log(writeRecord({output, project, plan: inputs.plan, engine, stage: cmd,
      inputs: [...recordInputs, ...editedFiles.map(({file, sha256}) => ({role: "edited-snapshot", path: portablePath(file), sha256}))],
      command: [cmd, slug, "--engine", engine, ...args]}));
  }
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
