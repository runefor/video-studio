import { Agent, get } from "node:https";
import { Readable } from "node:stream";

const collection = "KhronosGroup/glTF-Sample-Assets";
const models = `https://raw.githubusercontent.com/${collection}/main/Models/`;
const limit = 5;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const pinDomain = /^(?:(?:www|[a-z]{2})\.)?pinterest\.(?:com|ca|de|at|ch|fr|es|it|pt|jp|se|dk|ie|nz|cl|ph|co\.(?:uk|kr|nz)|com\.(?:au|mx|br))$/i;

function urlFor(base, query) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.href;
}

function webURL(value) {
  if (typeof value !== "string") return;
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.port) return url;
}

function pinItem(value) {
  const url = webURL(value);
  if (url && pinDomain.test(url.hostname)) {
    const id = /^\/pin\/(?:[^/]+--)?(\d{1,32})\/?$/.exec(url.pathname)?.[1];
    if (id) return {title: `Pinterest Pin ${id}`, url: `https://www.pinterest.com/pin/${id}/`, source: "Pinterest", kind: "저장한 핀"};
  }
  if (url?.hostname === "pin.it" && /^\/[\da-z]+\/?$/i.test(url.pathname)) {
    return {title: "Pinterest Pin", url: `https://pin.it${url.pathname.replace(/\/$/, "")}`, source: "Pinterest", kind: "저장한 핀"};
  }
  throw new Error("Pinterest 핀 주소를 입력하세요 (pinterest.com/pin/… 또는 pin.it/…).");
}

function plain(value) {
  if (typeof value !== "string") return "";
  return value.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, entity => ({
    "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " ",
  })[entity]).replace(/<[^>]*>|[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
}

// Node's HTTPS agent can follow the user's proxy without changing global fetch
// or global TLS settings. Explicitly injected fetch implementations stay isolated.
function proxyFetch(url, {headers, signal}) {
  return new Promise((resolve, reject) => {
    const agent = new Agent({proxyEnv: process.env});
    get(url, {agent, headers, signal}, response => {
      const empty = [204, 205, 304].includes(response.statusCode);
      if (empty) response.resume();
      resolve(new globalThis.Response(empty ? null : Readable.toWeb(response), {status: response.statusCode}));
    }).on("error", reject);
  });
}

function openverseItems(data) {
  return data.results.filter(row => uuid.test(row.id) && plain(row.title)).slice(0, limit).map(row => {
    const thumb = webURL(row.thumbnail);
    const thumbnail = thumb?.origin === "https://api.openverse.org" && thumb.pathname === `/v1/images/${row.id}/thumb/` ? thumb.origin + thumb.pathname : undefined;
    return {title: plain(row.title), url: `https://openverse.org/image/${row.id}`, source: "Openverse", kind: "이미지",
      artist: plain(row.creator) || undefined, license: [plain(row.license), plain(row.license_version)].filter(Boolean).join(" ") || undefined, thumbnail};
  });
}

function showcaseItems(data, query) {
  const subject = query.toLowerCase();
  const terms = subject.split(/[^\p{L}\p{N}]+/u).filter(term => term.length > 2);
  const synonyms = [
    [/제품|product/, ["watch", "shoe", "sunglasses"]], [/커피|coffee|도자기|ceramic/, ["teacup"]],
    [/조명|lighting/, ["lamp", "candle"]], [/자동차|automotive/, ["car"]],
    [/가구|interior/, ["chair", "sofa"]], [/유리|glass/, ["glass"]], [/패션|fashion/, ["shoe", "cloth", "silk"]],
  ];
  for (const [pattern, words] of synonyms) if (pattern.test(subject)) terms.push(...words);
  return data.filter(model => model.tags?.includes("showcase") && /^[\da-z_-]+$/i.test(model.name) &&
    plain(model.label) && terms.some(word => model.label.toLowerCase().includes(word))).slice(0, limit).map(model => {
    const shot = /^screenshot\/[\w.-]+\.(?:png|gif|jpe?g|webp)$/i.test(model.screenshot) ? models + model.name + "/" + model.screenshot : undefined;
    return {title: plain(model.label), url: `https://github.com/${collection}/tree/main/Models/${model.name}`,
      source: "Khronos glTF Sample Assets", kind: "3D 조명·재질", thumbnail: shot};
  });
}

function boardItems(data) {
  return data.items.filter(pin => typeof pin.id === "string" && /^\d{1,32}$/.test(pin.id)).slice(0, limit).map(pin => {
    const entry = pinItem(`https://www.pinterest.com/pin/${pin.id}/`);
    const preview = Object.values(pin.media?.images ?? {}).map(image => webURL(image?.url))
      .find(url => url?.origin === "https://i.pinimg.com");
    return {...entry, kind: "보드 핀", title: plain(pin.title) || entry.title, thumbnail: preview?.href};
  });
}

export async function findReferences(query, {pins = [], board, offline = false, fetchImpl = globalThis.fetch} = {}) {
  if (typeof query !== "string" || query.trim().length > 160) throw new Error("검색에는 160자 이하의 공개 키워드를 사용하세요.");
  if (!Array.isArray(pins) || pins.length > 20) throw new Error("핀 링크는 한 번에 20개까지 사용할 수 있습니다.");
  if (board !== undefined && (typeof board !== "string" || !/^\d{1,32}$/.test(board))) throw new Error("Pinterest 보드 ID는 숫자입니다.");
  query = query.trim();
  const searches = [
    {title: "Pinterest", url: urlFor("https://www.pinterest.com/search/pins/", {q: query})},
    {title: "Openverse", url: urlFor("https://openverse.org/search/image", {q: query})},
  ];
  const items = pins.map(pinItem);
  const notes = [];
  const token = process.env.PINTEREST_ACCESS_TOKEN;
  const fetcher = fetchImpl === globalThis.fetch && (process.env.HTTPS_PROXY || process.env.https_proxy) ? proxyFetch : fetchImpl;
  async function load(source, url, convert, auth = {}) {
    try {
      const response = await fetcher(url, {headers: {Accept: "application/json", ...auth}, redirect: "error", signal: globalThis.AbortSignal.timeout(5000)});
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error();
      }
      return {items: convert(await response.json())};
    } catch {
      return {items: [], note: `${source} 검색에 연결할 수 없습니다. 사이트에서 직접 검색할 수 있습니다.`};
    }
  }
  const jobs = [];
  if (offline) notes.push("오프라인 모드입니다. 저장한 핀과 직접 검색 링크를 표시합니다.");
  else {
    if (query) {
      jobs.push(load("Openverse", urlFor("https://api.openverse.org/v1/images/", {q: query, page_size: limit}), openverseItems));
      jobs.push(load("Khronos", models + "model-index.json", rows => showcaseItems(rows, query)));
    }
    if (board && token) jobs.push(load("Pinterest", `https://api.pinterest.com/v5/boards/${board}/pins?page_size=${limit}`, boardItems, {Authorization: `Bearer ${token}`}));
    else if (board) notes.push("Pinterest 보드를 읽으려면 PINTEREST_ACCESS_TOKEN을 설정하세요.");
    for (const result of await Promise.all(jobs)) {
      items.push(...result.items);
      if (result.note) notes.push(result.note);
    }
  }
  return {items: [...new Map(items.map(item => [item.url, item])).values()], searches, notes};
}
