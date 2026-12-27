/**
 * 播放页「下载本集」公共模块：播放页按钮与控制栏外放菜单共用。
 *
 * 分工：
 * - App 内（iOS iosPlayer 桥 / 安卓 WebView 注入标记）不走这里，按优先级交给原生；
 * - 普通浏览器里才真下载：浏览器直接拉 /api/play 返回的片源地址（MP4 直链、
 *   HLS 前端拉分片并转封成 MP4），视频流量不经任何服务器转发；片源不允许跨域时 MP4
 *   只备好直链等用户点（needsUserClick，绝不冒充下载完成），HLS 明确提示并换线路；
 *   AES-128 用 WebCrypto 解密、转封装失败退回 .ts；
 * - 取源只认 /api/play 解析出的真实地址，永不拿 video.currentSrc 的 blob: 地址。
 */

import { createTsToMp4TransmuxFactory } from './ts-to-mp4.js'

/** 下载选集面板只列真集数：上游目录尾巴上的「陪看」是节目附带项（可播但不是集数），
 *  出现在下载面板里会被误勾选下载，排除掉（播放页选集网格不动，那里能播）。 */
export function isDownloadableEpisode(ep) {
  return String(ep?.label || '').trim() !== '陪看'
}

/** 下载入口规划：只剩 1 个可下载条目（多为电影「正片」）时直接下这一个，
 *  不弹选集面板；多个条目（含多版本电影）保持选集面板。 */
export function planEpisodeDownload(episodes, predicate = isDownloadableEpisode) {
  const list = (Array.isArray(episodes) ? episodes : []).filter(predicate)
  return { mode: list.length === 1 ? 'direct' : 'panel', episodes: list }
}

/** 侧栏卡片里的下载按钮只在普通浏览器且播放中隐藏（让位控制栏下载）；App 壳与播放前不动。 */
export function shouldHideSideCardDownload(host, watching) {
  return host === 'browser' && !!watching
}

/** 控制栏新增的下载按钮只在普通浏览器出现，iOS / 安卓 App 壳保持改动前控制栏。 */
export function shouldShowControlBarDownload(host) {
  return host === 'browser'
}

/** 单条目直下防重决策：正在下/排队中→busy（提示并开列表），已下过→done，其余（含直链待下载）→start。 */
export function directDownloadAction(taskState) {
  if (taskState === 'running' || taskState === 'queued') return 'busy'
  if (taskState === 'done') return 'done'
  return 'start'
}

export class EpisodeDownloadError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'EpisodeDownloadError'
    this.code = code
  }
}

export function isBlobUrl(url) {
  return /^blob:/i.test(String(url || ''))
}

export function isHlsUrl(url) {
  try {
    return /\.m3u8(?:[?#]|$)/i.test(new URL(String(url)).pathname) || /\.m3u8(?:[?#]|$)/i.test(String(url || ''))
  } catch {
    return /\.m3u8(?:[?#]|$)/i.test(String(url || ''))
  }
}

export function isUsableMediaUrl(url) {
  const s = String(url || '')
  return /^https?:\/\//i.test(s) && !isBlobUrl(s)
}

/** App 环境识别：网页下载只在普通浏览器里生效。 */
export function detectDownloadHost({ win = null, userAgent = '' } = {}) {
  const w = win || (typeof window !== 'undefined' ? window : null)
  if (w?.webkit?.messageHandlers?.iosPlayer) return 'ios-app'
  if (w?.__zhuijuAndroidHost === true) return 'android-app'
  if (w?.__zhuijuAndroidNativeActions && typeof w.__zhuijuAndroidNativeActions === 'object') return 'android-app'
  const ua = String(userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : '') || '')
  // 安卓 WebView 的 UA 带独立的 wv 标记；普通安卓 Chrome 没有这个标记，不能误判成 App。
  if (/Android/i.test(ua) && /(?:^|[;\s])wv(?:[;\s)]|$)/i.test(ua)) return 'android-app'
  return 'browser'
}

export function sanitizeFileNamePart(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
}

export function episodeDownloadName({ title = '', episodeLabel = '', episodeNumber = null, ext = '.mp4' } = {}) {
  const safeTitle = sanitizeFileNamePart(title) || '影视'
  const label = episodeLabel
    ? sanitizeFileNamePart(episodeLabel)
    : episodeNumber != null && Number(episodeNumber) > 0
      ? `第${Number(episodeNumber)}集`
      : ''
  const cleanExt = /^\.[a-z0-9]+$/i.test(ext) ? ext.toLowerCase() : '.mp4'
  return `阿噗影视_${safeTitle}${label ? `_${label}` : ''}${cleanExt}`
}

const attr = (line, key) => {
  const m = new RegExp(`${key}=("[^"]*"|[^,\\s]+)`).exec(line)
  if (!m) return ''
  return m[1].startsWith('"') ? m[1].slice(1, -1) : m[1]
}

const resolveUrl = (ref, base) => {
  try {
    return new URL(ref, base).href
  } catch {
    return String(ref || '')
  }
}

export function parseHlsPlaylist(text, baseUrl = '') {
  const lines = String(text || '').split(/\r?\n/)
  const variants = []
  const segments = []
  let key = null
  let unsupported = ''
  let sequence = 0
  let pendingVariant = null
  let pendingDuration = 0
  let pendingByteRange = null
  const lastRangeEndByUrl = new Map()
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const bandwidth = Number(attr(line, 'BANDWIDTH')) || 0
      const res = /RESOLUTION=(\d+)x(\d+)/.exec(line)
      pendingVariant = {
        bandwidth,
        width: res ? Number(res[1]) : 0,
        height: res ? Number(res[2]) : 0,
        url: '',
      }
      continue
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      const method = (attr(line, 'METHOD') || '').toUpperCase()
      if (method === 'NONE') key = null
      else if (method === 'AES-128') {
        const ivRaw = attr(line, 'IV')
        key = {
          method,
          uri: resolveUrl(attr(line, 'URI'), baseUrl),
          ivHex: ivRaw ? ivRaw.replace(/^0x/i, '') : '',
        }
      } else if (method) {
        unsupported = method
      }
      continue
    }
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      sequence = Number(line.split(':')[1]) || 0
      continue
    }
    if (line.startsWith('#EXTINF:')) {
      pendingDuration = Number(line.slice(8).split(',')[0]) || 0
      continue
    }
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const body = line.slice(line.indexOf(':') + 1)
      const [lenRaw, offRaw] = body.split('@')
      pendingByteRange = { length: Number(lenRaw) || 0, offset: offRaw == null ? null : Number(offRaw) || 0 }
      continue
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      // fMP4 初始化段：必须先于它后面的分片写盘，缺了它文件播不了。
      const uri = attr(line, 'URI')
      const rangeRaw = attr(line, 'BYTERANGE')
      let byteRange = null
      if (rangeRaw) {
        const [lenRaw, offRaw] = rangeRaw.split('@')
        byteRange = { length: Number(lenRaw) || 0, offset: offRaw == null ? null : Number(offRaw) || 0 }
      }
      if (uri) {
        // 初始化段不占媒体序号：sequence 记 null 且不递增，否则后面分片的
        // AES 隐式 IV（=媒体序号）整体错位一格，解出来的全是乱码还报成功。
        const initSegment = { url: resolveUrl(uri, baseUrl), duration: 0, key, sequence: null, isInit: true }
        if (byteRange) initSegment.byteRange = byteRange
        segments.push(initSegment)
      }
      continue
    }
    if (line.startsWith('#')) continue
    const url = resolveUrl(line, baseUrl)
    if (pendingVariant) {
      pendingVariant.url = url
      variants.push(pendingVariant)
      pendingVariant = null
    } else {
      const segment = { url, duration: pendingDuration, key, sequence: sequence++ }
      if (pendingByteRange) {
        const offset = pendingByteRange.offset ?? (lastRangeEndByUrl.get(url) || 0)
        segment.byteRange = { offset, length: pendingByteRange.length }
        lastRangeEndByUrl.set(url, offset + pendingByteRange.length)
        pendingByteRange = null
      }
      segments.push(segment)
      pendingDuration = 0
    }
  }
  if (variants.length) return { type: 'master', variants, segments: [], unsupported, hasMap: false }
  return { type: 'media', variants: [], segments, unsupported, hasMap: segments.some((s) => s.isInit) }
}

export function pickHighestVariant(variants = []) {
  if (!variants.length) return null
  return [...variants].sort((a, b) =>
    (b.bandwidth || 0) - (a.bandwidth || 0)
    || (b.height || 0) - (a.height || 0)
    || (b.width || 0) - (a.width || 0),
  )[0]
}

function hexToBytes(hex) {
  const clean = String(hex || '').replace(/^0x/i, '')
  return Uint8Array.from(clean.match(/../g) || [], (h) => parseInt(h, 16))
}

export async function decryptAes128Segment(data, keyBytes, ivHexOrSequence) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt'])
  let iv
  if (typeof ivHexOrSequence === 'number') {
    iv = new Uint8Array(16)
    new DataView(iv.buffer).setUint32(12, ivHexOrSequence >>> 0, false)
  } else {
    iv = hexToBytes(ivHexOrSequence)
    if (iv.length === 0) iv = new Uint8Array(16)
    if (iv.length < 16) {
      const padded = new Uint8Array(16)
      padded.set(iv, 16 - iv.length)
      iv = padded
    }
  }
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, data)
  return new Uint8Array(plain)
}

/** 跨域/直连拉不到片源时的统一错误：浏览器 fetch 以 TypeError 拒绝，
 *  上层据此提示换线路或用 App 下载（downloadEpisode 会自动试下一条线路）。 */
export const DIRECT_DOWNLOAD_UNSUPPORTED_MESSAGE = '这条线路不支持网页下载，请换线路或用 App 下载'

export function directDownloadUnsupportedError(cause) {
  const error = new EpisodeDownloadError(DIRECT_DOWNLOAD_UNSUPPORTED_MESSAGE, 'direct-download-unsupported')
  if (cause) error.cause = cause
  return error
}

/** 造一个用户可点的直链入口：只创建、不自动点击、不挂 DOM（挂哪由上层 UI 决定）。
 *  跨域拉不到之后再自动 click 既会被浏览器拦（非用户手势），跨域资源也未必遵循
 *  download 属性只会打开播放页——点了没有、成没成都不算下载完成，必须等用户点。 */
export function createNativeDownloadLink(url, fileName, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) throw new Error('当前环境不支持浏览器原生下载')
  const a = doc.createElement('a')
  a.href = url
  a.download = fileName || ''
  a.target = '_blank'
  a.rel = 'noopener'
  a.className = 'native-direct-link'
  a.textContent = '点击直链下载'
  return a
}

/** 兼容旧注入钩子：把可点直链挂到页面上但绝不自动点击，等用户自己点。返回值不代表下载完成。 */
export async function defaultNativeDownload(url, fileName, doc = typeof document !== 'undefined' ? document : null) {
  const a = createNativeDownloadLink(url, fileName, doc)
  doc.body?.appendChild(a)
  return a
}

async function readStreamToSink(response, sink, onChunk, signal) {
  const total = Number(response.headers?.get('content-length')) || 0
  let received = 0
  const write = async (chunk) => {
    if (signal?.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
    await sink.write(chunk)
    received += chunk.length
    onChunk?.(received, total)
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value?.length) await write(value)
    }
  } else {
    const buf = new Uint8Array(await response.arrayBuffer())
    if (buf.length) await write(buf)
  }
  return { received, total }
}

function defaultSinkFactory() {
  return async (fileName, mime) => createBrowserSink(fileName, mime)
}

export function createBlobSink(mime = 'video/mp4') {
  const chunks = []
  return {
    chunks,
    async write(chunk) { chunks.push(chunk) },
    async finish() { return new Blob(chunks, { type: mime }) },
    async abort() { chunks.length = 0 },
  }
}

/** 失败/取消时释放写入器：实现 abort() 的 sink 必须被调用，否则目录句柄会留写锁、下次重试同名文件失败。 */
async function abortSink(sink) {
  try { await sink?.abort?.() } catch {}
}

async function createBrowserSink(fileName, mime) {
  // Chrome/Edge 桌面：File System Access 边下边写，不进内存。
  // 保存选择器必须在用户手势（点击「开始下载」）当下调用——批量面板在点击时
  // 已先选好目录走 createDirectorySinkFactory，这里是单集直调的兜底入口：
  // 有 FS API 就必须拿到句柄，拿不到明确失败。绝不再静默落到流式兜底：
  // 2026-12-16 Chrome 实测 SW 流式路把两个文件都中断成 0 字节、页面还报完成。
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    let handle
    try {
      handle = await window.showSaveFilePicker({ suggestedName: fileName })
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      throw new EpisodeDownloadError('拿不到保存位置的写入权限（浏览器要求在点击下载的当下授权），这集本次没有下载，请重新点下载重试。', 'save-picker-failed')
    }
    const writable = await handle.createWritable()
    return {
      _handle: handle,
      async write(c) { await writable.write(c) },
      async finish() { await writable.close(); return handle },
      async abort() { try { await writable.abort() } catch {} },
    }
  }
  // 无 File System Access 的浏览器（Firefox/Safari）：整集进内存走 Blob 下载。
  // 这条路在下载完成（finish 触发浏览器保存动作）前不算成功，上层以写入字节为准。
  const blob = createBlobSink(mime)
  return {
    _blobSink: blob,
    async write(c) { await blob.write(c) },
    async abort() { await blob.abort() },
    async finish() {
      const b = await blob.finish()
      if (typeof document !== 'undefined') {
        const a = document.createElement('a')
        a.href = URL.createObjectURL(b)
        a.download = fileName
        document.body?.appendChild(a)
        a.click()
        a.remove()
        setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
      }
      return b
    },
  }
}

let defaultTransmuxFactory = null
export function setTransmuxFactory(factory) { defaultTransmuxFactory = factory }
async function loadTransmuxFactory() {
  // 默认内置 TS→MP4 转封装（H.264/HEVC + AAC，输出 fMP4）；编码不支持时
  // 它在第一片就抛错、上层退回 .ts 原样存。注入工厂优先（测试/未来替换）。
  return defaultTransmuxFactory || createTsToMp4TransmuxFactory()
}

function concatBytes(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}

// 过期重解析并发闸：全页共享、最多 2 个解析在飞。单个下载内多分片同时过期只发一次解析请求，
// 避免「每片直接 reResolve」把解析打成几十并发、把 kanju-api 顶到 1102。
let sharedResolveLimiter = null
function getSharedResolveLimiter() {
  if (!sharedResolveLimiter) sharedResolveLimiter = createSegmentLimiter(2)
  return sharedResolveLimiter
}
function createGatedReResolve(opts) {
  if (!opts?.reResolve) return null
  const limiter = opts.resolveLimiter || getSharedResolveLimiter()
  let inflight = null
  return () => {
    if (!inflight) {
      inflight = limiter.run(() => opts.reResolve()).catch(() => null).finally(() => { inflight = null })
    }
    return inflight
  }
}
/** 注入给上层：跨集共享同一个解析闸（最多 2 并发）时用它建闸并传 resolveLimiter。 */
export function createResolveLimiter(max = 2) {
  return createSegmentLimiter(max)
}

async function fetchBytes(url, { fetchFn, signal, headers = null, expectedRange = null }) {
  // 只直连片源地址：不再尝试任何服务器转发（下载流量不经中转）。
  try {
    const res = await fetchFn(url, headers ? { signal, headers } : { signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (expectedRange) {
      // BYTERANGE 必须拿到 206 + 精确Content-Range + 精确长度；
      // 上游忽略 Range 回 200 整文件时直接判失败，不能把整文件拼进分片流。
      const { offset, length } = expectedRange
      if (res.status !== 206) throw new Error(`Range 被忽略（HTTP ${res.status}），期望字节 ${offset}-${offset + length - 1}`)
      const cr = /bytes\s+(\d+)-(\d+)\//i.exec(res.headers?.get?.('content-range') || res.headers?.get?.('Content-Range') || '')
      if (cr && (Number(cr[1]) !== offset || Number(cr[2]) !== offset + length - 1)) {
        throw new Error(`Content-Range 不符：${cr[0]}，期望 bytes ${offset}-${offset + length - 1}`)
      }
      if (bytes.length !== length) throw new Error(`BYTERANGE 长度不符：拿到 ${bytes.length} 字节，期望 ${length}`)
    }
    return bytes
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw error
    // 浏览器跨域被拒时 fetch 以 TypeError 拒绝且没有状态码——归一成明确提示，上层换线路。
    if (error?.name === 'TypeError') throw directDownloadUnsupportedError(error)
    throw error
  }
}

async function downloadFromSource(source, opts) {
  const {
    title, episodeLabel, episodeNumber, fetchFn, onProgress, signal,
    sinkFactory, transmuxFactory, concurrency = 5,
  } = opts
  const url = String(source?.url || '')
  if (!isUsableMediaUrl(url)) {
    throw new EpisodeDownloadError('还没拿到这一集的真实地址，先播放这一集再试。', 'no-source')
  }
  let sourceUrl = url
  const gatedReResolve = createGatedReResolve(opts)
  const hls = source.kind === 'hls' || isHlsUrl(url)

  if (!hls) {
    const fileName = episodeDownloadName({ title, episodeLabel, episodeNumber, ext: extOf(url, '.mp4') })
    let lastError = null
    for (let attempt = 0; attempt < 2; attempt++) {
      let failed = null
      let sink = null
      try {
        sink = await sinkFactory(fileName, 'video/mp4')
        let res
        try {
          res = await fetchFn(sourceUrl, { signal })
        } catch (error) {
          if (error?.name === 'AbortError' || signal?.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
          if (error?.name === 'TypeError') {
            // 片源不允许跨域：先释放已建的写入器。备好直链等用户自己点（异步自动点击会被拦、
            // 跨域 download 未必遵循），返回 needsUserClick 让上层渲染可点的直链入口——
            // 这不是下载完成，队列不得置 done/100%，播放页不得标「已下过」。
            // 注入的 nativeDownload 只是上层呈现入口的旧钩子，其执行不代表下载成功。
            await abortSink(sink)
            sink = null
            if (opts.nativeDownload) await opts.nativeDownload(sourceUrl, fileName)
            return { fileName, size: 0, format: 'file', nativeDownload: true, needsUserClick: true, completed: false, directUrl: sourceUrl, url: sourceUrl, sourceLabel: source.label || '' }
          }
          throw error
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const declared = Number(res.headers?.get('content-length')) || 0
        if (declared > 500_000_000 && typeof opts.confirmLargeDownload === 'function') {
          const ok = await opts.confirmLargeDownload(declared)
          if (!ok) throw new EpisodeDownloadError('已取消下载', 'aborted')
        }
        const { received } = await readStreamToSink(res, sink, (n, total) => {
          onProgress?.({ received: n, total, percent: total > 0 ? Math.min(100, Math.round((n / total) * 100)) : 0 })
        }, signal)
        if (received === 0) throw new EpisodeDownloadError('下载写入 0 字节，这集没有真正存下来，请重试。', 'empty-write')
        await sink.finish()
        return { fileName, size: received, format: 'file', sourceLabel: source.label || '' }
      } catch (error) {
        await abortSink(sink)
        sink = null
        if (error?.name === 'AbortError' || error?.code === 'aborted' || signal?.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
        failed = error
      }
      lastError = failed
      // 直链过期（401/403/410）：重新解析同一线路拿新地址再试一次（走并发闸）。
      if (attempt === 0 && gatedReResolve && /HTTP (401|403|410)\b/.test(String(failed?.message || ''))) {
        const fresh = await gatedReResolve().catch(() => null)
        if (fresh?.url) { sourceUrl = fresh.url; continue }
      }
      break
    }
    throw lastError || new Error('下载失败')
  }

  // ---- HLS ----
  const fetchText = async (targetUrl) => new TextDecoder().decode(await fetchBytes(targetUrl, { fetchFn, signal }))
  const fetchMediaPlaylist = async (fromUrl) => {
    let pUrl = fromUrl
    let p = parseHlsPlaylist(await fetchText(pUrl), pUrl)
    if (p.type === 'master') {
      const variant = pickHighestVariant(p.variants)
      if (!variant) throw new EpisodeDownloadError('这条线路没有可下载的清晰度', 'no-variant')
      pUrl = variant.url
      p = parseHlsPlaylist(await fetchText(pUrl), pUrl)
    }
    return p
  }
  let parsed = await fetchMediaPlaylist(sourceUrl)
  if (parsed.unsupported) {
    throw new EpisodeDownloadError(`这条线路加密（${parsed.unsupported}），换一条`, 'unsupported-encryption')
  }
  if (!parsed.segments.length) throw new EpisodeDownloadError('这条线路没有分片可下', 'no-segments')

  const hasFmp4 = !!parsed.hasMap
  const muxFactory = hasFmp4 ? null : (Object.prototype.hasOwnProperty.call(opts, 'transmuxFactory') ? transmuxFactory : (await loadTransmuxFactory()))
  let muxer = null
  let format = hasFmp4 ? 'mp4' : 'ts'
  const openSink = async (fmt) => {
    format = fmt
    const name = episodeDownloadName({ title, episodeLabel, episodeNumber, ext: fmt === 'mp4' ? '.mp4' : '.ts' })
    return { sink: await sinkFactory(name, fmt === 'mp4' ? 'video/mp4' : 'video/mp2t'), fileName: name }
  }
  // 先不建最终 sink：等第一片试转封装，成了走 MP4、败了走 TS，文件名一次定死。
  let opened = null
  let received = 0
  const writeSegment = async (bytes) => {
    let out = bytes
    if (muxFactory && !opened) {
      try {
        muxer = muxFactory()
        const converted = muxer.push(bytes)
        if (converted) { out = converted; opened = await openSink('mp4') }
        else opened = await openSink('mp4')
      } catch {
        muxer = null
        opened = await openSink('ts')
        out = bytes
      }
    } else if (muxFactory && muxer && format === 'mp4') {
      try {
        out = muxer.push(bytes)
      } catch {
        // 已经在写 MP4 途中转封装失败：继续把原始 TS 片写进同一文件会坏文件，
        // 明确报错而不是悄悄存一个播不了的混合文件。
        throw new EpisodeDownloadError('转封装失败，这集没能完整下载', 'transmux-failed')
      }
    }
    if (!opened) opened = await openSink(format)
    if (out?.length) {
      await opened.sink.write(out)
      received += out.length
    }
  }

  const keyCache = new Map()
  const segmentLimiter = opts.segmentLimiter || null
  const loadSegmentOnce = async (segment) => {
    const headers = segment.byteRange
      ? { Range: `bytes=${segment.byteRange.offset}-${segment.byteRange.offset + segment.byteRange.length - 1}` }
      : null
    const doFetch = () => fetchBytes(segment.url, { fetchFn, signal, headers, expectedRange: segment.byteRange || null })
    let bytes = segmentLimiter ? await segmentLimiter.run(doFetch) : await doFetch()
    if (segment.key?.method === 'AES-128') {
      if (!keyCache.has(segment.key.uri)) {
        keyCache.set(segment.key.uri, await fetchBytes(segment.key.uri, { fetchFn, signal }))
      }
      const iv = segment.key.ivHex ? segment.key.ivHex : segment.sequence
      bytes = await decryptAes128Segment(bytes, keyCache.get(segment.key.uri), iv)
    }
    return bytes
  }
  const loadSegment = async (segment, index) => {
    try {
      return await loadSegmentOnce(segment)
    } catch (error) {
      // 分片链接过期：重新解析同一线路（走全页并发闸 + 本集内去重），换新播放列表里同一序号分片的地址续下。
      if (!gatedReResolve || !/HTTP (401|403|410)\b/.test(String(error?.message || '')) || signal?.aborted) throw error
      const fresh = await gatedReResolve().catch(() => null)
      if (!fresh?.url) throw error
      const reparsed = await fetchMediaPlaylist(fresh.url).catch(() => null)
      const replacement = reparsed?.segments?.[index]
      if (!replacement) throw error
      segment.url = replacement.url
      if (replacement.key) segment.key = replacement.key
      if (replacement.byteRange) segment.byteRange = replacement.byteRange
      keyCache.clear()
      return loadSegmentOnce(segment)
    }
  }

  const segments = parsed.segments
  const lanes = Math.max(1, Math.min(6, concurrency || 5))
  let doneCount = 0
  try {
    // 按批次并发拉取、批内按分片顺序写盘：并发提速但文件不乱序。
    for (let start = 0; start < segments.length; start += lanes) {
      if (signal?.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
      const batch = segments.slice(start, start + lanes)
      const buffers = await Promise.all(batch.map((segment, i) => loadSegment(segment, start + i)))
      for (const bytes of buffers) {
        await writeSegment(bytes)
        doneCount++
        onProgress?.({ received, total: 0, percent: Math.round((doneCount / segments.length) * 100), segmentsDone: doneCount, segmentsTotal: segments.length })
      }
    }
    if (muxer && format === 'mp4') {
      const tail = muxer.flush?.()
      if (tail?.length && opened) await opened.sink.write(tail)
    }
    if (!opened) opened = await openSink(format)
    if (received === 0) throw new EpisodeDownloadError('下载写入 0 字节，这集没有真正存下来，请重试。', 'empty-write')
    await opened.sink.finish()
  } catch (error) {
    // 失败/取消必须释放已创建的写入器，不能把半成品句柄留给同名重试。
    await abortSink(opened?.sink)
    opened = null
    throw error
  }
  return { fileName: opened.fileName, size: received, format, sourceLabel: source.label || '' }
}

function extOf(url, fallback) {
  const m = /\.(mp4|m4v|mov|mkv|webm)(?:[?#]|$)/i.exec(String(url || ''))
  return m ? `.${m[1].toLowerCase()}` : fallback
}

/**
 * 下载当前这一集；线路下不了（加密等）时按 nextSource 顺序试同集其他线路。
 * App 环境直接返回 delegated，绝不调用 fetch/sink——原生桥由调用方先行处理。
 */
export async function downloadEpisode(source, options = {}) {
  const host = options.host || detectDownloadHost({ win: options.win || null, userAgent: options.userAgent || '' })
  if (host === 'ios-app') return { delegated: 'ios-app' }
  if (host === 'android-app') return { delegated: 'android-app' }

  const fetchFn = options.fetchFn || ((...args) => fetch(...args))
  const sinkFactory = options.sinkFactory || defaultSinkFactory()
  // 全页统一解析闸：初次解析（队列）、过期重解析、换线解析共用同一把闸（最多 2 个在飞），
  // 不再各用各的计数——三路叠加峰值曾经到 3，把 kanju-api 顶到 1102 的风险还在。
  // 调用方没传 resolveLimiter 时落到模块级共享闸，队列默认也用这把，天然同一把。
  const resolveLimiter = options.resolveLimiter || getSharedResolveLimiter()
  const baseOpts = { ...options, fetchFn, sinkFactory, resolveLimiter }
  const tried = new Set()
  let current = source
  const attempts = []
  for (;;) {
    const label = current?.label || ''
    if (label) tried.add(label)
    if (current?.lineKey) tried.add(current.lineKey)
    if (current?.provider) tried.add(current.provider)
    try {
      const result = await downloadFromSource(current, baseOpts)
      return { ...result, attempts }
    } catch (error) {
      attempts.push({ label, code: error?.code || '', message: error?.message || String(error) })
      if (error?.code === 'aborted' || options.signal?.aborted) throw error
      const next = options.nextSource ? await resolveLimiter.run(() => options.nextSource(new Set(tried))).catch(() => null) : null
      if (!next?.url || tried.has(next.label || '')) {
        if (error?.code === 'unsupported-encryption' && attempts.length === 1) {
          const err = new EpisodeDownloadError('这条线路加密，换一条', 'unsupported-encryption')
          // 挂上最后试过的线路：上层队列在失败时据此把任务标成实际用过的线，而不是旧线。
          err.sourceLabel = label
          err.attempts = attempts
          throw err
        }
        if (attempts.length > 1) {
          const details = attempts.map((item) => `${item.label || '其他线路'}：${item.message || '下载失败'}`).join('；')
          const err = new EpisodeDownloadError(`本集暂无可下载线路；试过线路：${details}`, 'all-lines-failed')
          err.sourceLabel = label
          err.attempts = attempts
          throw err
        }
        if (error && typeof error === 'object') { error.sourceLabel = label; error.attempts = attempts }
        throw error
      }
      options.onStatus?.(error?.code === 'unsupported-encryption'
        ? `这条线路加密，换一条：${next.label || '其他线路'}`
        : error?.code === 'direct-download-unsupported'
          ? `这条线路不支持网页下载，请换线路或用 App 下载（正在试：${next.label || '其他线路'}）`
          : `正在换线路：${next.label || '其他线路'}`)
      // 自动换线后实际线路已变：立刻通知上层同步任务的 lineLabel（下载中列表显示新线），
      // 不能只靠结束时 sourceLabel 补——第二条线下载中/失败时列表还标着旧线（审核复核项）。
      if (next.label) options.onSourceLabel?.(next.label)
      current = next
    }
  }
}

/** 全页面共享分片并发闸：所有任务加起来同时在拉的分片不超过上限（默认 8）。 */
export function createSegmentLimiter(max = 8) {
  let active = 0
  const waiters = []
  const acquire = async () => {
    while (active >= max) await new Promise((resolve) => waiters.push(resolve))
    active++
  }
  const release = () => {
    active--
    const next = waiters.shift()
    if (next) next()
  }
  return {
    max,
    get active() { return active },
    acquire,
    release,
    async run(fn) {
      await acquire()
      try { return await fn() } finally { release() }
    },
  }
}

/** 批量目录写盘：用户选一次文件夹，每集在该目录里建文件，不逐集弹保存框。 */
export function createDirectorySinkFactory(dirHandle) {
  return async (fileName) => {
    const handle = await dirHandle.getFileHandle(fileName, { create: true })
    const writable = await handle.createWritable()
    return {
      async write(chunk) { await writable.write(chunk) },
      async finish() { await writable.close() },
      async abort() { try { await writable.abort() } catch {} },
    }
  }
}

export async function pickDownloadDirectory(win = typeof window !== 'undefined' ? window : null) {
  if (!win || typeof win.showDirectoryPicker !== 'function') return null
  return win.showDirectoryPicker({ mode: 'readwrite' })
}

/**
 * 批量下载队列：同时跑上限集（设置 2 或 3、默认 3），完成自动补位；
 * 每集在轮到它开始时才 resolveSource 拿地址，解析并发最多 2 个；
 * 同集不重复排队（已下/在下/排队中都去重），单集可取消/重试，全部可取消。
 */
export class EpisodeDownloadQueue {
  constructor({ concurrency = 3, downloadOne, resolveSource = null, onChange = null, resolveConcurrency = 2, resolveLimiter = null } = {}) {
    this.concurrency = Math.max(1, Math.min(3, Number(concurrency) || 3))
    this.downloadOne = downloadOne
    this.resolveSource = resolveSource
    this.onChange = onChange
    this.resolveConcurrency = Math.max(1, Number(resolveConcurrency) || 2)
    // 与 downloadEpisode 的重解析/换线共用同一把解析闸：默认落到模块级共享闸（≤2 在飞），
    // 自定义上限或外部传入时用传入的闸，并经 downloadOne 参数传给每集下载继续共用。
    this.resolveLimiter = resolveLimiter || (this.resolveConcurrency === 2 ? getSharedResolveLimiter() : createSegmentLimiter(this.resolveConcurrency))
    this.tasks = new Map()
    this.running = 0
    this.seq = 0
    this.idleWaiters = []
    this.resolveActive = 0
    this.resolveWaiters = []
  }

  setConcurrency(n) {
    this.concurrency = Math.max(1, Math.min(3, Number(n) || 3))
    this.pump()
  }

  snapshot() {
    return [...this.tasks.values()]
  }

  get busy() {
    return this.snapshot().some((t) => t.status === 'queued' || t.status === 'running')
  }

  whenIdle() {
    if (!this.busy) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  enqueue(items) {
    const added = []
    for (const item of items) {
      const existing = this.tasks.get(item.key)
      if (existing && ['queued', 'running', 'done'].includes(existing.status)) continue
      if (existing && existing.status === 'failed') continue
      const task = {
        ...item,
        id: `dl-${++this.seq}-${item.key}`,
        status: 'queued',
        percent: 0,
        received: 0,
        total: 0,
        speedBps: 0,
        error: '',
        lineLabel: item.lineLabel || '',
        nativeUrl: '',
        directUrl: '',
        fileName: '',
        result: null,
        controller: null,
      }
      this.tasks.set(item.key, task)
      added.push(task)
    }
    if (added.length) this.emit()
    this.pump()
    return added
  }

  cancel(id) {
    const task = this.snapshot().find((t) => t.id === id)
    if (!task) return
    if (task.status === 'queued') {
      task.status = 'cancelled'
      this.emit()
      this.checkIdle()
    } else if (task.status === 'running') {
      task.controller?.abort()
    }
  }

  retry(id) {
    const task = this.snapshot().find((t) => t.id === id)
    if (!task || !['failed', 'cancelled', 'handed-off'].includes(task.status)) return
    task.status = 'queued'
    task.percent = 0
    task.error = ''
    task.nativeUrl = ''
    task.directUrl = ''
    task.result = null
    this.emit()
    this.pump()
  }

  cancelAll() {
    for (const task of this.snapshot()) {
      if (task.status === 'queued') task.status = 'cancelled'
      else if (task.status === 'running') task.controller?.abort()
    }
    this.emit()
    this.checkIdle()
  }

  emit() {
    try { this.onChange?.(this.snapshot()) } catch {}
  }

  checkIdle() {
    if (this.busy) return
    const waiters = this.idleWaiters.splice(0)
    for (const resolve of waiters) resolve()
  }

  // 保留给外部按名调用：与初次解析共用同一把闸的 acquire/release，不再另起一套计数。
  async acquireResolve() {
    await this.resolveLimiter.acquire()
  }

  releaseResolve() {
    this.resolveLimiter.release()
  }

  pump() {
    while (this.running < this.concurrency) {
      const task = this.snapshot().find((t) => t.status === 'queued')
      if (!task) {
        this.checkIdle()
        return
      }
      this.start(task)
    }
  }

  start(task) {
    this.running++
    task.status = 'running'
    const controller = new AbortController()
    task.controller = controller
    this.emit()
    let lastReceived = 0
    let lastAt = Date.now()
    ;(async () => {
      try {
        let source = null
        if (this.resolveSource) {
          source = await this.resolveLimiter.run(() => this.resolveSource(task))
          // 实际用的线路立刻记到任务上：下载中/失败/交接直链的列表行都要显示是哪条线下的
          //（非当前集会按默认规则换线，不能只靠完成时的 sourceLabel 补）。
          if (source?.label) { task.lineLabel = source.label; this.emit() }
        }
        if (controller.signal.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
        const result = await this.downloadOne(task, {
          signal: controller.signal,
          source,
          resolveLimiter: this.resolveLimiter,
          // 自动换线时 downloadEpisode 回调这里：立刻把任务标成新线路并刷新列表，
          // 下载中和最终失败行都显示实际在用的那条，不停在初次解析的旧线上。
          onSourceLabel: (label) => {
            if (!label) return
            task.lineLabel = label
            this.emit()
          },
          onProgress: (p = {}) => {
            const now = Date.now()
            const received = Number(p.received) || 0
            const dt = (now - lastAt) / 1000
            if (dt > 0.1 && received > lastReceived) {
              const inst = (received - lastReceived) / dt
              task.speedBps = task.speedBps ? task.speedBps * 0.6 + inst * 0.4 : inst
              lastReceived = received
              lastAt = now
            }
            if (p.percent != null) task.percent = p.percent
            if (p.received != null) task.received = p.received
            if (p.total) task.total = p.total
            this.emit()
          },
        })
        if (result?.needsUserClick || result?.nativeDownload) {
          // 只备好了直链、用户还没点：落 handed-off，绝不置 done/100%（实际写入 0 字节）。
          // 该状态不进去重名单，同一集可再排队/重试（enqueue 覆盖、retry 拉起）。
          task.status = 'handed-off'
          task.percent = 0
          task.result = result || null
          task.nativeUrl = result.directUrl || result.url || ''
          task.directUrl = task.nativeUrl
          task.fileName = result.fileName || ''
          if (result?.sourceLabel) task.lineLabel = result.sourceLabel
          else if (source?.label) task.lineLabel = source.label
        } else if (result && result.size === 0) {
          // 以文件真正写完为准：写了 0 字节就不能报完成（2026-12-16 实测教训）。
          task.status = 'failed'
          task.error = '下载写入 0 字节，这集没有真正存下来，请重试。'
          task.result = result || null
          if (result?.sourceLabel) task.lineLabel = result.sourceLabel
          else if (source?.label) task.lineLabel = source.label
        } else {
          task.status = 'done'
          task.percent = 100
          task.result = result || null
          task.fileName = result?.fileName || task.fileName || ''
          if (result?.sourceLabel) task.lineLabel = result.sourceLabel
          else if (source?.label) task.lineLabel = source.label
        }
      } catch (error) {
        // downloadEpisode 换线后失败时会在 error.sourceLabel 上带最后试过的线路，据此同步任务行。
        if (error?.sourceLabel) task.lineLabel = error.sourceLabel
        if (error?.code === 'aborted' || error?.name === 'AbortError' || controller.signal.aborted) {
          task.status = 'cancelled'
        } else {
          task.status = 'failed'
          task.error = error?.message || String(error)
        }
      } finally {
        this.running--
        task.controller = null
        this.emit()
        this.pump()
        this.checkIdle()
      }
    })()
  }
}
