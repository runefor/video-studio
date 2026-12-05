# Repository Instructions

Single source of truth for every coding agent and contributor. Tool-specific files (`CLAUDE.md`) only point here.

## What this repo is

Multi-engine studio for cinematic teasers and motion graphics rendered from code. A prompt project can use any engine below. Native projects keep their own engine.

| Engine | Project location | Pick it for |
|---|---|---|
| FFmpeg (local default for prompts) | `private/<slug>/video.json` and `public/<slug>/copy.md` | title cards, local image/video backgrounds, music and voiceover without npm or a browser |
| Remotion `4.0.547` (React) | `src/projects/<slug>/` + `project.json` `{"default": "<variant>", "compositions": {"<variant>": "<CompositionId>", ...}}`, shared engine `src/shared/` | cinematic pieces reusing our React components |
| HyperFrames `0.9.106` (HTML/GSAP, Apache-2.0) | `hyperframes/<slug>/` | block catalog, real-footage edits & captions, remaking a reference video |

Assets live in `public/<slug>/` (Remotion) or inside the HyperFrames project. For new prompts, default to local FFmpeg. Offer local HyperFrames for editable HTML/GSAP and Remotion for React or an existing teaser. Respect an explicit engine choice. See README for engine licenses.

## Entry points

- When the user supplies a media folder, use `node scripts/studio.mjs make "<brief>" --media "<folder>"`. This creates a purpose-based storyboard and renders A/B previews. Send the comparison page or both playable clips; run `choose <slug> <a|b> --id <id>` once they select. Selection renders the full video and emits a mobile review. Use `edit` for a targeted duration/camera change, `undo` to restore the previous plan, and render to update the final MP4. Keep all personal inputs/outputs local. Full examples in README.
- `node scripts/studio.mjs make "<brief>"` creates a neutral project and renders it locally. Use `--draft` to edit first. Turn an open-ended request into concise scene copy before rendering. Preserve supplied facts. Save all screen text in `public/<slug>/copy.md`. Adjust per-scene frame counts, media, optional music/voiceover and style in `private/<slug>/video.json`. Run `preview <slug>` for QC, then `render <slug> [--engine ffmpeg|hyperframes|remotion]`. Prompt outputs are `out/<slug>/<engine>.mp4`.
- `npm run studio -- list | new hyperframes <slug> | preview <slug> | render <slug> [variant]` also handles native Remotion and HyperFrames projects. Native Remotion renders go to `out/<slug>/<variant>.mp4` and HyperFrames to `out/<slug>.mp4`.
- `npm run dev` — Remotion Studio preview.
- `npm run verify` — typecheck, ESLint and Node tests. Run before claiming completion.
- `npm run typecheck` — TypeScript check without emitting files.
- `npm run lint` — ESLint check.
- `npx remotion still <CompositionId> out/preview-<n>.png --frame=<N>` — keyframe QC, then look at the image.
- `npm run sfx -- ...` — sound-effects pass (Python via uv; `uv sync` once).
- `npm run vedit -- ...` — the user's `video-editing` CLI (EDL → verified Shotcut project, requires `VIDEO_EDITING_HOME`).

## Skills

Skills live in `.agents/skills/` (Codex reads it directly; `.claude/skills` is a symlink here for Claude Code).
Load before working:

- `video-technique-guide` — when the user wants shot suggestions, motion examples, Pinterest or visual references, or to apply one camera move to a scene. Run `guide`, return the requested references and clips, then use `apply` for a selected scene.
- `remotion-cinema-director` — **always** for any video work in this repo. Its rules win on conflict.
- `remotion-best-practices` — official Remotion API guidance (render, captions, upgrade, docs).
- `motionmaxxing` — anti-"AI slop" motion QC.
- `sound-effects` — SFX + loudness pass (-16 LUFS, true peak < -4 dBFS).
- `video-editing-bridge` — editing real footage / Shotcut projects.
- `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use` — HyperFrames authoring (for native and prompt-generated HTML timelines).
- `remotion-to-hyperframes` — port a Remotion project, verified frame by frame. `reverse-any-video`, `style-sampling` — remake / series styles.
- Plugin `ffmpeg-skill` — reframe, captions burn-in, platform exports of finished files.

## Hard rules

1. Remotion — deterministic rendering: animate only with `useCurrentFrame`/`interpolate`/`spring`; no CSS transitions/keyframes, no `Math.random()`; `<Img>`/`<Audio>` + `staticFile()`.
2. Remotion fonts are local (`src/fonts.ts`, `@fontsource`). Do not add network font imports.
   HyperFrames: follow its render contract (seekable timelines, no wall-clock animation); its compiler resolves fonts.
3. Keep all `remotion` / `@remotion/*` packages on the same exact version.
4. Shotcut hand-off renders must be 25 fps until the video-editing backend supports 1080p30 (tracked in that repo).
5. **Media never goes into git:** renders (`out/`), references (`references/`), and project asset directories (`public/<slug>/`) are git-ignored. Source media in `hyperframes/` is ignored by extension. Do not force-add them. Only skill-bundled assets under `.agents/` are tracked.
6. HyperFrames telemetry stays off (`npm run studio` sets `HYPERFRAMES_NO_TELEMETRY=1`). Do not run `hyperframes feedback`/usage reports or HeyGen cloud/API features unless the user asks.
7. Engines are pinned in `package.json`; invoke installed local CLIs without downloading another version.
8. **Plans, briefs, prompt packs and client copy decks are personal information and never go into git.** Keep local working copies in `private/` (git-ignored) and keep the canonical plan and copy in the user's own notes tool. On-screen copy comes only from `public/<slug>/copy.md` (git-ignored, a `| key | text |` table) read by `src/shared/copy-table.mjs` across engines and by `src/shared/copy.tsx` for Remotion metadata. Never hardcode copy or add a fallback. Project slugs, composition IDs, file and branch names stay neutral (`teaser-01`, `T01-*`), never the event or brand name.

## Git

Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `chore(scope): ...`).
Branch off `main` for changes. Keep commits small and reversible.
