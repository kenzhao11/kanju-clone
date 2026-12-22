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

whenDomReady(() => {
  document.body.classList.add('hbo-detail-page')
  const app = document.getElementById('app')

  // 顶部导航：与首页共用，账号下拉里保留原侧栏的全部入口。
  if (!document.getElementById('hboNav')) {
    app.insertAdjacentHTML('afterbegin', hboTopbar({ active: '', sidebarActive: 'history' }))
  }

  const pw = document.querySelector('.pw')
  const grid = document.getElementById('pwGrid')
  const side = document.getElementById('pwSide')
  const card = side?.querySelector('.pw-card')
  const detailBg = pw?.querySelector('.pw-detail-bg')
  const related = document.getElementById('pwRelated')
  if (!pw || !grid || !side || !card || !detailBg) return
  pw.classList.add('hbo-detail')

  // 1) 详情主视觉：原 .pw-detail-bg + .pw-card 移到全宽 hero 里
  const hero = document.createElement('section')
  hero.className = 'hbo-detail-hero'
  hero.setAttribute('aria-label', '影片详情')
  const copy = document.createElement('div')
  copy.className = 'hbo-detail-copy'
  hero.appendChild(detailBg)
  copy.appendChild(card)
  hero.appendChild(copy)
  pw.insertBefore(hero, grid)

  // 2) 主操作：新增「播放」按钮（点击原 #bigPlay，行为仍由 player.js 控制）
  const acts = card.querySelector('.pw-acts')
  if (acts && !acts.querySelector('[data-hbo-play]')) {
    const playBtn = document.createElement('button')
    playBtn.className = 'pw-act hbo-play-btn'
    playBtn.type = 'button'
    playBtn.dataset.hboPlay = '1'
    playBtn.setAttribute('aria-label', '播放')
    playBtn.innerHTML = `${icon('play', 20)}<span>播放</span>`
    acts.prepend(playBtn)
  }
  const favLabel = card.querySelector('[data-pw-act="fav"] span')
  if (favLabel) favLabel.textContent = '加入片单'
  const metaEl = card.querySelector('.pw-meta')
  if (metaEl) metaEl.textContent = metaEl.textContent.replace(/^热度\s*0\s*万\s*·\s*/, '')

  // 3) 主 Tab：剧集 / 更多推荐（滚动到对应区域；保留原 .pw-tabs 选集/投屏在 DOM，详情态隐藏避免重复投屏）
  const castPane = document.getElementById('pwCast')
  if (castPane && !castPane.querySelector('.hbo-cast-back')) {
    const castBack = document.createElement('button')
    castBack.className = 'hbo-cast-back'
    castBack.type = 'button'
    castBack.textContent = '‹ 返回剧集'
    castBack.addEventListener('click', () => document.querySelector('[data-pw-tab="eps"]')?.click())
    castPane.prepend(castBack)
  }
  const tabs = document.createElement('div')
  tabs.className = 'hbo-detail-tabs'
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', '详情导航')
  tabs.innerHTML = `<button class="hbo-dtab on" type="button" role="tab" aria-selected="true" data-hbo-tab="eps">剧集</button>
    <button class="hbo-dtab" type="button" role="tab" aria-selected="false" data-hbo-tab="related">更多推荐</button>`
  pw.insertBefore(tabs, grid)

  // 4) 详情 / 播放状态切换：player.js 的 #player.is-playing 是唯一真相
  const player = document.getElementById('player')
  const guard = window.__hboDetailGuard
  const syncPlaying = () => {
    const blocked = !!(guard && guard.enabled && !guard.allow)
    const on = !!player?.classList.contains('is-playing') && !blocked
    pw.classList.toggle('is-playing', on)
  }
  if (player) {
    new MutationObserver(syncPlaying).observe(player, { attributes: true, attributeFilter: ['class'] })
  }
  syncPlaying()

  // 5) 详情背景优先用横版 backdrop（/api/show 返回真实剧照），没有就保留 poster
  const id = new URLSearchParams(location.search).get('id')
  void (async () => {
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
  })()

  // 6) 交互：播放按钮 / 主 Tab（事件委托，不覆盖 player.js 的监听）
  const clearStaleStatus = () => {
    const status = document.getElementById('playStatus')
    if (status) {
      status.hidden = true
      status.textContent = ''
    }
  }
  document.getElementById('video')?.addEventListener('playing', clearStaleStatus)
  document.addEventListener('click', (event) => {
    const play = event.target.closest?.('[data-hbo-play]')
    if (play) {
      event.preventDefault()
      clearStaleStatus()
      document.getElementById('bigPlay')?.click()
      return
    }
    const tab = event.target.closest?.('[data-hbo-tab]')
    if (tab) {
      tabs.querySelectorAll('[data-hbo-tab]').forEach((btn) => {
        const on = btn === tab
        btn.classList.toggle('on', on)
        btn.setAttribute('aria-selected', String(on))
      })
      const target = tab.dataset.hboTab === 'related' ? related : document.getElementById('pwEps')
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  })
})
