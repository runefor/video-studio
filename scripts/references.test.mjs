import assert from "node:assert/strict";
import { test } from "node:test";
import { findReferences } from "./references.mjs";

const id = "1108ae61-b05e-41a2-98d5-b9810ecf88eb";
const thumb = `https://api.openverse.org/v1/images/${id}/thumb/`;
const json = data => globalThis.Response.json(data);

test("searches Openverse by public keyword and filters the official 3D showcase locally", async () => {
  const requests = [];
  const result = await findReferences("coffee & ceramics", {fetchImpl: async (link, options) => {
    const url = new URL(link);
    requests.push(url.hostname);
    assert.equal(options.headers.Authorization, undefined);
    assert.ok(options.signal instanceof globalThis.AbortSignal);
    if (url.hostname === "api.openverse.org") {
      assert.equal(url.searchParams.get("q"), "coffee & ceramics");
      return json({results: [
        {id, title: "<em>Coffee</em> &amp; cups", creator: "Ada", license: "by", license_version: "4.0", thumbnail: thumb},
        {id: "../bad", title: "unexpected"},
      ]});
    }
    assert.equal(url.search, "");
    return json([
      {label: "Diffuse Transmission Teacup", name: "Teacup", screenshot: "screenshot/screenshot.jpg", tags: ["showcase"]},
      {label: "Teacup draft", name: "Draft", tags: ["testing"]},
      {label: "Unrelated chair", name: "Chair", tags: ["showcase"]},
    ]);
  }});
  assert.deepEqual(requests.sort(), ["api.openverse.org", "raw.githubusercontent.com"]);
  assert.deepEqual(result.items.map(i => i.title), ["Coffee & cups", "Diffuse Transmission Teacup"]);
  assert.equal(result.items[0].thumbnail, thumb);
  assert.equal(result.items[0].license, "by 4.0");
  assert.equal(result.items[1].license, undefined);
  assert.equal(new URL(result.searches[0].url).searchParams.get("q"), "coffee & ceramics");
  assert.deepEqual(result.notes, []);
});

test("offline saves canonical Pinterest links without connecting, including local and short URLs", async () => {
  let calls = 0;
  const {items, searches, notes} = await findReferences("", {offline: true, board: "123", fetchImpl: () => calls++, pins: [
    "https://kr.pinterest.com/pin/compact-name--12345/?tracker=1", "https://www.pinterest.co.uk/pin/12345/",
    "https://pin.it/Ab32c?sender=test",
  ]});
  assert.equal(calls, 0);
  assert.deepEqual(items.map(i => i.url), ["https://www.pinterest.com/pin/12345/", "https://pin.it/Ab32c"]);
  assert.deepEqual(items.map(i => i.kind), ["저장한 핀", "저장한 핀"]);
  assert.equal(searches.length, 2);
  assert.match(notes.join(" "), /오프라인/);
  for (const pin of ["https://pinterest.com.other.test/pin/123/", "https://someone@pinterest.com/pin/42/",
    "javascript:alert(1)", "https://www.pinterest.com/other/456", "https://pin.it/a/b"]) {
    await assert.rejects(findReferences("", {pins: [pin], offline: true}), /Pinterest/);
  }
});

test("reads a bounded board page only when credentials are available and hides failures", async () => {
  const previous = process.env.PINTEREST_ACCESS_TOKEN;
  try {
    delete process.env.PINTEREST_ACCESS_TOKEN;
    const noToken = await findReferences("", {board: "234", fetchImpl: () => assert.fail("unexpected network call")});
    assert.match(noToken.notes[0], /PINTEREST_ACCESS_TOKEN/);
    process.env.PINTEREST_ACCESS_TOKEN = "board-fixture-token";
    const {items} = await findReferences("", {board: "234", pins: ["https://pinterest.com/pin/987/"], fetchImpl: async (link, options) => {
      assert.equal(link, "https://api.pinterest.com/v5/boards/234/pins?page_size=5");
      assert.equal(options.headers.Authorization, "Bearer board-fixture-token");
      assert.equal(options.redirect, "error");
      return json({items: [{id: "987", title: "Studio pin", media: {images: {small: {url: "https://i.pinimg.com/example.jpg"}}}}, {id: "../invalid"}]});
    }});
    assert.equal(items.length, 1);
    assert.equal(items[0].title, "Studio pin");
    assert.equal(items[0].kind, "보드 핀");
    assert.equal(items[0].thumbnail, "https://i.pinimg.com/example.jpg");
    const unavailable = await findReferences("composition", {board: "234", fetchImpl: async () => { throw new Error(process.env.PINTEREST_ACCESS_TOKEN); }});
    assert.equal(unavailable.items.length, 0);
    assert.equal(unavailable.notes.length, 3);
    assert.doesNotMatch(JSON.stringify(unavailable), /board-fixture-token/);
  } finally {
    if (previous === undefined) delete process.env.PINTEREST_ACCESS_TOKEN;
    else process.env.PINTEREST_ACCESS_TOKEN = previous;
  }
});

test("foreign thumbnails and unrelated models do not become reference artwork", async () => {
  const result = await findReferences("nebula", {fetchImpl: async link => link.includes("openverse") ?
    json({results: [{id, title: "Orion", thumbnail: "https://api.openverse.org.untrusted.test/track"}]}) :
    json([{name: "Teacup", label: "Diffuse Transmission Teacup", tags: ["showcase"]}])});
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].thumbnail, undefined);
});
