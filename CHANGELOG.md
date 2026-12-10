# Changelog

Changes promoted from `develop` to `main`. Each entry links the issue that holds the acceptance evidence.

## Unreleased

### Added

- Cinematic effects `rain`, `liquid-glass`, `optical-scan` and `snow` as seeded adjustment-layer effects. All four run in HyperFrames, and glass and scan also run in FFmpeg ([#6](https://github.com/runefor/video-studio/issues/6)).
- `apply <slug> <scene> <effect>` for one scene, with `undo`. `compare --scene <n> --technique <id>` previews only the changed interval. The guide catalogue is built from the registry ([#7](https://github.com/runefor/video-studio/issues/7)).
- Procedural Hero3D presets (`mechanical-hero`, `product-reveal`, `architecture`) and the spatial camera tracks orbit, dolly, crane and rack focus. A model layer's `transform` is `fit` or `physical` ([#8](https://github.com/runefor/video-studio/issues/8)).
- Visual regression checks in `npm test`, `npm run bench`, and `preview`/`export` raster tiers ([#9](https://github.com/runefor/video-studio/issues/9)).
- Model layers can reference an externally compiled GLB through a pinned bundle manifest (`manifest: {path, sha256}`) ([#12](https://github.com/runefor/video-studio/issues/12)).
- `studio deliver <slug> --target editing` writes a Video Editing `editing.external-asset/1` bundle (lossless PNG MOV and sidecar) and publishes it only after Editing's own `verify-asset` passes. Unsupported plans fail before rendering, and `--no-verify` marks the result unverified ([#11](https://github.com/runefor/video-studio/issues/11)).
- `sound <slug>` derives sound cues from the plan's frame clock, runs the bundled-CC0 sound pass with the voiceover kept on top, and publishes `<engine>-sound.mp4` only when it measures about -16 LUFS with true peak below -4 dBFS and every licence is known ([#11](https://github.com/runefor/video-studio/issues/11)).
- `render`, `preview` and `sound` write a `studio.render-record/1` record next to the output, and `verify <slug>` reports `verified` or `rejected` with `STALE_INPUT`, `OUTPUT_CHANGED` or `TOOL_MISMATCH`. This is Studio's own record, not the cross-repository render-result contract ([#11](https://github.com/runefor/video-studio/issues/11)).
- Hosted CI runs a light Ubuntu gate on pull requests and the full check on Windows, macOS and Linux once per `main` merge ([#3](https://github.com/runefor/video-studio/issues/3), [#13](https://github.com/runefor/video-studio/issues/13)).

### Migration

- Plans without `schemaVersion` keep rendering. Run `npm run studio -- migrate <slug>` before using `apply`, layers or effects, and `undo <slug>` to revert.
- Stale-preview detection now also covers the FFmpeg build, the renderer code and `VIDEO_STUDIO_FONT`. Run `compare` again after upgrading FFmpeg or Studio.
- Hero3D GLBs must contain triangle primitives with `POSITION` and `NORMAL`. Unused `TEXCOORD_n` sets are accepted. Models with `TANGENT`, `COLOR_n`, skins, morph targets or textures now fail with `UNSUPPORTED_MODEL` instead of rendering differently. Prerender those assets to an image or video scene.
- `requirements.rendering` accepts only `raster`. Any other value fails with `UNSUPPORTED_RENDERING`.
- On macOS, install Homebrew `ffmpeg-full`. The core `ffmpeg` formula has no `drawtext`.
- `out/<slug>/` now also holds `*.record.json` files. `sound` needs a render that has a record, so render outputs from earlier versions again before running it.
