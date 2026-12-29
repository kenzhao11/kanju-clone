// App 下载统一解析入口的纯逻辑与线路筛选。
// player.js 把页面状态（currentSource / resolveEpisodeSource / ensureLines 缓存）绑进来后，
// 通过 window.__zhuijuDownloadSource(epIdx) 暴露给 App 的 bootstrap。
import { rankDownloadLines } from './download-line-policy.js'

/* 网页下载可试的线路：rankDownloadLines 排序（1080P 官方线在前）后过滤 dead / dup / member。
   App 复用这个入口后和网页下载走同一份过滤与排序，不再去试死线、串集线和会员线。 */
export function selectDownloadLines(options = []) {
  return rankDownloadLines(Array.isArray(options) ? options : [])
    .filter((o) => o && o.status !== 'dead' && o.status !== 'dup' && o.status !== 'member')
}

/* App 下载解析入口：
   - 当前集且正在播的地址可用：直接复用 currentSource，不再发 /api/play；
   - 其它集：走 resolveSource（网页下载同一套：ensureLines 线路缓存 + selectDownloadLines + strict 解析）；
   - 失败时返回 { reason }（resolveSource 抛错也转成 reason，不把异常抛给 App）。 */
export async function resolveAppDownloadSource(epIdx, { currentIdx, activeEpisode, mediaStarted = false, currentSource, currentLine = '', showId = '', isUsableMediaUrl, resolveSource } = {}) {
  const idx = Number(epIdx)
  if (!Number.isFinite(idx)) return null
  const usable = typeof isUsableMediaUrl === 'function'
    ? isUsableMediaUrl
    : (url) => typeof url === 'string' && /^https?:\/\//.test(url)
  if (idx === Number(currentIdx) && idx === Number(activeEpisode) && mediaStarted && currentSource && usable(currentSource.url)) {
    const url = currentSource.url
    const kind = currentSource.kind === 'hls' || /\.m3u8(?:[?#]|$)/i.test(url) ? 'hls' : 'mp4'
    return { url, kind, showId, idx, line: currentLine || '', label: currentSource.label || '', verified: true, via: 'current' }
  }
  if (typeof resolveSource !== 'function') return null
  try {
    const source = await resolveSource({ epIdx: idx })
    if (!source || !source.url) return null
    const kind = source.kind === 'hls' || /\.m3u8(?:[?#]|$)/i.test(source.url) ? 'hls' : 'mp4'
    return { url: source.url, kind, showId, idx, line: source.lineKey || '', label: source.label || '', verified: source.verified === true, via: 'lines' }
  } catch (error) {
    return { reason: String((error && error.message) || '本集暂无可下载线路') }
  }
}
