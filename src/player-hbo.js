// HBO 风格详情页模板层：只重排 player.js 已渲染的 DOM 节点和新增纯展示按钮，
// 不改 player.js 的播放 / 选线 / 进度逻辑，也不改任何原生依赖 ID / class / data-*。
import { hboTopbar } from './shell.js'
import { icon } from './icons.js'
import { setBackdrop } from './backdrop.js'
import { proxyReady, proxyShow } from './runtime.js'

function whenDomReady(fn) {
  if (document.querySelector('.pw')) {
    fn()
    return
  }
  const app = document.getElementById('app')
  if (!app) return
  const observer = new MutationObserver(() => {
    if (!document.querySelector('.pw')) return
    observer.disconnect()
    fn()
  })
  observer.observe(app, { childList: true, subtree: true })
}

function ensureTopbar(app) {
  if (document.getElementById('hboNav')) return
  app.insertAdjacentHTML('afterbegin', hboTopbar({ active: '', sidebarActive: 'history' }))
}

function moveDetailHero(pw, grid, side, card, detailBg) {
  const hero = document.createElement('section')
  hero.className = 'hbo-detail-hero'
  hero.setAttribute('aria-label', '影片详情')
  const copy = document.createElement('div')
  copy.className = 'hbo-detail-copy'
  hero.appendChild(detailBg)
  copy.appendChild(card)
  hero.appendChild(copy)
  pw.insertBefore(hero, grid)
}

function addPlayButton(card) {
  const acts = card.querySelector('.pw-acts')
  if (!acts || acts.querySelector('[data-hbo-play]')) return
  const playBtn = document.createElement('button')
  playBtn.className = 'pw-act hbo-play-btn'
  playBtn.type = 'button'
  playBtn.dataset.hboPlay = '1'
  playBtn.setAttribute('aria-label', '播放')
  playBtn.innerHTML = `${icon('play', 20)}<span>播放</span>`
  acts.prepend(playBtn)
}

function tuneDetailMeta(card) {
  const favLabel = card.querySelector('[data-pw-act="fav"] span')
  if (favLabel) favLabel.textContent = '加入片单'
  const metaEl = card.querySelector('.pw-meta')
  if (metaEl) metaEl.textContent = metaEl.textContent.replace(/^热度\s*0\s*万\s*·\s*/, '')
}

function addCastBackButton(castPane) {
  if (!castPane || castPane.querySelector('.hbo-cast-back')) return
  const castBack = document.createElement('button')
  castBack.className = 'hbo-cast-back'
  castBack.type = 'button'
  castBack.textContent = '‹ 返回剧集'
  castBack.addEventListener('click', () => document.querySelector('[data-pw-tab="eps"]')?.click())
  castPane.prepend(castBack)
}

function addDetailTabs(pw, grid) {
  const tabs = document.createElement('div')
  tabs.className = 'hbo-detail-tabs'
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', '详情导航')
  tabs.innerHTML = `<button class="hbo-dtab on" type="button" role="tab" aria-selected="true" data-hbo-tab="eps">剧集</button>
    <button class="hbo-dtab" type="button" role="tab" aria-selected="false" data-hbo-tab="related">更多推荐</button>`
  pw.insertBefore(tabs, grid)
  return tabs
}

function setupWatchingState(pw) {
  const player = document.getElementById('player')
  const video = document.getElementById('video')
  const guard = window.__hboDetailGuard
  const blocked = () => !!(guard && guard.enabled && !guard.allow)
  const markWatching = () => {
    if (blocked()) return
    pw.classList.add('hbo-watching')
  }
  const syncWatching = () => {
    if (blocked()) return
    if (player?.classList.contains('is-playing')) markWatching()
  }
  if (player) new MutationObserver(syncWatching).observe(player, { attributes: true, attributeFilter: ['class'] })
  video?.addEventListener('playing', markWatching)
  syncWatching()
}

function moveToastInsidePlayer() {
  const toast = document.getElementById('toast')
  const picture = document.querySelector('.pl-picture')
  if (!toast || !picture || picture.contains(toast)) return
  picture.appendChild(toast)
}

function hideDuplicateStatusToast() {
  const toast = document.getElementById('toast')
  const status = document.getElementById('playStatus')
  if (!toast || !status) return
  const drop = () => {
    const text = (toast.textContent || '').trim()
    if (!text || !toast.classList.contains('on')) return
    if (!status.hidden && (status.textContent || '').trim() === text) toast.classList.remove('on')
  }
  new MutationObserver(drop).observe(toast, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  })
}

function wirePlayerOverlays() {
  moveToastInsidePlayer()
  hideDuplicateStatusToast()
}

async function loadHeroBackdrop(id, detailBg) {
  if (!id) return
  let backdrop = ''
  try {
    const { findShow } = await import('./data.js')
    const local = findShow(id)
    if (local?.backdrop) backdrop = local.backdrop
  } catch {}
  if (!backdrop) {
    await proxyReady
    const remote = await proxyShow(id).catch(() => null)
    if (remote?.backdrop) backdrop = remote.backdrop
  }
  if (backdrop) setBackdrop(detailBg, backdrop)
}

function clearStaleStatus() {
  const status = document.getElementById('playStatus')
  if (!status) return
  status.hidden = true
  status.textContent = ''
}

function wireDetailActions(pw, tabs, related) {
  const guard = window.__hboDetailGuard
  const isFirstDetailPlay = () => !!(guard && guard.enabled && !pw.classList.contains('hbo-watching'))
  document.getElementById('video')?.addEventListener('playing', clearStaleStatus)
  document.addEventListener('click', (event) => {
    const play = event.target.closest?.('[data-hbo-play]')
    if (play) {
      event.preventDefault()
      clearStaleStatus()
      if (isFirstDetailPlay()) {
        window.__hboReleasePlay?.()
        return
      }
      document.getElementById('bigPlay')?.click()
      return
    }
    const tab = event.target.closest?.('[data-hbo-tab]')
    if (!tab) return
    tabs.querySelectorAll('[data-hbo-tab]').forEach((btn) => {
      const on = btn === tab
      btn.classList.toggle('on', on)
      btn.setAttribute('aria-selected', String(on))
    })
    const target = tab.dataset.hboTab === 'related' ? related : document.getElementById('pwEps')
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
}

function setupDetailPage() {
  document.body.classList.add('hbo-detail-page')
  const app = document.getElementById('app')
  ensureTopbar(app)
  const pw = document.querySelector('.pw')
  const grid = document.getElementById('pwGrid')
  const side = document.getElementById('pwSide')
  const card = side?.querySelector('.pw-card')
  const detailBg = pw?.querySelector('.pw-detail-bg')
  const related = document.getElementById('pwRelated')
  if (!pw || !grid || !side || !card || !detailBg) return
  pw.classList.add('hbo-detail')
  moveDetailHero(pw, grid, side, card, detailBg)
  addPlayButton(card)
  tuneDetailMeta(card)
  addCastBackButton(document.getElementById('pwCast'))
  const tabs = addDetailTabs(pw, grid)
  setupWatchingState(pw)
  wirePlayerOverlays()
  wireDetailActions(pw, tabs, related)
  const id = new URLSearchParams(location.search).get('id')
  void loadHeroBackdrop(id, detailBg)
}

whenDomReady(setupDetailPage)
