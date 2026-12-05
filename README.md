# Video Studio

한 줄로 영상의 주제와 길이를 적으면 편집할 수 있는 장면표와 MP4를 만듭니다. 기본 엔진은 로컬 FFmpeg입니다. 같은 문구와 타이밍을 HyperFrames의 HTML 타임라인이나 Remotion의 React 컴포지션에도 사용할 수 있습니다.

## 첫 영상 만들기

Node.js 22 이상과 `drawtext`, `libx264`가 포함된 FFmpeg를 준비합니다. 한글 영상에는 Noto Sans/Serif CJK KR 등 한글 글꼴이 필요합니다. 시스템에 설치하거나 `VIDEO_STUDIO_FONT`로 글꼴 파일 경로를 지정하세요. 아래 명령은 npm 패키지 설치와 API 키 없이 실행할 수 있습니다.

```sh
node scripts/studio.mjs make "12초 세로 릴스, 문구: 첫눈이 내린다. 밤거리가 빛난다."
```

첫 프로젝트는 `video-01`입니다. 두 문장을 각각 6초 장면으로 렌더링해 `out/video-01/ffmpeg.mp4`에 저장합니다. 다음 프로젝트는 빈 번호를 사용합니다. 주제만 주면 한 장의 타이틀 영상이 나옵니다. 여러 컷을 원하면 문장, 줄바꿈 또는 `→`로 나누세요. `문구:`나 `copy:` 뒤에 쓰면 문구 안의 ‘30초’, ‘세로’도 그대로 표시합니다. 소재를 주지 않은 장면에는 엔진이 생성한 배경과 타이포그래피를 사용합니다.

```sh
# 장면표와 문구만 만들기. 긴 브리프는 --file <경로>, 표준 입력은 --file -
node scripts/studio.mjs make --file private/brief.txt --slug video-02 --draft

# 절반 해상도 FFmpeg 미리보기, 이후 원본 크기로 렌더
node scripts/studio.mjs preview video-01
node scripts/studio.mjs render video-01
```

`--format landscape|portrait|square`, `--seconds 1~300`, `--fps 25|30`, `--style cinema|editorial|bold`로 추론한 값을 바꿀 수 있습니다. 길이를 생략하면 전체 300초 한도에서 장면당 4초, 프레임률은 30fps입니다. `--engine`은 프로젝트 엔진을 선택합니다. `render`와 `preview`에서도 한 번만 다른 엔진을 지정할 수 있습니다.

## AI에게 기법과 레퍼런스 부탁하기

“카페 릴스를 만들 건데, 잔의 질감을 보여줄 방법 두 개만 예시로 보여줘.” 이 저장소를 열어 둔 코딩 에이전트에게 이렇게 요청하면 기법 이름을 몰라도 됩니다. 에이전트가 한국어 설명, 같은 그림으로 만든 2초 비교 영상, 출처 링크가 있는 HTML 가이드를 만듭니다. 결과는 로컬 `references/guide-*/index.html`에 저장합니다.

| 하고 싶은 일 | 예시 |
| --- | --- |
| 눈으로 비교하기 | “고정된 화면과 잔에 천천히 다가가는 화면을 비교해줘.” |
| 참고 자료 찾기 | “조명과 유리 재질 참고 자료를 찾아줘. 이 Pinterest 핀도 같이 봐줘.” |
| 한 컷 수정하기 | “두 번째 컷만 천천히 다가가게 해줘. 문구는 지금 게 좋아.” |

**직접 적용할 수 있는 네 기법**은 고정 숏, 푸시 인, 풀 백, 오른쪽 팬입니다. 세 엔진 모두 지정한 장면의 화면에 적용하며, 글자는 제자리에 둡니다. 가이드에는 두 컷의 모양을 잇는 매치 컷, 동작 중 컷, 다음 소리를 미리 들려주는 J컷, 이전 소리를 이어주는 L컷의 예와 필요한 소재도 담겨 있습니다.

```sh
node scripts/studio.mjs guide "따뜻한 카페 릴스, 잔의 질감을 가까이 보여주고 싶어"
node scripts/studio.mjs guide --project video-01 --search "glass lighting"
node scripts/studio.mjs apply video-01 2 push-in
node scripts/studio.mjs preview video-01 --engine ffmpeg
```

기본 검색은 입력을 로컬에서 분류해 일반 검색어만 사용합니다. `--search`에는 공개해도 되는 검색어를 적습니다. Openverse에서 이미지와 제공된 저작자·라이선스를 가져오고, Khronos 공식 컬렉션에서 조명·재질에 맞는 3D 사례를 찾습니다. 선정 단편영화에는 구도·움직임·편집을 볼 때의 감상 포인트가 있습니다. 참고 자료를 영상에 넣으려면 원본 페이지의 이용 조건을 확인하세요. [Openverse](https://openverse.org/) · [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets)

Pinterest 검색 링크와 `--pin <핀 URL>`은 로그인 없이 가이드에 추가됩니다. 접근 권한이 있는 보드에서 핀을 자동으로 가져오려면 읽기 권한(`boards:read`, `pins:read`)이 있는 `PINTEREST_ACCESS_TOKEN`을 환경 변수로 설정하고 `--board <숫자 ID>`를 지정하세요. 보드 한 곳에서 최대 5개를 가져옵니다. [Pinterest API](https://developers.pinterest.com/docs/api/v5/)

`--offline`은 외부 API 호출을 생략하고 로컬 기법 예시와 참고 링크를 제공합니다. `--no-clips`는 예시 MP4 생성을 건너뛰고, `--json`은 추천 결과와 HTML 경로를 에이전트에 반환합니다. CLI를 다시 열어 장면을 바꿀 때는 1번부터 세고, `apply <slug> <번호> default`로 해당 장면의 원래 엔진 연출을 복원할 수 있습니다.

## 렌더 엔진 고르기

| 엔진 | 어울리는 작업 | 로컬 실행 조건과 비용 |
| --- | --- | --- |
| **FFmpeg** (기본) | 브라우저 없는 일괄 제작, 사진·영상 위 타이틀, 음악·내레이션 합성 | Node + FFmpeg. 렌더 서비스 요금이 없습니다. 사용하는 빌드와 재배포 방식에 LGPL/GPL 조건이 적용됩니다. [FFmpeg 라이선스](https://ffmpeg.org/legal.html) |
| **HyperFrames** | HTML·CSS·GSAP로 만든 모션그래픽, 브라우저에서 타임라인 편집 | `npm ci`, Chrome/Chromium, FFmpeg. Apache-2.0 CLI의 로컬 렌더를 사용합니다. [HyperFrames](https://github.com/heygen-com/hyperframes) |
| **Remotion** | React 컴포넌트 재사용, 기존 시네마틱 티저 6종 | `npm ci`와 Chrome/Chromium. 고정된 4.x 라이선스는 개인·직원 3명 이하 영리 조직·비영리 조직 등에 무료 사용을 허용합니다. 무료 조건을 벗어나면 회사 라이선스가 필요합니다. [Remotion 라이선스](https://www.remotion.dev/docs/license) |

```sh
npm ci
npm run studio -- render video-01 --engine hyperframes
npm run studio -- render video-01 --engine remotion
npm run studio -- preview video-01 --engine hyperframes
```

각 파일은 `out/video-01/<엔진>.mp4`에 저장됩니다. 엔진을 바꾸면 문구·장면 길이·화면비는 유지되고 배경·타이포그래피 연출이 달라집니다. HyperFrames의 생성된 HTML과 에셋은 `private/<slug>/hyperframes/`에 있습니다. 같은 입력으로 다시 실행하면 편집한 HTML을 재사용하고, 입력을 바꾸면 새 폴더가 생깁니다. Remotion 미리보기는 `PromptVideo`만 등록한 Studio를 엽니다. 설치된 Chromium 경로는 각각 `HYPERFRAMES_BROWSER_PATH`, `REMOTION_BROWSER_EXECUTABLE`로 지정할 수 있습니다.

## 문구·사진·클립·음성 편집

`public/<slug>/copy.md`가 화면 문구의 원본입니다. 표의 키는 유지하고 오른쪽 문구를 수정하세요. 텍스트에 들어가는 세로줄은 `\|`로 씁니다. 제목은 96자, 본문은 220자까지이며 긴 내용은 장면을 나눌 수 있습니다.

`private/<slug>/video.json`이 화면비, 스타일, 프레임 단위 컷 길이, 문구 키, 미디어 경로를 담습니다. 아래는 25fps로 2초씩 두 컷을 편집하는 예입니다. `detail`을 사용하려면 문구 표에 그 키를 추가하세요. 이미지와 영상 중 하나를 배경으로 쓸 수 있고, 배경 클립의 원음은 음소거합니다. 음악과 내레이션은 각각 선택 사항입니다. 파일 경로는 `public/<slug>/` 기준입니다.

```json
{
  "slug": "video-01", "engine": "ffmpeg", "format": "portrait", "style": "editorial", "fps": 25,
  "scenes": [
    {"title": "scene-1", "body": "detail", "frames": 50, "image": "media/photo.jpg"},
    {"title": "scene-2", "frames": 50, "video": "media/clip.mp4"}
  ],
  "music": "music.wav", "voiceover": "voice.wav"
}
```

문구, 장면표, 원본 미디어, 렌더 결과는 로컬에 보관합니다. 다시 만들 때는 `render <slug>`를 사용하세요. `make`는 기존 프로젝트와 파일을 덮어쓰지 않습니다.

### Node에서 호출하기

직접 편집기나 배치 작업에 연결할 때는 프로젝트 로더와 렌더 함수를 가져올 수 있습니다. 저장소 루트에서 실행하는 ES 모듈 예입니다.

```js
import {findProject, loadProject} from "./scripts/projects.mjs";
import {renderFFmpeg} from "./scripts/render-ffmpeg.mjs";

const inputs = loadProject(findProject("video-01"));
renderFFmpeg({...inputs, output: "out/video-01/review.mp4", scale: 0.5});
```

## 기존 프로젝트와 추가 제작 도구

| 작업 | 진입점 |
| --- | --- |
| 프로젝트·변형 찾기 | `npm run studio -- list` |
| 기존 React 티저 | `npm run dev` 또는 `npm run studio -- render teaser-01 s`. `v1`, `a`, `b`, `d`, `h`, `s`(기본)를 지원하며 프로젝트용 로컬 문구·이미지·음향이 필요합니다. |
| 직접 만든 React 장면 등록 | `src/projects/<slug>/project.json`에 변형과 Composition ID를 매핑하고 `src/Root.tsx`에 등록합니다. 공통 요소는 `src/shared/`에 있습니다. |
| 독립 HTML 프로젝트 | `npm run studio -- new hyperframes <slug>`로 시작해 `hyperframes/<slug>/`에서 편집합니다. `preview <slug>`, `render <slug>`로 실행하고 결과는 `out/<slug>.mp4`에 저장합니다. |
| 효과음·믹싱 | `uv sync` 후 `npm run sfx -- --video in.mp4 --cues cues.json --music music.wav --out out/mix`. 큐와 번들 효과음으로 편집한 뒤 음량을 측정합니다. |
| 실촬영 컷 편집·Shotcut 인계 | 외부 편집 CLI의 체크아웃을 `VIDEO_EDITING_HOME`으로 지정하고 `npm run vedit -- validate-edl <edl.json> --json`. Shotcut 인계는 25fps와 오디오 트랙이 필요합니다. |
| 자막·리프레임·스타일 참조 | `.agents/skills/`의 HyperFrames·media-use·style-sampling 및 선택 설치한 ffmpeg-skill. 세부 워크플로는 [AGENTS.md](AGENTS.md)에 있습니다. |

`npm ci`가 3D 런타임에 필요한 Three.js와 OpenType 파일도 준비합니다. 설치 스크립트를 비활성화했다면 `npm run postinstall`로 준비할 수 있습니다. 개발 검증은 `npm run verify`로 타입 검사, ESLint, 회귀 테스트를 실행합니다.
