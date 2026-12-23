import './styles-Cnou2WYk.js';
import { getSaved, setSaved, upsertDownloadRecord } from './download-store-DqzyPAHp.js';
import { u, m as authReady, n as fetchShowProgress, e as posterSrc, i as icon, h as posterCard, a as initTheme, s as shell, o as pageHead, b as bindShell, c as showToast, p as proxyReady, r as resolvePlay, q as reportPlaybackResult, t as saveProgress, v as flushSavedProgress, w as proxyShowFresh, x as sendDanmaku, y as fetchLines, z as fetchDanmaku, _ as __vitePreload, d as proxyShow, A as hboTopbar, B as isNativeHost } from './shell-CmhGQzky.js';
import { f as findShow, l as loadCatalogFallback, m as mergeEpisodeList, s as shows } from './data-DnUPVMx-.js';
import { a as recordWatchedShow } from './watch-history-CwwdmeHD.js';
import { b as detectDownloadHost, i as isUsableMediaUrl, e as episodeDownloadName, f as isDownloadableEpisode, p as pickDownloadDirectory, E as EpisodeDownloadQueue, d as downloadEpisode, c as createDirectorySinkFactory, a as createSegmentLimiter } from './episode-download-NRNAKsKd.js';
import { F as FILL_MODES, g as getSetting, c as clampRate, s as setSetting, o as openSettings, S as SPEED_OPTIONS, a as speedLabel, b as onSettingChange } from './settings-panel-B55P0rVi.js';

// 离线播放入口桥：只给「我的下载」打开的全屏播放页提供本地 blob 源。
// 不修改 player.js 的播放 / 选线 / 进度逻辑；只拦截本页的片源接口。

const params = new URLSearchParams(location.search);
const localMode = params.get('local') === '1';

if (localMode) {
  const fileName = params.get('file') || '';
  const title = params.get('title') || '本地影片';
  const label = params.get('label') || '正片';
  const poster = params.get('poster') || '';
  const epIdx = Number(params.get('ep') || 0);
  const showId = params.get('id') || `local:${fileName}`;

  let blobUrl = '';
  let blobPromise = null;

  const json = (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  const abortError = () => new DOMException('Aborted', 'AbortError');

  async function findLocalFile(dir, name, depth = 0) {
    if (!dir?.entries) return null
    for await (const [entryName, handle] of dir.entries()) {
      if (handle.kind === 'file' && entryName === name) return handle.getFile()
      if (handle.kind === 'directory' && depth < 2) {
        const found = await findLocalFile(handle, name, depth + 1);
        if (found) return found
      }
    }
    return null
  }

  async function getBlobUrl() {
    if (blobUrl) return blobUrl
    if (!blobPromise) {
      blobPromise = (async () => {
        const dir = await getSaved('directory');
        if (!dir) throw new Error('download_dir_unavailable')
        const file = await findLocalFile(dir, fileName);
        if (!file) throw new Error('local_file_not_found')
        blobUrl = URL.createObjectURL(file);
        return blobUrl
      })();
    }
    return blobPromise
  }

  function showPayload() {
    return {
      id: showId,
      title,
      kind: 'series',
      year: '',
      area: '',
      language: '',
      genres: [],
      actors: [],
      directors: [],
      remarks: '离线播放',
      synopsis: '本地已下载影片',
      poster,
      backdrop: '',
      heatValue: 0,
      episodeCount: 1,
      availableEpisodeCount: 1,
      defaultEpisode: { matched: true, idx: epIdx },
      episodes: [{ idx: epIdx, number: epIdx + 1, label, url: '', quality: '', line: '' }],
    }
  }

  // 与在线一致：详情页首次播放仍需用户点一下播放（遵守页面里的详情守卫），
  // 但不让守卫把本地 /api/play 请求转去网络。
  function waitForGuard(signal) {
    const guard = window.__hboDetailGuard;
    if (!guard || !guard.enabled || guard.allow) return Promise.resolve()
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError())
      const onAbort = () => {
        clearInterval(timer);
        reject(abortError());
      };
      const timer = setInterval(() => {
        if (!guard.allow) return
        clearInterval(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, 30);
      signal?.addEventListener('abort', onAbort, { once: true });
    })
  }

  async function localPlayResponse(signal) {
    await waitForGuard(signal);
    try {
      const url = await getBlobUrl();
      return json({
        url,
        kind: 'mp4',
        provider: 'local',
        line: '本地文件',
        quality: 0,
        options: [],
        optionsPartial: false,
        skip: null,
      })
    } catch (error) {
      return json({ error: 'local_unavailable', detail: error?.message || '', retryable: false })
    }
  }

  // 断网时剧照/海报加载失败：移除破图，让深色缩略图占位保留。
  document.addEventListener('error', (event) => {
    if (event.target instanceof HTMLImageElement && event.target.closest('.ep-thumb')) event.target.remove();
  }, true);

  const nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const raw = typeof input === 'string' ? input : (input?.url || '');
    let path = '';
    try { path = new URL(raw, location.href).pathname; } catch {}
    const method = String(init?.method || input?.method || 'GET').toUpperCase();

    if (path === '/api/health') return Promise.resolve(json({ ok: true }))
    if (path === '/api/show' && method === 'GET') return Promise.resolve(json(showPayload()))
    if (path === '/api/play' && method === 'GET') return localPlayResponse(init?.signal || input?.signal)
    if (path === '/api/lines') return Promise.resolve(json({ options: [] }))
    if (path === '/api/danmaku') return Promise.resolve(json({ items: [] }))
    if (path === '/api/playback-result') return Promise.resolve(json({ ok: true }))
    if (path === '/api/auth/me') return Promise.resolve(json({ error: 'offline' }, 401))
    if (path === '/api/user/progress' || path === '/api/user/progress/bulk') return Promise.resolve(json({ error: 'offline' }, 401))
    return nativeFetch(input, init)
  };
}

// Safe CSS background helper: only allow http(s) and raster/svg data image URLs,
// and apply them through CSSOM instead of interpolating into HTML style attributes.
function safeBackdropUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return ''
  if (/^data:image\//i.test(raw)) return raw
  try {
    const base = typeof location !== 'undefined' && location?.href ? location.href : 'https://localhost/';
    const parsed = new URL(raw, base);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href
  } catch {
    /* invalid URL */
  }
  return ''
}

function backdropCss(value) {
  const safe = safeBackdropUrl(value);
  if (!safe) return ''
  const quoted = safe.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `);
  return `url("${quoted}")`
}

function setBackdrop(el, value) {
  if (!el) return false
  const css = backdropCss(value);
  if (!css) {
    el.style.removeProperty('background-image');
    return false
  }
  el.style.backgroundImage = css;
  return true
}

function createPictureClickHandlers({ singleClick, doubleClick, delay = 240 }) {
  let timer = null;

  return {
    click() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        singleClick();
      }, delay);
    },
    doubleClick() {
      clearTimeout(timer);
      timer = null;
      doubleClick();
    },
    cancel() {
      clearTimeout(timer);
      timer = null;
    },
  }
}

function didTouchMove(start, end, threshold = 10) {
  if (!start || !end) return false
  return Math.hypot(end.x - start.x, end.y - start.y) > threshold
}

// 线路标识：provider|label。同一 provider 会有多个语言版本
// （如 1080P-官方Z 与 1080P-官方Z · 粤语），只看 provider 会把它们当成同一条线路。
function lineKeyOfOption(option) {
  if (option?.key) return option.key
  return `${option?.provider || ''}|${option?.label ?? ''}`
}

// 合并两次线路探测结果：按 provider|label 区分，粤语版本不会被普通话覆盖。
// 新的「状态未知」不覆盖已有的明确状态（如已判定的 dup/dead）。
function mergeLineOptionsList(existing, incoming) {
  const options = new Map((existing || []).map((option) => [lineKeyOfOption(option), option]));
  for (const option of incoming || []) {
    const key = lineKeyOfOption(option);
    const previous = options.get(key);
    if (previous && option.status === 'unknown' && previous.status !== 'unknown') continue
    options.set(key, { ...previous, ...option });
  }
  return [...options.values()]
}

// 手选线路后，自动换线不得换语言版本：用户点了粤语，粤语播不了就提示，
// 不能悄悄切成同源的普通话。没有手选时返回 true，按原有规则自动换线。
function lineLabelOfKey(key = '') {
  const parts = String(key).split('|');
  return (parts.length > 1 ? parts.slice(1).join('|') : '').trim()
}

function allowsAutoSwitchTo(manualKey, option) {
  if (!String(manualKey || '')) return true
  return lineLabelOfKey(lineKeyOfOption(option)) === lineLabelOfKey(manualKey)
}

// 自动换线候选：排除当前线路、已失败和不可用线路；手选过线路时只保留同一语言版本。
function autoSwitchCandidates(options, { currentKey = '', currentProvider = '', failed = new Set(), manualKey = '' } = {}) {
  const isCurrent = (option) => (currentKey ? lineKeyOfOption(option) === currentKey : option.provider === currentProvider);
  return (options || []).filter((option) => option.provider &&
    !isCurrent(option) &&
    !failed.has(lineKeyOfOption(option)) &&
    !['dead', 'dup', 'member'].includes(option.status) &&
    allowsAutoSwitchTo(manualKey, option))
}

// 手选线路：用户点了哪一条就只认哪一条，包括语言版本。
// 粤语探测失败时应当提示「所选线路不可用」，不能回退到同 provider 的普通话。
function lineRequestOptions(requestedLine = '') {
  return { strict: Boolean(String(requestedLine || '')) }
}

// 起播集：有续播用续播，否则用原站默认集，再否则用列表第一集。
// resumeIdx 为 null 表示没有续播记录——不能把它当成第 0 集。
function pickStartEpisode(episodes, { resumeIdx = null, originDefaultIdx = null } = {}) {
  const list = Array.isArray(episodes) ? episodes : [];
  const findIdx = (value) => {
    if (value == null || value === '') return undefined
    return list.find((episode) => Number(episode.idx) === Number(value))?.idx
  };
  const resumed = findIdx(resumeIdx);
  if (resumed != null) return resumed
  const origin = findIdx(originDefaultIdx);
  if (origin != null) return origin
  return list[0]?.idx ?? 0
}

function rankPlayableLines(options, { preferred = '', failed = new Set(), targetQuality = 1080 } = {}) {
  return [...options]
    .filter((option) => option.provider && !failed.has(option.provider) && !failed.has(lineKeyOfOption(option)))
    .filter((option) => !['dead', 'dup', 'member'].includes(option.status))
    .sort((a, b) => {
      const aRank = Number(a.quality) || 0;
      const bRank = Number(b.quality) || 0;
      if ((aRank === targetQuality) !== (bRank === targetQuality)) return aRank === targetQuality ? -1 : 1
      if (aRank !== bRank) return bRank - aRank
      const aPreferred = a.provider === preferred;
      const bPreferred = b.provider === preferred;
      if (aPreferred !== bPreferred) return aPreferred ? -1 : 1
      const aSuccess = Number(a.successRate);
      const bSuccess = Number(b.successRate);
      if (Number.isFinite(aSuccess) && Number.isFinite(bSuccess) && aSuccess !== bSuccess) return bSuccess - aSuccess
      return 0
    })
}

function shouldHandlePlaybackShortcut({ defaultPrevented, onControl }) {
  return !defaultPrevented && !onControl
}

function nextEpisodeAfter(episodes, current) {
  const numberOf = (episode) => Number(episode.number || String(episode.label || '').match(/^第\s*(\d+)\s*[集期]/)?.[1] || Number(episode.idx) + 1);
  const active = episodes.find((episode) => Number(episode.idx) === Number(current));
  if (!active) return null
  const number = numberOf(active);
  return episodes.reduce((next, episode) => {
    const candidate = numberOf(episode);
    return candidate > number && (!next || candidate < numberOf(next)) ? episode : next
  }, null)
}

function shouldShowNextCue({ duration, currentTime, current, cancelled }) {
  return Number.isFinite(duration) && duration > 0 && duration - currentTime <= 10 && current !== cancelled
}

// 快取起播只带「库里已验证过的线路」，不是这一集的完整线路清单：
// 播放器必须再补拉一次 /api/lines，否则自动换线会以为没有候选、线路菜单也会少项。
function needsFullLineList(result) {
  if (result?.optionsPartial) return true
  return !result?.options?.length
}

// 自动换线的等待策略（2026-11-22 审核 P1-2）。
// 快取起播带回的线路列表只是库内已验证的那几条，不是整集清单。只有「手上一个可用
// 备用线都没有」时才值得有界等待补拉；已经有候选就立刻换线，不能被补拉拖慢。
function autoSwitchPlan({ candidateCount = 0, partial = false, afterRefresh = false } = {}) {
  if (candidateCount > 0) return 'switch'
  if (!partial) return 'give-up'
  if (afterRefresh) return 'give-up'
  return 'await-refresh'
}

// 补拉在等待窗口（8 秒）之后才回来时，播放器可能已经提示过「没有可用线路」。
// 只要还没播起来、也没有另一次换线在跑，就要用补到的列表再试一次，不能提示完就放弃。
function shouldRetrySwitchAfterRefresh({ wanted = true, switching = false, playing = false } = {}) {
  return Boolean(wanted && !switching && !playing)
}

// 换线时手上的清单如果只是「库里已验证的部分清单」，候选全失败后补拉可能带回
// 还没试过的新线路：只要补拉还在跑，就必须登记一次续接，不能因为起初有几条
// 候选就直接判定这一集没有可用线路（2026-11-22 审核 P1-1）。
// afterRefresh 表示这次本身就是续接后的重试，只允许再试一次，避免循环。
function shouldScheduleRefreshRetry({ partial = false, afterRefresh = false } = {}) {
  return Boolean(partial && !afterRefresh)
}

// 「已恢复播放」不能只看 paused/ended：缓冲卡死时 paused=false、currentTime 不动，
// 补拉回来的可用线路会被误判成「已经在播」而错过立即换线（2026-11-22 审核 P1-2）。
// advancing 表示最近确实有进度推进，由播放器按时间窗计算后传入。
function playbackResumed({ paused = true, ended = false, advancing = false } = {}) {
  return !paused && !ended && Boolean(advancing)
}

function sampleStall(previous, { now, position, suspended }) {
  if (suspended) return null
  const since = !previous || Math.abs(position - previous.position) >= 0.05 ? now : previous.since;
  return { since, position: since === now ? position : previous.position, expired: now - since >= 8000 }
}

// HLS 来源选择：Chromium（含安卓 WebView）的 canPlayType 对 HLS 只回 'maybe'，
// 照它走原生会撞上跨域 Range 拒绝之类的硬错误，所以只要有 MSE 就让 hls.js 先试；
// 加载后 Hls.isSupported() 为假时由播放器回落原生。Apple 平台（iOS/iPadOS/macOS Safari）
// 一律保持原生 HLS 的老行为，不进这条路。
function shouldPreferHlsJs({ hasMediaSource = false, hasManagedMediaSource = false, userAgent = '' } = {}) {
  const ua = String(userAgent || '');
  const appleMobile = /iPhone|iPad|iPod/.test(ua);
  const appleDesktopSafari = /Safari\//.test(ua) && !/Chrome|Chromium|Android|CriOS|FxiOS/.test(ua);
  if (appleMobile || appleDesktopSafari) return false
  return !!(hasMediaSource || hasManagedMediaSource)
}

// 高倍速下内容消耗更快：>1.5x 按倍率放大 HLS 预加载目标，≤1.5x 保持原来的 30/600。
const HLS_BASE_BUFFER = Object.freeze({ maxBufferLength: 30, maxMaxBufferLength: 600 });

function hlsBufferConfig(rate, base = HLS_BASE_BUFFER) {
  const numeric = Number(rate) || 1;
  const factor = numeric > 1.5 ? numeric : 1;
  return {
    maxBufferLength: Math.round(base.maxBufferLength * factor),
    maxMaxBufferLength: Math.round(base.maxMaxBufferLength * factor),
  }
}

// 缓冲不足时逐档降低 HLS 画质上限；缓冲恢复后逐档升回，冷却期内不连续切换。
function nextBufferQualityCap({ cap = -1, levelCount = 0, currentLevel = 0, bufferAhead = 0, rate = 1, now = 0, lastActionAt = 0, cooldownMs = 1000 } = {}) {
  const numeric = Number(rate) || 1;
  if (numeric <= 1.5 || levelCount < 2) return { cap: -1, action: cap === -1 ? 'none' : 'reset' }
  const max = levelCount - 1;
  const currentCap = cap < 0 || cap > max ? max : cap;
  if (now - lastActionAt < cooldownMs) return { cap: cap < 0 ? currentCap : cap, action: 'none' }
  const low = 6 * numeric;
  const high = 12 * numeric;
  if (bufferAhead < low) {
    const active = currentLevel >= 0 && currentLevel <= currentCap ? currentLevel : currentCap;
    const next = Math.max(0, Math.min(currentCap, active) - 1);
    if (next < currentCap) return { cap: next, action: 'down' }
    return { cap: currentCap, action: 'none' }
  }
  if (bufferAhead >= high && currentCap < max) return { cap: currentCap + 1, action: 'up' }
  return { cap: cap < 0 ? -1 : currentCap, action: 'none' }
}

const id = new URLSearchParams(location.search).get('id');
const resumeParams = new URLSearchParams(location.search);
// 没带 ep 参数时是 null，不能被 Number(null) 变成第 0 集，否则默认集会因「假续播」被跳过。
let resumeIdx = resumeParams.has('ep') ? Number(resumeParams.get('ep')) : null;
let resumeTime = Math.max(0, Number(resumeParams.get('t')) || 0);
let lastSavedSecond = -10;
const KIND_CAT = { series: 'tv', short_drama: 'tv', movie: 'movie', anime: 'anime', animation: 'anime', variety: 'variety', documentary: 'variety' };
const KIND_LABEL = { series: '电视剧', short_drama: '短剧', movie: '电影', anime: '动漫', animation: '动漫', variety: '综艺', documentary: '纪录片' };

// 静态片库里没有的 id（后端新同步进来的）→ 回源到片源服务
async function loadRemoteShow(showId) {
  const s = await proxyShowFresh(showId);
  if (!s) return null
  const rawEps = (s.episodes || []).map((e) => ({ idx: e.idx, number: e.number, label: e.label, url: '', quality: e.quality, line: e.line }));
  const merged = mergeEpisodeList(rawEps, { remarks: s.remarks, episodeCount: s.episodeCount, availableEpisodeCount: s.availableEpisodeCount });
  const eps = merged.episodes;
  return {
    id: s.id,
    title: s.title,
    defaultEpisode: s.defaultEpisode || null,
    originalTitle: '',
    year: s.year || '',
    cat: KIND_CAT[s.kind] || 'tv',
    kindLabel: KIND_LABEL[s.kind] || '影视',
    area: s.area || '中国大陆',
    language: s.language || '国语',
    genres: s.genres?.length ? s.genres : ['剧情'],
    actors: s.actors || [],
    directors: s.directors || [],
    badge: s.remarks || '最新上线',
    remarks: s.remarks || '',
    headline: '',
    synopsis: s.synopsis || '',
    desc: s.synopsis || '',
    poster: s.poster || '',
    backdrop: s.backdrop || '',
    heat: '',
    heatValue: s.heatValue || 0,
    playbackCount: 0,
    episodeCount: eps.length,
    availableEpisodeCount: eps.filter((e) => e.playable !== false).length,
    playableCount: eps.length,
    episodes: eps,
    extras: merged.extras,
    groups: [],
    availability: { state: 'playable', label: '可播放', playable: true },
    vip: false,
    hue: 210,
  }
}

let staticShow = findShow(id);
const remoteShow = id ? await loadRemoteShow(id) : null;
if (!staticShow && !remoteShow) {
  // 接口也拿不到才动态 import 本地 catalog 兜底（首屏不再整包引入 catalog.gen.js）
  await loadCatalogFallback().catch(() => null);
  staticShow = findShow(id);
}
const show = remoteShow
  ? { ...(staticShow || {}), ...remoteShow, episodes: remoteShow.episodes }
  : staticShow;
if (!show) {
  location.replace(u('/'));
  throw new Error('show not found')
}
let eps = show.episodes || [];
const mergedShowEpisodes = mergeEpisodeList(eps, { remarks: show.remarks, episodeCount: show.episodeCount, availableEpisodeCount: show.availableEpisodeCount });
eps = mergedShowEpisodes.episodes;
show.episodes = eps;
show.extras = mergedShowEpisodes.extras;
show.episodeCount = eps.length;
if (await authReady) {
  const saved = await fetchShowProgress(show.id).catch(() => null);
  if (saved && Number.isInteger(Number(saved.idx))) {
    if (!resumeParams.has('ep')) resumeIdx = Number(saved.idx);
    if (!resumeParams.has('t') && Number(saved.idx) === Number(resumeIdx)) {
      resumeTime = Math.max(0, Number(saved.position) || 0);
    }
  }
}
document.title = `${show.title} - 阿噗影视`;

const related = shows.filter((s) => s.id !== show.id && s.cat === show.cat).slice(0, 10);
const rest = related.length >= 6 ? related : shows.slice(6, 16);
const originDefaultIdx = show.defaultEpisode?.matched ? Number(show.defaultEpisode.idx) : null;
const startIdx = pickStartEpisode(eps, { resumeIdx, originDefaultIdx });
const epLabel = (idx) => eps.find((e) => Number(e.idx) === Number(idx))?.label || `第${Number(idx) + 1}集`;
show.heat || (show.heatValue ? `热度 ${Math.round(show.heatValue / 1000)} 万` : '热播中');
const metaText = [show.kindLabel, show.year, show.area].filter(Boolean).join(' · ');
const esc$1 = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const ACT_BTN = (key, ico, label, extra = '') =>
  `<button class="pw-act${extra}" type="button" data-pw-act="${key}" aria-label="${label}">${icon(ico, 20)}<span>${label}</span></button>`;

const detailBackdrop = posterSrc(show, 1200, 1200, true);
const body = `<section class="page-body"><div class="wrap page pw" style="--h:${show.hue}">
  <div class="pw-detail-bg" aria-hidden="true"></div>
  <div class="pw-grid" id="pwGrid">
    <div class="pw-stage">
      <div class="pl" id="player" data-controls="on">
        <div class="pl-top">
          <span class="pl-rate" id="rateNum" aria-label="播放速度">1x</span>
          <button class="pl-quality pl-quality-pill" id="qualityPill" type="button" aria-label="线路与清晰度" title="线路与清晰度">
            <span class="pl-quality-dot" aria-hidden="true"></span><span data-quality-text>1080P-官方R</span><span class="pl-quality-auto">自动</span>
          </button>
        </div>

        <div class="pl-picture">
          <video id="video" playsinline preload="auto" poster="${show.poster || ''}"></video>
          <div class="dm-layer" id="dmLayer"></div>
          <button class="pl-bigplay" id="bigPlay" type="button" aria-label="播放">${icon('play', 30)}</button>
          <button class="pl-epov" id="epOverlay" type="button">≡▷ <span id="playerLabel">${epLabel(startIdx)}</span> ›</button>
          <p class="pl-status" id="playStatus" role="status" aria-live="polite" hidden></p>
          <div class="pl-next-cue" id="nextCue" role="status" aria-live="polite" hidden>
            <span id="nextCueText"></span>
            <button type="button" id="nextPlayNow">立即播放</button>
            <button type="button" id="nextCancel">取消</button>
          </div>
          <button class="pw-handle" id="pwHandle" type="button" aria-label="收起侧栏" title="收起侧栏">‹</button>
        </div>

        <div class="pl-ctrl" id="plCtrl">
          <div class="pl-seek" id="plSeek" role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0">
            <i class="pl-buf" id="plBuf"></i>
            <i class="pl-played" id="plPlayed"></i>
          </div>
          <div class="pl-btns">
            <div class="pl-btns-l">
              <button class="plb" id="btnPlay" type="button" aria-label="播放 / 暂停" title="播放 / 暂停">${icon('play', 20)}</button>
              <button class="plb" id="btnNext" type="button" aria-label="下一集" title="下一集">${icon('next', 20)}</button>
              <div class="pl-vol">
                <button class="plb" id="btnVol" type="button" aria-label="静音" title="静音">${icon('volume', 20)}</button>
                <input class="pl-vol-range" id="volRange" type="range" min="0" max="1" step="0.05" value="1" aria-label="音量" />
              </div>
              <span class="pl-time" id="plTime">03:06 / 45:45</span>
            </div>
            <div class="pl-btns-m">
              <button class="dm-icon" id="btnDm" type="button" aria-label="关闭弹幕" title="关闭弹幕" aria-pressed="true">弹<i class="dm-badge">✓</i></button>
              <button class="dm-icon" id="btnDmSet" type="button" aria-label="弹幕设置" title="弹幕设置">弹<i class="dm-badge">⚙</i></button>
              <div class="dm-input">
                <input id="dmText" type="text" maxlength="60" placeholder="发个友善的弹幕见证当下" autocomplete="off" aria-label="弹幕内容" />
                <button id="dmSend" type="button">发送</button>
              </div>
            </div>
            <div class="pl-btns-r">
              <button class="pl-quality pl-quality-inline" id="qualityInline" type="button" aria-label="线路与清晰度" title="线路与清晰度"><span data-quality-text>1080P-官方R</span></button>
              <button class="plb" id="btnGear" type="button" aria-label="播放设置" title="播放设置">${icon('settings', 20)}</button>
              <button class="plb" id="btnPip" type="button" aria-label="画中画" title="画中画">${icon('pip', 20)}</button>
              <button class="plb" id="btnWebFull" type="button" aria-label="网页全屏" title="网页全屏">${icon('webfull', 20)}</button>
              <button class="plb" id="btnFull" type="button" aria-label="全屏" title="全屏">${icon('fullscreen', 20)}</button>
            </div>
          </div>
        </div>

        <div class="pl-pop pl-gear" id="plGear" hidden>
          <div class="pg-main">
            <button class="pg-row" type="button" data-pg-go="speed"><span>播放速度</span><em id="pgRate">1x</em><i>›</i></button>
            <button class="pg-row" type="button" data-pg-go="fill"><span>画面填充</span><em id="pgFill">默认</em><i>›</i></button>
            <div class="pg-row"><span>画质增强</span><button class="set-sw" type="button" role="switch" data-pg-switch="enhance" aria-checked="false"><i></i></button></div>
            <div class="pg-row"><span>P2P 共享加速</span><button class="set-sw" type="button" role="switch" data-pg-switch="p2p" aria-checked="false"><i></i></button></div>
            <button class="pg-row pg-more" type="button" data-pg-more><span>更多设置</span><i>›</i></button>
          </div>
          <div class="pg-sub" data-pg-sub="speed" hidden>
            <button class="pg-back" type="button" data-pg-back>‹ 播放速度</button>
            <div class="pg-list" id="pgSpeedList"></div>
          </div>
          <div class="pg-sub" data-pg-sub="fill" hidden>
            <button class="pg-back" type="button" data-pg-back>‹ 画面填充</button>
            <div class="pg-list">
              ${FILL_MODES.map(([value, label]) => `<button class="pg-opt${getSetting('fill') === value ? ' on' : ''}" type="button" data-fill="${value}">${label}</button>`).join('')}
            </div>
          </div>
        </div>

        <div class="pl-pop pl-lines" id="plLines" hidden>
          <p class="pl-pop-title">线路 / 清晰度</p>
          <div class="pl-line-list" id="lineList"></div>
        </div>

        <div class="pl-pop pl-dmset" id="plDm" hidden>
          <p class="pl-pop-title">弹幕设置</p>
          <label class="pl-dmrow"><span>透明度</span><input type="range" data-dm-range="dmOpacity" min="0.2" max="1" step="0.1" /><b data-dm-val="dmOpacity">90%</b></label>
          <label class="pl-dmrow"><span>字号</span><input type="range" data-dm-range="dmSize" min="12" max="28" step="1" /><b data-dm-val="dmSize">18px</b></label>
          <label class="pl-dmrow"><span>速度</span><input type="range" data-dm-range="dmSpeed" min="4" max="14" step="1" /><b data-dm-val="dmSpeed">8s</b></label>
          <p class="pl-dmrow"><span>显示区域</span>
            <select class="pl-dmarea" data-dm-area aria-label="弹幕显示区域">
              <option value="25">1/4 画面</option><option value="50">1/2 画面</option><option value="75">3/4 画面</option><option value="100">全画面</option>
            </select>
          </p>
        </div>

        <div class="pl-eps" id="plEps" hidden>
          <header class="pl-eps-head">
            <span id="plEpsTitle">选集</span>
            <button class="pl-eps-x" type="button" data-pl-eps-close aria-label="关闭选集">${icon('close', 16)}</button>
          </header>
          <div class="pl-eps-grid" id="plEpsGrid"></div>
        </div>
      </div>
    </div>

    <aside class="pw-side" id="pwSide">
      <div class="pw-tabs" role="tablist">
        <button class="pw-tab on" type="button" role="tab" aria-selected="true" data-pw-tab="eps">选集</button>
        <button class="pw-tab" type="button" role="tab" aria-selected="false" data-pw-tab="cast">投屏</button>
      </div>

      <section class="pw-card">
        ${show.poster ? '<div class="pw-card-bg" aria-hidden="true"></div>' : ''}
        <div class="pw-card-in">
          <div class="pw-card-top">
            <div class="pw-card-id">
              <h1 class="pw-title">${esc$1(show.title)}<span class="pw-caret">›</span></h1>
              <p class="pw-meta">${esc$1(metaText)}</p>
            </div>
            <button class="pw-more" type="button" data-pw-more>更多推荐 ›</button>
          </div>
          <div class="pw-acts">
            ${ACT_BTN('fav', 'bookmark', '加入片单')}
            ${ACT_BTN('dl', 'download', '下载')}
          </div>
          <div class="pw-crew">
            ${
              show.synopsis
                ? `<button class="pw-crow" type="button" data-pw-row><span>简介</span><b>${esc$1(show.synopsis)}</b></button>`
                : ''
            }
          </div>
        </div>
      </section>

      <div class="pw-pane" id="pwEps">
        <div class="pw-ephead">
          <span id="pwEpCount">当前：${epLabel(startIdx)}/共 ${eps.length} 集</span>
          <button class="pw-expand" type="button" data-pw-expand-eps>展开选集 ›</button>
        </div>
        <div class="pw-eplist" id="pwEpList">
          ${eps.map((e) => `<button class="ep${Number(e.idx) === Number(startIdx) ? ' on' : ''}" type="button" data-ep="${e.idx}">${e.label}</button>`).join('')}
        </div>
        <div class="pw-epgrid" id="pwEpGrid" hidden></div>
      </div>

      <div class="pw-pane" id="pwCast" hidden>
        <div class="pw-cast">
          <div class="pw-cast-ico">${icon('tv', 26)}</div>
          <p class="pw-cast-t">投屏到电视</p>
          <p class="pw-cast-s">在同一网络下打开 TV 版或手机 App，选择本片即可投到电视。</p>
          <a class="pw-cast-btn" href="${u('/download/')}">${icon('download', 15)}获取 TV / 手机 App</a>
        </div>
      </div>
    </aside>

  </div>

  <section class="row pw-related" id="pwRelated" style="margin-top:26px">
    <div class="row-head">
      <div><h2>更多推荐</h2><p class="sub">同类片库里还有这些</p></div>
    </div>
    <div class="strip">${rest.map((s) => posterCard(s)).join('')}</div>
  </section>
</div></section>`;

initTheme();
document.getElementById('app').innerHTML = shell({
  body,
  active: '',
  tabActive: '首页',
  top: false,
  head: pageHead({ title: show.title, subtitle: [show.year, show.area].filter(Boolean).join(' · '), nav: '', back: u('/') }),
});
document.body.classList.add('player-page');
setBackdrop(document.querySelector('.pw-detail-bg'), detailBackdrop);
setBackdrop(document.querySelector('.pw-card-bg'), show.poster);
bindShell();
const player = document.getElementById('player');
const video = document.getElementById('video');
const label = document.getElementById('playerLabel');
const playStatus = document.getElementById('playStatus');
const dmLayer = document.getElementById('dmLayer');
const ppCtrl = document.getElementById('plCtrl');
const seekBar = document.getElementById('plSeek');
const seekBuf = document.getElementById('plBuf');
const seekPlayed = document.getElementById('plPlayed');
const btnPlay = document.getElementById('btnPlay');
const bigPlay = document.getElementById('bigPlay');
const btnNext = document.getElementById('btnNext');
const btnVol = document.getElementById('btnVol');
const volRange = document.getElementById('volRange');
const timeText = document.getElementById('plTime');
const btnDm = document.getElementById('btnDm');
const btnDmSet = document.getElementById('btnDmSet');
const btnGear = document.getElementById('btnGear');
const btnPip = document.getElementById('btnPip');
const btnWebFull = document.getElementById('btnWebFull');
const btnFull = document.getElementById('btnFull');
const rateNum = document.getElementById('rateNum');
const qualityButtons = player.querySelectorAll('.pl-quality');
const epOverlay = document.getElementById('epOverlay');
const gear = document.getElementById('plGear');
const linePop = document.getElementById('plLines');
const lineList = document.getElementById('lineList');
const dmPop = document.getElementById('plDm');
const plEps = document.getElementById('plEps');
const plEpsGrid = document.getElementById('plEpsGrid');
const plEpsTitle = document.getElementById('plEpsTitle');
const epList = document.getElementById('pwEpList');
const epGrid = document.getElementById('pwEpGrid');
const epCount = document.getElementById('pwEpCount');
const dmText = document.getElementById('dmText');

function sayPlayStatus(message) {
  if (playStatus) {
    playStatus.textContent = message;
    playStatus.hidden = false;
  }
  showToast(message);
}

function clearPlayStatus() {
  if (!playStatus) return
  playStatus.hidden = true;
  playStatus.textContent = '';
}
const dmSend = document.getElementById('dmSend');

/* ---------------- 控制栏显隐（点画面切换，播放中 3 秒无操作隐藏） ----------------
 *
 * 规则：
 * - 播放中点画面显示控制栏；再点一次立刻隐藏；显示后 3 秒没有操作也隐藏。
 * - 暂停、拖动进度条、鼠标停在控制栏上、设置/清晰度/弹幕/选集面板打开时保持显示。
 * - 非全屏与全屏（网页全屏）同一套规则；全屏隐藏时连鼠标光标一起隐藏（见样式）。
 */

const AUTO_HIDE_MS = 3000;
let hideTimer = null;
let barHover = false;
let dragging = false;

function playing() {
  return !video.paused && !video.ended
}

// 缓冲卡死时 paused=false、currentTime 不再前进：用「最近一次真实进度推进」
// 判断是否真的在播，补拉线路回来后才能立刻换线（2026-11-22 审核 P1-2）。
const ADVANCE_WINDOW_MS = 1_500;
let lastAdvanceAt = 0;
let lastAdvancePosition = -1;

function notePlaybackAdvance() {
  const position = video.currentTime || 0;
  if (Math.abs(position - lastAdvancePosition) >= 0.05) {
    lastAdvancePosition = position;
    lastAdvanceAt = Date.now();
  }
}

function playbackAdvancing() {
  return lastAdvanceAt > 0 && Date.now() - lastAdvanceAt <= ADVANCE_WINDOW_MS
}

function popupOpen() {
  if (gear && !gear.hidden) return true
  if (linePop && !linePop.hidden) return true
  if (dmPop && !dmPop.hidden) return true
  if (plEps && !plEps.hidden) return true
  return false
}

function canAutoHide() {
  if (!playing()) return false
  if (dragging || video.seeking) return false
  if (barHover) return false
  if (popupOpen()) return false
  // 只有正在往弹幕输入框里打字才保持显示；按钮的焦点不算「操作中」
  const active = document.activeElement;
  if (active && ppCtrl && ppCtrl.contains(active) && (active.matches('input:not([type="range"]), textarea, select') || active.isContentEditable)) return false
  return true
}

function hideControls() {
  clearTimeout(hideTimer);
  hideTimer = null;
  player.dataset.controls = 'off';
  ppCtrl?.classList.remove('on');
}

function scheduleHide() {
  clearTimeout(hideTimer);
  hideTimer = null;
  if (!canAutoHide()) return
  hideTimer = setTimeout(() => {
    hideTimer = null;
    if (canAutoHide()) hideControls();
  }, AUTO_HIDE_MS);
}

function showControls({ keep = false } = {}) {
  player.dataset.controls = 'on';
  ppCtrl?.classList.add('on');
  clearTimeout(hideTimer);
  hideTimer = null;
  if (keep) return
  scheduleHide();
}

// 控件上的操作算「有操作」：刷新 3 秒计时。
player.addEventListener('pointerdown', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return
  if (target.closest('.pl-ctrl, .pl-pop, .pl-top, .pl-eps')) showControls();
});
// 只有鼠标在控制栏 / 顶部工具条上移动才算「操作」并续时。
// 在画面上随意划过不算操作，否则控制栏永远等不到自动隐藏。
player.addEventListener('pointermove', (event) => {
  if (player.dataset.controls !== 'on') return
  if (!(event.target instanceof Element)) return
  if (event.target.closest('.pl-ctrl, .pl-top')) showControls();
});
player.addEventListener('focusin', () => showControls());
ppCtrl?.addEventListener('pointerenter', () => {
  barHover = true;
  showControls();
});
ppCtrl?.addEventListener('pointerleave', () => {
  barHover = false;
  showControls();
});
// 焦点离开控制栏（例如用户改去点画面）时只续一次计时，不要强行把栏显示出来，
// 否则「栏已隐藏、焦点还停在某个按钮上」时点画面会先显示再隐藏，等于点了没反应。
ppCtrl?.addEventListener('focusout', (event) => {
  if (event.relatedTarget && ppCtrl.contains(event.relatedTarget)) return
  if (player.dataset.controls === 'on') scheduleHide();
});
video.addEventListener('play', () => {
  syncPlayButton();
  showControls();
  resetStallCheck();
  scheduleStallCheck(playGeneration);
});
video.addEventListener('pause', () => {
  syncPlayButton();
  showControls({ keep: true });
});
video.addEventListener('seeking', () => resetStallCheck());
video.addEventListener('seeked', () => {
  showControls();
  if (!dragging && playing()) scheduleStallCheck(playGeneration);
});

/* ---------------- 播放 / 进度 / 时间 ---------------- */

const clock = (value) => {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n) => (n < 10 ? '0' + n : String(n));
  return (h ? h + ':' + two(m) : two(m)) + ':' + two(s)
};

function syncPlayButton() {
  const on = playing();
  btnPlay.innerHTML = on ? icon('pause', 20) : icon('play', 20);
  btnPlay.setAttribute('aria-label', on ? '暂停' : '播放');
  btnPlay.title = on ? '暂停' : '播放';
  bigPlay.classList.toggle('on', !on);
  bigPlay.setAttribute('aria-label', on ? '暂停' : '播放');
  bigPlay.title = on ? '暂停' : '播放';
  player.classList.toggle('is-playing', on);
}

function paintProgress() {
  const d = video.duration || 0;
  const t = video.currentTime || 0;
  const ratio = d > 0 ? Math.min(1, Math.max(0, t / d)) : 0;
  seekPlayed.style.width = (ratio * 100).toFixed(3) + '%';
  let buffered = 0;
  try {
    if (video.buffered && video.buffered.length) buffered = video.buffered.end(video.buffered.length - 1);
  } catch {}
  seekBuf.style.width = d > 0 ? Math.min(100, (buffered / d) * 100).toFixed(3) + '%' : '0%';
  timeText.textContent = `${clock(t)} / ${clock(d)}`;
  seekBar.setAttribute('aria-valuemax', String(Math.round(d)));
  seekBar.setAttribute('aria-valuenow', String(Math.round(t)));
}

function seekTo(clientX) {
  const rect = seekBar.getBoundingClientRect();
  if (!rect.width || !video.duration) return
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  video.currentTime = ratio * video.duration;
  paintProgress();
}

seekBar.addEventListener('pointerdown', (event) => {
  dragging = true;
  resetStallCheck();
  player.classList.add('seeking');
  seekBar.setPointerCapture?.(event.pointerId);
  seekTo(event.clientX);
  showControls({ keep: true });
});
seekBar.addEventListener('pointermove', (event) => {
  if (!dragging) return
  seekTo(event.clientX);
});
const endSeek = (event) => {
  if (!dragging) return
  dragging = false;
  player.classList.remove('seeking');
  // 只有正常抬手才按松手位置定位；pointercancel / 捕获被抢走时不要再动进度
  if (event?.type === 'pointerup' && typeof event.clientX === 'number') seekTo(event.clientX);
  showControls();
  if (!video.seeking && playing()) scheduleStallCheck(playGeneration);
};
seekBar.addEventListener('pointerup', endSeek);
seekBar.addEventListener('pointercancel', endSeek);
// 指针捕获被系统或其他元素抢走时同样要收尾，否则 dragging 会一直为 true，控制栏就再也不会自动隐藏
seekBar.addEventListener('lostpointercapture', endSeek);
window.addEventListener('blur', () => {
  if (dragging) endSeek();
});
seekBar.addEventListener('keydown', (event) => {
  if (!Number.isFinite(video.duration) || video.duration <= 0) return
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
  event.preventDefault();
  video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + (event.key === 'ArrowRight' ? 5 : -5)));
  showControls();
});

function togglePlay() {
  if (video.paused || video.ended) {
    playbackWanted = true;
    startPlayback();
  } else {
    playbackWanted = false;
    playRequest?.abort();
    video.pause();
  }
  showControls({ keep: video.paused });
}

btnPlay.addEventListener('click', togglePlay);
bigPlay.addEventListener('click', togglePlay);
// Defer the single-click action so a double-click only changes fullscreen.
const picture = player.querySelector('.pl-picture');
const pictureClick = createPictureClickHandlers({ singleClick: togglePlay, doubleClick: toggleFullscreen });
let picturePointer = null;
let suppressPictureClick = false;
picture.addEventListener('pointerdown', (event) => {
  if (event.pointerType !== 'touch') return
  picturePointer = { x: event.clientX, y: event.clientY, moved: false };
});
picture.addEventListener('pointermove', (event) => {
  if (!picturePointer || event.pointerType !== 'touch') return
  if (didTouchMove(picturePointer, { x: event.clientX, y: event.clientY })) picturePointer.moved = true;
});
picture.addEventListener('pointerup', () => {
  if (picturePointer?.moved) {
    pictureClick.cancel();
    suppressPictureClick = true;
    setTimeout(() => { suppressPictureClick = false; }, 350);
  }
  picturePointer = null;
});
picture.addEventListener('pointercancel', () => { picturePointer = null; pictureClick.cancel(); });

function isPictureChrome(target) {
  if (!(target instanceof Element)) return true
  return !!target.closest('button, a, input, textarea, select, .dm-input')
}

picture.addEventListener('click', (event) => {
  if (isPictureChrome(event.target)) return
  if (suppressPictureClick) {
    suppressPictureClick = false;
    return
  }
  pictureClick.click();
});
picture.addEventListener('dblclick', (event) => {
  if (isPictureChrome(event.target)) return
  pictureClick.doubleClick();
});

btnVol.addEventListener('click', () => {
  const muted = video.muted || video.volume === 0;
  video.muted = !muted;
  if (muted && video.volume === 0) video.volume = 1;
  volRange.value = String(muted ? 1 : video.volume);
  syncVolumeIcon();
});
volRange.addEventListener('input', () => {
  video.volume = Number(volRange.value);
  video.muted = video.volume === 0;
  syncVolumeIcon();
});
function syncVolumeIcon() {
  const muted = video.muted || video.volume === 0;
  btnVol.innerHTML = icon(muted ? 'volumeMute' : 'volume', 20);
  btnVol.setAttribute('aria-label', muted ? '取消静音' : '静音');
  btnVol.title = muted ? '取消静音' : '静音';
}

video.addEventListener('volumechange', () => {
  if (!video.muted && video.volume > 0) volRange.value = String(video.volume);
  syncVolumeIcon();
});

/* ---------------- 倍速：数字 + « − + » ---------------- */

let rate = clampRate(getSetting('speed'));

function applyRateUI() {
  const text = speedLabel(rate);
  rateNum.textContent = text;
  const pgRate = document.getElementById('pgRate');
  if (pgRate) pgRate.textContent = text;
  document.querySelectorAll('#pgSpeedList [data-speed]').forEach((button) => {
    button.classList.toggle('on', Math.abs(Number(button.dataset.speed) - rate) < 0.001);
  });
}

function applyRate() {
  try {
    video.playbackRate = rate;
    video.defaultPlaybackRate = rate;
    video.preservesPitch = true;
    video.webkitPreservesPitch = true;
    video.mozPreservesPitch = true;
    // iOS 等平台会把 >2x 钳制到 2x，界面按真实值回显
    const real = video.playbackRate;
    if (real && Math.abs(real - rate) > 0.01) {
      rate = clampRate(real);
      setSetting('speed', rate);
    }
  } catch {}
  applyHlsRuntimeConfig();
  applyRateUI();
}

function setRate(value, { persist = true } = {}) {
  const next = clampRate(value);
  if (next === rate) return
  rate = next;
  if (persist) setSetting('speed', rate);
  applyRate();
  showToast(`播放速度 ${speedLabel(rate)}`);
}

/* ---------------- 画质增强 / 画面填充 ---------------- */

function applyHQ() {
  const on = getSetting('enhance');
  video.style.filter = on ? 'contrast(1.06) saturate(1.08) brightness(1.02)' : '';
  document.querySelectorAll('[data-pg-switch="enhance"]').forEach((button) => {
    button.classList.toggle('on', on);
    button.setAttribute('aria-checked', String(on));
  });
}

function applyFill() {
  const value = getSetting('fill');
  video.classList.toggle('is-stretched', value === 'fill');
  const label = (FILL_MODES.find(([mode]) => mode === value) || FILL_MODES[0])[1];
  const pgFill = document.getElementById('pgFill');
  if (pgFill) pgFill.textContent = label;
  document.querySelectorAll('[data-fill]').forEach((button) => button.classList.toggle('on', button.dataset.fill === value));
}

document.addEventListener('click', (event) => {
  const fill = event.target.closest('[data-fill]');
  if (!fill) return
  setSetting('fill', fill.dataset.fill);
  applyFill();
});

/* ---------------- 弹幕 ---------------- */

let dmOn = getSetting('danmaku');
let dmList = [];
let dmCursor = 0;
let lastT = 0;
let dmLane = 0;

function applyDm() {
  dmOn = getSetting('danmaku');
  const badge = btnDm.querySelector('.dm-badge');
  if (badge) badge.textContent = dmOn ? '✓' : '⊘';
  btnDm.classList.toggle('off', !dmOn);
  btnDm.setAttribute('aria-pressed', String(dmOn));
  const dmLabel = dmOn ? '关闭弹幕' : '打开弹幕';
  btnDm.setAttribute('aria-label', dmLabel);
  btnDm.title = dmLabel;
  if (!dmOn) dmLayer.innerHTML = '';
}

function applyDmStyle() {
  const opacity = getSetting('dmOpacity');
  const size = getSetting('dmSize');
  const speed = getSetting('dmSpeed');
  dmLayer.style.setProperty('--dm-opacity', String(opacity));
  dmLayer.style.setProperty('--dm-size', size + 'px');
  dmLayer.style.setProperty('--dur', speed + 's');
  dmLayer.style.height = getSetting('dmArea') + '%';
  dmLayer.style.bottom = 'auto';
  document.querySelectorAll('[data-dm-range]').forEach((input) => {
    const key = input.dataset.dmRange;
    input.value = String(getSetting(key));
    const out = document.querySelector(`[data-dm-val="${key}"]`);
    if (out) out.textContent = key === 'dmOpacity' ? Math.round(getSetting(key) * 100) + '%' : key === 'dmSize' ? getSetting(key) + 'px' : getSetting(key) + 's';
  });
  const area = document.querySelector('[data-dm-area]');
  if (area) area.value = String(getSetting('dmArea'));
}

function spawnDm(d) {
  const el = document.createElement('span');
  el.className = 'dm-item';
  el.textContent = d.text;
  if (d.color) el.style.color = d.color;
  dmLane = (dmLane + 1) % 7;
  el.style.top = 6 + dmLane * 11 + '%';
  el.style.setProperty('--dur', getSetting('dmSpeed') + Math.min(6, d.text.length * 0.12) + 's');
  dmLayer.appendChild(el);
  setTimeout(() => el.remove(), 16000);
}

function pumpDm() {
  if (!dmOn) return
  const t = video.currentTime || 0;
  if (t < lastT - 1) {
    dmCursor = 0;
    dmLayer.innerHTML = '';
  }
  lastT = t;
  while (dmCursor < dmList.length) {
    const d = dmList[dmCursor];
    if (d.t > t) break
    if (d.t > t - 2) spawnDm(d);
    dmCursor++;
  }
}

async function loadDm(epIdx, generation) {
  dmList = [];
  dmCursor = 0;
  lastT = 0;
  dmLayer.innerHTML = '';
  const j = await fetchDanmaku(show.id, epIdx).catch(() => null);
  if (generation === playGeneration && j?.items?.length) {
    dmList = j.items.map((x) => ({ t: Number(x.t) || 0, text: String(x.text || ''), color: x.color || '' })).filter((x) => x.text);
  }
}

async function sendDm() {
  const text = dmText.value.trim();
  if (!text) return
  const t = video.currentTime || 0;
  const episode = currentEpIdx();
  const generation = playGeneration;
  const ok = await sendDanmaku(show.id, episode, t, text);
  if (!ok || generation !== playGeneration || episode !== currentEpIdx()) {
    return
  }
  dmText.value = '';
  if (dmOn) {
    dmList.push({ t, text, color: '' });
    dmList.sort((a, b) => a.t - b.t);
    dmCursor = dmList.findIndex((x) => x.t >= lastT);
    if (dmCursor < 0) dmCursor = dmList.length;
    spawnDm({ text });
  }
}

btnDm.addEventListener('click', () => {
  setSetting('danmaku', !dmOn);
});
dmSend?.addEventListener('click', (event) => {
  event.preventDefault();
  void sendDm();
});
dmText?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void sendDm();
  }
});
document.querySelectorAll('[data-dm-range]').forEach((input) => {
  input.addEventListener('input', () => setSetting(input.dataset.dmRange, Number(input.value)));
});
document.querySelector('[data-dm-area]')?.addEventListener('change', (event) => {
  setSetting('dmArea', Number(event.target.value));
});

/* ---------------- 弹出层通用开关 ---------------- */

const POPS = [gear, linePop, dmPop];
function closePops(except = null) {
  for (const pop of POPS) {
    if (!pop || pop === except) continue
    pop.hidden = true;
  }
}
function togglePop(pop) {
  if (!pop) return
  const willOpen = pop.hidden;
  closePops(pop);
  pop.hidden = !willOpen;
  if (willOpen) showControls({ keep: true });
  else showControls();
}

btnGear.addEventListener('click', () => {
  togglePop(gear);
  syncGear();
});
qualityButtons.forEach((button) => {
  button.addEventListener('click', () => {
    togglePop(linePop);
    renderLineList();
  });
});
btnDmSet.addEventListener('click', () => {
  togglePop(dmPop);
  applyDmStyle();
});
document.addEventListener('pointerdown', (event) => {
  if (!POPS.some((pop) => pop && !pop.hidden)) return
  if (event.target.closest('.pl-pop, #btnGear, .pl-quality, #btnDmSet')) return
  closePops();
});

/* ---------------- 齿轮浮层 ---------------- */

function syncGear() {
  applyRateUI();
  applyFill();
  applyHQ();
  document.querySelectorAll('[data-pg-switch]').forEach((button) => {
    const key = button.dataset.pgSwitch;
    const on = !!getSetting(key);
    button.classList.toggle('on', on);
    button.setAttribute('aria-checked', String(on));
  });
}

gear.addEventListener('click', (event) => {
  const go = event.target.closest('[data-pg-go]');
  if (go) {
    gear.querySelector('.pg-main').hidden = true;
    const sub = gear.querySelector(`[data-pg-sub="${go.dataset.pgGo}"]`);
    if (sub) sub.hidden = false;
    if (go.dataset.pgGo === 'speed') renderSpeedList();
    return
  }
  const back = event.target.closest('[data-pg-back]');
  if (back) {
    gear.querySelectorAll('.pg-sub').forEach((sub) => (sub.hidden = true));
    gear.querySelector('.pg-main').hidden = false;
    return
  }
  const sw = event.target.closest('[data-pg-switch]');
  if (sw) {
    const key = sw.dataset.pgSwitch;
    setSetting(key, !getSetting(key));
    syncGear();
    return
  }
  if (event.target.closest('[data-pg-more]')) {
    closePops();
    openSettings();
    return
  }
  const speed = event.target.closest('[data-speed]');
  if (speed) {
    setRate(Number(speed.dataset.speed));
    gear.querySelectorAll('.pg-sub').forEach((sub) => (sub.hidden = true));
    gear.querySelector('.pg-main').hidden = false;
  }
});

function renderSpeedList() {
  const list = document.getElementById('pgSpeedList');
  if (!list) return
  const values = [...SPEED_OPTIONS];
  if (!values.some((value) => Math.abs(value - rate) < 0.001)) values.push(rate);
  values.sort((a, b) => a - b);
  list.innerHTML = values
    .map(
      (value) =>
        `<button class="pg-opt${Math.abs(value - rate) < 0.001 ? ' on' : ''}" type="button" data-speed="${value}">${speedLabel(value)}</button>`
    )
    .join('');
}

/* ---------------- 线路 / 清晰度 ---------------- */

let linesByEp = new Map();
let currentProvider = '';
let currentLineKey = '';
// 用户手选的线路（provider|label）。为空表示这次播放不是手选的，允许自动换线。
let manualLineKey = '';
let lastSuccessfulProvider = '';
const STATUS_TIP = { dup: '该线路串集，已停用', dead: '线路不可用', empty: '线路为空', member: '需要会员或更高等级', unknown: '', ok: '' };

// 线路标识与合并放到 player-policy 里，便于单测。
const lineKeyOf = lineKeyOfOption;

function lineOptions(epIdx) {
  return linesByEp.get(Number(epIdx))?.options || []
}

// 按 provider|label 合并：同一 provider 的普通话、粤语是两条不同线路。
function mergeLineOptions(epIdx, incoming) {
  const old = linesByEp.get(Number(epIdx)) || {};
  linesByEp.set(Number(epIdx), { ...old, options: mergeLineOptionsList(old.options, incoming) });
}

function updateQuality() {
  const options = lineOptions(currentEpIdx());
  const hit = options.find((option) => lineKeyOf(option) === currentLineKey)
    || options.find((option) => option.provider === currentProvider)
    || options[0];
  qualityButtons.forEach((button) => {
    const resolution = Number(hit?.quality || actualQuality) > 0 ? `${Number(hit?.quality || actualQuality)}P` : '清晰度未知';
    button.querySelector('[data-quality-text]').textContent = hit ? `${resolution} · ${hit.label}` : '清晰度未知';
    button.title = hit ? `${resolution} · ${hit.label}` : '';
  });
}

function renderLineList() {
  const options = lineOptions(currentEpIdx());
  if (!options.length) {
    lineList.innerHTML = '<p class="pl-line-empty">这一集暂时没有可选线路</p>';
    return
  }
  const groups = { official: [], normal: [] };
  for (const o of options) (groups[o.group] || groups.normal).push(o);
  const row = (o) =>
    `<button class="pl-line${lineKeyOf(o) === currentLineKey ? ' on' : ''}" type="button" data-line="${esc$1(lineKeyOf(o))}"${
      o.status === 'dup' || o.status === 'dead' ? ' disabled' : ''
    }><span>${esc$1(o.label)}</span>${o.status && o.status !== 'ok' ? `<em>${esc$1(STATUS_TIP[o.status] || '')}</em>` : ''}</button>`;
  lineList.innerHTML = `
    ${groups.official.length ? `<p class="pl-line-group">官方线路</p>${groups.official.map(row).join('')}` : ''}
    ${groups.normal.length ? `<p class="pl-line-group">普通线路</p>${groups.normal.map(row).join('')}` : ''}`;
}

document.addEventListener('click', (event) => {
  const line = event.target.closest('[data-line]');
  if (!line) return
  play(currentEpIdx(), true, line.dataset.line);
  closePops();
});

/* ---------------- 选集：侧栏一行 + 展开网格 + 播放器内抽屉 ---------------- */

let epExpanded = false;

function paintEpSelection(activeIdx) {
  const idx = Number(activeIdx);
  document.querySelectorAll('.ep').forEach((button) => button.classList.toggle('on', Number(button.dataset.ep) === idx));
  const found = eps.find((e) => Number(e.idx) === idx);
  label.textContent = found ? found.label : epLabel(idx);
  epCount.textContent = `当前：${found ? found.label : epLabel(idx)}/共 ${eps.length} 集`;
  plEpsTitle.textContent = `选集 · 共 ${eps.length} 集`;
  const active = epList.querySelector('.ep.on');
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function buildEpGrid() {
  epGrid.innerHTML = eps.map((e) => `<button class="ep${Number(e.idx) === currentEpIdx() ? ' on' : ''}" type="button" data-ep="${e.idx}">${e.label}</button>`).join('');
}

plEpsGrid.innerHTML = eps.map((e) => `<button class="ep${Number(e.idx) === Number(startIdx) ? ' on' : ''}" type="button" data-ep="${e.idx}">${e.label}</button>`).join('');

document.addEventListener('click', (event) => {
  if (event.target.closest('[data-pl-eps-close]')) {
    plEps.hidden = true;
    showControls();
    return
  }
  if (event.target.closest('[data-pw-expand-eps]')) {
    epExpanded = !epExpanded;
    const button = document.querySelector('[data-pw-expand-eps]');
    if (epExpanded) buildEpGrid();
    epList.hidden = epExpanded;
    epGrid.hidden = !epExpanded;
    if (button) button.textContent = epExpanded ? '收起选集 ‹' : '展开选集 ›';
    return
  }
  const epBtn = event.target.closest('[data-ep]');
  if (epBtn) {
    plEps.hidden = true;
    void play(Number(epBtn.dataset.ep));
  }
});

epOverlay.addEventListener('click', () => {
  plEps.hidden = !plEps.hidden;
  if (!plEps.hidden) {
    const active = plEpsGrid.querySelector('.ep.on');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest', inline: 'center' });
    showControls({ keep: true });
  }
});

/* ---------------- 侧栏 Tab / 收起把手 / 信息卡 ---------------- */

document.addEventListener('click', (event) => {
  const tab = event.target.closest('[data-pw-tab]');
  if (tab) {
    document.querySelectorAll('[data-pw-tab]').forEach((button) => {
      const on = button === tab;
      button.classList.toggle('on', on);
      button.setAttribute('aria-selected', String(on));
    });
    const eps1 = document.getElementById('pwEps');
    const cast = document.getElementById('pwCast');
    if (eps1) eps1.hidden = tab.dataset.pwTab !== 'eps';
    if (cast) cast.hidden = tab.dataset.pwTab !== 'cast';
    return
  }

  const row = event.target.closest('[data-pw-row]');
  if (row) {
    row.classList.toggle('open');
    return
  }

  if (event.target.closest('[data-pw-more]')) {
    document.getElementById('pwRelated')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return
  }

  const act = event.target.closest('[data-pw-act]');
  if (act) {
    const key = act.dataset.pwAct;
    if (key === 'fav') {
      try {
        const list = JSON.parse(localStorage.getItem('kj-fav') || '[]');
        const next = [...new Set([show.id, ...list])];
        localStorage.setItem('kj-fav', JSON.stringify(next));
      } catch {}
      showToast(`已把《${show.title}》加入片单`);
    }
    if (key === 'line') {
      togglePop(linePop);
      renderLineList();
    }
    if (key === 'cast') {
      document.querySelector('[data-pw-tab="cast"]')?.click();
      document.getElementById('pwSide')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (key === 'dl') {
      // App 内一律交给原生：iOS 走 iosPlayer 桥（地址用真实解析源，不是 blob:），
      // 安卓走 App 自己的注入/下载面板（注入层会先于本处理拦截，这里只兜底不跳页）。
      const bridge = window.webkit?.messageHandlers?.iosPlayer;
      if (bridge) bridge.postMessage({ action: 'download', url: mediaUrl(), name: downloadName() });
      else if (detectDownloadHost() === 'android-app') ;
      else void openEpisodeDownloadPanel();
    }
    if (key === 'share') {
      const url = location.href;
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).then(() => showToast('链接已复制，去分享给朋友吧'), () => showToast('复制失败'));
      else showToast('链接已复制，去分享给朋友吧');
      try {
        window.webkit?.messageHandlers?.iosPlayer?.postMessage({ action: 'share', url, title: document.title });
      } catch {}
    }
  }
});

const pwGrid = document.getElementById('pwGrid');
const pwHandle = document.getElementById('pwHandle');
pwHandle?.addEventListener('click', () => {
  const collapsed = pwGrid.classList.toggle('collapsed');
  pwHandle.textContent = collapsed ? '›' : '‹';
  pwHandle.setAttribute('aria-label', collapsed ? '展开侧栏' : '收起侧栏');
  pwHandle.title = collapsed ? '展开侧栏' : '收起侧栏';
  try {
    localStorage.setItem('kj-pw-collapsed', collapsed ? '1' : '0');
  } catch {}
});
try {
  if (localStorage.getItem('kj-pw-collapsed') === '1') {
    pwGrid.classList.add('collapsed');
    if (pwHandle) {
      pwHandle.textContent = '›';
      pwHandle.setAttribute('aria-label', '展开侧栏');
      pwHandle.title = '展开侧栏';
    }
  }
} catch {}

/* ---------------- 全屏 / 画中画 ---------------- */

let webFull = false;
function setWebFull(on) {
  webFull = on;
  document.documentElement.classList.toggle('pl-webfull', on);
  player.classList.toggle('is-webfull', on);
  btnWebFull.setAttribute('aria-label', on ? '退出网页全屏' : '网页全屏');
  btnWebFull.title = on ? '退出网页全屏' : '网页全屏';
  btnWebFull.innerHTML = icon(on ? 'webfullExit' : 'webfull', 20);
  showControls();
}
btnWebFull?.addEventListener('click', () => setWebFull(!webFull));

function toggleFullscreen() {
  const doc = document;
  if (doc.fullscreenElement || doc.webkitFullscreenElement) {
(doc.exitFullscreen || doc.webkitExitFullscreen)?.call(doc);
    return
  }
  const el = player;
  const fn = el.requestFullscreen || el.webkitRequestFullscreen;
  if (fn) {
    Promise.resolve(fn.call(el)).catch(() => {
      // iOS Safari 没有元素级全屏，退回网页全屏
      setWebFull(true);
    });
  } else setWebFull(true);
}
btnFull?.addEventListener('click', () => {
  toggleFullscreen();
  try {
    window.webkit?.messageHandlers?.iosPlayer?.postMessage({ action: 'fullscreen' });
  } catch {}
});
function syncFullscreen() {
  const isFullscreen = (document.fullscreenElement || document.webkitFullscreenElement) === player;
  player.classList.toggle('is-fullscreen', isFullscreen);
  if (btnFull) {
    const fullLabel = isFullscreen ? '退出全屏' : '全屏';
    btnFull.setAttribute('aria-label', fullLabel);
    btnFull.title = fullLabel;
    btnFull.innerHTML = icon(isFullscreen ? 'exitfull' : 'fullscreen', 20);
  }
  showControls();
}
document.addEventListener('fullscreenchange', syncFullscreen);
document.addEventListener('webkitfullscreenchange', syncFullscreen);

btnPip?.addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (document.pictureInPictureEnabled && video.requestPictureInPicture) await video.requestPictureInPicture();
    else showToast('当前浏览器不支持画中画');
  } catch {
    showToast('暂时无法开启画中画');
  }
});

/* ---------------- 设置联动（设置面板 ↔ 播放器共用一份值） ---------------- */

onSettingChange((key) => {
  if (key === 'speed') {
    rate = clampRate(getSetting('speed'));
    applyRate();
  }
  if (key === 'enhance') applyHQ();
  if (key === 'fill') applyFill();
  if (key === 'danmaku') applyDm();
  if (key === 'dmOpacity' || key === 'dmSize' || key === 'dmSpeed' || key === 'dmArea') applyDmStyle();
  if (key === 'p2p') syncGear();
});

/* ---------------- 播放器：mp4 直连；m3u8 用原生或按需加载 hls.js ---------------- */

let hls = null;
let hlsLoading = null;
let lastBufferQualityStep = 0;

function applyHlsRuntimeConfig() {
  if (!hls) return
  const cfg = hlsBufferConfig(rate);
  if (hls.config) {
    hls.config.maxBufferLength = cfg.maxBufferLength;
    hls.config.maxMaxBufferLength = cfg.maxMaxBufferLength;
  }
  if (!(rate > 1.5) && hls.autoLevelCapping !== -1) hls.autoLevelCapping = -1;
}

function bufferAheadSeconds() {
  const ct = Number(video.currentTime) || 0;
  let end = ct;
  try {
    const buffered = video.buffered;
    for (let i = 0; i < buffered.length; i++) {
      const start = buffered.start(i);
      const stop = buffered.end(i);
      if (stop < end - 0.01) continue
      if (start > end + 0.25) break
      end = Math.max(end, stop);
    }
  } catch {}
  return Math.max(0, end - ct)
}

function maybeAdaptHlsQuality() {
  if (!hls || !(rate > 1.5) || !Array.isArray(hls.levels) || hls.levels.length < 2) return
  const now = Date.now();
  const currentLevel = Number.isInteger(hls.currentLevel) && hls.currentLevel >= 0
    ? hls.currentLevel
    : Number.isInteger(hls.loadLevel) && hls.loadLevel >= 0 ? hls.loadLevel : 0;
  const step = nextBufferQualityCap({
    cap: hls.autoLevelCapping,
    levelCount: hls.levels.length,
    currentLevel,
    bufferAhead: bufferAheadSeconds(),
    rate,
    now,
    lastActionAt: lastBufferQualityStep,
  });
  if (step.action === 'down' || step.action === 'up') {
    hls.autoLevelCapping = step.cap;
    lastBufferQualityStep = now;
    updateQuality();
  }
}

function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls)
  if (!hlsLoading) {
    // hls.js 打包进本站（npm 依赖动态 import），不再从 jsdelivr 拉。
    hlsLoading = __vitePreload(() => import('./hls-BhDEn2Au.js'),true?[]:void 0).then((m) => {
      window.Hls = m.default || m;
      return window.Hls
    });
  }
  return hlsLoading
}

const isHlsUrl = (value) => /\.m3u8(\?|$)/i.test(String(value || ''));

function attach(url, kind = '', onFatal = () => {}, onAttached = () => {}) {
  const attempt = ++playbackAttemptId;
  // 换源/换集就重新计进度：上一集停在 500 秒，下一集从头开始不能被当成「在播」。
  lastAdvanceAt = 0;
  lastAdvancePosition = -1;
  if (hls) {
    hls.destroy();
    hls = null;
  }
  video.preload = 'auto';
  video.removeAttribute('src');
  video.load();
  if (!url) return
  const isHlsSource = kind === 'hls' || isHlsUrl(url);
  const canPlayNativeHls = isHlsSource && !!video.canPlayType('application/vnd.apple.mpegurl');
  // 有 MSE 的非 Apple 平台优先 hls.js：Chromium 对 HLS 只回 canPlayType='maybe'，走原生会报
  // 跨域 Range 不允许；hls.js 不支持时（isSupported 为假/加载失败）再回落原生（若有）。
  // iOS/Safari 由 shouldPreferHlsJs 排除，保持原生 HLS 老行为。
  if (isHlsSource && shouldPreferHlsJs({
    hasMediaSource: typeof window.MediaSource !== 'undefined',
    hasManagedMediaSource: typeof window.ManagedMediaSource !== 'undefined',
    userAgent: navigator.userAgent || '',
  })) {
    loadHls()
      .then((Hls) => {
        if (attempt !== playbackAttemptId) return
        if (!Hls?.isSupported()) throw new Error('HLS unsupported')
        hls = new Hls({ ...hlsBufferConfig(rate) });
        hls.on(Hls.Events.ERROR, (_e, data) => { if (attempt === playbackAttemptId && data?.fatal) onFatal(); });
        hls.on(Hls.Events.MEDIA_ATTACHED, () => {
          if (attempt !== playbackAttemptId) return
          applyRate();
          onAttached();
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      })
      .catch(() => {
        if (attempt !== playbackAttemptId) return
        if (canPlayNativeHls) {
          video.src = url;
          video.load();
          applyRate();
          onAttached();
          return
        }
        onFatal();
      });
    return
  }
  video.src = url;
  video.load();
  applyRate();
  onAttached();
}

/* ---------------- 线路数据 ---------------- */

async function ensureLines(epIdx) {
  if (linesByEp.has(Number(epIdx))) return
  await proxyReady;
  if (linesByEp.has(Number(epIdx))) return
  const j = await fetchLines(show.id, epIdx).catch(() => null);
  if (j) mergeLineOptions(epIdx, j.options);
}

// 快取起播返回的线路列表只是「库里已验证的部分线路」：标记出来，
// 换线前补拉一次完整列表，避免把「库里没有这条线」当成「这一集没有这条线」。
const lineListState = new Map();

function markLineListPartial(epIdx) {
  const key = Number(epIdx);
  const state = lineListState.get(key) || { partial: false, promise: null };
  lineListState.set(key, { ...state, partial: true });
}

async function refreshLineList(epIdx) {
  const key = Number(epIdx);
  const state = lineListState.get(key) || { partial: false, promise: null };
  if (state.promise) return state.promise
  const promise = (async () => {
    await proxyReady;
    const j = await fetchLines(show.id, key).catch(() => null);
    if (j) {
      mergeLineOptions(key, j.options);
      lineListState.set(key, { partial: false, promise: null });
    } else {
      lineListState.set(key, { partial: true, promise: null });
    }
  })();
  lineListState.set(key, { ...state, promise });
  return promise
}

function currentEpIdx() {
  return Number(document.querySelector('.ep.on')?.dataset.ep ?? eps[0]?.idx ?? 0)
}

// 当前这一集真正解析出的源地址（/api/play 返回、attach 用的那个）。
// hls.js 播放时 video.currentSrc 是 blob: 地址，下载绝不能用它。
let currentSource = { url: '', kind: '', label: '' };

function mediaUrl() {
  if (isUsableMediaUrl(currentSource.url)) return currentSource.url
  const ep = eps.find((e) => Number(e.idx) === currentEpIdx());
  return isUsableMediaUrl(ep?.url) ? ep.url : ''
}

function downloadName() {
  const url = mediaUrl();
  const match = /\.(mp4|m4v|mov|mkv|ts)(?:[?#]|$)/i.exec(url || '');
  const ext = match ? `.${match[1].toLowerCase()}` : '.mp4';
  return episodeDownloadName({ title: show.title, episodeLabel: epLabel(currentEpIdx()), ext })
}


/* ---------------- 网页批量下载（选集面板 + 队列浮窗） ----------------
   只在普通浏览器里出现：App 内 dl 已在上面的处理器里交给原生，这里不会被调用。
   每集在轮到它时才解析地址（直链会过期）；队列同时上限 2/3 集（默认 3）；
   全页分片总并发由共享闸限制在 8 以内。切集/换线路播放不影响在跑的队列。 */

let downloadQueue = null;
let downloadDirHandle = null;
let downloadPanelEl = null;
let downloadListEl = null;
let downloadIdleNotifiedFor = '';
const webSegmentLimiter = createSegmentLimiter(8);
const completedDownloadKeys = new Set();

function webDownloadConcurrency() {
  try {
    const saved = Number(localStorage.getItem('kj-web-dl-concurrency'));
    return saved === 2 ? 2 : 3
  } catch { return 3 }
}

function dlTaskState(epIdx) {
  const key = `${show.id}:${Number(epIdx)}`;
  const task = downloadQueue?.snapshot().find((t) => t.key === key);
  if (task && ['queued', 'running', 'done', 'handed-off'].includes(task.status)) return task.status
  if (completedDownloadKeys.has(key)) return 'done'
  return ''
}

async function nextSourceForEpisode(epIdx, triedLabels) {
  await ensureLines(epIdx).catch(() => null);
  const options = rankPlayableLines(lineOptions(epIdx), { targetQuality: actualQuality || 1080 })
    .filter((o) => !triedLabels.has(o.label) && o.status !== 'dead' && o.status !== 'dup');
  for (const candidate of options) {
    const resolved = await resolvePlay(show.id, epIdx, lineKeyOf(candidate), { strict: true }).catch(() => null);
    if (resolved?.url && !resolved.error) {
      return { url: resolved.url, kind: resolved.kind || '', label: candidate.label }
    }
  }
  return null
}

async function resolveEpisodeSource(task) {
  const preferred = task.preferredLine || '';
  const resolved = await resolvePlay(show.id, task.epIdx, preferred, preferred ? { strict: true } : { quality: 1080 }).catch(() => null);
  if (!resolved?.url || resolved.error) throw new Error(resolved?.error === 'login_required' ? '这一集需要登录/会员' : '这一集暂时取不到地址')
  const option = lineOptions(task.epIdx).find((o) => o.provider === resolved.provider);
  return {
    url: resolved.url,
    kind: resolved.kind || '',
    label: option?.label || resolved.provider || task.lineLabel || '',
  }
}

async function runQueuedEpisode(task, { signal, source, onProgress, resolveLimiter, onSourceLabel }) {
  const result = await downloadEpisode(source, {
    title: show.title,
    episodeLabel: task.label,
    signal,
    segmentLimiter: webSegmentLimiter,
    resolveLimiter,
    sinkFactory: downloadDirHandle ? createDirectorySinkFactory(downloadDirHandle) : undefined,
    confirmLargeDownload: (size) => window.confirm(`这一集约 ${(size / 1048576).toFixed(0)} MB，下载可能占用较多内存，继续吗？`),
    nextSource: (tried) => nextSourceForEpisode(task.epIdx, tried),
    reResolve: async () => {
      const resolved = await resolvePlay(show.id, task.epIdx, task.preferredLine || '', task.preferredLine ? { strict: true } : {}).catch(() => null);
      return resolved?.url ? { url: resolved.url, kind: resolved.kind || '', label: task.lineLabel } : null
    },
    onProgress,
    onSourceLabel,
    onStatus: (text) => showToast(text),
  });
  if (result?.delegated) throw new Error('已交给 App 下载')
  if (result?.needsUserClick) showToast('片源不允许网页直接拉取，直链已备好，请在下载列表点「点击直链下载」');
  else if (result?.format === 'ts') showToast(`已存为 .ts 文件：${result.fileName}`);
  return result
}

function renderDownloadList(tasks) {
  if (!downloadListEl) {
    downloadListEl = document.createElement('div');
    downloadListEl.className = 'web-dl-list';
    document.body.appendChild(downloadListEl);
    downloadListEl.addEventListener('click', (event) => {
      const cancelBtn = event.target.closest('[data-dl-cancel]');
      const retryBtn = event.target.closest('[data-dl-retry]');
      if (event.target.closest('[data-dl-cancel-all]')) downloadQueue?.cancelAll();
      else if (event.target.closest('[data-dl-close]')) downloadListEl.hidden = true;
      else if (cancelBtn) downloadQueue?.cancel(cancelBtn.dataset.dlCancel);
      else if (retryBtn) downloadQueue?.retry(retryBtn.dataset.dlRetry);
    });
  }
  downloadListEl.hidden = false;
  const speedText = (bps) => (bps > 1048576 ? `${(bps / 1048576).toFixed(1)} MB/s` : `${Math.round((bps || 0) / 1024)} KB/s`);
  const statusText = (t) => {
    const line = t.lineLabel ? ` · ${t.lineLabel}` : '';
    if (t.status === 'queued') return `排队中${line}`
    if (t.status === 'running') return `${t.percent}% · ${speedText(t.speedBps)}${line}`
    if (t.status === 'done') return `已完成${line}`
    if (t.status === 'handed-off') return `直链待下载（片源不允许网页直拉，点直链才开始）${line}`
    if (t.status === 'failed') return `失败：${t.error || '稍后再试'}${line}`
    if (t.status === 'cancelled') return '已取消'
    return t.status
  };
  downloadListEl.innerHTML = `
    <div class="web-dl-list-head"><b>下载列表</b>
      <button type="button" data-dl-cancel-all>全部取消</button>
      <button type="button" data-dl-close aria-label="收起">×</button>
    </div>
    ${tasks.map((t) => `<div class="web-dl-row">
      <span class="web-dl-row-label">${esc$1(t.label)}${t.status === 'running' ? ` <i>${t.percent}%</i>` : ''}</span>
      <span class="web-dl-row-status">${esc$1(statusText(t))}</span>
      ${['queued', 'running'].includes(t.status) ? `<button type="button" data-dl-cancel="${esc$1(t.id)}">取消</button>` : ''}
      ${t.status === 'handed-off' && t.nativeUrl ? `<a class="web-dl-direct" href="${esc$1(t.nativeUrl)}"${t.fileName ? ` download="${esc$1(t.fileName)}"` : ''} target="_blank" rel="noopener">点击直链下载</a>` : ''}
      ${['failed', 'cancelled', 'handed-off'].includes(t.status) ? `<button type="button" data-dl-retry="${esc$1(t.id)}">重试</button>` : ''}
    </div>`).join('')}`;
  for (const task of tasks) {
    if (task.status === 'done') completedDownloadKeys.add(task.key);
    void upsertDownloadRecord({
      key: task.key,
      showId: show.id,
      epIdx: task.epIdx,
      title: show.title,
      label: task.label,
      fileName: task.fileName || '',
      size: task.result?.size || 0,
      poster: show.poster || '',
      status: task.status,
      percent: task.percent || 0,
      error: task.error || '',
    });
  }
  if (downloadQueue && !downloadQueue.busy && tasks.length) {
    const signature = tasks.map((t) => `${t.key}:${t.status}`).join('|');
    if (downloadIdleNotifiedFor !== signature) {
      downloadIdleNotifiedFor = signature;
      const done = tasks.filter((t) => t.status === 'done').length;
      if (done) showToast(`下载完成 ${done} 集`);
      const handed = tasks.filter((t) => t.status === 'handed-off').length;
      if (handed) showToast(`已备好直链 ${handed} 集，点下载列表里的直链下载（还没开始下载）`);
    }
  }
}

function ensureDownloadQueue() {
  if (downloadQueue) return downloadQueue
  downloadQueue = new EpisodeDownloadQueue({
    concurrency: webDownloadConcurrency(),
    resolveSource: resolveEpisodeSource,
    downloadOne: runQueuedEpisode,
    onChange: renderDownloadList,
  });
  window.addEventListener('beforeunload', (event) => {
    if (downloadQueue?.busy) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  return downloadQueue
}

async function openEpisodeDownloadPanel() {
  if (detectDownloadHost() !== 'browser') return
  let signedIn = false;
  try { signedIn = !!localStorage.getItem('kj-auth-token'); } catch {}
  if (!signedIn) {
    showToast('登录后才能下载本集');
    document.querySelector('[data-action="login"]')?.click();
    return
  }
  if (!downloadPanelEl) {
    downloadPanelEl = document.createElement('div');
    downloadPanelEl.className = 'web-dl-panel';
    downloadPanelEl.hidden = true;
    document.body.appendChild(downloadPanelEl);
  }
  const panel = downloadPanelEl;
  const currentIdx = currentEpIdx();
  const concurrency = webDownloadConcurrency();
  const row = (e) => {
    const state = dlTaskState(e.idx);
    const mark = state === 'done' ? '已下过' : state === 'running' || state === 'queued' ? '正在下' : state === 'handed-off' ? '直链待下载' : '';
    const disabled = state && state !== 'handed-off' ? ' disabled' : '';
    return `<label class="web-dl-ep"><input type="checkbox" value="${e.idx}"${Number(e.idx) === Number(currentIdx) && !state ? ' checked' : ''}${disabled}> ${esc$1(e.label)}${mark ? ` <em>${mark}</em>` : ''}</label>`
  };
  panel.innerHTML = `
    <div class="web-dl-card" role="dialog" aria-label="下载选集">
      <div class="web-dl-head"><b>下载</b><button type="button" data-dl-panel-close aria-label="关闭">×</button></div>
      <p class="web-dl-note">当前集默认勾选，可多选；已下过或正在下的集不会重复排队，「直链待下载」的集可重新排队或点直链。</p>
      <label class="web-dl-conc">同时下载
        <select data-dl-concurrency>
          <option value="2"${concurrency === 2 ? ' selected' : ''}>2 集</option>
          <option value="3"${concurrency === 3 ? ' selected' : ''}>3 集</option>
        </select>
      </label>
      <div class="web-dl-eps">${eps.filter(isDownloadableEpisode).map(row).join('')}</div>
      <div class="web-dl-foot">
        <span data-dl-count></span>
        <button type="button" data-dl-start class="web-dl-start"></button>
      </div>
    </div>`;
  const countEl = panel.querySelector('[data-dl-count]');
  const startBtn = panel.querySelector('[data-dl-start]');
  const refreshCount = () => {
    const n = panel.querySelectorAll('.web-dl-eps input:not(:disabled):checked').length;
    countEl.textContent = `已选 ${n} 集`;
    startBtn.textContent = `开始下载（${n} 集）`;
  };
  panel.querySelector('[data-dl-concurrency]')?.addEventListener('change', (event) => {
    const value = event.target.value === '2' ? 2 : 3;
    try { localStorage.setItem('kj-web-dl-concurrency', String(value)); } catch {}
    downloadQueue?.setConcurrency(value);
  });
  panel.addEventListener('change', refreshCount);
  panel.querySelector('[data-dl-panel-close]')?.addEventListener('click', () => { panel.hidden = true; });
  startBtn.addEventListener('click', async () => {
    const selected = [...panel.querySelectorAll('.web-dl-eps input:not(:disabled):checked')].map((input) => Number(input.value));
    if (!selected.length) { showToast('先选一集'); return }
    const concSelect = panel.querySelector('[data-dl-concurrency]');
    let concurrencyWanted = concSelect?.value === '2' ? 2 : 3;
    downloadDirHandle = null;
    // 写权限必须在点击「开始下载」当下拿：浏览器保存/目录选择器只认用户手势，
    // 队列异步跑起来后（解析要等网络）再弹必失败。单集也先选目录——选中的
    // 目录句柄全程复用，每集在该目录里写文件；用户取消选目录就什么都不排队。
    downloadDirHandle = await getSaved('directory').catch(() => null);
    if (downloadDirHandle) {
      const permission = await downloadDirHandle.queryPermission?.({ mode: 'readwrite' }).catch(() => 'denied');
      if (permission !== 'granted') downloadDirHandle = null;
    }
    if (!downloadDirHandle && typeof window.showDirectoryPicker === 'function') {
      try {
        downloadDirHandle = await pickDownloadDirectory(window);
        if (downloadDirHandle) await setSaved('directory', downloadDirHandle);
      } catch (error) {
        if (error?.name === 'AbortError') return
        downloadDirHandle = null;
      }
    }
    if (selected.length > 1 && !downloadDirHandle) {
      concurrencyWanted = 1;
      showToast('这个浏览器只能一集一集下');
    }
    const queue = ensureDownloadQueue();
    queue.setConcurrency(concurrencyWanted);
    try { localStorage.setItem('kj-web-dl-concurrency', String(concSelect?.value === '2' ? 2 : 3)); } catch {}
    panel.hidden = true;
    const isCurrent = (epIdx) => Number(epIdx) === Number(currentEpIdx());
    queue.enqueue(selected.map((epIdx) => {
      const ep = eps.find((e) => Number(e.idx) === Number(epIdx));
      return {
        key: `${show.id}:${Number(epIdx)}`,
        showId: show.id,
        title: show.title,
        epIdx: Number(epIdx),
        label: ep?.label || epLabel(epIdx),
        lineLabel: isCurrent(epIdx) ? currentSource.label : '',
        preferredLine: isCurrent(epIdx) ? currentLineKey : '',
      }
    }));
    renderDownloadList(queue.snapshot());
  });
  refreshCount();
  panel.hidden = false;
}

/* ---------------- 播放主流程 ---------------- */

let skipInfo = null;
let skipDone = { intro: false, outro: false };
let playGeneration = 0;
let playbackAttemptId = 0;
let playRequest = null;
let pending = false;
let playbackWanted = false;
let switchingAutomatically = false;
let switchingGeneration = null;
let activeEpisode = null;
let mediaStarted = false;
let actualQuality = 0;
let stallState = null;
let stallTimer = null;
let nextTarget = null;
let nextCancelledFor = null;
const failedLines = new Set();
let playbackAttemptResultSent = false;
let activeAttemptId = '';
const MAX_AUTO_ALTERNATIVES = 4;
const nextCue = document.getElementById('nextCue');
const nextCueText = document.getElementById('nextCueText');

function clearNextCue() {
  nextTarget = null;
  if (nextCue) nextCue.hidden = true;
}

function scheduleNextEpisode() {
  const current = currentEpIdx();
  const next = !pending && mediaStarted && activeEpisode === current && show.cat !== 'movie' && nextEpisodeAfter(eps, current);
  if (!next || !shouldShowNextCue({ duration: video.duration, currentTime: video.currentTime, current, cancelled: nextCancelledFor })) {
    clearNextCue();
    return
  }
  if (nextTarget !== Number(next.idx)) {
    clearNextCue();
    nextTarget = Number(next.idx);
    nextCueText.textContent = `即将播放${next.label || epLabel(next.idx)}`;
    nextCue.hidden = false;
  }
}

document.getElementById('nextPlayNow')?.addEventListener('click', () => {
  const current = currentEpIdx();
  const target = nextTarget;
  clearNextCue();
  if (target != null && current === activeEpisode && nextCancelledFor !== current) {
    nextCancelledFor = current;
    void play(target, true, '', { fromEpisode: current });
  }
});
document.getElementById('nextCancel')?.addEventListener('click', () => {
  nextCancelledFor = currentEpIdx();
  clearNextCue();
});

function resetStallCheck() {
  stallState = null;
  clearTimeout(stallTimer);
  stallTimer = null;
}

function scheduleStallCheck(generation) {
  clearTimeout(stallTimer);
  stallTimer = setTimeout(() => {
    const suspended = generation !== playGeneration || pending || video.paused || document.visibilityState === 'hidden' || video.seeking || dragging || document.pictureInPictureElement;
    stallState = sampleStall(stallState, { now: Date.now(), position: video.currentTime || 0, suspended });
    if (stallState?.expired) void switchToNextLine(generation);
    else if (!suspended) scheduleStallCheck(generation);
  }, 1_000);
}

async function switchToNextLine(generation = playGeneration, { afterRefresh = false } = {}) {
  if (generation !== playGeneration || switchingAutomatically || !playbackWanted ||
      document.visibilityState === 'hidden' || video.seeking || dragging || document.pictureInPictureElement) return
  pending = false;
  // 只排除「当前这一条线」（provider|label），同 provider 的其他语言版本仍可尝试。
  failedLines.add(currentLineKey || `${currentProvider}|`);
  // 从算候选这一刻就占住换线锁：补拉列表最多要等 8 秒，两次恢复若都等到这里结束，
  // 会各自对同一条备用线发一次严格解析（2026-11-22 审核 P1-2）。
  switchingAutomatically = true;
  switchingGeneration = generation;
  try {
    const epIdx = currentEpIdx();
    // 这一集的清单如果只是快取起播带回的「库里已验证线路」，换线时要补拉完整清单。
    // 补拉与换线并行：已经有候选就立刻换线；只有零候选时才在下面有界等待。
    const partial = Boolean(lineListState.get(Number(epIdx))?.partial);
    const refresh = partial && !afterRefresh ? refreshLineList(epIdx) : null;
    // 候选规则（含「手选后不换语言」）放在 player-policy 里，单测覆盖同一条调用链。
    const autoSwitch = () => autoSwitchCandidates(lineOptions(epIdx), {
      currentKey: currentLineKey,
      currentProvider,
      failed: failedLines,
      manualKey: manualLineKey,
    });
    let candidates = autoSwitch();
    const plan = autoSwitchPlan({
      candidateCount: candidates.length,
      partial,
      afterRefresh,
    });
    if (plan === 'await-refresh') {
      await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, 8_000))]);
      if (generation !== playGeneration) return
      candidates = autoSwitch();
    }
    // 手上的候选（可能只是快取里的那几条）全试过仍失败、或等完窗口仍没有候选时，
    // 补拉可能带回还没试过的新线路：只要还没真的播起来，就挂一次「补拉回来再试」，
    // 不能提示完「所有线路失败」就永不重试（2026-11-22 审核 P1-1）。
    const scheduleRetryAfterRefresh = () => {
      if (!refresh || !shouldScheduleRefreshRetry({ partial, afterRefresh })) return false
      void refresh.then(() => {
        if (generation !== playGeneration) return
        // 缓冲卡死时 paused=false 但进度不动，不能被当成已恢复（2026-11-22 审核 P1-2）。
        const resumed = playbackResumed({ paused: video.paused, ended: video.ended, advancing: playbackAdvancing() });
        if (shouldRetrySwitchAfterRefresh({ wanted: playbackWanted, switching: switchingAutomatically, playing: resumed })) {
          void switchToNextLine(generation, { afterRefresh: true });
        }
      });
      return true
    };
    if (!candidates.length) {
      if (!afterRefresh) {
        if (scheduleRetryAfterRefresh()) {
          sayPlayStatus('正在重新获取线路列表…');
        } else if (manualLineKey) {
          const failedLabel = lineLabelOfKey(manualLineKey) || '所选';
          sayPlayStatus(`所选线路「${failedLabel}」播放失败，不会自动换成其他语言版本，请手动选择其他线路。`);
        } else {
          sayPlayStatus('当前集的其他线路也不可用，请手动选择线路。');
        }
      }
      return
    }
    const oldTime = video.currentTime || 0;
    const wasPlaying = playbackWanted;
    const requestedProviders = new Set(candidates.map((option) => option.provider));
    const ordered = rankPlayableLines(candidates, { preferred: lastSuccessfulProvider, targetQuality: actualQuality || 1080 });
    for (const candidate of ordered.slice(0, MAX_AUTO_ALTERNATIVES)) {
      if (generation !== playGeneration || !playbackWanted) return
      const controller = new AbortController();
      playRequest = controller;
      const result = await resolvePlay(show.id, currentEpIdx(), candidate.key || candidate.provider, { quality: actualQuality, strict: true, signal: controller.signal }).catch(() => null);
      if (playRequest === controller) playRequest = null;
      if (generation !== playGeneration || !playbackWanted) return
      if (!result?.url || result.error || result.provider !== candidate.provider || !requestedProviders.has(result.provider)) {
        failedLines.add(lineKeyOf(candidate));
        continue
      }
      currentProvider = candidate.provider;
      currentLineKey = candidate.key || lineKeyOf(candidate);
      currentSource = { url: result.url, kind: result.kind || '', label: candidate.label || '' };
      const switched = await new Promise((resolve) => {
        let metadataReady = false;
        let started = false;
        let settled = false;
        const onMetadata = () => {
          if (generation !== playGeneration || !playbackWanted) return finish(false)
          metadataReady = true;
          video.currentTime = Math.min(oldTime, Math.max(0, (video.duration || oldTime + 1) - 1));
          applyRate();
          if (wasPlaying) startPlayback();
          else finish(true);
        };
        const onPlaying = () => { started = true; finish(true); };
        const finish = (ok) => {
          if (settled) return
          settled = true;
          clearTimeout(timeout);
          video.removeEventListener('playing', onPlaying);
          video.removeEventListener('error', onError);
          video.removeEventListener('loadedmetadata', onMetadata);
          resolve(ok && (started || !wasPlaying && metadataReady));
        };
        const onError = () => finish(false);
        const timeout = setTimeout(() => {
          finish(false);
          if (generation === playGeneration && playbackWanted && !playbackAttemptResultSent) {
            failedLines.add(lineKeyOf(candidate));
            playbackAttemptResultSent = true;
            void reportPlaybackResult(show.id, candidate.provider, false, activeAttemptId);
          }
        }, 8_000);
        video.addEventListener('playing', onPlaying, { once: true });
        video.addEventListener('error', onError, { once: true });
        video.addEventListener('loadedmetadata', onMetadata, { once: true });
        currentProvider = candidate.provider;
        activeAttemptId = result.attemptId || '';
        playbackAttemptResultSent = false;
        attach(result.url, result.kind, () => finish(false), () => {
          if (generation !== playGeneration) return finish(false)
          if (video.readyState >= 1) onMetadata();
        });
      });
      if (generation !== playGeneration) return
      if (!switched) {
        failedLines.add(lineKeyOf(candidate));
        if (playbackWanted && !playbackAttemptResultSent) {
          playbackAttemptResultSent = true;
          void reportPlaybackResult(show.id, candidate.provider, false, activeAttemptId);
        }
        continue
      }
      mediaStarted = true;
      if (!playbackAttemptResultSent) {
        playbackAttemptResultSent = true;
        void reportPlaybackResult(show.id, currentProvider, true, activeAttemptId);
      }
      lastSuccessfulProvider = currentProvider;
      actualQuality = Number(result.quality || 0);
      try { localStorage.setItem(`kj-line:${show.id}`, currentProvider); } catch {}
      updateQuality();
      renderLineList();
      mergeLineOptions(epIdx, result.options);
      skipInfo = result.skip || skipInfo;
      resetStallCheck();
      if (wasPlaying) startPlayback();
      sayPlayStatus(`已自动切换到 ${candidate.label} 线路`);
      return
    }
    if (scheduleRetryAfterRefresh()) {
      sayPlayStatus('当前线路都不可用，正在重新获取线路列表…');
    } else {
      sayPlayStatus('当前集所有可用线路均播放失败，请手动选择线路。');
    }
  } finally {
    if (switchingGeneration === generation) {
      switchingAutomatically = false;
      switchingGeneration = null;
      resetStallCheck();
      if (playing()) scheduleStallCheck(generation);
    }
  }
}

async function play(idx, autoplay = true, requestedLine = '', { fromEpisode = null, preferred = '' } = {}) {
  const ep = eps.find((e) => Number(e.idx) === Number(idx)) || eps[0];
  if (!ep) return
  const sameEpisode = Number(ep.idx) === activeEpisode;
  // 手选线路只在这一次播放内生效；换集或普通播放时清空，恢复自动选线。
  manualLineKey = requestedLine ? String(requestedLine) : '';
  const resumeAt = sameEpisode ? video.currentTime : resumeIdx != null && Number(ep.idx) === Number(resumeIdx) ? resumeTime : 0;
  if (video.currentTime > 0 && mediaStarted && activeEpisode != null) {
    void saveProgress({ showId: show.id, idx: activeEpisode, position: video.currentTime, duration: video.duration || null }, { force: true });
  }
  const generation = ++playGeneration;
  playRequest?.abort();
  playRequest = new AbortController();
  const requestSignal = playRequest.signal;
  pending = true;
  playbackWanted = autoplay;
  playbackAttemptResultSent = false;
  activeAttemptId = '';
  switchingAutomatically = false;
  switchingGeneration = null;
  attach('');
  if (!sameEpisode) currentSource = { url: '', kind: '', label: '' };
  playbackWanted = autoplay;
  activeEpisode = null;
  mediaStarted = false;
  lastSavedSecond = -10;
  if (!sameEpisode) nextCancelledFor = null;
  resetStallCheck();
  failedLines.clear();
  clearNextCue();
  if (!requestedLine) preferred = preferred || lastSuccessfulProvider;
  skipDone = { intro: false, outro: false };
  clearPlayStatus();
  paintEpSelection(ep.idx);
  if (!requestedLine && !preferred) {
    try { preferred = localStorage.getItem(`kj-line:${show.id}`) || ''; } catch {}
  }
  await proxyReady;
  if (generation !== playGeneration) return
  const fresh = await resolvePlay(show.id, ep.idx, requestedLine, {
    // 手选线路严格按点的这一条解析，粤语失败就提示不可用，不回退到普通话。
    ...lineRequestOptions(requestedLine),
    quality: fromEpisode == null && !sameEpisode ? 1080 : actualQuality || 1080,
    preferred,
    signal: requestSignal,
  }).catch(() => null);
  if (generation !== playGeneration) return
  if (playRequest?.signal === requestSignal) playRequest = null;
  // 快取起播的线路列表可能只是库里已验证的那几条：先补拉一次完整列表（后台进行，不挡起播）。
  if (needsFullLineList(fresh)) {
    const partial = Boolean(fresh?.optionsPartial);
    if (partial) markLineListPartial(ep.idx);
    void (partial ? refreshLineList(ep.idx) : ensureLines(ep.idx)).then(() => {
      if (generation === playGeneration) renderLineList();
    });
  }
  if (!fresh) {
    pending = false;
    if (playRequest?.signal === requestSignal) playRequest = null;
    resetStallCheck();
    if (generation === playGeneration) sayPlayStatus('本集没有通过真实首片验证的可用线路，请稍后重试。');
    return
  }
  if (fresh?.error === 'login_required') {
    pending = false;
    if (playRequest?.signal === requestSignal) playRequest = null;
    sayPlayStatus('这一集在原站是会员片源，匿名拿不到地址。换一部标着「可播放」的片子就能直接看。');
    return
  }
  const url = fresh.url;
  const manualLineLabel = requestedLine
    ? lineOptions(ep.idx).find((option) => lineKeyOf(option) === requestedLine)?.label || requestedLine.split('|').slice(1).join('|')
    : '';
  const manualLineTip = `所选线路「${manualLineLabel || requestedLine}」暂不可用，请换一条线路。`;
  if (fresh?.error) {
    pending = false;
    if (playRequest?.signal === requestSignal) playRequest = null;
    sayPlayStatus(requestedLine ? manualLineTip : '这一集的片源暂时取不到（线路维护或需要会员），换一集或换一部试试。');
    return
  }
  if (!url) {
    pending = false;
    if (playRequest?.signal === requestSignal) playRequest = null;
    sayPlayStatus(requestedLine ? manualLineTip : '这一集暂时取不到片源（可能是会员片源或线路维护），换一集或换一部试试。');
    return
  }
  activeEpisode = Number(ep.idx);
  if (fresh?.provider) currentProvider = fresh.provider;
  currentSource = { url, kind: fresh.kind || '', label: lineKeyOf({ provider: fresh.provider, label: fresh.line }) };
  currentLineKey = fresh?.line != null ? `${fresh.provider}|${fresh.line}` : '';
  activeAttemptId = fresh.attemptId || '';
  actualQuality = Number(fresh.quality || 0);
  mergeLineOptions(ep.idx, fresh.options);
  updateQuality();
  renderLineList();
  clearPlayStatus();
  const sourceAttempt = playbackAttemptId + 1;
  attach(url, fresh.kind, () => {
    if (generation === playGeneration) {
      failedLines.add(currentLineKey || `${currentProvider}|`);
      void switchToNextLine(generation);
    }
  }, () => {
    if (generation !== playGeneration) return
    pending = false;
    if (autoplay) startPlayback();
    else resetStallCheck();
  });
  const markPlaybackFailure = () => {
    if (generation !== playGeneration || sourceAttempt !== playbackAttemptId || mediaStarted || !playbackWanted || playbackAttemptResultSent) return
    playbackAttemptResultSent = true;
    void reportPlaybackResult(show.id, currentProvider, false, activeAttemptId);
  };
  const startFailureTimer = setTimeout(() => {
    markPlaybackFailure();
    if (generation === playGeneration && playbackWanted && !mediaStarted) void switchToNextLine(generation);
  }, 12_000);
  video.addEventListener('playing', () => {
    if (generation !== playGeneration || sourceAttempt !== playbackAttemptId) return
    clearTimeout(startFailureTimer);
    if (!playbackWanted) {
      video.pause();
      return
    }
    mediaStarted = true;
    remember(ep.idx);
    if (!playbackAttemptResultSent) {
      playbackAttemptResultSent = true;
      void reportPlaybackResult(show.id, currentProvider, true, activeAttemptId);
    }
    lastSuccessfulProvider = fresh.provider || currentProvider;
    actualQuality = Number(video.videoHeight || fresh.quality || 0);
    try { localStorage.setItem(`kj-line:${show.id}`, currentProvider); } catch {}
    updateQuality();
    renderLineList();
  }, { once: true });
  skipInfo = fresh?.skip || null;
  loadDm(ep.idx, generation);
  if (resumeAt > 0) {
    const seekResume = () => {
      if (generation !== playGeneration || sourceAttempt !== playbackAttemptId) return
      video.currentTime = Math.min(resumeAt, Math.max(0, video.duration - 1));
    };
    if (video.readyState >= 1) seekResume();
    else video.addEventListener('loadedmetadata', seekResume, { once: true });
  }
  if (generation === playGeneration && !autoplay) {
    pending = false;
  }
  if (resumeIdx != null && Number(ep.idx) === Number(resumeIdx)) resumeTime = 0;
}

// 播放启动失败不能静默：iOS 上 play() 会被拒绝或卡住，页面却已写着「当前线路可播放」，用户看到的就是黑屏。
function startPlayback() {
  const generation = playGeneration;
  const attempt = playbackAttemptId;
  if (!playbackWanted) return
  const p = video.play();
  if (!p || typeof p.catch !== 'function') return
  p.catch((error) => {
    if (generation !== playGeneration || attempt !== playbackAttemptId || error?.name === 'AbortError') return
    if (error?.name !== 'NotAllowedError') {
      failedLines.add(currentLineKey || `${currentProvider}|`);
      if (!playbackAttemptResultSent) {
        playbackAttemptResultSent = true;
        void reportPlaybackResult(show.id, currentProvider, false, activeAttemptId);
      }
      void switchToNextLine(generation);
    }
    sayPlayStatus('播放器没有开始播放（' + (error?.name || 'Error') + '），请点一下画面重试或选择其他线路。');
  });
}

video.addEventListener('error', () => {
  if (video.error?.code === MediaError.MEDIA_ERR_ABORTED || !video.currentSrc || switchingAutomatically) return
  if (!mediaStarted && playbackWanted && !playbackAttemptResultSent) {
    playbackAttemptResultSent = true;
    void reportPlaybackResult(show.id, currentProvider, false, activeAttemptId);
  }
  if (pending) return
  void switchToNextLine(playGeneration);
});
video.addEventListener('waiting', () => {
  if (video.paused || document.visibilityState === 'hidden' || video.seeking || switchingAutomatically) return
  const generation = playGeneration;
  stallState = sampleStall(stallState, { now: Date.now(), position: video.currentTime || 0, suspended: false });
  scheduleStallCheck(generation);
});
video.addEventListener('playing', () => {
  resetStallCheck();
  scheduleStallCheck(playGeneration);
  scheduleNextEpisode();
});
video.addEventListener('ended', () => {
  const current = currentEpIdx();
  if (pending || switchingAutomatically || !mediaStarted || activeEpisode !== current || !video.ended) return
  remember(current);
  if (show.cat === 'movie' || nextCancelledFor === current) return
  const next = nextEpisodeAfter(eps, current);
  if (next) {
    nextCancelledFor = current;
    clearNextCue();
    void play(next.idx, true, '', { fromEpisode: current });
  }
});
video.addEventListener('loadedmetadata', () => {
  applyRate();
  paintProgress();
});
video.addEventListener('pause', () => {
  if (pending || switchingAutomatically) return
  playbackWanted = false;
  const active = activeEpisode;
  if (!mediaStarted || active == null || active !== currentEpIdx() || !(video.currentTime > 0)) return
  void saveProgress(
    { showId: show.id, idx: active, position: video.currentTime || 0, duration: video.duration || null },
    { force: true }
  );
});
function runSkip() {
  const t = video.currentTime || 0;
  const d = video.duration || 0;
  if (!skipInfo) return
  if (getSetting('skipIntro') && skipInfo.introEnd && !skipDone.intro && t > 0.8 && t < skipInfo.introEnd - 1) {
    skipDone.intro = true;
    video.currentTime = skipInfo.introEnd;
    showToast('已跳过片头');
    return
  }
  if (getSetting('skipOutro') && skipInfo.outroFrom && d > 0 && !skipDone.outro && d - t <= skipInfo.outroFrom) {
    skipDone.outro = true;
    const current = currentEpIdx();
    const nxt = show.cat !== 'movie' && nextCancelledFor !== current && nextEpisodeAfter(eps, current);
    if (nxt) {
      nextCancelledFor = current;
      showToast('已跳过片尾，播放下一集');
      void play(nxt.idx, true, '', { fromEpisode: current });
    }
  }
}

video.addEventListener('timeupdate', () => {
  notePlaybackAdvance();
  pumpDm();
  paintProgress();
  if (!mediaStarted || pending || switchingAutomatically || activeEpisode !== currentEpIdx()) return
  maybeAdaptHlsQuality();
  if (Number.isFinite(video.duration) && video.duration > 0) scheduleNextEpisode();
  const second = Math.floor(video.currentTime);
  if (second > 0 && second - lastSavedSecond >= 10) {
    lastSavedSecond = second;
    remember(currentEpIdx());
  }
  runSkip();
});
video.addEventListener('progress', paintProgress);

btnNext.addEventListener('click', () => {
  const cur = currentEpIdx();
  const nxt = show.cat !== 'movie' && nextEpisodeAfter(eps, cur);
  if (nxt) void play(nxt.idx, true, '', { fromEpisode: cur });
  else showToast('已经是最后一集了');
});

function remember(idx) {
  const position = video.currentTime || 0;
  const duration = video.duration || null;
  const name = epLabel(idx);
  recordWatchedShow(show.id);
  try {
    const progress = JSON.parse(localStorage.getItem('kj-progress') || '{}');
    progress[show.id] = { idx, label: name, position, duration, updated: Date.now() };
    localStorage.setItem('kj-progress', JSON.stringify(progress));
  } catch {}
  void saveProgress({ showId: show.id, idx, position, duration });
}

/* ---------------- 启动 ---------------- */

applyRate();
applyFill();
applyHQ();
applyDm();
applyDmStyle();
syncVolumeIcon();
syncGear();
syncPlayButton();
paintProgress();
paintEpSelection(startIdx);

if (!eps.length) ;

if (eps.length) {
  const initialEp = eps.find((episode) => Number(episode.idx) === Number(startIdx)) || eps[0];
  ensureLines(initialEp.idx).then(() => {
    updateQuality();
    renderLineList();
  });
  if (resumeParams.has('ep')) void play(initialEp.idx, true);
  else void play(initialEp.idx, true);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') {
    if (playing()) { resetStallCheck(); scheduleStallCheck(playGeneration); }
    return
  }
  resetStallCheck();
  if (pending || !mediaStarted || activeEpisode == null || activeEpisode !== currentEpIdx() || !(video.currentTime > 0)) return
  void saveProgress(
    { showId: show.id, idx: activeEpisode, position: video.currentTime || 0, duration: video.duration || null },
    { force: true }
  );
});
window.addEventListener('pagehide', () => void flushSavedProgress());

document.addEventListener('keydown', (event) => {
  const target = event.target;
  const onControl = target instanceof Element && (target.isContentEditable || !!target.closest('input, textarea, select, button, a, [role="button"], [role="slider"]'));
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key !== 'Escape' && !shouldHandlePlaybackShortcut({ defaultPrevented: event.defaultPrevented, onControl })) return
  if (event.key === 'Escape' && (event.defaultPrevented || (target instanceof Element && (target.isContentEditable || target.matches('input, textarea, select'))))) return
  if (event.key === ' ' || event.key.toLowerCase() === 'k') {
    event.preventDefault();
    togglePlay();
    return
  }
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return
    event.preventDefault();
    video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + (event.key === 'ArrowRight' ? 5 : -5)));
    showControls();
    return
  }
  if (event.key.toLowerCase() === 'f') {
    event.preventDefault();
    toggleFullscreen();
  }
  if (event.key === 'Escape') {
    if (webFull) setWebFull(false);
    closePops();
    plEps.hidden = true;
  }
});

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function whenDomReady(fn) {
  if (document.querySelector('.pw')) {
    fn();
    return
  }
  const app = document.getElementById('app');
  if (!app) return
  const observer = new MutationObserver(() => {
    if (!document.querySelector('.pw')) return
    observer.disconnect();
    fn();
  });
  observer.observe(app, { childList: true, subtree: true });
}

function ensureTopbar(app) {
  if (document.getElementById('hboNav')) return
  app.insertAdjacentHTML('afterbegin', hboTopbar({ active: '', sidebarActive: 'history' }));
}

function logoUrl(show) {
  const raw = String(show?.logo || show?.logo_zh || show?.logo_en || '').trim();
  return /^https?:\/\//i.test(raw) || /^data:image\//i.test(raw) ? raw : ''
}

function readDetailInfo(pw) {
  const titleEl = pw.querySelector('.pw-title');
  const title = (titleEl?.childNodes?.[0]?.textContent || titleEl?.textContent || '').replace(/›/g, '').trim();
  const metaEl = pw.querySelector('.pw-meta');
  const metaText = metaEl ? metaEl.textContent.replace(/热度\s*\d+\s*万\s*·?\s*/, '').trim() : '';
  const simple = pw.querySelector('[data-pw-row] span') ? '' : '';
  const episodeCount = document.querySelectorAll('#pwEpList .ep').length;
  const synopsis = [...pw.querySelectorAll('.pw-crow')].find((row) => row.querySelector('span')?.textContent === '简介')?.querySelector('b')?.textContent || '';
  const parts = metaText.split('·').map((part) => part.trim()).filter(Boolean);
  const year = parts.find((part) => /^(19|20)\d{2}$/.test(part)) || '';
  const genres = parts.filter((part) => part !== year && !/大陆|中国|美国|日本|韩国|英国|法国|香港|台湾/.test(part)).slice(0, 2);
  return { id: new URLSearchParams(location.search).get('id') || '', title, metaText, synopsis, episodeCount, actors: [], year, genres, simple }
}

function titleLockup(info) {
  const logo = logoUrl(info);
  const fallback = `<h1 class="premium-title-text"${logo ? ' hidden' : ''}>${esc(info.title)}</h1>`;
  if (!logo) return fallback
  return `<img class="premium-title-logo" src="${esc(logo)}" alt="${esc(info.title)}" onerror="this.onerror=null;this.nextElementSibling.hidden=false;" />${fallback}`
}

function detailMetaText(info) {
  const meta = [info.year || '', (info.genres || []).slice(0, 2).join(' · '), info.episodeCount ? `${info.episodeCount} 集` : '']
    .filter(Boolean)
    .join(' · ');
  return meta || info.metaText || ''
}

function detailViewTemplate(info) {
  const synopsis = info.synopsis || '暂无简介';
  return `<section class="premium-detail-view" aria-label="影片详情">
    <div class="premium-detail-copy">
      <div class="premium-title-lockup">${titleLockup(info)}</div>
      <p class="premium-detail-meta" data-premium-meta>${esc(detailMetaText(info))}</p>
      <p class="premium-detail-synopsis" data-premium-synopsis>${esc(synopsis)}</p>
      <p class="premium-detail-credits" data-premium-credits hidden></p>
      <button class="premium-synopsis-more" type="button" data-premium-expand aria-expanded="false">展开简介</button>
      <div class="premium-detail-actions">
        <button class="btn-premium-primary" type="button" data-hbo-play aria-label="播放">${icon('play', 18)}<span>播放</span></button>
        <button class="btn-premium-secondary" type="button" data-pw-act="fav">${icon('bookmark', 18)}<span>加入片单</span></button>
        <button class="btn-premium-secondary" type="button" data-pw-act="dl">${icon('download', 18)}<span>下载</span></button>
        <button class="btn-premium-more" type="button" data-premium-more aria-expanded="false">⋯<span>更多</span></button>
      </div>
      <div class="premium-more-menu" data-premium-menu hidden>
        <button type="button" data-premium-line>${icon('swap', 16)}<span>换个播放源</span></button>
        <button type="button" data-premium-cast>${icon('tv', 16)}<span>投屏</span></button>
        <button type="button" data-pw-act="share">${icon('share', 16)}<span>分享</span></button>
      </div>
    </div>
    <div class="premium-sheet" data-premium-sheet hidden>
      <div class="premium-sheet-card" role="dialog" aria-modal="true" aria-label="更多选项">
        <header class="premium-sheet-head"><span data-premium-sheet-title></span><button class="premium-sheet-x" type="button" data-premium-sheet-close aria-label="关闭">${icon('close', 18)}</button></header>
        <div class="premium-sheet-body" data-premium-sheet-body></div>
      </div>
    </div>
  </section>`
}

function addCastBackButton(castPane) {
  if (!castPane || castPane.querySelector('.hbo-cast-back')) return
  const castBack = document.createElement('button');
  castBack.className = 'hbo-cast-back';
  castBack.type = 'button';
  castBack.textContent = '‹ 返回剧集';
  castBack.addEventListener('click', () => document.querySelector('[data-pw-tab="eps"]')?.click());
  castPane.prepend(castBack);
}

function setupWatchingState(pw) {
  const player = document.getElementById('player');
  const video = document.getElementById('video');
  const guard = window.__hboDetailGuard;
  const blocked = () => !!(guard && guard.enabled && !guard.allow);
  const markWatching = () => {
    if (blocked()) return
    pw.classList.add('hbo-watching');
  };
  const syncWatching = () => {
    if (blocked()) return
    if (player?.classList.contains('is-playing')) markWatching();
  };
  if (player) new MutationObserver(syncWatching).observe(player, { attributes: true, attributeFilter: ['class'] });
  video?.addEventListener('playing', markWatching);
  syncWatching();
}

function moveToastInsidePlayer() {
  const toast = document.getElementById('toast');
  const picture = document.querySelector('.pl-picture');
  if (!toast || !picture || picture.contains(toast)) return
  picture.appendChild(toast);
}

function hideDuplicateStatusToast() {
  const toast = document.getElementById('toast');
  const status = document.getElementById('playStatus');
  if (!toast || !status) return
  const drop = () => {
    const text = (toast.textContent || '').trim();
    if (!text || !toast.classList.contains('on')) return
    if (!status.hidden && (status.textContent || '').trim() === text) toast.classList.remove('on');
  };
  new MutationObserver(drop).observe(toast, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  });
}

function hideTechnicalHints() {
  const status = document.getElementById('playStatus');
  const toast = document.getElementById('toast');
  if (!status) return
  const badToast = /已自动切换到|正在重新获取线路|所选线路|当前集的其他线路|线路不可用|播放速度/;
  const autoHint = /已自动切换到|正在重新获取线路|当前线路都不可用/;
  const failHint = /所有可用线路均播放失败|当前集的其他线路也不可用|没有通过真实首片验证|没有可选线路/;
  const retryFail = /这一集的片源暂时取不到|这一集暂时取不到片源|本集没有通过真实首片验证|播放遇到问题|所有可用线路均播放失败|当前集的其他线路也不可用|没有可选线路/;
  const friendly = (raw) => {
    if (/会员片源|login_required|等级不足/.test(raw)) return '该片源暂时无法播放，请换一部试试。'
    if (failHint.test(raw)) return '播放遇到问题，请换一条线路。'
    return raw.replace(/线路[^，。]*不可用/g, '暂时无法播放').replace(/原站|接口|错误码/g, '')
  };
  const paintStatus = () => {
    if (status.hidden) return
    const raw = (status.textContent || '').trim();
    if (!raw || status.dataset.hboRaw === raw) return
    status.dataset.hboRaw = raw;
    if (autoHint.test(raw)) {
      status.hidden = true;
      status.textContent = '';
      return
    }
    if (retryFail.test(raw)) {
      status.textContent = '';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pl-status-action';
      button.dataset.hboRetryPlay = '1';
      button.textContent = '暂时播不了，点此重试';
      button.addEventListener('click', () => { document.querySelector('[data-hbo-play]')?.click(); });
      status.appendChild(button);
      status.dataset.hboRaw = '暂时播不了，点此重试';
      toast?.classList.remove('on');
      return
    }
    status.textContent = friendly(raw);
    if (failHint.test(raw) && !status.querySelector('[data-hbo-change-line]')) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pl-status-action';
      button.dataset.hboChangeLine = '1';
      button.textContent = '换一条线路';
      button.addEventListener('click', () => document.getElementById('qualityPill')?.click());
      status.appendChild(document.createTextNode(' '));
      status.appendChild(button);
    }
  };
  new MutationObserver(paintStatus).observe(status, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  if (toast) {
    new MutationObserver(() => {
      if (toast.classList.contains('on') && badToast.test(toast.textContent || '')) toast.classList.remove('on');
    }).observe(toast, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }
  paintStatus();
}

function wirePlayerOverlays() {
  moveToastInsidePlayer();
  hideDuplicateStatusToast();
  hideTechnicalHints();
}

function prepareSettingsMenu() {
  const main = document.querySelector('#plGear .pg-main');
  if (main && !main.querySelector('[data-hbo-gear-lines]')) {
    main.insertAdjacentHTML('afterbegin', `
      <button class="pg-row" type="button" data-hbo-gear-lines><span>线路</span><em data-hbo-line-label>自动</em><i>›</i></button>
      <button class="pg-row" type="button" data-hbo-gear-dm><span>弹幕</span><em data-hbo-dm-label>开</em><i>›</i></button>`);
  }
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-hbo-gear-lines]')) {
      document.getElementById('qualityPill')?.click();
      return
    }
    if (event.target.closest('[data-hbo-gear-dm]')) {
      document.getElementById('btnDm')?.click();
      const on = document.getElementById('btnDm')?.getAttribute('aria-pressed') !== 'true';
      const label = document.querySelector('[data-hbo-dm-label]');
      if (label) label.textContent = on ? '开' : '关';
    }
  });
}

function lineDisplayName(text, index) {
  const resolution = /(\d{3,4}P)/i.exec(text || '');
  const quality = resolution ? resolution[1].toUpperCase() : /4K/i.test(text || '') ? '4K' : /蓝光|超清/.test(text || '') ? '超清' : '高清';
  return `线路 ${index + 1} · ${quality}`
}

function renameLineOptions() {
  const list = document.getElementById('lineList');
  if (!list) return
  const paint = () => {
    list.querySelectorAll('.pl-line').forEach((line, index) => {
      const span = line.querySelector('span');
      if (!span) return
      const next = lineDisplayName(span.dataset.hboRaw || span.textContent, index);
      if (!span.dataset.hboRaw) span.dataset.hboRaw = span.textContent || '';
      if (span.textContent !== next) span.textContent = next;
      const tip = line.querySelector('em');
      if (tip) tip.remove();
    });
    list.querySelectorAll('.pl-line-group').forEach((group) => group.remove());
    const label = document.querySelector('[data-hbo-line-label]');
    if (label) label.textContent = list.querySelector('.pl-line.on')?.textContent || '自动';
  };
  new MutationObserver(paint).observe(list, { childList: true, subtree: true });
  paint();
}

function openPremiumSheet(root, title, html) {
  const sheet = root.querySelector('[data-premium-sheet]');
  if (!sheet) return
  sheet.querySelector('[data-premium-sheet-title]').textContent = title;
  sheet.querySelector('[data-premium-sheet-body]').innerHTML = html;
  sheet.hidden = false;
}

function closePremiumSheet(root) {
  const sheet = root.querySelector('[data-premium-sheet]');
  if (sheet) sheet.hidden = true;
}

function lineSheetHTML() {
  const items = [...document.querySelectorAll('#lineList .pl-line')].map((line, index) => {
    const raw = line.querySelector('span')?.dataset.hboRaw || line.querySelector('span')?.textContent || '';
    const label = lineDisplayName(raw, index);
    const disabled = line.disabled ? ' disabled' : '';
    return `<button class="premium-line-option" type="button" data-premium-line-key="${esc(line.dataset.line || '')}"${disabled}>${esc(label)}</button>`
  });
  return items.length ? items.join('') : '<p class="premium-sheet-empty">线路加载中，请稍后再试。</p>'
}

function selectPremiumLine(key, guard) {
  if (guard) guard.allow = true;
  window.__hboReleasePlay?.();
  const target = [...document.querySelectorAll('#lineList .pl-line')].find((line) => line.dataset.line === key);
  if (target && !target.disabled) target.click();
}

function castSheetHTML() {
  return `<p class="premium-sheet-text">在同一网络下打开 TV 版或手机 App，选择本片即可投到电视。</p>
    <a class="btn-premium-secondary" href="/download/">${icon('download', 16)}<span>获取 TV / 手机 App</span></a>`
}

function noteDownloadIntent(info) {
  if (!info?.id || isNativeHost()) return
  const epIdx = Number(new URLSearchParams(location.search).get('idx') || 0);
  void __vitePreload(() => import('./download-store-DqzyPAHp.js'),true?[]:void 0).then((m) => m.upsertDownloadRecord({
    key: `${info.id}:${epIdx}`,
    showId: info.id,
    epIdx,
    title: info.title,
    label: epIdx ? `第 ${epIdx + 1} 集` : '正片',
    poster: safeImageUrl(document.getElementById('video')?.getAttribute('poster') || ''),
    status: 'pending',
  })).catch(() => {});
}

function wireDetailActions(pw, root, info) {
  const guard = window.__hboDetailGuard;
  const isFirstDetailPlay = () => !!(guard && guard.enabled && !pw.classList.contains('hbo-watching'));
  const revealPlayer = () => {
    pw.classList.add('hbo-watching');
    const target = document.getElementById('player') || pw.querySelector('.pw-grid');
    requestAnimationFrame(() => target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
  };
  document.getElementById('video')?.addEventListener('playing', () => {
    const status = document.getElementById('playStatus');
    if (status) { status.hidden = true; status.textContent = ''; }
  });
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-hbo-play]')) {
      event.preventDefault();
      const firstPlay = isFirstDetailPlay();
      if (guard) guard.allow = true;
      revealPlayer();
      if (firstPlay) {
        window.__hboReleasePlay?.();
        return
      }
      document.getElementById('bigPlay')?.click();
      return
    }
    if (event.target.closest('[data-pw-act="dl"]')) {
      noteDownloadIntent(info);
      // 下载是明确的用户动作：放行详情守卫挂起的 /api/play 取源请求，否则网页下载会一直等到超时。
      if (guard) guard.allow = true;
      window.__hboReleasePlay?.();
      return
    }
    if (event.target.closest('[data-premium-more]')) {
      const menu = root.querySelector('[data-premium-menu]');
      if (!menu) return
      menu.hidden = !menu.hidden;
      root.querySelector('[data-premium-more]')?.setAttribute('aria-expanded', String(!menu.hidden));
      return
    }
    if (event.target.closest('[data-premium-expand]')) {
      const synopsis = root.querySelector('[data-premium-synopsis]');
      const credits = root.querySelector('[data-premium-credits]');
      const open = !synopsis?.classList.contains('is-open');
      synopsis?.classList.toggle('is-open', open);
      if (credits) credits.hidden = !open;
      const button = root.querySelector('[data-premium-expand]');
      if (button) { button.textContent = open ? '收起简介' : '展开简介'; button.setAttribute('aria-expanded', String(open)); }
      return
    }
    if (event.target.closest('[data-premium-line]')) {
      openPremiumSheet(root, '换个播放源', lineSheetHTML());
      return
    }
    if (event.target.closest('[data-premium-cast]')) {
      openPremiumSheet(root, '投屏', castSheetHTML());
      return
    }
    if (event.target.closest('[data-premium-sheet-close]') || event.target.matches?.('[data-premium-sheet]')) {
      closePremiumSheet(root);
      return
    }
    if (event.target.closest('.premium-line-option')) {
      const option = event.target.closest('.premium-line-option');
      selectPremiumLine(option.dataset.premiumLineKey || '', guard);
      closePremiumSheet(root);
      root.querySelector('[data-premium-menu]')?.setAttribute('hidden', '');
      return
    }
    if (!event.target.closest('[data-premium-menu], [data-premium-more]')) root.querySelector('[data-premium-menu]')?.setAttribute('hidden', '');
  });
}

function paintDetailInfo(root, info) {
  const setText = (sel, text) => {
    const el = root.querySelector(sel);
    if (el && text) el.textContent = text;
  };
  setText('[data-premium-meta]', detailMetaText(info));
  const lockup = root.querySelector('.premium-title-lockup');
  if (lockup && info.title) lockup.innerHTML = titleLockup(info);
  if (info.synopsis) setText('[data-premium-synopsis]', info.synopsis);
  if (info.actors?.length) {
    const credits = root.querySelector('[data-premium-credits]');
    if (credits) credits.textContent = `主演：${info.actors.slice(0, 12).join('、')}`;
  }
  const meta = root.querySelector('[data-premium-meta]');
  const synopsis = root.querySelector('[data-premium-synopsis]');
  const more = root.querySelector('[data-premium-expand]');
  if (more) more.hidden = (synopsis?.textContent || '').length < 60 && !info.actors?.length;
  if (meta && !meta.textContent) meta.textContent = info.metaText || '';
}

async function enrichDetailInfo(root, info) {
  await proxyReady;
  const remote = await proxyShow(info.id).catch(() => null);
  if (!remote) return
  const merged = {
    ...info,
    title: info.title || remote.title || '',
    year: remote.year || info.year || '',
    genres: remote.genres || remote.tags || info.genres || [],
    synopsis: remote.synopsis || remote.description || info.synopsis || '',
    actors: remote.actors || info.actors || [],
    logo: remote.logo || remote.logo_zh || remote.logo_en || info.logo || '',
  };
  paintDetailInfo(root, merged);
  const stills = {}
  ;(remote.episodes || []).forEach((ep, i) => {
    const idx = Number(ep?.idx ?? i);
    const raw = ep?.still || ep?.still_url || ep?.thumb || ep?.pic || ep?.episode_pic || '';
    if (raw) stills[idx] = raw;
  });
  decorateEpisodes(stills);
  const detailBg = document.querySelector('.pw-detail-bg');
  if (detailBg && remote.backdrop) setBackdrop(detailBg, remote.backdrop);
}

function safeImageUrl(raw) {
  const value = String(raw || '').trim();
  return /^https?:\/\//i.test(value) || /^data:image\//i.test(value) ? value : ''
}

function episodePosterURL() {
  return safeImageUrl(document.getElementById('video')?.getAttribute('poster') || '')
}

// 手机选集用：左侧缩略图（有剧照用剧照，没有就用海报裁切）+ 右侧完整集名。
// 只改展示节点，点击仍由 player.js 的 [data-ep] 委托处理。
// 剧照可能在初次装饰之后才异步返回，因此既有 .ep-thumb 也要能更新图片。
let episodeStills = {};
function decorateEpisodes(nextStills = {}) {
  if (nextStills && Object.keys(nextStills).length) episodeStills = { ...episodeStills, ...nextStills };
  const stills = episodeStills;
  const poster = episodePosterURL();
  document.querySelectorAll('#pwEpList .ep, #pwEpGrid .ep, #plEpsGrid .ep').forEach((button) => {
    const idx = Number(button.dataset.ep);
    const src = safeImageUrl(stills[idx] || '') || poster;
    const existing = button.querySelector('.ep-thumb');
    if (existing) {
      if (!src) return
      const img = existing.querySelector('img');
      if (img) {
        if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      } else {
        existing.innerHTML = `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`;
      }
      return
    }
    const label = (button.textContent || '').trim();
    const img = src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : '';
    button.innerHTML = `<span class="ep-thumb" aria-hidden="true">${img}</span><span class="ep-name">${esc(label)}</span>`;
  });
}

function watchEpisodeLists() {
  const lists = ['pwEpList', 'pwEpGrid', 'plEpsGrid'].map((id) => document.getElementById(id)).filter(Boolean);
  const observer = new MutationObserver(() => decorateEpisodes());
  lists.forEach((list) => observer.observe(list, { childList: true }));
}

function insertDetailView(pw, grid) {
  const info = readDetailInfo(pw);
  const holder = document.createElement('div');
  holder.innerHTML = detailViewTemplate(info);
  const root = holder.firstElementChild;
  pw.insertBefore(root, grid);
  return { root, info }
}

function installPlayFetchRetry() {
  if (window.__hboPlayRetryInstalled) return
  window.__hboPlayRetryInstalled = true;
  const nativeFetch = window.fetch;
  if (typeof nativeFetch !== 'function') return
  const isPlayApi = (url) => /\/api\/play(?:\?|$)/.test(url);
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!isPlayApi(url)) return nativeFetch.apply(this, arguments)
    const call = () => nativeFetch.call(window, input, init);
    return call().then(async (res) => {
      if (res.status !== 502) return res
      let retryable = false;
      try {
        const body = await res.clone().json().catch(() => null);
        retryable = !!(body && body.retryable);
      } catch {}
      if (retryable || init?.signal?.aborted) return res
      return call()
    })
  };
}

function setupDetailPage() {
  document.body.classList.add('hbo-detail-page');
  installPlayFetchRetry();
  const app = document.getElementById('app');
  ensureTopbar(app);
  const pw = document.querySelector('.pw');
  const grid = document.getElementById('pwGrid');
  const side = document.getElementById('pwSide');
  const related = document.getElementById('pwRelated');
  if (!pw || !grid || !side) return
  pw.classList.add('hbo-detail');
  const { root, info } = insertDetailView(pw, grid);
  episodeStills = {};
  decorateEpisodes();
  watchEpisodeLists();
  addCastBackButton(document.getElementById('pwCast'));
  setupWatchingState(pw);
  wirePlayerOverlays();
  prepareSettingsMenu();
  renameLineOptions();
  wireDetailActions(pw, root, info);
  paintDetailInfo(root, info);
  void enrichDetailInfo(root, info);
  const id = new URLSearchParams(location.search).get('id');
  if (id) void proxyShow(id).catch(() => null);
  if (related) related.setAttribute('aria-label', '更多推荐');
}

whenDomReady(setupDetailPage);
