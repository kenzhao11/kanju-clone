import '../styles.css'
import '../tokens.css'
import '../styles-premium.css'
import { icon } from '../icons.js'
import { shell, bindShell, initTheme, avatarHTML, posterCard, showToast } from '../shell.js'
import { u } from '../base.js'
import { shows, loadCatalogFallback } from '../data.js'
import { readWatchHistory } from '../watch-history.js'
import { getCachedUser } from '../auth.js'

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

const user = getCachedUser()
const body = `<section class="page-body"><div class="hbo-page mine-page">
  <header class="mine-account">
    ${avatarHTML('mine-avatar')}
    <div class="mine-account-id">
      <p class="mine-name acct-name">${user ? esc(user.username) : '游客账号'}</p>
      <p class="mine-sub">${user ? '已登录 · 观看记录跨设备同步' : '本机使用中 · 登录后可跨设备同步'}</p>
    </div>
    <button class="mine-account-btn" type="button" data-action="${user ? 'logout' : 'login'}">${user ? '退出登录' : '登录账号'}</button>
  </header>

  <section class="mine-section" id="downloads" aria-label="我的下载">
    <div class="mine-section-head">
      <h2>我的下载</h2>
      <button class="mine-action" type="button" id="openDlDir">${icon('download', 16)}打开本地目录</button>
    </div>
    <div class="mine-download-list" id="downloadList">
      <p class="mine-empty">浏览器下载保存在你选择的本地目录，点「打开本地目录」即可查看并离线播放。</p>
    </div>
  </section>

  <section class="mine-section" aria-label="观看历史">
    <div class="mine-section-head">
      <h2>观看历史</h2>
      <a class="mine-action" href="${u('/library/history/')}">全部历史 ${icon('chevronRight', 14)}</a>
    </div>
    <div class="rail-track mine-history-strip" id="mineHistory"></div>
  </section>

  <section class="mine-section mine-links" aria-label="更多">
    <button class="mine-row" type="button" data-action="share">${icon('share', 18)}<span>分享</span>${icon('chevronRight', 16)}</button>
    <button class="mine-row" type="button" data-action="settings">${icon('settings', 18)}<span>设置</span>${icon('chevronRight', 16)}</button>
  </section>

  <div class="mine-player" id="minePlayer" hidden></div>
</div></section>`

initTheme()
document.body.classList.add('hbo-subpage', 'hbo-mine')
document.getElementById('app').innerHTML = shell({
  body,
  active: '',
  tabActive: '我的',
  hbo: true,
})
bindShell()

async function renderHistory() {
  const box = document.getElementById('mineHistory')
  if (!box) return
  const ids = readWatchHistory()
  if (!ids.length) {
    box.innerHTML = '<p class="mine-empty mine-empty-inline">还没有观看记录</p>'
    return
  }
  await loadCatalogFallback().catch(() => null)
  const map = new Map(shows.map((item) => [item.id, item]))
  const items = ids.map((id) => map.get(id)).filter(Boolean).slice(0, 12)
  box.innerHTML = items.length ? items.map((item) => posterCard(item)).join('') : '<p class="mine-empty mine-empty-inline">还没有观看记录</p>'
}

async function collectVideoFiles(dirHandle, depth = 0) {
  const out = []
  if (!dirHandle?.entries) return out
  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind === 'file' && /\.(mp4|m4v|webm|mkv|ts|mov)$/i.test(name)) out.push({ name, handle })
    else if (handle.kind === 'directory' && depth < 2) out.push(...await collectVideoFiles(handle, depth + 1))
    if (out.length >= 50) break
  }
  return out
}

function playLocalFile(file) {
  const box = document.getElementById('minePlayer')
  if (!box) return
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.controls = true
  video.autoplay = true
  video.src = url
  box.innerHTML = ''
  box.appendChild(video)
  box.hidden = false
  box.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

function renderDownloadFiles(files) {
  const list = document.getElementById('downloadList')
  if (!list) return
  if (!files.length) {
    list.innerHTML = '<p class="mine-empty">这个目录里还没有已下载影片。</p>'
    return
  }
  list.innerHTML = files
    .map((item, index) => `<button class="mine-download-item" type="button" data-dl-index="${index}">${icon('play', 16)}<span>${esc(item.name)}</span></button>`)
    .join('')
  list.onclick = async (event) => {
    const btn = event.target.closest('[data-dl-index]')
    if (!btn) return
    const picked = files[Number(btn.dataset.dlIndex)]
    if (!picked) return
    playLocalFile(await picked.handle.getFile())
  }
}

async function openLocalDownloads() {
  if (typeof window.showDirectoryPicker !== 'function') {
    showToast('当前浏览器不支持打开本地目录，请在 Chrome 桌面端使用')
    return
  }
  try {
    const dir = await window.showDirectoryPicker({ mode: 'read' })
    renderDownloadFiles(await collectVideoFiles(dir))
  } catch (error) {
    if (error?.name !== 'AbortError') showToast('无法读取该目录')
  }
}

document.getElementById('openDlDir')?.addEventListener('click', openLocalDownloads)
document.addEventListener('kj-auth-changed', () => {
  const user = getCachedUser()
  const btn = document.querySelector('.mine-account-btn')
  if (btn) {
    btn.dataset.action = user ? 'logout' : 'login'
    btn.textContent = user ? '退出登录' : '登录账号'
  }
  void renderHistory()
})
void renderHistory()
