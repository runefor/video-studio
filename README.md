# Video Studio

코드로 시네마틱 티저와 모션그래픽을 제작하는 멀티 엔진 스튜디오입니다. Remotion 4는 React 기반 영상을, HyperFrames는 HTML/GSAP 기반 영상을 렌더링합니다.

## Remotion 라이선스

이 스튜디오는 Remotion을 지원합니다. Remotion의 무료 라이선스는 개인과 3명 이하의 조직 또는 팀에 적용되며, 조건에 따라 상업적 사용도 허용합니다. 무료 라이선스 대상이 아닌 조직은 Remotion의 별도 라이선스가 필요합니다. 이 저장소는 Remotion 라이선스를 부여하지 않으므로, 사용 전에 [Remotion 라이선스 및 가격](https://www.remotion.dev/docs/license/pricing)과 [라이선스 FAQ](https://www.remotion.dev/docs/license/faq)를 확인하세요.

## 준비물

- Node.js 22 이상
- Python 도구용 `uv`
- `ffmpeg`
- 실촬영 편집이 필요하면 별도 `video-editing` CLI 저장소와 `VIDEO_EDITING_HOME` 환경 변수

## 빠른 시작

```text
npm install
uv sync
```

`public/<slug>/copy.md`를 만들고 화면 문구를 `| key | text |` 표로 작성합니다. 이 파일은 로컬에서만 관리합니다.

```markdown
| key | text |
| --- | --- |
| title | Example title |
```

Remotion Studio를 열고 원하는 변형을 렌더링합니다.

```text
npm run dev
npm run studio -- render <slug> [variant]
```

예시 프로젝트 `teaser-01`에는 `v1`, `a`, `b`, `d` 변형이 있습니다. 결과는 `out/<slug>/<variant>.mp4`에 저장됩니다.

## 저장소 구조

```text
src/
  Root.tsx                 # 프로젝트별 composition 등록
  shared/                  # 재사용 Remotion 엔진
    CinemaOverlays.tsx
    CinematicText.tsx
    ParticlesCanvas.tsx
    easings.ts
    useFontsReady.ts
    copy.tsx               # on-screen copy loader
  projects/<slug>/
    project.json           # {"default": "<variant>", "compositions": {"<variant>": "<CompositionId>", ...}}
    Compositions.tsx       # 이 프로젝트의 Folder, Composition, copy loader
    copy-keys.ts           # 필요한 on-screen copy 키
    v1/ v2/ ...             # 영상 버전의 scenes와 components
    cues/                  # sound-effects용 SFX cue 목록
hyperframes/<slug>/        # HyperFrames 프로젝트
public/<slug>/             # git-ignored 미디어와 copy.md
private/                   # git-ignored 계획, 브리프, 프롬프트 팩
out/<slug>/<variant>.mp4   # git-ignored 렌더 결과
scripts/studio.mjs         # npm run studio -- list | new hyperframes <slug> | preview <slug> | render <slug> [variant]
scripts/vedit.mjs          # npm run vedit -- ... (VIDEO_EDITING_HOME 필요)
.agents/skills/            # 저장소 스킬 (.claude/skills가 가리킴)
```

## 새 프로젝트 추가

1. `src/projects/<slug>/`에 `project.json`, `Compositions.tsx`, `copy-keys.ts`, 버전 폴더, 필요한 `cues/`를 추가합니다.
2. `project.json`의 `default`와 `compositions` 맵을 작성합니다.
3. `src/Root.tsx`에 프로젝트의 composition을 등록합니다.
4. `public/<slug>/copy.md`와 로컬 미디어를 준비합니다. HyperFrames 프로젝트는 `npm run studio -- new hyperframes <slug>`로 시작합니다.

## 화면 문구와 미디어

화면 문구의 원본은 `public/<slug>/copy.md`입니다. copy.md와 미디어는 git에 올리지 않으며, 문구를 코드에 하드코딩하거나 fallback을 추가하지 않습니다. 계획과 브리프는 `private/`에 두고 정본은 사용자의 노트 도구에서 관리합니다.

렌더 결과, 레퍼런스, `public/`과 `hyperframes/`의 이미지·영상·오디오도 git 제외 대상입니다.

## 사운드와 편집

각 Remotion 프로젝트의 `cues/`에 SFX cue를 작성한 뒤 사운드 패스를 실행합니다.

```text
npm run sfx -- --video out/<slug>/<variant>.mp4 --cues <cues.json> --music <music-file> --out out/<slug>-sfx
```

실촬영 편집은 `VIDEO_EDITING_HOME`을 사용자의 `video-editing` CLI 저장소로 설정한 뒤 실행합니다. 기본 경로는 없습니다.

```text
npm run vedit -- env-report --target-manifest $VIDEO_EDITING_HOME/tests/fixtures/shotcut/<version>-<os>/target.json --json
npm run vedit -- validate-edl <edl.json> --json
```

## 스킬

- `remotion-cinema-director` — 결정론적 Remotion 렌더링과 시네마 연출 규칙
- `remotion-best-practices` — Remotion 공식 API·렌더·자막 안내
- `motionmaxxing` — 모션 품질과 anti-slop 점검
- `sound-effects` — SFX 배치와 -16 LUFS 마스터링 (Barty-Bart/motion-graphics 라이선스)
- `video-editing-bridge` — `video-editing` CLI와 Shotcut 연결
- `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use` — HyperFrames 제작
- `remotion-to-hyperframes` — Remotion 프로젝트 포팅과 프레임 비교
- `reverse-any-video`, `style-sampling` — 레퍼런스 영상 분석
- `ffmpeg-skill` — 리프레임, 자막 번인, 플랫폼별 출력

세부 규칙은 [AGENTS.md](AGENTS.md)를 확인하세요.
