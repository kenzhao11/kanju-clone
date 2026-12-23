// 离线播放入口桥：只给「我的下载」打开的全屏播放页提供本地 blob 源。
// 不修改 player.js 的播放 / 选线 / 进度逻辑；只拦截本页的片源接口。
import { getSaved } from './download-store.js'

const params = new URLSearchParams(location.search)
const localMode = params.get('local') === '1'

if (localMode) {
  const fileName = params.get('file') || ''
  const title = params.get('title') || '本地影片'
  const label = params.get('label') || '正片'
  const poster = params.get('poster') || ''
  const epIdx = Number(params.get('ep') || 0)
  const showId = params.get('id') || `local:${fileName}`

  let blobUrl = ''
  let blobPromise = null

  const json = (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
  const abortError = () => new DOMException('Aborted', 'AbortError')

  async function findLocalFile(dir, name, depth = 0) {
    if (!dir?.entries) return null
    for await (const [entryName, handle] of dir.entries()) {
      if (handle.kind === 'file' && entryName === name) return handle.getFile()
      if (handle.kind === 'directory' && depth < 2) {
        const found = await findLocalFile(handle, name, depth + 1)
        if (found) return found
      }
    }
    return null
  }

  async function getBlobUrl() {
    if (blobUrl) return blobUrl
    if (!blobPromise) {
      blobPromise = (async () => {
        const dir = await getSaved('directory')
        if (!dir) throw new Error('download_dir_unavailable')
        const file = await findLocalFile(dir, fileName)
        if (!file) throw new Error('local_file_not_found')
        blobUrl = URL.createObjectURL(file)
        return blobUrl
      })()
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
    const guard = window.__hboDetailGuard
    if (!guard || !guard.enabled || guard.allow) return Promise.resolve()
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError())
      const onAbort = () => {
        clearInterval(timer)
        reject(abortError())
      }
      const timer = setInterval(() => {
        if (!guard.allow) return
        clearInterval(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, 30)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  async function localPlayResponse(signal) {
    await waitForGuard(signal)
    try {
      const url = await getBlobUrl()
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
    if (event.target instanceof HTMLImageElement && event.target.closest('.ep-thumb')) event.target.remove()
  }, true)

  const nativeFetch = window.fetch.bind(window)
  window.fetch = function (input, init) {
    const raw = typeof input === 'string' ? input : (input?.url || '')
    let path = ''
    try { path = new URL(raw, location.href).pathname } catch {}
    const method = String(init?.method || input?.method || 'GET').toUpperCase()

    if (path === '/api/health') return Promise.resolve(json({ ok: true }))
    if (path === '/api/show' && method === 'GET') return Promise.resolve(json(showPayload()))
    if (path === '/api/play' && method === 'GET') return localPlayResponse(init?.signal || input?.signal)
    if (path === '/api/lines') return Promise.resolve(json({ options: [] }))
    if (path === '/api/danmaku') return Promise.resolve(json({ items: [] }))
    if (path === '/api/playback-result') return Promise.resolve(json({ ok: true }))
    if (path === '/api/auth/me') return Promise.resolve(json({ error: 'offline' }, 401))
    if (path === '/api/user/progress' || path === '/api/user/progress/bulk') return Promise.resolve(json({ error: 'offline' }, 401))
    return nativeFetch(input, init)
  }
}
