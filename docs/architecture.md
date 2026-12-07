# Architecture and extensions

## From brief to export

1. [Studio CLI](../scripts/studio.mjs) accepts a brief or a local media folder. [Brief parsing](../scripts/brief.mjs) and [storyboard creation](../scripts/storyboard.mjs) create a plan in `private/<slug>/video.json` and a keyed caption table in `public/<slug>/copy.md`.
2. [Plan loading](../src/prompt/plan.mjs) and the [copy-table parser](../src/shared/copy-table.mjs) turn these into render inputs. Plans contain caption keys. Engines read the corresponding text from the local table.
3. [Render dispatch](../scripts/render-project.mjs) selects the FFmpeg adapter or HyperFrames generator. Native projects live under `hyperframes/<slug>/`. [Engine execution](../scripts/engine.mjs) invokes the installed CLI.
4. [A/B choices](../scripts/choices.mjs) and [edit history](../scripts/history.mjs) manage local previews and reversible plan changes. Generated videos and review pages go under `out/`.

## Prompt plan v1

New prompt projects save `schemaVersion: 1` and an unsigned 32-bit `seed` (default `0`). Each scene has a stable `id`, `kind` and positive integer `frames`. The scene kinds are `card` for a generated background, `image` for a local still and `video` for local footage. Caption references, the optional camera `technique` and other existing fields keep their meaning. Scene, layer and effect IDs are unique within a plan. Keep them when reordering. The seed is available to seeded techniques and has no visual effect on the built-in tint.

Plans with an absent version or `schemaVersion: 0` still work and are read without rewriting the file. `npm run studio -- migrate <slug>` explicitly saves v1 under edit history. It assigns IDs once in scene order and replaces the saved legacy Remotion choice with its current effective FFmpeg adapter. Use `undo <slug>` to restore the previous plan.

Scene `layers` are optional. An `adjustment` layer contains effects in paint order, above the background and below the copy and logo. Each effect uses its own `kind` to select the parameter schema. Frame windows are scene-local and use an inclusive start and exclusive end, defaulting to `0` and the scene's `frames`. Durations are integer frames at the plan FPS. An edit that shortens the scene past an explicit end frame is rejected.

A `model` layer can describe a local `asset` in GLB or glTF form, required `features` such as `skinning` or `uv-sets`, and output `passes` such as `color`, `alpha` or `depth`. Current prompt adapters reject it before opening the model. To composite rendered 3D today, explicitly reference a local prerender as the scene's image or video. Physical import transforms, recipe and source hashes, and compiler provenance belong to the [asset manifest contract](https://github.com/runefor/video-studio/issues/12).

### Preflight and extensions

`npm run studio -- techniques [--engine ffmpeg|hyperframes]` lists executable camera and effect IDs, supported engines and parameter rules as JSON. `guide` also covers editing concepts such as match cuts, which are advice for assembling a scene.

`npm run studio -- preflight <slug> [--engine ffmpeg|hyperframes] --json` reports the effective adapter, its backend and geometry support, target size, output capabilities and locally identified tool versions. Render and preview apply the same capability checks before staging. `requirements` can specify `backend`, a full-export `maxPixels` budget, exact version tokens in `tools`, and an `output` profile. Unsupported requests return a code and details, with any eligible engine named where applicable. Choosing a different engine or replacing a model with a prerender is explicit.

For FFmpeg, `output: {"kind":"studio-mp4","pixelFormat":"yuv420p","audio":"none"}` asserts a profile before capture and checks the staged MP4 before publication. The profile is H.264, 8-bit opaque 4:2:0 and has no audio, or AAC with a local music or voiceover track. Color fields reported as `unspecified` leave color tags unconstrained. HyperFrames currently declares the MP4 container only. Delivery PNG sequences, PNG MOV, ProRes, HDR and alpha guarantees require the [common render-result integration](https://github.com/runefor/video-studio/issues/11).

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

## Add a native project

Use a neutral slug and the engine layout in [AGENTS.md](../AGENTS.md). HyperFrames uses a seekable HTML timeline. Store the caption table and project media locally.
