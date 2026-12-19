import {allocateWeightedFrames, planBrief, readingWeight} from "./brief.mjs";

// Each shot has an editorial role, camera move, share of the runtime and preferred source.
export const templates = {
  product: {name: "제품 소개", style: "editorial", seconds: 3, maxShots: 5, shots: [
    ["hero", "push-in", 1.15, "image"], ["detail", "pan-right", 0.85, "image"], ["finish", "locked", 1.15, "image"],
  ]},
  event: {name: "행사 안내", style: "cinema", seconds: 4, maxShots: 5, shots: [
    ["invitation", "pull-back", 1, "image"], ["venue", "pan-right", 0.85, "video"], ["information", "locked", 1.65, "image"],
  ]},
  highlights: {name: "하이라이트", style: "bold", seconds: 2, maxShots: 8, shots: [
    ["opening", "pull-back", 1, "video"], ["moment", "locked", 0.65, "video"], ["closing", "push-in", 1.15, "video"],
  ]},
};

function inferTemplate(prompt) {
  if (/하이라이트|모음|스케치|여행|기록|회고|다이제스트|highlights?|recap|travel|montage/i.test(prompt)) return "highlights";
  if (/행사|축제|초대|공연|모임|전시|워크숍|마켓|event|festival|invite|invitation|concert|meetup|workshop/i.test(prompt)) return "event";
  if (/제품|상품|신메뉴|신상|출시|신제품|판매|제품컷|product|launch|collection|menu/i.test(prompt)) return "product";
  return "highlights";
}

function assetFormat(assets) {
  const votes = new Map();
  for (const {width, height} of assets) {
    if (!(width > 0 && height > 0)) continue;
    const ratio = width / height;
    const shape = ratio < 0.85 ? "portrait" : ratio > 1.18 ? "landscape" : "square";
    votes.set(shape, (votes.get(shape) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "landscape";
}

function shotAt(template, i, count) {
  return template.shots[i === 0 ? 0 : i === count - 1 ? 2 : 1];
}

function mediaAt(assets, i, count, kind) {
  if (!assets.length) return;
  if (count > assets.length) {
    // Reframe stills for extra beats; replaying a clip from its first frame makes a visible jump.
    const index = Math.floor(i * assets.length / count);
    const asset = assets[index];
    if (asset.kind === "image" || i === 0 || index !== Math.floor((i - 1) * assets.length / count)) return asset;
    return;
  }
  // Sample in file order. Within each consecutive group favor the source that fits the shot.
  const group = assets.slice(Math.floor(i * assets.length / count), Math.floor((i + 1) * assets.length / count));
  return group.find(asset => asset.kind === kind) ?? group[0];
}

function timeShots(shots, total) {
  let available = total;
  let capacity = shots.reduce((sum, shot) => sum + shot.cap, 0);
  let weight = shots.reduce((sum, shot) => sum + shot.weight, 0);
  return shots.map(({cap, weight: share, scene}, i) => {
    capacity -= cap;
    const ideal = Math.round(available * share / weight);
    const assigned = Math.max(1, available - capacity, Math.min(ideal, cap, available - (shots.length - i - 1)));
    available -= assigned;
    weight -= share;
    return {...scene, frames: assigned};
  });
}

function copyLines(basic, prompt) {
  const lines = basic.scenes.flatMap(({title}) => title ? [title] : []);
  if (/(?:문구|자막|카피|copy|caption|on-screen text)\s*[:：]|[“"‘]/i.test(prompt)) return lines;
  return lines.flatMap(line => {
    const text = line
      .replace(/(?:이\s*)?(?:폴더(?:에\s*있는|의)?\s*)?(?:첨부한\s*|주어진\s*)?(?:사진|자료|영상|파일|소재|클립)(?:들|\s*폴더)?(?:\s*(?:\d+|한|두|세|네|다섯)\s*(?:장|개))?(?:로|으로|를\s*이용해서|을\s*사용해)\s*/g, "")
      .replace(/\b(?:from|using|with)\s+(?:these|the|my)\s+(?:\d+\s+)?(?:clips|photos|images|files)\b/gi, "").trim();
    if ((!text || text !== line || /만들어|편집|만들기|\b(?:make|create)\b/i.test(prompt)) && /^(?:(?:제품|상품|행사|여행|영상|하이라이트|홍보|소개|안내|모음|편집|짧게|멋지게|부탁)|\s|[.!?]|(?:a |product |event |promo|recap|highlights?|montage))*$/i.test(text)) return [];
    // A comma before a schedule or price starts an information card. A comma in 12,000 stays literal.
    return text.split(/,\s+(?=\d{1,4}(?:[./-]\d|월|년)|(?:오전|오후|입장|참가비|가격|장소|일시)|[$₩€£]\d)/);
  });
}

export function buildStoryboard(prompt, options = {}, assets = []) {
  const template = options.template ?? inferTemplate(prompt);
  if (!Object.hasOwn(templates, template)) throw new Error("template must be product, event or highlights");
  const rules = templates[template];
  const notes = [];
  const logo = assets.find(asset => asset.role === "logo" && asset.kind === "image");
  const all = assets.filter(asset => asset.role !== "logo" && ["image", "video"].includes(asset.kind));
  const keepOrder = /빠짐없이|순서대로|전부|모두|in order|every (?:photo|clip|file)|all (?:photos|clips|files)/i.test(prompt);
  const unique = all.filter(asset => !asset.similarTo);
  const media = keepOrder || !unique.length ? all : unique;
  if (media.length < all.length) notes.push(`비슷한 소재 ${all.length - media.length}개를 장면 선택에서 제외했습니다.`);

  const desired = media.length === 1 && media[0].kind === "image" ? 2 : Math.max(1, media.length);
  const goal = keepOrder ? desired : Math.min(rules.maxShots, desired);
  const sourceSeconds = media.length && media.every(a => a.kind === "video" && a.seconds > 0)
    ? media.reduce((sum, a) => sum + a.seconds, 0) : Infinity;
  const basic = planBrief(prompt, options, {
    mediaOnly: media.length > 0 || !!logo, format: assetFormat(media), style: rules.style,
    seconds: Math.max(1, Math.min(sourceSeconds, 300, Math.max(4, goal * rules.seconds))),
  });
  const captions = copyLines(basic, prompt);
  if (!captions.length && !media.length && !logo) throw new Error("Add a subject, caption, photo or clip to the storyboard.");
  const total = basic.scenes.reduce((sum, scene) => sum + scene.frames, 0);
  if (captions.length > total) throw new Error("Too many captions for this duration.");
  if (template === "event" && !/\d월|\d일|\d[./-]\d|오늘|내일|월요일|화요일|수요일|목요일|금요일|토요일|일요일|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(captions.join(" "))) {
    notes.push("행사 날짜가 제공되지 않았습니다. 일정이 확정되면 마지막 장면의 문구에 넣을 수 있습니다.");
  }
  const maxCuts = Math.max(1, Math.floor(total / (basic.fps * 0.75)));
  const count = Math.max(captions.length, Math.min(goal, maxCuts));
  const copyAt = new Map(captions.map((text, i) => [
    captions.length === 1 ? 0 : Math.round(i * (count - 1) / (captions.length - 1)), text,
  ]));
  if (goal > count) notes.push(`요청 길이에 맞춰 ${count}장면을 선택했습니다.`);
  const shots = Array.from({length: count}, (_, i) => {
    const [role, technique, weight, kind] = shotAt(rules, i, count);
    const asset = mediaAt(media, i, count, kind);
    const title = copyAt.get(i);
    const scene = {role, technique, ...(title && {title}), ...(asset && {[asset.kind]: asset.file})};
    const cap = asset?.kind === "video" && asset.seconds > 0 ? Math.max(1, Math.floor(asset.seconds * basic.fps)) : total;
    return {scene, weight, cap};
  }).filter(({scene}, i) => scene.title || scene.image || scene.video || (logo && i === count - 1));
  if (shots.reduce((sum, shot) => sum + shot.cap, 0) < total) {
    // Let a supplied caption hold on a title card when the footage runs out.
    const closing = shots.findLast(shot => shot.scene.title)?.scene;
    if (closing) {
      const title = closing.title;
      delete closing.title;
      shots.push({scene: {title, role: rules.shots[2][0], technique: "locked"}, cap: total, weight: 1});
      notes.push("클립의 실제 길이를 넘는 시간에는 마지막 문구를 타이틀 카드로 유지합니다.");
    } else if (logo) {
      shots.push({scene: {role: rules.shots[2][0], technique: "locked"}, cap: total, weight: 1});
    } else {
      shots.at(-1).cap = total;
      notes.push("요청한 길이가 원본보다 깁니다. 기본 FFmpeg에서는 마지막 클립을 반복하며 다른 엔진에서는 마지막 프레임이 유지될 수 있습니다.");
    }
  }
  if (logo) notes.push("마지막 장면에 로고를 배치합니다.");
  if (options.pacing === "reading") {
    const counts = allocateWeightedFrames(total, shots.map(({scene}) => readingWeight(scene.title)));
    // Keep the template's clip limits and redistribute any excess frames.
    shots.forEach((shot, i) => { shot.weight = counts[i]; });
  }
  const brief = {...basic, template, scenes: timeShots(shots, total), ...(logo && {logo: logo.file})};
  return {brief, notes};
}
