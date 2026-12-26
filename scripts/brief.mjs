import { readingSeconds } from "../src/shared/reading-time.mjs";

// Only the instruction portion is interpreted. After "문구:" or "copy:" the text is literal.
const formats = {
  landscape: /16\s*:\s*9(?:\s*(?:비율|ratio))?|가로(?:형)?|\b(?:landscape|widescreen|horizontal)\b/i,
  portrait: /9\s*:\s*16(?:\s*(?:비율|ratio))?|세로(?:형)?|\b(?:portrait|vertical)\b/i,
  square: /1\s*:\s*1(?:\s*(?:비율|ratio))?|정사각형|\bsquare\b/i,
};
const shortVideo = /(?:유튜브\s*)?(?:쇼츠|숏츠)|(?:인스타(?:그램)?\s*)?릴스|틱톡|\b(?:(?:youtube\s+)?shorts|(?:instagram\s+)?reels?|tiktok)\b/i;
const styles = {
  cinema: /시네마틱(?:하게|한)?|영화처럼|감성적(?:으로|인)?|따뜻한\s*(?:느낌|분위기|톤)|\bcinematic\b/i,
  editorial: /에디토리얼|잡지처럼|미니멀(?:하게|한)?|\b(?:editorial|minimalist)\b/i,
  bold: /강렬(?:하게|한)?|대담(?:하게|한)?|\b(?:bold|punchy|energetic)\b/i,
};

// Accept Korean particles without matching a substring of a longer Korean word.
function term(rule, flags) {
  return new RegExp(`(?:${rule.source})(?:\\s*(?:스타일|분위기|느낌))?(?:용)?(?:으로|로)?(?![가-힣a-zA-Z0-9])`, flags);
}

function choice(name, value, rules, instructions, fallback) {
  const selected = value ?? Object.keys(rules).find(key => term(rules[key], 'i').test(instructions)) ?? fallback;
  if (!Object.hasOwn(rules, selected)) throw new Error(`${name} must be ${Object.keys(rules).join(", ")}`);
  return selected;
}

const duration = /(?<![\d.])(?<!(?:\d|한|두|세|네|열)\s*시\s*)(-?\d+(?:\.\d+)?)[\s-]*(초(?:짜리|간|로)?|분(?:짜리|간|으로)?|seconds?\b|secs?\b|s\b|minutes?\b|mins?\b)/i;
const frameRate = /(\d+(?:\.\d+)?)\s*fps\b/i;

// An explicit caption can mention an aspect ratio, time or style as part of its text.
function readBrief(prompt) {
  const marker = /(?:화면\s*문구|문구|자막|카피|on-screen text|\bcopy|\bcaption)\s*[:：]/i.exec(prompt);
  if (marker) return {instructions: prompt.slice(0, marker.index), copy: prompt.slice(marker.index + marker[0].length)};
  const quotes = [...prompt.matchAll(/“([^”]+)”|"([^"]+)"|‘([^’]+)’|(?<!\p{L})'([^'\n]+)'(?!\p{L})/gu)];
  if (quotes.length) {
    const instructions = quotes.reduce((remaining, quote) => remaining.replace(quote[0], ' '), prompt);
    if (!instructions.trim() || /(?:문구|자막|메시지|카피|라는\s*문장|\b(?:text|caption|title|words|copy)\b|^\s*turn\s+into\b)/i.test(instructions)) {
      return {instructions, copy: quotes.map(quote => quote.slice(1).find(Boolean)).join('\n')};
    }
  }
  return {instructions: prompt};
}

// Without a "문구:" marker the brief is also the on-screen text, so numbers that state a fact
// ("10초 만에", "5분 거리", "1:1 상담") must stay in it.
// ponytail: word lists, extend them when a brief is misread. `make` prints what it understood.
const videoWords = /(?:동영상|영상|비디오|티저|트레일러|숏폼|클립|하이라이트|광고|분량|길이)(?:을|를|의)?|(?:[a-z]+\s+){0,2}(?:videos?|films?|teasers?|trailers?|clips?|ads?|promos?|demos?|commercials?|long)\b/i;
const directionTerms = [formats.landscape, formats.portrait, /정사각형|\bsquare\b/i, ...Object.values(styles), shortVideo, frameRate, videoWords]
  .map(rule => term(rule, '').source).join('|');
const beforeTerm = new RegExp(`^(?:의)?[\\s,-]*(?:${directionTerms})`, 'i');
const afterTerm = new RegExp(`(?:${directionTerms})[\\s,]*$`, 'i');
const clauseStart = /(?:^|[,.!?。:：\n()[\]/|])\s*$/, clauseEnd = /^\s*(?:$|[,.!?。:：\n()[\]/|])/;
const factAfter = /^(?:의|이?면|만)(?![가-힣])|^\s*(?:만에|마다|완성|(?:후|뒤|전)(?:에|의|부터|까지)?(?![가-힣]))|^[\s-]*(?:away|from|later|ago|a\s+day|per\s+day)\b/i;
// A noun makes only minutes a fact: "5분 거리" is one, "15초 배송 서비스 소개" and "1분 요리 영상" ask for a video.
const minuteFactAfter = new RegExp(`${/^\s*(?:거리|상담|무료|요리|카레|레시피|조리|명상|운동|스트레칭|대기|진료|체험|배송|충전|코스|산책|도보|투어|독서|수업|루틴|낮잠|휴식)(?:에|의|은|는|이|가|을|를)?(?![가-힣])/.source}(?!\\s*(?:${videoWords.source}))|${
  /^[\s-]*(?:walk|drive|ride|workout|meditation|recipe|meal|read|wait|delivery)\b/.source}(?!\\s*(?:${videoWords.source}))`, 'i');
// "30초 이내 홍보 영상" limits the video, "10초 안에 끝내는 정리법" does not.
const limit = /^간|^\s*(?:안에|내에|이내|동안)(?!\s*(?:$|[,.!?。\n]|로(?![가-힣])))/;
const factBefore = /(?:도보|걸어서|차로|하루|매일|단)\s*$|\b(?:in|within|after|every|for|under|only|just)\s*$/i;
const videoBefore = new RegExp(`(?:${videoWords.source})\\s+(?:in|within|for|under|only|just)\\s*$`, 'i');
const ratioFactAfter = /^\s*(?:상담|문의|맞춤|코칭|레슨|과외|PT|피티|수업|관리|케어|매칭|대화|채팅|미팅|면담|지도|컨설팅|교육|클래스|멘토링|coaching|lessons?|sessions?|consult|support|chat|training|meetings?|tutoring|mentoring|class)/i;

function findDuration(text, literalCopy) {
  const matches = [...text.matchAll(new RegExp(`(?<minutes>\\d+)\\s*분\\s*(?<rest>\\d+)\\s*초(?:짜리|간|로)?|${duration.source}`, 'gi'))].map(match => {
    const {minutes: wholeMinutes, rest} = match.groups;
    const value = Number(match[3]), unit = match[4] ?? '';
    // Leave "간" outside the match so "30초간 흔들어" reads as a fact.
    const words = match[0].replace(/간$/, '');
    return {before: text.slice(0, match.index), after: text.slice(match.index + words.length), marked: /(?:짜리|로)$/.test(words), minutes: /^(?:분|min)/i.test(unit),
      seconds: wholeMinutes ? Number(wholeMinutes) * 60 + Number(rest) : value * (/^(?:분|min)/i.test(unit) ? 60 : 1)};
  });
  if (literalCopy) return matches[0];
  const isFact = ({before, after, minutes}) => factAfter.test(after) || (minutes && minuteFactAfter.test(after)) || factBefore.test(before) ||
    (limit.test(after) && !videoWords.test(after.split(/[,.!?。\n]/)[0]));
  const described = ({marked, before, after}) => marked || videoBefore.test(before) || beforeTerm.test(after.replace(/^간/, '')) || afterTerm.test(before) ||
    (clauseStart.test(before) && clauseEnd.test(after));
  return matches.find(match => described(match) && !/^\s*만에/.test(match.after)) ?? matches.find(match => !isFact(match));
}

// Hide a factual 1:1 from the format rules. The placeholder is a private-use character.
const ratioFact = '\uE000';
const hideRatioFacts = text => text.replace(/(?<![\d:])1\s*:\s*1(?![\d:])/g, (ratio, index) =>
  ratioFactAfter.test(text.slice(index + ratio.length)) ? ratioFact : ratio);

function removeDirections(instructions, match) {
  let text = instructions;
  if (match) {
    text = `${match.before.replace(/(?:영상\s*)?(?:길이|분량)(?:는|은)?\s*$|\b(?:in|within|for|under|only|just)\s*$/i, '')} ${match.after.replace(/^간|^\s*(?:정도|내외|이내|안팎)(?:의|로)?(?![가-힣])|^\s*(?:안에|내에|동안)(?=\s*(?:$|[,.!?。\n]))/, '')}`
      .replace(/\(\s*\)|\[\s*\]/g, ' ');
  }
  text = text.replace(frameRate, ' ');
  for (const rule of [...Object.values(formats), ...Object.values(styles), shortVideo]) {
    text = text.replace(term(rule, 'gi'), ' ');
  }
  return text;
}

function cleanRequest(sentence) {
  const text = sentence
    .replace(/^.*?(?:만들어\s*(?:주세요|줘요?)|부탁(?:해요?)?)\s*[,.:：]?\s*(?:메시지는|주제는)\s+/, '')
    .replace(/^\s*(?:please\s+)?(?:make|create|generate|produce)\s+(?:(?:me\s+)?an?\s+)?/i, '')
    .replace(/^\s*(?:(?:an?|short)\s+)*(?:video|film|teaser|trailer|clip)\b\s*/i, '')
    .replace(/^\s*(?:with\s+\w+\s+scenes\s+)?(?:about|of|for|on|showing)\s+/i, '')
    .replace(/^\s*(?:주제는|메시지는|영상으로|티저로|(?:영상|티저|트레일러)\s*[:：])\s*/, '')
    .replace(/(?:\s*(?:하나|좀))?\s*(?:만들어\s*(?:주세요|줘요?|봐)|만들기|제작해\s*(?:주세요|줘요?)|부탁(?:해요?)?|해\s*줘요?)\s*[.!?。]*\s*$/i, '')
    .replace(/(?:짧은\s*)?(?:동영상|영상|비디오|티저|트레일러|숏폼)(?:을|를|으로|로)?\s*[,.:：!-]?\s*$/i, '')
    .replace(/(?:[을를]\s*)?(?:담은|알리는|소개하는|소개해|홍보하는|주제로|보여주는)\s*$/i, '')
    .replace(/(?:이야|야)\s*[.!?。]?\s*$/, match => /주제는/.test(sentence) ? '' : match);
  return text.replace(/(?:[,，:：]\s*)+(?=[.!?。]\s*$)/g, '').replace(/^[\s,:：]+|[\s,:：]+$/g, '');
}

function sceneTitles(text, literal) {
  const titles = [];
  for (const line of text.split(/\r?\n|\s*→\s*|(?<=[.!?。！？])\s+(?=\S)/u)) {
    const sentence = (literal ? line : cleanRequest(line.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/, '')))
      .trim().replace(/\s+/g, ' ');
    if (!sentence || !/[\p{L}\p{N}\p{S}]/u.test(sentence)) continue;
    let title = '';
    for (const word of sentence.split(' ')) {
      if ([...word].length > 96) throw new Error('A word exceeds 96 characters. Add a space or line break.');
      if (title && [...title].length + [...word].length + 1 > 96) {
        titles.push(title);
        title = '';
      }
      title = title ? `${title} ${word}` : word;
    }
    titles.push(title);
  }
  return titles;
}

export const readingWeight = title => title ? Math.max(0.8, readingSeconds(title) + 0.35) : 1;

// Allocate integer frames proportionally to positive weights while guaranteeing >= 1 frame per scene
// and exact preservation of totalFrames.
export function allocateWeightedFrames(totalFrames, weights) {
  const count = weights.length;
  const remaining = totalFrames - count;
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const marks = [0];
  let cumulative = 0;
  for (let i = 0; i < count - 1; i++) {
    cumulative += weights[i];
    marks.push(Math.round(remaining * cumulative / totalWeight));
  }
  marks.push(remaining);
  return weights.map((_, i) => 1 + (marks[i + 1] - marks[i]));
}

export function planBrief(prompt, options = {}, defaults = {}) {
  if (typeof prompt !== 'string' || (!prompt.trim() && !defaults.mediaOnly)) throw new Error('Enter a topic or on-screen copy.');
  const pacing = options.pacing ?? defaults.pacing ?? 'even';
  if (!['even', 'reading'].includes(pacing)) throw new Error('pacing must be even or reading');
  const brief = readBrief(prompt.trim()), {copy} = brief;
  const instructions = copy === undefined ? hideRatioFacts(brief.instructions) : brief.instructions;
  const match = findDuration(instructions, copy !== undefined);
  const titles = sceneTitles(copy ?? removeDirections(instructions, match).replaceAll(ratioFact, '1:1'), copy !== undefined);
  if (!titles.length && defaults.mediaOnly) titles.push(undefined);
  if (!titles.length) throw new Error('Add a subject or write the on-screen text after "문구:" or "copy:".');
  const format = choice('format', options.format, formats, instructions, term(shortVideo, 'i').test(instructions) ? 'portrait' : (defaults.format ?? 'landscape'));
  const style = choice('style', options.style, styles, instructions, defaults.style ?? 'cinema');
  const fps = Number(options.fps ?? frameRate.exec(instructions)?.[1] ?? 30);
  if (![25, 30].includes(fps)) throw new Error('fps must be 25 or 30');
  const readingWeights = titles.map(readingWeight);
  const evenDefault = titles.length === 1 ? (defaults.seconds ?? 4) : Math.min(300, Math.max(defaults.seconds ?? 0, titles.length * 4));
  const defaultSeconds = pacing === 'reading'
    ? Math.min(300, Math.max(evenDefault, Math.ceil(readingWeights.reduce((sum, weight) => sum + weight, 0))))
    : evenDefault;
  const inferred = match?.seconds ?? defaultSeconds;
  const seconds = Number(options.seconds ?? inferred);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 300) throw new Error('seconds must be between 1 and 300');
  const frames = Math.round(seconds * fps);
  if (titles.length > frames) throw new Error('Too many scenes for this duration.');
  const boundary = index => Math.round(frames * index / titles.length);
  const counts = pacing === 'reading'
    ? allocateWeightedFrames(frames, readingWeights)
    : titles.map((_, i) => boundary(i + 1) - boundary(i));
  return {format, style, fps, scenes: titles.map((title, i) => ({...(title && {title}), frames: counts[i]}))};
}
