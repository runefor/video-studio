# Changelog

Changes promoted from `develop` to `main`. Each entry links the issue that holds the acceptance evidence.

## Unreleased

### Added

- Cinematic effects `rain`, `liquid-glass`, `optical-scan` and `snow` as seeded adjustment-layer effects. All four run in HyperFrames, and glass and scan also run in FFmpeg ([#6](https://github.com/runefor/video-studio/issues/6)).
- `apply <slug> <scene> <effect>` for one scene, with `undo`. `compare --scene <n> --technique <id>` previews only the changed interval. The guide catalogue is built from the registry ([#7](https://github.com/runefor/video-studio/issues/7)).
- Procedural Hero3D presets (`mechanical-hero`, `product-reveal`, `architecture`) and the spatial camera tracks orbit, dolly, crane and rack focus. A model layer's `transform` is `fit` or `physical` ([#8](https://github.com/runefor/video-studio/issues/8)).
- Visual regression checks in `npm test`, `npm run bench`, and `preview`/`export` raster tiers ([#9](https://github.com/runefor/video-studio/issues/9)).
- Model layers can reference an externally compiled GLB through a pinned bundle manifest (`manifest: {path, sha256}`) ([#12](https://github.com/runefor/video-studio/issues/12)).
- `studio deliver <slug> --target editing [--engine ffmpeg|hyperframes]` writes a Video Editing `editing.external-asset/1` bundle (lossless RGB24 PNG MOV and canonical sidecar) from either FFmpeg or HyperFrames (canonical PNG sequence capture remuxed via zero-reencode `ffmpeg -c:v copy`) and publishes it only after Editing's own `verify-asset` passes. Unsupported plans fail before rendering, and `--no-verify` marks the result unverified ([#11](https://github.com/runefor/video-studio/issues/11)).
- `studio deliver <slug> --target render-result [--engine ffmpeg|hyperframes] [--profile png-sequence-rgb/1|png-sequence-rgba/1] [--derive-mov]` writes a schema-validated `render-result/1` PNG sequence bundle (3-chunk Straight RGB24 or Straight RGBA8 frames, plus optional `derivation/1` packet-copied MOV) accepted by `receive-motion`, with halo-free Hero3D transparent post-processing, verified end to end by `npm run smoke:hyperframes` (focus-safe headless by default; `--headed` or `STUDIO_BROWSER_HEADED=1` for visible inspection) ([#11](https://github.com/runefor/video-studio/issues/11)).
- `receive-motion` and `place-sequence [--overlay]` import receipt-verified Motion/Studio PNG sequences or plain local PNG sequences as `sequence` scene backgrounds and windowed Straight RGBA `overlay` layers, composited in full-chroma planar RGB (`format=gbrp`) in FFmpeg and `<canvas>` players in HyperFrames ([#11](https://github.com/runefor/video-studio/issues/11)).
- Cross-platform Korean narration (`narrate [--voice <name>]` via Windows SAPI, macOS `say`, and Linux `espeak-ng`), reading-weighted scene pacing (`make --pacing reading`), reversible mobile QC `repair [--dry-run]`, and cross-platform GPU/process-tree RSS telemetry in `npm run bench`.
- `sound <slug>` derives sound cues from the plan's frame clock, runs the bundled-CC0 sound pass with the voiceover kept on top, and publishes `<engine>-sound.mp4` only when it measures about -16 LUFS with true peak below -4 dBFS and every licence is known ([#11](https://github.com/runefor/video-studio/issues/11)).
- `render`, `preview` and `sound` write a `studio.render-record/1` record next to the output, and `verify <slug>` reports `verified` or `rejected` with `STALE_INPUT`, `OUTPUT_CHANGED` or `TOOL_MISMATCH`. This is Studio's own record, not the cross-repository render-result contract ([#11](https://github.com/runefor/video-studio/issues/11)).
- `receive-motion` accepts Motion `html-chromium` sequences paired with `html-seek-ready-v1` alongside `dom-chromium` (`dom-frame-ready-v1`), and enforces exact producer/backend/readiness-policy pairing (`UNSUPPORTED_READINESS_POLICY`) ([#39](https://github.com/runefor/video-studio/issues/39)).
- `studio render-segmented <slug>` renders long and 4K/60fps timelines within unmodified `render-result/1` segment limits (`517` frames max at `3840×2160`, dynamic byte re-splitting, exact `BigInt` rational cuts and cue remapping), with explicit `native`, `fps-convert` and shot-isolated `interpolate` modes, cut-boundary QA (`CROSS_CUT_GHOSTING`, `SEQUENCE_CONTINUITY_MISMATCH`), `--compare-modes`, and honest `studio.segmented-lineage/1` / `studio.segmented-qa/1` reports ([#40](https://github.com/runefor/video-studio/issues/40)).
- Approved Common Render Result v1 contract sync (`529d136c88c122a5be34f61993f7429d2636d30a6c7f316064af2abff45fa44c`), pure-Node USTAR archive verification for pinned Motion `0.2.0`/`0.1.0` releases, isolated `studio render-motion` CLI adapter, rational-FPS `derivation/1` packet muxing, and `--verify-editing` (`strict-handoff/1` / `media-inspection/1`) integration with Video Editing ([#11](https://github.com/runefor/video-studio/issues/11)).
- Optional GemJam-referenced `studio markers <map|analyze|compare>` pipeline: exact `BigInt` rational timeline mapping with causal cross-shot bleed blocking (`SHOT_START_FRAME_UNREPRESENTABLE`), license-gated local PCM WAV onset extraction with per-event `uncertaintyTicks`, and before/after MP4 comparison with preserved original audio, PTS checks, and repeat-render `framehash` determinism ([#11](https://github.com/runefor/video-studio/issues/11)).
- Hosted CI runs a light Ubuntu gate on pull requests and the full check on Windows, macOS and Linux once per `main` merge ([#3](https://github.com/runefor/video-studio/issues/3), [#13](https://github.com/runefor/video-studio/issues/13)).

### Fixed

- A receipt-verified PNG sequence whose frame rate differs from the plan now stops with `SEQUENCE_FPS_MISMATCH` instead of playing at the wrong speed.
- MTS, M2TS, TS and AVI clips with B-frames no longer stall the FFmpeg render when a scene needs the whole clip. A stalled FFmpeg process now ends in an error.
- `repair` no longer extends scenes of a project with a `voiceover`, which moved captions and cuts away from the recording. It also leaves a video scene alone when the clip is too short to fill the longer scene without looping.
- `make` keeps numbers that belong to the copy, such as "10초 만에", "5분 거리" and "1:1 상담", and reads the video length and shape from the words that describe the video. It prints the length, format and scene count it understood.
- FFmpeg MP4 exports use one color encoding (BT.709, limited range) for cards, PNG, JPEG and video scenes. A plan that opens on a JPEG and has narration or a declared output profile no longer fails. HDR and wide-gamut clips keep their own colors and tags.
- FFmpeg renders stop with `MISSING_GLYPH` when the font lacks a character, instead of drawing a crossed box.
- A file saved while a render runs is now reported as `STALE_INPUT` by `verify`.
- HyperFrames renders fail when Chrome cannot load an image or video, instead of publishing a blank frame. Pass `--best-effort` to allow it.
- A generated HyperFrames project edited by hand is listed in the reproduction record, and `deliver` refuses it with `SNAPSHOT_EDITED`.
- Git ignores documents, subtitles and more camera formats, the privacy check refuses them, and `npm run verify` runs that check first.
- `deliver --profile png-sequence-rgba/1` accepts sequences in which some frames are fully opaque.
- Long titles and body text stay inside the frame in HyperFrames, and both engines place them above the captions.
- A background video shorter than its scene loops in HyperFrames as it does in FFmpeg.
- The final frame check allows more time for long videos and reports `VERIFICATION_TIMEOUT` instead of `INCOMPLETE_RENDER` when it runs out, keeping the video as `<engine>-unverified.mp4`. It also rejects a video whose frames are shown at the wrong time.
- `edit` and `undo` work on narrated projects. They say when `narrate` has to run again, and rendering still stops with `STALE_NARRATION` until then.
- `render <slug>` with an unknown option no longer deletes the record of the finished render.
- `make --technique` with `--media` renders directly, because choosing an A/B variant replaced the requested technique. `--technique` with `--choices` is refused.
- `review` checks the length, reading time and position of captions.
- `deliver --target render-result` stops before rendering when the plan uses more than 1500 input files.

### Migration

- The npm Noto fonts lack characters such as ₩, →, ★, ① and Hanja. Copy that uses them now needs `VIDEO_STUDIO_FONT`, for example `/System/Library/Fonts/AppleSDGothicNeo.ttc` on macOS.
- Plans that already place a verified sequence at another frame rate no longer render. Render the sequence again at the plan's rate, then receive and place it. If several scenes are affected, first delete the `verification` field of each one in `private/<slug>/video.json`, because `place-sequence` and `undo` stop while another scene is still mismatched. Placing the new bundles pins them again.
- Plans without `schemaVersion` keep rendering. Run `npm run studio -- migrate <slug>` before using `apply`, layers or effects, and `undo <slug>` to revert.
- Stale-preview detection now also covers the FFmpeg build, the renderer code and `VIDEO_STUDIO_FONT`. Run `compare` again after upgrading FFmpeg or Studio.
- Scenes with captions render their title and body higher than before, and long HyperFrames copy renders smaller. Render again to update existing videos.
- `make --media --technique` no longer makes A/B samples. Leave out `--technique` to get them.
- Hero3D GLBs must contain triangle primitives with `POSITION` and `NORMAL`. Unused `TEXCOORD_n` sets are accepted. Models with `TANGENT`, `COLOR_n`, skins, morph targets or textures now fail with `UNSUPPORTED_MODEL` instead of rendering differently. Prerender those assets to an image or video scene.
- `requirements.rendering` accepts only `raster`. Any other value fails with `UNSUPPORTED_RENDERING`.
- On macOS, install Homebrew `ffmpeg-full`. The core `ffmpeg` formula has no `drawtext`.
- `out/<slug>/` now also holds `*.record.json` files. `sound` needs a render that has a record, so render outputs from earlier versions again before running it.
