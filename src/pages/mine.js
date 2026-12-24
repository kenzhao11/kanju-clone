import '../styles.css'
import '../tokens.css'
import '../styles-premium.css'
import { icon } from '../icons.js'
import { shell, bindShell, initTheme, avatarHTML, posterCard, showToast, refreshAvatarUI } from '../shell.js'
import { u } from '../base.js'
import { shows, loadCatalogFallback } from '../data.js'
import { readWatchHistory } from '../watch-history.js'
import { getCachedUser } from '../auth.js'
import {
  EpisodeDownloadQueue, createDirectorySinkFactory, downloadEpisode,
  pickDownloadDirectory, createSegmentLimiter,
} from '../episode-download.js'
import { resolvePlay } from '../runtime.js'
import { getSaved, setSaved, listDownloadRecords, upsertDownloadRecord, removeDownloadRecord } from '../download-store.js'
import { deleteDownloadItem, findVideoFilesByName } from '../download-delete.js'

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

const user = getCachedUser()
const body = `<section class="page-body"><div class="hbo-page mine-page">
  <header class="mine-account">
    <div class="mine-avatar-wrap">
      ${avatarHTML('mine-avatar')}
      <button class="mine-avatar-edit" type="button" id="mineAvatarEdit">换头像</button>
    </div>
    <div class="mine-account-id">
      <p class="mine-name acct-name">${user ? esc(user.username) : '游客账号'}</p>
      <p class="mine-sub">${user ? '已登录 · 观看记录跨设备同步' : '本机使用中 · 登录后可跨设备同步'}</p>
    </div>
    <button class="mine-account-btn" type="button" data-action="${user ? 'logout' : 'login'}">${user ? '退出登录' : '登录账号'}</button>
  </header>

  <section class="mine-section" id="downloads" aria-label="我的下载">
    <div class="mine-section-head">
      <h2>我的下载</h2>
      <button class="mine-action" type="button" id="openDlDir">${icon('download', 16)}<span id="openDlDirLabel">选择下载目录</span></button>
    </div>
    <div class="mine-download-list" id="downloadList">
      <p class="mine-empty">正在读取已下载影片…</p>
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

let downloadDir = null
let localFiles = []
let downloadRecords = []
let dlQueue = null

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
    if (handle.kind === 'file' && /\.(mp4|m4v|webm|mkv|ts|mov)$/i.test(name)) {
      let size = 0
      try { size = (await handle.getFile()).size } catch {}
      out.push({ name, handle, parent: dirHandle, size })
    } else if (handle.kind === 'directory' && depth < 2) {
      out.push(...await collectVideoFiles(handle, depth + 1))
    }
    if (out.length >= 50) break
  }
  return out
}

function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} GB`
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return n > 0 ? `${n} B` : ''
}

function thumbHTML(item) {
  const initial = [...String(item.title || '影').trim()][0] || '影'
  const img = item.poster
    ? `<img src="${esc(item.poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
    : ''
  return `<span class="mine-dl-thumb" aria-hidden="true"><span class="mine-dl-ph">${esc(initial)}</span>${img}</span>`
}

function localPlayerUrl(item) {
  const params = new URLSearchParams({
    id: item.showId || `local:${item.fileName}`,
    ep: String(Number(item.epIdx) || 0),
    local: '1',
    file: item.fileName,
    title: item.title,
    label: item.episode,
  })
  if (item.poster) params.set('poster', item.poster)
  return u(`player/?${params.toString()}`)
}

async function openLocalPlayer(item) {
  if (!item.handle) return
  if (item.handle.queryPermission) {
    let permission = await item.handle.queryPermission({ mode: 'read' }).catch(() => 'denied')
    if (permission !== 'granted' && item.handle.requestPermission) {
      permission = await item.handle.requestPermission({ mode: 'read' }).catch(() => 'denied')
    }
    if (permission !== 'granted') {
      showToast('需要允许读取下载目录才能离线播放')
      renderDownloads(true)
      return
    }
  }
  location.href = localPlayerUrl(item)
}

function downloadItems() {
  const fileCounts = new Map()
  for (const file of localFiles) fileCounts.set(file.name, (fileCounts.get(file.name) || 0) + 1)
  const recordCounts = new Map()
  for (const record of downloadRecords) {
    if (!record.fileName) continue
    recordCounts.set(record.fileName, (recordCounts.get(record.fileName) || 0) + 1)
  }
  const usedRecordKeys = new Set()
  const items = localFiles.map((file, fileIndex) => {
    // 只按下载完成时保存的精确文件名关联；同剧多集不能用片名模糊匹配；
    // 同名文件或同名记录超过一个时没有可靠身份依据，不做配对，避免把 A 的标题配给 B 的文件。
    const uniqueName = fileCounts.get(file.name) === 1 && recordCounts.get(file.name) === 1
    const record = uniqueName
      ? downloadRecords.find((r) => !usedRecordKeys.has(r.key) && r.fileName && r.fileName === file.name)
      : null
    if (record) usedRecordKeys.add(record.key)
    return {
      key: record?.key || `file:${fileIndex}:${file.name}`,
      showId: record?.showId || '',
      epIdx: record?.epIdx ?? 0,
      title: record?.title || file.name.replace(/\.[^.]+$/, ''),
      episode: record?.label || '正片',
      size: file.size || record?.size || 0,
      poster: record?.poster || '',
      status: 'done',
      handle: file.handle,
      parent: file.parent || null,
      fileName: file.name,
    }
  })
  const known = new Set(items.map((item) => item.key))
  for (const record of downloadRecords) {
    if (known.has(record.key)) continue
    items.push({
      ...record,
      status: record.status || 'pending',
      title: record.title || '影片',
      episode: record.label || '正片',
      size: record.size || 0,
      poster: record.poster || '',
    })
  }
  return items
}

async function ensureWritePermission() {
  if (!downloadDir) return false
  if (downloadDir.requestPermission) {
    const permission = await downloadDir.requestPermission({ mode: 'readwrite' }).catch(() => 'denied')
    return permission === 'granted'
  }
  return true
}

async function removeLocalFile(item) {
  if (!item?.handle) return { ok: true }
  try {
    if (item.parent?.removeEntry) {
      if (!(await ensureWritePermission())) return { ok: false, error: 'permission' }
      await item.parent.removeEntry(item.fileName)
      return { ok: true }
    }
    if (typeof item.handle.remove === 'function') {
      await item.handle.remove()
      return { ok: true }
    }
    return { ok: false, error: 'unsupported' }
  } catch (error) {
    if (error?.name === 'NotFoundError') return { ok: true }
    return { ok: false, error: error?.name === 'NotAllowedError' ? 'permission' : 'failed' }
  }
}

async function deleteDownload(item) {
  if (!item) return
  const title = item.title ? `《${item.title}》` : '这条下载'
  let confirmed = true
  try {
    confirmed = typeof window.confirm !== 'function' || window.confirm(`确定删除${title}吗？已下载的本地文件也会一起删除。`)
  } catch {}
  if (!confirmed) return
  const result = await deleteDownloadItem(item, {
    records: downloadRecords,
    files: localFiles,
    hasDirectory: !!downloadDir,
    ensureWritePermission,
    removeLocalFile,
    rescanFiles: async () => {
      if (!downloadDir) throw new Error('directory_unavailable')
      const matches = await findVideoFilesByName(downloadDir, item.fileName)
      try { localFiles = await collectVideoFiles(downloadDir) } catch {}
      return matches
    },
    removeRecord: async (key) => {
      try { return (await removeDownloadRecord(key)) === true } catch { return false }
    },
  })
  if (result.fileRemoved && downloadDir) {
    try { localFiles = await collectVideoFiles(downloadDir) } catch {}
  } else if (result.removedHandle) {
    localFiles = localFiles.filter((file) => file.handle !== result.removedHandle)
  }
  if (result.ok) {
    if (result.recordRemoved) downloadRecords = downloadRecords.filter((record) => record.key !== item.key)
    renderDownloads()
    showToast(result.fileRemoved ? '已删除影片和本地文件' : (result.isRecord ? '已删除下载记录' : '已删除本地文件'))
    return
  }
  if (result.rescanned) renderDownloads()
  const messages = {
    directory: '无法访问下载目录，请先点击「选择下载目录」授权后再删除',
    permission: '需要允许读写下载目录才能删除本地文件',
    ambiguous: '发现多个同名文件，无法确定要删除哪一个，请先整理下载目录后再试',
    file: result.error === 'permission' ? '需要允许读写下载目录才能删除本地文件' : '无法删除本地文件，请到下载目录手动删除',
    scan: '无法读取下载目录，未删除记录，请检查目录权限后重试',
    record: result.fileRemoved ? '本地文件已删除，但下载记录删除失败，请重试' : '删除失败，请稍后重试',
  }
  if (result.stage === 'record' && result.fileRemoved) renderDownloads()
  if (result.stage === 'permission') renderDownloads(true)
  showToast(messages[result.stage] || '删除失败，请稍后重试')
}

function renderDownloads(needsPermission = false) {
  const list = document.getElementById('downloadList')
  const btn = document.getElementById('openDlDirLabel')
  if (!list) return
  if (btn) btn.textContent = downloadDir ? '更换下载目录' : '选择下载目录'
  const items = downloadItems()
  if (!items.length) {
    list.innerHTML = `<p class="mine-empty">${downloadDir
      ? '这个目录里还没有已下载影片，在详情页点「下载」即可保存到这里。'
      : '选择一次下载目录后，已下载影片会自动显示在这里，点进去可直接离线播放。'}</p>`
    return
  }
  list.innerHTML = items.map((item, index) => {
    const sizeText = item.size ? formatSize(item.size) : ''
    const stateText = item.status === 'done' ? '' : (item.percent ? `${item.percent}%` : (item.status === 'running' ? '下载中' : item.status === 'failed' ? '下载失败' : '等待下载'))
    const detail = [item.episode, sizeText, stateText].filter(Boolean).join(' · ')
    return `<div class="mine-download-row">
    <button class="mine-download-item" type="button" data-dl-index="${index}">
      ${thumbHTML(item)}<span class="mine-download-copy"><b>${esc(item.title)}</b><small>${esc(detail)}${needsPermission ? ' · 需允许读取目录' : ''}</small></span>
    </button>
    <button class="mine-download-delete" type="button" data-dl-delete="${index}" aria-label="删除 ${esc(item.title)}" title="删除">${icon('trash', 16)}<span>删除</span></button>
  </div>`
  }).join('')
  list.onclick = async (event) => {
    const del = event.target.closest('[data-dl-delete]')
    if (del) {
      event.preventDefault()
      event.stopPropagation()
      const picked = items[Number(del.dataset.dlDelete)]
      if (picked) await deleteDownload(picked)
      return
    }
    const btn = event.target.closest('[data-dl-index]')
    if (!btn) return
    const picked = items[Number(btn.dataset.dlIndex)]
    if (!picked) return
    if (picked.handle) openLocalPlayer(picked)
    else if (picked.showId && downloadDir) resumeDownload(picked)
    else showToast('请先允许读取下载目录')
  }
}

function ensureDownloadQueue() {
  if (dlQueue) return dlQueue
  const limiter = createSegmentLimiter(8)
  dlQueue = new EpisodeDownloadQueue({
    concurrency: 2,
    resolveSource: (task) => resolvePlay(task.showId, task.epIdx, '', { quality: 1080 }).then((r) => {
      if (!r?.url || r.error) throw new Error(r?.error || '这一集暂时取不到地址')
      return { url: r.url, kind: r.kind || '', label: r.provider || '' }
    }),
    downloadOne: (task, opts) => downloadEpisode(opts.source, {
      title: task.title,
      episodeLabel: task.label,
      segmentLimiter: limiter,
      sinkFactory: createDirectorySinkFactory(downloadDir),
      signal: opts.signal,
    }),
    onChange: (tasks) => {
      for (const task of tasks) if (task.status === 'done') {
        const existing = downloadRecords.find((r) => r.key === task.key)
        void upsertDownloadRecord({
          key: task.key,
          showId: task.showId,
          epIdx: task.epIdx,
          title: task.title,
          label: task.label,
          fileName: task.fileName || task.result?.fileName || '',
          size: task.result?.size || existing?.size || 0,
          poster: task.poster || existing?.poster || '',
          status: 'done',
          percent: 100,
        })
      }
      renderDownloads()
    },
  })
  return dlQueue
}

async function resumeDownload(record) {
  if (!downloadDir?.requestPermission) {
    showToast('请先允许读写下载目录')
    return
  }
  const permission = await downloadDir.requestPermission({ mode: 'readwrite' }).catch(() => 'denied')
  if (permission !== 'granted') {
    showToast('需要允许读写下载目录才能继续下载')
    renderDownloads(true)
    return
  }
  ensureDownloadQueue().enqueue([{
    key: record.key, showId: record.showId, epIdx: Number(record.epIdx) || 0,
    title: record.title, label: record.label, poster: record.poster || '',
  }])
  showToast('已开始下载，完成后可离线播放')
}

async function restoreDownloads() {
  downloadRecords = await listDownloadRecords().catch(() => [])
  const saved = await getSaved('directory').catch(() => null)
  if (!saved) { renderDownloads(); return }
  downloadDir = saved
  const perm = await saved.queryPermission?.({ mode: 'readwrite' }).catch(() => 'denied')
  if (perm === 'granted') {
    localFiles = await collectVideoFiles(saved)
    renderDownloads()
  } else if (perm === 'prompt') {
    renderDownloads(true)
    const label = document.getElementById('openDlDirLabel')
    if (label) label.textContent = '允许读取目录'
  } else {
    downloadDir = null
    renderDownloads()
  }
}

async function openLocalDownloads() {
  try {
    if (downloadDir?.requestPermission) {
      const permission = await downloadDir.requestPermission({ mode: 'readwrite' })
      if (permission === 'granted') {
        localFiles = await collectVideoFiles(downloadDir)
        renderDownloads()
        return
      }
    }
    const dir = await pickDownloadDirectory()
    if (!dir) return
    downloadDir = dir
    await setSaved('directory', dir)
    await restoreDownloads()
  } catch (error) {
    if (error?.name !== 'AbortError') showToast('无法读取该目录')
  }
}

document.getElementById('downloadList')?.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement && event.target.closest('.mine-dl-thumb')) event.target.remove()
}, true)
document.getElementById('openDlDir')?.addEventListener('click', openLocalDownloads)
document.getElementById('mineAvatarEdit')?.addEventListener('click', () => {
  import('../settings-panel.js')
    .then((m) => m.openSettings({ section: 'account' }))
    .catch(() => showToast('设置面板加载失败'))
})
document.addEventListener('kj-auth-changed', () => {
  const user = getCachedUser()
  const btn = document.querySelector('.mine-account-btn')
  if (btn) {
    btn.dataset.action = user ? 'logout' : 'login'
    btn.textContent = user ? '退出登录' : '登录账号'
  }
  refreshAvatarUI()
  void renderHistory()
})
void renderHistory()
void restoreDownloads()
