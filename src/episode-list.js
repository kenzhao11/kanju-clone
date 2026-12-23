// 前端分集合并：与 worker/api/src/episode-merge.js 同一套规则。
// 用于播放页/数据层兜底，保证卡片小字、选集、自动下一集、批量下载使用同一份去重列表。

function parseEpisodeNumber(ep) {
  const label = String(ep?.label ?? ep?.title ?? '').trim()
  const number = Number(ep?.number)
  if (Number.isFinite(number) && number > 0) return number
  const m = label.match(/第\s*(\d+)\s*(?:集|话|回|期)/)
  if (m) return Number(m[1])
  const bare = label.match(/^(\d+)(?:\s|$)/)
  if (bare) return Number(bare[1])
  const epm = label.match(/\bEP?\s*(\d+)\b/i)
  return epm ? Number(epm[1]) : null
}

export function isExtraEpisode(label) {
  const text = String(label ?? '').trim()
  if (!text) return false
  return /(?:预告片?|花絮|彩蛋|片花|幕后|特辑|先导|看点|片段|采访|发布会|首映礼)/.test(text)
}

export function officialEpisodeCount(remarks, episodeCount, availableEpisodeCount) {
  const text = String(remarks ?? '')
  const m = text.match(/更新至\s*(\d+)\s*集/) || text.match(/全\s*(\d+)\s*集/) || text.match(/共\s*(\d+)\s*集/)
  if (m) return Number(m[1])
  return Math.max(Number(episodeCount) || 0, Number(availableEpisodeCount) || 0) || 0
}

function episodeLabel(ep) {
  const raw = String(ep?.label ?? ep?.title ?? '').trim()
  if (raw) return raw
  const number = parseEpisodeNumber(ep)
  return number ? `第${number}集` : ''
}

function playable(ep) {
  if (!ep) return false
  if ('playable' in ep) return !!ep.playable
  if ('token' in ep) return !!ep.token
  return true
}

function dedupeKey(ep, label) {
  if (/第\s*\d+\s*期/.test(label)) return 'label:' + label.replace(/\s+/g, '')
  const number = parseEpisodeNumber(ep)
  if (number != null && /第\s*\d+\s*(?:集|话|回)/.test(label)) return `ep:${number}`
  if (number != null && !label) return `ep:${number}`
  if (/第\s*\d+\s*(?:集|话|回)/.test(label)) return `ep:${parseEpisodeNumber(ep)}`
  return 'label:' + (label || `idx:${ep?.idx}`)
}

export function mergeEpisodeList(episodes, options = {}) {
  const list = Array.isArray(episodes) ? episodes : []
  const seen = new Map()
  const extras = []
  list.forEach((ep, order) => {
    if (!ep) return
    const label = episodeLabel(ep)
    if (isExtraEpisode(label)) {
      extras.push({ ...ep, label })
      return
    }
    const key = dedupeKey(ep, label)
    const entry = { ep: { ...ep, label }, order }
    if (!seen.has(key)) {
      seen.set(key, entry)
      return
    }
    const old = seen.get(key)
    if (!playable(old.ep) && playable(ep)) seen.set(key, entry)
  })
  const numbered = [...seen.values()].map((entry) => ({ ...entry, num: parseEpisodeNumber(entry.ep) }))
  const anyNumbered = numbered.some((entry) => entry.num != null)
  numbered.sort((a, b) => {
    if (anyNumbered) {
      const an = a.num == null ? Number.MAX_SAFE_INTEGER : a.num
      const bn = b.num == null ? Number.MAX_SAFE_INTEGER : b.num
      if (an !== bn) return an - bn
    }
    return a.order - b.order
  })
  let out = numbered.map((entry) => entry.ep)
  const official = officialEpisodeCount(options.remarks, options.episodeCount, options.availableEpisodeCount)
  if (official > 0 && out.length > official) out = out.slice(0, official)
  extras.sort((a, b) => Number(a.idx ?? 0) - Number(b.idx ?? 0))
  return { episodes: out, extras }
}
