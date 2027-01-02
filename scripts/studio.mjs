import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { discoverTechniques, recommendTechniques } from "../src/prompt/techniques.mjs";
import { migratePlan, PlanError } from "../src/prompt/scene-schema.mjs";
import { heroModels } from "../src/prompt/hero-models.mjs";
import { planBrief } from "./brief.mjs";
import { runProject } from "./render-project.mjs";
import { engineName, preflightRender, projectEngine } from "./render-preflight.mjs";
import { runHyperframes } from "./engine.mjs";
import { createProject, findProject, isTaken, listProjects, loadProject, readJSON, setSceneTechnique } from "./projects.mjs";

const usage = `npm run studio -- make "프롬프트" [--engine ffmpeg|hyperframes] [--pacing even|reading] [--draft]
                  make --file <brief.txt|-> [--slug video-01] [--format portrait|landscape|square]
                       [--seconds 12] [--fps 25|30] [--style cinema|editorial|bold] [--technique <ID>]
                       [--pacing even|reading] [--media <자료 폴더>] [--template product|event|highlights] [--choices]
                  compare <slug> [--scene <장면 번호> --technique <ID> [--param <이름=값>]... [--from <초>] [--to <초>]]
                  choose <slug> A|B [--id <시안 ID>] [--draft]
                  edit <slug> <장면 번호> [--seconds <초> | --add-seconds <초>] [--technique <ID>] [--no-compare]
                  undo <slug> | review <slug> [--file <MP4>] | repair <slug> [--dry-run] [--json]
                  guide "[요청]" [--project <slug>] [--search <공개 검색어>] [--pin <URL>] [--board <ID>] [--offline] [--no-clips] [--json]
                  apply <slug> <장면 번호> <기법 ID|default> [--param <이름=값>]... [--from <초>] [--to <초>]
                  narrate <slug> [--voice <음성 이름>] [--json]
                  sound <slug> [--engine <engine>] [--music <public/<slug>/ 안의 파일> --music-source <출처> --music-license <라이선스>]
                        [--use-case <게시처>] [--swaps <swaps.json>] [--allow-download]
                  verify <slug> [--engine <engine>] [--json]
                  receive-motion <Motion 결과 폴더> --out <새 폴더>
                  render-motion <manifest.json> --out <새 폴더> [--profile png-sequence-rgba/1|png-sequence-rgb/1]
                                [--job-id <id>] [--concurrency <1..16>] [--derive-mov]
                                [--verify-editing] [--editing-policy strict-handoff/1|media-inspection/1] [--json]
                  place-sequence <slug> <장면 번호> <시퀀스 폴더> [--verification <verification.json> | --no-verification]
                                 [--overlay [--id <ID>] [--from <초>] [--to <초>] [--opacity <0~1>]] [--json]
                  techniques [--engine <engine>]
                  preflight <slug> [--engine <engine>] [--json] | migrate <slug>
                  list | preview <slug> [--engine <engine>] | render <slug> [engine options]
                  deliver <slug> --target editing|render-result [--engine ffmpeg|hyperframes]
                          [--profile png-sequence-rgb/1|png-sequence-rgba/1] [--derive-mov]
                          [--verify-editing] [--editing-policy strict-handoff/1|media-inspection/1] [--out <폴더>] [--no-verify]
                  render-segmented <slug> [--fps 25|30|60] [--width <px> --height <px> | --4k]
                          [--mode native|fps-convert|interpolate] [--interpolator mci|blend|<tool>]
                          [--upscale none|lanczos|bicubic] [--max-segment-frames <N>] [--max-segment-mb <MiB>]
                          [--no-resplit] [--compare-modes] [--out <폴더>] [--json]
                  markers map <spec.json> --out <dir> [--fps <num|num/den>] [--json]
                  markers analyze <audio.wav> --out <spec.json> --audio-source <출처> --audio-license <라이선스>
                          [--id <id>] [--source-id <id>] [--threshold <0.05..1>] [--min-gap <sec>] [--json]
                  markers compare <spec.json> --out <dir> [--engine ffmpeg|motion] [--width <px>] [--height <px>]
                          [--fps <num|num/den>] [--audio <audio.wav> --audio-source <출처> --audio-license <라이선스>] [--json]
                  new hyperframes <slug> [init options]`;
const string = {type: "string"};
const techniqueOptions = {param: {type: "string", multiple: true}, from: string, to: string};
// --param name=value pairs. Numeric text becomes a number; the plan schema checks each rule.
function techniqueSettings(values) {
  const parameters = {};
  for (const pair of values.param ?? []) {
    const [, name, value] = /^([^=]+)=(.*)$/.exec(pair) ?? [];
    if (!name) throw new Error("--param은 이름=값 형식으로 입력하세요. 예: --param opacity=0.3");
    parameters[name] = value.trim() && Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return {parameters, from: values.from, to: values.to};
}
async function compare(project, change) {
  const {createChoices} = await import("./choices.mjs");
  const {id, a, b, page, seconds, startFrame} = await createChoices(project, {change});
  const range = startFrame ? `${seconds}초 (${startFrame}프레임부터)` : `${seconds}초`;
  if (!change) console.log("안을 선택하면 모든 장면의 카메라 기법이 그 안의 것으로 바뀝니다.");
  console.log(`A/B 시안 · ${range}\n  A ${a}\n  B ${b}\n  ${page}\n  npm run studio -- choose ${project.slug} A --id ${id}`);
}

function noteStaleNarration(project) {
  if (loadProject(project, undefined, {allowStaleNarration: true}).staleNarration) {
    console.log(`내레이션이 바뀐 장면표와 맞지 않습니다. 렌더하기 전에 다시 만드세요.\n  npm run studio -- narrate ${project.slug}`);
  }
}

async function main([command, ...args]) {
  if (!command || command === "help" || command === "--help") return console.log(usage);
  if (command === "receive-motion") {
    const {positionals, values} = parseArgs({args, allowPositionals: true, options: {out: string}});
    if (positionals.length !== 1 || !values.out?.trim()) throw new Error(usage);
    const {receiveMotionResult} = await import("./motion-result.mjs");
    return console.log(await receiveMotionResult(positionals[0], values.out));
  }
  if (command === "render-motion") {
    const {positionals, values} = parseArgs({args, allowPositionals: true, options: {
      out: string, profile: string, "job-id": string, concurrency: string,
      "derive-mov": {type: "boolean"}, "verify-editing": {type: "boolean"},
      "editing-policy": string, json: {type: "boolean"},
    }});
    if (positionals.length !== 1 || !values.out?.trim()) throw new Error(usage);
    const {renderMotionProject} = await import("./motion-cli.mjs");
    const result = await renderMotionProject({
      manifestPath: positionals[0],
      outDir: values.out,
      profile: values.profile,
      jobId: values["job-id"],
      concurrency: values.concurrency !== undefined ? Number(values.concurrency) : undefined,
      deriveMov: Boolean(values["derive-mov"]),
      verifyEditing: Boolean(values["verify-editing"]),
      editingPolicy: values["editing-policy"],
    });
    return console.log(JSON.stringify(result, null, 2));
  }
  if (command === "markers") {
    const [sub, ...rest] = args;
    const {mkdirSync, writeFileSync} = await import("node:fs");
    const {resolve, join} = await import("node:path");
    if (sub === "map") {
      const {positionals, values} = parseArgs({args: rest, allowPositionals: true, options: {
        out: string, fps: string, json: {type: "boolean"},
      }});
      if (positionals.length !== 1 || !values.out?.trim()) throw new Error(usage);
      const spec = JSON.parse(readFileSync(positionals[0], "utf8"));
      const {mapAudioMarkersToTimeline} = await import("./audio-markers.mjs");
      const {markersBytes, plan} = mapAudioMarkersToTimeline(spec, {fps: values.fps});
      const outDir = resolve(values.out);
      mkdirSync(outDir, {recursive: true});
      writeFileSync(join(outDir, "markers.json"), markersBytes);
      writeFileSync(join(outDir, "markers-plan.json"), JSON.stringify(plan, null, 2) + "\n");
      return console.log(values.json ? JSON.stringify(plan, null, 2) :
        `${join(outDir, "markers.json")}\n  confirmed ${plan.confirmed.length} · trimmed ${plan.trimmedOut.length} · unrepresentable ${plan.unrepresentable.length}`);
    }
    if (sub === "analyze") {
      const {positionals, values} = parseArgs({args: rest, allowPositionals: true, options: {
        out: string, "audio-source": string, "audio-license": string,
        id: string, "source-id": string, threshold: string, "min-gap": string, json: {type: "boolean"},
      }});
      if (positionals.length !== 1 || !values.out?.trim()) throw new Error(usage);
      const {analyzeWavAudioMarkers} = await import("./audio-markers.mjs");
      const wavBytes = readFileSync(positionals[0]);
      const spec = analyzeWavAudioMarkers(wavBytes, {
        id: values.id,
        sourceId: values["source-id"],
        audioSource: values["audio-source"],
        audioLicense: values["audio-license"],
        threshold: values.threshold !== undefined ? Number(values.threshold) : undefined,
        minGapSeconds: values["min-gap"] !== undefined ? Number(values["min-gap"]) : undefined,
      });
      const outPath = resolve(values.out);
      writeFileSync(outPath, JSON.stringify(spec, null, 2) + "\n");
      return console.log(values.json ? JSON.stringify(spec, null, 2) :
        `${outPath}\n  onsets ${spec.cues.length} · regime ${spec.analyzer.config.tempoRegime}`);
    }
    if (sub === "compare") {
      const {positionals, values} = parseArgs({args: rest, allowPositionals: true, options: {
        out: string, engine: string, width: string, height: string, fps: string,
        audio: string, "audio-source": string, "audio-license": string, json: {type: "boolean"},
      }});
      if (positionals.length !== 1 || !values.out?.trim()) throw new Error(usage);
      const spec = JSON.parse(readFileSync(positionals[0], "utf8"));
      const {compareAudioMarkerRender} = await import("./audio-markers.mjs");
      const {outDir, report} = await compareAudioMarkerRender({
        spec,
        outDir: values.out,
        engine: values.engine ?? "ffmpeg",
        width: values.width !== undefined ? Number(values.width) : undefined,
        height: values.height !== undefined ? Number(values.height) : undefined,
        fps: values.fps,
        audioPath: values.audio,
        audioSource: values["audio-source"],
        audioLicense: values["audio-license"],
      });
      return console.log(values.json ? JSON.stringify(report, null, 2) :
        `${outDir}\n  changed frames ${report.changedFrames} · repeat identical ${report.repeatRenderIdentical}`);
    }
    throw new Error(usage);
  }
  if (command === "place-sequence") {
    const {positionals, values} = parseArgs({args, allowPositionals: true, options: {
      verification: string, "no-verification": {type: "boolean"}, overlay: {type: "boolean"},
      id: string, from: string, to: string, opacity: string, json: {type: "boolean"},
    }});
    if (positionals.length !== 3) throw new Error(usage);
    const [slug, scene, sequence] = positionals;
    const {placeSequence} = await import("./place-sequence.mjs");
    const result = placeSequence(findProject(slug), Number(scene), sequence, {
      verification: values.verification, noVerification: values["no-verification"],
      overlay: values.overlay, id: values.id, from: values.from, to: values.to, opacity: values.opacity,
    });
    if (values.json) return console.log(JSON.stringify(result, null, 2));
    const roleLabel = result.role === "overlay" ? `오버레이 (${result.layerId})` : "배경 시퀀스";
    const pinLabel = result.verification ? ` · 영수증 고정 (${result.verification.path})` : "";
    console.log(`${result.slug} · 장면 ${result.scene} · ${roleLabel} · ${result.sequence}${pinLabel}\n  되돌리기: npm run studio -- undo ${result.slug}`);
    return noteStaleNarration(findProject(slug));
  }
  if (command === "techniques") {
    const {values} = parseArgs({args, options: {engine: string}});
    const engine = values.engine === undefined ? undefined : engineName(values.engine);
    return console.log(JSON.stringify(discoverTechniques(engine), null, 2));
  }
  if (command === "preflight") {
    const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
      engine: string, json: {type: "boolean"},
    }});
    if (positionals.length !== 1) throw new Error(usage);
    const project = findProject(positionals[0]);
    if (project.kind !== "prompt") throw new Error("프롬프트로 만든 프로젝트를 선택하세요.");
    const {plan, metadata, assetsDir} = loadProject(project);
    const result = preflightRender(plan, projectEngine(plan, values.engine), {metadata, inspectRuntime: true});
    const models = heroModels(plan);
    if (models.length) {
      const {loadHeroAsset} = await import("./hero-assets.mjs");
      const {heroRuntimeFiles} = await import("./hyperframes-hero-assets.mjs");
      heroRuntimeFiles();
      for (const model of models.filter(model => model.asset)) loadHeroAsset(model, assetsDir, project.slug);
    }
    return console.log(values.json ? JSON.stringify(result, null, 2) : `${project.slug}: ${result.engine} (${result.backend}) · ${result.width}×${result.height} · ${result.profile.kind}`);
  }
  if (command === "migrate") {
    if (args.length !== 1) throw new Error(usage);
    const project = findProject(args[0]);
    const {updatePlan} = await import("./history.mjs");
    const plan = updatePlan(project, current => {
      loadProject(project, current);
      return migratePlan(current);
    });
    return console.log(`${project.slug} · schemaVersion ${plan.schemaVersion}`);
  }
  if (command === "narrate") {
    const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
      voice: string, json: {type: "boolean"},
    }});
    if (positionals.length !== 1) throw new Error(usage);
    const {narrateProject} = await import("./narrate.mjs");
    const result = narrateProject(findProject(positionals[0]), {voice: values.voice});
    if (values.json) return console.log(JSON.stringify(result, null, 2));
    return console.log(`내레이션과 자막 ${result.cueCount}개 생성 (${result.voice}) · ${result.path}`);
  }
  if (command === "repair") {
    const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
      "dry-run": {type: "boolean"}, json: {type: "boolean"},
    }});
    if (positionals.length !== 1) throw new Error(usage);
    const {repairProject} = await import("./repair.mjs");
    const result = repairProject(findProject(positionals[0]), {dryRun: Boolean(values["dry-run"])});
    if (values.json) return console.log(JSON.stringify(result, null, 2));
    if (!result.applied.length) {
      return console.log(`${result.slug} · 자동 수선할 항목이 없습니다 (남은 경고 ${result.afterIssueCount}개).`);
    }
    const mode = result.dryRun ? "자동 수선 미리보기" : "자동 수선 적용";
    console.log(`${result.slug} · ${mode} ${result.applied.length}건 (경고 ${result.beforeIssueCount} -> ${result.afterIssueCount})`);
    for (const action of result.applied) console.log(`  장면 ${action.scene} · ${action.code} · ${action.reason}`);
    if (!result.dryRun) console.log(`  되돌리기: npm run studio -- undo ${result.slug}`);
    return;
  }
  if (command === "sound" || command === "verify") {
    const options = command === "verify" ? {engine: string, json: {type: "boolean"}} : {engine: string, music: string,
      "music-source": string, "music-license": string, "use-case": string, swaps: string, "allow-download": {type: "boolean"}};
    const {values, positionals} = parseArgs({args, allowPositionals: true, options});
    if (positionals.length !== 1) throw new Error(usage);
    const project = findProject(positionals[0]);
    if (command === "sound") {
      const {output, folder, record, loudness: {integrated, truePeak, mono}} = (await import("./sound.mjs")).soundProject(project, values);
      return console.log(`${output}\n  ${folder}\n  ${record}\n  ${integrated} LUFS · true peak ${truePeak} dBFS · mono ${mono.integrated} LUFS, ${mono.truePeak} dBFS`);
    }
    const results = (await import("./render-record.mjs")).verifyProject(project, values.engine);
    if (results.some(result => result.status !== "verified")) process.exitCode = 1;
    if (values.json) return console.log(JSON.stringify(results, null, 2));
    for (const {record, status, errors} of results) {
      console.log(`${record}: ${status}`);
      for (const {code, message, path, paths = path ? [path] : [], tools = []} of errors) {
        const detail = [...paths, ...tools.map(({tool, recorded, actual}) => `${tool} ${JSON.stringify(recorded)} -> ${JSON.stringify(actual)}`)];
        console.log(`  ${code}: ${message}${detail.length ? ` ${detail.join("; ")}` : ""}`);
      }
    }
    return;
  }
  if (["compare", "choose", "edit", "undo", "review"].includes(command)) {
    const options = {
      compare: {scene: string, technique: string, ...techniqueOptions},
      choose: {id: string, draft: {type: "boolean"}},
      edit: {seconds: string, "add-seconds": string, technique: string, "no-compare": {type: "boolean"}},
      review: {file: string},
    }[command] ?? {};
    const {values, positionals} = parseArgs({args, allowPositionals: true, options});
    const [slug, item] = positionals;
    if (positionals.length !== (["choose", "edit"].includes(command) ? 2 : 1)) throw new Error(usage);
    const project = findProject(slug);
    if (project.kind !== "prompt") throw new Error("프롬프트로 만든 프로젝트를 선택하세요.");
    if (command === "compare") {
      if ((values.scene === undefined) !== (values.technique === undefined)) throw new Error("--scene과 --technique를 함께 지정하세요.");
      return compare(project, values.scene === undefined ? undefined : {scene: Number(values.scene), technique: values.technique, ...techniqueSettings(values)});
    }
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
      console.log(`${slug} · 이전 장면표로 복원했습니다.`);
      return noteStaleNarration(project);
    }
    const result = editScene(project, Number(item), {
      seconds: values.seconds, addSeconds: values["add-seconds"], technique: values.technique, compare: !values["no-compare"],
    });
    console.log(`${slug} · ${item}번 장면 수정`);
    if (result.page) console.log(`수정 전후 비교 · ${result.page}`);
    return noteStaleNarration(project);
  }
  if (command === "guide") {
    if (args.includes("--help")) return console.log(usage);
    return (await import("./guide.mjs")).guide(args);
  }
  if (command === "apply") {
    const {values, positionals} = parseArgs({args, allowPositionals: true, options: techniqueOptions});
    if (positionals.length !== 3) throw new Error(usage);
    const [slug, scene, technique] = positionals;
    setSceneTechnique(findProject(slug), Number(scene), technique, techniqueSettings(values));
    console.log(`${slug} · 장면 ${scene} · ${technique}\n  npm run studio -- preview ${slug}\n  되돌리기: npm run studio -- undo ${slug}`);
    return noteStaleNarration(findProject(slug));
  }
  if (command === "make") {
    const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
      slug: string, engine: string, file: string, seconds: string, format: string, fps: string, style: string, technique: string,
      pacing: string, media: string, template: string, choices: {type: "boolean"}, draft: {type: "boolean"}, help: {type: "boolean"},
    }});
    if (values.help) return console.log(usage);
    if (values.file !== undefined && positionals.length) throw new Error("Supply a prompt or --file, one at a time.");
    if (values.technique !== undefined && values.choices) throw new Error("--technique로 기법을 정하면 A/B 시안을 만들지 않습니다. --choices와 --technique 중 하나만 지정하세요.");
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
    const seconds = brief.scenes.reduce((sum, scene) => sum + scene.frames, 0) / brief.fps;
    console.log(`해석 · ${Number(seconds.toFixed(2))}초 · ${brief.format} · 장면 ${brief.scenes.length}개`);
    console.log(`Project ${project.slug}\n  ${project.file}\n  public/${project.slug}/copy.md\n  npm run studio -- render ${project.slug}`);
    const picks = recommendTechniques(prompt, 2).map(item => item.name);
    console.log(`기법 후보 · ${picks.join(" / ")}\n  npm run studio -- guide --project ${project.slug}`);
    if (values.draft) return;
    // Both A/B variants replace every camera move, so a requested technique renders directly.
    if ((values.media !== undefined && values.technique === undefined) || values.choices) return compare(project);
    await runProject(project, "render", []);
    return;
  }
  if (command === "deliver") {
    const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
      target: string, engine: string, profile: string, "derive-mov": {type: "boolean"},
      "verify-editing": {type: "boolean"}, "editing-policy": string,
      out: string, "no-verify": {type: "boolean"},
    }});
    if (positionals.length !== 1 || !values.target) throw new Error(usage);
    const {deliver} = await import("./deliver.mjs");
    const result = await deliver(findProject(positionals[0]), {
      ...values,
      deriveMov: Boolean(values["derive-mov"]),
      verifyEditing: Boolean(values["verify-editing"]),
      editingPolicy: values["editing-policy"],
      verify: !values["no-verify"],
    });
    if (values.target === "editing" && !result.verified) {
      console.error("unverified: Editing verify-asset was skipped (--no-verify)");
    }
    return console.log(JSON.stringify(result, null, 2));
  }
  if (command === "render-segmented") {
    const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
      fps: string, width: string, height: string, "4k": {type: "boolean"},
      mode: string, interpolator: string, upscale: string,
      "max-segment-frames": string, "max-segment-mb": string,
      "no-resplit": {type: "boolean"}, "compare-modes": {type: "boolean"},
      out: string, json: {type: "boolean"},
    }});
    if (positionals.length !== 1) throw new Error(usage);
    const width = values["4k"] ? 3840 : values.width !== undefined ? Number(values.width) : undefined;
    const height = values["4k"] ? 2160 : values.height !== undefined ? Number(values.height) : undefined;
    const maxSegmentBytes = values["max-segment-mb"] !== undefined
      ? Math.round(Number(values["max-segment-mb"]) * 1024 * 1024)
      : undefined;
    const opts = {
      fps: values.fps !== undefined ? Number(values.fps) : undefined,
      width,
      height,
      mode: values.mode,
      interpolator: values.interpolator,
      upscale: values.upscale,
      maxSegmentFrames: values["max-segment-frames"] !== undefined ? Number(values["max-segment-frames"]) : undefined,
      maxSegmentBytes,
      allowResplit: !values["no-resplit"],
      out: values.out,
    };
    const seg = await import("./segmented-render.mjs");
    const project = findProject(positionals[0]);
    const result = values["compare-modes"]
      ? await seg.compareSegmentedModes(project, opts)
      : await seg.renderSegmentedProject(project, opts);
    if (values.json) return console.log(JSON.stringify(values["compare-modes"] ? result.summary : {
      outDir: result.outDir,
      output: result.output,
      lineage: result.lineagePath,
      qa: result.qaPath,
      frames: result.qa.output.decodedFrames,
      segments: result.qa.segments.length,
      resplitCount: result.qa.resplitCount,
      cuts: result.qa.cuts.length,
      transformKind: result.lineage.transformKind,
      telemetry: result.qa.telemetry,
    }, null, 2));
    if (values["compare-modes"]) {
      return console.log(`${project.slug} · 모드 비교 완료 · ${result.outRoot}`);
    }
    return console.log(`${result.output}\n  ${result.lineagePath}\n  ${result.qaPath}\n  ${result.qa.segments.length}개 세그먼트 검증 · ${result.qa.output.decodedFrames}프레임 · ${result.lineage.transformKind}`);
  }
  if (command === "list") {
    for (const {kind, slug} of listProjects()) {
      console.log(`${kind.padEnd(12)} ${slug}`);
    }
    return;
  }
  const [first, second, ...rest] = args;
  if (command === "new" && second && first === "hyperframes") {
    if (isTaken(second)) throw new Error(`Project or local files already exist: ${second}`);
    const dir = join("hyperframes", second);
    runHyperframes(["init", dir, "--non-interactive", "--skip-skills", ...rest]);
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
  if (["preflight", "narrate", "repair", "place-sequence", "render-segmented", "render-motion", "markers"].includes(process.argv[2]) && process.argv.includes("--json", 3)) {
    const fallbackCode = process.argv[2] === "preflight" ? "PREFLIGHT_FAILED" : "COMMAND_FAILED";
    console.error(JSON.stringify({
      code: error instanceof PlanError ? error.code : fallbackCode, message: error.message, ...error.details,
    }));
  } else {
    console.error(missingPackage ? `Run npm ci to install HyperFrames and the local fonts.\n${error.message}` :
      error instanceof PlanError ? `${error.code}: ${error.message}` : error.message);
  }
  process.exitCode = error.exitCode ?? 2;
});
