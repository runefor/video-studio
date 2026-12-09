import { cameraTracks, presetParameters, scenePresets } from "../hero3d/scene-presets.mjs";

// Only applicable camera moves can be applied directly to a scene.
export const techniques = [
  {
    id: "locked", name: "고정 숏", applicable: true,
    description: "프레임을 고정해 시선이 피사체의 동작이나 화면 문구에 머물게 합니다.",
    useWhen: "자막을 충분히 읽게 하거나 손으로 하는 작업을 또렷하게 보여줄 때",
    prompt: "책상 위 손의 움직임을 고정된 화면으로 보여줘.",
    keywords: ["고정", "정적", "자막", "읽기", "인터뷰", "locked off", "static shot", "steady", "subtitles"],
  },
  {
    id: "push-in", name: "푸시 인 · 천천히 다가가기", applicable: true,
    description: "화면 한가운데가 점점 커져 넓게 보이던 장면에서 한 가지 디테일로 시선을 모읍니다.",
    useWhen: "제품의 질감이나 인물의 표정이 중요한 순간",
    prompt: "잔 표면의 물방울이 보이도록 천천히 다가가 줘.",
    keywords: ["푸시 인", "푸시인", "줌 인", "줌인", "다가가", "가까이", "확대", "디테일", "제품", "긴장", "close up", "zoom in", "detail", "product"],
  },
  {
    id: "pull-back", name: "풀 백 · 주변 드러내기", applicable: true,
    description: "중앙을 크게 보여준 뒤 화면을 넓혀 피사체와 주변 공간의 관계를 드러냅니다.",
    useWhen: "작은 단서로 시작해 마지막에 장소 전체를 보여줄 때",
    prompt: "꽃 한 송이에서 시작해 주변 정원까지 보이게 멀어져 줘.",
    keywords: ["풀 백", "풀백", "줌 아웃", "줌아웃", "멀어", "축소", "전경", "장소 전체", "공간", "zoom out", "reveal", "wide shot", "context"],
  },
  {
    id: "pan-right", name: "오른쪽 팬 · 옆으로 훑기", applicable: true,
    description: "화면 안에서 보는 위치를 오른쪽으로 옮겨 왼쪽에 있던 피사체에서 오른쪽의 대상으로 시선을 넘깁니다.",
    useWhen: "진열대, 긴 벽면, 거리 풍경처럼 가로로 이어진 소재를 소개할 때",
    prompt: "진열대 왼쪽에서 출발해 오른쪽 끝까지 훑어줘.",
    keywords: ["오른쪽", "옆으로", "가로로 훑", "파노라마", "진열", "거리 풍경", "pan right", "pan across", "panorama", "shelf"],
  },
  {
    id: "cinematic-drift", name: "완만한 카메라 이동", applicable: true,
    description: "조금 다가가면서 옆으로 이동하고 끝으로 갈수록 속도를 늦춥니다.",
    useWhen: "한 숏을 길게 유지하면서 피사체에 시선을 모을 때",
    prompt: "시선을 한 곳에 모으며 천천히 이동해 줘.",
    keywords: ["완만한 카메라 이동", "cinematic drift", "gentle drift"],
  },
  {
    id: "match-cut", name: "매치 컷 · 닮은 모양 이어 붙이기", applicable: false,
    description: "앞 컷의 형태나 구도와 닮은 요소를 다음 컷의 같은 위치에 맞추고 바로 전환합니다.",
    useWhen: "서로 다른 장소나 시간을 하나의 시각적 아이디어로 연결할 때",
    prompt: "둥근 접시와 달을 같은 크기와 위치에 놓고 접시에서 달로 잘라줘.",
    keywords: ["매치 컷", "매치컷", "같은 모양", "닮은", "같은 위치", "형태", "구도", "similar shape", "shape match", "graphic match"],
  },
  {
    id: "cut-on-action", name: "동작 중 컷 · 움직임 이어 붙이기", applicable: false,
    description: "하나의 동작을 두 각도에서 찍고, 동작의 중간에 각도를 바꿉니다. 두 컷에서 손이나 물체의 위치와 움직이는 방향을 맞춥니다.",
    useWhen: "손잡이를 돌리거나 문을 여는 동작을 끊김 없이 자세히 보여줄 때",
    prompt: "손이 문을 미는 순간에 옆모습으로 잘라서 같은 동작을 이어줘.",
    keywords: ["동작", "액션", "움직임 연결", "다른 각도", "손동작", "match on action", "action cut", "movement", "continuity"],
  },
  {
    id: "j-cut", name: "J컷 · 다음 소리 먼저 들려주기", applicable: false,
    description: "현재 화면을 잠시 유지하면서 다음 장면의 소리를 먼저 들려준 뒤 그 장면으로 전환합니다.",
    useWhen: "다음 장소의 분위기를 예고하거나, 새 화자의 목소리를 먼저 들려줄 때",
    prompt: "골목이 보이는 동안 다음 장면의 기차 소리를 먼저 들려주고 역으로 넘어가 줘.",
    keywords: ["j컷", "제이컷", "소리 먼저", "먼저 들", "소리를 먼저", "음성 먼저", "목소리", "소리", "sound first", "audio leads", "audio", "interview"],
  },
  {
    id: "l-cut", name: "L컷 · 이전 소리 이어가기", applicable: false,
    description: "화면을 다음 장면으로 바꾼 뒤에도 앞 장면의 소리를 잠시 남깁니다.",
    useWhen: "말하는 사람의 문장이 끝날 때 듣는 사람의 반응을 보여줄 때",
    prompt: "말이 끝나기 전에 듣는 사람의 표정으로 넘어가고 앞사람의 목소리는 계속 들려줘.",
    keywords: ["l컷", "엘컷", "이전 소리", "소리를 남", "목소리는 계속", "반응", "여운", "reaction", "audio carries", "audio overlap"],
  },
];

// Editing advice stays in the guide. Only techniques with a render contract
// belong here. Parameters and support are discoverable by both tools and users.
// "camera" moves pan and zoom the composed 2D frame (scene.technique); "camera-3d"
// tracks move a perspective camera through a Hero3D scene (model layer camera).
const renderTechniques = [
  ...techniques.filter(item => item.applicable).map(({id, name}) => ({
    id, name, kind: "camera", space: "frame", engines: ["ffmpeg", "hyperframes"], parameters: {},
  })),
  ...Object.entries(cameraTracks).map(([id, {name, parameters}]) => ({
    id, name, kind: "camera-3d", category: "3d", space: "world", engines: ["hyperframes"], parameters,
  })),
  ...Object.entries(scenePresets).map(([id, {name, camera, lighting, material, color}]) => ({
    id, name, kind: "scene-preset", category: "3d", engines: ["hyperframes"], defaults: {camera, lighting, material, color}, parameters: presetParameters,
  })),
  {
    id: "tint",
    name: "Background color tint",
    kind: "effect",
    category: "lighting",
    engines: ["ffmpeg"],
    parameters: {
      color: {type: "hex-rgb", required: true},
      opacity: {type: "number", min: 0, max: 1, required: true},
    },
  },
  // Seeded, seek-safe effects from src/effects/cinematic.mjs. `space` says
  // whether an effect lives on the image plane or in a projected volume.
  {
    id: "rain",
    name: "Rain on a surface with falling streaks",
    kind: "effect", category: "vfx", space: "screen", engines: ["hyperframes"],
    parameters: {
      preset: {type: "enum", values: ["drizzle", "storm"]},
      drops: {type: "number", min: 0, max: 1, default: 0.5},
      streaks: {type: "number", min: 0, max: 1, default: 0.35},
      drips: {type: "number", min: 0, max: 1, default: 0.35},
      buildUp: {type: "number", min: 0, max: 30, default: 3},
      speed: {type: "number", min: 0.25, max: 3, default: 1},
      wind: {type: "number", min: -1, max: 1, default: 0.15},
      opacity: {type: "number", min: 0, max: 1, default: 0.9},
    },
    presets: {
      drizzle: {drops: 0.35, streaks: 0.2, drips: 0.25, speed: 0.8},
      storm: {drops: 0.9, streaks: 0.9, drips: 0.6, buildUp: 1.5, speed: 1.6, wind: 0.45},
    },
  },
  {
    id: "liquid-glass",
    name: "Drifting liquid-glass lens refraction",
    kind: "effect", category: "material", space: "screen", engines: ["ffmpeg", "hyperframes"],
    parameters: {
      preset: {type: "enum", values: ["lens", "bubble"]},
      radius: {type: "number", min: 0.05, max: 0.35, default: 0.22},
      strength: {type: "number", min: 0, max: 1, default: 0.5},
      travel: {type: "number", min: 0, max: 1, default: 0.4},
      period: {type: "number", min: 1, max: 60, default: 8},
      highlight: {type: "number", min: 0, max: 1, default: 0.5},
    },
    presets: {
      lens: {radius: 0.26, strength: 0.6, travel: 0.25, period: 10},
      bubble: {radius: 0.12, strength: 0.35, travel: 0.8, period: 5, highlight: 0.8},
    },
  },
  {
    id: "optical-scan",
    name: "Optical scan band and scanlines",
    kind: "effect", category: "vfx", space: "screen", engines: ["ffmpeg", "hyperframes"],
    parameters: {
      preset: {type: "enum", values: ["sweep", "scanner"]},
      direction: {type: "enum", values: ["down", "up", "right", "left"], default: "down"},
      period: {type: "number", min: 0.25, max: 20, default: 2.5},
      width: {type: "number", min: 0.01, max: 0.5, default: 0.08},
      color: {type: "hex-rgb", default: "#7fe9ff"},
      intensity: {type: "number", min: 0, max: 1, default: 0.6},
      lines: {type: "number", min: 0, max: 1, default: 0.25},
    },
    presets: {
      sweep: {period: 3, width: 0.12, intensity: 0.45, lines: 0},
      scanner: {direction: "right", period: 1.5, width: 0.04, intensity: 0.8, lines: 0.5},
    },
  },
  {
    id: "snow",
    name: "Depth snow with parallax and defocus",
    kind: "effect", category: "vfx", space: "world", engines: ["hyperframes"],
    parameters: {
      preset: {type: "enum", values: ["flurry", "blizzard"]},
      density: {type: "number", min: 0, max: 1, default: 0.5},
      speed: {type: "number", min: 0.1, max: 3, default: 1},
      wind: {type: "number", min: -1, max: 1, default: 0.1},
      focus: {type: "number", min: 0, max: 1, default: 0.3},
      opacity: {type: "number", min: 0, max: 1, default: 0.9},
    },
    presets: {
      flurry: {density: 0.3, speed: 0.6, wind: 0.05},
      blizzard: {density: 1, speed: 2.2, wind: 0.7, focus: 0.15},
    },
  },
];

export function discoverTechniques(engine) {
  return structuredClone(renderTechniques.filter(item => !engine || item.engines.includes(engine)));
}

export function findTechnique(kind, id) {
  const entry = renderTechniques.find(item => item.kind === kind && item.id === id);
  return entry && structuredClone(entry);
}

// Explicit values override the preset, which overrides each default.
export function effectParameters({kind, parameters = {}}) {
  const {parameters: rules, presets = {}} = findTechnique("effect", kind);
  const preset = presets[parameters.preset] ?? {};
  return Object.fromEntries(Object.entries(rules).filter(([name]) => name !== "preset")
    .map(([name, rule]) => [name, parameters[name] ?? preset[name] ?? rule.default]));
}

const normalize = value => value.toLowerCase().normalize("NFKC").replace(/[-_\s]+/g, " ").trim();
function matches(text, phrase) {
  const needle = normalize(phrase);
  // English keywords are whole words. Match Korean stems with attached particles.
  return /^[a-z ]+$/.test(needle)
    ? new RegExp(`(?<![a-z])${needle}(?![a-z])`).test(text)
    : text.includes(needle);
}

export function recommendTechniques(query = "", limit = 3) {
  const text = normalize(query);
  const defaults = ["locked", "push-in", "match-cut"];
  const ranked = techniques.map(item => {
    const hits = item.keywords.filter(keyword => matches(text, keyword)).length;
    const explicit = matches(text, item.id) ? 10 : 0;
    const order = defaults.indexOf(item.id);
    const fallback = order < 0 ? 0 : (defaults.length - order) / 10;
    return {item, score: hits + explicit + fallback};
  });
  return ranked.sort((a, b) => b.score - a.score).slice(0, Math.max(0, limit)).map(({item}) => item);
}
