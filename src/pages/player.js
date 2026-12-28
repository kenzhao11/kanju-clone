import '../styles.css'
import '../styles-player.css'
import { icon } from '../icons.js'
import { setBackdrop } from '../backdrop.js'
import { shell, bindShell, initTheme, pageHead, posterCard, posterSrc, resolveImageUrl, showToast, netflixDetailHTML } from '../shell.js'
import { findShow, shows, loadCatalogFallback } from '../data.js'
import { mergeEpisodeList } from '../episode-list.js'
import { u } from '../base.js'
import { recordWatchedShow } from '../watch-history.js'
import { proxyReady, proxyShowFresh, resolvePlay, reportPlaybackResult, fetchLines, fetchDanmaku, sendDanmaku, PROXY } from '../runtime.js'
import { resolvePlayDeduped } from '../play-resolve-dedupe.js'
import { downloadEpisode, detectDownloadHost, episodeDownloadName, isUsableMediaUrl, EpisodeDownloadQueue, createSegmentLimiter, createDirectorySinkFactory, pickDownloadDirectory, isDownloadableEpisode, planEpisodeDownload, shouldShowControlBarDownload, directDownloadAction } from '../episode-download.js'
import { iosDownloadMessage, rankDownloadLines, downloadLineKey } from '../download-line-policy.js'
import { authReady, fetchShowProgress, flushSavedProgress, saveProgress } from '../auth.js'
import { getSaved, setSaved, upsertDownloadRecord } from '../download-store.js'
import { openSettings } from '../settings-panel.js'
import { createPictureClickHandlers, didTouchMove } from '../player-gestures.js'
import { nextEpisodeAfter, rankPlayableLines, sampleStall, shouldHandlePlaybackShortcut, shouldPreferHlsJs, shouldShowNextCue, lineKeyOfOption, lineRequestOptions, mergeLineOptionsList, pickStartEpisode, autoSwitchCandidates, autoSwitchPlan, lineLabelOfKey, needsFullLineList, playbackResumed, shouldRetrySwitchAfterRefresh, shouldScheduleRefreshRetry, hlsBufferConfig, nextBufferQualityCap, shouldPrefetchNext, prefetchPreferredProvider, shouldRememberLine, canAutoUpgradeToOfficial1080, autoUpgradeCandidates } from '../player-policy.js'
import { sortSameLanguageOfficial1080First, prefetchEntryMatches, shouldApplyOfficialFiveTierSwitch } from '../player-policy.js'
import { resolvePrefetchPlay } from '../prefetch-play.js'
import {
  FILL_MODES,
  SPEED_OPTIONS,
  clampRate,
  getSetting,
  onSettingChange,
  speedLabel,
  setSetting,
} from '../settings.js'

const id = new URLSearchParams(location.search).get('id')
const resumeParams = new URLSearchParams(location.search)
// 没带 ep 参数时是 null，不能被 Number(null) 变成第 0 集，否则默认集会因「假续播」被跳过。
let resumeIdx = resumeParams.has('ep') ? Number(resumeParams.get('ep')) : null
let resumeTime = Math.max(0, Number(resumeParams.get('t')) || 0)
let lastSavedSecond = -10
const KIND_CAT = { series: 'tv', short_drama: 'tv', movie: 'movie', anime: 'anime', animation: 'anime', variety: 'variety', documentary: 'variety' }
const KIND_LABEL = { series: '电视剧', short_drama: '短剧', movie: '电影', anime: '动漫', animation: '动漫', variety: '综艺', documentary: '纪录片' }

// 静态片库里没有的 id（后端新同步进来的）→ 回源到片源服务
async function loadRemoteShow(showId) {
  const s = await proxyShowFresh(showId)
  if (!s) return null
  const rawEps = (s.episodes || []).map((e) => ({ idx: e.idx, number: e.number, label: e.label, url: '', quality: e.quality, line: e.line }))
  const merged = mergeEpisodeList(rawEps, { remarks: s.remarks, episodeCount: s.episodeCount, availableEpisodeCount: s.availableEpisodeCount })
  const eps = merged.episodes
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
    poster_hd: s.poster_hd || '',
    backdrop: s.backdrop || '',
    backdrop_hd: s.backdrop_hd || '',
    netflix: s.netflix && typeof s.netflix === 'object' ? s.netflix : { regions: [], original: false },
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

let staticShow = findShow(id)
const remoteShow = id ? await loadRemoteShow(id) : null
if (!staticShow && !remoteShow) {
  // 接口也拿不到才动态 import 本地 catalog 兜底（首屏不再整包引入 catalog.gen.js）
  await loadCatalogFallback().catch(() => null)
  staticShow = findShow(id)
}
const show = remoteShow
  ? { ...(staticShow || {}), ...remoteShow, episodes: remoteShow.episodes }
  : staticShow
if (!show) {
  location.replace(u('/'))
  throw new Error('show not found')
}
let eps = show.episodes || []
const mergedShowEpisodes = mergeEpisodeList(eps, { remarks: show.remarks, episodeCount: show.episodeCount, availableEpisodeCount: show.availableEpisodeCount })
eps = mergedShowEpisodes.episodes
show.episodes = eps
show.extras = mergedShowEpisodes.extras
show.episodeCount = eps.length
if (await authReady) {
  const saved = await fetchShowProgress(show.id).catch(() => null)
  if (saved && Number.isInteger(Number(saved.idx))) {
    if (!resumeParams.has('ep')) resumeIdx = Number(saved.idx)
    if (!resumeParams.has('t') && Number(saved.idx) === Number(resumeIdx)) {
      resumeTime = Math.max(0, Number(saved.position) || 0)
    }
  }
}
document.title = `${show.title} - 阿噗影视`

const related = shows.filter((s) => s.id !== show.id && s.cat === show.cat).slice(0, 10)
const rest = related.length >= 6 ? related : shows.slice(6, 16)
const originDefaultIdx = show.defaultEpisode?.matched ? Number(show.defaultEpisode.idx) : null
const startIdx = pickStartEpisode(eps, { resumeIdx, originDefaultIdx })
const epLabel = (idx) => eps.find((e) => Number(e.idx) === Number(idx))?.label || `第${Number(idx) + 1}集`
const heatText = show.heat || (show.heatValue ? `热度 ${Math.round(show.heatValue / 1000)} 万` : '热播中')
const metaText = [show.kindLabel, show.year, show.area].filter(Boolean).join(' · ')
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

const ACT_BTN = (key, ico, label, extra = '') =>
  `<button class="pw-act${extra}" type="button" data-pw-act="${key}" aria-label="${label}">${icon(ico, 20)}<span>${label}</span></button>`

const detailBackdrop = resolveImageUrl(show.backdrop_hd)
const detailPoster = posterSrc(show, 500, 750, false)
const detailBackdropClass = detailBackdrop ? 'has-detail-backdrop' : 'no-detail-backdrop'
const body = `<section class="page-body"><div class="wrap page pw ${detailBackdropClass}" style="--h:${show.hue}" data-detail-poster="${esc(detailPoster)}" data-netflix="${esc(JSON.stringify(show.netflix || { regions: [], original: false }))}">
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
          <video id="video" playsinline preload="auto" poster="${esc(detailPoster)}"></video>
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
              <button class="plb plb-download" id="btnDownload" type="button" data-pw-act="dl" aria-label="下载" title="下载">${icon('download', 20)}<span>下载</span></button>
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
        ${detailPoster ? '<div class="pw-card-bg" aria-hidden="true"></div>' : ''}
        <div class="pw-card-in">
          <div class="pw-card-top">
            <div class="pw-card-id">
              <h1 class="pw-title">${esc(show.title)}<span class="pw-caret">›</span></h1>
              <p class="pw-meta">${esc(metaText)}</p>
              ${netflixDetailHTML(show.netflix)}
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
                ? `<button class="pw-crow" type="button" data-pw-row><span>简介</span><b>${esc(show.synopsis)}</b></button>`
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
</div></section>`

initTheme()
document.getElementById('app').innerHTML = shell({
  body,
  active: '',
  tabActive: '首页',
  top: false,
  head: pageHead({ title: show.title, subtitle: [show.year, show.area].filter(Boolean).join(' · '), nav: '', back: u('/') }),
})
document.body.classList.add('player-page')
setBackdrop(document.querySelector('.pw-detail-bg'), detailBackdrop)
setBackdrop(document.querySelector('.pw-card-bg'), detailPoster)
bindShell()

const $ = (sel) => document.querySelector(sel)
const player = document.getElementById('player')
const downloadHostKind = detectDownloadHost()
document.body.classList.toggle('web-dl-browser-host', downloadHostKind === 'browser')
if (!shouldShowControlBarDownload(downloadHostKind)) document.getElementById('btnDownload')?.remove()
const video = document.getElementById('video')
const label = document.getElementById('playerLabel')
const playStatus = document.getElementById('playStatus')
const dmLayer = document.getElementById('dmLayer')
const ppCtrl = document.getElementById('plCtrl')
const seekBar = document.getElementById('plSeek')
const seekBuf = document.getElementById('plBuf')
const seekPlayed = document.getElementById('plPlayed')
const btnPlay = document.getElementById('btnPlay')
const bigPlay = document.getElementById('bigPlay')
const btnNext = document.getElementById('btnNext')
const btnVol = document.getElementById('btnVol')
const volRange = document.getElementById('volRange')
const timeText = document.getElementById('plTime')
const btnDm = document.getElementById('btnDm')
const btnDmSet = document.getElementById('btnDmSet')
const btnGear = document.getElementById('btnGear')
const btnPip = document.getElementById('btnPip')
const btnWebFull = document.getElementById('btnWebFull')
const btnFull = document.getElementById('btnFull')
const rateNum = document.getElementById('rateNum')
const qualityButtons = player.querySelectorAll('.pl-quality')
const epOverlay = document.getElementById('epOverlay')
const gear = document.getElementById('plGear')
const linePop = document.getElementById('plLines')
const lineList = document.getElementById('lineList')
const dmPop = document.getElementById('plDm')
const plEps = document.getElementById('plEps')
const plEpsGrid = document.getElementById('plEpsGrid')
const plEpsTitle = document.getElementById('plEpsTitle')
const epList = document.getElementById('pwEpList')
const epGrid = document.getElementById('pwEpGrid')
const epCount = document.getElementById('pwEpCount')
const dmText = document.getElementById('dmText')

function sayPlayStatus(message) {
  if (playStatus) {
    playStatus.textContent = message
    playStatus.hidden = false
  }
  showToast(message)
}

function clearPlayStatus() {
  if (!playStatus) return
  playStatus.hidden = true
  playStatus.textContent = ''
}
const dmSend = document.getElementById('dmSend')

/* ---------------- 控制栏显隐（点画面切换，播放中 3 秒无操作隐藏） ----------------
 *
 * 规则：
 * - 播放中点画面显示控制栏；再点一次立刻隐藏；显示后 3 秒没有操作也隐藏。
 * - 暂停、拖动进度条、鼠标停在控制栏上、设置/清晰度/弹幕/选集面板打开时保持显示。
 * - 非全屏与全屏（网页全屏）同一套规则；全屏隐藏时连鼠标光标一起隐藏（见样式）。
 */

const AUTO_HIDE_MS = 3000
let hideTimer = null
let barHover = false
let dragging = false

function playing() {
  return !video.paused && !video.ended
}

// 缓冲卡死时 paused=false、currentTime 不再前进：用「最近一次真实进度推进」
// 判断是否真的在播，补拉线路回来后才能立刻换线（2026-11-22 审核 P1-2）。
const ADVANCE_WINDOW_MS = 1_500
let lastAdvanceAt = 0
let lastAdvancePosition = -1

function notePlaybackAdvance() {
  const position = video.currentTime || 0
  if (Math.abs(position - lastAdvancePosition) >= 0.05) {
    lastAdvancePosition = position
    lastAdvanceAt = Date.now()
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
  const active = document.activeElement
  if (active && ppCtrl && ppCtrl.contains(active) && (active.matches('input:not([type="range"]), textarea, select') || active.isContentEditable)) return false
  return true
}

function hideControls() {
  clearTimeout(hideTimer)
  hideTimer = null
  player.dataset.controls = 'off'
  ppCtrl?.classList.remove('on')
}

function scheduleHide() {
  clearTimeout(hideTimer)
  hideTimer = null
  if (!canAutoHide()) return
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (canAutoHide()) hideControls()
  }, AUTO_HIDE_MS)
}

function showControls({ keep = false } = {}) {
  player.dataset.controls = 'on'
  ppCtrl?.classList.add('on')
  clearTimeout(hideTimer)
  hideTimer = null
  if (keep) return
  scheduleHide()
}

// 点画面：显示 → 隐藏；隐藏 → 显示。暂停时只负责显示，不主动隐藏。
function toggleControls() {
  if (player.dataset.controls === 'off') {
    showControls()
    return
  }
  if (!playing() || popupOpen()) {
    showControls({ keep: !playing() })
    return
  }
  hideControls()
}

// 控件上的操作算「有操作」：刷新 3 秒计时。
player.addEventListener('pointerdown', (event) => {
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('.pl-ctrl, .pl-pop, .pl-top, .pl-eps')) showControls()
})
// 只有鼠标在控制栏 / 顶部工具条上移动才算「操作」并续时。
// 在画面上随意划过不算操作，否则控制栏永远等不到自动隐藏。
player.addEventListener('pointermove', (event) => {
  if (player.dataset.controls !== 'on') return
  if (!(event.target instanceof Element)) return
  if (event.target.closest('.pl-ctrl, .pl-top')) showControls()
})
player.addEventListener('focusin', () => showControls())
ppCtrl?.addEventListener('pointerenter', () => {
  barHover = true
  showControls()
})
ppCtrl?.addEventListener('pointerleave', () => {
  barHover = false
  showControls()
})
// 焦点离开控制栏（例如用户改去点画面）时只续一次计时，不要强行把栏显示出来，
// 否则「栏已隐藏、焦点还停在某个按钮上」时点画面会先显示再隐藏，等于点了没反应。
ppCtrl?.addEventListener('focusout', (event) => {
  if (event.relatedTarget && ppCtrl.contains(event.relatedTarget)) return
  if (player.dataset.controls === 'on') scheduleHide()
})
video.addEventListener('play', () => {
  syncPlayButton()
  showControls()
  resetStallCheck()
  scheduleStallCheck(playGeneration)
})
video.addEventListener('pause', () => {
  syncPlayButton()
  showControls({ keep: true })
})
video.addEventListener('seeking', () => resetStallCheck())
video.addEventListener('seeked', () => {
  showControls()
  if (!dragging && playing()) scheduleStallCheck(playGeneration)
})

/* ---------------- 播放 / 进度 / 时间 ---------------- */

const clock = (value) => {
  const total = Math.max(0, Math.floor(Number(value) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const two = (n) => (n < 10 ? '0' + n : String(n))
  return (h ? h + ':' + two(m) : two(m)) + ':' + two(s)
}

function syncPlayButton() {
  const on = playing()
  btnPlay.innerHTML = on ? icon('pause', 20) : icon('play', 20)
  btnPlay.setAttribute('aria-label', on ? '暂停' : '播放')
  btnPlay.title = on ? '暂停' : '播放'
  bigPlay.classList.toggle('on', !on)
  bigPlay.setAttribute('aria-label', on ? '暂停' : '播放')
  bigPlay.title = on ? '暂停' : '播放'
  player.classList.toggle('is-playing', on)
}

function paintProgress() {
  const d = video.duration || 0
  const t = video.currentTime || 0
  const ratio = d > 0 ? Math.min(1, Math.max(0, t / d)) : 0
  seekPlayed.style.width = (ratio * 100).toFixed(3) + '%'
  let buffered = 0
  try {
    if (video.buffered && video.buffered.length) buffered = video.buffered.end(video.buffered.length - 1)
  } catch {}
  seekBuf.style.width = d > 0 ? Math.min(100, (buffered / d) * 100).toFixed(3) + '%' : '0%'
  timeText.textContent = `${clock(t)} / ${clock(d)}`
  seekBar.setAttribute('aria-valuemax', String(Math.round(d)))
  seekBar.setAttribute('aria-valuenow', String(Math.round(t)))
}

function seekTo(clientX) {
  const rect = seekBar.getBoundingClientRect()
  if (!rect.width || !video.duration) return
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  video.currentTime = ratio * video.duration
  paintProgress()
}

seekBar.addEventListener('pointerdown', (event) => {
  dragging = true
  resetStallCheck()
  player.classList.add('seeking')
  seekBar.setPointerCapture?.(event.pointerId)
  seekTo(event.clientX)
  showControls({ keep: true })
})
seekBar.addEventListener('pointermove', (event) => {
  if (!dragging) return
  seekTo(event.clientX)
})
const endSeek = (event) => {
  if (!dragging) return
  dragging = false
  player.classList.remove('seeking')
  // 只有正常抬手才按松手位置定位；pointercancel / 捕获被抢走时不要再动进度
  if (event?.type === 'pointerup' && typeof event.clientX === 'number') seekTo(event.clientX)
  showControls()
  if (!video.seeking && playing()) scheduleStallCheck(playGeneration)
}
seekBar.addEventListener('pointerup', endSeek)
seekBar.addEventListener('pointercancel', endSeek)
// 指针捕获被系统或其他元素抢走时同样要收尾，否则 dragging 会一直为 true，控制栏就再也不会自动隐藏
seekBar.addEventListener('lostpointercapture', endSeek)
window.addEventListener('blur', () => {
  if (dragging) endSeek()
})
seekBar.addEventListener('keydown', (event) => {
  if (!Number.isFinite(video.duration) || video.duration <= 0) return
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
  event.preventDefault()
  video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + (event.key === 'ArrowRight' ? 5 : -5)))
  showControls()
})

function togglePlay() {
  if (video.paused || video.ended) {
    playbackWanted = true
    startPlayback()
  } else {
    playbackWanted = false
    playRequest?.abort()
    video.pause()
  }
  showControls({ keep: video.paused })
}

btnPlay.addEventListener('click', togglePlay)
bigPlay.addEventListener('click', togglePlay)
// Defer the single-click action so a double-click only changes fullscreen.
const picture = player.querySelector('.pl-picture')
const pictureClick = createPictureClickHandlers({ singleClick: togglePlay, doubleClick: toggleFullscreen })
let picturePointer = null
let suppressPictureClick = false
picture.addEventListener('pointerdown', (event) => {
  if (event.pointerType !== 'touch') return
  picturePointer = { x: event.clientX, y: event.clientY, moved: false }
})
picture.addEventListener('pointermove', (event) => {
  if (!picturePointer || event.pointerType !== 'touch') return
  if (didTouchMove(picturePointer, { x: event.clientX, y: event.clientY })) picturePointer.moved = true
})
picture.addEventListener('pointerup', () => {
  if (picturePointer?.moved) {
    pictureClick.cancel()
    suppressPictureClick = true
    setTimeout(() => { suppressPictureClick = false }, 350)
  }
  picturePointer = null
})
picture.addEventListener('pointercancel', () => { picturePointer = null; pictureClick.cancel() })

function isPictureChrome(target) {
  if (!(target instanceof Element)) return true
  return !!target.closest('button, a, input, textarea, select, .dm-input')
}

picture.addEventListener('click', (event) => {
  if (isPictureChrome(event.target)) return
  if (suppressPictureClick) {
    suppressPictureClick = false
    return
  }
  pictureClick.click()
})
picture.addEventListener('dblclick', (event) => {
  if (isPictureChrome(event.target)) return
  pictureClick.doubleClick()
})

btnVol.addEventListener('click', () => {
  const muted = video.muted || video.volume === 0
  video.muted = !muted
  if (muted && video.volume === 0) video.volume = 1
  volRange.value = String(muted ? 1 : video.volume)
  syncVolumeIcon()
})
volRange.addEventListener('input', () => {
  video.volume = Number(volRange.value)
  video.muted = video.volume === 0
  syncVolumeIcon()
})
function syncVolumeIcon() {
  const muted = video.muted || video.volume === 0
  btnVol.innerHTML = icon(muted ? 'volumeMute' : 'volume', 20)
  btnVol.setAttribute('aria-label', muted ? '取消静音' : '静音')
  btnVol.title = muted ? '取消静音' : '静音'
}

video.addEventListener('volumechange', () => {
  if (!video.muted && video.volume > 0) volRange.value = String(video.volume)
  syncVolumeIcon()
})

/* ---------------- 倍速：数字 + « − + » ---------------- */

let rate = clampRate(getSetting('speed'))

function applyRateUI() {
  const text = speedLabel(rate)
  rateNum.textContent = text
  const pgRate = document.getElementById('pgRate')
  if (pgRate) pgRate.textContent = text
  document.querySelectorAll('#pgSpeedList [data-speed]').forEach((button) => {
    button.classList.toggle('on', Math.abs(Number(button.dataset.speed) - rate) < 0.001)
  })
}

function applyRate() {
  try {
    video.playbackRate = rate
    video.defaultPlaybackRate = rate
    video.preservesPitch = true
    video.webkitPreservesPitch = true
    video.mozPreservesPitch = true
    // iOS 等平台会把 >2x 钳制到 2x，界面按真实值回显
    const real = video.playbackRate
    if (real && Math.abs(real - rate) > 0.01) {
      rate = clampRate(real)
      setSetting('speed', rate)
    }
  } catch {}
  applyHlsRuntimeConfig()
  applyRateUI()
}

function setRate(value, { persist = true } = {}) {
  const next = clampRate(value)
  if (next === rate) return
  rate = next
  if (persist) setSetting('speed', rate)
  applyRate()
  showToast(`播放速度 ${speedLabel(rate)}`)
}

/* ---------------- 画质增强 / 画面填充 ---------------- */

function applyHQ() {
  const on = getSetting('enhance')
  video.style.filter = on ? 'contrast(1.06) saturate(1.08) brightness(1.02)' : ''
  document.querySelectorAll('[data-pg-switch="enhance"]').forEach((button) => {
    button.classList.toggle('on', on)
    button.setAttribute('aria-checked', String(on))
  })
}

function applyFill() {
  const value = getSetting('fill')
  video.classList.toggle('is-stretched', value === 'fill')
  const label = (FILL_MODES.find(([mode]) => mode === value) || FILL_MODES[0])[1]
  const pgFill = document.getElementById('pgFill')
  if (pgFill) pgFill.textContent = label
  document.querySelectorAll('[data-fill]').forEach((button) => button.classList.toggle('on', button.dataset.fill === value))
}

document.addEventListener('click', (event) => {
  const fill = event.target.closest('[data-fill]')
  if (!fill) return
  setSetting('fill', fill.dataset.fill)
  applyFill()
})

/* ---------------- 弹幕 ---------------- */

let dmOn = getSetting('danmaku')
let dmList = []
let dmCursor = 0
let lastT = 0
let dmLane = 0

function applyDm() {
  dmOn = getSetting('danmaku')
  const badge = btnDm.querySelector('.dm-badge')
  if (badge) badge.textContent = dmOn ? '✓' : '⊘'
  btnDm.classList.toggle('off', !dmOn)
  btnDm.setAttribute('aria-pressed', String(dmOn))
  const dmLabel = dmOn ? '关闭弹幕' : '打开弹幕'
  btnDm.setAttribute('aria-label', dmLabel)
  btnDm.title = dmLabel
  if (!dmOn) dmLayer.innerHTML = ''
}

function applyDmStyle() {
  const opacity = getSetting('dmOpacity')
  const size = getSetting('dmSize')
  const speed = getSetting('dmSpeed')
  dmLayer.style.setProperty('--dm-opacity', String(opacity))
  dmLayer.style.setProperty('--dm-size', size + 'px')
  dmLayer.style.setProperty('--dur', speed + 's')
  dmLayer.style.height = getSetting('dmArea') + '%'
  dmLayer.style.bottom = 'auto'
  document.querySelectorAll('[data-dm-range]').forEach((input) => {
    const key = input.dataset.dmRange
    input.value = String(getSetting(key))
    const out = document.querySelector(`[data-dm-val="${key}"]`)
    if (out) out.textContent = key === 'dmOpacity' ? Math.round(getSetting(key) * 100) + '%' : key === 'dmSize' ? getSetting(key) + 'px' : getSetting(key) + 's'
  })
  const area = document.querySelector('[data-dm-area]')
  if (area) area.value = String(getSetting('dmArea'))
}

function spawnDm(d) {
  const el = document.createElement('span')
  el.className = 'dm-item'
  el.textContent = d.text
  if (d.color) el.style.color = d.color
  dmLane = (dmLane + 1) % 7
  el.style.top = 6 + dmLane * 11 + '%'
  el.style.setProperty('--dur', getSetting('dmSpeed') + Math.min(6, d.text.length * 0.12) + 's')
  dmLayer.appendChild(el)
  setTimeout(() => el.remove(), 16000)
}

function pumpDm() {
  if (!dmOn) return
  const t = video.currentTime || 0
  if (t < lastT - 1) {
    dmCursor = 0
    dmLayer.innerHTML = ''
  }
  lastT = t
  while (dmCursor < dmList.length) {
    const d = dmList[dmCursor]
    if (d.t > t) break
    if (d.t > t - 2) spawnDm(d)
    dmCursor++
  }
}

async function loadDm(epIdx, generation) {
  dmList = []
  dmCursor = 0
  lastT = 0
  dmLayer.innerHTML = ''
  const j = await fetchDanmaku(show.id, epIdx).catch(() => null)
  if (generation === playGeneration && j?.items?.length) {
    dmList = j.items.map((x) => ({ t: Number(x.t) || 0, text: String(x.text || ''), color: x.color || '' })).filter((x) => x.text)
  }
}

async function sendDm() {
  const text = dmText.value.trim()
  if (!text) return
  const t = video.currentTime || 0
  const episode = currentEpIdx()
  const generation = playGeneration
  const ok = await sendDanmaku(show.id, episode, t, text)
  if (!ok || generation !== playGeneration || episode !== currentEpIdx()) {
    return
  }
  dmText.value = ''
  if (dmOn) {
    dmList.push({ t, text, color: '' })
    dmList.sort((a, b) => a.t - b.t)
    dmCursor = dmList.findIndex((x) => x.t >= lastT)
    if (dmCursor < 0) dmCursor = dmList.length
    spawnDm({ t, text })
  }
}

btnDm.addEventListener('click', () => {
  setSetting('danmaku', !dmOn)
})
dmSend?.addEventListener('click', (event) => {
  event.preventDefault()
  void sendDm()
})
dmText?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault()
    void sendDm()
  }
})
document.querySelectorAll('[data-dm-range]').forEach((input) => {
  input.addEventListener('input', () => setSetting(input.dataset.dmRange, Number(input.value)))
})
document.querySelector('[data-dm-area]')?.addEventListener('change', (event) => {
  setSetting('dmArea', Number(event.target.value))
})

/* ---------------- 弹出层通用开关 ---------------- */

const POPS = [gear, linePop, dmPop]
function closePops(except = null) {
  for (const pop of POPS) {
    if (!pop || pop === except) continue
    pop.hidden = true
  }
}
function togglePop(pop) {
  if (!pop) return
  const willOpen = pop.hidden
  closePops(pop)
  pop.hidden = !willOpen
  if (willOpen) showControls({ keep: true })
  else showControls()
}

btnGear.addEventListener('click', () => {
  togglePop(gear)
  syncGear()
})
qualityButtons.forEach((button) => {
  button.addEventListener('click', () => {
    togglePop(linePop)
    renderLineList()
  })
})
btnDmSet.addEventListener('click', () => {
  togglePop(dmPop)
  applyDmStyle()
})
document.addEventListener('pointerdown', (event) => {
  if (!POPS.some((pop) => pop && !pop.hidden)) return
  if (event.target.closest('.pl-pop, #btnGear, .pl-quality, #btnDmSet')) return
  closePops()
})

/* ---------------- 齿轮浮层 ---------------- */

function syncGear() {
  applyRateUI()
  applyFill()
  applyHQ()
  document.querySelectorAll('[data-pg-switch]').forEach((button) => {
    const key = button.dataset.pgSwitch
    const on = !!getSetting(key)
    button.classList.toggle('on', on)
    button.setAttribute('aria-checked', String(on))
  })
}

gear.addEventListener('click', (event) => {
  const go = event.target.closest('[data-pg-go]')
  if (go) {
    gear.querySelector('.pg-main').hidden = true
    const sub = gear.querySelector(`[data-pg-sub="${go.dataset.pgGo}"]`)
    if (sub) sub.hidden = false
    if (go.dataset.pgGo === 'speed') renderSpeedList()
    return
  }
  const back = event.target.closest('[data-pg-back]')
  if (back) {
    gear.querySelectorAll('.pg-sub').forEach((sub) => (sub.hidden = true))
    gear.querySelector('.pg-main').hidden = false
    return
  }
  const sw = event.target.closest('[data-pg-switch]')
  if (sw) {
    const key = sw.dataset.pgSwitch
    setSetting(key, !getSetting(key))
    syncGear()
    return
  }
  if (event.target.closest('[data-pg-more]')) {
    closePops()
    openSettings()
    return
  }
  const speed = event.target.closest('[data-speed]')
  if (speed) {
    setRate(Number(speed.dataset.speed))
    gear.querySelectorAll('.pg-sub').forEach((sub) => (sub.hidden = true))
    gear.querySelector('.pg-main').hidden = false
  }
})

function renderSpeedList() {
  const list = document.getElementById('pgSpeedList')
  if (!list) return
  const values = [...SPEED_OPTIONS]
  if (!values.some((value) => Math.abs(value - rate) < 0.001)) values.push(rate)
  values.sort((a, b) => a - b)
  list.innerHTML = values
    .map(
      (value) =>
        `<button class="pg-opt${Math.abs(value - rate) < 0.001 ? ' on' : ''}" type="button" data-speed="${value}">${speedLabel(value)}</button>`
    )
    .join('')
}

/* ---------------- 线路 / 清晰度 ---------------- */

let linesByEp = new Map()
let currentProvider = ''
let currentLineKey = ''
// 用户手选的线路（provider|label）。为空表示这次播放不是手选的，允许自动换线。
let manualLineKey = ''
let lastSuccessfulProvider = ''
let activePlayPreferred = ''
const STATUS_TIP = { dup: '该线路串集，已停用', dead: '线路不可用', empty: '线路为空', member: '需要会员或更高等级', unknown: '', ok: '' }

// 线路标识与合并放到 player-policy 里，便于单测。
const lineKeyOf = lineKeyOfOption

function lineOptions(epIdx) {
  return linesByEp.get(Number(epIdx))?.options || []
}

// 按 provider|label 合并：同一 provider 的普通话、粤语是两条不同线路。
function mergeLineOptions(epIdx, incoming) {
  const old = linesByEp.get(Number(epIdx)) || {}
  linesByEp.set(Number(epIdx), { ...old, options: mergeLineOptionsList(old.options, incoming) })
}

function updateQuality() {
  const options = lineOptions(currentEpIdx())
  const hit = options.find((option) => lineKeyOf(option) === currentLineKey)
    || options.find((option) => option.provider === currentProvider)
    || options[0]
  qualityButtons.forEach((button) => {
    const resolution = Number(hit?.quality || actualQuality) > 0 ? `${Number(hit?.quality || actualQuality)}P` : '清晰度未知'
    button.querySelector('[data-quality-text]').textContent = hit ? `${resolution} · ${hit.label}` : '清晰度未知'
    button.title = hit ? `${resolution} · ${hit.label}` : ''
  })
}

/* ---------------- 记住线路 / 预取下一集 / 自动升级 1080P 官方线 ---------------- */

// 记住线路：只存用户手选的线，或自动播成功且属于第 2、3 档（1080P 官方线）的线。
// 自动落到第 4、5 档（采集线 / 4K / 海外）的备用线不写 lastSuccessfulProvider，也不写 kj-line。
function rememberPlayedLine(option, { manual = false } = {}) {
  if (!option) return
  if (!shouldRememberLine(option, { manual })) {
    // 之前记住的同剧线路如果就是这条备用线，也该清掉（不能继续每集先试备用线）。
    if (lastSuccessfulProvider && lastSuccessfulProvider === option.provider) lastSuccessfulProvider = ''
    return
  }
  lastSuccessfulProvider = option.provider || currentProvider
  try { localStorage.setItem(`kj-line:${show.id}`, option.provider || currentProvider) } catch {}
}

function currentOption() {
  return lineOptions(currentEpIdx()).find((option) => lineKeyOf(option) === currentLineKey)
    || lineOptions(currentEpIdx()).find((option) => option.provider === currentProvider)
    || null
}

// 预取下一集的缓存：key = epIdx，5 分钟有效（存 Promise 与完成结果，供在途共享）。
const prefetchCache = new Map()
const PREFETCH_TTL_MS = 5 * 60_000
const PREFETCH_WAIT_MS = 6_000
// B：点下一集时预取还在路上，从点击算起最多等 4.5 秒；超时或失败立刻走正常解析。
const PREFETCH_INFLIGHT_WAIT_MS = 4_500
// A1 详情页预取结果缓存 5 分钟（每次进入详情页最多预取点播放会播的那一集 1 次）。
const DETAIL_PREFETCH_TTL_MS = 5 * 60_000
let detailPrefetchEntry = null
let detailPrefetchStarted = false

function cachedPrefetch(epIdx) {
  const hit = prefetchCache.get(Number(epIdx))
  if (!hit) return null
  if (Date.now() - hit.at > PREFETCH_TTL_MS) {
    prefetchCache.delete(Number(epIdx))
    return null
  }
  return hit
}

// 预取与正播共用同一组参数计算（quality、preferred），保证参数完全一致、吃到同一个服务端 playCache key。
function computePlayParams({ requestedLine = '', fromEpisode = null, sameEpisode = false, preferred = '' } = {}) {
  let pref = requestedLine ? '' : (preferred || lastSuccessfulProvider || '')
  if (!requestedLine && !pref) {
    try { pref = localStorage.getItem(`kj-line:${show.id}`) || '' } catch {}
  }
  const quality = fromEpisode == null && !sameEpisode ? 1080 : actualQuality || 1080
  return { quality, preferred: pref }
}

function maybePrefetchNext(epIdx) {
  if (show?.cat === 'movie') return
  const next = nextEpisodeAfter(eps, epIdx)
  if (!next) return
  if (!shouldPrefetchNext({ duration: video.duration, currentTime: video.currentTime, hasNext: true, isMovie: show?.cat === 'movie' })) return
  const nextIdx = Number(next.idx)
  const params = computePlayParams({ requestedLine: '', fromEpisode: Number(epIdx), sameEpisode: false })
  const existing = prefetchCache.get(nextIdx)
  if (existing) {
    // 参数一致才复用/去重；当前集升级或线路变化导致 preferred/quality 变了时作废旧预取重发
    if (prefetchEntryMatches(existing, params.quality, params.preferred)) return
    prefetchCache.delete(nextIdx)
  }
  const entry = { at: Date.now(), pending: true, params, result: null, promise: null }
  entry.requestId = `next-${Date.now()}-${Math.random().toString(36).slice(2)}`
  recordPlayTiming('prewarm_start', { reason: 'prewarm', targetEp: nextIdx, mode: 'next', preferred: params.preferred, quality: params.quality })
  if (playTimingEnabled) window.__activePlayTimingRequest = { requestId: entry.requestId, targetEp: nextIdx, reason: 'prewarm' }
  entry.promise = proxyReady.then(() => resolvePrefetchPlay(show.id, nextIdx, { quality: params.quality, preferred: params.preferred }))
    .then((result) => {
      const ok = !!(result?.url && !result.error)
      recordPlayTiming('prewarm_result', { reason: 'prewarm', targetEp: nextIdx, mode: 'next', ok, provider: result?.provider || '', label: result?.line || '', quality: result?.quality || 0, error: result?.error || '' })
      if (prefetchCache.get(nextIdx) === entry) {
        if (ok) prefetchCache.set(nextIdx, { at: Date.now(), pending: false, params, result, promise: Promise.resolve(result) })
        else prefetchCache.delete(nextIdx)
      }
      return ok ? result : null
    })
    .catch(() => {
      if (prefetchCache.get(nextIdx) === entry) prefetchCache.delete(nextIdx)
      return null
    })
  prefetchCache.set(nextIdx, entry)
}

// A1 详情页预取：只对「点播放会播的那一集」发 1 次 /api/play，不预取其它集，只拿地址不碰 video。
function maybePrefetchDetailStart(epIdx) {
  if (detailPrefetchStarted) return
  if (typeof window === 'undefined' || !window.__hboDetailGuard?.enabled) return
  detailPrefetchStarted = true
  const ep = eps.find((e) => Number(e.idx) === Number(epIdx)) || eps[0]
  if (!ep) return
  const params = computePlayParams({ requestedLine: '', fromEpisode: null, sameEpisode: false })
  const entry = { epIdx: Number(ep.idx), at: Date.now(), result: null, params, promise: null }
  entry.requestId = `detail-${Date.now()}-${Math.random().toString(36).slice(2)}`
  recordPlayTiming('prewarm_start', { reason: 'prewarm', targetEp: Number(ep.idx), mode: 'detail', preferred: params.preferred, quality: params.quality })
  if (playTimingEnabled) window.__activePlayTimingRequest = { requestId: entry.requestId, targetEp: Number(ep.idx), reason: 'prewarm' }
  detailPrefetchEntry = entry
  entry.promise = proxyReady.then(() => resolvePrefetchPlay(show.id, ep.idx, { quality: params.quality, preferred: params.preferred }))
    .then((result) => {
      const ok = !!(result?.url && !result.error)
      recordPlayTiming('prewarm_result', { reason: 'prewarm', targetEp: Number(ep.idx), mode: 'detail', ok, provider: result?.provider || '', label: result?.line || '', quality: result?.quality || 0, error: result?.error || '' })
      if (detailPrefetchEntry === entry) {
        if (ok) { entry.result = result; entry.at = Date.now() } else detailPrefetchEntry = null
      }
      return ok ? result : null
    })
    .catch(() => {
      if (detailPrefetchEntry === entry) detailPrefetchEntry = null
      return null
    })
}

// 自动升级到 1080P 官方线：没有手选线路、当前在第 4/5 档线、画面已经开始走时，
// 后台按优先顺序 strict 最多试 2 条 1080P 官方线；候选先用独立的 <video> 验证能真正起播，
// 验证通过才替换当前播放源（保留进度和倍速）；任何候选失败都完全不碰当前播放，
// 继续播当前线、不弹提示。每集最多尝试一轮。
const upgradeAttempted = new Set()
const UPGRADE_PROBE_MS = 8_000

// 用独立 <video>（HLS 时用独立的 hls.js 实例）验证候选地址能否真正起播，
// 不触碰正在播放的 video / hls。返回 true 表示已拿到可播数据。
async function probeUpgradeCandidate(url, kind) {
  const isHlsSource = kind === 'hls' || isHlsUrl(url)
  const preferHlsJs = isHlsSource && shouldPreferHlsJs({
    hasMediaSource: typeof window.MediaSource !== 'undefined',
    hasManagedMediaSource: typeof window.ManagedMediaSource !== 'undefined',
    userAgent: navigator.userAgent || '',
  })
  const tester = document.createElement('video')
  tester.preload = 'auto'
  tester.muted = true
  tester.playsInline = true
  let testerHls = null
  let settled = false
  return new Promise((resolve) => {
    const finish = (ok) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { testerHls?.destroy?.() } catch {}
      tester.removeAttribute('src')
      try { tester.load() } catch {}
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), UPGRADE_PROBE_MS)
    tester.addEventListener('loadeddata', () => finish(true), { once: true })
    tester.addEventListener('canplay', () => finish(true), { once: true })
    tester.addEventListener('error', () => finish(false), { once: true })
    if (preferHlsJs) {
      loadHls()
        .then((Hls) => {
          if (settled) return
          if (!Hls?.isSupported()) throw new Error('HLS unsupported')
          testerHls = new Hls({ ...hlsBufferConfig(rate) })
          testerHls.on(Hls.Events.ERROR, (_e, data) => { if (data?.fatal) finish(false) })
          testerHls.loadSource(url)
          testerHls.attachMedia(tester)
        })
        .catch(() => finish(false))
      return
    }
    tester.src = url
    try { tester.load() } catch { finish(false) }
  })
}

async function maybeAutoUpgradeOfficial1080(generation) {
  if (manualLineKey) return
  const epIdx = currentEpIdx()
  if (upgradeAttempted.has(epIdx)) return
  const current = currentOption()
  if (!canAutoUpgradeToOfficial1080(current, { manualKey: manualLineKey })) return
  upgradeAttempted.add(epIdx)
  const attempted = new Set()
  const candidates = autoUpgradeCandidates(lineOptions(epIdx), {
    currentProvider,
    currentLabel: current?.label || '',
    manualLineKey,
    attempted,
  })
  if (!candidates.length) return
  const controller = new AbortController()
  const upgradeRequest = controller
  playRequest = controller
  const oldTime = video.currentTime || 0
  const wasPlaying = playbackWanted
  const restoreTime = () => {
    // 保留进度：新源加载后回到升级前的播放位置，并保持倍速。
    if (Number.isFinite(oldTime) && oldTime > 0) {
      try { video.currentTime = Math.min(oldTime, Math.max(0, (video.duration || oldTime + 1) - 1)) } catch {}
    }
    applyRate()
  }
  for (const candidate of candidates) {
    if (generation !== playGeneration || !playbackWanted) return
    const result = await resolvePlay(show.id, epIdx, lineKeyOf(candidate), { strict: true, quality: 1080, signal: upgradeRequest.signal }).catch(() => null)
    if (playRequest === upgradeRequest) playRequest = null
    if (generation !== playGeneration || !playbackWanted) return
    if (!result?.url || result.error || result.provider !== candidate.provider) continue
    // 先独立验证：候选真能起播才替换，验证不过就继续试下一条，当前播放一直不受影响。
    const probeOk = await probeUpgradeCandidate(result.url, result.kind || '')
    if (generation !== playGeneration || !playbackWanted) return
    if (!probeOk) continue
    // 验证通过：无缝换到 1080P 官方线，保留进度与倍速。
    const before = {
      provider: currentProvider,
      lineKey: currentLineKey,
      source: { ...currentSource },
      quality: actualQuality,
    }
    currentProvider = candidate.provider
    currentLineKey = lineKeyOf(candidate)
    currentSource = { url: result.url, kind: result.kind || '', label: candidate.label || '' }
    actualQuality = Number(result.quality || 1080)
    const switched = await new Promise((resolve) => {
      let settled = false
      const finish = (ok) => { if (!settled) { settled = true; clearTimeout(timer); resolve(ok) } }
      const onPlaying = () => finish(true)
      const onError = () => finish(false)
      const timer = setTimeout(() => finish(false), UPGRADE_PROBE_MS)
      video.addEventListener('playing', onPlaying, { once: true })
      video.addEventListener('error', onError, { once: true })
      attach(result.url, result.kind || '', onError, () => {
        if (generation !== playGeneration) return finish(false)
        restoreTime()
        if (wasPlaying) startPlayback()
        else finish(true)
      })
    })
    if (generation !== playGeneration) return
    if (!switched) {
      // 替换后起播失败（例如地址刚过期）：把旧线路原样恢复，继续播当前线，不弹提示。
      currentProvider = before.provider
      currentLineKey = before.lineKey
      currentSource = before.source
      actualQuality = before.quality
      if (before.source?.url) {
        attach(before.source.url, before.source.kind || '', () => {}, () => {
          if (generation !== playGeneration) return
          restoreTime()
          if (wasPlaying) startPlayback()
        })
      }
      continue
    }
    mediaStarted = true
    actualQuality = 1080
    rememberPlayedLine(candidate)
    updateQuality()
    renderLineList()
    sayPlayStatus(`已切换到 ${candidate.label} 线路`)
    return
  }
}

function renderLineList() {
  const options = lineOptions(currentEpIdx())
  if (!options.length) {
    lineList.innerHTML = '<p class="pl-line-empty">这一集暂时没有可选线路</p>'
    return
  }
  const groups = { official: [], normal: [] }
  for (const o of options) (groups[o.group] || groups.normal).push(o)
  const row = (o) =>
    `<button class="pl-line${lineKeyOf(o) === currentLineKey ? ' on' : ''}" type="button" data-line="${esc(lineKeyOf(o))}"${
      o.status === 'dup' || o.status === 'dead' ? ' disabled' : ''
    }><span>${esc(o.label)}</span>${o.status && o.status !== 'ok' ? `<em>${esc(STATUS_TIP[o.status] || '')}</em>` : ''}</button>`
  lineList.innerHTML = `
    ${groups.official.length ? `<p class="pl-line-group">官方线路</p>${groups.official.map(row).join('')}` : ''}
    ${groups.normal.length ? `<p class="pl-line-group">普通线路</p>${groups.normal.map(row).join('')}` : ''}`
}

document.addEventListener('click', (event) => {
  const line = event.target.closest('[data-line]')
  if (!line) return
  play(currentEpIdx(), true, line.dataset.line)
  closePops()
})

/* ---------------- 选集：侧栏一行 + 展开网格 + 播放器内抽屉 ---------------- */

let epExpanded = false

function paintEpSelection(activeIdx) {
  const idx = Number(activeIdx)
  document.querySelectorAll('.ep').forEach((button) => button.classList.toggle('on', Number(button.dataset.ep) === idx))
  const found = eps.find((e) => Number(e.idx) === idx)
  label.textContent = found ? found.label : epLabel(idx)
  epCount.textContent = `当前：${found ? found.label : epLabel(idx)}/共 ${eps.length} 集`
  plEpsTitle.textContent = `选集 · 共 ${eps.length} 集`
  const active = epList.querySelector('.ep.on')
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest', inline: 'center' })
}

function buildEpGrid() {
  epGrid.innerHTML = eps.map((e) => `<button class="ep${Number(e.idx) === currentEpIdx() ? ' on' : ''}" type="button" data-ep="${e.idx}">${e.label}</button>`).join('')
}

plEpsGrid.innerHTML = eps.map((e) => `<button class="ep${Number(e.idx) === Number(startIdx) ? ' on' : ''}" type="button" data-ep="${e.idx}">${e.label}</button>`).join('')

document.addEventListener('click', (event) => {
  if (event.target.closest('[data-pl-eps-close]')) {
    plEps.hidden = true
    showControls()
    return
  }
  if (event.target.closest('[data-pw-expand-eps]')) {
    epExpanded = !epExpanded
    const button = document.querySelector('[data-pw-expand-eps]')
    if (epExpanded) buildEpGrid()
    epList.hidden = epExpanded
    epGrid.hidden = !epExpanded
    if (button) button.textContent = epExpanded ? '收起选集 ‹' : '展开选集 ›'
    return
  }
  const epBtn = event.target.closest('[data-ep]')
  if (epBtn) {
    plEps.hidden = true
    void play(Number(epBtn.dataset.ep))
  }
})

epOverlay.addEventListener('click', () => {
  plEps.hidden = !plEps.hidden
  if (!plEps.hidden) {
    const active = plEpsGrid.querySelector('.ep.on')
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest', inline: 'center' })
    showControls({ keep: true })
  }
})

/* ---------------- 侧栏 Tab / 收起把手 / 信息卡 ---------------- */

document.addEventListener('click', (event) => {
  const tab = event.target.closest('[data-pw-tab]')
  if (tab) {
    document.querySelectorAll('[data-pw-tab]').forEach((button) => {
      const on = button === tab
      button.classList.toggle('on', on)
      button.setAttribute('aria-selected', String(on))
    })
    const eps1 = document.getElementById('pwEps')
    const cast = document.getElementById('pwCast')
    if (eps1) eps1.hidden = tab.dataset.pwTab !== 'eps'
    if (cast) cast.hidden = tab.dataset.pwTab !== 'cast'
    return
  }

  const row = event.target.closest('[data-pw-row]')
  if (row) {
    row.classList.toggle('open')
    return
  }

  if (event.target.closest('[data-pw-more]')) {
    document.getElementById('pwRelated')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return
  }

  const act = event.target.closest('[data-pw-act]')
  if (act) {
    const key = act.dataset.pwAct
    if (key === 'fav') {
      try {
        const list = JSON.parse(localStorage.getItem('kj-fav') || '[]')
        const next = [...new Set([show.id, ...list])]
        localStorage.setItem('kj-fav', JSON.stringify(next))
      } catch {}
      showToast(`已把《${show.title}》加入片单`)
    }
    if (key === 'line') {
      togglePop(linePop)
      renderLineList()
    }
    if (key === 'cast') {
      document.querySelector('[data-pw-tab="cast"]')?.click()
      document.getElementById('pwSide')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    if (key === 'dl') {
      // App 内一律交给原生：iOS 走 iosPlayer 桥（地址用真实解析源，不是 blob:），
      // 安卓走 App 自己的注入/下载面板（注入层会先于本处理拦截，这里只兜底不跳页）。
      const bridge = window.webkit?.messageHandlers?.iosPlayer
      if (bridge) {
        const idx = currentEpIdx()
        const option = lineOptions(idx).find((o) => lineKeyOf(o) === currentLineKey)
        bridge.postMessage(iosDownloadMessage({
          url: mediaUrl(),
          name: downloadName(),
          showId: show.id,
          epKey: idx,
          epLabel: epLabel(idx),
          title: show.title,
          line: currentLineKey || currentSource.label,
          lineLabel: option?.label || currentSource.label || '',
        }))
      } else if (detectDownloadHost() === 'android-app') { /* 交给安卓 App 下载面板，不走网页下载、不报错 */ }
      else void openEpisodeDownloadPanel(act)
    }
    if (key === 'share') {
      const url = location.href
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).then(() => showToast('链接已复制，去分享给朋友吧'), () => showToast('复制失败'))
      else showToast('链接已复制，去分享给朋友吧')
      try {
        window.webkit?.messageHandlers?.iosPlayer?.postMessage({ action: 'share', url, title: document.title })
      } catch {}
    }
  }
})

const pwGrid = document.getElementById('pwGrid')
const pwHandle = document.getElementById('pwHandle')
pwHandle?.addEventListener('click', () => {
  const collapsed = pwGrid.classList.toggle('collapsed')
  pwHandle.textContent = collapsed ? '›' : '‹'
  pwHandle.setAttribute('aria-label', collapsed ? '展开侧栏' : '收起侧栏')
  pwHandle.title = collapsed ? '展开侧栏' : '收起侧栏'
  try {
    localStorage.setItem('kj-pw-collapsed', collapsed ? '1' : '0')
  } catch {}
})
try {
  if (localStorage.getItem('kj-pw-collapsed') === '1') {
    pwGrid.classList.add('collapsed')
    if (pwHandle) {
      pwHandle.textContent = '›'
      pwHandle.setAttribute('aria-label', '展开侧栏')
      pwHandle.title = '展开侧栏'
    }
  }
} catch {}

/* ---------------- 全屏 / 画中画 ---------------- */

let webFull = false
function setWebFull(on) {
  webFull = on
  document.documentElement.classList.toggle('pl-webfull', on)
  player.classList.toggle('is-webfull', on)
  btnWebFull.setAttribute('aria-label', on ? '退出网页全屏' : '网页全屏')
  btnWebFull.title = on ? '退出网页全屏' : '网页全屏'
  btnWebFull.innerHTML = icon(on ? 'webfullExit' : 'webfull', 20)
  showControls()
}
btnWebFull?.addEventListener('click', () => setWebFull(!webFull))

function toggleFullscreen() {
  const doc = document
  if (doc.fullscreenElement || doc.webkitFullscreenElement) {
    ;(doc.exitFullscreen || doc.webkitExitFullscreen)?.call(doc)
    return
  }
  const el = player
  const fn = el.requestFullscreen || el.webkitRequestFullscreen
  if (fn) {
    Promise.resolve(fn.call(el)).catch(() => {
      // iOS Safari 没有元素级全屏，退回网页全屏
      setWebFull(true)
    })
  } else setWebFull(true)
}
btnFull?.addEventListener('click', () => {
  toggleFullscreen()
  try {
    window.webkit?.messageHandlers?.iosPlayer?.postMessage({ action: 'fullscreen' })
  } catch {}
})
function syncFullscreen() {
  const isFullscreen = (document.fullscreenElement || document.webkitFullscreenElement) === player
  player.classList.toggle('is-fullscreen', isFullscreen)
  if (btnFull) {
    const fullLabel = isFullscreen ? '退出全屏' : '全屏'
    btnFull.setAttribute('aria-label', fullLabel)
    btnFull.title = fullLabel
    btnFull.innerHTML = icon(isFullscreen ? 'exitfull' : 'fullscreen', 20)
  }
  showControls()
}
document.addEventListener('fullscreenchange', syncFullscreen)
document.addEventListener('webkitfullscreenchange', syncFullscreen)

btnPip?.addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture()
    else if (document.pictureInPictureEnabled && video.requestPictureInPicture) await video.requestPictureInPicture()
    else showToast('当前浏览器不支持画中画')
  } catch {
    showToast('暂时无法开启画中画')
  }
})

/* ---------------- 设置联动（设置面板 ↔ 播放器共用一份值） ---------------- */

onSettingChange((key) => {
  if (key === 'speed') {
    rate = clampRate(getSetting('speed'))
    applyRate()
  }
  if (key === 'enhance') applyHQ()
  if (key === 'fill') applyFill()
  if (key === 'danmaku') applyDm()
  if (key === 'dmOpacity' || key === 'dmSize' || key === 'dmSpeed' || key === 'dmArea') applyDmStyle()
  if (key === 'p2p') syncGear()
})

/* ---------------- 播放器：mp4 直连；m3u8 用原生或按需加载 hls.js ---------------- */

let hls = null
let hlsLoading = null
let lastBufferQualityStep = 0

function applyHlsRuntimeConfig() {
  if (!hls) return
  const cfg = hlsBufferConfig(rate)
  if (hls.config) {
    hls.config.maxBufferLength = cfg.maxBufferLength
    hls.config.maxMaxBufferLength = cfg.maxMaxBufferLength
  }
  if (!(rate > 1.5) && hls.autoLevelCapping !== -1) hls.autoLevelCapping = -1
}

function bufferAheadSeconds() {
  const ct = Number(video.currentTime) || 0
  let end = ct
  try {
    const buffered = video.buffered
    for (let i = 0; i < buffered.length; i++) {
      const start = buffered.start(i)
      const stop = buffered.end(i)
      if (stop < end - 0.01) continue
      if (start > end + 0.25) break
      end = Math.max(end, stop)
    }
  } catch {}
  return Math.max(0, end - ct)
}

function maybeAdaptHlsQuality() {
  if (!hls || !(rate > 1.5) || !Array.isArray(hls.levels) || hls.levels.length < 2) return
  const now = Date.now()
  const currentLevel = Number.isInteger(hls.currentLevel) && hls.currentLevel >= 0
    ? hls.currentLevel
    : Number.isInteger(hls.loadLevel) && hls.loadLevel >= 0 ? hls.loadLevel : 0
  const step = nextBufferQualityCap({
    cap: hls.autoLevelCapping,
    levelCount: hls.levels.length,
    currentLevel,
    bufferAhead: bufferAheadSeconds(),
    rate,
    now,
    lastActionAt: lastBufferQualityStep,
  })
  if (step.action === 'down' || step.action === 'up') {
    hls.autoLevelCapping = step.cap
    lastBufferQualityStep = now
    updateQuality()
  }
}

function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls)
  if (!hlsLoading) {
    // hls.js 打包进本站（npm 依赖动态 import），不再从 jsdelivr 拉。
    hlsLoading = import('hls.js').then((m) => {
      window.Hls = m.default || m
      return window.Hls
    })
  }
  return hlsLoading
}

const isHlsUrl = (value) => /\.m3u8(\?|$)/i.test(String(value || ''))

function attach(url, kind = '', onFatal = () => {}, onAttached = () => {}) {
  const attempt = ++playbackAttemptId
  // 换源/换集就重新计进度：上一集停在 500 秒，下一集从头开始不能被当成「在播」。
  lastAdvanceAt = 0
  lastAdvancePosition = -1
  if (hls) {
    hls.destroy()
    hls = null
  }
  video.preload = 'auto'
  video.removeAttribute('src')
  video.load()
  if (!url) return
  const isHlsSource = kind === 'hls' || isHlsUrl(url)
  const canPlayNativeHls = isHlsSource && !!video.canPlayType('application/vnd.apple.mpegurl')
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
        hls = new Hls({ ...hlsBufferConfig(rate) })
        hls.on(Hls.Events.ERROR, (_e, data) => {
          const failedUrl = data?.url || data?.context?.url || currentSource?.url || ''
          const expiry = (() => {
            try {
              const parsed = new URL(failedUrl)
              return Object.fromEntries([...parsed.searchParams].filter(([key]) => /exp|expire|deadline|timestamp/i.test(key)).map(([key, value]) => [key, value]))
            } catch { return {} }
          })()
          recordPlayTiming('hls_error', { fatal: !!data?.fatal, type: data?.type || '', details: data?.details || '', reason: data?.reason || '', responseCode: data?.response?.code || data?.networkDetails?.status || null, targetEp: activeEpisode, provider: currentProvider, label: currentSource?.label || '', hostname: (() => { try { return new URL(failedUrl).hostname } catch { return '' } })(), expires: expiry, sourceAgeMs: window.__playTimingEvents?.filter((event) => event.kind === 'source_ready' && event.targetEp === Number(activeEpisode)).slice(-1)[0] ? performance.timeOrigin + performance.now() - window.__playTimingEvents.filter((event) => event.kind === 'source_ready' && event.targetEp === Number(activeEpisode)).slice(-1)[0].at : null })
          if (playTimingEnabled && failedUrl) {
            window.__failedMediaSources ||= []
            window.__failedMediaSources.push({ url: failedUrl, provider: currentProvider, label: currentSource?.label || '' })
          }
          if (attempt === playbackAttemptId && data?.fatal) onFatal()
        })
        hls.on(Hls.Events.MEDIA_ATTACHED, () => {
          if (attempt !== playbackAttemptId) return
          applyRate()
          onAttached()
        })
        hls.loadSource(url)
        hls.attachMedia(video)
      })
      .catch(() => {
        if (attempt !== playbackAttemptId) return
        if (canPlayNativeHls) {
          video.src = url
          video.load()
          applyRate()
          onAttached()
          return
        }
        onFatal()
      })
    return
  }
  video.src = url
  video.load()
  applyRate()
  onAttached()
}

/* ---------------- 线路数据 ---------------- */

async function ensureLines(epIdx) {
  if (linesByEp.has(Number(epIdx))) return
  await proxyReady
  if (linesByEp.has(Number(epIdx))) return
  const j = await fetchLines(show.id, epIdx).catch(() => null)
  if (j) mergeLineOptions(epIdx, j.options)
}

// 快取起播返回的线路列表只是「库里已验证的部分线路」：标记出来，
// 换线前补拉一次完整列表，避免把「库里没有这条线」当成「这一集没有这条线」。
const lineListState = new Map()

function markLineListPartial(epIdx) {
  const key = Number(epIdx)
  const state = lineListState.get(key) || { partial: false, promise: null }
  lineListState.set(key, { ...state, partial: true })
}

async function refreshLineList(epIdx) {
  const key = Number(epIdx)
  const state = lineListState.get(key) || { partial: false, promise: null }
  if (state.promise) return state.promise
  const promise = (async () => {
    await proxyReady
    const j = await fetchLines(show.id, key).catch(() => null)
    if (j) {
      mergeLineOptions(key, j.options)
      lineListState.set(key, { partial: false, promise: null })
    } else {
      lineListState.set(key, { partial: true, promise: null })
    }
  })()
  lineListState.set(key, { ...state, promise })
  return promise
}

function currentEpIdx() {
  return Number(document.querySelector('.ep.on')?.dataset.ep ?? eps[0]?.idx ?? 0)
}

// 当前这一集真正解析出的源地址（/api/play 返回、attach 用的那个）。
// hls.js 播放时 video.currentSrc 是 blob: 地址，下载绝不能用它。
let currentSource = { url: '', kind: '', label: '' }

function mediaUrl() {
  if (isUsableMediaUrl(currentSource.url)) return currentSource.url
  const ep = eps.find((e) => Number(e.idx) === currentEpIdx())
  return isUsableMediaUrl(ep?.url) ? ep.url : ''
}

function downloadName() {
  const url = mediaUrl()
  const match = /\.(mp4|m4v|mov|mkv|ts)(?:[?#]|$)/i.exec(url || '')
  const ext = match ? `.${match[1].toLowerCase()}` : '.mp4'
  return episodeDownloadName({ title: show.title, episodeLabel: epLabel(currentEpIdx()), ext })
}


/* ---------------- 网页批量下载（选集面板 + 队列浮窗） ----------------
   只在普通浏览器里出现：App 内 dl 已在上面的处理器里交给原生，这里不会被调用。
   每集在轮到它时才解析地址（直链会过期）；队列同时上限 2/3 集（默认 3）；
   全页分片总并发由共享闸限制在 8 以内。切集/换线路播放不影响在跑的队列。 */

let downloadQueue = null
const directStartingKeys = new Set()
let downloadDirHandle = null
let downloadPanelEl = null
let downloadListEl = null
let downloadIdleNotifiedFor = ''
const webSegmentLimiter = createSegmentLimiter(8)
const completedDownloadKeys = new Set()

function webDownloadConcurrency() {
  try {
    const saved = Number(localStorage.getItem('kj-web-dl-concurrency'))
    return saved === 2 ? 2 : 3
  } catch { return 3 }
}

function dlTaskState(epIdx) {
  const key = `${show.id}:${Number(epIdx)}`
  const task = downloadQueue?.snapshot().find((t) => t.key === key)
  if (task && ['queued', 'running', 'done', 'handed-off'].includes(task.status)) return task.status
  if (completedDownloadKeys.has(key)) return 'done'
  return ''
}

async function nextSourceForEpisode(epIdx, triedLines) {
  await ensureLines(epIdx).catch(() => null)
  const tried = triedLines instanceof Set ? triedLines : new Set(triedLines || [])
  const options = rankDownloadLines(lineOptions(epIdx))
    .filter((o) => o.status !== 'dead' && o.status !== 'dup' && !tried.has(downloadLineKey(o)) && !tried.has(o.label))
  for (const candidate of options) {
    const resolved = await resolvePlay(show.id, epIdx, lineKeyOf(candidate), { strict: true }).catch(() => null)
    if (resolved?.url && !resolved.error) {
      return { url: resolved.url, kind: resolved.kind || '', label: candidate.label, lineKey: downloadLineKey(candidate) }
    }
  }
  return null
}

async function resolveEpisodeSource(task) {
  await ensureLines(task.epIdx).catch(() => null)
  const options = rankDownloadLines(lineOptions(task.epIdx))
    .filter((o) => o.status !== 'dead' && o.status !== 'dup' && o.status !== 'member')
  const candidates = options
  const failures = []
  let needsLogin = false
  for (const candidate of candidates) {
    const resolved = await resolvePlay(show.id, task.epIdx, lineKeyOf(candidate), { strict: true }).catch(() => null)
    if (resolved?.url && !resolved.error) {
      return {
        url: resolved.url,
        kind: resolved.kind || '',
        label: candidate.label || resolved.provider || task.lineLabel || '',
        lineKey: downloadLineKey(candidate),
      }
    }
    if (resolved?.error === 'login_required') needsLogin = true
    failures.push(`${candidate.label || candidate.provider || '其他线路'}：${resolved?.detail || resolved?.error || '解析失败'}`)
  }
  if (needsLogin) throw new Error('这一集需要登录/会员')
  throw new Error(failures.length ? `本集暂无可下载线路；试过线路：${failures.join('；')}` : '本集暂无可下载线路')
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
      const candidates = rankDownloadLines(lineOptions(task.epIdx))
        .filter((o) => o.status !== 'dead' && o.status !== 'dup' && o.status !== 'member')
      for (const candidate of candidates) {
        const resolved = await resolvePlay(show.id, task.epIdx, lineKeyOf(candidate), { strict: true }).catch(() => null)
        if (resolved?.url && !resolved.error) return { url: resolved.url, kind: resolved.kind || '', label: candidate.label, lineKey: downloadLineKey(candidate) }
      }
      return null
    },
    onProgress,
    onSourceLabel,
    onStatus: (text) => showToast(text),
  })
  if (result?.delegated) throw new Error('已交给 App 下载')
  if (result?.needsUserClick) showToast('片源不允许网页直接拉取，直链已备好，请在下载列表点「点击直链下载」')
  else if (result?.format === 'ts') showToast(`已存为 .ts 文件：${result.fileName}`)
  return result
}

function renderDownloadList(tasks) {
  if (!downloadListEl) {
    downloadListEl = document.createElement('div')
    downloadListEl.className = 'web-dl-list'
    document.body.appendChild(downloadListEl)
    downloadListEl.addEventListener('click', (event) => {
      const cancelBtn = event.target.closest('[data-dl-cancel]')
      const retryBtn = event.target.closest('[data-dl-retry]')
      if (event.target.closest('[data-dl-cancel-all]')) downloadQueue?.cancelAll()
      else if (event.target.closest('[data-dl-close]')) downloadListEl.hidden = true
      else if (cancelBtn) downloadQueue?.cancel(cancelBtn.dataset.dlCancel)
      else if (retryBtn) downloadQueue?.retry(retryBtn.dataset.dlRetry)
    })
  }
  downloadListEl.hidden = false
  const speedText = (bps) => (bps > 1048576 ? `${(bps / 1048576).toFixed(1)} MB/s` : `${Math.round((bps || 0) / 1024)} KB/s`)
  const statusText = (t) => {
    const line = t.lineLabel ? ` · ${t.lineLabel}` : ''
    if (t.status === 'queued') return `排队中${line}`
    if (t.status === 'running') return `${t.percent}% · ${speedText(t.speedBps)}${line}`
    if (t.status === 'done') return `已完成${line}`
    if (t.status === 'handed-off') return `直链待下载（片源不允许网页直拉，点直链才开始）${line}`
    if (t.status === 'failed') return `失败：${t.error || '稍后再试'}${line}`
    if (t.status === 'cancelled') return '已取消'
    return t.status
  }
  downloadListEl.innerHTML = `
    <div class="web-dl-list-head"><b>下载列表</b>
      <button type="button" data-dl-cancel-all>全部取消</button>
      <button type="button" data-dl-close aria-label="收起">×</button>
    </div>
    ${tasks.map((t) => `<div class="web-dl-row">
      <span class="web-dl-row-label">${esc(t.label)}${t.status === 'running' ? ` <i>${t.percent}%</i>` : ''}</span>
      <span class="web-dl-row-status">${esc(statusText(t))}</span>
      ${['queued', 'running'].includes(t.status) ? `<button type="button" data-dl-cancel="${esc(t.id)}">取消</button>` : ''}
      ${t.status === 'handed-off' && t.nativeUrl ? `<a class="web-dl-direct" href="${esc(t.nativeUrl)}"${t.fileName ? ` download="${esc(t.fileName)}"` : ''} target="_blank" rel="noopener">点击直链下载</a>` : ''}
      ${['failed', 'cancelled', 'handed-off'].includes(t.status) ? `<button type="button" data-dl-retry="${esc(t.id)}">重试</button>` : ''}
    </div>`).join('')}`
  for (const task of tasks) {
    if (task.status === 'done') completedDownloadKeys.add(task.key)
    void upsertDownloadRecord({
      key: task.key,
      showId: show.id,
      epIdx: task.epIdx,
      title: show.title,
      label: task.label,
      fileName: task.fileName || '',
      size: task.result?.size || 0,
      poster: show.poster_hd || show.poster || '',
      status: task.status,
      percent: task.percent || 0,
      error: task.error || '',
    })
  }
  if (downloadQueue && !downloadQueue.busy && tasks.length) {
    const signature = tasks.map((t) => `${t.key}:${t.status}`).join('|')
    if (downloadIdleNotifiedFor !== signature) {
      downloadIdleNotifiedFor = signature
      const done = tasks.filter((t) => t.status === 'done').length
      if (done) showToast(`下载完成 ${done} 集`)
      const handed = tasks.filter((t) => t.status === 'handed-off').length
      if (handed) showToast(`已备好直链 ${handed} 集，点下载列表里的直链下载（还没开始下载）`)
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
  })
  window.addEventListener('beforeunload', (event) => {
    if (downloadQueue?.busy) {
      event.preventDefault()
      event.returnValue = ''
    }
  })
  return downloadQueue
}

async function openEpisodeDownloadPanel() {
  if (detectDownloadHost() !== 'browser') return
  let signedIn = false
  try { signedIn = !!localStorage.getItem('kj-auth-token') } catch {}
  if (!signedIn) {
    showToast('登录后才能下载本集')
    document.querySelector('[data-action="login"]')?.click()
    return
  }
  const { mode, episodes: downloadable } = planEpisodeDownload(eps, isDownloadableEpisode)
  if (mode === 'direct') {
    if (downloadPanelEl) downloadPanelEl.hidden = true
    const onlyIdx = Number(downloadable[0].idx)
    const action = directDownloadAction(dlTaskState(onlyIdx))
    if (action === 'busy' || directStartingKeys.has(onlyIdx)) {
      showToast('正在下载')
      if (downloadQueue) renderDownloadList(downloadQueue.snapshot())
      return
    }
    if (action === 'done') {
      showToast('已下载过')
      return
    }
    directStartingKeys.add(onlyIdx)
    void startDownloadTasks([onlyIdx]).catch(() => {}).finally(() => { directStartingKeys.delete(onlyIdx) })
    return
  }
  if (!downloadPanelEl) {
    downloadPanelEl = document.createElement('div')
    downloadPanelEl.className = 'web-dl-panel'
    downloadPanelEl.hidden = true
    document.body.appendChild(downloadPanelEl)
  }
  const panel = downloadPanelEl
  const currentIdx = currentEpIdx()
  const concurrency = webDownloadConcurrency()
  const row = (e) => {
    const state = dlTaskState(e.idx)
    const mark = state === 'done' ? '已下过' : state === 'running' || state === 'queued' ? '正在下' : state === 'handed-off' ? '直链待下载' : ''
    const disabled = state && state !== 'handed-off' ? ' disabled' : ''
    return `<label class="web-dl-ep"><input type="checkbox" value="${e.idx}"${Number(e.idx) === Number(currentIdx) && !state ? ' checked' : ''}${disabled}> ${esc(e.label)}${mark ? ` <em>${mark}</em>` : ''}</label>`
  }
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
      <div class="web-dl-eps">${downloadable.map(row).join('')}</div>
      <div class="web-dl-foot">
        <span data-dl-count></span>
        <button type="button" data-dl-start class="web-dl-start"></button>
      </div>
    </div>`
  const countEl = panel.querySelector('[data-dl-count]')
  const startBtn = panel.querySelector('[data-dl-start]')
  const refreshCount = () => {
    const n = panel.querySelectorAll('.web-dl-eps input:not(:disabled):checked').length
    countEl.textContent = `已选 ${n} 集`
    startBtn.textContent = `开始下载（${n} 集）`
  }
  panel.querySelector('[data-dl-concurrency]')?.addEventListener('change', (event) => {
    const value = event.target.value === '2' ? 2 : 3
    try { localStorage.setItem('kj-web-dl-concurrency', String(value)) } catch {}
    downloadQueue?.setConcurrency(value)
  })
  panel.addEventListener('change', refreshCount)
  panel.querySelector('[data-dl-panel-close]')?.addEventListener('click', () => { panel.hidden = true })
  startBtn.addEventListener('click', () => {
    const selected = [...panel.querySelectorAll('.web-dl-eps input:not(:disabled):checked')].map((input) => Number(input.value))
    if (!selected.length) { showToast('先选一集'); return }
    return startDownloadTasks(selected, panel.querySelector('[data-dl-concurrency]'))
  })
  refreshCount()
  panel.hidden = false
}

async function startDownloadTasks(selected, concSelect = null) {
  let concurrencyWanted = concSelect ? (concSelect.value === '2' ? 2 : 3) : webDownloadConcurrency()
  downloadDirHandle = null
  // 写权限必须在点击「开始下载」当下拿：浏览器保存/目录选择器只认用户手势，
  // 队列异步跑起来后（解析要等网络）再弹必失败。单集也先选目录——选中的
  // 目录句柄全程复用，每集在该目录里写文件；用户取消选目录就什么都不排队。
  downloadDirHandle = await getSaved('directory').catch(() => null)
  if (downloadDirHandle) {
    const permission = await downloadDirHandle.queryPermission?.({ mode: 'readwrite' }).catch(() => 'denied')
    if (permission !== 'granted') downloadDirHandle = null
  }
  if (!downloadDirHandle && typeof window.showDirectoryPicker === 'function') {
    try {
      downloadDirHandle = await pickDownloadDirectory(window)
      if (downloadDirHandle) await setSaved('directory', downloadDirHandle)
    } catch (error) {
      if (error?.name === 'AbortError') return
      downloadDirHandle = null
    }
  }
  if (selected.length > 1 && !downloadDirHandle) {
    concurrencyWanted = 1
    showToast('这个浏览器只能一集一集下')
  }
  const queue = ensureDownloadQueue()
  queue.setConcurrency(concurrencyWanted)
  try { if (concSelect) localStorage.setItem('kj-web-dl-concurrency', String(concSelect.value === '2' ? 2 : 3)) } catch {}
  if (downloadPanelEl) downloadPanelEl.hidden = true
  const isCurrent = (epIdx) => Number(epIdx) === Number(currentEpIdx())
  queue.enqueue(selected.map((epIdx) => {
    const ep = eps.find((e) => Number(e.idx) === Number(epIdx))
    return {
      key: `${show.id}:${Number(epIdx)}`,
      showId: show.id,
      title: show.title,
      epIdx: Number(epIdx),
      label: ep?.label || epLabel(epIdx),
      lineLabel: isCurrent(epIdx) ? currentSource.label : '',
      preferredLine: isCurrent(epIdx) ? currentLineKey : '',
    }
  }))
  renderDownloadList(queue.snapshot())
}

/* ---------------- 播放主流程 ---------------- */

let skipInfo = null
let skipDone = { intro: false, outro: false }
let playGeneration = 0
let playbackAttemptId = 0
let playRequest = null
let pending = false
let playbackWanted = false
let switchingAutomatically = false
let switchingGeneration = null
let activeEpisode = null
let mediaStarted = false
let cancelMediaWait = null
let actualQuality = 0
let stallState = null
let stallTimer = null
let nextTarget = null
let nextCancelledFor = null
const failedLines = new Set()
let playbackAttemptResultSent = false
let activeAttemptId = ''
const MAX_AUTO_ALTERNATIVES = 4
const nextCue = document.getElementById('nextCue')
const nextCueText = document.getElementById('nextCueText')
const playTimingEnabled = new URLSearchParams(location.search).get('debug_play_timing') === '1'
function recordPlayTiming(kind, detail = {}) {
  if (!playTimingEnabled) return
  window.__playTimingEvents ||= []
  window.__playTimingEvents.push({ kind, at: performance.timeOrigin + performance.now(), ...detail })
}

function clearNextCue() {
  nextTarget = null
  if (nextCue) nextCue.hidden = true
}

function scheduleNextEpisode() {
  const current = currentEpIdx()
  const next = !pending && mediaStarted && activeEpisode === current && show.cat !== 'movie' && nextEpisodeAfter(eps, current)
  if (!next || !shouldShowNextCue({ duration: video.duration, currentTime: video.currentTime, current, cancelled: nextCancelledFor })) {
    clearNextCue()
    return
  }
  if (nextTarget !== Number(next.idx)) {
    clearNextCue()
    nextTarget = Number(next.idx)
    nextCueText.textContent = `即将播放${next.label || epLabel(next.idx)}`
    nextCue.hidden = false
  }
}

document.getElementById('nextPlayNow')?.addEventListener('click', () => {
  const current = currentEpIdx()
  const target = nextTarget
  clearNextCue()
  if (target != null && current === activeEpisode && nextCancelledFor !== current) {
    nextCancelledFor = current
    void play(target, true, '', { fromEpisode: current })
  }
})
document.getElementById('nextCancel')?.addEventListener('click', () => {
  nextCancelledFor = currentEpIdx()
  clearNextCue()
})

function resetStallCheck() {
  stallState = null
  clearTimeout(stallTimer)
  stallTimer = null
}

function scheduleStallCheck(generation) {
  clearTimeout(stallTimer)
  stallTimer = setTimeout(() => {
    const suspended = generation !== playGeneration || pending || video.paused || document.visibilityState === 'hidden' || video.seeking || dragging || document.pictureInPictureElement
    stallState = sampleStall(stallState, { now: Date.now(), position: video.currentTime || 0, suspended })
    if (stallState?.expired) void switchToNextLine(generation, { preferSameLanguageOfficial1080: !manualLineKey })
    else if (!suspended) scheduleStallCheck(generation)
  }, 1_000)
}

async function switchToNextLine(generation = playGeneration, { afterRefresh = false, preferSameLanguageOfficial1080 = false } = {}) {
  clearActiveFailureTimer()
  if (generation !== playGeneration || switchingAutomatically || !playbackWanted ||
      document.visibilityState === 'hidden' || video.seeking || dragging || document.pictureInPictureElement) return
  pending = false
  // 只排除「当前这一条线」（provider|label），同 provider 的其他语言版本仍可尝试。
  failedLines.add(currentLineKey || `${currentProvider}|`)
  // 从算候选这一刻就占住换线锁：补拉列表最多要等 8 秒，两次恢复若都等到这里结束，
  // 会各自对同一条备用线发一次严格解析（2026-11-22 审核 P1-2）。
  switchingAutomatically = true
  switchingGeneration = generation
  try {
    const epIdx = currentEpIdx()
    // 这一集的清单如果只是快取起播带回的「库里已验证线路」，换线时要补拉完整清单。
    // 补拉与换线并行：已经有候选就立刻换线；只有零候选时才在下面有界等待。
    const partial = Boolean(lineListState.get(Number(epIdx))?.partial)
    const refresh = partial && !afterRefresh ? refreshLineList(epIdx) : null
    // 候选规则（含「手选后不换语言」）放在 player-policy 里，单测覆盖同一条调用链。
    const autoSwitch = () => autoSwitchCandidates(lineOptions(epIdx), {
      currentKey: currentLineKey,
      currentProvider,
      failed: failedLines,
      manualKey: manualLineKey,
    })
    let candidates = autoSwitch()
    const plan = autoSwitchPlan({
      candidateCount: candidates.length,
      partial,
      afterRefresh,
    })
    if (plan === 'await-refresh') {
      await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, 8_000))])
      if (generation !== playGeneration) return
      candidates = autoSwitch()
    }
    // 手上的候选（可能只是快取里的那几条）全试过仍失败、或等完窗口仍没有候选时，
    // 补拉可能带回还没试过的新线路：只要还没真的播起来，就挂一次「补拉回来再试」，
    // 不能提示完「所有线路失败」就永不重试（2026-11-22 审核 P1-1）。
    const scheduleRetryAfterRefresh = () => {
      if (!refresh || !shouldScheduleRefreshRetry({ partial, afterRefresh })) return false
      void refresh.then(() => {
        if (generation !== playGeneration) return
        // 缓冲卡死时 paused=false 但进度不动，不能被当成已恢复（2026-11-22 审核 P1-2）。
        const resumed = playbackResumed({ paused: video.paused, ended: video.ended, advancing: playbackAdvancing() })
        if (shouldRetrySwitchAfterRefresh({ wanted: playbackWanted, switching: switchingAutomatically, playing: resumed })) {
          void switchToNextLine(generation, { afterRefresh: true, preferSameLanguageOfficial1080 })
        }
      })
      return true
    }
    if (!candidates.length) {
      if (!afterRefresh) {
        if (scheduleRetryAfterRefresh()) {
          sayPlayStatus('正在重新获取线路列表…')
        } else if (manualLineKey) {
          const failedLabel = lineLabelOfKey(manualLineKey) || '所选'
          sayPlayStatus(`所选线路「${failedLabel}」播放失败，不会自动换成其他语言版本，请手动选择其他线路。`)
        } else {
          sayPlayStatus('当前集的其他线路也不可用，请手动选择线路。')
        }
      }
      return
    }
    const oldTime = video.currentTime || 0
    const wasPlaying = playbackWanted
    const requestedProviders = new Set(candidates.map((option) => option.provider))
    let ordered = rankPlayableLines(candidates, { preferred: lastSuccessfulProvider, targetQuality: 1080 })
    if (preferSameLanguageOfficial1080 && shouldApplyOfficialFiveTierSwitch({ manualKey: manualLineKey, preferred: activePlayPreferred })) {
      const allOptions = lineOptions(epIdx)
      const defaultLabel = allOptions.find((o) => o.originDefault)?.label || ''
      const failedLabel = allOptions.find((o) => lineKeyOf(o) === currentLineKey)?.label || ''
      ordered = sortSameLanguageOfficial1080First(ordered, defaultLabel || failedLabel)
    }
    for (const candidate of ordered.slice(0, MAX_AUTO_ALTERNATIVES)) {
      if (generation !== playGeneration || !playbackWanted) return
      const controller = new AbortController()
      playRequest = controller
      const result = await resolvePlay(show.id, currentEpIdx(), candidate.key || candidate.provider, { quality: 1080, strict: true, signal: controller.signal }).catch(() => null)
      if (playRequest === controller) playRequest = null
      if (generation !== playGeneration || !playbackWanted) return
      if (!result?.url || result.error || result.provider !== candidate.provider || !requestedProviders.has(result.provider)) {
        failedLines.add(lineKeyOf(candidate))
        continue
      }
      currentProvider = candidate.provider
      currentLineKey = candidate.key || lineKeyOf(candidate)
      currentSource = { url: result.url, kind: result.kind || '', label: candidate.label || '' }
      const switched = await new Promise((resolve) => {
        let metadataReady = false
        let started = false
        let settled = false
        const onMetadata = () => {
          if (generation !== playGeneration || !playbackWanted) return finish(false)
          metadataReady = true
          video.currentTime = Math.min(oldTime, Math.max(0, (video.duration || oldTime + 1) - 1))
          applyRate()
          if (wasPlaying) startPlayback()
          else finish(true)
        }
        const onPlaying = () => { started = true; finish(true) }
        const finish = (ok) => {
          if (settled) return
          settled = true
          clearTimeout(timeout)
          video.removeEventListener('playing', onPlaying)
          video.removeEventListener('error', onError)
          video.removeEventListener('loadedmetadata', onMetadata)
          resolve(ok && (started || !wasPlaying && metadataReady))
        }
        const onError = () => finish(false)
        const timeout = setTimeout(() => {
          finish(false)
          if (generation === playGeneration && playbackWanted && !playbackAttemptResultSent) {
            failedLines.add(lineKeyOf(candidate))
            playbackAttemptResultSent = true
            void reportPlaybackResult(show.id, candidate.provider, false, activeAttemptId)
          }
        }, 8_000)
        video.addEventListener('playing', onPlaying, { once: true })
        video.addEventListener('error', onError, { once: true })
        video.addEventListener('loadedmetadata', onMetadata, { once: true })
        currentProvider = candidate.provider
        activeAttemptId = result.attemptId || ''
        playbackAttemptResultSent = false
        attach(result.url, result.kind, () => finish(false), () => {
          if (generation !== playGeneration) return finish(false)
          if (video.readyState >= 1) onMetadata()
        })
      })
      if (generation !== playGeneration) return
      if (!switched) {
        failedLines.add(lineKeyOf(candidate))
        if (playbackWanted && !playbackAttemptResultSent) {
          playbackAttemptResultSent = true
          void reportPlaybackResult(show.id, candidate.provider, false, activeAttemptId)
        }
        continue
      }
      mediaStarted = true
      if (!playbackAttemptResultSent) {
        playbackAttemptResultSent = true
        void reportPlaybackResult(show.id, currentProvider, true, activeAttemptId)
      }
      lastSuccessfulProvider = currentProvider
      actualQuality = Number(result.quality || 0)
      // 自动换线落到第 4/5 档（采集线 / 4K / 海外）的备用线不能被记住：否则以后每集都先试它。
      rememberPlayedLine(candidate, { manual: !!manualLineKey })
      updateQuality()
      renderLineList()
      mergeLineOptions(epIdx, result.options)
      skipInfo = result.skip || skipInfo
      resetStallCheck()
      if (wasPlaying) startPlayback()
      sayPlayStatus(`已自动切换到 ${candidate.label} 线路`)
      // 换到第 4/5 档备用线后同样在后台尝试升级到 1080P 官方线（每集一轮）。
      void maybeAutoUpgradeOfficial1080(generation)
      return
    }
    if (scheduleRetryAfterRefresh()) {
      sayPlayStatus('当前线路都不可用，正在重新获取线路列表…')
    } else {
      sayPlayStatus('当前集所有可用线路均播放失败，请手动选择线路。')
    }
  } finally {
    if (switchingGeneration === generation) {
      switchingAutomatically = false
      switchingGeneration = null
      resetStallCheck()
      if (playing()) scheduleStallCheck(generation)
    }
  }
}

let activeFailureTimer = null
function clearActiveFailureTimer() {
  if (activeFailureTimer) { clearTimeout(activeFailureTimer); activeFailureTimer = null }
}

async function play(idx, autoplay = true, requestedLine = '', { fromEpisode = null, preferred = '' } = {}) {
  const ep = eps.find((e) => Number(e.idx) === Number(idx)) || eps[0]
  const timingRequest = playTimingEnabled ? window.__activePlayTimingRequest : null
  if (playTimingEnabled) window.__activePlayTimingRequest = null
  recordPlayTiming('play_intent', { reason: fromEpisode == null ? 'user' : 'next', targetEp: Number(ep?.idx), fromEpisode: fromEpisode == null ? null : Number(fromEpisode), requestedLine: String(requestedLine || '') })
  if (!ep) return
  const sameEpisode = Number(ep.idx) === activeEpisode
  // 手选线路只在这一次播放内生效；换集或普通播放时清空，恢复自动选线。
  manualLineKey = requestedLine ? String(requestedLine) : ''
  const resumeAt = sameEpisode ? video.currentTime : resumeIdx != null && Number(ep.idx) === Number(resumeIdx) ? resumeTime : 0
  if (video.currentTime > 0 && mediaStarted && activeEpisode != null) {
    void saveProgress({ showId: show.id, idx: activeEpisode, position: video.currentTime, duration: video.duration || null }, { force: true })
  }
  const generation = ++playGeneration
  playRequest?.abort()
  cancelMediaWait?.()
  playRequest = new AbortController()
  const requestSignal = playRequest.signal
  pending = true
  playbackWanted = autoplay
  playbackAttemptResultSent = false
  activeAttemptId = ''
  switchingAutomatically = false
  switchingGeneration = null
  attach('')
  if (!sameEpisode) currentSource = { url: '', kind: '', label: '' }
  playbackWanted = autoplay
  activeEpisode = null
  mediaStarted = false
  lastSavedSecond = -10
  if (!sameEpisode) nextCancelledFor = null
  resetStallCheck()
  failedLines.clear()
  clearNextCue()
  if (!requestedLine) preferred = preferred || lastSuccessfulProvider
  skipDone = { intro: false, outro: false }
  clearPlayStatus()
  paintEpSelection(ep.idx)
  if (!requestedLine && !preferred) {
    try { preferred = localStorage.getItem(`kj-line:${show.id}`) || '' } catch {}
  }
  // 记录本次起播实际传给 /api/play 的 preferred：换线是否套五层只看它，不看换线时已变化的 lastSuccessfulProvider。
  activePlayPreferred = requestedLine ? '' : String(preferred || '')
  await proxyReady
  if (generation !== playGeneration) return
  const playQuality = fromEpisode == null && !sameEpisode ? 1080 : actualQuality || 1080
  let fresh = null
  let usedPrefetch = false
  // A1 详情页预取：已完成直接用，还在路上就等它不新发；失败立刻走正常解析。放行前不 attach 保证不自动播放。
  const detailEntry = !requestedLine && fromEpisode == null ? detailPrefetchEntry : null
  if (detailEntry && Number(detailEntry.epIdx) === Number(ep.idx)
      && Date.now() - detailEntry.at < DETAIL_PREFETCH_TTL_MS
      && detailEntry.params.quality === playQuality && String(detailEntry.params.preferred || '') === String(preferred || '')) {
    recordPlayTiming('prewarm_cache_wait', { reason: 'user', targetEp: Number(ep.idx), requestId: detailEntry.requestId, inFlight: !detailEntry.result })
    const preResult = detailEntry.result ? await Promise.resolve(detailEntry.result) : await (detailEntry.promise || Promise.resolve(null))
    if (generation !== playGeneration) return
    if (preResult?.url && !preResult.error) {
      fresh = preResult
      recordPlayTiming('prewarm_cache_hit', { reason: 'user', targetEp: Number(ep.idx), requestId: detailEntry.requestId })
      if (window.__hboWhenPlayAllowed) await window.__hboWhenPlayAllowed()
      if (generation !== playGeneration) return
    }
  }
  // B 下一集预取：已完成直接用；在途最多等 4.5s（从点击算起），超时或错误立刻走正常解析。
  const rawPrefetched = !fresh && fromEpisode != null && !requestedLine ? cachedPrefetch(ep.idx) : null
  // 审核返工：复用成品或等待在途前先核对 quality/preferred；参数不一致的预取丢弃，直接走本次正常解析。
  const prefetched = rawPrefetched && prefetchEntryMatches(rawPrefetched, playQuality, preferred) ? rawPrefetched : null
  if (rawPrefetched && !prefetched) prefetchCache.delete(Number(ep.idx))
  if (!fresh && prefetched?.result && !prefetched.pending) {
    fresh = prefetched.result
    usedPrefetch = true
    prefetchCache.delete(Number(ep.idx))
  } else if (!fresh && prefetched?.promise) {
    const waited = await Promise.race([
      prefetched.promise,
      new Promise((r) => setTimeout(() => r('__pref_timeout__'), PREFETCH_INFLIGHT_WAIT_MS)),
    ])
    if (generation !== playGeneration) return
    if (waited && waited !== '__pref_timeout__' && waited.url && !waited.error) {
      fresh = waited
      usedPrefetch = true
      prefetchCache.delete(Number(ep.idx))
    }
  }
  if (!fresh) {
    recordPlayTiming('resolve_start', { reason: fromEpisode == null ? (requestedLine ? 'switch' : 'user') : (requestedLine ? 'switch' : 'next'), targetEp: Number(ep.idx), line: requestedLine, quality: playQuality, preferred })
    fresh = await resolvePlayDeduped(resolvePlay, show.id, ep.idx, requestedLine, {
      // 手选线路严格按点的这一条解析，粤语失败就提示不可用，不回退到普通话。
      ...lineRequestOptions(requestedLine),
      quality: playQuality,
      preferred,
      measureReason: fromEpisode == null ? (requestedLine ? 'switch' : 'user') : (requestedLine ? 'switch' : 'next'),
      signal: requestSignal,
    }).catch(() => null)
  }
  if (generation !== playGeneration) return
  if (playRequest?.signal === requestSignal) playRequest = null
  // 快取起播的线路列表可能只是库里已验证的那几条：先补拉一次完整列表（后台进行，不挡起播）。
  if (needsFullLineList(fresh)) {
    const partial = Boolean(fresh?.optionsPartial)
    if (partial) markLineListPartial(ep.idx)
    void (partial ? refreshLineList(ep.idx) : ensureLines(ep.idx)).then(() => {
      if (generation === playGeneration) renderLineList()
    })
  }
  if (!fresh) {
    pending = false
    if (playRequest?.signal === requestSignal) playRequest = null
    resetStallCheck()
    if (generation === playGeneration) sayPlayStatus('本集没有通过真实首片验证的可用线路，请稍后重试。')
    return
  }
  if (fresh?.error === 'login_required') {
    pending = false
    if (playRequest?.signal === requestSignal) playRequest = null
    sayPlayStatus('这一集在原站是会员片源，匿名拿不到地址。换一部标着「可播放」的片子就能直接看。')
    return
  }
  const url = fresh.url
  recordPlayTiming('source_ready', { reason: fromEpisode == null ? 'user' : 'next', targetEp: Number(ep.idx), provider: fresh.provider || '', label: fresh.line || '', quality: Number(fresh.quality || 0), usedPrefetch, prewarmRequestId: timingRequest?.targetEp === Number(ep.idx) ? timingRequest.requestId : null })
  const manualLineLabel = requestedLine
    ? lineOptions(ep.idx).find((option) => lineKeyOf(option) === requestedLine)?.label || requestedLine.split('|').slice(1).join('|')
    : ''
  const manualLineTip = `所选线路「${manualLineLabel || requestedLine}」暂不可用，请换一条线路。`
  if (fresh?.error) {
    pending = false
    if (playRequest?.signal === requestSignal) playRequest = null
    sayPlayStatus(requestedLine ? manualLineTip : '这一集的片源暂时取不到（线路维护或需要会员），换一集或换一部试试。')
    return
  }
  if (!url) {
    pending = false
    if (playRequest?.signal === requestSignal) playRequest = null
    sayPlayStatus(requestedLine ? manualLineTip : '这一集暂时取不到片源（可能是会员片源或线路维护），换一集或换一部试试。')
    return
  }
  activeEpisode = Number(ep.idx)
  if (fresh?.provider) currentProvider = fresh.provider
  currentSource = { url, kind: fresh.kind || '', label: lineKeyOf({ provider: fresh.provider, label: fresh.line }) }
  currentLineKey = fresh?.line != null ? `${fresh.provider}|${fresh.line}` : ''
  activeAttemptId = fresh.attemptId || ''
  actualQuality = Number(fresh.quality || 0)
  mergeLineOptions(ep.idx, fresh.options)
  updateQuality()
  renderLineList()
  clearPlayStatus()
  const sourceAttempt = playbackAttemptId + 1
  recordPlayTiming('attach', { reason: fromEpisode == null ? 'user' : 'next', targetEp: Number(ep.idx), provider: fresh.provider || '', label: fresh.line || '' })
  attach(url, fresh.kind, () => {
    if (generation === playGeneration) {
      failedLines.add(currentLineKey || `${currentProvider}|`)
      void switchToNextLine(generation, { preferSameLanguageOfficial1080: !manualLineKey })
    }
  }, () => {
    if (generation !== playGeneration) return
    pending = false
    if (autoplay) startPlayback()
    else resetStallCheck()
  })
  const markPlaybackFailure = () => {
    if (generation !== playGeneration || sourceAttempt !== playbackAttemptId || mediaStarted || !playbackWanted || playbackAttemptResultSent) return
    playbackAttemptResultSent = true
    void reportPlaybackResult(show.id, currentProvider, false, activeAttemptId)
  }
  clearActiveFailureTimer()
  const startFailureTimer = setTimeout(() => {
    activeFailureTimer = null
    markPlaybackFailure()
    if (generation === playGeneration && playbackWanted && !mediaStarted) void switchToNextLine(generation, { preferSameLanguageOfficial1080: !manualLineKey })
  }, 12_000)
  activeFailureTimer = startFailureTimer
  // 预取地址起播 6 秒还没出画面：丢掉缓存，走正常流程重新解析。
  let prefetchFallbackTimer = null
  if (usedPrefetch) {
    prefetchFallbackTimer = setTimeout(() => {
      if (generation !== playGeneration || sourceAttempt !== playbackAttemptId || mediaStarted || !playbackWanted) return
      clearTimeout(startFailureTimer)
      prefetchCache.delete(Number(ep.idx))
      void play(ep.idx, autoplay, requestedLine, { fromEpisode: null })
    }, PREFETCH_WAIT_MS)
  }
  video.addEventListener('playing', () => {
    if (generation !== playGeneration || sourceAttempt !== playbackAttemptId) return
    clearTimeout(startFailureTimer)
    clearActiveFailureTimer()
    if (prefetchFallbackTimer) clearTimeout(prefetchFallbackTimer)
    if (!playbackWanted) {
      video.pause()
      return
    }
    mediaStarted = true
    recordPlayTiming('playing', { targetEp: Number(ep.idx), provider: fresh.provider || '', label: fresh.line || '', currentTime: video.currentTime })
    remember(ep.idx)
    if (!playbackAttemptResultSent) {
      playbackAttemptResultSent = true
      void reportPlaybackResult(show.id, currentProvider, true, activeAttemptId)
    }
    lastSuccessfulProvider = fresh.provider || currentProvider
    actualQuality = Number(video.videoHeight || fresh.quality || 0)
    // 记住线路：只有手选线，或自动播成功且属于第 2、3 档的线；备用线不写。
    rememberPlayedLine(
      lineOptions(ep.idx).find((option) => lineKeyOf(option) === currentLineKey)
        || lineOptions(ep.idx).find((option) => option.provider === currentProvider)
        || { provider: fresh.provider, label: fresh.line || '', group: '', quality: actualQuality },
      { manual: !!manualLineKey },
    )
    updateQuality()
    renderLineList()
    // 画面已经开始走：在后台尝试自动升级到 1080P 官方线（每集一轮，失败不提示）。
    if (show?.cat !== 'movie') void maybeAutoUpgradeOfficial1080(generation)
  }, { once: true })
  skipInfo = fresh?.skip || null
  loadDm(ep.idx, generation)
  if (resumeAt > 0) {
    const seekResume = () => {
      if (generation !== playGeneration || sourceAttempt !== playbackAttemptId) return
      video.currentTime = Math.min(resumeAt, Math.max(0, video.duration - 1))
    }
    if (video.readyState >= 1) seekResume()
    else video.addEventListener('loadedmetadata', seekResume, { once: true })
  }
  if (generation === playGeneration && !autoplay) {
    pending = false
  }
  if (resumeIdx != null && Number(ep.idx) === Number(resumeIdx)) resumeTime = 0
}

// 播放启动失败不能静默：iOS 上 play() 会被拒绝或卡住，页面却已写着「当前线路可播放」，用户看到的就是黑屏。
function startPlayback() {
  const generation = playGeneration
  const attempt = playbackAttemptId
  if (!playbackWanted) return
  const p = video.play()
  if (!p || typeof p.catch !== 'function') return
  p.catch((error) => {
    if (generation !== playGeneration || attempt !== playbackAttemptId || error?.name === 'AbortError') return
    if (error?.name !== 'NotAllowedError') {
      failedLines.add(currentLineKey || `${currentProvider}|`)
      if (!playbackAttemptResultSent) {
        playbackAttemptResultSent = true
        void reportPlaybackResult(show.id, currentProvider, false, activeAttemptId)
      }
      void switchToNextLine(generation, { preferSameLanguageOfficial1080: !manualLineKey })
    }
    sayPlayStatus('播放器没有开始播放（' + (error?.name || 'Error') + '），请点一下画面重试或选择其他线路。')
  })
}

video.addEventListener('error', () => {
  if (video.error?.code === MediaError.MEDIA_ERR_ABORTED || !video.currentSrc || switchingAutomatically) return
  if (!manualLineKey) {
    // A2.3 非手选：明确 media error 立刻换线，不等 12s 定时器也不被 pending 拦截；优先同语言 1080P 官方线。
    if (playbackWanted && !playbackAttemptResultSent) {
      playbackAttemptResultSent = true
      void reportPlaybackResult(show.id, currentProvider, false, activeAttemptId)
    }
    clearActiveFailureTimer()
    void switchToNextLine(playGeneration, { preferSameLanguageOfficial1080: true })
    return
  }
  // 手选线路现有规则不变（失败提示用户手动选，不自动跨语言换线）。
  if (!mediaStarted && playbackWanted && !playbackAttemptResultSent) {
    playbackAttemptResultSent = true
    void reportPlaybackResult(show.id, currentProvider, false, activeAttemptId)
  }
  if (pending) return
  void switchToNextLine(playGeneration)
})
video.addEventListener('error', () => {
  if (video.error?.code === MediaError.MEDIA_ERR_ABORTED || !video.currentSrc || switchingAutomatically) return
  recordPlayTiming('media_error', { targetEp: activeEpisode, code: video.error?.code || 0, message: video.error?.message || '', provider: currentProvider, label: currentSource?.label || '', switchingAutomatically })
})
video.addEventListener('waiting', () => {
  if (video.paused || document.visibilityState === 'hidden' || video.seeking || switchingAutomatically) return
  const generation = playGeneration
  stallState = sampleStall(stallState, { now: Date.now(), position: video.currentTime || 0, suspended: false })
  scheduleStallCheck(generation)
})
video.addEventListener('playing', () => {
  resetStallCheck()
  scheduleStallCheck(playGeneration)
  scheduleNextEpisode()
  maybePrefetchNext(currentEpIdx())
})
video.addEventListener('ended', () => {
  const current = currentEpIdx()
  if (pending || switchingAutomatically || !mediaStarted || activeEpisode !== current || !video.ended) return
  remember(current)
  if (show.cat === 'movie' || nextCancelledFor === current) return
  const next = nextEpisodeAfter(eps, current)
  if (next) {
    nextCancelledFor = current
    clearNextCue()
    void play(next.idx, true, '', { fromEpisode: current })
  }
})
video.addEventListener('loadedmetadata', () => {
  applyRate()
  paintProgress()
  maybePrefetchNext(currentEpIdx())
})
video.addEventListener('pause', () => {
  if (pending || switchingAutomatically) return
  playbackWanted = false
  const active = activeEpisode
  if (!mediaStarted || active == null || active !== currentEpIdx() || !(video.currentTime > 0)) return
  void saveProgress(
    { showId: show.id, idx: active, position: video.currentTime || 0, duration: video.duration || null },
    { force: true }
  )
})
function runSkip() {
  const t = video.currentTime || 0
  const d = video.duration || 0
  if (!skipInfo) return
  if (getSetting('skipIntro') && skipInfo.introEnd && !skipDone.intro && t > 0.8 && t < skipInfo.introEnd - 1) {
    skipDone.intro = true
    video.currentTime = skipInfo.introEnd
    showToast('已跳过片头')
    return
  }
  if (getSetting('skipOutro') && skipInfo.outroFrom && d > 0 && !skipDone.outro && d - t <= skipInfo.outroFrom) {
    skipDone.outro = true
    const current = currentEpIdx()
    const nxt = show.cat !== 'movie' && nextCancelledFor !== current && nextEpisodeAfter(eps, current)
    if (nxt) {
      nextCancelledFor = current
      showToast('已跳过片尾，播放下一集')
      void play(nxt.idx, true, '', { fromEpisode: current })
    }
  }
}

video.addEventListener('timeupdate', () => {
  notePlaybackAdvance()
  pumpDm()
  paintProgress()
  if (!mediaStarted || pending || switchingAutomatically || activeEpisode !== currentEpIdx()) return
  maybeAdaptHlsQuality()
  if (Number.isFinite(video.duration) && video.duration > 0) scheduleNextEpisode()
  // 预取下一集：播到 60% 或只剩 3 分钟时后台请求下一集 /api/play。
  if (Number.isFinite(video.duration) && video.duration > 0) maybePrefetchNext(currentEpIdx())
  const second = Math.floor(video.currentTime)
  if (second > 0 && second - lastSavedSecond >= 10) {
    lastSavedSecond = second
    remember(currentEpIdx())
  }
  runSkip()
})
video.addEventListener('progress', paintProgress)

btnNext.addEventListener('click', () => {
  const cur = currentEpIdx()
  const nxt = show.cat !== 'movie' && nextEpisodeAfter(eps, cur)
  if (nxt) void play(nxt.idx, true, '', { fromEpisode: cur })
  else showToast('已经是最后一集了')
})

function remember(idx) {
  const position = video.currentTime || 0
  const duration = video.duration || null
  const name = epLabel(idx)
  recordWatchedShow(show.id)
  try {
    const progress = JSON.parse(localStorage.getItem('kj-progress') || '{}')
    progress[show.id] = { idx, label: name, position, duration, updated: Date.now() }
    localStorage.setItem('kj-progress', JSON.stringify(progress))
  } catch {}
  void saveProgress({ showId: show.id, idx, position, duration })
}

/* ---------------- 启动 ---------------- */

applyRate()
applyFill()
applyHQ()
applyDm()
applyDmStyle()
syncVolumeIcon()
syncGear()
syncPlayButton()
paintProgress()
paintEpSelection(startIdx)

if (!eps.length) {
}

if (eps.length) {
  const initialEp = eps.find((episode) => Number(episode.idx) === Number(startIdx)) || eps[0]
  ensureLines(initialEp.idx).then(() => {
    updateQuality()
    renderLineList()
  })
  maybePrefetchDetailStart(initialEp.idx)
  if (resumeParams.has('ep')) void play(initialEp.idx, true)
  else void play(initialEp.idx, true)
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') {
    if (playing()) { resetStallCheck(); scheduleStallCheck(playGeneration) }
    return
  }
  resetStallCheck()
  if (pending || !mediaStarted || activeEpisode == null || activeEpisode !== currentEpIdx() || !(video.currentTime > 0)) return
  void saveProgress(
    { showId: show.id, idx: activeEpisode, position: video.currentTime || 0, duration: video.duration || null },
    { force: true }
  )
})
window.addEventListener('pagehide', () => void flushSavedProgress())

document.addEventListener('keydown', (event) => {
  const target = event.target
  const onControl = target instanceof Element && (target.isContentEditable || !!target.closest('input, textarea, select, button, a, [role="button"], [role="slider"]'))
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key !== 'Escape' && !shouldHandlePlaybackShortcut({ defaultPrevented: event.defaultPrevented, onControl })) return
  if (event.key === 'Escape' && (event.defaultPrevented || (target instanceof Element && (target.isContentEditable || target.matches('input, textarea, select'))))) return
  if (event.key === ' ' || event.key.toLowerCase() === 'k') {
    event.preventDefault()
    togglePlay()
    return
  }
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return
    event.preventDefault()
    video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + (event.key === 'ArrowRight' ? 5 : -5)))
    showControls()
    return
  }
  if (event.key.toLowerCase() === 'f') {
    event.preventDefault()
    toggleFullscreen()
  }
  if (event.key === 'Escape') {
    if (webFull) setWebFull(false)
    closePops()
    plEps.hidden = true
  }
})
