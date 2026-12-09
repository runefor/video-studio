# Architecture and extensions

## From brief to export

1. [Studio CLI](../scripts/studio.mjs) accepts a brief or a local media folder. [Brief parsing](../scripts/brief.mjs) and [storyboard creation](../scripts/storyboard.mjs) create a plan in `private/<slug>/video.json` and a keyed caption table in `public/<slug>/copy.md`.
2. [Plan loading](../src/prompt/plan.mjs) and the [copy-table parser](../src/shared/copy-table.mjs) turn these into render inputs. Plans contain caption keys. Engines read the corresponding text from the local table.
3. [Render dispatch](../scripts/render-project.mjs) selects the FFmpeg adapter or HyperFrames generator. Native projects live under `hyperframes/<slug>/`. [Engine execution](../scripts/engine.mjs) invokes the installed CLI.
4. [A/B choices](../scripts/choices.mjs) and [edit history](../scripts/history.mjs) manage local previews and reversible plan changes. Generated videos and review pages go under `out/`.

## Prompt plan v1

New prompt projects save `schemaVersion: 1` and an unsigned 32-bit `seed` (default `0`). Each scene has a stable `id`, `kind` and positive integer `frames`. The scene kinds are `card` for a generated background, `image` for a local still and `video` for local footage. Caption references, the optional camera `technique` and other existing fields keep their meaning. Scene, layer and effect IDs are unique within a plan. Keep them when reordering. The seed is available to seeded techniques and has no visual effect on the built-in tint.

Plans with an absent version or `schemaVersion: 0` still work and are read without rewriting the file. `npm run studio -- migrate <slug>` explicitly saves v1 under edit history. It assigns IDs once in scene order and replaces the saved legacy Remotion choice with its current effective FFmpeg adapter. Use `undo <slug>` to restore the previous plan.

### Narrated scenes

`scene.narration` contains ordered `copy.md` keys. On Windows, `studio narrate <slug>` synthesizes each line with Microsoft Heami Desktop, measures decoded PCM, and places it on the same frame clock as the scene. Speech starts 0.4 seconds into each narrated scene with 0.32 seconds between clips, rounded to whole frames. A line that exceeds its scene aborts publication. The command writes one local WAV and scene-local `captions` windows, then publishes the plan through edit history. The copy table stays the only text source.

`scene.captions` also accepts manually measured `{key, startFrame, endFrame}` windows for an existing `voiceover`. Windows are ordered, non-overlapping, and use an inclusive start and exclusive end. Generated plans bind the audio to the copy, FPS, scene order and durations with `narrationSync`. Changing that timing or text requires generating the audio again. Camera edits preserve the alignment.

The `cinematic-drift` camera technique uses a small push-in and horizontal offset with cubic ease-out. Both adapters sample it on the scene clock. In HyperFrames, a scene with only a Hero3D model applies the framing to the rendered canvas. FFmpeg and HyperFrames consume the same caption windows when producing an MP4.

Scene `layers` are optional. An `adjustment` layer contains effects in paint order, above the background and below the copy and logo. Each effect uses its own `kind` to select the parameter schema. Frame windows are scene-local and use an inclusive start and exclusive end, defaulting to `0` and the scene's `frames`. Durations are integer frames at the plan FPS. An edit that shortens the scene past an explicit end frame is rejected.

A `model` layer can describe a local asset and its required geometry features and output passes. For native 3D in a prompt project, select HyperFrames and use the [Hero3D WebGL2 adapter](#hero3d-in-hyperframes). For FFmpeg, reference a locally rendered image or video as the scene background. Physical import transforms belong to the scene. Source hashes, compiler versions and provenance come from a [pinned bundle manifest](#externally-compiled-models).

### Preflight and extensions

`npm run studio -- techniques [--engine ffmpeg|hyperframes]` lists executable camera and effect IDs, supported engines and parameter rules as JSON. `guide` also covers editing concepts such as match cuts, which are advice for assembling a scene.

### Technique discovery and A/B selection

`guide` builds its catalogue from the same registry. Each executable card shows its category (camera, lighting, material, VFX or 3D), parameter rules, supported engines, provenance, render cost and an `apply` example. Missing parameters take the rule's `example` or `default`, a mid-range number or a neutral colour. Every FFmpeg-executable entry also gets a local synthetic clip; effects start 0.6 seconds in so the clip shows the frame before and after. An entry can declare `category` and `provenance`; without them the guide uses `camera` or `vfx` and the in-repository implementation. The Hero3D model layer is listed as the 3D card. No material technique is executable yet.

`apply <slug> <scene> <effect>` keeps one slot per effect kind in a `<scene-id>-fx` adjustment layer, so applying it again replaces that slot and keeps unspecified parameters. `--from` and `--to` are scene-local seconds rounded to frames. `compare --scene <n> --technique <id>` renders A (current plan) and B (that single change) from the start of the changed interval with the full export's audio at that point. The choice manifest records the change. Its keys hash the plan (including the seed), the copy, media metadata and a renderer fingerprint of the FFmpeg version output, the adapter sources and `VIDEO_STUDIO_FONT`. A mismatch blocks `choose`. Guide clips use the same fingerprint as their cache key. `undo` reverts an `apply` or a choice.

`npm run studio -- preflight <slug> [--engine ffmpeg|hyperframes] --json` reports the effective adapter, its backend and geometry support, target size, output capabilities and locally identified tool versions. Render and preview apply the same capability checks before staging. `requirements` can specify `backend`, a full-export `maxPixels` budget, exact version tokens in `tools`, an `output` profile and `rendering`. Only `raster` rendering is available; see [quality tiers](local-verification.md#quality-tiers). Unsupported requests return a code and details, with any eligible engine named where applicable. Choosing a different engine or replacing a model with a prerender is explicit.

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

`studio preflight <slug> --engine hyperframes --json` identifies the `hero3d-webgl2` backend and validates the model. `studio render <slug> --engine hyperframes` exports H.264 MP4. The current adapter accepts opaque, untextured, static GLB 2.0 with embedded geometry and standard PBR material factors. It centers the model and fits its longest dimension to two scene units. The model budget is 16 MiB, one million accessor elements, 256 nodes and 128 primitives per GLB. A job can prepare up to four model scenes with one model per scene. Unsupported features, glTF sidecars and non-color passes are rejected.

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

## Add a native project

Use a neutral slug and the engine layout in [AGENTS.md](../AGENTS.md). HyperFrames uses a seekable HTML timeline. Store the caption table and project media locally.
