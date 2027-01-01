import assert from 'node:assert/strict';
import test from 'node:test';
import {allocateWeightedFrames, planBrief} from './brief.mjs';

test('Korean directions set format and style while the sentences supply the titles', () => {
  assert.deepEqual(planBrief('12초 세로 릴스, 강렬하게: 첫눈이 내린다. 밤거리가 빛난다.'), {
    format: 'portrait', style: 'bold', fps: 30,
    scenes: [{title: '첫눈이 내린다.', frames: 180}, {title: '밤거리가 빛난다.', frames: 180}],
  });
  assert.equal(planBrief('봄 신상 향수, 12초 세로 릴스로 만들어줘').scenes[0].title, '봄 신상 향수');
});

test('English options override inference and the final cut lands on the requested frame', () => {
  const request = 'Create a 2-minute cinematic vertical video about the harbor. Boats sail. Lights fade.';
  assert.equal(planBrief(request).scenes[0].title, 'the harbor.');
  const explicit = planBrief(request, {seconds: '2', fps: '25', format: 'square', style: 'editorial'});
  assert.deepEqual([explicit.format, explicit.style, explicit.fps], ['square', 'editorial', 25]);
  assert.deepEqual(explicit.scenes.map(({frames}) => frames), [17, 16, 17]);
});

test('literal copy can include directions, pipe characters and line breaks', () => {
  const plan = planBrief('정사각형 25fps 1.5초 문구: 세로로 부는 바람 | 북쪽\n30 seconds later');
  assert.equal(plan.format, 'square');
  assert.deepEqual(plan.scenes, [{title: '세로로 부는 바람 | 북쪽', frames: 19}, {title: '30 seconds later', frames: 19}]);
});

test('a single subject stays a single card and long sentences wrap on words', () => {
  assert.equal(planBrief('파도').scenes[0].title, '파도');
  assert.equal(planBrief('세로수길의 창').format, 'landscape');
  assert.equal(planBrief('🎬'.repeat(96)).scenes.length, 1);
  const text = 'spring '.repeat(45).trim();
  const titles = planBrief(text).scenes.map(scene => scene.title);
  assert.equal(titles.join(' '), text);
  assert.ok(titles.every(title => title.length <= 96));
});

test('empty copy, unsupported controls and impractical input are rejected', () => {
  for (const request of ['', '12초 세로 영상 만들어줘', 'copy:', '🌿'.repeat(97)]) {
    assert.throws(() => planBrief(request));
  }
  for (const invalid of [{seconds: -1}, {seconds: 301}, {seconds: 'NaN'}, {fps: 60}, {format: 'auto'}, {style: 'auto'}, {pacing: 'auto'}]) {
    assert.throws(() => planBrief('파도', invalid));
  }
});

test('reading pacing allocates more frames to dense scenes while keeping total frames exact', () => {
  const plan = planBrief('10초 세로 릴스 문구: 봄\n제품 출시를 기다리는 분들과 함께한 지난 일 년의 깊은 이야기를 지금 공개합니다', {
    pacing: 'reading', fps: 30,
  });
  assert.equal(plan.scenes.length, 2);
  assert.equal(plan.scenes[0].frames + plan.scenes[1].frames, 300);
  assert.ok(plan.scenes[1].frames > plan.scenes[0].frames * 3);

  const tight = allocateWeightedFrames(3, [1, 100, 1]);
  assert.equal(tight.reduce((a, b) => a + b, 0), 3);
  assert.ok(tight.every(count => count >= 1));
});

test('everyday requests leave the subject as usable copy in Korean and English', () => {
  const cases = [
    ['카페 신메뉴 소개하는 10초짜리 세로 영상 만들어줘', '카페 신메뉴'],
    ['Make a 10-second vertical video about our new coffee', 'our new coffee'],
    ['10초짜리 릴스 하나 만들어줘. 주제는 새로 문 여는 동네 책방이야.', '새로 문 여는 동네 책방'],
    ['10초 세로 릴스 만들어줘 메시지는 새로운 시작', '새로운 시작'],
    ['겨울밤 산책을 주제로 10초짜리 쇼츠 하나 만들어줘', '겨울밤 산책'],
  ];
  for (const [prompt, title] of cases) {
    const plan = planBrief(prompt);
    assert.equal(plan.format, 'portrait');
    assert.deepEqual(plan.scenes, [{title, frames: 300}]);
  }
});

test('quoted copy and dates stay intact and explicit shape wins over platform', () => {
  const plan = planBrief('정사각형 릴스. “세로 영상 30초, 2026.12.05.”라는 문구로 5초짜리 영상 만들어줘');
  assert.equal(plan.format, 'square');
  assert.deepEqual(plan.scenes, [{title: '세로 영상 30초, 2026.12.05.', frames: 150}]);
  assert.deepEqual(planBrief('Turn "Meet at 10:30." into a 10-second vertical reel.').scenes,
    [{title: 'Meet at 10:30.', frames: 300}]);
});

test('numbers that are facts stay in the copy and only directions set the duration and shape', () => {
  const cases = [
    ['10초 만에 끝나는 예약, 15초 영상으로 만들어줘', 'landscape', 15, '10초 만에 끝나는 예약'],
    ['5분 거리 카페 소개', 'landscape', 4, '5분 거리 카페 소개'],
    ['30분 무료 상담 이벤트', 'landscape', 4, '30분 무료 상담 이벤트'],
    ['1:1 상담 서비스 안내 영상', 'landscape', 4, '1:1 상담 서비스 안내'],
    ['30초간 흔들어 드세요', 'landscape', 4, '30초간 흔들어 드세요'],
    ['15초간 카페를 보여주는 영상', 'landscape', 15, '카페'],
    ['15초 운동화 광고 영상', 'landscape', 15, '운동화 광고'],
    ['15초 배송 서비스 소개', 'landscape', 15, '배송 서비스 소개'],
    ['30초 요리 영상', 'landscape', 30, '요리'],
    ['1분 체험단 모집', 'landscape', 60, '체험단 모집'],
    ['15초 이내로 카페 소개', 'landscape', 15, '카페 소개'],
    ['Make a coffee ad for 30 seconds', 'landscape', 30, 'coffee ad'],
    ['Dinner in 10 minutes', 'landscape', 4, 'Dinner in 10 minutes'],
    ['1:1로 봄 산책', 'square', 4, '봄 산책'],
    ['봄 산책 10초', 'landscape', 10, '봄 산책'],
    ['15초 전시 소개', 'landscape', 15, '전시 소개'],
    ['봄 산책, 1분', 'landscape', 60, '봄 산책'],
    ['15초 세로 제품 소개', 'portrait', 15, '제품 소개'],
    ['1분 회사 소개 영상', 'landscape', 60, '회사 소개'],
    ['회사 소개 1분', 'landscape', 60, '회사 소개'],
    ['1분 30초 회사 소개', 'landscape', 90, '회사 소개'],
    ['30초 이내 카페 홍보 영상', 'landscape', 30, '카페 홍보'],
    ['10초 안에 끝내는 정리법', 'landscape', 4, '10초 안에 끝내는 정리법'],
    ['카페 소개 (1분)', 'landscape', 60, '카페 소개'],
    ['영상 길이는 1분, 카페 소개', 'landscape', 60, '카페 소개'],
    ['3분 카레 15초 광고', 'landscape', 15, '3분 카레 광고'],
    ['15초 1:1 카페 소개', 'square', 15, '카페 소개'],
    ['30-second ad for a cafe', 'landscape', 30, 'ad for a cafe'],
    ['coffee promo 30 seconds', 'landscape', 30, 'coffee promo'],
    ['1:1 ratio coffee ad', 'square', 4, 'coffee ad'],
  ];
  for (const [prompt, format, seconds, title] of cases) {
    assert.deepEqual(planBrief(prompt), {format, style: 'cinema', fps: 30, scenes: [{title, frames: seconds * 30}]}, prompt);
  }
});
