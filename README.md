# Video Studio

한 줄 설명으로 영상의 장면표를 만들고 MP4로 내보냅니다. 사진이나 영상이 담긴 폴더를 주면 두 가지 시안을 비교할 수 있습니다. 기본 엔진은 FFmpeg이며 HyperFrames와 Remotion도 지원합니다.

## 첫 영상 만들기

Node.js 22 이상과 한글 글꼴을 설치하세요. 터미널에서 `ffmpeg`와 `ffprobe`를 실행할 수 있어야 하며, FFmpeg 빌드에는 `drawtext`와 `libx264`가 필요합니다. 글꼴을 직접 지정하려면 `VIDEO_STUDIO_FONT`에 글꼴 파일 경로를 설정하세요.

```sh
node scripts/studio.mjs make "12초 세로 릴스, 문구: 첫 장면. 마지막 장면."
```

기본 FFmpeg 렌더는 npm 패키지나 API 키 없이 실행할 수 있습니다. 결과는 `out/<slug>/ffmpeg.mp4`에 저장됩니다. 장면표와 문구만 만들려면 `--draft`를 붙이세요.

## 사진·영상으로 A/B 시안 만들기

```sh
node scripts/studio.mjs make "15초 세로 제품 소개" --slug video-02 --media "./사진"
node scripts/studio.mjs choose video-02 B --id "<시안 ID>"
```

두 시안은 같은 사진·영상과 문구를 사용해 영상의 앞부분을 최대 4초까지 보여줍니다. 시안 ID는 `make`가 출력한 비교 페이지에 있습니다. 장면표, 문구 또는 소재를 바꿨다면 `compare video-02`로 새 시안을 만드세요.

두 번째 컷을 1초 늘리려면 `edit video-02 2 --add-seconds 1`, 마지막 편집을 되돌리려면 `undo video-02`를 사용하세요. 변경한 영상은 `render video-02`로 다시 내보냅니다. 각 명령은 `node scripts/studio.mjs` 뒤에 붙여 실행합니다.

## 렌더 엔진

| 엔진 | 용도 | 실행 조건 |
| --- | --- | --- |
| FFmpeg | 사진·영상과 자막, 음악·내레이션 합성 | 위의 기본 실행 조건. [라이선스](https://ffmpeg.org/legal.html) |
| HyperFrames | 편집 가능한 HTML·GSAP 타임라인 | `npm ci`, Chrome/Chromium, FFmpeg. [프로젝트](https://github.com/heygen-com/hyperframes) |
| Remotion | React 컴포지션과 기존 티저 | `npm ci`, Chrome/Chromium. 개인과 3인 이하 기업 등 무료 라이선스 대상은 상업적 사용이 가능합니다. [라이선스 조건](https://www.remotion.dev/docs/license/pricing) |

```sh
npm ci
npm run studio -- render video-02 --engine hyperframes
npm run studio -- render video-02 --engine remotion
```

`make`로 만든 영상은 `out/<slug>/<엔진>.mp4`에 저장됩니다. 프로젝트 목록은 `npm run studio -- list`로 확인하세요. [브라우저 설정](docs/local-verification.md)

## 파일과 도구

- 장면표는 `private/<slug>/video.json`, 화면 문구는 `public/<slug>/copy.md`에서 편집합니다. 장면표, 문구, 미디어와 렌더 결과는 로컬에 보관합니다.
- 연출 가이드는 `node scripts/studio.mjs guide "<요청>" --offline`으로 만들 수 있습니다. 온라인 검색과 기법 적용 방법은 [연출 가이드](.agents/skills/video-technique-guide/SKILL.md)에 있습니다.
- 효과음 추가와 믹싱에는 `npm run sfx`를 사용합니다. Shotcut으로 넘길 영상은 오디오 트랙을 포함해 25 fps로 출력하고, `VIDEO_EDITING_HOME`을 설정한 뒤 `npm run vedit`로 검증합니다. [제작 도구 안내](AGENTS.md)

## 로컬 검증

`npm run verify`는 타입 검사, ESLint, 테스트를 실행합니다. `npm run ci:local`은 패키지를 다시 설치하고 FFmpeg로 테스트 영상을 내보낸 뒤 결과를 확인합니다. [로컬 검증 방법](docs/local-verification.md)
