import { icon } from './icons.js'
import { u } from './base.js'
import { cardMeta } from './catalog-display.js'
import { PROXY } from './runtime.js'
import { avatarDataUri, currentAvatarId } from './avatars.js'
import {
  fetchUserProgress,
  getCachedUser,
  loginAccount,
  logoutAccount,
  registerAccount,
} from './auth.js'

const NAV = [
  { label: '首页', href: u('/') },
  { label: '片库', href: u('/') + '?cat=all' },
  { label: 'Netflix 周榜', href: u('/netflix/') },
  { label: '历史', href: u('/library/history/') },
  { label: '片单', href: u('/playlists/') },
]

const AVATAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
<rect width="96" height="96" fill="#202028"/>
<circle cx="48" cy="38" r="15" fill="rgba(255,255,255,.45)"/>
<path d="M16 96c3-19 15-30 32-30s29 11 32 30z" fill="rgba(255,255,255,.45)"/>
</svg>`

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

export function isNativeHost() {
  return typeof window !== 'undefined' && (
    window['__zhuijuAndroidHost'] === true ||
    !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.iosPlayer)
  )
}

if (isNativeHost()) document.body.classList.add('is-native-app')

export function avatarHTML(cls = 'avatar') {
  const src = avatarDataUri(currentAvatarId(getCachedUser()))
  return `<img class="${cls}" data-avatar src="${src}" alt="" width="44" height="44" decoding="async" />`
}

/** 账号头像变化后，同步刷新页面里所有头像图片与头像选择器的选中态。 */
export function refreshAvatarUI() {
  const activeId = currentAvatarId(getCachedUser())
  const src = avatarDataUri(activeId)
  document.querySelectorAll('img[data-avatar]').forEach((img) => {
    if (img.getAttribute('src') !== src) img.setAttribute('src', src)
  })
  document.querySelectorAll('[data-avatar-picker]').forEach((picker) => {
    picker.querySelectorAll('[data-avatar-pick]').forEach((button) => {
      const on = button.dataset.avatarPick === activeId
      button.classList.toggle('on', on)
      button.setAttribute('aria-pressed', String(on))
    })
  })
}

export function sidebarInner(active = 'history') {
  const user = getCachedUser()
  return `
  <div class="sb-profile">
    ${avatarHTML()}
    <div class="sb-id">
      <p class="sb-name acct-name">${user ? esc(user.username) : '游客账号'}</p>
      <p class="sb-sub">${user ? '已登录 · 跨设备同步' : '本机使用中'}</p>
    </div>
  </div>
  <nav class="sb-links" aria-label="账号菜单">
    <button class="sb-link" type="button" data-action="open-netflix"><span class="sb-link-main">${icon('film', 16)}<span>Netflix 周榜</span></span>${icon('chevronRight', 16)}</button>
    <button class="sb-link" type="button" data-action="open-downloads" data-pw-act="dl"><span class="sb-link-main">${icon('download', 16)}<span>我的下载</span></span>${icon('chevronRight', 16)}</button>
    <button class="sb-link" type="button" data-action="settings"><span class="sb-link-main">${icon('settings', 16)}<span>设置</span></span>${icon('chevronRight', 16)}</button>
    <button class="sb-link" type="button" data-action="share"><span class="sb-link-main">${icon('share', 16)}<span>分享</span></span>${icon('chevronRight', 16)}</button>
    <button class="sb-link" type="button" data-action="${user ? 'logout' : 'login'}"><span class="sb-link-main">${icon('login', 16)}<span>${user ? '账号 / 退出登录' : '账号 / 登录'}</span></span>${icon('chevronRight', 16)}</button>
  </nav>
  <div class="theme-switch" role="group" aria-label="主题" data-theme-switch>
    ${[['dark', 'moon', '深色'], ['light', 'sun', '浅色'], ['auto', 'monitor', '自动']]
      .map(([value, ico, label]) => {
        const on = (document.documentElement.dataset.themeMode || 'dark') === value
        return `<button type="button" data-theme-set="${value}" class="${on ? 'on' : ''}" aria-pressed="${on}">${icon(ico, 14)}<span>${label}</span></button>`
      })
      .join('')}
  </div>`
}

export function navPill(active = 'home') {
  return `<nav class="navpill" aria-label="主导航">
    ${NAV.map(
      (n) =>
        `<a href="${n.href}" class="${n.label === active ? 'on' : ''}"${
          n.label === active ? ' aria-current="page"' : ''
        }>${n.label}</a>`
    ).join('')}
  </nav>`
}

const TABS = [
  { label: '首页', href: u('/'), ico: 'home' },
  { label: '片库', href: u('/') + '?cat=all', ico: 'film' },
  { label: '片单', href: u('/playlists/'), ico: 'bookmark' },
  { label: '我的', href: u('/mine/'), ico: 'mine', mine: true },
]

const TAB_ICON = {
  home: '<path d="M4 10.5 12 3.5l8 7"/><path d="M6.5 9.5V20h11V9.5"/><path d="M10 20v-5h4v5"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M8 5v14M16 5v14"/><path d="M3 9.5h5M3 14.5h5M16 9.5h5M16 14.5h5"/>',
  share: '<path d="M4 12h11"/><path d="M11 7l5 5-5 5"/>',
  history: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 1.8"/>',
  bookmark: '<path d="M6 4h12v16l-6-4.5L6 20z"/>',
  mine: '<circle cx="12" cy="8" r="3.5"/><path d="M4.5 20c.8-3.7 3.3-5.5 7.5-5.5s6.7 1.8 7.5 5.5"/>',
}

export function tabbar(active = 'home') {
  return `<nav class="tabbar" aria-label="底部导航">
    ${TABS.map((t) => {
      const on = t.label === active
      const body = `<span class="tb-ico"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${
        TAB_ICON[t.ico]
      }</svg></span><span class="tb-label">${t.label}</span>`
      if (t.center) {
        return `<button type="button" class="tab center ${on ? 'on' : ''}" data-action="share"><span class="tab-circle">${
          t.label === '分享'
            ? '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h11"/><path d="M11.5 7l5.5 5-5.5 5"/></svg>'
            : ''
        }</span><span class="tb-label">${t.label}</span></button>`
      }
      const extra = t.mine ? ' data-action="open-mine" data-ios-act="open-mine" data-web-mine="1"' : ''
      return `<a class="tab ${on ? 'on' : ''}" href="${t.href}"${on ? ' aria-current="page"' : ''}${extra}>${body}</a>`
    }).join('')}
  </nav>`
}

export function hboTopbar({ active = '首页', sidebarActive = 'history' } = {}) {
  const links = NAV.map(
    (n) =>
      `<a href="${n.href}" class="${n.label === active ? 'on' : ''}"${
        n.label === active ? ' aria-current="page"' : ''
      }>${n.label}</a>`
  ).join('')
  return `<header class="topbar hbo-nav" id="hboNav">
    <div class="hbo-nav-inner">
      <a class="hbo-logo" href="${u('/')}" aria-label="阿噗影视 首页">
        <span class="brand-mark">
          <svg viewBox="0 0 32 32" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"><rect x="4" y="10" width="24" height="17" rx="5"/><path d="M10 5.5 16 10l6-4.5"/><path d="M14.5 16.5 20 19.5l-5.5 3z" fill="currentColor" stroke="none"/></svg>
        </span>
        <span class="hbo-logo-text">阿噗影视</span>
      </a>
      <nav class="hbo-links" aria-label="主导航">${links}</nav>
      <div class="hbo-nav-right">
        <a class="hbo-nfx-short" href="${u('/netflix/')}">N 周榜</a>
        <button class="hbo-icon-btn" type="button" data-action="search-open" aria-label="搜索" title="搜索">${icon('search', 21)}</button>
        <button class="hbo-avatar-btn" type="button" data-action="account-toggle" aria-label="账号与菜单" aria-expanded="false" title="账号与菜单">${avatarHTML('hbo-avatar')}</button>
      </div>
    </div>
  </header>
  <div class="hbo-account" id="hboAccount" hidden aria-label="账号菜单">
    <div class="hbo-account-inner">${sidebarInner(sidebarActive)}</div>
  </div>`
}

export function mobileTop() {
  return `<header class="topbar">
    <button class="tb-btn" type="button" data-action="drawer" aria-label="打开菜单">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h10"/></svg>
    </button>
    <a class="brand" href="${u('/')}">
      <span class="brand-mark">
        <svg viewBox="0 0 32 32" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"><rect x="4" y="10" width="24" height="17" rx="5"/><path d="M10 5.5 16 10l6-4.5"/><path d="M14.5 16.5 20 19.5l-5.5 3z" fill="currentColor" stroke="none"/></svg>
      </span>
      <span class="brand-text">阿噗影视</span>
    </a>
    <span class="tb-right">
      <button class="tb-btn tb-theme" type="button" data-theme-cycle aria-label="切换主题" title="切换主题">
        <span class="tt-dark">${icon('moon', 18)}</span>
        <span class="tt-light">${icon('sun', 18)}</span>
      </button>
      <button class="tb-btn tb-settings" type="button" data-action="settings" aria-label="设置" title="设置">${icon('settings', 18)}</button>
    </span>
  </header>`
}

export function pageHead({ title, subtitle = '', nav = null, back = null, big = false }) {
  return `<header class="page-head${big ? ' big' : ''}">
    <div class="ph-left">
      ${
        back
          ? `<a class="ph-back" href="${back}" aria-label="返回">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M11 6l-6 6 6 6"/></svg>
            </a>`
          : ''
      }
    </div>
    <h1 class="ph-title">${esc(title)}${subtitle ? '<span class="ph-subtitle">' + esc(subtitle) + '</span>' : ''}</h1>
    <div class="ph-right">
      <button class="ph-menu ph-theme" type="button" data-theme-cycle aria-label="切换主题" title="切换主题">
        <span class="tt-dark">${icon('moon', 18)}</span>
        <span class="tt-light">${icon('sun', 18)}</span>
      </button>
      <button class="ph-menu ph-settings" type="button" data-action="settings" aria-label="设置" title="设置">${icon('settings', 18)}</button>
      <button class="ph-menu" type="button" data-action="drawer" aria-label="打开菜单">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
      </button>
      ${nav === null ? '' : navPill(nav)}
    </div>
  </header>`
}

export function shell({ body, active = 'home', sidebarActive = 'history', head = '', top = true, tabActive = 'home', hbo = false }) {
  return `
  ${hbo ? hboTopbar({ active, sidebarActive }) : top ? mobileTop() : ''}
  ${hbo ? '' : `<aside class="sidebar" id="sidebar" aria-label="侧栏">${sidebarInner(sidebarActive)}</aside>`}
  <a href="${u('/library/sessions/')}" hidden aria-hidden="true">会话记录</a>
  <div class="scrim" data-action="drawer-close"></div>
  <aside class="drawer" id="drawer" aria-label="菜单" aria-hidden="true" data-active="${sidebarActive}"></aside>
  ${head}
  <main class="main">${body}</main>
  ${tabbar(tabActive)}
  ${hbo ? '' : navPill(active)}
  <div class="modal-wrap" id="modalWrap" aria-hidden="true">
    <div class="modal" role="dialog" aria-modal="true" aria-label="登录">
      <button class="modal-x" type="button" data-action="modal-close" aria-label="关闭">${icon('close', 18)}</button>
      <div class="modal-mark">${icon('tv', 26)}</div>
      <h2>登录阿噗影视</h2>
      <p>登录后可跨设备同步观看记录与断点进度</p>
      <div class="modal-tabs" role="tablist" aria-label="账号操作">
        <button type="button" class="modal-tab on" data-auth-mode="login" role="tab" aria-selected="true">登录</button>
        <button type="button" class="modal-tab" data-auth-mode="register" role="tab" aria-selected="false">注册</button>
      </div>
      <label class="modal-field"><span>账号</span><input id="authUsername" type="text" placeholder="3-24 位账号" maxlength="24" autocomplete="username" data-focus /></label>
      <label class="modal-field"><span>密码</span><input id="authPassword" type="password" placeholder="至少 8 位" maxlength="128" autocomplete="current-password" /></label>
      <label class="modal-field" id="authConfirmField" hidden><span>确认</span><input id="authConfirm" type="password" placeholder="再次输入密码" maxlength="128" autocomplete="new-password" /></label>
      <p class="modal-error" id="authError" role="alert"></p>
      <button class="modal-submit" type="button" data-action="auth-submit" id="authSubmit">登录</button>
      <p class="modal-hint">账号支持中文、字母、数字、下划线和短横线</p>
    </div>
  </div>
  ${hbo ? `<div class="notice-banner" id="noticeBanner" hidden aria-hidden="true">
    <span>片库持续更新，登录后可跨设备同步观看记录。</span>
    <button class="notice-banner-x" type="button" data-action="notice-close" aria-label="关闭公告">×</button>
  </div>` : ''}
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  `
}

/* ---------- shared bits ---------- */

// Drawn fallback artwork (used only when a show has no real poster).
export function posterSVG(show, w = 300, h = 450, thumb = false) {
  const label = esc(String(show?.title || '阿噗影视').slice(0, 6))
  const font = Math.max(18, Math.round(Math.min(w, h) * 0.12))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="100%" height="100%" fill="#202028"/>
<rect x="${w * 0.08}" y="${h * 0.1}" width="${w * 0.84}" height="${h * 0.8}" rx="8" fill="#16161C"/>
<text x="50%" y="52%" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="${font}" font-weight="600" fill="rgba(255,255,255,.45)">${label}</text>
</svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

// 站内相对图片路径（如 /api/img/tmdb/...）按当前片源服务地址解析；线上同源。
export function resolveImageUrl(raw) {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  if (/^https?:\/\//i.test(value) || /^data:image\//i.test(value)) return value
  if (value.startsWith('/')) return PROXY ? String(PROXY).replace(/\/+$/, '') + value : value
  return ''
}

// Real cover from the catalogue when available (HD first); otherwise the drawn placeholder.
export function posterSrc(show, w = 300, h = 450, thumb = false) {
  return resolveImageUrl(show?.poster_hd || show?.poster) || posterSVG(show, w, h, thumb)
}

const NETFLIX_REGION_NAMES = { HK: '香港', TW: '台湾', SG: '新加坡', KR: '韩国', US: '美国' }
const NETFLIX_REGION_ORDER = ['HK', 'TW', 'SG', 'KR', 'US']

// 海报右上角小红 N 标；Netflix 自制显示「N 自制」。未上架/未匹配的片一律不显示。
export function netflixBadgeHTML(source) {
  const nf = source?.netflix && typeof source.netflix === 'object' ? source.netflix : source
  const regions = Array.isArray(nf?.regions) ? nf.regions : []
  const original = nf?.original === true || nf?.original === 1
  if (!regions.length && !original) return ''
  if (original) return `<span class="nf-badge nf-badge-original" aria-label="Netflix 自制" title="Netflix 自制">N 自制</span>`
  return `<span class="nf-badge" aria-label="Netflix 上架" title="Netflix 上架">N</span>`
}

// 详情页一行：Netflix：香港 · 台湾 …（固定顺序、只列有的）+ 底部小字来源。
export function netflixDetailHTML(source) {
  const nf = source?.netflix && typeof source.netflix === 'object' ? source.netflix : source
  const input = Array.isArray(nf?.regions) ? nf.regions : []
  const regions = NETFLIX_REGION_ORDER.filter((code) => input.includes(code))
  const original = nf?.original === true || nf?.original === 1
  if (!regions.length && !original) return ''
  const text = regions.length ? `Netflix：${regions.map((c) => NETFLIX_REGION_NAMES[c]).join(' · ')}` : 'Netflix：自制'
  return `<div class="nfx-detail-info"><p class="nfx-detail-line">${esc(text)}</p>${original && regions.length ? '<p class="nfx-detail-original">N 自制</p>' : ''}<p class="nfx-source-note">上架信息来自 JustWatch</p></div>`
}

export function posterArt(show, cls = '') {
  const thumb = cls === 'thumb'
  const w = thumb ? 160 : 640
  const h = thumb ? 90 : 360
  const fb = posterSVG(show, w, h, true)
  const raw = thumb
    ? (show?.backdrop_hd || show?.backdrop || show?.poster_hd || show?.poster)
    : (show?.poster_hd || show?.poster || show?.backdrop_hd || show?.backdrop)
  const src = esc(resolveImageUrl(raw) || fb)
  const orientation = thumb ? (show?.backdrop_hd || show?.backdrop ? ' is-backdrop' : ' is-poster') : ''
  return `<img class="poster ${cls}${orientation}" src="${src}" data-fb="${encodeURIComponent(fb)}"
    onerror="this.onerror=null;this.src=decodeURIComponent(this.dataset.fb)" alt=""
    referrerpolicy="no-referrer"
    width="${w}" height="${h}" loading="lazy" decoding="async" />`
}

const shortBadge = (b) => b.replace(/更新至第(\d+)集/, '更新至$1集')

export function posterCard(show) {
  const fresh = /新片|首播|最新上线|新剧/.test(String(show.badge || show.remarks || ''))
  const meta = cardMeta(show)
  const poster = posterSrc(show, 270, 405, false)
  const fb = posterSVG(show, 270, 405)
  const realPoster = !/^data:/i.test(String(poster))
  const blur = realPoster ? `<span class="p-blur" style="background-image:url('${esc(poster)}')" aria-hidden="true"></span>` : ''
  return `<article class="pcard">
    <a class="pcard-link" href="${u('/player/')}?id=${encodeURIComponent(show.id)}">
      <span class="p-media">${blur}<img class="poster" src="${esc(poster)}" data-fb="${encodeURIComponent(fb)}"
        onload="if(this.naturalHeight*5<this.naturalWidth*6)this.closest('.p-media')?.classList.add('is-wide')"
        onerror="this.onerror=null;this.closest('.p-media')?.classList.remove('is-wide');this.src=decodeURIComponent(this.dataset.fb)" alt="${esc(show.title)}海报"
        width="270" height="405" loading="lazy" decoding="async" referrerpolicy="no-referrer" />${netflixBadgeHTML(show)}</span>
      ${fresh ? '<span class="p-new">新</span>' : ''}
      <span class="p-info">
        <h3 class="p-title" title="${esc(show.title)}">${esc(show.title)}</h3>
        <p class="p-meta">${esc(meta)}</p>
      </span>
    </a>
  </article>`
}

export function compactCard(show) {
  return `<article class="ccard">
    ${posterArt(show, 'thumb')}
    <span class="ctxt">
      <h4>${esc(show.title)}</h4>
      <p>${esc(show.badge)}</p>
    </span>
    <a class="ccard-hit" href="${u('/player/')}?id=${encodeURIComponent(show.id)}&v=live" aria-label="${esc(show.title)}"></a>
  </article>`
}

/* ---------- behaviour ---------- */

export function showToast(msg) {
  const el = document.getElementById('toast')
  if (!el) return
  el.textContent = msg
  el.classList.add('on')
  clearTimeout(showToast._t)
  showToast._t = setTimeout(() => el.classList.remove('on'), 3000)
}

export function openModal() {
  const w = document.getElementById('modalWrap')
  if (!w) return
  setAuthMode(w.dataset.authMode || 'login')
  setAuthError('')
  w.classList.add('on')
  w.setAttribute('aria-hidden', 'false')
  setTimeout(() => w.querySelector('[data-focus]')?.focus(), 60)
}

export function closeModal() {
  const w = document.getElementById('modalWrap')
  if (!w) return
  w.classList.remove('on')
  w.setAttribute('aria-hidden', 'true')
  const password = document.getElementById('authPassword')
  const confirm = document.getElementById('authConfirm')
  if (password) password.value = ''
  if (confirm) confirm.value = ''
  setAuthError('')
}

function setAuthError(message) {
  const el = document.getElementById('authError')
  if (el) el.textContent = message || ''
}

function setAuthMode(mode = 'login') {
  const w = document.getElementById('modalWrap')
  if (!w) return
  const next = mode === 'register' ? 'register' : 'login'
  w.dataset.authMode = next
  w.querySelectorAll('[data-auth-mode]').forEach((button) => {
    const active = button.dataset.authMode === next
    button.classList.toggle('on', active)
    button.setAttribute('aria-selected', String(active))
  })
  const confirmField = document.getElementById('authConfirmField')
  const password = document.getElementById('authPassword')
  const submit = document.getElementById('authSubmit')
  if (confirmField) confirmField.hidden = next !== 'register'
  if (password) password.autocomplete = next === 'register' ? 'new-password' : 'current-password'
  if (submit) submit.textContent = next === 'register' ? '创建账号' : '登录'
  setAuthError('')
}

async function submitAuth() {
  const w = document.getElementById('modalWrap')
  if (!w) return
  const mode = w.dataset.authMode === 'register' ? 'register' : 'login'
  const username = document.getElementById('authUsername')?.value.trim() || ''
  const password = document.getElementById('authPassword')?.value || ''
  const confirm = document.getElementById('authConfirm')?.value || ''
  const submit = document.getElementById('authSubmit')
  if (!username) return setAuthError('请输入账号')
  if (password.length < 8) return setAuthError('密码至少 8 位')
  if (mode === 'register' && password !== confirm) return setAuthError('两次输入的密码不一致')
  if (submit) {
    submit.disabled = true
    submit.textContent = mode === 'register' ? '创建中…' : '登录中…'
  }
  setAuthError('')
  try {
    const user = mode === 'register' ? await registerAccount(username, password) : await loginAccount(username, password)
    closeModal()
    refreshAccountUI()
    showToast(mode === 'register' ? `账号 ${user.username} 已创建，进度同步已开启` : `欢迎回来，${user.username}`)
  } catch (error) {
    setAuthError(error.message || '操作失败，请稍后再试')
  } finally {
    if (submit) {
      submit.disabled = false
      submit.textContent = mode === 'register' ? '创建账号' : '登录'
    }
  }
}

export async function refreshAccountUI() {
  const user = getCachedUser()
  refreshAvatarUI()
  document.querySelectorAll('.sb-name').forEach((el) => {
    el.textContent = user ? user.username : '游客账号'
  })
  document.querySelectorAll('.sb-sub').forEach((el) => {
    el.textContent = user ? '已登录 · 观看记录跨设备同步' : '本设备使用中 · 游客账号'
  })
  /* 成长卡片以前是写死的「游客账号」，登录后侧栏上下一半写用户名一半写游客，
     看着像账号状态坏了。名字统一走同一个来源。 */
  document.querySelectorAll('.acct-name').forEach((el) => {
    el.textContent = user ? user.username : '游客账号'
  })
  document.querySelectorAll('.sb-warning span:last-child').forEach((el) => {
    el.textContent = user
      ? '观看记录和断点进度已绑定到账号，换设备登录即可继续观看。'
      : '游客数据会因为浏览器和域名变更造成丢失，请及时注册账号。'
  })
  document.querySelectorAll('.btn-login').forEach((button) => {
    button.dataset.action = user ? 'logout' : 'login'
    button.innerHTML = `${icon('login', 16)}<span>${user ? '退出登录' : '登录账号'}</span>`
  })
  let historyCount = 0
  try {
    historyCount = JSON.parse(localStorage.getItem('kj-history') || '[]').length
  } catch {}
  if (user) {
    const items = await fetchUserProgress('', 200).catch(() => null)
    if (items) historyCount = items.length
  }
  document.querySelectorAll('[data-seg="history"] span').forEach((element) => {
    element.textContent = `历史 ${historyCount}`
  })
}

function setDrawer(open) {
  document.body.classList.toggle('drawer-open', open)
  const d = document.getElementById('drawer')
  if (d) {
    if (open && !d.childElementCount) d.innerHTML = sidebarInner(d.dataset.active || 'history')
    d.setAttribute('aria-hidden', String(!open))
  }
}

function setHboAccount(open) {
  const box = document.getElementById('hboAccount')
  const btn = document.querySelector('[data-action="account-toggle"]')
  if (!box) return
  box.hidden = !open
  box.classList.toggle('on', open)
  if (btn) btn.setAttribute('aria-expanded', String(open))
}

function setSearchLayer(open) {
  const layer = document.getElementById('searchLayer')
  if (!layer) {
    if (open) location.href = u('/') + '?search=1'
    return false
  }
  layer.classList.toggle('on', open)
  layer.setAttribute('aria-hidden', String(!open))
  if (open) {
    setTimeout(() => document.getElementById('q')?.focus(), 40)
  }
  return true
}

async function handleShellAction(el) {
  const a = el.dataset.action
  // App 内「我的下载 / 设置 / 我的」交给原生注入层处理，网页不覆盖原生页面。
  if (isNativeHost() && (a === 'open-downloads' || a === 'open-mine' || a === 'settings')) return
  if (a === 'drawer') return setDrawer(true)
  if (a === 'drawer-close') return setDrawer(false)
  if (a === 'account-toggle') {
    const box = document.getElementById('hboAccount')
    return setHboAccount(!!(box && box.hidden))
  }
  if (a === 'search-open') {
    const layer = document.getElementById('searchLayer')
    return layer ? setSearchLayer(!layer.classList.contains('on')) : (location.href = u('/') + '?search=1')
  }
  if (a === 'search-close') return setSearchLayer(false)
  if (a === 'share') {
    if (navigator.clipboard) navigator.clipboard.writeText(location.origin).catch(() => {})
    return showToast('链接已复制，去分享给朋友吧')
  }
  if (a === 'qr') {
    document.getElementById('qrModal')?.classList.add('on')
    return showToast('扫一扫：请用手机相机对准二维码')
  }
  if (a === 'notice' || a === 'notice-close') return setNoticeBanner(a === 'notice')
  if (a === 'open-netflix') {
    setHboAccount(false)
    location.href = u('/netflix/')
    return
  }
  if (a === 'open-downloads') {
    setHboAccount(false)
    location.href = u('/mine/') + '#downloads'
    return
  }
  if (a === 'open-mine') {
    setHboAccount(false)
    location.href = u('/mine/')
    return
  }
  if (a === 'settings') {
    setHboAccount(false)
    // 懒加载：设置面板本身又要用 shell 的弹窗/主题函数，静态互相 import 会成环
    return import('./settings-panel.js').then((m) => m.toggleSettings()).catch(() => showToast('设置面板加载失败'))
  }
  if (a === 'login') { setHboAccount(false); return openModal() }
  if (a === 'logout') {
    await logoutAccount()
    refreshAccountUI()
    return showToast('已退出登录')
  }
  if (a === 'modal-close') return closeModal()
  if (a === 'auth-submit') await submitAuth()
}

function setNoticeBanner(open) {
  const banner = document.getElementById('noticeBanner')
  if (banner) {
    banner.hidden = !open
    banner.classList.toggle('on', open)
    banner.setAttribute('aria-hidden', String(!open))
  } else if (open) showToast('暂无新公告')
  if (!open) {
    try { localStorage.setItem('kj-notice-seen', '1') } catch {}
  }
}

function bindThemeAndKeys() {
  document.addEventListener('click', (e) => {
    const pick = e.target.closest('[data-theme-set]')
    if (pick) return applyTheme(pick.dataset.themeSet, { toast: true })
    const cycle = e.target.closest('[data-theme-cycle]')
    if (cycle) {
      const cur = document.documentElement.dataset.themeMode || 'dark'
      applyTheme(THEME_MODES[(THEME_MODES.indexOf(cur) + 1) % THEME_MODES.length], { toast: true })
    }
    const tab = e.target.closest('[data-auth-mode]')
    if (tab) setAuthMode(tab.dataset.authMode)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('#modalWrap') && e.target.matches('input')) {
      e.preventDefault()
      void submitAuth()
      return
    }
    if (e.key === 'Escape') {
      closeModal()
      setNoticeBanner(false)
      setDrawer(false)
      setHboAccount(false)
      setSearchLayer(false)
    }
  })
  document.addEventListener('click', (e) => {
    if (e.target.closest('.hbo-account, [data-action="account-toggle"]')) return
    setHboAccount(false)
  })
}

function bindNavScroll() {
  const mainScroller = document.querySelector('.main')
  const syncNavScroll = () => {
    const nav = document.querySelector('.hbo-nav')
    if (nav) nav.classList.toggle('scrolled', (mainScroller?.scrollTop || 0) > 24)
  }
  mainScroller?.addEventListener('scroll', syncNavScroll, { passive: true })
  window.addEventListener('scroll', syncNavScroll, { passive: true })
  syncNavScroll()
}

export function bindShell() {
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]')
    if (el) void handleShellAction(el)
  })
  bindThemeAndKeys()
  bindNavScroll()
  document.addEventListener('kj-auth-changed', refreshAccountUI)
  refreshAccountUI()
  const w = document.getElementById('modalWrap')
  w?.addEventListener('click', (e) => {
    if (e.target === w) closeModal()
  })
}

const THEME_MODES = ['dark', 'light', 'auto']
const THEME_LABEL = { dark: '深色主题', light: '白色主题', auto: '跟随系统' }

function prefersLight() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches
}

function resolveThemeMode(mode) {
  return mode === 'auto' ? (prefersLight() ? 'light' : 'dark') : mode
}

export function themeMode() {
  try {
    const saved = localStorage.getItem('kj-theme-mode')
    if (THEME_MODES.includes(saved)) return saved
    const legacy = localStorage.getItem('kj-theme')
    if (legacy === 'light' || legacy === 'dark') return legacy
  } catch {}
  return 'dark'
}

export function applyTheme(mode = 'dark', { persist = true, toast = false } = {}) {
  const html = document.documentElement
  const safeMode = THEME_MODES.includes(mode) ? mode : 'dark'
  const resolved = resolveThemeMode(safeMode)
  html.dataset.theme = resolved
  html.dataset.themeMode = safeMode
  if (persist) {
    try {
      localStorage.setItem('kj-theme-mode', safeMode)
      localStorage.setItem('kj-theme', resolved)
    } catch {}
  }
  document.querySelectorAll('[data-theme-set]').forEach((btn) => {
    const on = btn.dataset.themeSet === safeMode
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-pressed', String(on))
  })
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', resolved === 'light' ? '#F5F5F7' : '#0B0B0F')
  if (toast) showToast(`已切换到${THEME_LABEL[safeMode]}`)
  return resolved
}

export function initTheme() {
  let param = ''
  try {
    param = new URLSearchParams(location.search).get('theme') || ''
  } catch {}
  const mode = THEME_MODES.includes(param) ? param : themeMode()
  applyTheme(mode, { persist: THEME_MODES.includes(param) })
  if (typeof matchMedia === 'function') {
    const mq = matchMedia('(prefers-color-scheme: light)')
    const onChange = () => {
      if (document.documentElement.dataset.themeMode === 'auto') applyTheme('auto', { persist: false })
    }
    if (mq.addEventListener) mq.addEventListener('change', onChange)
    else if (mq.addListener) mq.addListener(onChange)
  }
}
