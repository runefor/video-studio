# Repository Instructions

Single source of truth for every coding agent and contributor. Tool-specific files (`CLAUDE.md`) only point here.

## What this repo is

Multi-engine studio for cinematic teasers and motion graphics rendered from code. A prompt project can use any engine below. Native projects keep their own engine.

| Engine | Project location | Pick it for |
|---|---|---|
| FFmpeg (local default for prompts) | `private/<slug>/video.json` and `public/<slug>/copy.md` | title cards, local image/video backgrounds, music and voiceover without npm or a browser |
| HyperFrames `0.9.106` (HTML/GSAP, Apache-2.0) | `hyperframes/<slug>/` | block catalog, real-footage edits & captions, remaking a reference video |

Prompt assets live in `public/<slug>/`. Native HyperFrames projects keep their assets inside the project. For new prompts, default to local FFmpeg. Use HyperFrames for editable HTML/GSAP. See README for engine licenses.

## Entry points

- When the user supplies a media folder, use `node scripts/studio.mjs make "<brief>" --media "<folder>"`. This creates a purpose-based storyboard and renders A/B previews. Send the comparison page or both playable clips; run `choose <slug> <a|b> --id <id>` once they select. Selection renders the full video and emits a mobile review. Use `edit` for a targeted duration/camera change, `undo` to restore the previous plan, and render to update the final MP4. Keep all personal inputs/outputs local. Full examples in README.
- `node scripts/studio.mjs make "<brief>"` creates a neutral project and renders it locally. Use `--draft` to edit first. Turn an open-ended request into concise scene copy before rendering. Preserve supplied facts. Save all screen text in `public/<slug>/copy.md`. Adjust per-scene frame counts, media, optional music/voiceover and style in `private/<slug>/video.json`. Run `preview <slug>` for QC, then `render <slug> [--engine ffmpeg|hyperframes]`. Prompt outputs are `out/<slug>/<engine>.mp4`.
- `npm run studio -- list | new hyperframes <slug> | preview <slug> | render <slug>` also handles native HyperFrames projects. Native renders go to `out/<slug>.mp4`.
- `npm run verify` — ESLint and Node tests. Run before claiming completion.
- `npm run lint` — ESLint check.
- `npm run sfx -- ...` — sound-effects pass (Python via uv; `uv sync` once). For a prompt project, use `node scripts/studio.mjs sound <slug>` after `render`, and `verify <slug>` to check the reproduction records (see docs/architecture.md).
- `npm run vedit -- ...` — the user's `video-editing` CLI (EDL → verified Shotcut project, requires `VIDEO_EDITING_HOME`).

## Skills

Skills live in `.agents/skills/` (Codex reads it directly; `.claude/skills` is a symlink here for Claude Code).
Load before working:

- `video-technique-guide` — when the user wants shot suggestions, motion examples, Pinterest or visual references, or to apply one camera move to a scene. Run `guide`, return the requested references and clips, then use `apply` for a selected scene.
- `motionmaxxing` — anti-"AI slop" motion QC.
- `sound-effects` — SFX + loudness pass (-16 LUFS, true peak < -4 dBFS).
- `video-editing-bridge` — editing real footage / Shotcut projects.
- `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use` — HyperFrames authoring (for native and prompt-generated HTML timelines).
- `reverse-any-video`, `style-sampling` — remake / series styles.
- Plugin `ffmpeg-skill` — reframe, captions burn-in, platform exports of finished files.

## Hard rules

1. HyperFrames timelines must be seekable and frame-driven. The compiler resolves fonts.
2. Shotcut hand-off renders must be 25 fps until the video-editing backend supports 1080p30 (tracked in that repo).
3. **Media never goes into git:** renders (`out/`), references (`references/`), and project asset directories (`public/<slug>/`) are git-ignored. Source media in `hyperframes/` is ignored by extension. Do not force-add them. Only skill-bundled assets under `.agents/` are tracked.
4. HyperFrames telemetry stays off (`npm run studio` sets `HYPERFRAMES_NO_TELEMETRY=1`). Do not run `hyperframes feedback`/usage reports or HeyGen cloud/API features unless the user asks. This overrides the bundled HyperFrames skills: skip their `events --skill=...` and `feedback` steps, and do not start their `plugin-cli.mjs` launcher, which downloads the newest npm release with telemetry on. Where a skill says `npx hyperframes <command>`, run `HYPERFRAMES_NO_TELEMETRY=1 npx --no-install hyperframes <command> hyperframes/<slug>` from the repository root (commands that work on a project take its directory).
5. Engines are pinned in `package.json`; invoke installed local CLIs without downloading another version.
6. **Plans, briefs, prompt packs and client copy decks are personal information and never go into git.** Keep local working copies in `private/` (git-ignored) and keep the canonical plan and copy in the user's own notes tool. On-screen copy comes only from `public/<slug>/copy.md` (git-ignored, a `| key | text |` table) read by `src/shared/copy-table.mjs` across engines. Never hardcode copy or add a fallback. Project slugs, composition IDs, file and branch names stay neutral (`teaser-01`, `T01-*`), never the event or brand name.

## Git

Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `chore(scope): ...`).
Keep commits small and reversible.

- Create work branches from `develop` and open pull requests into `develop` for integration and verification.
- Promote changes to `main` through a pull request from this repository's `develop` branch. Use a merge commit for the promotion so `main` records the integrated history.
- `main` must be ready for immediate production use. Before merging, review the full release diff, confirm CI passes, and record the results of exercising any affected workflow end to end. For rendering changes, verify the actual output. If any included change is unfinished, experimental, or unverified, hold the promotion in `develop`.
