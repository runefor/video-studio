import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { PlanError } from "../src/prompt/scene-schema.mjs";
import { readingSeconds } from "../src/shared/reading-time.mjs";
import { loadProject } from "./projects.mjs";
import { logoBox, sceneTextLayout } from "./render-ffmpeg.mjs";
import { captionLayout } from "./render-ffmpeg-text.mjs";
import { collectSequenceAssets } from "./sequence-assets.mjs";
import { reviewVoiceMix } from "./voice-review.mjs";

function probeVideo(file) {
  const result = spawnSync("ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe",
    "-show_entries", "stream=codec_type,width,height,duration:format=duration", "-of", "json", resolve(file)],
  {encoding: "utf8"});
  if (result.error || result.status !== 0) throw new Error("파일과 ffprobe 설치 상태를 확인해 주세요.");
  const data = JSON.parse(result.stdout);
  const video = data.streams.find(stream => stream.codec_type === "video");
  if (!video?.width || !video.height) throw new Error("영상 트랙을 찾을 수 없습니다.");
  return {width: video.width, height: video.height, duration: Number(video.duration ?? data.format.duration),
    audio: data.streams.some(stream => stream.codec_type === "audio")};
}

function layoutIssues(blocks, w, h, scene, duration, logo) {
  const issues = [];
  let requiredSeconds = 0;
  const warn = (code, message) => issues.push({severity: "warning", code, ...scene, message});
  const portrait = h > w;
  const right = w * (portrait ? 0.84 : 0.96);
  const bottom = h * (portrait ? 0.80 : 0.95);
  const safeTop = h * (portrait ? 0.10 : 0.05);
  for (const block of blocks) {
    const name = block.role === "title" ? "제목" : "본문";
    const edge = block.x + block.width;
    const base = block.y + block.height + block.travel;
    if (block.y < 0 || block.x < 0 || edge > w || base > h) {
      warn("text-clipping", `${name}의 예상 글자 영역이 화면 밖에 닿습니다. 문구를 나누거나 짧게 줄여 주세요.`);
    } else if (block.y < safeTop || edge > right || base > bottom) {
      warn("unsafe-text", `${name}이 모바일 안전 여백에 걸칩니다. 앱의 상단 정보, 오른쪽 버튼, 하단 설명과 겹치는지 확인해 주세요.`);
    }
    const phonePx = block.px * 390 / w;
    if (phonePx < 14) warn("small-text", `폭 390px 휴대폰에서 ${name} 글자 크기가 약 ${phonePx.toFixed(1)}px입니다. 짧게 나누거나 글자를 키워 주세요.`);
    if (block.lines.length > (block.role === "title" ? 2 : 3)) {
      warn("long-caption", `${name}이 ${block.lines.length}줄로 배치됩니다. 한 화면에 읽기 쉽게 두 장면으로 나눠 보세요.`);
    }
    if (logo && block.y < logo.y + logo.height && base > logo.y && block.x < logo.x + logo.width && edge > logo.x) {
      warn("logo-overlap", `마지막 장면의 ${name}이 로고 상자에 겹칠 수 있습니다. 문구를 줄이거나 로고 위치를 확인해 주세요.`);
    }
  }
  if (blocks.length) {
    const seconds = readingSeconds(blocks.flatMap(block => block.lines).join(" "));
    if (seconds > duration + 0.25) {
      requiredSeconds = seconds;
      warn("reading-speed", `장면은 ${duration.toFixed(1)}초이고 예상 읽기 시간은 ${seconds.toFixed(1)}초입니다. 화면을 더 오래 유지하거나 문구를 줄여 주세요.`);
    }
  }
  return {issues, requiredSeconds};
}

function captionIssues(plan, copy, scene, number, start, w, h) {
  return (scene.captions ?? []).flatMap(({key, startFrame, endFrame}) => {
    const issues = [];
    const warn = (code, message) => issues.push({severity: "warning", code, scene: number, time: (start + startFrame) / plan.fps, message});
    const lines = captionLayout(copy[key], w, h).text.split("\n").length;
    if (lines > 3) warn("long-caption", `자막이 ${lines}줄로 배치됩니다. 두 구간으로 나눠 보세요.`);
    const shown = (endFrame - startFrame) / plan.fps, needed = readingSeconds(copy[key]);
    // Generated narration already sets the pace of its own captions.
    if (!plan.narrationSync && needed > shown + 0.25) {
      warn("reading-speed", `자막은 ${shown.toFixed(1)}초 동안 보이고 예상 읽기 시간은 ${needed.toFixed(1)}초입니다. 더 오래 보여주거나 문구를 줄여 주세요.`);
    }
    return issues;
  });
}

function extensionBlocker(plan, scene, frames, assetsDir) {
  if (plan.narrationSync) return "내레이션 동기화(narrationSync)가 활성화되어 있어 길이 연장 후 studio narrate 재실행이 필요합니다.";
  // One continuous recording cannot follow a later cut, even without generated captions.
  if (plan.voiceover) return "녹음된 음성(voiceover)이 있어 장면 길이를 늘리면 이후 음성과 자막이 어긋납니다. 문구를 줄이거나 음성과 자막 구간을 함께 조정하세요.";
  if (scene.video) {
    let seconds;
    try { seconds = probeVideo(resolve(assetsDir, scene.video)).duration; } catch { /* reported as unknown below */ }
    // Half a frame absorbs container rounding.
    if (!(seconds + 0.5 / plan.fps >= frames / plan.fps)) {
      const length = seconds ? `배경 영상이 ${seconds.toFixed(1)}초라` : "배경 영상 길이를 확인하지 못했습니다.";
      return `${length} 장면을 ${(frames / plan.fps).toFixed(1)}초로 늘리면 영상이 처음부터 반복될 수 있습니다. 문구를 줄이거나 더 긴 영상을 사용하세요.`;
    }
  }
  // Fixed overlay windows do not grow with the scene.
  const layers = scene.layers?.filter(layer => layer.kind === "overlay" && layer.endFrame === undefined);
  if (!scene.sequence && !layers?.length) return;
  try {
    collectSequenceAssets({slug: plan.slug, fps: plan.fps, scenes: [{...scene, frames, layers}]}, assetsDir);
  } catch (error) {
    if (!(error instanceof PlanError)) throw error;
    return `장면을 ${frames}프레임으로 늘리려면 PNG 시퀀스를 확인하세요. ${error.message}`;
  }
}

function hasActiveMotion(scene) {
  return Boolean((scene.technique && scene.technique !== "locked") || scene.video || scene.sequence ||
    scene.layers?.some(layer => layer.kind === "model" || layer.kind === "overlay" || layer.effects?.length));
}

export function reviewMobile(project, output) {
  const {plan, copy, assetsDir} = project.plan ? project : loadProject(project);
  const {width, height, durationInFrames} = validatePlan(plan);
  validateCopy(plan, copy);
  const duration = durationInFrames / plan.fps;
  const issues = [];
  const actions = [];
  let media;
  if (output) {
    try {
      media = probeVideo(output);
      if (Math.abs(media.width / media.height - width / height) > 0.01) {
        issues.push({severity: "warning", code: "output-shape", message: `출력이 ${media.width}×${media.height}이고 계획은 ${width}×${height}입니다. 자르기와 레터박스를 확인해 주세요.`});
      }
      if (Math.abs(media.duration - duration) > 1 / plan.fps) {
        issues.push({severity: "warning", code: "output-duration", message: `출력은 ${media.duration.toFixed(2)}초이고 계획은 ${duration.toFixed(2)}초입니다. 미리보기 파일인지 확인해 주세요.`});
      }
      if (!media.audio && (plan.music || plan.voiceover)) {
        issues.push({severity: "warning", code: "missing-audio", message: "계획에는 오디오가 있지만 출력에는 오디오 트랙이 없습니다."});
      }
    } catch (error) {
      issues.push({severity: "warning", code: "unreadable-output", message: `출력 영상을 확인하지 못했습니다. ${error.message}`});
    }
  }
  // Every portrait caption sits in this zone, so say it once.
  if (height > width && plan.scenes.some(scene => scene.captions?.length)) {
    issues.push({severity: "warning", code: "unsafe-text", message: "세로 화면의 자막은 화면 아래 20% 안에 놓입니다. 게시할 앱의 하단 설명과 겹치는지 확인해 주세요."});
  }
  let start = 0;
  let staticStreak = 0;
  const scenes = plan.scenes.map((scene, i) => {
    const time = start / plan.fps;
    const captions = captionIssues(plan, copy, scene, i + 1, start, width, height);
    start += scene.frames;
    const blocks = sceneTextLayout(scene, copy, plan.style, width, height);
    const logo = plan.logo && i === plan.scenes.length - 1 ? logoBox(width, height) : undefined;
    const layout = layoutIssues(blocks, width, height, {scene: i + 1, time}, scene.frames / plan.fps, logo);
    issues.push(...layout.issues, ...captions);
    if (layout.requiredSeconds > 0) {
      const toFrames = Math.max(scene.frames + 1, Math.ceil((layout.requiredSeconds + 0.3) * plan.fps));
      const blocker = extensionBlocker(plan, scene, toFrames, assetsDir);
      actions.push({
        code: "extend-scene",
        safeToAutoRun: !blocker,
        scene: i + 1,
        fromFrames: scene.frames,
        toFrames,
        reason: blocker ?? `예상 읽기 시간(${layout.requiredSeconds.toFixed(1)}초)을 확보하도록 장면 길이를 연장합니다.`,
      });
    }
    for (const issue of [...layout.issues, ...captions]) {
      if (["text-clipping", "long-caption", "logo-overlap", "small-text"].includes(issue.code)) {
        actions.push({
          code: "edit-copy",
          safeToAutoRun: false,
          scene: i + 1,
          issue: issue.code,
          reason: "화면 문구(copy.md)는 자동 수정하지 않습니다. 문구를 줄이거나 두 장면으로 분리하세요.",
        });
      }
    }
    if (hasActiveMotion(scene)) {
      staticStreak = 0;
    } else {
      staticStreak += 1;
      if (staticStreak >= 3) {
        issues.push({
          severity: "warning",
          code: "static-sequence",
          scene: i + 1,
          time,
          message: "정적인 카드·이미지 장면이 3개 이상 연속됩니다. cinematic-drift 등 카메라 움직임을 추가해 슬라이드쇼 느낌을 줄여 보세요.",
        });
        actions.push({
          code: "apply-camera",
          safeToAutoRun: true,
          scene: i + 1,
          technique: "cinematic-drift",
          reason: "연속된 정적 장면에 완만한 카메라 움직임(cinematic-drift)을 적용합니다.",
        });
      }
    }
    return {scene: i + 1, time, endTime: start / plan.fps};
  });
  for (const issue of reviewVoiceMix(plan, assetsDir)) {
    const where = scenes.find(scene => issue.time >= scene.time && issue.time < scene.endTime);
    issues.push(where ? {...issue, scene: where.scene} : issue);
  }
  return {width, height, duration, ...(media && {output: media}), issues, actions,
    method: "FFmpeg의 줄바꿈과 배치 좌표를 사용합니다. 글자 너비, 폭 390px의 휴대폰 안전 여백, 한국어 초당 7자·영문 초당 3단어의 읽기 시간은 추정치입니다. 음악 간섭은 원본 트랙을 디코딩해 음성 대역의 구간별 음량차로 추정합니다."};
}
