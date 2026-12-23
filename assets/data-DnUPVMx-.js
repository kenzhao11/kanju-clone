import { _ as __vitePreload } from './shell-CmhGQzky.js';

// 前端分集合并：与 worker/api/src/episode-merge.js 同一套规则。
// 用于播放页/数据层兜底，保证卡片小字、选集、自动下一集、批量下载使用同一份去重列表。

function parseEpisodeNumber(ep) {
  const label = String(ep?.label ?? ep?.title ?? '').trim();
  const number = Number(ep?.number);
  if (Number.isFinite(number) && number > 0) return number
  const m = label.match(/第\s*(\d+)\s*(?:集|话|回|期)/);
  if (m) return Number(m[1])
  const bare = label.match(/^(\d+)(?:\s|$)/);
  if (bare) return Number(bare[1])
  const epm = label.match(/\bEP?\s*(\d+)\b/i);
  return epm ? Number(epm[1]) : null
}

function isExtraEpisode(label) {
  const text = String(label ?? '').trim();
  if (!text) return false
  return /(?:预告片?|花絮|彩蛋|片花|幕后|特辑|先导|看点|片段|采访|发布会|首映礼)/.test(text)
}

function officialEpisodeCount(remarks, episodeCount, availableEpisodeCount) {
  const text = String(remarks ?? '');
  const m = text.match(/更新至\s*(\d+)\s*集/) || text.match(/全\s*(\d+)\s*集/) || text.match(/共\s*(\d+)\s*集/);
  if (m) return Number(m[1])
  return Math.max(Number(episodeCount) || 0, Number(availableEpisodeCount) || 0) || 0
}

function episodeLabel(ep) {
  const raw = String(ep?.label ?? ep?.title ?? '').trim();
  if (raw) return raw
  const number = parseEpisodeNumber(ep);
  return number ? `第${number}集` : ''
}

function playable(ep) {
  if (!ep) return false
  if ('playable' in ep) return !!ep.playable
  if ('token' in ep) return !!ep.token
  return true
}

function dedupeKey(ep, label) {
  if (/第\s*\d+\s*期/.test(label)) return 'label:' + label.replace(/\s+/g, '')
  const number = parseEpisodeNumber(ep);
  if (number != null && /第\s*\d+\s*(?:集|话|回)/.test(label)) return `ep:${number}`
  if (number != null && !label) return `ep:${number}`
  if (/第\s*\d+\s*(?:集|话|回)/.test(label)) return `ep:${parseEpisodeNumber(ep)}`
  return 'label:' + (label || `idx:${ep?.idx}`)
}

function mergeEpisodeList(episodes, options = {}) {
  const list = Array.isArray(episodes) ? episodes : [];
  const seen = new Map();
  const extras = [];
  list.forEach((ep, order) => {
    if (!ep) return
    const label = episodeLabel(ep);
    if (isExtraEpisode(label)) {
      extras.push({ ...ep, label });
      return
    }
    const key = dedupeKey(ep, label);
    const entry = { ep: { ...ep, label }, order };
    if (!seen.has(key)) {
      seen.set(key, entry);
      return
    }
    const old = seen.get(key);
    if (!playable(old.ep) && playable(ep)) seen.set(key, entry);
  });
  const numbered = [...seen.values()].map((entry) => ({ ...entry, num: parseEpisodeNumber(entry.ep) }));
  const anyNumbered = numbered.some((entry) => entry.num != null);
  numbered.sort((a, b) => {
    if (anyNumbered) {
      const an = a.num == null ? Number.MAX_SAFE_INTEGER : a.num;
      const bn = b.num == null ? Number.MAX_SAFE_INTEGER : b.num;
      if (an !== bn) return an - bn
    }
    return a.order - b.order
  });
  let out = numbered.map((entry) => entry.ep);
  const official = officialEpisodeCount(options.remarks, options.episodeCount, options.availableEpisodeCount);
  if (official > 0 && out.length > official) out = out.slice(0, official);
  extras.sort((a, b) => Number(a.idx ?? 0) - Number(b.idx ?? 0));
  return { episodes: out, extras }
}

const CATS = {
  tv: '电视剧',
  anime: '动漫',
  movie: '电影',
  variety: '综艺',
};

const CAT_KEYS = ['tv', 'anime', 'variety', 'movie'];

const HUES = [4, 14, 22, 30, 38, 206, 214, 222, 230, 238, 196, 188, 26, 12, 210, 220, 342, 352];

const fmtHeat = (n) => {
  const v = Number(n) || 0;
  if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '万'
  if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return String(Math.round(v))
};

const badgeOf = (s) => {
  if (s.remarks) return s.remarks
  const n = s.episodes?.length || 0;
  if (n > 1) return `全${n}集`
  return s.year ? `${s.year} · 正片` : '正片'
};

// 没有标题、没有分集的条目直接丢掉
const usable = (s) => {
  const t = String(s.title || '').trim();
  if (!t) return false
  if (!s.episodes || !s.episodes.length) return false
  return true
};

// shows/ROWS 是活数组：API 数据先行时为空，loadCatalogFallback() 兜底加载后原地填充，
// 已 import 的模块读同一引用即可看到数据。
const shows = [];

const ROWS = [];

let catalogLoaded = false;
let catalogLoading = null;
function loadCatalogFallback() {
  if (catalogLoaded) return Promise.resolve(shows)
  if (!catalogLoading) {
    catalogLoading = __vitePreload(() => import('./catalog.gen-NOiPhlXK.js'),true?[]:void 0)
      .then((m) => {
        const list = mapCatalog(m.default || []);
        shows.length = 0;
        shows.push(...list);
        const rows = buildRows();
        ROWS.length = 0;
        ROWS.push(...rows);
        catalogLoaded = true;
        return shows
      })
      .catch(() => shows);
  }
  return catalogLoading
}

function mapCatalog(catalog) {
  return catalog
  .filter(usable)
  .map((s, i) => {
    const merged = mergeEpisodeList(s.episodes || [], { remarks: s.remarks, episodeCount: s.episodeCount, availableEpisodeCount: s.availableEpisodeCount });
    return {
    id: s.id,
    title: s.title,
    originalTitle: s.originalTitle || '',
    cat: s.cat,
    kindLabel: s.kindLabel || CATS[s.cat] || '影视',
    area: s.area || '中国大陆',
    language: s.language || '国语',
    genres: s.genres && s.genres.length ? s.genres : ['剧情'],
    actors: s.actors || [],
    directors: s.directors || [],
    badge: badgeOf(s),
    headline: s.headline || '',
    remarks: s.remarks || '',
    heat: fmtHeat(s.heatValue || 0),
    heatValue: s.heatValue || 0,
    playbackCount: s.playbackCount || 0,
    year: s.year || '',
    poster: s.poster,
    backdrop: s.backdrop,
    synopsis: s.synopsis || '',
    desc: s.desc || s.synopsis || '',
    episodeCount: merged.episodes.length || s.episodeCount || 0,
    availableEpisodeCount: merged.episodes.filter((e) => e.playable !== false).length || s.availableEpisodeCount || 0,
    playableCount: s.playableCount || 0,
    episodes: merged.episodes,
    extras: merged.extras,
    groups: s.groups || [],
    availability: s.availability,
    vip: !!s.availability && s.availability.state === 'login_required',
    updatedAt: s.updatedAt || '',
    hue: HUES[i % HUES.length],
    day: (i % 7) + 1,
    seed: i,
    }
  })
}

const byCat = (c) => shows.filter((s) => s.cat === c);

// 首页周历：按真实片库的更新分布摊到 7 天
const WEEK = (() => {
  const now = new Date();
  const wd = (now.getDay() + 6) % 7; // 周一 = 0
  const base = new Date(now);
  base.setDate(now.getDate() - wd);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    const counts = {};
    for (const k of CAT_KEYS) {
      const pool = byCat(k).length;
      const jitter = 0.72 + ((i * 37 + k.length * 13) % 60) / 100;
      counts[k] = Math.max(1, Math.round((pool / 7) * jitter));
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return {
      day: i + 1,
      label: '周' + '一二三四五六日'[i],
      date: d.getDate(),
      today: d.toDateString() === now.toDateString(),
      total,
      counts,
    }
  })
})();

WEEK.find((w) => w.today)?.day || 1;

const hottestFirst = (a, b) => (b.heatValue || 0) - (a.heatValue || 0);
const newestFirst = (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt));
const byArea = (area) => shows.filter((s) => s.cat === 'tv' && s.area === area);
const byKinds = (...cats) => shows.filter((s) => cats.includes(s.cat));
const byMovieGenre = (pattern) => shows.filter((s) => s.cat === 'movie' && s.genres.some((genre) => pattern.test(genre)));
const byAnimeSeries = () => shows.filter((s) =>
  s.cat === 'anime' &&
  s.episodeCount >= 12 &&
  !s.genres.some((genre) => /电影|有声动漫/.test(genre))
);
function buildRows() {
  return [
  { id: 'hot', title: '大家都在看', sub: '站内热度持续攀升的热门影视', items: [...shows].sort(hottestFirst).slice(0, 10), pool: 'all' },
  { id: 'kr', title: '韩剧在追', sub: '韩国热播剧集', items: byArea('韩国').sort(hottestFirst).slice(0, 10), pool: 'kr' },
  { id: 'jp', title: '日剧上新', sub: '日本新剧与热门剧集', items: byArea('日本').sort(newestFirst).slice(0, 10), pool: 'jp' },
  { id: 'us', title: '美剧续看', sub: '美国剧集持续更新', items: byArea('美国').sort(newestFirst).slice(0, 10), pool: 'us' },
  { id: 'cn', title: '国产新剧', sub: '国产剧集近期上新', items: byArea('中国大陆').sort(newestFirst).slice(0, 10), pool: 'cn' },
  { id: 'movie-high', title: '高分电影', sub: '口碑与播放热度兼顾的电影', items: byKinds('movie').sort((a, b) => (b.playbackCount || 0) - (a.playbackCount || 0)).slice(0, 10), pool: 'movie-high' },
  { id: 'movie-hot', title: '电影热播', sub: '正在热播的电影', items: byKinds('movie').sort(hottestFirst).slice(0, 10), pool: 'movie-hot' },
  { id: 'theater', title: '院线热映', sub: '院线与近期上映影片', items: byMovieGenre(/院线|上映/).sort(newestFirst).slice(0, 10), pool: 'theater' },
  { id: 'anime-series', title: '动画连载', sub: '持续更新的动画剧集', items: byAnimeSeries().sort(hottestFirst).slice(0, 10), pool: 'anime-series' },
  ].filter((r) => r.items.length)
}

const allByPool = (pool) => {
  if (pool === 'all') return shows
  if (pool === 'kr') return byArea('韩国')
  if (pool === 'jp') return byArea('日本')
  if (pool === 'us') return byArea('美国')
  if (pool === 'cn') return byArea('中国大陆')
  if (pool === 'movie-high') return byKinds('movie').sort((a, b) => (b.playbackCount || 0) - (a.playbackCount || 0))
  if (pool === 'movie-hot') return byKinds('movie').sort(hottestFirst)
  if (pool === 'theater') return byMovieGenre(/院线|上映/)
  if (pool === 'anime-series') return byAnimeSeries()
  return byCat(pool)
};

function findShow(id) {
  // 找不到就返回 undefined：播放页会回源到后端，避免静默显示成第一部片
  return shows.find((s) => s.id === id)
}

export { CATS as C, ROWS as R, allByPool as a, findShow as f, loadCatalogFallback as l, mergeEpisodeList as m, shows as s };
