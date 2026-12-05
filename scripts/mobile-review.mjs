import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { validateCopy, validatePlan } from "../src/prompt/plan.mjs";
import { loadProject } from "./projects.mjs";
import { logoBox, sceneTextLayout } from "./render-ffmpeg.mjs";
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

// A mixed-language reading estimate. Korean syllables and other CJK characters take
// one unit each; Latin words are read as words rather than individual letters.
function readingSeconds(text) {
  const cjk = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
  const syllables = text.match(cjk)?.length ?? 0;
  const words = text.replace(cjk, " ").match(/[\p{Letter}\p{Number}]+/gu)?.length ?? 0;
  return 0.3 + syllables / 7 + words / 3;
}

function layoutIssues(blocks, w, h, scene, duration, logo) {
  const issues = [];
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
      warn("reading-speed", `장면은 ${duration.toFixed(1)}초이고 예상 읽기 시간은 ${seconds.toFixed(1)}초입니다. 화면을 더 오래 유지하거나 문구를 줄여 주세요.`);
    }
  }
  return issues;
}

export function reviewMobile(project, output) {
  const {plan, copy, assetsDir} = project.plan ? project : loadProject(project);
  const {width, height, durationInFrames} = validatePlan(plan);
  validateCopy(plan, copy);
  const duration = durationInFrames / plan.fps;
  const issues = [];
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
  let start = 0;
  const scenes = plan.scenes.map((scene, i) => {
    const time = start / plan.fps;
    start += scene.frames;
    const blocks = sceneTextLayout(scene, copy, plan.style, width, height);
    const logo = plan.logo && i === plan.scenes.length - 1 ? logoBox(width, height) : undefined;
    issues.push(...layoutIssues(blocks, width, height, {scene: i + 1, time}, scene.frames / plan.fps, logo));
    return {scene: i + 1, time, endTime: start / plan.fps};
  });
  for (const issue of reviewVoiceMix(plan, assetsDir)) {
    const where = scenes.find(scene => issue.time >= scene.time && issue.time < scene.endTime);
    issues.push(where ? {...issue, scene: where.scene} : issue);
  }
  return {width, height, duration, ...(media && {output: media}), issues,
    method: "FFmpeg의 줄바꿈과 배치 좌표를 사용합니다. 글자 너비, 폭 390px의 휴대폰 안전 여백, 한국어 초당 7자·영문 초당 3단어의 읽기 시간은 추정치입니다. 음악 간섭은 원본 트랙을 디코딩해 음성 대역의 구간별 음량차로 추정합니다."};
}
