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
| FFmpeg | Node.js 22 or newer, FFmpeg and ffprobe on PATH, `drawtext` and `perspective` filters, `libx264` and AAC encoders. Windows uses installed Korean fonts or an explicit `VIDEO_STUDIO_FONT` file. On macOS/Linux the renderer can use the npm fonts after installation or a compatible system font. The regular Studio FFmpeg path works without npm dependencies when the font is available. |
| HyperFrames | Repository-pinned HyperFrames 0.9.106, Chrome/Chromium and FFmpeg. Set `HYPERFRAMES_BROWSER_PATH` for local CI. |

The same command is intended for Windows, macOS and Linux. The following runs completed on 2026-12-07 with 39 tests passed and 0 skipped.

| Environment | Node.js | FFmpeg export | HyperFrames export |
| --- | --- | --- | --- |
| Windows 11 x64, build 26200 | 26.12.1 | Verified with FFmpeg 8.1.1 (Gyan full build) | Verified with Chrome 158.0.8127.37 |
| Ubuntu 24.04 x64 in WSL | 24.15.0 | Verified with FFmpeg 6.1.1-3ubuntu5 | Pending |
| macOS | Pending native verification | Pending | Pending |

These results describe tested configurations. Record the OS, Node.js, FFmpeg and browser versions along with the engines exercised when verifying another environment.

### Optional Hero3D browser regression

After `npm ci`, provide the local Chrome or Chromium path as above and set `STUDIO_VERIFY_HERO3D=1` before running `node --test scripts/hero3d-browser.test.mjs`. The test generates its own PBR GLB, renders a two-shot MP4 through the Studio CLI, checks decoded pixels, verifies repeated and reordered browser seeks, induces context loss, and opens the existing motionmaxxing 3D demo. It uses the same-backend browser pixel hash as its seek comparison, without assuming equality across different drivers or platforms.

Once the [private Motion SDK archive](architecture.md#use-motion-core-for-hero3d-frame-capture) is available locally, also set `STUDIO_VERIFY_MOTION=1` to run the same render and seek checks through the Motion capture path. The archive is optional in the public repository's default CI.

## Repository checks

The [onboarding workflow](../.github/workflows/onboarding.yml) runs artifact-path and redacted secret checks, then installs the locked dependencies and verifies a synthetic FFmpeg export on Ubuntu. See the [privacy boundary](privacy.md) for what these checks cover.

## Studio workflow contracts

| Command | Behavior |
| --- | --- |
| `make <brief> [--media <folder>] [--draft]` | Creates a new local plan and copy table, leaving existing projects and source media intact. The default engine for prompts is FFmpeg. A folder produces A/B previews unless `--draft` is set. |
| `compare <slug>` | Produces low-resolution FFmpeg previews for the first four seconds or the full project if shorter. Both use the same content and timing. |
| `compare <slug> --scene <n> --technique <id> [--param <name=value>]... [--from <s>] [--to <s>]` | A is the current plan and B applies only that technique to scene `n`. Both previews cover the effect window, or the whole scene for a camera move, capped at five seconds. Media, copy, timing and the audio mix at that point are identical. |
| `choose <slug> <A|B> --id <id>` | Applies a reviewed choice and exports the full video unless `--draft` is set. If the plan (including its seed), copy, assets, FFmpeg build, renderer code or `VIDEO_STUDIO_FONT` changed, generate a new comparison. |
| `apply <slug> <scene> <id|default> [--param <name=value>]... [--from <s>] [--to <s>]` | Sets a camera move or one effect on one scene through edit history. Parameters missing on first use come from the registry example. Unknown techniques, parameters, windows and engines the effect does not support fail with the accepted values. |
| `edit <slug> <scene>` and `undo <slug>` | Edits one numbered scene or restores the previous selection or edit. Use `render` after changing a plan to update the final MP4. |
| `render <slug> [--engine <engine>]` | Exports the saved prompt plan to `out/<slug>/<engine>.mp4`. An explicit engine overrides the saved selection for that run. Native projects use their own engine. |

The plan stores caption keys and `public/<slug>/copy.md` contains the text. Keep both and any local media or output out of Git. Prompt exports support 25 and 30 fps. Use the qualified 25 fps path and include an audio track for Shotcut handoff. A successful 30 fps Studio export does not qualify a Shotcut target.
