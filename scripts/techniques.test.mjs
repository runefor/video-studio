import assert from "node:assert/strict";
import test from "node:test";
import {recommendTechniques, techniques} from "../src/prompt/techniques.mjs";

test("the catalog separates directly supported camera moves from editing guidance", () => {
  assert.deepEqual(techniques.filter(item => item.applicable).map(item => item.id),
    ["locked", "push-in", "pull-back", "pan-right", "cinematic-drift"]);
  assert.equal(new Set(techniques.map(item => item.id)).size, techniques.length);
  for (const item of techniques) {
    assert.ok(item.prompt && item.useWhen && item.description);
    assert.equal(recommendTechniques(item.id, 1)[0].id, item.id);
  }
});

test("recommendations recognize Korean use cases and English names", () => {
  for (const [query, id] of [
    ["제품의 디테일을 가까이", "push-in"], ["가게 진열대를 오른쪽으로", "pan-right"],
    ["장소 전체를 보여줘", "pull-back"], ["같은 모양으로 장면을 연결", "match-cut"],
    ["소리를 먼저 들려줘", "j-cut"], ["a reaction shot", "l-cut"], ["CUT ON ACTION", "cut-on-action"],
  ]) assert.equal(recommendTechniques(query, 1)[0].id, id, query);
  assert.deepEqual(recommendTechniques().map(x => x.id), ["locked", "push-in", "match-cut"]);
});
