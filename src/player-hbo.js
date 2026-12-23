// 高级版详情 / 播放模板层：只重排展示和绑定展示按钮，不改 player.js 的播放 / 选线 / 进度逻辑。
import './tokens.css'
import './styles-premium.css'
import { hboTopbar, isNativeHost } from './shell.js'
import { icon } from './icons.js'
import { setBackdrop } from './backdrop.js'
import { proxyReady, proxyShow } from './runtime.js'

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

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

function logoUrl(show) {
  const raw = String(show?.logo || show?.logo_zh || show?.logo_en || '').trim()
  return /^https?:\/\//i.test(raw) || /^data:image\//i.test(raw) ? raw : ''
}

function readDetailInfo(pw) {
  const titleEl = pw.querySelector('.pw-title')
  const title = (titleEl?.childNodes?.[0]?.textContent || titleEl?.textContent || '').replace(/›/g, '').trim()
  const metaEl = pw.querySelector('.pw-meta')
  const metaText = metaEl ? metaEl.textContent.replace(/热度\s*\d+\s*万\s*·?\s*/, '').trim() : ''
  const simple = pw.querySelector('[data-pw-row] span') ? '' : ''
  const episodeCount = document.querySelectorAll('#pwEpList .ep').length
  const synopsis = [...pw.querySelectorAll('.pw-crow')].find((row) => row.querySelector('span')?.textContent === '简介')?.querySelector('b')?.textContent || ''
  const parts = metaText.split('·').map((part) => part.trim()).filter(Boolean)
  const year = parts.find((part) => /^(19|20)\d{2}$/.test(part)) || ''
  const genres = parts.filter((part) => part !== year && !/大陆|中国|美国|日本|韩国|英国|法国|香港|台湾/.test(part)).slice(0, 2)
  return { id: new URLSearchParams(location.search).get('id') || '', title, metaText, synopsis, episodeCount, actors: [], year, genres, simple }
}

function titleLockup(info) {
  const logo = logoUrl(info)
  const fallback = `<h1 class="premium-title-text"${logo ? ' hidden' : ''}>${esc(info.title)}</h1>`
  if (!logo) return fallback
  return `<img class="premium-title-logo" src="${esc(logo)}" alt="${esc(info.title)}" onerror="this.onerror=null;this.nextElementSibling.hidden=false;" />${fallback}`
}

function detailMetaText(info) {
  const meta = [info.year || '', (info.genres || []).slice(0, 2).join(' · '), info.episodeCount ? `${info.episodeCount} 集` : '']
    .filter(Boolean)
    .join(' · ')
  return meta || info.metaText || ''
}

function detailViewTemplate(info) {
  const synopsis = info.synopsis || '暂无简介'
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
  const castBack = document.createElement('button')
  castBack.className = 'hbo-cast-back'
  castBack.type = 'button'
  castBack.textContent = '‹ 返回剧集'
  castBack.addEventListener('click', () => document.querySelector('[data-pw-tab="eps"]')?.click())
  castPane.prepend(castBack)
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

function hideTechnicalHints() {
  const status = document.getElementById('playStatus')
  const toast = document.getElementById('toast')
  if (!status) return
  const badToast = /已自动切换到|正在重新获取线路|所选线路|当前集的其他线路|线路不可用|播放速度/
  const autoHint = /已自动切换到|正在重新获取线路|当前线路都不可用/
  const failHint = /所有可用线路均播放失败|当前集的其他线路也不可用|没有通过真实首片验证|没有可选线路/
  const retryFail = /这一集的片源暂时取不到|这一集暂时取不到片源|本集没有通过真实首片验证|播放遇到问题|所有可用线路均播放失败|当前集的其他线路也不可用|没有可选线路/
  const friendly = (raw) => {
    if (/会员片源|login_required|等级不足/.test(raw)) return '该片源暂时无法播放，请换一部试试。'
    if (failHint.test(raw)) return '播放遇到问题，请换一条线路。'
    return raw.replace(/线路[^，。]*不可用/g, '暂时无法播放').replace(/原站|接口|错误码/g, '')
  }
  const paintStatus = () => {
    if (status.hidden) return
    const raw = (status.textContent || '').trim()
    if (!raw || status.dataset.hboRaw === raw) return
    status.dataset.hboRaw = raw
    if (autoHint.test(raw)) {
      status.hidden = true
      status.textContent = ''
      return
    }
    if (retryFail.test(raw)) {
      status.textContent = ''
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'pl-status-action'
      button.dataset.hboRetryPlay = '1'
      button.textContent = '暂时播不了，点此重试'
      button.addEventListener('click', () => { document.querySelector('[data-hbo-play]')?.click() })
      status.appendChild(button)
      status.dataset.hboRaw = '暂时播不了，点此重试'
      toast?.classList.remove('on')
      return
    }
    status.textContent = friendly(raw)
    if (failHint.test(raw) && !status.querySelector('[data-hbo-change-line]')) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'pl-status-action'
      button.dataset.hboChangeLine = '1'
      button.textContent = '换一条线路'
      button.addEventListener('click', () => document.getElementById('qualityPill')?.click())
      status.appendChild(document.createTextNode(' '))
      status.appendChild(button)
    }
  }
  new MutationObserver(paintStatus).observe(status, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
  if (toast) {
    new MutationObserver(() => {
      if (toast.classList.contains('on') && badToast.test(toast.textContent || '')) toast.classList.remove('on')
    }).observe(toast, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] })
  }
  paintStatus()
}

function wirePlayerOverlays() {
  moveToastInsidePlayer()
  hideDuplicateStatusToast()
  hideTechnicalHints()
}

function prepareSettingsMenu() {
  const main = document.querySelector('#plGear .pg-main')
  if (main && !main.querySelector('[data-hbo-gear-lines]')) {
    main.insertAdjacentHTML('afterbegin', `
      <button class="pg-row" type="button" data-hbo-gear-lines><span>线路</span><em data-hbo-line-label>自动</em><i>›</i></button>
      <button class="pg-row" type="button" data-hbo-gear-dm><span>弹幕</span><em data-hbo-dm-label>开</em><i>›</i></button>`)
  }
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-hbo-gear-lines]')) {
      document.getElementById('qualityPill')?.click()
      return
    }
    if (event.target.closest('[data-hbo-gear-dm]')) {
      document.getElementById('btnDm')?.click()
      const on = document.getElementById('btnDm')?.getAttribute('aria-pressed') !== 'true'
      const label = document.querySelector('[data-hbo-dm-label]')
      if (label) label.textContent = on ? '开' : '关'
    }
  })
}

function lineDisplayName(text, index) {
  const resolution = /(\d{3,4}P)/i.exec(text || '')
  const quality = resolution ? resolution[1].toUpperCase() : /4K/i.test(text || '') ? '4K' : /蓝光|超清/.test(text || '') ? '超清' : '高清'
  return `线路 ${index + 1} · ${quality}`
}

function renameLineOptions() {
  const list = document.getElementById('lineList')
  if (!list) return
  const paint = () => {
    list.querySelectorAll('.pl-line').forEach((line, index) => {
      const span = line.querySelector('span')
      if (!span) return
      const next = lineDisplayName(span.dataset.hboRaw || span.textContent, index)
      if (!span.dataset.hboRaw) span.dataset.hboRaw = span.textContent || ''
      if (span.textContent !== next) span.textContent = next
      const tip = line.querySelector('em')
      if (tip) tip.remove()
    })
    list.querySelectorAll('.pl-line-group').forEach((group) => group.remove())
    const label = document.querySelector('[data-hbo-line-label]')
    if (label) label.textContent = list.querySelector('.pl-line.on')?.textContent || '自动'
  }
  new MutationObserver(paint).observe(list, { childList: true, subtree: true })
  paint()
}

function openPremiumSheet(root, title, html) {
  const sheet = root.querySelector('[data-premium-sheet]')
  if (!sheet) return
  sheet.querySelector('[data-premium-sheet-title]').textContent = title
  sheet.querySelector('[data-premium-sheet-body]').innerHTML = html
  sheet.hidden = false
}

function closePremiumSheet(root) {
  const sheet = root.querySelector('[data-premium-sheet]')
  if (sheet) sheet.hidden = true
}

function lineSheetHTML() {
  const items = [...document.querySelectorAll('#lineList .pl-line')].map((line, index) => {
    const raw = line.querySelector('span')?.dataset.hboRaw || line.querySelector('span')?.textContent || ''
    const label = lineDisplayName(raw, index)
    const disabled = line.disabled ? ' disabled' : ''
    return `<button class="premium-line-option" type="button" data-premium-line-key="${esc(line.dataset.line || '')}"${disabled}>${esc(label)}</button>`
  })
  return items.length ? items.join('') : '<p class="premium-sheet-empty">线路加载中，请稍后再试。</p>'
}

function selectPremiumLine(key, guard) {
  if (guard) guard.allow = true
  window.__hboReleasePlay?.()
  const target = [...document.querySelectorAll('#lineList .pl-line')].find((line) => line.dataset.line === key)
  if (target && !target.disabled) target.click()
}

function castSheetHTML() {
  return `<p class="premium-sheet-text">在同一网络下打开 TV 版或手机 App，选择本片即可投到电视。</p>
    <a class="btn-premium-secondary" href="/download/">${icon('download', 16)}<span>获取 TV / 手机 App</span></a>`
}

function noteDownloadIntent(info) {
  if (!info?.id || isNativeHost()) return
  const epIdx = Number(new URLSearchParams(location.search).get('idx') || 0)
  void import('./download-store.js').then((m) => m.upsertDownloadRecord({
    key: `${info.id}:${epIdx}`,
    showId: info.id,
    epIdx,
    title: info.title,
    label: epIdx ? `第 ${epIdx + 1} 集` : '正片',
    poster: safeImageUrl(document.getElementById('video')?.getAttribute('poster') || ''),
    status: 'pending',
  })).catch(() => {})
}

function wireDetailActions(pw, root, info) {
  const guard = window.__hboDetailGuard
  const isFirstDetailPlay = () => !!(guard && guard.enabled && !pw.classList.contains('hbo-watching'))
  const revealPlayer = () => {
    pw.classList.add('hbo-watching')
    const target = document.getElementById('player') || pw.querySelector('.pw-grid')
    requestAnimationFrame(() => target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }))
  }
  document.getElementById('video')?.addEventListener('playing', () => {
    const status = document.getElementById('playStatus')
    if (status) { status.hidden = true; status.textContent = '' }
  })
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-hbo-play]')) {
      event.preventDefault()
      const firstPlay = isFirstDetailPlay()
      if (guard) guard.allow = true
      revealPlayer()
      if (firstPlay) {
        window.__hboReleasePlay?.()
        return
      }
      document.getElementById('bigPlay')?.click()
      return
    }
    if (event.target.closest('[data-pw-act="dl"]')) {
      noteDownloadIntent(info)
      // 下载是明确的用户动作：放行详情守卫挂起的 /api/play 取源请求，否则网页下载会一直等到超时。
      if (guard) guard.allow = true
      window.__hboReleasePlay?.()
      return
    }
    if (event.target.closest('[data-premium-more]')) {
      const menu = root.querySelector('[data-premium-menu]')
      if (!menu) return
      menu.hidden = !menu.hidden
      root.querySelector('[data-premium-more]')?.setAttribute('aria-expanded', String(!menu.hidden))
      return
    }
    if (event.target.closest('[data-premium-expand]')) {
      const synopsis = root.querySelector('[data-premium-synopsis]')
      const credits = root.querySelector('[data-premium-credits]')
      const open = !synopsis?.classList.contains('is-open')
      synopsis?.classList.toggle('is-open', open)
      if (credits) credits.hidden = !open
      const button = root.querySelector('[data-premium-expand]')
      if (button) { button.textContent = open ? '收起简介' : '展开简介'; button.setAttribute('aria-expanded', String(open)) }
      return
    }
    if (event.target.closest('[data-premium-line]')) {
      openPremiumSheet(root, '换个播放源', lineSheetHTML())
      return
    }
    if (event.target.closest('[data-premium-cast]')) {
      openPremiumSheet(root, '投屏', castSheetHTML())
      return
    }
    if (event.target.closest('[data-premium-sheet-close]') || event.target.matches?.('[data-premium-sheet]')) {
      closePremiumSheet(root)
      return
    }
    if (event.target.closest('.premium-line-option')) {
      const option = event.target.closest('.premium-line-option')
      selectPremiumLine(option.dataset.premiumLineKey || '', guard)
      closePremiumSheet(root)
      root.querySelector('[data-premium-menu]')?.setAttribute('hidden', '')
      return
    }
    if (!event.target.closest('[data-premium-menu], [data-premium-more]')) root.querySelector('[data-premium-menu]')?.setAttribute('hidden', '')
  })
}

function paintDetailInfo(root, info) {
  const setText = (sel, text) => {
    const el = root.querySelector(sel)
    if (el && text) el.textContent = text
  }
  setText('[data-premium-meta]', detailMetaText(info))
  const lockup = root.querySelector('.premium-title-lockup')
  if (lockup && info.title) lockup.innerHTML = titleLockup(info)
  if (info.synopsis) setText('[data-premium-synopsis]', info.synopsis)
  if (info.actors?.length) {
    const credits = root.querySelector('[data-premium-credits]')
    if (credits) credits.textContent = `主演：${info.actors.slice(0, 12).join('、')}`
  }
  const meta = root.querySelector('[data-premium-meta]')
  const synopsis = root.querySelector('[data-premium-synopsis]')
  const more = root.querySelector('[data-premium-expand]')
  if (more) more.hidden = (synopsis?.textContent || '').length < 60 && !info.actors?.length
  if (meta && !meta.textContent) meta.textContent = info.metaText || ''
}

async function enrichDetailInfo(root, info) {
  await proxyReady
  const remote = await proxyShow(info.id).catch(() => null)
  if (!remote) return
  const merged = {
    ...info,
    title: info.title || remote.title || '',
    year: remote.year || info.year || '',
    genres: remote.genres || remote.tags || info.genres || [],
    synopsis: remote.synopsis || remote.description || info.synopsis || '',
    actors: remote.actors || info.actors || [],
    logo: remote.logo || remote.logo_zh || remote.logo_en || info.logo || '',
  }
  paintDetailInfo(root, merged)
  const stills = {}
  ;(remote.episodes || []).forEach((ep, i) => {
    const idx = Number(ep?.idx ?? i)
    const raw = ep?.still || ep?.still_url || ep?.thumb || ep?.pic || ep?.episode_pic || ''
    if (raw) stills[idx] = raw
  })
  decorateEpisodes(stills)
  const detailBg = document.querySelector('.pw-detail-bg')
  if (detailBg && remote.backdrop) setBackdrop(detailBg, remote.backdrop)
}

function safeImageUrl(raw) {
  const value = String(raw || '').trim()
  return /^https?:\/\//i.test(value) || /^data:image\//i.test(value) ? value : ''
}

function episodePosterURL() {
  return safeImageUrl(document.getElementById('video')?.getAttribute('poster') || '')
}

// 手机选集用：左侧缩略图（有剧照用剧照，没有就用海报裁切）+ 右侧完整集名。
// 只改展示节点，点击仍由 player.js 的 [data-ep] 委托处理。
// 剧照可能在初次装饰之后才异步返回，因此既有 .ep-thumb 也要能更新图片。
let episodeStills = {}
function decorateEpisodes(nextStills = {}) {
  if (nextStills && Object.keys(nextStills).length) episodeStills = { ...episodeStills, ...nextStills }
  const stills = episodeStills
  const poster = episodePosterURL()
  document.querySelectorAll('#pwEpList .ep, #pwEpGrid .ep, #plEpsGrid .ep').forEach((button) => {
    const idx = Number(button.dataset.ep)
    const src = safeImageUrl(stills[idx] || '') || poster
    const existing = button.querySelector('.ep-thumb')
    if (existing) {
      if (!src) return
      const img = existing.querySelector('img')
      if (img) {
        if (img.getAttribute('src') !== src) img.setAttribute('src', src)
      } else {
        existing.innerHTML = `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
      }
      return
    }
    const label = (button.textContent || '').trim()
    const img = src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ''
    button.innerHTML = `<span class="ep-thumb" aria-hidden="true">${img}</span><span class="ep-name">${esc(label)}</span>`
  })
}

function watchEpisodeLists() {
  const lists = ['pwEpList', 'pwEpGrid', 'plEpsGrid'].map((id) => document.getElementById(id)).filter(Boolean)
  const observer = new MutationObserver(() => decorateEpisodes())
  lists.forEach((list) => observer.observe(list, { childList: true }))
}

function insertDetailView(pw, grid) {
  const info = readDetailInfo(pw)
  const holder = document.createElement('div')
  holder.innerHTML = detailViewTemplate(info)
  const root = holder.firstElementChild
  pw.insertBefore(root, grid)
  return { root, info }
}

function installPlayFetchRetry() {
  if (window.__hboPlayRetryInstalled) return
  window.__hboPlayRetryInstalled = true
  const nativeFetch = window.fetch
  if (typeof nativeFetch !== 'function') return
  const isPlayApi = (url) => /\/api\/play(?:\?|$)/.test(url)
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || ''
    if (!isPlayApi(url)) return nativeFetch.apply(this, arguments)
    const call = () => nativeFetch.call(window, input, init)
    return call().then(async (res) => {
      if (res.status !== 502) return res
      let retryable = false
      try {
        const body = await res.clone().json().catch(() => null)
        retryable = !!(body && body.retryable)
      } catch {}
      if (retryable || init?.signal?.aborted) return res
      return call()
    })
  }
}

function setupDetailPage() {
  document.body.classList.add('hbo-detail-page')
  installPlayFetchRetry()
  const app = document.getElementById('app')
  ensureTopbar(app)
  const pw = document.querySelector('.pw')
  const grid = document.getElementById('pwGrid')
  const side = document.getElementById('pwSide')
  const related = document.getElementById('pwRelated')
  if (!pw || !grid || !side) return
  pw.classList.add('hbo-detail')
  const { root, info } = insertDetailView(pw, grid)
  episodeStills = {}
  decorateEpisodes()
  watchEpisodeLists()
  addCastBackButton(document.getElementById('pwCast'))
  setupWatchingState(pw)
  wirePlayerOverlays()
  prepareSettingsMenu()
  renameLineOptions()
  wireDetailActions(pw, root, info)
  paintDetailInfo(root, info)
  void enrichDetailInfo(root, info)
  const id = new URLSearchParams(location.search).get('id')
  if (id) void proxyShow(id).catch(() => null)
  if (related) related.setAttribute('aria-label', '更多推荐')
}

whenDomReady(setupDetailPage)
