# Local verification and engine compatibility

`npm run ci:local` runs on the current machine. It checks Node.js, FFmpeg and ffprobe, reinstalls dependencies with `npm ci`, runs `npm run verify`, and creates a one-second synthetic project through the Studio CLI. The smoke test uses ffprobe to decode and validate all 30 frames plus the video codec, dimensions, frame rate and duration. It removes its generated project files at the end.

```sh
npm run ci:local
```

Run it in an idle checkout because `npm ci` replaces that checkout's `node_modules`. Installation may use the npm registry. The synthetic project uses local inputs and requires no account or uploaded media. When dependencies are already installed, `npm run verify` runs lint and tests.

## Optional HyperFrames check

Set the variable to the absolute path of a locally installed Chrome or Chromium executable. The FFmpeg smoke test also runs.

```powershell
$env:HYPERFRAMES_BROWSER_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
npm run ci:local -- --engine hyperframes
```

```sh
HYPERFRAMES_BROWSER_PATH=/path/to/chrome \
  npm run ci:local -- --engine hyperframes
```

| Engine | Local requirements |
| --- | --- |
| FFmpeg | Node.js 22 or newer, FFmpeg and ffprobe on PATH, `drawtext` and `perspective` filters, `libx264` and AAC encoders. Windows uses installed Korean fonts or an explicit `VIDEO_STUDIO_FONT` file. On macOS/Linux the renderer can use the npm fonts after installation or a compatible system font. Homebrew's `ffmpeg` formula lacks `drawtext`; on macOS run `brew install ffmpeg-full` and put `$(brew --prefix ffmpeg-full)/bin` first on PATH. The regular Studio FFmpeg path works without npm dependencies when the font is available. |
| HyperFrames | Repository-pinned HyperFrames 0.9.106, Chrome/Chromium and FFmpeg. Set `HYPERFRAMES_BROWSER_PATH` for local CI. |

The same command is intended for Windows, macOS and Linux. The following runs completed on 2026-12-07 with 39 tests passed and 0 skipped.

| Environment | Node.js | FFmpeg export | HyperFrames export |
| --- | --- | --- | --- |
| Windows 11 x64, build 26200 | 26.12.1 | Verified with FFmpeg 8.1.1 (Gyan full build) | Verified with Chrome 158.0.8127.37 |
| Ubuntu 24.04 x64 in WSL | 24.15.0 | Verified with FFmpeg 6.1.1-3ubuntu5 | Pending |
| macOS | Pending native verification | Pending | Pending |

The [hosted full check](#hosted-ci-policy) on 2026-12-10 ran `npm run ci:local -- --engine hyperframes` with Node.js 24.22.3: 61 tests, 59 passed and 2 opt-in browser tests skipped. Both engines exported and decoded all 30 frames on each runner.

| Hosted runner | FFmpeg | Browser | FFmpeg export | HyperFrames export |
| --- | --- | --- | --- | --- |
| Ubuntu 24.04 x64 | Ubuntu `ffmpeg` package | Google Chrome | Verified | Verified |
| Windows Server 2025 x64 | 9.1 Gyan essentials (Chocolatey) | Google Chrome | Verified | Verified |
| macOS 15 arm64 | 9.1 Homebrew `ffmpeg-full` | Google Chrome | Verified | Verified |

These results describe tested configurations. Record the OS, Node.js, FFmpeg and browser versions along with the engines exercised when verifying another environment.

### Optional Hero3D browser regression

After `npm ci`, provide the local Chrome or Chromium path as above and set `STUDIO_VERIFY_HERO3D=1` before running `node --test scripts/hero3d-browser.test.mjs`. The test generates its own PBR GLB and a bundle v1 manifest that pins the first shot, renders a three-shot MP4 through the Studio CLI (the pinned GLB, the plain GLB and the `product-reveal` preset), checks decoded pixels, verifies repeated and reordered browser seeks, induces context loss, and opens the existing motionmaxxing 3D demo. It uses the same-backend browser pixel hash as its seek comparison, without assuming equality across different drivers or platforms.

Once the [private Motion SDK archive](architecture.md#use-motion-core-for-hero3d-frame-capture) is available locally, also set `STUDIO_VERIFY_MOTION=1` to run the same render and seek checks through the Motion capture path. The archive is optional in the public repository's default CI.

### Optional cinematic effects render

With the same browser path, set `STUDIO_VERIFY_EFFECTS=1` before running `node --test scripts/cinematic-effects.test.mjs`. It renders rain, liquid glass, optical scan and snow through HyperFrames, checks the decoded frames, and compares canvas pixels after shuffled seeks. The FFmpeg effect checks in the same file run by default. See [cinematic effects](architecture.md#cinematic-effects).

### Optional Chrome HyperFrames lossless E2E smoke

`npm run smoke:hyperframes` (or `STUDIO_VERIFY_HYPERFRAMES_E2E=1 node --test scripts/hyperframes-e2e.test.mjs`) verifies the complete lossless HyperFrames delivery and compositing loop: Hero3D `architecture` (`daylight` + `rack-focus` DOF) and `product-reveal` + `rain` → `render-result/1` (`png-sequence-rgba/1`) + `derivation/1` (`png-mov-rgba/1`, `-c:v copy`) → `editing.external-asset/1` (`--engine hyperframes`) → `receive-motion` + `place-sequence --overlay` → FFmpeg `format=gbrp` RGB24 composite → shuffled WebGL2 `hf-seek` determinism.

By default, Chrome launches strictly headless (`--headless=new --no-startup-window --silent-launch`, preferring cached `chrome-headless-shell` when present and omitting `Page.bringToFront`) across `smoke:hyperframes`, `hero3d-browser.test.mjs` and `cinematic-effects.test.mjs` so running browser checks never steals window or keyboard focus. Pass `--headed` to `smoke:hyperframes` (or set `STUDIO_BROWSER_HEADED=1` for any of the browser checks) only when you explicitly want a visible Chrome window (`--hold-seconds <N>`, default `5`, or `--wait-close` on `smoke:hyperframes`).

## Visual regression and benchmark

`npm test` includes [visual-regression.test.mjs](../scripts/visual-regression.test.mjs), which needs FFmpeg and ffprobe on PATH and no GPU or browser. Without them its render tests are skipped. It renders synthetic FFmpeg fixtures and checks:

- 25/1 and 30/1 exports for codec, size, rate and decoded frame count, plus a one-frame export.
- First, middle and last frames that are not black, flat or non-finite. Decoded 8-bit frames cannot hold NaN, so a NaN shading result appears as black or flat output.
- Repeated and shuffled seeks that reproduce sequential decoding exactly, and a second render within the FFmpeg tolerance.
- Short and truncated or damaged MP4s, which fail the export check with `INCOMPLETE_RENDER`.
- An eight-frame contact sheet that includes the first and last frames.
- 24000/1001 and 30000/1001, which prompt plans reject with `Use 25 or 30 for fps`. The Hero3D frame lifecycle keeps rational timing internally, and its unit tests use 30000/1001.

`npm run bench` renders the same kind of synthetic fixtures through every engine and writes raw results to `out/bench/<time>/results.json`. Each fixture's MP4 and contact sheet are also saved there. These outputs are git-ignored. Do not commit them.

```powershell
$env:HYPERFRAMES_BROWSER_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
npm run bench -- --runs 2
```

| Fixture | Content |
| --- | --- |
| `ffmpeg-card` | 2-second 1080×1080 card, 30 fps, FFmpeg |
| `hyperframes-card` | the same card through HyperFrames (`chromium-dom`) |
| `hyperframes-hero3d` | two 1-second Hero3D scenes with a cut, 25 fps, using the generated PBR test GLB (`hero3d-webgl2`) |

`--fixture <name>` selects fixtures. The result records the OS, CPU, memory, GPU names and driver/core metadata (queried via CIM on Windows, `system_profiler` on macOS and `nvidia-smi` or `lspci` on Linux; `unverified` otherwise), Node.js, FFmpeg, HyperFrames and browser versions, the backend, and the commit with a dirty flag. For HyperFrames it also records the WebGL renderer reported by the HyperFrames GPU probe and the HyperFrames stage summary. Each run records wall time, the ffprobe/decode verification time and peak memory. On macOS and Linux, peak memory sums the spawned process-tree RSS every 100 ms; on Windows it falls back to the system-wide used-memory delta estimate. A fixture whose browser or tool cannot be identified is marked `unverified` instead of failing, and its results are never inferred. Any frame issue, seek mismatch or re-render difference above the backend's tolerance fails the command.

Seeks within one file must match sequential decoding exactly. Two renders of the same fixture on the same machine and backend are compared as the mean absolute RGB difference of 64×64 decoded frames, in 8-bit code values. The allowed differences are 0.5 for `ffmpeg-filtergraph`, 1.5 for `chromium-dom` and 2 for `hero3d-webgl2`. These values leave headroom for encoder and driver variation. Byte equality across GPUs is not expected.

Results from 2026-12-10 on Windows 11 Pro build 26300, AMD Ryzen 5 7500F (12 threads), 31.6 GiB RAM, NVIDIA GeForce RTX 5060 Ti with driver 32.0.16.2114, Node.js 26.12.1, FFmpeg 8.1.1 (Gyan full build), HyperFrames 0.9.106 and Chrome 158.0.8127.108. HyperFrames used hardware WebGL through ANGLE Direct3D 11. Other workloads were running, so treat the memory estimates as approximate.

| Fixture | Frames | Wall time, run 1 / run 2 | HyperFrames stages, run 1 / run 2 | Peak memory estimate | Frame checks |
| --- | --- | --- | --- | --- | --- |
| `ffmpeg-card` | 60 | 0.55 s / 0.74 s | n/a | 0.15 / 0.14 GB | no issues; seek and re-render difference 0 |
| `hyperframes-card` | 60 | 28.0 s / 21.8 s | setup 7.3 / 6.0 s, capture 13.1 / 10.5 s, encode 0.3 / 0.5 s | 1.06 / 1.16 GB | no issues; seek and re-render difference 0 |
| `hyperframes-hero3d` | 50 | 29.0 s / 29.0 s | setup 1.2 / 3.3 s, capture with streaming encode 18.2 / 17.0 s | 1.41 / 0.90 GB | no issues; seek and re-render difference 0 |

Decoding and verification took 0.3 to 0.5 seconds per run. These numbers are offline export throughput, not interactive preview frame pacing. macOS, Linux and other GPUs have not been benchmarked and remain unverified.

### Quality tiers

Studio renders raster frames only. Each Hero3D frame is drawn once, at pixel ratio 1, without sample accumulation. Preflight for HyperFrames reports `rendering: "raster"` and the bounds of its two tiers:

| Tier | Used by | Bounds |
| --- | --- | --- |
| `preview` (default for interactive work) | `studio preview` | 20-second setup and 5-second frame deadlines. A superseded frame is skipped. |
| `export` | `studio render` | The same deadlines, plus a GPU completion fence before capture. A late frame fails the render. One worker and a 15-minute job deadline. |

Path tracing is not available. A plan that sets `requirements.rendering` to anything other than `raster`, such as `"path-traced"`, fails preflight, preview and render with `UNSUPPORTED_RENDERING`. Studio does not fall back to raster. Render that shot in another tool and use the result as a scene video.

## Repository checks

The [onboarding workflow](../.github/workflows/onboarding.yml) runs artifact-path and redacted secret checks, then runs `npm run ci:local`. See the [privacy boundary](privacy.md) for what these checks cover.

### Hosted CI policy

| Event | Jobs | Purpose |
| --- | --- | --- |
| Pull request, any base | Privacy, then the synthetic FFmpeg starter on Ubuntu 24.04 | Light gate for every update. A newer push to the same pull request cancels the older run. |
| Pull request that changes only top-level Markdown, `LICENSE`, `docs/` or GitHub templates | Privacy | The render job is skipped and reported as skipped, never left pending. |
| Push to `main` (the release merge) | Privacy, then `ci:local --engine hyperframes` on Ubuntu 24.04, Windows Server 2025 and macOS 15 | Full check, once per merge. Rulesets admit changes to `main` only through the release pull request, so no direct push duplicates it. |
| Manual `workflow_dispatch` on any branch | Same as a push to `main` | Explicit run of the full check, for example before promoting a risky change. |
| Push to `develop` or a work branch | None | The pull request run already covered the same commit. |

Each job has a timeout. npm downloads are cached by `package-lock.json` and the Gitleaks binary is cached by version. Main and manual runs are never cancelled. The only required status check is the separate *Main release source* check, so skipped jobs cannot block a merge. The workflow uses GitHub-hosted runners only. Self-hosted runners would run untrusted pull request code on the owner's hardware and are not used.

There is no separate release or deployment workflow. The full run on the `main` merge commit is the release evidence. If it fails, GitHub notifies the person who merged. Revert the merge on a branch from `develop` (`git revert -m 1 <merge-commit>`), merge it into `develop`, and promote it through the usual release pull request. The next full run must pass.

Measured on GitHub-hosted runners in December 2026 (wall time per job, before → after this policy). The repository is public, so hosted minutes are not billed. On a private plan, macOS minutes count at a higher multiplier, which is why only the release merge uses it.

| Event | Before | After |
| --- | --- | --- |
| Work pull request update 2 jobs: Privacy 50 s + Ubuntu starter 73 s | 2 jobs: Privacy 19 s with cached Gitleaks + Ubuntu starter, about the same as before |
| Merge into `develop` | 2 jobs, about 2 min, repeating the pull request run | None |
| Release merge into `main` | 2 jobs, Ubuntu FFmpeg only, repeating the release pull request run | 4 jobs once: Privacy 19 s, Ubuntu 57 s, Windows 1 min 43 s, macOS 3 min 19 s (2 min 17 s of it installing FFmpeg). All three OSes check FFmpeg and HyperFrames |

## Studio workflow contracts

| Command | Behavior |
| --- | --- |
| `make <brief> [--media <folder>] [--draft]` | Creates a new local plan and copy table, leaving existing projects and source media intact. The default engine for prompts is FFmpeg. A folder produces A/B previews unless `--draft` or `--technique` is set. |
| `compare <slug>` | Produces low-resolution FFmpeg previews for the first four seconds or the full project if shorter. Both use the same content and timing. |
| `compare <slug> --scene <n> --technique <id> [--param <name=value>]... [--from <s>] [--to <s>]` | A is the current plan and B applies only that technique to scene `n`. Both previews cover the effect window, or the whole scene for a camera move, capped at five seconds. Media, copy, timing and the audio mix at that point are identical. |
| `choose <slug> <A|B> --id <id>` | Applies a reviewed choice and exports the full video unless `--draft` is set. If the plan (including its seed), copy, assets, FFmpeg build, renderer code or `VIDEO_STUDIO_FONT` changed, generate a new comparison. |
| `apply <slug> <scene> <id|default> [--param <name=value>]... [--from <s>] [--to <s>]` | Sets a camera move or one effect on one scene through edit history. Parameters missing on first use come from the registry example. Unknown techniques, parameters, windows and engines the effect does not support fail with the accepted values. |
| `edit <slug> <scene>` and `undo <slug>` | Edits one numbered scene or restores the previous selection or edit. Use `render` after changing a plan to update the final MP4. |
| `narrate <slug> [--voice <name>] [--json]` | Synthesizes local Korean narration (Windows SAPI, macOS `say` or Linux `espeak-ng`), measures 48 kHz PCM timings, writes one WAV and scene-local `captions` windows, and records `narrationSync` under edit history. |
| `review <slug> [--file <MP4>]` and `repair <slug> [--dry-run] [--json]` | Inspects mobile readability, pacing (`reading-speed`), safe margins and static sequences; `repair` applies safe timing/camera fixes without altering copy and supports `undo`. |
| `receive-motion <source> --out <dir>` and `place-sequence <slug> <scene> <seq> [--overlay]` | Verifies an external Motion or Studio `render-result/1` PNG sequence into `<dir>/bundle/` + `verification.json`, and places verified or local PNG sequences as `sequence` backgrounds or Straight RGBA `overlay` layers (pinned automatically when `verification.json` is present). |
| `render <slug> [--engine <engine>]` | Exports the saved prompt plan to `out/<slug>/<engine>.mp4`. An explicit engine overrides the saved selection for that run. Native projects use their own engine. `render` and FFmpeg `preview` also write a `studio.render-record/1` [reproduction record](architecture.md#reproduction-records) next to the MP4. |
| `sound <slug> [--engine <engine>] [--music <file> --music-source <source> --music-license <licence>] [--use-case <where>]` | Requires a render whose record verifies. Derives cues from the plan, runs the bundled-CC0 sound pass with the plan's voiceover kept on top, and publishes `out/<slug>/<engine>-sound.mp4`, its report folder and record only at about -16 LUFS (±1 LU) with true peak below -4 dBFS in stereo and mono. Missed targets fail with `LOUDNESS_TARGET_MISSED`, and music without a confirmed licence or an unknown SFX licence fails with `UNKNOWN_LICENSE`. See [sound stage](architecture.md#sound-stage). |
| `verify <slug> [--engine <engine>] [--json]` | Re-hashes the inputs and output of each record for that engine, re-probes the output and re-identifies the tools. Reports `verified`, or `rejected` with `STALE_INPUT`, `OUTPUT_CHANGED`, `TOOL_MISMATCH`, `MISSING_RECORD` or `INVALID_RECORD` and exit status 1. |
| `deliver <slug> --target editing [--engine ffmpeg\|hyperframes] [--out <dir>] [--no-verify]` | Renders a silent 25 fps FFmpeg or HyperFrames plan of at most 1500 frames as an `editing.external-asset/1` bundle: exactly `asset.json` and `asset.mov` (lossless PNG RGB24 in MOV; HyperFrames captures PNG frames and remuxes via `ffmpeg -c:v copy` without re-encoding), in a new `--out` directory (default `out/<slug>/delivery/`). Editing's `motion verify-asset` must pass before publication unless `--no-verify` is set. See [Video Editing hand-off](architecture.md#video-editing-hand-off). |
| `deliver <slug> --target render-result [--engine ffmpeg\|hyperframes] [--profile png-sequence-rgb/1\|png-sequence-rgba/1] [--derive-mov] [--verify-editing] [--editing-policy strict-handoff/1\|media-inspection/1] [--out <dir>]` | Renders a silent plan of at most 1500 frames as a schema-validated `render-result/1` sequence bundle (`render-result.json` and 0-based 3-chunk canonical PNGs under `frames/`), defaulting to `out/<slug>/render-result/`. `png-sequence-rgba/1` requires `--engine hyperframes`, strips composition/preset opaque backgrounds, and enforces at least one transparent pixel (`MISSING_OVERLAY_ALPHA` otherwise). `--derive-mov` adds `movie.mov` (`-c:v copy`) and `derivation.json` (`derivation/1`), and `--verify-editing` checks it via Editing's `motion verify-result`. |
| `render-motion <manifest.json> --out <dir> [--profile png-sequence-rgba/1\|png-sequence-rgb/1] [--job-id <id>] [--concurrency <1..16>] [--derive-mov] [--verify-editing] [--editing-policy strict-handoff/1\|media-inspection/1] [--json]` | Stages the SHA-256-pinned Motion `0.2.0` CLI tarball in isolation, runs `doctor` preflight and `render-result`, ingests via `receiveMotionResult()`, optionally muxes a rational-FPS `derivation/1` MOV, and optionally verifies through Editing's `motion verify-result`. |
| `markers map\|analyze\|compare ...` | Optional exact-rational `audio-markers/1` mapping (`SHOT_START_FRAME_UNREPRESENTABLE` guard against cross-shot leaks), license-gated local PCM WAV onset extraction with per-event `uncertaintyTicks`, and before/after MP4 comparison with preserved original audio, PTS checks, and repeat-render `framehash` determinism. |
| `render-segmented <slug> [--fps 25\|30\|60] [--width <px> --height <px> \| --4k] [--mode native\|fps-convert\|interpolate] [--interpolator mci\|blend\|<tool>] [--upscale none\|lanczos\|bicubic] [--max-segment-frames <N>] [--max-segment-mb <MiB>] [--no-resplit] [--compare-modes] [--out <dir>] [--json]` | Partitions a project along an exact rational global clock without weakening single-sequence `render-result/1` limits (`<= 517` frames per segment at `3840×2160`), verifies every segment via `receiveMotionResult()`, runs explicit shot-isolated transforms, and writes `output.mp4`, `lineage.json` (`studio.segmented-lineage/1`, `losslessPacketCopy: false`) and `qa-report.json` / `QA.md` (`studio.segmented-qa/1`). |

The plan stores caption keys and `public/<slug>/copy.md` contains the text. Keep both and any local media or output out of Git. Prompt exports support 25 and 30 fps. Use the qualified 25 fps path and include an audio track for Shotcut handoff. A successful 30 fps Studio export does not qualify a Shotcut target. The `deliver` asset intake is a separate, video-only path.

`STUDIO_VERIFY_EDITING=1` with `VIDEO_EDITING_HOME` set runs the opt-in checks in [deliver.test.mjs](../scripts/deliver.test.mjs) and [motion-cli.test.mjs](../scripts/motion-cli.test.mjs) (with `MOTION_SDK_TARBALL` and `MOTION_SDK_HOME`). Editing's real `verify-asset` and `verify-result` (`strict-handoff/1`) accept fresh bundles and reject tampered copies.

### Optional segmented 4K60 render verification

`STUDIO_VERIFY_4K60=1 node --test scripts/segmented-render.test.mjs` runs a real 540-frame (`9.0 s`, `3840×2160 @ 60/1`) two-shot synthetic render with 48 kHz stereo audio. Because Shot 0 spans 520 frames (over the 517-frame 4K pixel cap), it splits into three verified `render-result/1` segments (`[517, 3, 20]`).

Measured on 2027-01-01 (Ubuntu 24.04 x64, 4 vCPU, 15 GiB RAM, no hardware GPU, Node.js `v22.23.5`, FFmpeg `6.1.1-3ubuntu5`):

| Metric | Observed value |
| --- | --- |
| Verified segments | `[517, 3, 20]` (3 `render-result/1` bundles) |
| Decoded frames / max PTS error | `540` / `0` frames |
| Audio drift | `0` s (`48000` Hz stereo AAC) |
| Cut boundary (`frame 519 → 520`) | `shotDelta: 150.33`, `alphaPrev: 0`, `alphaNext: 1` (`ok`) |
| Wall time | `96.24 s` (`96239` ms) |
| Peak Node RSS / disk written | `160.2 MiB` (`168001536` B) / `15.57 MiB` (`16327397` B) |
| GPU / external AI interpolators | `unverified` (CPU FFmpeg path; no RIFE/GPU tested) |
