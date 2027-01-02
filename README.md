# Video Studio

Turn a short brief into a storyboard and export it as an MP4. Video Studio renders locally with FFmpeg by default and also supports editable HyperFrames timelines.

[한국어 사용 가이드](docs/guide.ko.md) · [Platform and engine verification](docs/local-verification.md) · [Architecture and extensions](docs/architecture.md) · [Changelog and migration](CHANGELOG.md)

## Quickstart

From an authorized checkout, install Node.js 22 or later and make `ffmpeg` and `ffprobe` available on PATH. Use a build with `drawtext`, `perspective`, `libx264` and AAC support. On macOS that is Homebrew `ffmpeg-full`, not `ffmpeg`. Install a Korean font or set `VIDEO_STUDIO_FONT` to the absolute path of a compatible local font file.

```sh
npm ci
node scripts/studio.mjs make "문구: 검증용 장면" --slug starter-01 --seconds 1 --fps 30 --format square --draft
node scripts/studio.mjs preview starter-01
node scripts/studio.mjs render starter-01
```

Open `out/starter-01/ffmpeg-preview.mp4` for the half-resolution preview and `out/starter-01/ffmpeg.mp4` for the 1080×1080 export. The fixture needs no source media, account, API key or network access at render time. Once a suitable local font is available, the basic FFmpeg CLI also works without npm dependencies. Choose a fresh slug to run the starter again.

The editable plan is `private/starter-01/video.json` and the caption table is `public/starter-01/copy.md`. Keep those files, input media, references and exported files local. See [privacy and network behavior](docs/privacy.md).

## Other workflows

- Use [Korean narration and timed captions](docs/guide.ko.md#한국어-내레이션과-자막) to render reusable narrated scenes as MP4.

- Run `node scripts/studio.mjs make "15-second product teaser" --slug video-02 --media "./footage"` to produce two previews from local footage. The comparison page supplies the ID for `node scripts/studio.mjs choose video-02 B --id "<comparison ID>"`. Run `compare video-02` again after changing the plan, copy or media.
- After `npm ci`, use `npm run studio -- list` to find native projects. For a prompt project, append `--engine hyperframes` to the render command and set up a local browser first. Use `render-motion` for the pinned Motion `0.2.0` SDK CLI (`render-result/1` + optional `derivation/1` and Editing `strict-handoff/1` check), and `markers map|analyze|compare` for optional exact-rational audio-marker timelines. See [engine prerequisites and smoke tests](docs/local-verification.md).
- Run `npm run verify` for the source checks and `npm run ci:local` for clean dependency installation and a synthetic export. See [CONTRIBUTING.md](CONTRIBUTING.md) for changes and [SECURITY.md](SECURITY.md) for private reporting.

## Licensing

Studio's original code and documentation are available under the [MIT License](LICENSE). Third-party code, skills, dependencies, and assets retain their own terms. [Third-party notices](NOTICE.md)
