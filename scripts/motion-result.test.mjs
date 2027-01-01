import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { receiveMotionResult } from "./motion-result.mjs";

const blob = b => ({bytes:b.length, sha256:createHash("sha256").update(b).digest("hex")});
function chunk(tag, data) {
  const b = Buffer.alloc(data.length + 12);
  b.writeUInt32BE(data.length);
  b.write(tag, 4);
  data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4,-4)), b.length-4);
  return b;
}
async function fixture(t, rgba) {
  const tmp = await mkdtemp(join(tmpdir(),"studio-intake-"));
  t.after(() => rm(tmp,{recursive:true,force:true}));
  const src = join(tmp,"source"), out = join(tmp,"accepted");
  await mkdir(join(src,"frames"),{recursive:true});
  const header = Buffer.from([0,0,0,1,0,0,0,1,8,rgba?6:2,0,0,0]);
  const pixels = Buffer.from(rgba?[0,80,40,10,128]:[0,80,40,10]);
  const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk("IHDR",header),
    chunk("IDAT",deflateSync(pixels)),chunk("IEND",Buffer.alloc(0))]);
  const path = "frames/frame-000000.png";
  await writeFile(join(src,path),png);
  const artifact = blob(Buffer.from("synthetic"));
  const profile = rgba?"png-sequence-rgba/1":"png-sequence-rgb/1";
  const result = {schema:"render-result/1",status:"complete",jobId:"test",attemptId:"one",
    producer:{id:"motion",version:"0.2.0",backend:"dom-chromium",source:{artifact},
      distribution:{id:"runefor-motion",kind:"sdk",version:"0.2.0",artifact},tools:[{id:"test",version:"1",artifact}]},
    inputs:{job:artifact,project:artifact,assets:[]},requested:{profile,quality:"fixed-export"},
    readiness:{status:"all-frames-ready",readyFrameCount:1,policy:"dom-frame-ready-v1"},
    output:{id:"frames",kind:"sequence",media:{profile,width:1,height:1,container:"png-sequence",
      video:{codec:"png",pixelFormat:rgba?"rgba":"rgb24",bitDepth:8,alpha:rgba?"straight":"none"},
      color:{matrix:"gbr",range:"full",primaries:"unspecified",transfer:"unspecified"},audio:{mode:"none",streams:0}},
      timing:{fps:"30000/1001",timeBase:"1/30000",frameCount:1,durationTicks:"1001"},
      frames:[{index:0,pts:"0",duration:"1001",file:{path,...blob(png)}}]}};
  const manifest = join(src,"render-result.json");
  await writeFile(manifest,JSON.stringify(result));
  return {tmp,src,out,result,manifest,png,path};
}
for (const rgba of [true,false]) test("receive a verified local "+(rgba?"RGBA":"RGB")+" sequence",async t=>{
  const {src,out,manifest,png,path} = await fixture(t,rgba);
  const report = JSON.parse(await readFile(await receiveMotionResult(src,out)));
  assert.equal(report.subjects[0].sha256,blob(await readFile(manifest)).sha256);
  assert.deepEqual(report.checks,{media:"pass",integrity:"pass",inputBinding:"unavailable",origin:"unavailable"});
  assert.equal(report.observations.nonOpaquePixelsObserved,rgba);
  assert.deepEqual(await readFile(join(out,"bundle",path)),png);
  await assert.rejects(receiveMotionResult(src,out),/OUTPUT_EXISTS/);
});
test("reject incomplete or inconsistent receipts and damaged frame bytes before publication",async t=>{
  const {src,tmp,out,manifest,png,path,result} = await fixture(t,true);
  for (const [edit,pattern] of [
    [r=>{r.output.frames[0].pts="1";},/INVALID_TIMING/],
    [r=>{r.output.frames[0].file.path="../frame.png";},/INVALID_RENDER_RESULT|INVALID_FRAME_PATH/],
    [r=>{r.readiness.readyFrameCount=2;},/INCOMPLETE_SEQUENCE/],
    [r=>{r.output.frames[0].file.sha256="0".repeat(64);},/FRAME_INTEGRITY/],
    [r=>{r.output.media.width=2;},/PNG_PROFILE/],
  ]) {
    const r=structuredClone(result); edit(r);
    await writeFile(manifest, JSON.stringify(r));
    await assert.rejects(receiveMotionResult(src,out),pattern);
  }
  await writeFile(manifest,'{"jobId":"duplicate",'+JSON.stringify(result).slice(1));
  await assert.rejects(receiveMotionResult(src,out),/DUPLICATE_JSON_KEY/);
  await writeFile(manifest,JSON.stringify(result));
  await assert.rejects(receiveMotionResult(src,join(src,"copy")),/OUTPUT_OVERLAPS_SOURCE/);
  png[png.length-1]^=1;
  await writeFile(join(src,path),png);
  Object.assign(result.output.frames[0].file,blob(png));
  await writeFile(manifest,JSON.stringify(result));
  await assert.rejects(receiveMotionResult(src,out),/INVALID_PNG/);
  assert.deepEqual(await readdir(tmp),["source"]);
});

async function threeFrameFixture(t, {producerId = "motion", backend, policy, rgba = false}) {
  const tmp = await mkdtemp(join(tmpdir(), "studio-intake-3f-"));
  t.after(() => rm(tmp, {recursive: true, force: true}));
  const src = join(tmp, "source"), out = join(tmp, "accepted");
  await mkdir(join(src, "frames"), {recursive: true});
  const width = 4, height = 2;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = rgba ? 6 : 2;
  const bpp = rgba ? 4 : 3;
  const frames = [];
  const pngs = [];
  for (let i = 0; i < 3; i++) {
    const scanlines = Buffer.alloc((width * bpp + 1) * height);
    for (let y = 0; y < height; y++) {
      const row = y * (width * bpp + 1);
      for (let x = 0; x < width; x++) {
        const px = row + 1 + x * bpp;
        scanlines[px] = (x === i ? 240 : 20);
        scanlines[px + 1] = 80 + i * 40;
        scanlines[px + 2] = 40;
        if (rgba) scanlines[px + 3] = x === 0 ? 128 : 255;
      }
    }
    const png = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(scanlines)),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    const path = `frames/frame-${String(i).padStart(6, "0")}.png`;
    await writeFile(join(src, path), png);
    pngs.push({path, png});
    frames.push({index: i, pts: String(i * 1001), duration: "1001", file: {path, ...blob(png)}});
  }
  const artifact = blob(Buffer.from("synthetic-artifact"));
  const profile = rgba ? "png-sequence-rgba/1" : "png-sequence-rgb/1";
  const isMotion = producerId === "motion";
  const result = {
    schema: "render-result/1", status: "complete", jobId: "ntsc-3f", attemptId: "one",
    producer: {
      id: producerId, version: isMotion ? "0.2.0" : "1.0.0", backend, source: {artifact},
      distribution: {id: isMotion ? "runefor-motion" : "video-studio", kind: isMotion ? "sdk" : "producer-package", version: isMotion ? "0.2.0" : "1.0.0", artifact},
      tools: [{id: "chromium", version: "158.0.0.0", artifact}],
    },
    inputs: {job: artifact, project: artifact, assets: []},
    requested: {profile, quality: "fixed-export"},
    readiness: {status: "all-frames-ready", readyFrameCount: 3, policy},
    output: {
      id: "frames", kind: "sequence",
      media: {
        profile, width, height, container: "png-sequence",
        video: {codec: "png", pixelFormat: rgba ? "rgba" : "rgb24", bitDepth: 8, alpha: rgba ? "straight" : "none"},
        color: {matrix: "gbr", range: "full", primaries: "unspecified", transfer: "unspecified"},
        audio: {mode: "none", streams: 0},
      },
      timing: {fps: "30000/1001", timeBase: "1/30000", frameCount: 3, durationTicks: "3003"},
      frames,
    },
  };
  const manifest = join(src, "render-result.json");
  await writeFile(manifest, JSON.stringify(result));
  return {tmp, src, out, result, manifest, pngs, artifact};
}

for (const [backend, policy] of [["dom-chromium", "dom-frame-ready-v1"], ["html-chromium", "html-seek-ready-v1"]]) {
  for (const rgba of [false, true]) {
    test(`receive 3-frame 30000/1001 Motion ${backend} ${rgba ? "RGBA" : "RGB"} sequence`, async t => {
      const {src, out, manifest, pngs} = await threeFrameFixture(t, {backend, policy, rgba});
      const report = JSON.parse(await readFile(await receiveMotionResult(src, out), "utf8"));
      assert.equal(report.verdict, "verified");
      assert.equal(report.subjects[0].sha256, blob(await readFile(manifest)).sha256);
      assert.deepEqual(report.observations.timing, {fps: "30000/1001", timeBase: "1/30000", frameCount: 3, durationTicks: "3003"});
      assert.equal(report.observations.nonOpaquePixelsObserved, rgba);
      for (const {path, png} of pngs) {
        assert.deepEqual(await readFile(join(out, "bundle", path)), png);
      }
    });
  }
}

test("reject unsupported producers, cross-paired readiness policies, bad PTS and asset/frame defects", async t => {
  const {tmp, src, out, result, manifest, pngs, artifact} = await threeFrameFixture(t, {backend: "html-chromium", policy: "html-seek-ready-v1"});
  const cases = [
    [r => { r.producer.backend = "webgl-chromium"; }, /UNSUPPORTED_PRODUCER/],
    [r => { r.producer.distribution.id = "wrong-sdk"; }, /UNSUPPORTED_PRODUCER/],
    [r => { r.producer.distribution.kind = "producer-package"; }, /UNSUPPORTED_PRODUCER/],
    [r => { r.producer.version = "0.1.0"; }, /UNSUPPORTED_PRODUCER/],
    [r => { r.readiness.policy = "unknown-policy-v1"; }, /UNSUPPORTED_READINESS_POLICY/],
    [r => { r.readiness.policy = "dom-frame-ready-v1"; }, /UNSUPPORTED_READINESS_POLICY/],
    [r => { r.producer.backend = "dom-chromium"; r.readiness.policy = "html-seek-ready-v1"; }, /UNSUPPORTED_READINESS_POLICY/],
    [r => { r.producer.id = "video-studio"; r.producer.version = "1.0.0"; r.producer.backend = "chromium-dom"; r.producer.distribution = {id: "video-studio", kind: "producer-package", version: "1.0.0", artifact}; r.readiness.policy = "ffmpeg-filtergraph-v1"; }, /UNSUPPORTED_READINESS_POLICY/],
    [r => { r.output.frames[1].pts = "1002"; }, /INVALID_TIMING/],
    [r => { r.inputs.assets = [{id: "a1", role: "html", file: {path: "scene.html", ...artifact}}, {id: "a2", role: "image", file: {path: "SCENE.HTML", ...artifact}}]; }, /INVALID_ASSET_REFERENCE/],
    [r => { r.inputs.assets = [{id: "a1", role: "html", file: {path: "con/scene.html", ...artifact}}]; }, /INVALID_ASSET_REFERENCE/],
    [r => { r.readiness.readyFrameCount = 2; }, /INCOMPLETE_SEQUENCE/],
  ];
  for (const [edit, pattern] of cases) {
    const mutated = structuredClone(result);
    edit(mutated);
    await writeFile(manifest, JSON.stringify(mutated));
    await assert.rejects(receiveMotionResult(src, out), pattern);
  }
  await writeFile(manifest, JSON.stringify(result));
  // Missing frame must reject before publication.
  await rm(join(src, pngs[2].path));
  await assert.rejects(receiveMotionResult(src, out), /ENOENT/);
  assert.deepEqual(await readdir(tmp), ["source"]);
});
