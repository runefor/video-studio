# Repository Instructions

Single source of truth for every coding agent and contributor. Tool-specific files (`CLAUDE.md`) only point here.

## What this repo is

Remotion (React, `remotion@4.0.547`) studio for cinematic teasers and motion graphics rendered from code.
One folder per film under `src/projects/<slug>/`, shared engine in `src/shared/`, assets in `public/<slug>/`.

## Entry points

- `npm run dev` — Remotion Studio preview.
- `npm run verify` — typecheck + ESLint (`@remotion/eslint-config-flat`). Run before claiming completion.
- `npx remotion still <CompositionId> out/preview-<n>.png --frame=<N>` — keyframe QC, then look at the image.
- `npm run render:<slug>` — final MP4 into `out/`.
- `npm run sfx -- ...` — sound-effects pass (Python via uv; `uv sync` once).
- `npm run vedit -- ...` — the user's `video-editing` CLI (EDL → verified Shotcut project).

## Skills

Skills live in `.agents/skills/` (Codex reads it directly; `.claude/skills` is a symlink to it for Claude Code).
Load before working:

- `remotion-cinema-director` — **always** for any video work in this repo. Its rules win on conflict.
- `remotion-best-practices` — official Remotion API guidance (render, captions, upgrade, docs).
- `motionmaxxing` — anti-"AI slop" motion QC.
- `sound-effects` — SFX + loudness pass (-16 LUFS, true peak < -4 dBFS).
- `video-editing-bridge` — editing real footage / Shotcut projects.
- Plugin `ffmpeg-skill` — reframe, captions burn-in, platform exports of finished files.

## Hard rules

1. Deterministic rendering: animate only with `useCurrentFrame`/`interpolate`/`spring`; no CSS transitions/keyframes, no `Math.random()`; `<Img>`/`<Audio>` + `staticFile()`.
2. Fonts are local (`src/fonts.ts`, `@fontsource`). Do not add network font imports.
3. Keep all `remotion` / `@remotion/*` packages on the same exact version.
4. Shotcut hand-off renders must be 25 fps until the video-editing backend (1080p30 target) lands.
5. Do not commit `out/`, `.venv*`, renders, or downloaded third-party media.

## Git

Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `chore(scope): ...`).
Branch off `main` for changes; keep commits small and reversible.
