import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const sampleRate = 16000;
const windowSeconds = 0.5;

// Decode the same first audio stream and music gain used by the renderer. Inspect
// stereo RMS in the 200–4000 Hz speech band before the common master limiter.
function levels(path, duration, music) {
  const filter = [
    "asetpts=N/SR/TB",
    `atrim=duration=${duration}`,
    `aresample=${sampleRate}`,
    "aformat=channel_layouts=stereo",
    `volume=${music ? 0.2 : 1}`,
    "highpass=f=200", "lowpass=f=4000",
    `asetnsamples=n=${sampleRate * windowSeconds}:p=0`,
    "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level+Number_of_samples",
    "ametadata=mode=print:file=-",
  ];
  const result = spawnSync("ffmpeg", [
    "-nostdin", "-v", "error", ...(music ? ["-stream_loop", "-1"] : []),
    "-protocol_whitelist", "file,pipe", "-i", path, "-map", "0:a:0",
    "-af", filter.join(","), "-f", "null", "-",
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: Math.max(15_000, Math.min(600_000, duration * 1000)), killSignal: "SIGKILL" });
  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message || result.stderr.trim() || "FFmpeg 디코딩 오류");
  }
  return result.stdout.split(/^frame:/m).slice(1).map(frame => {
    const rms = /lavfi\.astats\.Overall\.RMS_level=([^\s]+)/.exec(frame)?.[1];
    const samples = Number(/lavfi\.astats\.Overall\.Number_of_samples=([^\s]+)/.exec(frame)?.[1]);
    const db = rms === "-inf" ? -Infinity : Number(rms);
    if (Number.isNaN(db) || !(samples > 0)) throw new Error("FFmpeg 음량 통계를 읽을 수 없습니다.");
    return { db, seconds: samples / sampleRate };
  });
}

export function reviewVoiceMix(plan, assetsDir) {
  if (!plan.music || !plan.voiceover) return [];
  const duration = plan.scenes.reduce((frames, scene) => frames + scene.frames, 0) / plan.fps;
  try {
    let voice = levels(resolve(assetsDir, plan.voiceover), duration, false);
    // Voice plays once. There is no masking to measure beyond its active sound.
    const peak = voice.reduce((highest, window) => Math.max(highest, window.db), -Infinity);
    const gate = Math.max(-60, peak - 35);
    const last = voice.findLastIndex(window => window.db >= gate);
    if (last < 0) return [];
    voice = voice.slice(0, last + 1);
    const music = levels(resolve(assetsDir, plan.music), last * windowSeconds + voice[last].seconds, true);
    if (music.length < voice.length) throw new Error("배경음에서 필요한 구간을 디코딩하지 못했습니다.");

    const spans = [];
    for (const [i, window] of voice.entries()) {
      const margin = window.db - music[i].db;
      if (window.db < gate || margin >= 6) continue;
      const start = i * windowSeconds, end = start + window.seconds;
      const previous = spans.at(-1);
      if (previous && previous.end === start) {
        previous.end = end;
        previous.margin = Math.min(previous.margin, margin);
      } else spans.push({ start, end, margin });
    }
    return spans.filter(span => span.end - span.start >= Math.min(duration, windowSeconds)).map(({ start, end, margin }) => ({
      severity: "warning", code: "voice-masking", time: start, endTime: end,
      message: `${start.toFixed(2)}–${end.toFixed(2)}초에 음악이 내레이션을 가릴 수 있습니다. 음성 대역에서 내레이션과 음악의 최소 음량 차이(내레이션 − 음악)가 ${margin.toFixed(1)} dB입니다. 0.5초 구간에서 6 dB 미만이면 표시하는 추정치입니다.`,
    }));
  } catch (error) {
    return [{ severity: "warning", code: "audio-unmeasured", message: `내레이션과 음악을 비교할 수 없습니다. ${error.message}` }];
  }
}
