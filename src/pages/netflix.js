import '../styles.css'
import '../tokens.css'
import '../styles-premium.css'
import { shell, bindShell, initTheme, netflixBadgeHTML, posterSrc, resolveImageUrl, showToast } from '../shell.js'
import { u } from '../base.js'
import { PROXY, proxyReady } from '../runtime.js'

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

const REGIONS = [
  ['GLOBAL', '全球'],
  ['HK', '香港'],
  ['TW', '台湾'],
  ['SG', '新加坡'],
  ['KR', '韩国'],
  ['JP', '日本'],
  ['US', '美国'],
]
const TYPES = [
  ['tv', '剧集'],
  ['movie', '电影'],
]

let topData = null
let activeRegion = 'GLOBAL'
let activeType = 'tv'

const body = `<section class="page-body"><div class="hbo-page nfx-page">
  <header class="nfx-head">
    <h1>Netflix 周榜</h1>
    <p class="nfx-period" id="nfxPeriod">正在加载榜单…</p>
  </header>
  <div class="nfx-tabs" id="nfxRegions" role="tablist" aria-label="榜单地区">
    ${REGIONS.map(([code, label]) => `<button class="nfx-tab${code === activeRegion ? ' on' : ''}" type="button" role="tab" aria-selected="${code === activeRegion}" data-nfx-region="${code}">${label}</button>`).join('')}
  </div>
  <div class="nfx-tabs nfx-tabs-type" id="nfxTypes" role="tablist" aria-label="影片类型">
    ${TYPES.map(([code, label]) => `<button class="nfx-tab${code === activeType ? ' on' : ''}" type="button" role="tab" aria-selected="${code === activeType}" data-nfx-type="${code}">${label}</button>`).join('')}
  </div>
  <div class="nfx-grid" id="nfxGrid"><p class="nfx-empty">正在读取 Netflix 周榜…</p></div>
  <p class="nfx-foot">榜单数据来自 Netflix 官方每周 Top 10（全球榜按官方 weekly_views 合并英语与非英语）。海报 N 标上架信息来自 JustWatch；灰色「暂无片源」表示阿噗片库暂未收录该条目，不会跳转播放。</p>
</div></section>`

initTheme()
document.body.classList.add('hbo-subpage', 'nfx-subpage')
document.getElementById('app').innerHTML = shell({
  body,
  active: '',
  tabActive: '首页',
  hbo: true,
})
bindShell()
document.querySelectorAll('.hbo-links a').forEach((a) => {
  a.classList.toggle('on', a.getAttribute('href') === u('/netflix/'))
})

function render() {
  const periodEl = document.getElementById('nfxPeriod')
  const grid = document.getElementById('nfxGrid')
  if (!periodEl || !grid) return
  document.querySelectorAll('[data-nfx-region]').forEach((btn) => {
    const on = btn.dataset.nfxRegion === activeRegion
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-selected', String(on))
  })
  document.querySelectorAll('[data-nfx-type]').forEach((btn) => {
    const on = btn.dataset.nfxType === activeType
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-selected', String(on))
  })
  if (!topData || !topData.available || !topData.period) {
    periodEl.textContent = '本周榜单暂未同步，请稍后再看'
    grid.innerHTML = '<p class="nfx-empty">本周 Netflix 周榜尚未同步</p>'
    return
  }
  periodEl.textContent = `周期：${topData.period.label}（周一至周日）`
  const items = topData.lists?.[activeRegion]?.[activeType] || []
  if (!items.length) {
    grid.innerHTML = '<p class="nfx-empty">该分类本周暂无榜单</p>'
    return
  }
  const typeLabel = TYPES.find(([code]) => code === activeType)?.[1] || ''
  const regionLabel = REGIONS.find(([code]) => code === activeRegion)?.[1] || ''
  grid.innerHTML = items.map((item) => {
    // 片库有但 0 集可播也算暂无片源：不渲染跳转链接，保持灰色「暂无片源」样式。
    const playableCount = item.playableCount !== undefined && item.playableCount !== null ? Number(item.playableCount) : (item.inLibrary ? 1 : 0)
    const canPlay = !!(item.inLibrary && item.showId && playableCount > 0)
    const poster = item.poster ? resolveImageUrl(item.poster) : posterSrc({ title: item.title }, 500, 750)
    const posterHtml = `<div class="nfx-poster"><span class="nfx-rank">${Number(item.rank) || ''}</span><img src="${esc(poster)}" alt="${esc(item.title)}海报" width="270" height="405" loading="lazy" decoding="async" referrerpolicy="no-referrer" />${netflixBadgeHTML(item.netflix)}${!canPlay ? '<span class="nfx-unavailable-tag">暂无片源</span>' : ''}</div>`
    if (canPlay) {
      return `<article class="nfx-card" data-nfx-rank="${Number(item.rank)}">
        <a class="nfx-card-link" href="${u('/player/')}?id=${encodeURIComponent(item.showId)}">${posterHtml}
          <b class="nfx-title" title="${esc(item.title)}">${esc(item.title)}</b>
          <p class="nfx-meta">第 ${Number(item.rank)} 名 · ${esc(regionLabel)}${typeLabel}周榜</p>
        </a>
      </article>`
    }
    return `<article class="nfx-card is-unavailable" data-nfx-rank="${Number(item.rank)}" aria-disabled="true">
      ${posterHtml}
      <b class="nfx-title" title="${esc(item.title)}">${esc(item.title)}</b>
      <p class="nfx-meta">第 ${Number(item.rank)} 名 · 暂无片源</p>
    </article>`
  }).join('')
}

document.getElementById('nfxRegions')?.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-nfx-region]')
  if (!btn) return
  activeRegion = btn.dataset.nfxRegion
  render()
})
document.getElementById('nfxTypes')?.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-nfx-type]')
  if (!btn) return
  activeType = btn.dataset.nfxType
  render()
})

async function load() {
  await proxyReady.catch(() => {})
  try {
    const base = String(PROXY || '').replace(/\/+$/, '')
    const res = await fetch(`${base}/api/netflix/top10`, { signal: AbortSignal.timeout(15000), cache: 'no-store' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    topData = await res.json()
  } catch {
    showToast('Netflix 周榜加载失败，请稍后重试')
  }
  render()
}
void load()
