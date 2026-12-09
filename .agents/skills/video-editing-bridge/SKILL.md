---
name: video-editing-bridge
description: >-
  Use when a video-studio task involves editing real footage or handing a render to an editor:
  cutting a source into approved ranges, building a Shotcut project (.mlt), checking a Shotcut install,
  relinking moved media, voice cleanup, or Drift hard-cut edits. Routes to the user's own
  `video-editing` CLI (EDL v1 -> verified Shotcut bundle) instead of ad-hoc ffmpeg edits.
---

# video-editing bridge

The user's `video-editing` CLI repo at `$VIDEO_EDITING_HOME` is the editing backend. Set
`VIDEO_EDITING_HOME` to that local checkout; no default path is assumed.
video-studio **makes** finished motion videos (Remotion MP4). `video-editing` **edits** footage into a
verified Shotcut timeline. Do not reimplement its job here.

## How to run

Always via the wrapper from the video-studio root (isolated env `.venv-video-editing`; never touch
the `video-editing` checkout's own `.venv`):

```
npm run vedit -- <subcommand> ... --json
```

Target manifests live in that repo. Pass them as paths rooted at the environment variable:
- `$VIDEO_EDITING_HOME/tests/fixtures/shotcut/<version>-<os>/target.json`
  (example: `26.8.1-windows`, profile **1280x720 @ 25 fps**, extended timeline/effects qualified)

## Rules (from that repo's contract, not negotiable here)

1. **Strict parsers decide.** EDL / timeline / motion-job JSON is accepted only if `validate-*` passes.
   Read `docs/edl-v1.md` there before writing an EDL. Unknown fields are rejected.
2. **FPS must match exactly.** EDL `project_fps` = source `avg_frame_rate` = `r_frame_rate` = target fps.
   A video-studio render meant for Shotcut must be rendered at **25 fps** (CFR, with an audio stream);
   our default 30 fps teasers fail at the target boundary by design. Never "fix" this by transcoding
   silently — ask, or render a 25 fps composition.
3. **Approval is human.** Every EDL range needs `"approval": "approved"` from the user. Propose ranges,
   don't self-approve.
4. Output dirs must not exist yet (`build-*`, `motion render` stage atomically). Put them under
   `out/<slug>-edit/`.
5. Sources: absolute paths + `sha256`. Media is never modified.
6. Changing a contract = change parser + tests **in the `video-editing` repo**, following its `AGENTS.md`
   (Conventional Commits, `uv run dev verify`). Don't patch it from here.

## Flow

```
npm run vedit -- env-report --target-manifest $VIDEO_EDITING_HOME/tests/fixtures/shotcut/<version>-<os>/target.json --json
npm run vedit -- validate-edl <edl.json> --json
npm run vedit -- build-mlt <edl.json> --output-dir out/<slug>-edit/bundle --target-manifest $VIDEO_EDITING_HOME/tests/fixtures/shotcut/<version>-<os>/target.json
npm run vedit -- verify-mlt <edl.json> out/<slug>-edit/bundle --target-manifest $VIDEO_EDITING_HOME/tests/fixtures/shotcut/<version>-<os>/target.json --json
```

Overlays: `motion` (templates `title`, `lower-third`, `callout`, `logo-bumper`, ProRes 4444 alpha) +
`validate/build/verify-timeline`. Voice: `voice prepare -> human review -> finalize -> verify -> bridge-edl`.
Moved media: `diagnose-relink` (read-only). Details: that repo's `README.md` and `docs/`.

Hand a finished prompt render to the editor as a clip asset (`editing.external-asset/1`, video only):

```
npm run studio -- deliver <slug> --target editing
```

It accepts silent 25 fps FFmpeg plans of at most 1500 frames, writes `asset.json` + `asset.mov` to
`out/<slug>/delivery/`, and passes only if that repo's `motion verify-asset` does. Other plans fail
before rendering; don't retime, transcode or strip audio to get past it.

## Which tool when

| Job | Use |
|---|---|
| New motion graphics / teaser | video-studio (Remotion) |
| SFX + loudness pass on a render | `sound-effects` (`npm run sfx`) |
| Quick reframe / platform export of a finished file | `ffmpeg-skill` |
| Cut real footage into an editable Shotcut project | **this bridge** |
| Hand a finished prompt render to the editor as a verified clip asset | `studio deliver --target editing` |
