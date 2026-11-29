# Repository Instructions

Single source of truth for every coding agent and contributor. Tool-specific files (`CLAUDE.md`) only point here.

## What this repo is

Multi-engine studio for cinematic teasers and motion graphics rendered from code. The engine is chosen per project:

| Engine | Project location | Pick it for |
|---|---|---|
| Remotion `4.0.547` (React) | `src/projects/<slug>/` + `project.json` `{"default": "<variant>", "compositions": {"<variant>": "<CompositionId>", ...}}`, shared engine `src/shared/` | cinematic pieces reusing our React components |
| HyperFrames `0.9.106` (HTML/GSAP, Apache-2.0) | `hyperframes/<slug>/` | block catalog, real-footage edits & captions, remaking a reference video |

Assets live in `public/<slug>/` (Remotion) or inside the HyperFrames project. Ask which engine if the user does not say. Default to Remotion for this repo's cinematic style.

## Entry points

- `npm run studio -- list | new hyperframes <slug> | preview <slug> | render <slug> [variant]` — engine-agnostic entry point. Renders go to `out/<slug>/<variant>.mp4`.
- `npm run dev` — Remotion Studio preview.
- `npm run verify` — typecheck + ESLint (`@remotion/eslint-config-flat`). Run before claiming completion.
- `npm run typecheck` — TypeScript check without emitting files.
- `npm run lint` — ESLint check.
- `npx remotion still <CompositionId> out/preview-<n>.png --frame=<N>` — keyframe QC, then look at the image.
- `npm run sfx -- ...` — sound-effects pass (Python via uv; `uv sync` once).
- `npm run vedit -- ...` — the user's `video-editing` CLI (EDL → verified Shotcut project, requires `VIDEO_EDITING_HOME`).

## Skills

Skills live in `.agents/skills/` (Codex reads it directly; `.claude/skills` is a symlink here for Claude Code).
Load before working:

- `remotion-cinema-director` — **always** for any video work in this repo. Its rules win on conflict.
- `remotion-best-practices` — official Remotion API guidance (render, captions, upgrade, docs).
- `motionmaxxing` — anti-"AI slop" motion QC.
- `sound-effects` — SFX + loudness pass (-16 LUFS, true peak < -4 dBFS).
- `video-editing-bridge` — editing real footage / Shotcut projects.
- `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use` — HyperFrames authoring (only for `hyperframes/` projects).
- `remotion-to-hyperframes` — port a Remotion project, verified frame by frame. `reverse-any-video`, `style-sampling` — remake / series styles.
- Plugin `ffmpeg-skill` — reframe, captions burn-in, platform exports of finished files.

## Hard rules

1. Remotion — deterministic rendering: animate only with `useCurrentFrame`/`interpolate`/`spring`; no CSS transitions/keyframes, no `Math.random()`; `<Img>`/`<Audio>` + `staticFile()`.
2. Remotion fonts are local (`src/fonts.ts`, `@fontsource`). Do not add network font imports.
   HyperFrames: follow its render contract (seekable timelines, no wall-clock animation); its compiler resolves fonts.
3. Keep all `remotion` / `@remotion/*` packages on the same exact version.
4. Shotcut hand-off renders must be 25 fps until the video-editing backend supports 1080p30 (tracked in that repo).
5. **Media never goes into git:** renders (`out/`), references (`references/`), and every image/video/audio file in `public/` or `hyperframes/` are git-ignored by extension. Do not force-add them. Only skill-bundled assets under `.agents/` are tracked.
6. HyperFrames telemetry stays off (`npm run studio` sets `HYPERFRAMES_NO_TELEMETRY=1`). Do not run `hyperframes feedback`/usage reports or HeyGen cloud/API features unless the user asks.
7. Engines are pinned in `package.json`; keep `npx --no-install` (no `npx hyperframes@latest`).
8. **Plans, briefs, prompt packs and client copy decks are personal information and never go into git.** Keep local working copies in `private/` (git-ignored) and keep the canonical plan and copy in the user's own notes tool. On-screen copy comes only from `public/<slug>/copy.md` (git-ignored, a `| key | text |` table) read by `src/shared/copy.tsx` (`withCopy` + `calculateMetadata`). Never hardcode copy or add a fallback. Project slugs, composition IDs, file and branch names stay neutral (`teaser-01`, `T01-*`), never the event or brand name.

## Git

Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `chore(scope): ...`).
Branch off `main` for changes. Keep commits small and reversible.
