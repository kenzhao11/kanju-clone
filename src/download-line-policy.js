// 下载专用线路排序：与在线播放的线路竞速/自动换源规则分开。
// 同一份策略供网页、iOS/Android 注入层的测试夹具复用。

export function downloadLineKey(line = {}) {
  if (line.key) return String(line.key)
  if (line.lineKey) return String(line.lineKey)
  return `${line.provider || ''}|${line.label || ''}`
}

export function downloadLineQuality(line = {}) {
  const explicit = Number(line.quality)
  if (Number.isFinite(explicit) && explicit > 0) return explicit
  const label = String(line.label || '')
  if (/4K|UHD/i.test(label)) return 2160
  const match = label.match(/(\d{3,4})\s*[pP]?/)
  if (match) return Number(match[1])
  if (/高清|HD/i.test(label)) return 720
  return 0
}

function isOfficial1080(line) {
  return /官方/i.test(String(line.label || '')) && downloadLineQuality(line) === 1080
}

function category(line) {
  if (isOfficial1080(line)) return 0
  if (downloadLineQuality(line) === 1080) return 1
  if (/官方/i.test(String(line.label || ''))) return 2
  return 3
}

/**
 * 下载线路只按产品规则分四档；sort 的稳定性保证同档保持接口原顺序。
 * 线路标签而不是 provider 决定“官方 1080P”，避免 provider 命名不一致。
 */
export function rankDownloadLines(lines = []) {
  return lines
    .map((line, index) => ({ line, index }))
    .sort((a, b) => category(a.line) - category(b.line) || a.index - b.index)
    .map(({ line }) => line)
}

export function nextDownloadLine(lines = [], { failed = new Set() } = {}) {
  const failedSet = failed instanceof Set ? failed : new Set(failed || [])
  return rankDownloadLines(lines).find((line) => {
    const key = downloadLineKey(line)
    return !failedSet.has(key) && !failedSet.has(String(line.provider || '')) && !failedSet.has(String(line.label || ''))
  }) || null
}

/** iOS 播放页单集下载桥消息：带上剧集标识和当前线路，原生层据此按统一下载规则重选线路。 */
export function iosDownloadMessage({ url, name, showId, epKey, epLabel, title, line, lineLabel } = {}) {
  return {
    action: 'download',
    url: String(url || ''),
    name: String(name || ''),
    showId: String(showId || ''),
    epKey: String(epKey ?? ''),
    epLabel: String(epLabel || ''),
    title: String(title || ''),
    line: String(line || ''),
    lineLabel: String(lineLabel || ''),
  }
}
