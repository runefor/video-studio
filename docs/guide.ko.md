# Video Studio 한국어 사용 가이드

## 첫 영상 만들기

Node.js 22 이상, `ffmpeg`, `ffprobe`를 설치합니다. FFmpeg 빌드에는 `drawtext`, `perspective`, `libx264`, AAC가 필요합니다. 한글 글꼴을 설치하거나 `VIDEO_STUDIO_FONT`에 로컬 글꼴 파일의 절대 경로를 지정합니다. npm으로 설치되는 기본 글꼴에는 ₩, →, ★, ①, 한자, 이모지가 없습니다. 이런 글자를 쓰면 `MISSING_GLYPH`로 중단하니, 그 글자가 있는 글꼴을 지정하세요(예: macOS의 `/System/Library/Fonts/AppleSDGothicNeo.ttc`).

```sh
npm ci
node scripts/studio.mjs make "문구: 검증용 장면" --slug starter-01 --seconds 1 --fps 30 --format square --draft
node scripts/studio.mjs preview starter-01
node scripts/studio.mjs render starter-01
```

미리보기는 `out/starter-01/ffmpeg-preview.mp4`, 정식 출력은 `out/starter-01/ffmpeg.mp4`입니다. 1초짜리 예제는 원본 미디어, 계정, API 키 없이 작동하며 렌더 중 인터넷 연결도 필요 없습니다. 호환 글꼴이 로컬에 있다면 기본 FFmpeg 명령에 한해 `npm ci`를 건너뛸 수 있습니다. 다시 만들 때는 새 프로젝트 이름을 지정합니다.

## 사진·영상으로 A/B 비교하기

```sh
node scripts/studio.mjs make "15초 세로 제품 소개" --slug video-02 --media "./사진"
node scripts/studio.mjs choose video-02 B --id "<시안 ID>"
```

두 시안의 앞부분을 최대 4초까지 비교할 수 있습니다. 시안 ID는 비교 페이지에서 확인합니다. 어느 안이든 고르면 모든 장면의 카메라 기법이 그 안의 것으로 바뀌므로, `--technique`를 함께 쓰면 시안 없이 바로 렌더합니다. 장면표, 문구, 소재를 바꿨다면 `compare video-02`로 새 시안을 만드세요. 두 번째 컷을 1초 늘리려면 `edit video-02 2 --add-seconds 1`, 직전 편집을 되돌리려면 `undo video-02`, 변경 사항을 내보내려면 `render video-02`를 사용합니다. 각 명령은 `node scripts/studio.mjs` 뒤에 붙입니다.

기법 하나만 바꿔 비교할 수도 있습니다. `compare video-02 --scene 2 --technique tint --param opacity=0.3 --from 0.5 --to 1.5`는 현재 장면표(A)와 두 번째 장면에만 색 효과를 넣은 안(B)을 효과가 걸리는 구간만 렌더해 보여줍니다. 소재, 문구, 길이, 소리는 두 안이 같습니다. 비교 없이 바로 넣으려면 `apply video-02 2 tint --param opacity=0.3`, 되돌리려면 `undo video-02`를 씁니다. 장면표나 시드, 소재, FFmpeg 버전이 바뀌면 이전 비교는 선택할 수 없으니 다시 만드세요. 사용할 수 있는 기법과 값은 `guide`의 카탈로그나 `techniques`에서 확인합니다.

장면표는 `private/<slug>/video.json`, 화면 문구는 `public/<slug>/copy.md`에서 편집합니다. 장면표, 문구, 미디어, 참고 자료와 렌더 결과는 로컬에 보관하세요. `guide "<요청>" --offline`은 외부 조회 없이 연출 가이드를 만듭니다. 온라인 `guide`는 외부 서비스를 조회하므로 `--search`에는 공개 가능한 검색어만 넣으세요. [개인정보와 네트워크 사용](privacy.md)

HyperFrames(HTML·GSAP)는 `npm ci`와 로컬 Chrome/Chromium 준비가 필요합니다. 프롬프트 프로젝트는 `render <slug> --engine hyperframes`로 내보냅니다. 예전에 Remotion 엔진을 선택한 프롬프트 프로젝트는 기본 FFmpeg로 실행되며 저장된 장면표는 유지됩니다. [실행 환경과 검증](local-verification.md)

효과음은 렌더한 뒤 `node scripts/studio.mjs sound <slug>`로 넣습니다. 장면 전환, 문구와 자막 등장, 마지막 로고를 장면표의 프레임에 맞춰 큐로 만들고, 동봉된 CC0 효과음만 씁니다. 내레이션은 그대로 두고 음악과 효과음을 그 아래로 낮춥니다. 결과는 `out/<slug>/<엔진>-sound.mp4`와 같은 이름의 보고서 폴더입니다. 완성본의 통합 음량이 약 -16 LUFS(±1 LU), 트루 피크가 스테레오와 모노 모두 -4 dBFS 미만이 아니면 저장하지 않고 실패합니다. 음악을 쓰려면 파일을 `public/<slug>/`에 두고 `--music <파일> --music-source "<곡, 작곡가, 링크>" --music-license "<라이선스>"`를 함께 지정합니다. 라이선스를 확인하지 않은 음악은 거부됩니다. `uv sync`를 한 번 실행해 두어야 합니다.

`render`, `preview`, `sound`는 결과 옆에 재현 기록(`*.record.json`)을 남깁니다. `node scripts/studio.mjs verify <slug>`는 장면표, 문구, 소재와 결과 파일을 다시 해시하고 도구 버전을 확인합니다. 바뀐 것이 있으면 `STALE_INPUT`, `OUTPUT_CHANGED`, `TOOL_MISMATCH`로 알려 줍니다. 이 기록은 Video Studio 자체 형식이며 저장소 간 공통 렌더 결과 계약이 아닙니다. [재현 기록](architecture.md#reproduction-records)

Shotcut(Video Editing)으로 무손실 영상을 넘길 때는 무음 25fps 장면표에서 `npm run studio -- deliver <slug> --target editing [--engine ffmpeg|hyperframes]`를 실행합니다(`VIDEO_EDITING_HOME`이 설정되어 있으면 Editing의 `verify-asset` 검증을 통과한 뒤에만 `asset.mov`와 `asset.json` 번들을 게시합니다). Hero3D나 파티클 이펙트를 투명 알파(`png-sequence-rgba/1`) 또는 불투명(`png-sequence-rgb/1`) 공통 `render-result/1` PNG 시퀀스로 내보내려면 `npm run studio -- deliver <slug> --target render-result --engine hyperframes [--profile png-sequence-rgba/1] [--derive-mov] [--verify-editing --editing-policy strict-handoff/1]`를 사용하며, 고정된 Motion `0.2.0` SDK CLI는 `npm run studio -- render-motion <manifest.json> --out <폴더> [--derive-mov] [--verify-editing]`로 격리 실행합니다. 권리를 확인한 오디오의 마커 연동과 전/후 MP4 비교는 선택 기능인 `npm run studio -- markers map|analyze|compare`로 실행합니다.

Video Studio의 자체 코드와 문서는 [MIT 라이선스](../LICENSE)를 따르며, 서드파티 엔진·스킬·글꼴·효과음 자산은 각각의 원 라이선스 조건을 유지합니다. [라이선스와 출처](../NOTICE.md)

## 한국어 내레이션과 자막

장면별 원고를 로컬 `public/<slug>/copy.md`에 입력하고 `private/<slug>/video.json`의 각 장면에서 원고 키를 순서대로 참조합니다.

```json
{
  "id": "scene-1",
  "kind": "card",
  "frames": 150,
  "technique": "cinematic-drift",
  "narration": ["scene-1-line-1", "scene-1-line-2"]
}
```

Windows(Microsoft Heami Desktop), macOS(내장 `say` 한국어 음성, 예: `Yuna`), Linux(`espeak-ng` 한국어 음성)와 FFmpeg가 준비되어 있다면 아래처럼 실행합니다. `--voice <이름>` 또는 `VIDEO_STUDIO_VOICE`로 설치된 다른 음성을 지정할 수 있습니다.

```sh
npm run studio -- narrate video-01
npm run studio -- preview video-01
npm run studio -- render video-01
```

프롬프트 작성 단계에서 문장 길이에 비례해 장면 길이를 배분하려면 `make ... --pacing reading`을 사용합니다. 이미 만든 프로젝트의 읽기 시간 부족(`reading-speed`)이나 정적인 슬라이드쇼 배치(`static-sequence`)는 `npm run studio -- review video-01`로 점검하고, `npm run studio -- repair video-01`로 문구 수정 없이 안전한 항목만 자동 보정한 뒤 필요하면 `undo video-01`로 되돌릴 수 있습니다. `voiceover`가 있으면 음성과 자막이 어긋나지 않도록 장면 길이는 자동으로 늘리지 않습니다. 배경 영상이 늘어날 장면보다 짧을 때도 반복을 막기 위해 그대로 둡니다.

외부에서 렌더한 PNG 시퀀스(예: `receive-motion`으로 검증한 Motion 시퀀스나 Ink Studio 프레임 폴더)를 `public/<slug>/` 아래에 두었다면 `npm run studio -- place-sequence video-01 1 shot-01/bundle/frames`(배경) 또는 `--overlay --from 0.5 --to 2.0`(투명 RGBA 오버레이)로 장면에 바로 배치하고 `undo video-01`로 되돌릴 수 있습니다. 검증한 시퀀스는 프로젝트와 FPS가 같아야 하며, 다르면 `SEQUENCE_FPS_MISMATCH`로 중단합니다.

음성을 합성한 실제 길이로 자막의 시작·끝 프레임을 정합니다. 장면이 짧으면 해당 장면의 `frames`를 늘리고 다시 합성합니다. 생성 후 원고, 장면 순서, 길이 또는 FPS를 바꾸면 합성을 다시 실행합니다. 녹음해 둔 음성은 `voiceover`에 연결하고 장면마다 `captions`에 `key`, `startFrame`, `endFrame`을 넣을 수 있습니다. FFmpeg 완성본은 `out/<slug>/ffmpeg.mp4`에 저장됩니다.

같은 장면표를 HyperFrames에서 내보내려면 `node scripts/studio.mjs render video-01 --engine hyperframes`를 실행합니다. HyperFrames가 FFmpeg를 찾지 못하면 `HYPERFRAMES_FFMPEG_PATH`와 `HYPERFRAMES_FFPROBE_PATH`에 각 실행 파일의 절대 경로를 지정합니다.

Hero3D(`rack-focus` DOF)·파티클(`rain`) 투명 `render-result/1` 전달부터 FFmpeg `format=gbrp` 무손실 오버레이 합성까지의 전체 Chrome E2E 스모크 검증은 `npm run smoke:hyperframes`로 실행합니다. 기본값은 100% 헤드리스(`--headless=new`, `Page.bringToFront` 생략)로 동작해 작업 중인 화면 포커스를 빼앗지 않으며, 브라우저 창을 직접 눈으로 확인하고 싶을 때만 `npm run smoke:hyperframes -- --headed`(또는 `STUDIO_BROWSER_HEADED=1`, 창 유지 `--hold-seconds 10` / `--wait-close`)를 지정합니다.
