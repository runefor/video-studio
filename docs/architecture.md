# Architecture and extensions

## From brief to export

1. [Studio CLI](../scripts/studio.mjs) accepts a brief or a local media folder. [Brief parsing](../scripts/brief.mjs) and [storyboard creation](../scripts/storyboard.mjs) create a plan in `private/<slug>/video.json` and a keyed caption table in `public/<slug>/copy.md`.
2. [Plan loading](../src/prompt/plan.mjs) and the [copy-table parser](../src/shared/copy-table.mjs) turn these into render inputs. Plans contain caption keys. Engines read the corresponding text from the local table.
3. [Render dispatch](../scripts/render-project.mjs) selects the FFmpeg adapter or HyperFrames generator. Native projects live under `hyperframes/<slug>/`. [Engine execution](../scripts/engine.mjs) invokes the installed CLI.
4. [A/B choices](../scripts/choices.mjs) and [edit history](../scripts/history.mjs) manage local previews and reversible plan changes. Generated videos and review pages go under `out/`.
5. The optional [sound stage](../scripts/sound.mjs) adds sound effects to a finished render as `out/<slug>/<engine>-sound.mp4`. See [sound stage](#sound-stage).
6. Every successful `render`, `preview` and `sound` writes a [reproduction record](#reproduction-records) next to its output. `verify` checks it.

### Sound stage

`studio sound <slug> [--engine <engine>]` needs a render whose record still verifies. Otherwise it fails with `STALE_RENDER`. It writes `cues.json` from the saved plan on the same frame clock, so each cue's `t` is exactly `frame / fps`:

| Plan event | Cue type | Frame |
| --- | --- | --- |
| Start of every scene after the first | `scene_cut` | scene start |
| Scene title or body, and each caption window | `appear` | scene start, or scene start + caption `startFrame` |
| Closing logo on the last scene | `reveal` | last scene start |
| Camera technique other than `locked`, or a moving 3D camera track (not `rack-focus`) | `movement` | scene start |

When several events share a frame, Studio keeps one cue, in the order `reveal`, `scene_cut`, `appear`, `movement`. A camera move at a cut therefore gets the cut's whoosh.

It then runs the [sound-effects skill](../.agents/skills/sound-effects/SKILL.md) `sound_pass.py` through uv on `out/<slug>/<engine>.mp4`. Studio uses only the bundled CC0 kit and passes `--bundled-only` to the script. A Mixkit sound is used only when you pass a `--swaps` file that selects one and also `--allow-download`. The music bed is the plan's `music`, or `--music <file>` in `public/<slug>/`. Music needs `--music-license` (and should have `--music-source`), or the command fails with `UNKNOWN_LICENSE` before mixing. A sound with a licence other than CC0 or a Mixkit Free License, and any `--use-case` conflict, also fails with `UNKNOWN_LICENSE`.

The stage replaces the render's audio with a new mix of the plan's voiceover, the SFX and the music. The voiceover or narration keeps priority. While it is active (10 ms RMS above -50 dBFS), the music is ducked by 10 dB and the SFX by 6 dB. The ducking depth is fixed and is not checked against the voice level for each cue. The music starts where its beat grid best fits the cuts and is not looped. A track shorter than the video ends early with a fade.

Studio measures the staged MP4 again with FFmpeg `ebur128`. The integrated loudness must be within 1 LU of -16 LUFS, and the true peak must stay below -4 dBFS in stereo and in the mono downmix. A miss fails with `LOUDNESS_TARGET_MISSED` and publishes nothing. A run that wrote a report but was not published keeps it in `out/<slug>/<engine>-sound-failed/` until the next successful run. The video stream is copied unchanged, and the decoded frame count and profile are checked. The MP4, the report folder `out/<slug>/<engine>-sound/` (`SOUND.md`, `CREDITS.txt`, `report.html`, `cues.json`, `sound.json`, `checks/cue-NN.png`) and the record are staged in `out/<slug>/` and moved into place only after these checks pass.

### Reproduction records

The record is `out/<slug>/<engine>.record.json`, `<engine>-preview.record.json` or `<engine>-sound.record.json`, written by [render-record.mjs](../scripts/render-record.mjs) (`writeRecord`, `verifyRecord`). Its schema is `studio.render-record/1`. Project inputs are hashed before the render starts, so a file saved during the render makes the record stale. Hand-edited files of a generated HyperFrames project are recorded with the role `edited-snapshot`. For receipt-bearing Motion renders, use the Studio intake command below.

### Receive a Motion PNG sequence

```sh
npm run studio -- receive-motion "/path/to/motion-output" --out out/received-shot
```

Supply the directory containing Motion SDK 0.2.0's (or Studio's own `deliver --target render-result`) `render-result.json` and `frames/`. Studio validates the receipt against the locally vendored v1 schema from Motion commit `1f27b62`, checks exact rational frame timing, and reads every frame. It verifies byte lengths, SHA-256, PNG dimensions, encoding, scanlines and the presence of a nonopaque pixel for an RGBA overlay. Supported inputs are silent, noninterlaced 8-bit RGB/RGBA sequences with strictly paired producer backends and readiness policies: Motion's `dom-chromium` (`dom-frame-ready-v1`) and `html-chromium` (`html-seek-ready-v1`), or Studio's `ffmpeg-filtergraph` (`ffmpeg-filtergraph-v1`), `chromium-dom`, `hero3d-webgl2` and `hero3d-webgl2-motion` (`hf-build-ready-fence-v1`). Mismatched or unknown readiness policies fail with `UNSUPPORTED_READINESS_POLICY`.

On success, `out/received-shot/bundle/` contains the original receipt and the verified frame bytes. `out/received-shot/verification.json` records the receipt digest and the checks Studio performed. The policy is `media-inspection/1`: input binding and producer origin are unavailable for an externally supplied unsigned bundle. To place a received sequence (or a plain local PNG sequence such as an Ink Studio shot) inside `public/<slug>/` onto a scene as a background (`kind: "sequence"`) or an alpha-composited `overlay` layer, run:

```sh
npm run studio -- receive-motion "/path/to/motion-output" --out public/video-01/shot-01
npm run studio -- place-sequence video-01 1 shot-01/bundle/frames
npm run studio -- place-sequence video-01 1 hud-01/bundle/frames --overlay --from 0.4 --to 2.0
```

When placing a `.../bundle/frames` directory that has a sibling `verification.json`, Studio pins its SHA-256 automatically (`verification: {path, sha256}`) and re-verifies every frame against `bundle/render-result.json` before preflight and rendering. Each PNG fills one plan frame, so a pinned sequence must have the plan's frame rate. Placement and rendering stop with `SEQUENCE_FPS_MISMATCH` otherwise. An unpinned folder has no recorded rate and always plays one PNG per plan frame. Both FFmpeg (composited in full-chroma 8-bit planar RGB via `format=gbrp`, including lossless `editingProfile` PNG MOV hand-off) and HyperFrames render `sequence` backgrounds and `overlay` layers, and `studio.render-record/1` hashes every used PNG frame and receipt.

Use a new output directory under a Studio-controlled local parent. A failed inspection exits nonzero before publication; an existing destination is preserved. If the process is forcibly stopped while publishing, check that no other receiver is active before removing a stale `.motion-intake-publish.lock` in the output parent.

| Field | Content |
| --- | --- |
| `inputs` | SHA-256 of the plan, `copy.md`, every local asset the plan references (including model manifests), and for `sound` the source render, any `--music`, `--swaps` file and downloaded sound. Paths are relative to the working directory. Absolute paths are refused. |
| `seed`, `engine`, `backend`, `stage` | The plan seed and the effective adapter |
| `tools` | Node.js, and the engine's tools as preflight identifies them: FFmpeg, ffprobe, HyperFrames, browser and Motion SDK when used. `sound` records FFmpeg, ffprobe, the SHA-256 of `uv.lock` and `soundKit`: the manifest, script and every SFX file used. |
| `output` | Path, SHA-256, size and ffprobe facts: duration, video codec, size, frame rate and decoded frame count, audio codec, rate and channels. `sound` adds the measured loudness. |
| `command` | The Studio command that reproduces the output, such as `studio render <slug> --engine ffmpeg`. It omits the brief text and media paths of `make` or `choose`. |

`studio verify <slug> [--engine <engine>] [--json]` checks every record of that engine. It re-hashes inputs and output, re-probes the output (and re-measures loudness for `sound`), and re-identifies each recorded tool. Each record is `verified` or `rejected`, and any rejection exits with status 1. The error codes are `STALE_INPUT` (an input changed or is missing), `OUTPUT_CHANGED` (the output bytes or probed facts differ), `TOOL_MISMATCH` (a tool version, `uv.lock` or the sound kit differs), `MISSING_RECORD` and `INVALID_RECORD`. A HyperFrames `preview` opens an interactive server with no output file, so it has no record. Native HyperFrames projects have none either.

## Prompt plan v1

New prompt projects save `schemaVersion: 1` and an unsigned 32-bit `seed` (default `0`). Each scene has a stable `id`, `kind` and positive integer `frames`. The scene kinds are `card` for a generated background, `image` for a local still and `video` for local footage. Caption references, the optional camera `technique` and other existing fields keep their meaning. Scene, layer and effect IDs are unique within a plan. Keep them when reordering. The seed is available to seeded techniques and has no visual effect on the built-in tint.

Plans with an absent version or `schemaVersion: 0` still work and are read without rewriting the file. `npm run studio -- migrate <slug>` explicitly saves v1 under edit history. It assigns IDs once in scene order and replaces the saved legacy Remotion choice with its current effective FFmpeg adapter. Use `undo <slug>` to restore the previous plan.

### Narrated scenes

`scene.narration` contains ordered `copy.md` keys. `studio narrate <slug> [--voice <name>] [--json]` synthesizes each line locally—using Microsoft Heami Desktop on Windows, `say` (for example `Yuna`) on macOS, or `espeak-ng` (`ko`) on Linux—measures decoded 48 kHz PCM, and places it on the same frame clock as the scene. Set `--voice` or `VIDEO_STUDIO_VOICE` to pick another installed local voice. Speech starts 0.4 seconds into each narrated scene with 0.32 seconds between clips, rounded to whole frames. A line that exceeds its scene aborts publication. The command writes one local WAV and scene-local `captions` windows, then publishes the plan through edit history. The copy table stays the only text source.

`scene.captions` also accepts manually measured `{key, startFrame, endFrame}` windows for an existing `voiceover`. Windows are ordered, non-overlapping, and use an inclusive start and exclusive end. Generated plans bind the audio to the copy, FPS, scene order and durations with `narrationSync`. Changing that timing or text requires generating the audio again. Camera edits preserve the alignment.

The `cinematic-drift` camera technique uses a small push-in and horizontal offset with cubic ease-out. Both adapters sample it on the scene clock. In HyperFrames, a scene with only a Hero3D model applies the framing to the rendered canvas. These scene `technique` moves are 2D. They pan and zoom the composed frame (`kind: "camera"`, `space: "frame"` in the registry). A model layer's `camera` is a [spatial track](#scene-presets-and-spatial-cameras) that moves a perspective camera through the 3D scene (`kind: "camera-3d"`, `space: "world"`), so parallax, occlusion and focus change. A scene can use both. FFmpeg and HyperFrames consume the same caption windows when producing an MP4.

Scene `layers` are optional. An `adjustment` layer contains effects in paint order, above the background and below the copy and logo. Each effect uses its own `kind` to select the parameter schema. Frame windows are scene-local and use an inclusive start and exclusive end, defaulting to `0` and the scene's `frames`. Durations are integer frames at the plan FPS. An edit that shortens the scene past an explicit end frame is rejected.

A `model` layer can describe a local asset or a procedural scene preset, along with its required geometry features and output passes. For native 3D in a prompt project, select HyperFrames and use the [Hero3D WebGL2 adapter](#hero3d-in-hyperframes). For FFmpeg, reference a locally rendered image or video as the scene background. Physical import transforms belong to the scene: the layer's `transform` selects the [import transform policy](#import-transform-policy). Source hashes, compiler versions and provenance come from a [pinned bundle manifest](#externally-compiled-models).

### Preflight and extensions

`npm run studio -- techniques [--engine ffmpeg|hyperframes]` lists executable camera and effect IDs, supported engines and parameter rules as JSON. `guide` also covers editing concepts such as match cuts, which are advice for assembling a scene.

### Technique discovery and A/B selection

`guide` builds its catalogue from the same registry. Each executable card shows its category (camera, lighting, material, VFX or 3D), parameter rules, supported engines, provenance, render cost and an `apply` example. Missing parameters take the rule's `example` or `default`, a mid-range number or a neutral colour. Every FFmpeg-executable entry also gets a local synthetic clip; effects start 0.6 seconds in so the clip shows the frame before and after. An entry can declare `category` and `provenance`; without them the guide uses `camera` or `vfx` and the in-repository implementation. The Hero3D model layer is listed as the 3D card. Scene presets and spatial camera tracks are also 3D cards, with a model-layer snippet instead of an `apply` command. `liquid-glass` is the executable material card.

`apply <slug> <scene> <effect>` keeps one slot per effect kind in a `<scene-id>-fx` adjustment layer, so applying it again replaces that slot and keeps unspecified parameters. `--from` and `--to` are scene-local seconds rounded to frames. `compare --scene <n> --technique <id>` renders A (current plan) and B (that single change) from the start of the changed interval with the full export's audio at that point. The choice manifest records the change. Its keys hash the plan (including the seed), the copy, media metadata and a renderer fingerprint of the FFmpeg version output, the adapter sources and `VIDEO_STUDIO_FONT`. A mismatch blocks `choose`. Guide clips use the same fingerprint as their cache key. `undo` reverts an `apply` or a choice.

`npm run studio -- preflight <slug> [--engine ffmpeg|hyperframes] --json` reports the effective adapter, its backend and geometry support, target size, output capabilities and locally identified tool versions. Render and preview apply the same capability checks before staging. `requirements` can specify `backend`, a full-export `maxPixels` budget, exact version tokens in `tools`, an `output` profile and `rendering`. Only `raster` rendering is available; see [quality tiers](local-verification.md#quality-tiers). Unsupported requests return a code and details, with any eligible engine named where applicable. Choosing a different engine or replacing a model with a prerender is explicit.

For FFmpeg, `output: {"kind":"studio-mp4","pixelFormat":"yuv420p","audio":"none"}` asserts a profile before capture and checks the staged MP4 before publication. The profile is H.264, 8-bit opaque 4:2:0 and has no audio, or AAC with a local music or voiceover track. FFmpeg converts every scene to BT.709 limited range and tags it. HDR (PQ or HLG) and wide-gamut (Display P3 or BT.2020) clips keep their own colors and tags. Untagged HD clips are read as BT.709. Color fields reported as `unspecified` are not checked. HyperFrames `render` declares the MP4 container; for lossless PNG sequences, Straight RGBA8 overlays and zero-reencode PNG MOV hand-offs across both engines, use [`studio deliver`](#video-editing-hand-off) (`--target editing` or `--target render-result`).

#### Example for a technique contributor

To try the executable background tint, add this layer to a v1 scene that has at least 18 frames. The effect is visible on frames 6 through 17. Run preflight with `--engine ffmpeg` and render the plan.

```json
{
  "id": "warm-grade",
  "kind": "adjustment",
  "effects": [{
    "id": "amber-tint",
    "kind": "tint",
    "startFrame": 6,
    "endFrame": 18,
    "parameters": {"color": "#ec9a48", "opacity": 0.24}
  }]
}
```

To contribute a related technique, such as an exposure adjustment, add its stable ID, bounded parameter rules and supported engines to [techniques.mjs](../src/prompt/techniques.mjs). Implement the effect only in the listed adapters, map the same frame window in each implementation, and test both the decoded frames and unsupported-engine rejection. For a camera technique, use `push-in` in [camera.mjs](../src/prompt/camera.mjs) as the starting point.

Use synthetic fixtures with [technique tests](../scripts/techniques.test.mjs) and the [local smoke checks](local-verification.md). Verify the rendered output for each engine you claim to support. Keep the source and attributions for any dependency or vendored asset in [NOTICE.md](../NOTICE.md).

### Cinematic effects

Four seeded effects use the same adjustment layer. Their parameters are optional. An explicit value overrides the selected `preset`, which overrides the default. `apply` writes only the parameters you pass for these effects, so `--param preset=storm` stays effective. `techniques --engine <engine>` lists the bounds, presets, `space` and engines.

| Kind | Space | Engines | Presets | What it draws |
| --- | --- | --- | --- | --- |
| `rain` | screen | HyperFrames | `drizzle`, `storm` | Drops accumulate on the lens over `buildUp` seconds. Large drops can run down with a trail and beads. Thin streaks fall at three pseudo-depths. |
| `liquid-glass` | screen | FFmpeg, HyperFrames | `lens`, `bubble` | A circular lens on a Lissajous path magnifies the image beneath, bends it strongly near the rim and adds a rim highlight. |
| `optical-scan` | screen | FFmpeg, HyperFrames | `sweep`, `scanner` | A colored band with a bright core and trailing glow sweeps in `direction` once per `period`, over optional dark scanlines. |
| `snow` | world | HyperFrames | `flurry`, `blizzard` | Flakes fill a projected volume seen by a static camera. Depth sets fall speed, size and defocus around the `focus` plane. |

```json
{"id": "weather", "kind": "adjustment", "effects": [
  {"id": "window-rain", "kind": "rain", "parameters": {"preset": "storm", "wind": -0.2}}
]}
```

A screen-space effect lives on the image plane and ignores the scene's camera move. Snow is a world-space volume, but only relative to its own fixed camera. It does not follow the camera technique or a Hero3D model. These effects are stylized and are not physical simulations. Drops do not merge or refract the image, a drip follows a fixed acceleration curve, and the lens uses an authored offset profile rather than optics.

[cinematic.mjs](../src/effects/cinematic.mjs) samples each effect as a pure function of the effect-local time `(frame - startFrame) / fps`, a seed mixed from the plan seed and the effect ID, and the resolved parameters. It uses no clock, `Math.random` or state between frames, so repeated and shuffled seeks produce the same frame. Renaming an effect changes its random stream. Positions are normalized and sizes scale with the short edge, so previews keep the same composition. HyperFrames serves the module unchanged and draws rain, snow and scans on a canvas from `hf-seek`. The lens is an element with a Chromium-only `backdrop-filter` SVG displacement map, generated once at setup and awaited through `buildReady`. FFmpeg evaluates the same scan and lens formulas with `geq`. It computes the lens displacement maps and highlight once, moves them with `overlay` and applies them with `displace`. Both engines place the lens on whole pixels. The FFmpeg path converts the scene to planar RGB before compositing. On the synthetic checkerboard used for the timings below, the HyperFrames and FFmpeg exports match at 42.3 dB average PSNR for the lens and 43.8 dB for the scan. The same scene without effects matches at 44.4 dB. Chromium samples the displacement map bilinearly, which accounts for most of the remaining lens difference at hard edges. Rain and snow need many antialiased particles, so they have no FFmpeg adapter, and preflight names HyperFrames as the eligible engine.

`node --test scripts/cinematic-effects.test.mjs` checks the registry, parameter rejection and engine errors. It samples every preset in order and shuffled orders, checks for finite values, and decodes FFmpeg output to compare it with the JavaScript formulas and the frame window. Set `STUDIO_VERIFY_EFFECTS=1` and a local browser path to also render all four effects through HyperFrames, decode the MP4, and compare canvas pixels after shuffled `hf-seek` events.

Results from 2026-12-10 on Windows 11 Pro build 26300, AMD Ryzen 5 7500F, 32 GB RAM, NVIDIA GeForce RTX 5060 Ti, Node.js 26.12.1, FFmpeg 8.1.1 (Gyan full build), HyperFrames 0.9.106 with four capture workers and hardware GPU, and Chrome 158.0.8127.108. Each export is one 90-frame 1920×1080 scene at 30 fps over a synthetic PNG with default parameters. Wall time covers `studio render`, including engine startup, over two runs per row in each of up to three sessions. The FFmpeg lens range covers only the two sessions after its rewrite. Other agents were rendering on the same machine, so HyperFrames times vary widely and differences below about 20 seconds are noise. Draw time is the median and 95th percentile of one `hf-seek` call per frame in headless Chrome at 1920×1080, over 120 seeks.

| Effect | FFmpeg export | HyperFrames export | HyperFrames draw per frame |
| --- | --- | --- | --- |
| none (baseline) | 0.5–0.6 s | 17.1–40.8 s | n/a |
| `rain` | unsupported | 17.2–38.8 s | 7.2 ms, p95 10.3 ms |
| `liquid-glass` | 1.4–3.7 s | 19.6–37.4 s | 0.0 ms in script; the compositor applies the displacement during capture and was not timed separately |
| `optical-scan` | 2.2–3.6 s | 15.4–67.6 s | 2.7 ms, p95 3.6 ms |
| `snow` | unsupported | 14.9–25.3 s | 7.9 ms, p95 11.2 ms |

One HyperFrames snow render failed under that load, which ended the second session. Snow renders passed in the first and third sessions. The first FFmpeg lens adapter evaluated full displacement maps for every frame and took about 40 seconds. Computing the maps once and moving them brought this down to the times shown.

All four effects are original Studio code and procedural, with no textures, models or third-party shaders. The MengTo/Skills and Exuvia references in [NOTICE.md](../NOTICE.md) were not used as sources.

## Hero3D in HyperFrames

Put a self-contained GLB under `public/<slug>/`. Add a model layer to a v1 scene and select the HyperFrames engine. This example turns the model from -25° to 35° over the scene, inclusive of its first and last frames.

```json
{
  "id": "hero-main",
  "kind": "model",
  "asset": "models/hero.glb",
  "passes": ["color"],
  "rotationY": [-25, 35]
}
```

`studio preflight <slug> --engine hyperframes --json` identifies the `hero3d-webgl2` backend and validates the model. `studio render <slug> --engine hyperframes` exports H.264 MP4. The model budget is 16 MiB, one million accessor elements, 256 nodes and 128 primitives per GLB. A job can prepare up to four model scenes with one model per scene. Unsupported features, glTF sidecars and non-color passes are rejected.

### Supported glTF subset

The adapter reads static, opaque GLB 2.0 with one embedded buffer through the ordinary three.js glTF loader. Each primitive must be a triangle list with exactly `POSITION` and `NORMAL`. Authored normals are used as written, so split normals keep hard edges and smooth groups stay smooth. Several material slots become several primitives, each with its own `pbrMetallicRoughness` base color, metallic and roughness factors and an optional emissive factor.

The following fail with `UNSUPPORTED_MODEL` before capture instead of rendering differently: images and textures (and with them texture color spaces, normal maps and UV seams), `TANGENT`, `COLOR_n` and any other attribute except unused `TEXCOORD_n` sets, missing normals, non-triangle modes, `BLEND` or `MASK` alpha, skins, morph targets, animations, any `extensions` and external URIs. Render textured or skinned assets to a local image or video, or prerender them.

### Import transform policy

`transform` is explicit on GLB layers.

| `transform` | Behavior | Use it for |
| --- | --- | --- |
| `fit` (default) | Scales the longest side of the bounding box to 2 units and moves its center to the origin. This is the original Hero3D behavior. | one hero object framed by the default camera |
| `physical` | Keeps the asset's metres, origin and +Y-up orientation unchanged. | environments, sets and assets placed against a camera track |

Presets are authored in metres with the floor or rig center at the origin, so they take no import transform. The policy is implemented once as `placeModel(model, fit)` in the vendored [hero3d runtime](../.agents/skills/motionmaxxing/runtime/hero3d/hero3d.js), where `fit` is `2` or `false`.

### Scene presets and spatial cameras

A model layer can use a procedural `preset` instead of an `asset`. Presets build original geometry from the plan `seed` with the page's single Three.js instance. The same seed gives the same scene, and a new seed rearranges it. The schema validates every layer field, and `studio techniques --engine hyperframes` lists them.

| Preset | Scene | Default camera, lighting, material |
| --- | --- | --- |
| `mechanical-hero` | Three meshing gears with axles on a back plate. Tooth counts and layout come from the seed, and the gears turn at their exact ratios. | `orbit`, `low-key`, `chrome` |
| `product-reveal` | A lathed bottle with a chrome cap on a turntable pedestal, foreground stones, a ground shadow and a moving light sweep. | `dolly`, `studio`, `brandPlastic` `#d9622b` |
| `architecture` | An open pavilion in metres with a plinth, steps, a seeded column count, a roof and a back wall with an opening. | `crane`, `daylight`, `satin` `#d7d2c8` |

```json
{
  "id": "set-1",
  "kind": "model",
  "preset": "product-reveal",
  "material": "satin",
  "color": "#3a6ea5",
  "lighting": "studio",
  "camera": {"track": "rack-focus", "target": [0, 1.3, 0], "radius": 8, "height": 0.3, "fromFocus": 5, "toFocus": 8}
}
```

`lighting` is `studio`, `low-key` or `daylight` and also applies to GLB layers. `material` is a hero3d recipe (`chrome`, `satin`, `brandPlastic`, `iridescent` or `glass`) with an optional `color`. `camera.track` selects one of the following tracks. Each pose is a pure function of the scene-local frame, eased with `smooth` (default) or `linear` and clamped to the first and last frame. Unset parameters use the defaults that `studio techniques` lists. Azimuth `0` places the camera on +Z, and heights are relative to `target`.

| Track | Movement | Parameters |
| --- | --- | --- |
| `orbit` | Around `target` at a fixed radius and height | `radius`, `height`, `fromAzimuth`, `toAzimuth` |
| `dolly` | Along a line toward `target` | `azimuth`, `height`, `fromDistance`, `toDistance` |
| `crane` | Vertically while aimed at `target` | `azimuth`, `radius`, `fromHeight`, `toHeight` |
| `rack-focus` | None. The depth-of-field focus distance moves. | `azimuth`, `radius`, `height`, `fromFocus`, `toFocus`, `aperture`, `maxBlur` |

All tracks also take `target`, `fov` and `ease`. `rotationY` still turns the layer's `hero` object.

#### Measured budget

[Preset tests](../scripts/scene-presets.test.mjs) keep every preset at or below 20,000 scene triangles and 24 meshes for any seed. The following were measured on Windows 11 Pro build 26300 with an AMD Ryzen 5 7500F, 32 GB RAM and an NVIDIA GeForce RTX 5060 Ti (ANGLE Direct3D 11), Chrome 158.0.8127.108, Node.js 26.12.1, HyperFrames 0.9.106 and FFmpeg 8.1.1, at 1920×1080, 25 fps, export quality and seed 7.

| Scene (camera) | Scene triangles, seeds 0–63 | Meshes | WebGL draw calls per frame | Triangles drawn per frame | Seek to ready, median / max |
| --- | --- | --- | --- | --- | --- |
| `mechanical-hero` (orbit) | 9,652–12,840 | 7 | 7 | 9,844 | 1.4 / 45.1 ms (first seek) |
| `product-reveal` (dolly) | 2,928 | 6 | 60–62 | 19,452 | 4.0 / 5.8 ms |
| `architecture` (crane) | 180–228 | 15–19 | 31 | 362 | 1.3 / 2.6 ms |
| `product-reveal` (rack-focus) | 2,928 | 6 | 75–77 | 25,312 | 4.7 / 6.7 ms |

Draw calls and drawn triangles count every WebGL draw in a seek, including the shadow map, the per-frame light-sweep environment bake and post-processing. They were recorded by wrapping the WebGL2 draw functions in the generated composition. The four 60-frame scenes rendered through `studio render` in 30.3 to 30.7 s over two runs, with 28.2 to 29.1 s of capture (about 118 to 121 ms per frame, mostly HyperFrames screenshot capture and encoding). The two 60-frame Blender fixture scenes below rendered in 19.9 to 24.3 s over two runs. These figures describe this machine. Measure again on other hardware.

#### Keyframe contact sheets

Generate review sheets locally after a render. They stay in the ignored `out/` directory.

```sh
ffmpeg -v error -i out/scene-01/hyperframes.mp4 \
  -vf "select='not(mod(n\,30))',scale=640:-1,tile=4x2" -frames:v 1 -fps_mode passthrough out/scene-01/contact-sheet.png
```

#### Blender fixture

[`fixture-01.py`](../scripts/blender/fixture-01.py) generates a neutral GLB from code with seed `1`. It is pinned to Blender 5.2 and exits on any other version. One mesh with three material slots contains a 4 × 4 m floor tile, a flat-shaded hexagonal column, a smooth cylinder with hard cap edges and a smooth sphere. The export contains normals but no UVs, tangents or vertex colors.

```sh
blender --background --factory-startup --python scripts/blender/fixture-01.py -- public/scene-02/fixture-01.glb
```

Blender 5.2.3 LTS with glTF I/O 5.2.41 produced an identical file on repeated runs (SHA-256 `a009b30a10d530b3bc4b3e0dce72340556ce702b215fde5498b6420b463be534`). Use it with `"transform": "physical"` and a camera track to check scale, origin and hard edges, and with `fit` to check single-object framing. Keep the GLB local like other project media.

#### Add a scene preset or camera track

1. Add an entry to `scenePresets` in [scene-presets.mjs](../src/hero3d/scene-presets.mjs). Give it a `name`, a default `camera`, `lighting` and `material`, and optional hero3d `options` such as a shadow `ground`.
2. Write `layout(random)` so it returns plain data derived only from the seeded `random`. Do not use `Math.random`, clocks or network access.
3. Write `build(THREE, layout, material, scene)` with the `THREE` it receives and `material(name, color)`, which returns a hero3d recipe. Work in metres with +Y up. Return `{hero, ...parts}`. The `hero` group receives `rotationY`.
4. For motion, add `animate(layout, seconds, progress)` and return absolute object transforms or hero3d state such as `sweep`. Never accumulate state between frames.
5. Run `npm run verify`. The preset tests check every preset for seed determinism, seed variation, the triangle and mesh budget, and repeated or reordered frames. Add a test for any geometric rule your layout relies on, as the gear clearance test does.
6. Add the layer to a draft plan, render it with HyperFrames, make a contact sheet and look at the frames.

For a camera track, add bounded parameters with defaults to `cameraTracks` and a case to `trackPose`. The tests check every track for purity, clamping and finite poses. Add path assertions for the new move. The schema, registry and adapter all read the same tables.

The [frame lifecycle](../src/hero3d/frame-lifecycle.mjs) carries the frame index, rational FPS, viewport, uint32 seed and quality. The authored rotation is a pure function of the scene-local frame. HyperFrames waits for local assets and shader warmup via `buildReady`. Each export seek registers an asynchronous WebGL completion fence with `waitUntil`. Older readiness results cannot authorize capture for a newer frame. Resize invalidates the current frame, and cancellation or device loss releases the adapter's owned resources. The composition performs one staged GLB fetch per model scene during setup and uses no external model dependencies.

Use the HyperFrames preview for model scenes. To change their duration through the CLI, use `edit <slug> <scene> --seconds <seconds> --no-compare`. The existing edit comparison uses the FFmpeg adapter.

Hero3D export uses one HyperFrames worker with strict capture readiness, a 15-minute producer deadline, and a separate staged output. Studio checks the frame count, FPS, dimensions and codec before replacing an existing output. The browser regression covers repeated and backward seeks across a cut with exact pixel hashes on the same browser/backend, plus context loss and the legacy motionmaxxing demo. See [local verification](local-verification.md) for the opt-in command.

### Externally compiled models

A model layer can reference a GLB compiled by the external asset compiler (`asset-forge`) through that bundle's versioned manifest. Studio reads only the manifest and the GLB it lists. It does not run or import the compiler, and plans without a manifest keep working unchanged. Copy the bundle directory under `public/<slug>/` and pin the digest from its `manifest.sha256`, taken from a trusted source.

```json
{
  "id": "prop-main",
  "kind": "model",
  "asset": "prop/asset.glb",
  "manifest": {"path": "prop/manifest.json", "sha256": "<64 lowercase hex>"},
  "rotationY": [-55, -20]
}
```

Preflight and staging run the same [manifest checks](../scripts/asset-manifest.mjs) before any HyperFrames work. Then the usual Hero3D GLB checks apply.

| Check | Supported | Failure code |
| --- | --- | --- |
| Manifest bytes | SHA-256 equals the plan pin, at most 256 KiB, UTF-8 JSON object | `MANIFEST_HASH_MISMATCH`, `INVALID_MANIFEST` |
| Contract version | `manifest_version` 1, with only bundle v1 top-level fields | `UNSUPPORTED_MANIFEST` (`field`, `supported`, `actual`) |
| Source hash | `asset` equals the manifest directory plus `formats.glb`. The file is listed as `kind: glb`, and its byte count and SHA-256 match | `INVALID_PLAN`, `ASSET_HASH_MISMATCH` |
| Units and axes | Meters, right-handed, `+Y` up, `+Z` forward | `UNSUPPORTED_MANIFEST` |
| Compiler version | `provenance.blender.version` >=5.0.0 <6.0.0 | `UNSUPPORTED_MANIFEST` |
| License and provenance | origin `asset-forge-synthetic`, license `LicenseRef-AssetForge-Private`; no compiler check recorded as `fail` | `UNSUPPORTED_MANIFEST`, `INVALID_MANIFEST` |
| PBR color space | Base color maps are `sRGB`, normal and ORM maps `Non-Color` | `INVALID_MANIFEST` |
| Textures, LOD, colliders, rig | Constant-factor PBR only, no LOD or collision geometry, at most a static `rigid_hierarchy` in its `authored_static` pose | `UNSUPPORTED_MANIFEST` |

Unsupported features are never dropped. The error names the field and the action, such as exporting without LODs or prerendering the model as an image or video scene. The original bundle under `public/<slug>/` is read-only input. The derived copy is staged as `assets/model-N.glb` in a snapshot under `private/<slug>/hyperframes/<key>/`. The key is a SHA-256 over the composition, which records the pinned manifest digest and render options, and over every staged byte including the GLB and pinned runtime. A change to the GLB, compiler or contract version, or options produces a new snapshot without replacing the previous one. The manifest is not shipped to the browser, and the composition fetches only its staged loopback GLB.

### Use Motion Core for Hero3D frame capture

Download `runefor-motion-0.1.0.tgz` from the [private Motion SDK release](https://github.com/runefor/motion/releases/tag/v0.1.0) to `private/.motion-sdk/`, or set `MOTION_SDK_TARBALL` to the local archive path. This adapter uses the system `tar` command to read Motion Core after verifying the release archive's pinned SHA-256. The archive stays outside the tracked Studio tree. It is optional during installation and regular FFmpeg or HyperFrames use.

Set this on a model plan and select the HyperFrames engine.

```json
"requirements": {
  "backend": "hero3d-webgl2-motion",
  "tools": {"motion": "0.1.0"}
}
```

Preflight reports the Motion version. The SDK evaluates the rational frame clock and runs prepare, readiness, capture and disposal. Readiness draws the Hero3D canvas and waits for its WebGL fence. Capture copies that frame onto the composition canvas, which HyperFrames uses for the final MP4. The archive is only used to stage the browser module. Playwright and a second Three.js installation are unnecessary for this path.

The shared producer receipts and standalone cross-repository result delivery remain in the [cross-repository integration](https://github.com/runefor/video-studio/issues/11).

## Video Editing hand-off

`npm run studio -- deliver <slug> --target editing [--engine ffmpeg|hyperframes] [--out <dir>] [--no-verify]` hands a prompt project to the Video Editing CLI through its shipped `editing.external-asset/1` intake, and `npm run studio -- deliver <slug> --target render-result [--engine ffmpeg|hyperframes] [--profile png-sequence-rgb/1|png-sequence-rgba/1] [--derive-mov] [--out <dir>]` writes a common `render-result/1` sequence bundle validated against [`render-result-v1.schema.json`](../src/contracts/render-result-v1.schema.json).

1. **Gate before rendering.** [`requireEditingDelivery`](../src/prompt/render-contract.mjs) accepts FFmpeg or HyperFrames plans at 25 fps (the Shotcut boundary in [AGENTS.md](../AGENTS.md)) with no `music`, `voiceover` or `narration`, at most 1500 frames and within the 4 GiPx sequence budget. [`requireRenderResultDelivery`](../src/prompt/render-contract.mjs) applies the same silent frame/pixel bounds to `png-sequence-rgb/1` (25 or 30 fps on either engine) and `png-sequence-rgba/1` (HyperFrames only, rejecting opaque `image`/`video` scene backgrounds before launch). Studio never retimes, transcodes or drops audio to fit.
2. **Capture and canonicalize losslessly.** On `--target editing`, FFmpeg renders directly with `editingProfile` (lossless RGB24 PNG in MOV, 1/25 timescale, no audio). HyperFrames renders with `--format png-sequence --workers 1 --sdr --no-best-effort`: for `png-sequence-rgb/1` and `editing.external-asset/1`, `#main` keeps the style's opaque ground so `liquid-glass` backdrop refraction matches regular exports with zero 8-bit re-compositing loss; for `png-sequence-rgba/1`, `#main`, `section`, `.shape` and Hero3D `daylight` sky backgrounds clear to transparent, and [`OutputShader.js`](../.agents/skills/motionmaxxing/runtime/hero3d/vendor/addons/shaders/OutputShader.js) unpremultiplies linear RGB before tone mapping and `sRGBTransferOETF` (then repremultiplies) so `rack-focus` DOF and bloom edges emit halo-free Straight RGBA8 pixels. [`png-canonical.mjs`](../scripts/png-canonical.mjs) unfilters raw 1-based screenshots, strips ancillary chunks to strictly `IHDR` + `IDAT` + `IEND`, re-indexes to 0-based `frames/frame-000000.png`, enforces `MISSING_OVERLAY_ALPHA` when `png-sequence-rgba/1` has no transparent pixel, and remuxes MOV targets via `ffmpeg -c:v copy` (`png-packet-copy`) without pixel re-encoding.
3. **Write the bundle.** For `--target editing`, `--out` (default `out/<slug>/delivery/`, ignored by Git) holds exactly `asset.mov` and a canonical `asset.json` sidecar (`kind: "opaque"`, full-range RGB, untagged primaries and transfer). `producer` records `video-studio`, the package version, the effective backend (`ffmpeg-filtergraph`, `chromium-dom`, `hero3d-webgl2` or `hero3d-webgl2-motion`), `source_sha256` ([FFmpeg](../scripts/render-ffmpeg.mjs) or [HyperFrames](../scripts/render-hyperframes.mjs) renderer fingerprint) and `job_sha256` (exact `video.json` bytes). For `--target render-result` (default `out/<slug>/render-result/`), the directory holds `render-result.json` and `frames/`, plus `movie.mov` and `derivation.json` (`derivation/1`) when `--derive-mov` is passed; the bundle can be ingested directly by `studio receive-motion` for multi-pass `place-sequence --overlay` compositing.
4. **Verify with Editing.** On `--target editing` with `VIDEO_EDITING_HOME` set, Studio runs `npm run vedit -- motion verify-asset <bundle> --json` on the staged bundle and publishes it only on `code: ok`. A rejection is reported with Editing's code and message, and Studio exits with Editing's exit code (for example 6 for `verification`). Without `VIDEO_EDITING_HOME`, the command stops before rendering with `unverified: set VIDEO_EDITING_HOME`. `--no-verify` publishes the bundle and reports `verified: false`.

Success means the bytes satisfy Editing's intake profile or the common `render-result/1` schema. Placing an `editing.external-asset/1` bundle in a Shotcut timeline is a separate, qualified step on the Editing side.

## Segmented 4K/60fps rendering

`npm run studio -- render-segmented <slug> [--fps 25|30|60] [--width <px> --height <px> | --4k] [--mode native|fps-convert|interpolate] [--interpolator mci|blend|<tool>] [--upscale none|lanczos|bicubic] [--max-segment-frames <N>] [--max-segment-mb <MiB>] [--no-resplit] [--compare-modes] [--out <dir>] [--json]` renders long or high-resolution timelines without weakening single-sequence `render-result/1` limits (`<= 1500` frames, `<= 4 GiPx`, `<= 80 MiB` per frame, `<= 2048 MiB` per sequence — at `3840×2160`, at most `517` frames per segment).

- **Global rational timeline.** Source cut frames are mapped to the target clock with exact `BigInt` ceiling division (`ceil(sourceFrame * dIn * nOut / (nIn * dOut))`), avoiding per-shot rounding drift. For example, 10 shots of 49 frames at `25/1` (`19.6 s`) map to `1176` frames at `60/1` with exact cut indices `[0, 118, 236, 353, 471, 588, 706, 824, 941, 1059, 1176]`, and a cue at `25/1` frame `50` (`2.000 s`) maps to `60/1` frame `120`.
- **Budgeting and dynamic byte re-splitting.** Segments never cross editorial shot cuts. When a captured segment's canonical PNG bytes exceed the byte budget, it is re-split into contiguous sub-segments unless `--no-resplit` is set (`SEQUENCE_TOO_LARGE`). Every segment (and source shot in transform modes) is validated through unmodified `receiveMotionResult()`.
- **Explicit transforms and honest lineage.** `native` renders on the remapped output clock (refusing mismatched pinned sequences with `SEQUENCE_FPS_MISMATCH`). `fps-convert` and `interpolate` (`mci` bidirectional `minterpolate` or `blend`, with no silent fallback for missing external tools) operate on isolated single shots (never blending across cuts) and require explicit `--upscale lanczos|bicubic` whenever dimensions change. Outputs record `lineage.json` (`studio.segmented-lineage/1`, `losslessPacketCopy: false`) and `qa-report.json` / `QA.md` (`studio.segmented-qa/1`), including decoded frame/PTS/audio checks and cut-boundary checks (`CROSS_CUT_GHOSTING`, `SEQUENCE_CONTINUITY_MISMATCH`). Re-encoded or transformed outputs are never emitted as `derivation/1` `png-packet-copy`, and existing `validatePlan` (25/30 fps default) and `deliver --target editing` (25 fps) boundaries remain unchanged.

## Staged Motion 0.2.0 CLI and Editing `strict-handoff/1` verification

`scripts/motion-sdk.mjs` pins both `runefor-motion-0.2.0.tgz` and `runefor-motion-0.1.0.tgz` using a pure-Node USTAR regular-file reader (no shelling out, no Motion/Editing internal module imports). `src/contracts/render-result-v1.schema.json` matches Motion's approved Common Render Result v1 schema (`529d136c88c122a5be34f61993f7429d2636d30a6c7f316064af2abff45fa44c`).

- `npm run studio -- render-motion <manifest.json> --out <dir> [--profile png-sequence-rgba/1|png-sequence-rgb/1] [--derive-mov] [--verify-editing] [--editing-policy strict-handoff/1|media-inspection/1]` extracts the verified tarball into isolated staging (keeping `sdk/` free of symlinks so Motion's `identifySdk` passes), runs `doctor` preflight, ingests the output via `receiveMotionResult()`, optionally muxes a rational-FPS `derivation/1` packet-copied MOV (`muxPngSequenceToMov` supports e.g. `30000/1001` with `trackTimescale: 30000`), and optionally calls Video Editing's `motion verify-result`.
- `npm run studio -- deliver <slug> --target render-result --derive-mov --verify-editing [--editing-policy strict-handoff/1|media-inspection/1]` validates Studio-produced `render-result/1 + derivation/1` bundles against Editing's `motion verify-result` and writes `verification.json` outside the bundle.

## Audio markers pipeline (`audio-markers/1`)

`scripts/audio-markers.mjs` provides optional, zero-dependency audio-to-timeline marker mapping without adding Gemini, Web Audio, or Essentia dependencies to Motion or Studio:

1. **Map (`studio markers map`).** Maps source ticks (e.g. `48000` Hz with `trimStartTicks`) onto `#40`'s exact `BigInt` rational global clock using causal ceiling quantization (`ceil(t_cue * fps)`). Cues owned by Shot A whose causal start frame falls at or past `shotA.endFrame` are never leaked into Shot B; they are reported in `unrepresentable` (`SHOT_START_FRAME_UNREPRESENTABLE`). Outputs immutable `audio-markers/1` (`markers.json`) and `studio.audio-markers-plan/1` (`markers-plan.json`), including `negativeControlWithoutTrim` to catch ignored head trims.
2. **Analyze (`studio markers analyze`).** Optional local PCM/float RIFF/WAVE energy-flux onset extractor gated on explicit `--audio-source` and `--audio-license` (`UNKNOWN_LICENSE`). Records per-event sample `tick`, `uncertaintyTicks`, `strength`, and `tempoRegime` (`irregular` / `steady` / `single`), failing closed (`UNSUPPORTED_AUDIO_FORMAT`, `CORRUPT_AUDIO_DATA`, `NO_RELIABLE_ONSETS`) with no silent BPM fallback.
3. **Compare (`studio markers compare`).** Renders the same scene before and after marker reaction (on `ffmpeg` or staged `motion` `0.2.0`), preserves optional licensed original audio without time-stretching, verifies decoded frames, zero PTS drift, and repeat-render `framehash` determinism, and writes `preview-before.png`, `preview-after.png`, `before.mp4`, `after.mp4`, `comparison.json` (`studio.audio-markers-comparison/1`), and `comparison.html`.

## Add a native project

Use a neutral slug and the engine layout in [AGENTS.md](../AGENTS.md). HyperFrames uses a seekable HTML timeline. Store the caption table and project media locally.
