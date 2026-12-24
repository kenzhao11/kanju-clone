import '../styles.css'
import '../tokens.css'
import '../styles-premium.css'
import { icon } from '../icons.js'
import {
  shell,
  bindShell,
  initTheme,
  posterCard,
  posterArt,
  posterSrc,
  resolveImageUrl,
  compactCard,
  showToast,
} from '../shell.js'
import { u } from '../base.js'
import { readWatchHistory } from '../watch-history.js'
import { CATS, ROWS, allByPool, shows, loadCatalogFallback } from '../data.js'
import { proxyReady, proxyShow, proxyList, PROXY } from '../runtime.js'
import { fetchUserProgress, getCachedUser } from '../auth.js'

const state = {
  q: '',
  mode: 'quick',
  cat: null,
  tvArea: '',
  extra: [],
  calendar: [],
  selectedDate: '',
  rows: [...ROWS],
  order: ROWS.map((row) => row.id),
  browse: null,
  shortPool: [],
  shortLoaded: false,
  heroShows: [],
  heroIndex: 0,
}

const KIND_CAT = { series: 'tv', short_drama: 'tv', movie: 'movie', anime: 'anime', animation: 'anime', variety: 'variety', documentary: 'variety' }
const KIND_LABEL = { series: '电视剧', short_drama: '短剧', movie: '电影', anime: '动漫', animation: '动漫', variety: '综艺', documentary: '纪录片' }
const HOME_CAT_KEYS = ['tv', 'anime', 'variety', 'movie']
const LIBRARY_CATS = [
  ['all', '全部'],
  ['tv', '电视剧'],
  ['anime', '动漫'],
  ['variety', '综艺'],
  ['movie', '电影'],
  ['short', '短剧'],
]
const LIBRARY_CAT_KEYS = new Set(LIBRARY_CATS.map(([key]) => key))
const LIBRARY_REGIONS = [
  ['', '全部'],
  ['cn', '国产'],
  ['kr', '韩国'],
  ['jp', '日本'],
  ['west', '欧美'],
]
const TV_AREA_STORAGE = 'kj-lib-tv-area'
const SCROLL_PREFIX = 'kj-lib-scroll:'
const CALENDAR_KIND = { tv: 'series', anime: 'anime', variety: 'variety', movie: 'movie' }
const BROWSE_PAGE = 60
let searchTimer = null
let heroTimer = null

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
const escAttr = esc

function findRow(id) {
  return state.rows.find((row) => row.id === id)
}

function calendarItems(day, cat) {
  const key = CALENDAR_KIND[cat]
  const preview = key ? day.groups?.[key]?.preview || [] : []
  return preview.map((item, index) => feedShow({
    id: item.id,
    title: item.title,
    year: item.year,
    kind: item.content_kind,
    poster: item.poster_url,
    backdrop: item.backdrop_url || item.backdrop || '',
    synopsis: item.description || item.synopsis || '',
    remarks: item.latest_episode_label || item.forecast?.label || '',
    heatValue: item.heat_score,
  }, index))
}

function daysHTML() {
  return state.calendar.map((day) => `<button class="day ${day.date === state.selectedDate ? 'on' : ''}" type="button" role="tab"
    aria-selected="${day.date === state.selectedDate}" data-day="${day.date}">
    <span class="dow">${esc(day.weekday_label)}</span>
    <span class="dnum">${Number(day.date.slice(-2))}日</span>
  </button>`).join('')
}

/* 手机上日期条是可横向滚动的：一进来把它停在今天（只在条内定位，不动页面），
   手动拖动之后不再覆盖用户的选择。 */
let daysTouched = false
let daysLeft = 0

if (typeof document !== 'undefined') {
  document.addEventListener('touchstart', (event) => {
    if (event.target && event.target.closest && event.target.closest('#days')) daysTouched = true
  }, true)
  document.addEventListener('scroll', (event) => {
    if (!daysTouched || !event.target || event.target.id !== 'days') return
    daysLeft = event.target.scrollLeft
  }, true)
  if (typeof MutationObserver === 'function') {
    const watch = () => {
      const days = document.getElementById('days')
      if (!days) {
        document.addEventListener('DOMContentLoaded', watch, { once: true })
        return
      }
      new MutationObserver(() => centerSelectedDay(days)).observe(days, { childList: true })
    }
    watch()
  }
}

function centerSelectedDay(days) {
  const active = days.querySelector('.day.on')
  if (!active) return
  if (daysTouched) {
    const max = Math.max(0, days.scrollWidth - days.clientWidth)
    const target = Math.min(max, Math.max(0, daysLeft))
    if (Math.abs(days.scrollLeft - target) > 4) days.scrollLeft = target
    return
  }
  const max = Math.max(0, days.scrollWidth - days.clientWidth)
  if (max <= 0) return
  const stripRect = days.getBoundingClientRect()
  const activeRect = active.getBoundingClientRect()
  const target = days.scrollLeft + (activeRect.left - stripRect.left)
  const wanted = Math.min(max, Math.max(0, target))
  if (Math.abs(days.scrollLeft - wanted) > 4) days.scrollLeft = wanted
  daysLeft = days.scrollLeft
}

function renderCalendarDay() {
  const day = state.calendar.find((item) => item.date === state.selectedDate)
  if (!day) return
  document.querySelectorAll('.day').forEach((button) => {
    const selected = button.dataset.day === state.selectedDate
    button.classList.toggle('on', selected)
    button.setAttribute('aria-selected', String(selected))
  })
  const seen = new Set()
  const items = []
  HOME_CAT_KEYS.forEach((cat) => {
    calendarItems(day, cat).forEach((show) => {
      if (!show || seen.has(show.id)) return
      seen.add(show.id)
      items.push(show)
    })
  })
  const strip = document.getElementById('weekStrip')
  const rail = document.getElementById('weekRail')
  if (strip) {
    strip.innerHTML = items.length
      ? items.map((show) => posterCard(show)).join('')
      : '<p class="rail-empty">当天暂无更新</p>'
  }
  // 当天没有更新就整块隐藏（含标题与日期条），不留空标题。
  if (rail) rail.hidden = items.length === 0
}

function railHTML(row) {
  const stripId = `strip-${row.id}`
  return `<section class="rail" data-row="${row.id}">
    <div class="rail-head">
      <div class="rail-titles"><h2>${esc(row.title)}</h2></div>
      <div class="rail-tools">
        <button class="rail-btn" type="button" data-scroll="${row.id}:-1" aria-label="向左翻页">${icon('chevronLeft', 18)}</button>
        <button class="rail-btn" type="button" data-scroll="${row.id}:1" aria-label="向右翻页">${icon('chevronRight', 18)}</button>
        ${row.browse ? `<button class="rail-more" type="button" data-more="${row.id}">全部</button>` : ''}
      </div>
    </div>
    <div class="rail-track strip" id="${stripId}" tabindex="0">
      ${row.items.map((s) => posterCard(s)).join('')}
    </div>
  </section>`
}

function rowsHTML() {
  const base = state.order.map((id) => findRow(id)).filter(Boolean)
  return [...base, ...state.extra].map(railHTML).join('')
}

function heroLogoURL(show) {
  const raw = String(show.logo || show.logo_zh || show.logo_en || '').trim()
  return /^https?:\/\//i.test(raw) || /^data:image\//i.test(raw) ? raw : ''
}

function heroSlideHTML(show, index) {
  if (!show) return ''
  const fallbackPoster = posterSrc({ ...show, poster: '', poster_hd: '' }, 1200, 1200, true)
  const poster = posterSrc(show, 600, 900, false)
  const backdrop = resolveImageUrl(show.backdrop_hd)
  const hasBackdrop = !!backdrop
  const src = hasBackdrop ? backdrop : poster
  const desc = show.synopsis || show.desc || '打开即可观看，支持跨设备续播。'
  const meta = [show.year, (show.kindLabel || CATS[show.cat]), (show.genres || [])[0]].filter(Boolean).join(' · ')
  const active = index === state.heroIndex
  const logo = heroLogoURL(show)
  const title = logo
    ? `<img class="hero-logo" src="${escAttr(logo)}" alt="${escAttr(show.title)}" onerror="this.onerror=null;this.style.display='none';this.nextElementSibling.hidden=false;" /><h1 class="hero-title" hidden>${esc(show.title)}</h1>`
    : `<h1 class="hero-title">${esc(show.title)}</h1>`
  return `<article class="hero-slide${hasBackdrop ? '' : ' poster-composition'}${active ? ' is-active' : ''}" data-hero-slide="${index}" aria-hidden="${active ? 'false' : 'true'}">
    <img class="hero-img" ${active ? `src="${escAttr(src)}"` : `data-src="${escAttr(src)}"`} data-poster="${escAttr(poster)}" data-fallback="${escAttr(poster)}" data-placeholder="${escAttr(fallbackPoster)}" onerror="if(this.dataset.fallback&&this.src!==this.dataset.fallback){this.src=this.dataset.fallback;this.closest('.hero-slide').classList.add('poster-composition');}else if(this.dataset.placeholder){this.onerror=null;this.src=this.dataset.placeholder;}" alt="" loading="${active ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer" />
    <div class="hero-scrim" aria-hidden="true"></div>
    <div class="hero-copy">
      ${title}
      <p class="hero-meta">${esc(meta)}</p>
      <p class="hero-desc" data-hero-desc>${esc(desc)}</p>
      <div class="hero-cta">
        <a class="hero-play" href="${u('/player/')}?id=${encodeURIComponent(show.id)}&v=live">${icon('play', 18)}<span>播放</span></a>
        <a class="hero-secondary" href="${u('/player/')}?id=${encodeURIComponent(show.id)}">详情</a>
      </div>
    </div>
  </article>`
}

function renderHero() {
  const slides = document.getElementById('heroSlides')
  const dots = document.getElementById('heroDots')
  if (!slides || !dots) return
  if (!state.heroShows.length) {
    slides.innerHTML = '<div class="hero-placeholder"></div>'
    dots.innerHTML = ''
    return
  }
  if (state.heroIndex >= state.heroShows.length) state.heroIndex = 0
  slides.innerHTML = state.heroShows.map((show, index) => heroSlideHTML(show, index)).join('')
  dots.innerHTML = state.heroShows
    .map((show, index) => `<button class="hero-dot${index === state.heroIndex ? ' on' : ''}" type="button" data-hero-dot="${index}" aria-label="第${index + 1}部：${escAttr(show.title)}"></button>`)
    .join('')
  goHero(state.heroIndex, false)
  startHeroTimer()
}

function goHero(index, restart = true) {
  const total = state.heroShows.length
  if (!total) return
  state.heroIndex = ((Number(index) || 0) % total + total) % total
  document.querySelectorAll('[data-hero-slide]').forEach((el) => {
    const on = Number(el.dataset.heroSlide) === state.heroIndex
    el.classList.toggle('is-active', on)
    el.setAttribute('aria-hidden', String(!on))
  })
  document.querySelectorAll('[data-hero-dot]').forEach((el) => {
    el.classList.toggle('on', Number(el.dataset.heroDot) === state.heroIndex)
  })
  const activeSlide = document.querySelector(`[data-hero-slide="${state.heroIndex}"]`)
  const activeImg = activeSlide?.querySelector('.hero-img')
  if (activeImg && !activeImg.getAttribute('src') && activeImg.dataset.src) activeImg.src = activeImg.dataset.src
  window.setTimeout(() => {
    const next = document.querySelector(`[data-hero-slide="${(state.heroIndex + 1) % total}"] .hero-img`)
    if (next && !next.getAttribute('src') && next.dataset.src) next.src = next.dataset.src
  }, 1200)
  if (restart) startHeroTimer()
}

function startHeroTimer() {
  if (heroTimer) clearInterval(heroTimer)
  heroTimer = null
  if (state.heroShows.length < 2) return
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return
  heroTimer = window.setInterval(() => goHero(state.heroIndex + 1, false), 8000)
}

async function enrichHero() {
  await proxyReady
  await Promise.all(state.heroShows.map(async (show, index) => {
    if (!show || (show.backdrop_hd && show.synopsis)) return
    const remote = await proxyShow(show.id).catch(() => null)
    if (!remote) return
    let changed = false
    if (remote.backdrop_hd && !show.backdrop_hd) {
      show.backdrop_hd = remote.backdrop_hd
      changed = true
    }
    if (remote.synopsis && !show.synopsis) {
      show.synopsis = remote.synopsis
      changed = true
    }
    if (!changed) return
    const slide = document.querySelector(`[data-hero-slide="${index}"]`)
    if (!slide) return
    const img = slide.querySelector('.hero-img')
    const nextBackdrop = resolveImageUrl(show.backdrop_hd)
    if (img && nextBackdrop) {
      img.dataset.src = nextBackdrop
      if (slide.classList.contains('is-active')) img.src = nextBackdrop
      slide.classList.remove('poster-composition')
    }
    const desc = slide.querySelector('[data-hero-desc]')
    if (desc && show.synopsis) desc.textContent = show.synopsis
  }))
}

function searchLayerHTML() {
  const hot = (findRow('hot')?.items || ROWS[0]?.items || []).slice(0, 8)
  return `<div class="search-layer" id="searchLayer" aria-hidden="true">
    <div class="search-panel" role="dialog" aria-modal="true" aria-label="搜索">
      <div class="search-panel-head">
        <span class="search-panel-title">搜索</span>
        <button class="search-close" type="button" data-action="search-close" aria-label="关闭搜索">${icon('close', 20)}</button>
      </div>
      <form class="search hbo-search" id="searchForm" autocomplete="off">
        <label class="sr-only" for="q">影视搜索输入</label>
        <textarea id="q" rows="1" placeholder="搜索片名、演员或类型"></textarea>
        <div class="search-row">
          <span class="search-spacer"></span>
          <button class="send" type="submit" aria-label="搜索">${icon('search', 20)}</button>
        </div>
      </form>
      <div class="home-hot" aria-label="热门影片"><span>热门搜索</span>${hot.map((s) => `<button type="button" data-hot="${escAttr(s.title)}">${esc(s.title)}</button>`).join('')}</div>
    </div>
  </div>`
}

function bodyHTML() {
  return `<section class="page-body">
    <div class="wrap home hbo-home-wrap">
      <section class="hbo-hero" id="homeHero" aria-label="精选推荐">
        <div class="hero-slides" id="heroSlides"><div class="hero-placeholder"></div></div>
        <button class="hero-arrow prev" type="button" data-hero-prev aria-label="上一部">${icon('chevronLeft', 22)}</button>
        <button class="hero-arrow next" type="button" data-hero-next aria-label="下一部">${icon('chevronRight', 22)}</button>
        <div class="hero-dots" id="heroDots" role="tablist" aria-label="精选轮播"></div>
      </section>

      <div class="hbo-rows" id="homeSections">
        <section class="rail skeleton-rail" id="homeSkeleton" aria-hidden="true">
          <div class="rail-head"><div class="rail-titles"><h2>本周热播</h2></div></div>
          <div class="rail-track">${Array.from({ length: 7 }, () => '<div class="skeleton-card"><span></span></div>').join('')}</div>
        </section>
        <section class="rail continue-rail" id="continueRow" hidden>
          <div class="rail-head">
            <div class="rail-titles"><h2>继续观看</h2></div>
            <div class="rail-tools">
              <button class="rail-btn" type="button" data-scroll="continue:-1" aria-label="向左翻页">${icon('chevronLeft', 18)}</button>
              <button class="rail-btn" type="button" data-scroll="continue:1" aria-label="向右翻页">${icon('chevronRight', 18)}</button>
              <a class="rail-more" href="${u('/library/history/')}">全部</a>
            </div>
          </div>
          <div class="rail-track continue-track" id="continueStrip"></div>
        </section>

        <section class="rail week-rail" id="weekRail" hidden>
          <div class="rail-head">
            <div class="rail-titles"><h2>本周更新</h2></div>
            <div class="rail-tools">
              <span class="range" id="calendarRange"></span>
              <button class="rail-btn" type="button" data-scroll="week:-1" aria-label="向左翻页">${icon('chevronLeft', 18)}</button>
              <button class="rail-btn" type="button" data-scroll="week:1" aria-label="向右翻页">${icon('chevronRight', 18)}</button>
            </div>
          </div>
          <div class="days" id="days" role="tablist" aria-label="本周更新"></div>
          <div class="rail-track week-track strip" id="weekStrip" tabindex="0"></div>
        </section>

        <div id="rows"></div>
        <div class="feed-sentinel" id="homeSentinel" aria-hidden="true"></div>
      </div>

      <div id="results"></div>
      ${searchLayerHTML()}
    </div>
  </section>`
}

function closeSearchLayer() {
  const layer = document.getElementById('searchLayer')
  if (!layer) return
  layer.classList.remove('on')
  layer.setAttribute('aria-hidden', 'true')
}

function renderResultView() {
  const hero = document.getElementById('homeHero')
  const box = document.getElementById('results')
  const home = document.getElementById('homeSections')
  if (!state.q && !state.cat) {
    if (box) box.innerHTML = ''
    if (home) home.hidden = false
    if (hero) hero.hidden = false
    state.browse = null
    return
  }
  closeSearchLayer()
  if (hero) hero.hidden = true
  openBrowse({
    title: state.cat ? '片库' : '搜索结果',
    cat: state.cat && state.cat !== 'all' ? state.cat : '',
    q: state.q.trim(),
    library: !state.q && !!state.cat,
    selectedCat: state.cat || 'all',
    tvArea: state.cat === 'tv' ? state.tvArea : '',
  })
}

function browseShellHTML(title, { library = false, selectedCat = 'all', tvArea = '' } = {}) {
  const chips = library
    ? `<div class="library-filters" role="group" aria-label="片库分类">${LIBRARY_CATS.map(
        ([key, label]) => `<button class="lib-filter${key === selectedCat ? ' on' : ''}" type="button" data-lib-cat="${escAttr(key)}" aria-pressed="${key === selectedCat}">${esc(label)}</button>`
      ).join('')}</div>`
    : ''
  const regions = library && selectedCat === 'tv'
    ? `<div class="library-filters tv-regions" role="group" aria-label="电视剧地区">${LIBRARY_REGIONS.map(
        ([key, label]) => `<button class="lib-filter tv-region${key === tvArea ? ' on' : ''}" type="button" data-tv-area="${escAttr(key)}" aria-pressed="${key === tvArea}">${esc(label)}</button>`
      ).join('')}</div>`
    : ''
  const clearBtn = library ? '' : `<button class="more-btn" type="button" id="clearView" style="margin-left:auto">返回首页</button>`
  return `<section class="browse${library ? ' is-library' : ''}">
    <div class="browse-head">
      <h2>${esc(title)}</h2>
      <span id="browseCount">正在同步…</span>
      ${clearBtn}
    </div>
    ${chips}${regions}
    <div class="browse-grid" id="browseGrid"></div>
    <button class="loadmore" type="button" id="browseMore" hidden>加载更多</button>
    <div class="browse-sentinel" id="browseSentinel" aria-hidden="true"></div>
    <div class="browse-end" id="browseEnd" hidden>已经到底了</div>
    <div class="empty-note" id="browseEmpty" hidden>没有找到相关影片，换个关键词试试</div>
  </section>`
}

function browseGridFill(items, start, append) {
  const grid = document.getElementById('browseGrid')
  if (!grid) return
  const html = items.map((r, i) => posterCard(feedShow(r, start + i))).join('')
  if (append) grid.insertAdjacentHTML('beforeend', html)
  else grid.innerHTML = html
}

let browseObserver = null
function browseScrollKey(b) {
  return SCROLL_PREFIX + [b.library ? b.selectedCat : 'q', b.areaGroup || '', b.q || ''].join(':')
}
function saveBrowseScroll() {
  const b = state.browse
  if (!b) return
  try {
    const y = Math.round(window.scrollY || document.querySelector('.main')?.scrollTop || 0)
    sessionStorage.setItem(browseScrollKey(b), String(y))
  } catch {}
}
function restoreBrowseScroll() {
  const b = state.browse
  if (!b) return
  let y = 0
  try { y = Number(sessionStorage.getItem(browseScrollKey(b)) || 0) } catch {}
  if (!(y > 0)) return
  requestAnimationFrame(() => {
    window.scrollTo(0, y)
    document.querySelector('.main')?.scrollTo?.(0, y)
  })
}
function observeBrowseSentinel() {
  if (browseObserver) browseObserver.disconnect()
  const sentinel = document.getElementById('browseSentinel')
  if (!sentinel || typeof IntersectionObserver !== 'function') return
  browseObserver = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) loadMoreBrowse()
  }, { rootMargin: '800px' })
  browseObserver.observe(sentinel)
}
function loadMoreBrowse() {
  const b = state.browse
  if (!b || b.loading || b.done) return
  loadBrowsePage(b.page + 1, true)
}

async function openBrowse({ title, cat = '', area = '', areaGroup = '', q = '', library = false, selectedCat = 'all', tvArea = '' }) {
  const home = document.getElementById('homeSections')
  const box = document.getElementById('results')
  if (!home || !box) return
  home.hidden = true
  const ag = areaGroup || (selectedCat === 'tv' && library ? tvArea : '')
  state.browse = { title: title || '影视列表', cat, area, areaGroup: ag, q, library, selectedCat, tvArea: ag, page: 0, items: [], seen: new Set(), total: null, done: false, loading: false }
  const b = state.browse
  box.innerHTML = browseShellHTML(title || '影视列表', { library, selectedCat, tvArea: ag })
  observeBrowseSentinel()
  const main = document.querySelector('.main')
  if (main) main.scrollTo({ top: 0, behavior: 'smooth' })
  await loadBrowsePage(1, false)
  while (state.browse === b && !b.done && b.items.length < 100 && b.page < 4) {
    await loadBrowsePage(b.page + 1, true)
  }
  restoreBrowseScroll()
}

async function fetchShortPage(page) {
  const data = await proxyList({ cat: 'tv', limit: 60, page, sort: 'heat' })
  return (data?.items || []).filter((item) => item.kind === 'short_drama' || item.content_kind === 'short_drama')
}

async function loadShortPool() {
  await proxyReady
  const seen = new Set()
  for (let start = 1; start <= 13 && state.shortPool.length < 48; start += 4) {
    const batches = await Promise.all([start, start + 1, start + 2, start + 3].map((page) => fetchShortPage(page).catch(() => [])))
    for (const items of batches) {
      for (const item of items) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        state.shortPool.push(item)
      }
    }
  }
  state.shortLoaded = true
}

async function loadBrowseItems(b, page) {
  if (b.cat === 'short') {
    if (!state.shortLoaded) await loadShortPool()
    const items = dropPlaceholderDuplicates(state.shortPool.slice((page - 1) * BROWSE_PAGE, page * BROWSE_PAGE))
    return { items, total: state.shortPool.length, rawCount: items.length }
  }
  await proxyReady
  const params = new URLSearchParams({ sort: 'heat', limit: String(BROWSE_PAGE), page: String(page) })
  if (b.cat) params.set('cat', b.cat)
  if (b.areaGroup) params.set('areaGroup', b.areaGroup)
  if (b.q) params.set('q', b.q)
  let data = null
  try {
    const r = await fetch('/api/list?' + params, { signal: AbortSignal.timeout(12000), cache: 'no-store' })
    if (r.ok) data = await r.json()
  } catch {}
  const raw = data?.items || []
  return { items: dropPlaceholderDuplicates(raw), total: Number(data?.total) || 0, rawCount: raw.length }
}

async function loadBrowsePage(page, append) {
  const b = state.browse
  if (!b || b.loading) return
  if (b.done && page > b.page) return
  b.loading = true
  try {
    const { items, total, rawCount } = await loadBrowseItems(b, page)
    if (state.browse !== b) return
    if (!append) { b.items = []; b.seen = new Set() }
    const fresh = []
    for (const item of items) {
      if (!item?.id || b.seen.has(item.id)) continue
      b.seen.add(item.id)
      fresh.push(item)
    }
    b.items.push(...fresh)
    b.page = page
    if (total) b.total = total
    browseGridFill(fresh, b.items.length - fresh.length, append && b.items.length > fresh.length)
    const count = document.getElementById('browseCount')
    if (count) count.textContent = b.items.length ? `已显示 ${b.items.length} 部${b.total ? ` / 共 ${b.total} 部` : ''}` : '共 0 部'
    b.done = (b.total > 0 && b.items.length >= b.total) || rawCount < BROWSE_PAGE || rawCount === 0
    const end = document.getElementById('browseEnd')
    if (end) end.hidden = !(b.done && b.items.length > 0)
    const more = document.getElementById('browseMore')
    if (more) more.hidden = b.done || rawCount < BROWSE_PAGE
    const empty = document.getElementById('browseEmpty')
    if (empty) empty.hidden = b.items.length > 0
  } finally {
    b.loading = false
  }
}

function handleLibraryClick(e) {
  const areaChip = e.target.closest('[data-tv-area]')
  if (areaChip) {
    const next = areaChip.dataset.tvArea || ''
    state.tvArea = LIBRARY_REGIONS.some(([key]) => key === next) ? next : ''
    try { sessionStorage.setItem(TV_AREA_STORAGE, state.tvArea) } catch {}
    state.cat = 'tv'
    state.q = ''
    const ta = document.getElementById('q')
    if (ta) ta.value = ''
    history.replaceState(null, '', u('/') + '?cat=tv' + (state.tvArea ? '&area=' + state.tvArea : ''))
    renderResultView()
    return true
  }
  const chip = e.target.closest('[data-lib-cat]')
  if (!chip) return false
  const key = chip.dataset.libCat
  if (!LIBRARY_CAT_KEYS.has(key)) return false
  state.cat = key
  state.q = ''
  const ta = document.getElementById('q')
  if (ta) ta.value = ''
  const url = key === 'all' ? u('/') + '?cat=all' : key === 'tv' && state.tvArea ? u('/') + '?cat=tv&area=' + state.tvArea : u('/') + '?cat=' + key
  history.replaceState(null, '', url)
  renderResultView()
  return true
}

function handleHeroClick(e) {
  const heroDot = e.target.closest('[data-hero-dot]')
  if (heroDot) {
    goHero(Number(heroDot.dataset.heroDot))
    return true
  }
  if (e.target.closest('[data-hero-prev]')) {
    goHero(state.heroIndex - 1)
    return true
  }
  if (e.target.closest('[data-hero-next]')) {
    goHero(state.heroIndex + 1)
    return true
  }
  return false
}

function handleWeeklyClick(e) {
  const day = e.target.closest('[data-day]')
  if (!day) return false
  state.selectedDate = day.dataset.day
  renderCalendarDay()
  return true
}

function handleRailClick(e) {
  const sc = e.target.closest('[data-scroll]')
  if (sc) {
    const [id, dir] = sc.dataset.scroll.split(':')
    const strip = id === 'continue' ? document.getElementById('continueStrip') : id === 'week' ? document.getElementById('weekStrip') : document.getElementById('strip-' + id)
    strip?.scrollBy({ left: Number(dir) * Math.round(strip.clientWidth * 0.8), behavior: 'smooth' })
    return true
  }
  const more = e.target.closest('[data-more]')
  if (more) {
    const row = findRow(more.dataset.more)
    if (!row) return true
    openBrowse({ title: row.title || '全部影视' })
    return true
  }
  if (e.target.closest('#browseMore')) {
    loadMoreBrowse()
    return true
  }
  if (e.target.closest('#loadmore')) {
    loadMoreRail()
    return true
  }
  return false
}

function loadMoreRail() {
  if (state.extra.length >= 6) return
  const pools = ['all', 'kr', 'jp']
  const pool = pools[state.extra.length % pools.length]
  const n = state.extra.length + 1
  let items = allByPool(pool).slice(0, 12)
  if (!items.length && state.rows[0]?.items?.length) items = state.rows[0].items
  if (!items.length) return
  state.extra.push({ id: 'more' + n, title: ['更多推荐', '继续探索', '值得一看'][(n - 1) % 3], items, pool })
  document.getElementById('rows')?.insertAdjacentHTML('beforeend', railHTML(state.extra.at(-1)))
}

function bindAutoLoad() {
  const sentinel = document.getElementById('homeSentinel')
  if (!sentinel || typeof IntersectionObserver !== 'function') return
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) loadMoreRail()
  }, { rootMargin: '400px' })
  observer.observe(sentinel)
}

function handleSearchClick(e) {
  const suggestion = e.target.closest('[data-hot]')
  if (suggestion) {
    const ta = document.getElementById('q')
    ta.value = suggestion.dataset.hot
    state.q = ta.value
    state.cat = null
    closeSearchLayer()
    renderResultView()
    return true
  }
  const mode = e.target.closest('[data-mode]')
  if (mode) {
    state.mode = mode.dataset.mode
    document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b === mode))
    showToast(state.mode === 'quick' ? '快速模式：直接匹配片名与类型' : '智能模式：按一句话描述找片')
    return true
  }
  const cat = e.target.closest('[data-cat]')
  if (cat) {
    state.cat = cat.dataset.cat
    state.q = ''
    const ta = document.getElementById('q')
    if (ta) ta.value = ''
    renderResultView()
    return true
  }
  if (e.target.closest('#clearView')) {
    state.cat = null
    state.q = ''
    state.browse = null
    history.replaceState(null, '', u('/'))
    const ta = document.getElementById('q')
    if (ta) ta.value = ''
    renderResultView()
    return true
  }
  if (e.target.closest('[data-action="expand"]')) {
    showToast('可以粘贴影片链接或上传剧照来找片')
    return true
  }
  if (e.target.closest('[data-action="mic"]')) {
    showToast('语音搜索正在准备中')
    return true
  }
  return false
}

function bindSearchInputs() {
  const form = document.getElementById('searchForm')
  const ta = document.getElementById('q')
  ta.addEventListener('input', () => {
    state.q = ta.value
    state.cat = null
    clearTimeout(searchTimer)
    searchTimer = setTimeout(renderResultView, 260)
  })
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      form.requestSubmit()
    }
  })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    state.q = ta.value
    state.cat = null
    renderResultView()
    if (state.q.trim()) showToast(`正在为你找“${state.q.trim()}”`)
    else showToast('先输入片名、类型或地区')
  })
}

function bind() {
  const app = document.getElementById('app')
  app.addEventListener('click', (e) => {
    if (handleHeroClick(e) || handleWeeklyClick(e) || handleRailClick(e) || handleLibraryClick(e) || handleSearchClick(e)) return
  })
  bindSearchInputs()
  bindAutoLoad()
  window.addEventListener('scroll', saveBrowseScroll, { passive: true })
  window.addEventListener('beforeunload', saveBrowseScroll)
}

initTheme()
document.body.classList.add('hbo-home')
const bootCat = new URLSearchParams(location.search).get('cat')
if (bootCat && (LIBRARY_CAT_KEYS.has(bootCat) || CATS[bootCat])) state.cat = bootCat
let bootArea = new URLSearchParams(location.search).get('area') || ''
if (!bootArea && bootCat === 'tv') {
  try { bootArea = sessionStorage.getItem(TV_AREA_STORAGE) || '' } catch {}
}
state.tvArea = LIBRARY_REGIONS.some(([key]) => key === bootArea) ? bootArea : ''
const activeNav = state.cat ? '片库' : '首页'
document.getElementById('app').innerHTML = shell({
  body: bodyHTML(),
  active: activeNav,
  tabActive: activeNav,
  hbo: true,
})
bindShell()
bind()
renderHero()
renderResultView()
try {
  if (!localStorage.getItem('kj-notice-seen')) {
    const banner = document.getElementById('noticeBanner')
    if (banner) {
      banner.hidden = false
      banner.classList.add('on')
      banner.setAttribute('aria-hidden', 'false')
    }
  }
} catch {}
if (new URLSearchParams(location.search).get('search') === '1') {
  const layer = document.getElementById('searchLayer')
  if (layer) {
    layer.classList.add('on')
    layer.setAttribute('aria-hidden', 'false')
    setTimeout(() => document.getElementById('q')?.focus(), 80)
  }
}

function readProgress() {
  try { return JSON.parse(localStorage.getItem('kj-progress') || '{}') } catch { return {} }
}

function heatText(value) {
  const v = Number(value) || 0
  if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '万'
  if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return v ? String(Math.round(v)) : ''
}

function isPlaceholderPoster(url) {
  return /placeholder-poster\.svg/i.test(String(url || ''))
}

function dropPlaceholderDuplicates(items) {
  const list = Array.isArray(items) ? items : []
  const realTitles = new Set(
    list
      .filter((item) => item && item.poster && !isPlaceholderPoster(item.poster))
      .map((item) => String(item.title || '').trim())
      .filter(Boolean)
  )
  return list.filter((item) => !(item && isPlaceholderPoster(item.poster) && realTitles.has(String(item.title || '').trim())))
}

function feedShow(r, i) {
  return {
    id: r.id,
    title: r.title,
    year: r.year || '',
    area: r.area || '中国大陆',
    genres: r.genres?.length ? r.genres : [],
    poster: isPlaceholderPoster(r.poster) ? '' : (r.poster || ''),
    poster_hd: r.poster_hd || '',
    backdrop: r.backdrop || r.backdrop_url || '',
    backdrop_hd: r.backdrop_hd || '',
    synopsis: r.synopsis || r.desc || r.description || '',
    badge: r.remarks || '最近更新',
    heat: heatText(r.heatValue),
    heatValue: r.heatValue || 0,
    hue: [206, 214, 222, 230, 238, 196, 188, 26, 12, 210][i % 10],
    vip: r.availability?.state === 'login_required',
    cat: KIND_CAT[r.kind] || 'tv',
    kindLabel: KIND_LABEL[r.kind] || '影视',
    seed: i,
  }
}

function normalizeItem(r, i) {
  if (r && r.cat && Array.isArray(r.genres) && r.hue != null) return r
  return feedShow(r, i)
}

function dedupeShows(list) {
  const seen = new Set()
  return list.filter((show) => {
    if (!show || !show.id || seen.has(show.id)) return false
    seen.add(show.id)
    return true
  })
}

async function loadContinue() {
  const strip = document.getElementById('continueStrip')
  const row = document.getElementById('continueRow')
  if (row) row.hidden = true
  if (strip) strip.innerHTML = ''
  const user = getCachedUser()
  let items = []
  if (user) {
    const rows = await fetchUserProgress('', 12)
    items = rows.map((row, i) => ({
      show: feedShow(
        {
          id: row.showId,
          title: row.title || row.showId,
          year: row.year,
          area: row.area,
          genres: [],
          poster: row.poster,
          poster_hd: row.poster_hd || '',
          backdrop: row.backdrop || '',
          backdrop_hd: row.backdrop_hd || '',
          remarks: row.remarks,
          kind: row.kind,
        },
        i
      ),
      progress: { idx: row.idx, position: row.position, duration: row.duration },
    }))
  } else {
    const ids = readWatchHistory()
    if (!ids.length) return
    const progress = readProgress()
    const local = new Map(shows.map((s) => [s.id, s]))
    items = await Promise.all(ids.slice(0, 10).map(async (id, i) => {
      const cached = local.get(id)
      let show = cached
      if (!show) {
        await proxyReady
        const remote = await proxyShow(id).catch(() => null)
        show = remote?.id ? feedShow(remote, i) : null
      }
      if (!show) return null
      return { show, progress: progress[id] || { idx: 0, position: 0, duration: 0 } }
    }))
  }
  const valid = items.filter(Boolean)
  if (!strip || !row || !valid.length) return
  strip.innerHTML = valid.map(({ show, progress: item }) => {
    const episodeLabel = item.label || `第${Number(item.idx || 0) + 1}集`
    const seconds = Math.max(0, Number(item.position) || 0)
    const duration = Math.max(0, Number(item.duration) || 0)
    const percent = duration ? Math.min(99, Math.round(seconds / duration * 100)) : 0
    const time = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
    const meta = `看到${episodeLabel}${seconds ? ` · ${time}` : ''}${duration ? ` · ${percent}%` : ''}`
    const fallback = posterSrc({ ...show, poster: '', poster_hd: '' }, 640, 360, true)
    const poster = posterSrc(show, 320, 480, false)
    const backdrop = resolveImageUrl(show.backdrop_hd)
    const hasBackdrop = !!backdrop
    const src = hasBackdrop ? backdrop : poster
    const media = hasBackdrop
      ? `<span class="continue-media"><img class="continue-bg" src="${escAttr(src)}" data-fb="${escAttr(poster)}" onerror="if(this.dataset.fb){this.onerror=null;this.src=this.dataset.fb;}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`
      : `<span class="continue-media continue-poster-fallback"><span class="continue-blur" style="background-image:url('${escAttr(poster)}')" aria-hidden="true"></span><img class="continue-poster" src="${escAttr(src)}" data-fb="${escAttr(fallback)}" onerror="this.onerror=null;this.src=this.dataset.fb" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`
    return `<article class="continue-card"><a class="continue-link" href="${u('/player/')}?id=${encodeURIComponent(show.id)}&ep=${Number(item.idx) || 0}&t=${Math.floor(seconds)}&v=live">
      ${media}
      <span class="continue-info"><h3 title="${escAttr(show.title)}">${esc(show.title)}</h3><p>${esc(meta)}</p><span class="continue-bar"><i style="width:${percent}%"></i></span></span>
    </a></article>`
  }).join('')
  row.hidden = false
}


function fallbackCalendar() {
  const now = new Date()
  const wd = (now.getDay() + 6) % 7
  const base = new Date(now)
  base.setDate(now.getDate() - wd)
  const kinds = [['series', 'tv'], ['anime', 'anime'], ['variety', 'variety'], ['movie', 'movie']]
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base)
    d.setDate(base.getDate() + i)
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const groups = {}
    kinds.forEach(([kind, cat], ki) => {
      const pool = shows.filter((s) => s.cat === cat)
      const preview = Array.from({ length: Math.min(4, pool.length) }, (_, j) => {
        const s = pool[(i * 4 + j + ki * 3) % pool.length]
        return {
          id: s.id,
          title: s.title,
          year: s.year,
          content_kind: kind,
          poster_url: s.poster,
          backdrop_url: s.backdrop || '',
          description: s.synopsis || s.desc || '',
          latest_episode_label: s.badge || s.remarks || '',
        }
      })
      groups[kind] = { total: pool.length, preview }
    })
    return { date, weekday_label: '周' + '一二三四五六日'[i], groups }
  })
}

function railItems(feedMap, ids, cat, pool) {
  let items = []
  ids.forEach((id) => {
    const row = feedMap.get(id)
    if (row) items.push(...row.items)
  })
  if (cat) {
    feedMap.forEach((row) => {
      if (row.cat === cat) items.push(...row.items)
    })
  }
  if (!items.length && cat && shows.length) items = shows.filter((s) => s.cat === cat)
  if (!items.length && pool && shows.length) items = allByPool(pool)
  return dedupeShows(items).slice(0, 18)
}

function applyFeed(feed) {
  const defs = new Map(ROWS.map((row) => [row.id, row]))
  const order = Array.isArray(feed.order) && feed.order.length
    ? feed.order
    : Object.keys(feed.rows || {}).map((id) => ({ id, title: defs.get(id)?.title || id, sub: defs.get(id)?.sub || '' }))
  const feedMap = new Map()
  for (const item of order) {
    const list = feed.rows?.[item.id] || []
    if (!list.length) continue
    const base = defs.get(item.id) || {}
    const mapped = list.map((r, i) => normalizeItem(r, i))
    const cat = base.cat || mapped[0]?.cat || ''
    feedMap.set(item.id, {
      id: item.id,
      title: item.title || base.title || item.id,
      sub: item.sub || base.sub || '',
      cat,
      pool: base.pool || cat,
      items: mapped,
    })
  }
  if (!feedMap.size) return

  const hotItems = railItems(feedMap, ['hot'], '', 'all')
  const tvItems = railItems(feedMap, ['cn', 'kr', 'jp', 'us', 'tv'], 'tv', 'tv')
  const animeItems = railItems(feedMap, ['anime-series', 'anime'], 'anime', 'anime')
  const varietyItems = railItems(feedMap, ['variety-hot', 'variety'], 'variety', 'variety')
  const movieItems = railItems(feedMap, ['movie-high', 'movie-hot', 'theater', 'movie'], 'movie', 'movie')

  const rails = []
  if (hotItems.length) rails.push({ id: 'hot', title: '大家都在看', sub: '站内热度持续攀升的热门影视', items: hotItems, browse: true })
  if (tvItems.length) rails.push({ id: 'tv', title: '电视剧', sub: '热播剧集与短剧', items: tvItems, browse: true })
  if (animeItems.length) rails.push({ id: 'anime', title: '动漫', sub: '热门动画连载', items: animeItems, browse: true })
  if (varietyItems.length) rails.push({ id: 'variety', title: '综艺', sub: '热门综艺持续更新', items: varietyItems, browse: true })
  if (movieItems.length) rails.push({ id: 'movie', title: '电影', sub: '高分与热播电影', items: movieItems, browse: true })
  if (!rails.length) return

  state.rows = rails
  state.order = rails.map((row) => row.id)
  state.extra = []
  // 首页轮播只放有合格横图（TMDB w1280，宽 >= 1280）的片；不合格不拉伸海报、不进轮播。
  const heroPool = dedupeShows([...hotItems, ...tvItems, ...movieItems, ...animeItems, ...varietyItems]).filter((s) => !!s.backdrop_hd)
  state.heroShows = heroPool.slice(0, 5)
  state.heroIndex = 0
  const box = document.getElementById('rows')
  if (box) box.innerHTML = rails.map((row) => railHTML(row)).join('')
  document.getElementById('homeSkeleton')?.setAttribute('hidden', '')
  renderHero()
  void enrichHero()

  const hotLinks = document.querySelector('.home-hot')
  if (hotLinks && hotItems.length) {
    hotLinks.innerHTML = `<span>热门影片</span>${hotItems.slice(0, 8).map((s) => `<button type="button" data-hot="${escAttr(s.title)}"><span aria-hidden="true">▶</span>${esc(s.title)}</button>`).join('')}`
  }
  const calendarDays = feed.calendar?.length ? feed.calendar : shows.length ? fallbackCalendar() : []
  if (calendarDays.length) {
    state.calendar = calendarDays.map((day) => ({
      ...day,
      count: Object.values(day.groups || {}).reduce((total, group) => total + (Number(group.total) || 0), 0),
    }))
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    state.selectedDate = state.calendar.find((day) => day.date === today)?.date || state.calendar[0].date
    const days = document.getElementById('days')
    if (days) {
      days.innerHTML = daysHTML()
      centerSelectedDay(days)
    }
    const range = document.getElementById('calendarRange')
    if (range) range.textContent = `${state.calendar[0].date.slice(5, 7)}月${Number(state.calendar[0].date.slice(8))}日 - ${state.calendar.at(-1).date.slice(5, 7)}月${Number(state.calendar.at(-1).date.slice(8))}日`
    renderCalendarDay()
  }
}

function quickRowsFromPools(pools) {
  const [tv, movie, anime, variety] = pools
  const rail = (rows) => dedupeShows((rows || []).map((r, i) => normalizeItem(r, i))).slice(0, 18)
  const tvItems = rail(tv?.items)
  const movieItems = rail(movie?.items)
  const animeItems = rail(anime?.items)
  const varietyItems = rail(variety?.items)
  const hotItems = dedupeShows([...tvItems, ...movieItems, ...animeItems, ...varietyItems]).slice(0, 18)
  if (!hotItems.length) return null
  return {
    order: [
      { id: 'hot', title: '大家都在看', sub: '站内热度持续攀升的热门影视' },
      { id: 'tv', title: '电视剧', sub: '热播剧集与短剧' },
      { id: 'anime', title: '动漫', sub: '热门动画连载' },
      { id: 'variety', title: '综艺', sub: '热门综艺持续更新' },
      { id: 'movie', title: '电影', sub: '高分与热播电影' },
    ],
    rows: { hot: hotItems, tv: tvItems, anime: animeItems, variety: varietyItems, movie: movieItems },
    calendar: [],
  }
}

async function fetchQuickList(cat) {
  try {
    const params = new URLSearchParams({ cat, limit: '18', page: '1', sort: 'heat' })
    const r = await fetch('/api/list?' + params, { signal: AbortSignal.timeout(8000), cache: 'no-store' })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  }
}

async function loadQuickRailsFeed() {
  const pools = await Promise.all(['tv', 'movie', 'anime', 'variety'].map(fetchQuickList))
  return quickRowsFromPools(pools)
}

async function fetchHomeFeedSameOrigin() {
  if (!PROXY) return null
  try {
    const r = await fetch(`${PROXY}/api/home-feed?v=5`, { signal: AbortSignal.timeout(15000), cache: 'no-store' })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  }
}

async function loadFallbackHomeFeed() {
  await loadCatalogFallback().catch(() => null)
  if (!ROWS.length) return
  document.getElementById('homeSkeleton')?.setAttribute('hidden', '')
  applyFeed({
    rows: Object.fromEntries(ROWS.map((row) => [row.id, row.items])),
    order: ROWS.map((row) => ({ id: row.id, title: row.title, sub: row.sub })),
    calendar: [],
  })
}

async function loadHomeFeed() {
  const quickPromise = loadQuickRailsFeed()
  const feedPromise = proxyReady.then(() => fetchHomeFeedSameOrigin())
  const first = await Promise.race([feedPromise, quickPromise])
  if (first?.rows) applyFeed(first)
  const [feed, quick] = await Promise.all([feedPromise, quickPromise])
  if (feed?.rows) {
    if (feed !== first) applyFeed(feed)
    return
  }
  if (!first?.rows && quick?.rows) applyFeed(quick)
  if (!quick?.rows) await loadFallbackHomeFeed()
}

loadContinue()
loadHomeFeed()
document.addEventListener('kj-auth-changed', () => void loadContinue())
