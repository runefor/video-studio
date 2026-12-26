import assert from "node:assert/strict";
import test from "node:test";
import {validatePlan} from "../src/prompt/plan.mjs";
import {buildStoryboard} from "./storyboard.mjs";

const photo = (name, more = {}) => ({kind: "image", file: `media/${name}.jpg`, width: 800, height: 1200, ...more});
const clip = (name, seconds) => ({...photo(name), kind: "video", file: `media/${name}.mp4`, seconds});
const check = (prompt, options, assets) => {
  const result = buildStoryboard(prompt, options, assets);
  validatePlan({...result.brief, slug: "video-01"});
  return result;
};
const visible = plan => plan.scenes.filter(s => s.title).map(s => s.title);
const runtime = plan => plan.scenes.reduce((sum, shot) => sum + shot.frames, 0);

test("product, event and highlights select different scene treatments without inventing copy", () => {
  const assets = [photo("a"), clip("b", 10), photo("c")];
  const ids = ["product", "event", "highlights"];
  const plans = ids.map(template => check("무화과", {template, seconds: 9}, assets).brief);
  assert.deepEqual(plans.map(p => p.scenes.map(s => s.role)), [
    ["hero", "detail", "finish"], ["invitation", "venue", "information"], ["opening", "moment", "closing"],
  ]);
  assert.equal(new Set(plans.map(p => p.scenes.map(s => s.frames).join(","))).size, 3);
  for (const p of plans) {
    assert.deepEqual(visible(p), ["무화과"]);
    assert.equal(runtime(p), 270);
    assert.equal(p.format, "portrait");
  }
  const catalog = Array.from({length: 5}, (_, i) => [clip(`clip-${i}`, 10), photo(`photo-${i}`)]).flat();
  assert.ok(check("제품 소개", {}, catalog).brief.scenes.every(s => s.image));
  assert.ok(check("하이라이트", {}, catalog).brief.scenes.some(s => s.video));
  assert.throws(() => buildStoryboard("x", {template: "unknown"}, assets), /template/);
});

test("explicit directions win over media defaults and literal dates and prices are preserved", () => {
  const {brief} = check("행사 안내, 가로 시네마틱 6초 25fps 문구: 겨울 마켓\n12월 10일 오후 5시 30분\n입장 10,000원",
    {}, [photo("portrait"), photo("brand", {role: "logo"})]);
  assert.deepEqual(visible(brief), ["겨울 마켓", "12월 10일 오후 5시 30분", "입장 10,000원"]);
  assert.equal(brief.template, "event");
  assert.equal(brief.format, "landscape");
  assert.equal(brief.logo, "media/brand.jpg");
  assert.ok(brief.scenes.every(s => s.image === "media/portrait.jpg"));
  assert.equal(runtime(brief), 150);
  const rough = check("겨울 축제, 12월 10일 오후 5시 30분, 입장 10,000원", {}, [photo("a")]);
  assert.deepEqual(visible(rough.brief), ["겨울 축제", "12월 10일 오후 5시 30분", "입장 10,000원"]);
  assert.ok(check("동네 행사", {}, [photo("a")]).notes.some(n => n.includes("날짜")));
});

test("a single still gets distinct framing, duplicates are skipped unless all files are requested", () => {
  const a = photo("one"), b = photo("two", {similarTo: a.file}), c = photo("three");
  const single = check("제품 석잔", {}, [a]).brief;
  assert.equal(new Set(single.scenes.map(s => s.technique)).size, 2);
  assert.deepEqual(visible(single), ["제품 석잔"]);
  assert.deepEqual(check("캠프 하이라이트", {}, [a, b, c]).brief.scenes.map(s => s.image), [a.file, c.file]);
  assert.deepEqual(check("모두 순서대로 문구: 캠프", {}, [a, b, c]).brief.scenes.map(s => s.image), [a.file, b.file, c.file]);
});

test("short footage uses photos or a caption card for remaining frames", () => {
  const a = clip("first", .48);
  const mixed = check("5초 하이라이트 문구: 새벽", {}, [a, photo("second")]).brief;
  assert.ok(mixed.scenes[0].frames <= 14);
  assert.equal(runtime(mixed), 150);
  const short = check("5초 문구: 물결", {}, [a]).brief;
  assert.deepEqual(visible(short), ["물결"]);
  assert.equal(short.scenes.at(-1).video, undefined);
  assert.equal(runtime(short), 150);
});

test("direction-only media briefs stay free of invented captions; a source logo is never full bleed", () => {
  const {brief} = check("이 사진들로 제품 홍보 영상 만들어줘", {}, [photo("a")]);
  assert.deepEqual(visible(brief), []);
  assert.ok(brief.scenes.every(s => s.image));
  assert.equal(check("세로 영상 만들어줘", {}, [photo("a")]).brief.format, "portrait");
  const logo = check("문구: 겨울의 끝", {}, [photo("logo", {role: "logo"})]).brief;
  assert.equal(logo.logo, "media/logo.jpg");
  assert.ok(logo.scenes.every(s => !s.image));
});


test("extra caption beats on a short clip always have media or supplied text", () => {
  const {brief} = check("6초 문구: 첫째\n둘째\n셋째\n넷째", {}, [clip("one", 1), clip("two", .2)]);
  assert.deepEqual(visible(brief), ["첫째", "둘째", "셋째", "넷째"]);
  assert.equal(runtime(brief), 180);
  assert.ok(brief.scenes.every(shot => shot.title || shot.video));
  assert.equal(runtime(check("하이라이트 만들어줘", {}, [clip("only", 1.5)]).brief), 45);
  const extended = check("3초 하이라이트 만들어줘", {}, [clip("only", 1.5)]);
  assert.ok(extended.notes.some(note => note.includes("마지막 클립을 반복")));
});

test("folder references and direction-only sentences stay out of the visible captions", () => {
  const assets = [photo("one"), photo("two"), photo("three")];
  for (const request of [
    "이 사진 3장으로 카페 신메뉴 릴스 15초짜리 만들어줘. 따뜻한 느낌으로.",
    "이 폴더 사진으로 카페 신메뉴 릴스 15초짜리 만들어줘",
  ]) {
    assert.deepEqual(visible(check(request, {}, assets).brief), ["카페 신메뉴"]);
  }
  assert.deepEqual(visible(check("사진 세 장으로 릴스 만들어줘", {}, assets).brief), []);
  assert.deepEqual(visible(check("문구: 따뜻한 느낌으로.", {}, assets).brief), ["따뜻한 느낌으로."]);
});

test("reading pacing survives template allocation and respects video duration caps", () => {
  const prompt = "10초 세로 릴스 문구: 봄\n제품 출시를 기다리는 분들과 함께한 지난 일 년의 깊은 이야기를 지금 공개합니다";
  const options = {template: "product", fps: 30, pacing: "reading"};
  for (const assets of [[], [photo("a"), photo("b")]]) {
    const {brief} = check(prompt, options, assets);
    assert.deepEqual(brief.scenes.map(s => s.frames), [40, 260]);
  }
  const {brief} = check(prompt, options, [photo("a"), clip("b", 2)]);
  assert.deepEqual(brief.scenes.map(s => s.frames), [240, 60]);
});
