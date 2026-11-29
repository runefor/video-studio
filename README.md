# Video Studio (`video-studio`)

React 기반 영상 렌더링 엔진 **Remotion**과 시네마 연출 스킬을 결합해, 블록버스터 티저·모션그래픽·안내 영상을 코드로 정밀 제작하고 재사용하기 위한 전용 스튜디오 저장소입니다.

---

## 1. 디렉터리 구조

```text
video-studio/
├── .agents/
│   ├── skills.json                        # 로컬 스킬
│   └── skills/
│       ├── remotion-cinema-director/      # 시네마 연출 + Remotion 안정성 규칙 스킬
│       ├── motionmaxxing/                 # Anti-"AI slop" 모션그래픽 QC 스킬
│       ├── remotion-best-practices/       # Remotion 공식 스킬 라우터 (remotion-dev/skills@a3f4098, v4.0.547)
│       ├── video-editing-bridge/          # 실촬영 편집 → 내 video-editing CLI (EDL → Shotcut MLT) 연결
│       └── sound-effects/                 # 비트 정렬 효과음 + -16 LUFS 마스터링 (Barty-Bart/motion-graphics@3d83d98, MIT)
├── AGENTS.md / CLAUDE.md                  # 에이전트 공통 규칙 (CLAUDE.md는 AGENTS.md를 가리킴)
├── .claude/settings.json                  # ffmpeg-skill 플러그인 (프로젝트 스코프)
├── .claude/skills -> ../.agents/skills    # Claude Code용 심링크 (clone 시 core.symlinks=true 필요)
├── pyproject.toml / uv.lock               # sound-effects용 파이썬 환경 (uv)
├── public/
│   └── teaser-01/                  # 프로젝트별 정적 자산 (이미지 · BGM)
│       ├── images/cut1.jpg ~ cut4.jpg     # 텍스트 없는 IMAX 톤 스틸컷 4장
│       └── audio/teaser-bgm.wav           # 20초 시네마틱 사운드트랙 (Silence Drop + Boom)
├── scripts/
│   ├── generate-teaser-01-audio.mjs
│   └── vedit.mjs                          # npm run vedit → ../video-editing CLI (격리 env)
├── src/
│   ├── fonts.ts                           # Noto Sans/Serif KR 로컬 번들 (@fontsource, 네트워크 불필요)
│   ├── shared/                            # ★ 전 프로젝트 공용 시네마 엔진
│   │   ├── easings.ts                     #   시네마 이징 커브 프리셋
│   │   ├── useFontsReady.ts               #   웹폰트 로딩 가드 (5초 안전 타임아웃)
│   │   ├── CinemaOverlays.tsx             #   2.39:1 레터박스 · 35mm 필름 그레인 · 비네팅
│   │   ├── ParticlesCanvas.tsx            #   결정론적 빛 입자(상승/부유) Canvas
│   │   └── CinematicText.tsx              #   4종 차별화 타이틀 리빌 컴포넌트
│   └── projects/
│       └── teaser-01/              # 첫 번째 작품: 20초 티저
├── out/                                   # 렌더링 출력물 (.gitignore 대상)
└── package.json
```

---

## 2. 바로 실행하기

### 최초 세팅
```powershell
npm install
uv sync                     # sound-effects용 (선택)
npm run verify              # typecheck + ESLint
```
Windows에서 clone할 때는 `git clone -c core.symlinks=true ...`(개발자 모드 필요)로 받아야 `.claude/skills` 심링크가 살아납니다.

### 실시간 브라우저 미리보기 (Remotion Studio)
```powershell
npm run dev
```
타임라인을 프레임 단위로 긁어보면서 자막, 파티클, 카메라 움직임을 즉시 확인할 수 있습니다.

### 최종 MP4 렌더링 (1920x1080, 30fps, 20초)
```powershell
npm run render:teaser-01
```
렌더링된 파일은 `out/teaser-01.mp4`에 저장됩니다.

---

## 3. 이미지 · 문구 · 사운드 커스터마이징

- **배경 이미지 교체**: `public/teaser-01/images/cut1.jpg` ~ `cut4.jpg`를 원하는 16:9 이미지(텍스트 없는 실사 톤 권장)로 덮어쓴 뒤 `npm run render:teaser-01`만 다시 실행하면 됩니다.
- **자막·타이밍 수정**: `src/projects/teaser-01/config.ts`에서 문구와 프레임 구간을 한 번에 수정할 수 있습니다.
- **오디오 교체/재생성**:
  - 자동 합성 사운드트랙 재생성: `npm run gen-audio:teaser-01`
  - 직접 구한 MP3/WAV를 쓰려면 `public/teaser-01/audio/`에 넣고 `src/projects/teaser-01/config.ts`의 `AUDIO_FILE` 경로만 변경하세요.

### 사운드 패스 / 후처리 (선택)
```powershell
uv sync                                    # 최초 1회: librosa 등 설치 (.venv)
npm run sfx -- --video out/x.mp4 --cues cues.json --music public/<slug>/audio/bgm.wav --out out/<slug>-sfx
```
- 결과: `after.mp4`(-16 LUFS, true peak < -4 dBFS), `report.html`(효과음 교체), `SOUND.md`(헤드폰으로 확인할 타임스탬프)
- `ffmpeg-skill`: Claude Code는 이 레포를 열면 `.claude/settings.json`에서 자동으로 제안됩니다. Codex는 사용자 단위 설치: `codex plugin marketplace add kajisho5/ffmpeg-skill` → `codex plugin add ffmpeg-skill@ffmpeg-skill`

### 실촬영 편집 → Shotcut (`video-editing` 연계)
```powershell
npm run vedit -- env-report --target-manifest $VIDEO_EDITING_HOME/tests/fixtures/shotcut/26.8.1-windows/target.json --json
npm run vedit -- validate-edl <edl.json> --json      # 이후 build-mlt / verify-mlt
```
- `$VIDEO_EDITING_HOME`(또는 `VIDEO_EDITING_HOME`)의 CLI를 별도 env(`.venv-video-editing`)로 실행합니다.
- Shotcut 타깃은 **1280x720 @ 25fps**. 이 레포 렌더를 Shotcut 소스로 쓰려면 25fps로 렌더해야 합니다. 규칙은 `.agents/skills/video-editing-bridge/SKILL.md`.

---

## 4. 새 영상 프로젝트 추가 및 참고 워크플로

- **새 Remotion 영상 추가**:
  1. `public/<new-slug>/images/` 및 `audio/` 생성
  2. `src/projects/<new-slug>/` 생성 후 `src/shared/` 컴포넌트 재사용
  3. `src/Root.tsx`의 `<Folder>`에 새 `<Composition>` 등록
- **참고: 순수 HTML/CSS/GSAP 워크플로 (HyperFrames)**  
  React 컴포넌트 재사용 대신 순수 HTML/CSS/GSAP 타임라인으로 단발성 영상을 빠르게 뽑고 싶다면, Node 20+와 FFmpeg가 설치된 상태에서 `npx hyperframes skills update`로 HeyGen **HyperFrames** 스킬을 함께 활용할 수도 있습니다.
