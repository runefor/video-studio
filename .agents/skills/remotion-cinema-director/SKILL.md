---
name: remotion-cinema-director
description: >-
  Use this skill whenever creating, editing, or reviewing programmatic videos in
  the `video-studio` Remotion repository. Enforces deterministic Remotion rendering,
  blockbuster film art direction, anti-"AI slop" motion rules, and visual QC gates.
---

# Remotion Cinema Director (`remotion-cinema-director`)

`video-studio` 레포에서 시네마틱 예고편·브랜드 영상·모션그래픽을 코드로 제작할 때 반드시 따르는 기술 규칙과 연출 기준입니다.

---

## 1. Remotion 기술 가드레일 (렌더링 안정성)

1. **100% 프레임 기반 결정론적 애니메이션**
   - 모든 움직임은 `useCurrentFrame()`, `useVideoConfig()`, `interpolate()`, `spring()`으로만 계산합니다.
   - CSS `transition`, CSS `@keyframes`, Tailwind `animate-*` 클래스를 절대 사용하지 않습니다. (프레임별 캡처 시 어긋남/깜빡임 발생)
   - 렌더 코드·파티클·그레인에 `Math.random()`을 절대 호출하지 않습니다. 반드시 `frame`과 인덱스 기반의 결정론적 시드 함수(Hash/PRNG)를 사용합니다.
2. **에셋과 폰트 로딩**
   - 모든 이미지는 Remotion `<Img src={staticFile(...)} />`를, 오디오는 `<Audio src={staticFile(...)} />`를 사용합니다. (`<img>` 태그 직접 사용 금지)
   - 웹 폰트는 `delayRender()` + `document.fonts.ready`로 기다리되, 오프라인·타임아웃 무한 대기를 막기 위해 **5초 안전 타임아웃**과 한국어 시스템 폴백 폰트를 반드시 함께 둡니다.
3. **시퀀싱**
   - 각 `<Sequence>`에는 `premountFor={15}`를 지정해 컷 전환 직전 이미지·캔버스 디코딩이 완료되도록 합니다.

---

## 2. Anti-"AI Slop" 연출 규칙 (`motionmaxxing` 철학 반영)

1. **금지 패턴**
   - 구석 라벨/배지(`ALL CLASS`, `SCENE 01` 같은 의미 없는 상단/모서리 태그) 남발 금지
   - 두꺼운 3D 금속 베벨, 글자 뒤 불꽃 폭발 이펙트, 싸구려 그림자 금지
   - 모든 컷에 똑같은 페이드인/아웃 반복 금지
2. **컷마다 역할에 맞는 차별화된 타이틀 모션**
   - **Rack Focus**: 초점이 흐린 상태에서 선명하게 맺히는 광학 포커스 전환
   - **Mask Rise**: 보이지 않는 수평 경계선 아래에서 위로 솟아오르는 상승 리빌
   - **Gravity Pull**: 넓던 자간이 중심을 향해 응축되며 긴장감을 조이는 전환
   - **Regal Impact**: 묵직한 오디오 임팩트(Boom)와 동기화되어 단단히 박힌 뒤 서서히 자간이 넓어지는 엔딩 타이틀
3. **정확한 카메라·편집 어휘 사용**
   - 추상적 형용사 대신 `Slow Push-in`, `Crane-up`, `Rack Focus`, `Hard Cut`, `Anamorphic Lens Flare`, `Silence Drop` 등 실제 촬영·편집 용어로 설계합니다.

---

## 3. 블록버스터 아트 디렉션 (하이브리드 워크플로)

1. **레퍼런스 스틸컷 원칙**
   - AI로 배경 스틸컷을 뽑을 때는 **글자·로고·자막이 전혀 없는(`no text`)** 순수 실사 IMAX 70mm 톤으로만 생성합니다.
   - 한 컷에 인물은 0~1명으로 제한합니다(다수 군중 실루엣은 영상화/패닝 시 어색해짐).
2. **화면과 타이포그래피**
   - `2.39:1` 시네마스코프 레터박스(`1920x1080` 기준 상·하 `138px`)로 프레임 밀도를 높입니다.
   - 단색(샴페인 화이트/실버/골드 그라디언트) 얇고 단정한 명조·고딕 서체 + 넓은 자간(`0.20em ~ 0.40em`)을 사용합니다.
3. **사운드 리듬 (Silence Drop)**
   - 클라이맥스 전환 직전 **0.4~0.6초의 완전 암전 + 완전 무음(Silence Drop)**을 배치한 뒤, 엔딩 타이틀 등장 순간에 저음 임팩트(Boom)를 정확히 동기화합니다.

---

## 4. 멀티 프로젝트 구조 규칙

새 영상을 만들 때는 기존 `src/shared/` 엔진을 재사용하고 아래 경로에 프로젝트를 추가합니다.

- 자산과 화면 문구: `public/<slug>/` (`copy.md`는 `| key | text |` 표)
- 코드: `src/projects/<slug>/`의 `project.json`, `Compositions.tsx`, `copy-keys.ts`, `v1/`, `v2/` 등의 버전 폴더, 필요하면 `cues/`
- 등록: `src/Root.tsx`에 프로젝트의 `<Folder>`와 `<Composition>` 추가
- `project.json`: `{"default": "<variant>", "compositions": {"<variant>": "<CompositionId>", ...}}`

---

## 5. 완료 전 Visual QC Gate (필수)

최종 MP4를 렌더링하기 전에 반드시:
1. `npm run typecheck` (`tsc --noEmit`) 통과 확인
2. 주요 키프레임 4~5장을 `npx remotion still <CompositionId> out/preview-*.png --frame=<N>`으로 추출
3. 이미지를 직접 눈으로 확인(한글 폰트 깨짐 여부, 자막 대비, 레터박스 간섭 여부, 색감 통일성 점검)
4. 이상 없을 때만 전체 MP4 렌더링 실행

---

## 6. 함께 쓰는 스킬과 우선순위

- **`remotion-best-practices`** (Remotion 공식, v4.0.547 = 설치된 Remotion 버전): API 사용법·렌더·자막·업그레이드는 이 라우터의 하위 문서(`remotion-render/`, `remotion-captions/`, `remotion-upgrade/` 등)를 따릅니다.
- **`sound-effects`**: BGM/효과음 패스. 비트 그리드 정렬, 컷당 효과음 1개, `-16 LUFS` / true peak `< -4 dBFS`로 마스터링하고 MP4에서 실측합니다. 환경: 레포 루트 `uv sync` 후 `npm run sfx -- --video … --cues … --music … --out …`. cue마다 `t`, `type`, `desc` 필수.
- **`ffmpeg-skill`** (플러그인, `.claude/settings.json`에 프로젝트 스코프로 등록): 렌더 후 후처리. 9:16 리프레임, 컷 편집, 자막 번인, 플랫폼별 export(`reels`/`shorts`/`youtube`)와 `check`. 항상 `probe` 먼저, `check`/`look`으로 검증.
- **`video-editing-bridge`**: 실촬영 편집·Shotcut 프로젝트가 필요하면 사용자의 `video-editing` CLI(`npm run vedit`)로 넘깁니다. Shotcut용 렌더는 25fps.
- **`motionmaxxing`**: 모션 QC (§2의 Anti-slop 근거).
- **HyperFrames 스킬군** (`hyperframes` 등): `hyperframes/<slug>/` 프로젝트에만 적용합니다. 연출 원칙(§2 Anti-slop, §3 아트 디렉션, §5 QC Gate)은 엔진과 상관없이 그대로 적용하고, §1의 Remotion API 규칙은 HyperFrames 렌더 규칙으로 대체합니다.
- 충돌 시 우선순위: **이 문서(연출·결정론 규칙) > 공식 Remotion 스킬 > 기타**. 예: 공식 스킬이 Studio 편집 가능 구조를 권해도 `Math.random()`·CSS 애니메이션 금지 규칙은 그대로 유지합니다.
