import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeGuide } from "./technique-guide.mjs";

test("offline guide separates recommendations, curated works, online matches and searches", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "video-guide-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const camera = { id: "push-in", name: "푸시 인", applicable: true, useWhen: "제품 소개", prompt: "가까이 다가가 줘.",
    category: "camera", engines: ["ffmpeg", "hyperframes"], parameters: "없음", provenance: "자체 구현", cost: "낮음",
    command: "npm run studio -- apply <slug> 1 push-in" };
  const edit = { id: "match-cut", name: "매치 컷", applicable: false };
  const thumbnail = "https://api.openverse.org/v1/images/01b37a6d-58a6-4ad1-ac3c-5055d6127a4d/thumb/";
  const file = writeGuide({
    directory, query: "손과 달 <표본>", techniques: [camera, edit], recommended: [camera],
    clips: { "push-in": "영상/클립 1.mp4", "match-cut": "../private.mp4" },
    references: {
      keyword: "기차 <풍경>",
      curated: [{ title: "제작 스튜디오", url: "https://studio.example/film", tip: "연결 동작" }],
      items: [
        { title: "검색된 사진", source: "Openverse", artist: "작가 <A>", license: "CC BY", url: "https://openverse.org/image/test", thumbnail },
        { title: "수동 핀", source: "Pinterest", kind: "저장한 핀", url: "https://pinterest.com/pin/123/" },
        { title: "보드에서 가져온 핀", source: "Pinterest", kind: "보드 핀", url: "https://pinterest.com/pin/456/" },
        { title: "일반 링크", url: "https://example.org", thumbnail: "https://example.org/beacon.jpg" },
        { title: "미표시", url: "data:text/plain,invalid" },
      ],
      searches: [{ title: "공개 자료 검색", url: "https://example.org/search", thumbnail }],
      notes: ["오프라인 <메모>"],
    },
  });
  assert.equal(file, join(directory, "index.html"));
  const html = readFileSync(file, "utf8");
  for (const text of ["손과 달 &lt;표본&gt;", "바로 적용 가능", "연출 학습용", "선정 작품", "온라인에서 찾은 자료",
    "더 찾아보기", "가까이 다가가 줘.", "카메라", "ffmpeg, hyperframes", "로컬 FFmpeg로 만든 합성 예시", "자체 구현",
    "apply &lt;slug&gt; 1 push-in", "연결 동작", "작가 &lt;A&gt;", "CC BY", "오프라인 &lt;메모&gt;"]) assert.ok(html.includes(text), text);
  assert.equal(html.split("<h3>푸시 인</h3>").length - 1, 1);
  const clip = /<video[^>]+ src="([^"]+)"/.exec(html)[1];
  assert.equal(fileURLToPath(new URL(clip, pathToFileURL(file))), join(directory, "영상", "클립 1.mp4"));
  assert.match(html, /공개 자료 검색어 <b>기차 &lt;풍경&gt;<\/b>/);
  assert.match(html, /직접 추가한 핀<\/h3>[^]*?수동 핀[^]*?온라인에서 찾은 자료<\/h3>[^]*?보드에서 가져온 핀/);
  assert.equal(html.match(/수동 핀/g).length, 1);
  assert.ok(html.includes(`src="${thumbnail}"`));
  assert.equal(html.match(/<img /g).length, 1);
  assert.doesNotMatch(html, /beacon\.jpg|data:text|private\.mp4|<표본>|<script/i);
});
