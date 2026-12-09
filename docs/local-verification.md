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

After `npm ci`, provide the local Chrome or Chromium path as above and set `STUDIO_VERIFY_HERO3D=1` before running `node --test scripts/hero3d-browser.test.mjs`. The test generates its own PBR GLB, renders a two-shot MP4 through the Studio CLI, checks decoded pixels, verifies repeated and reordered browser seeks, induces context loss, and opens the existing motionmaxxing 3D demo. It uses the same-backend browser pixel hash as its seek comparison, without assuming equality across different drivers or platforms.

Once the [private Motion SDK archive](architecture.md#use-motion-core-for-hero3d-frame-capture) is available locally, also set `STUDIO_VERIFY_MOTION=1` to run the same render and seek checks through the Motion capture path. The archive is optional in the public repository's default CI.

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
| `make <brief> [--media <folder>] [--draft]` | Creates a new local plan and copy table, leaving existing projects and source media intact. The default engine for prompts is FFmpeg. A folder produces A/B previews unless `--draft` is set. |
| `compare <slug>` | Produces low-resolution FFmpeg previews for the first four seconds or the full project if shorter. Both use the same content and timing. |
| `choose <slug> <A|B> --id <id>` | Applies a reviewed choice and exports the full video unless `--draft` is set. If the plan, copy or assets changed, generate a new comparison. |
| `edit <slug> <scene>` and `undo <slug>` | Edits one numbered scene or restores the previous selection or edit. Use `render` after changing a plan to update the final MP4. |
| `render <slug> [--engine <engine>]` | Exports the saved prompt plan to `out/<slug>/<engine>.mp4`. An explicit engine overrides the saved selection for that run. Native projects use their own engine. |

The plan stores caption keys and `public/<slug>/copy.md` contains the text. Keep both and any local media or output out of Git. Prompt exports support 25 and 30 fps. Use the qualified 25 fps path and include an audio track for Shotcut handoff. A successful 30 fps Studio export does not qualify a Shotcut target.
