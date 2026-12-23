// 分集合并：按集号去重、过滤非正片、按官方集数收口，并保持播出顺序。
// API /api/show 与前端数据层共用同一套规则（前端有一份等价实现 src/episode-list.js）。

export function parseEpisodeNumber(ep) {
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
  // 预告/花絮/彩蛋/片花/幕后/特辑等不进正片选集；综艺「上/下」「加更版」属于正片。
  return /(?:预告片?|花絮|彩蛋|片花|幕后|特辑|先导|看点|片段|采访|发布会|首映礼)/.test(text)
}

export function officialEpisodeCount(remarks, episodeCount, availableEpisodeCount) {
  const text = String(remarks ?? '')
  const m = text.match(/更新至\s*(\d+)\s*集/) || text.match(/全\s*(\d+)\s*集/) || text.match(/共\s*(\d+)\s*集/)
  if (m) return Number(m[1])
  const ec = Number(episodeCount) || 0
  const ac = Number(availableEpisodeCount) || 0
  return Math.max(ec, ac) || 0
}

function episodeLabel(ep) {
  const raw = String(ep?.label ?? ep?.title ?? '').trim()
  if (raw) return raw
  const number = parseEpisodeNumber(ep)
  return number ? `第${number}集` : ''
}

function playable(ep) {
  if (!ep) return false
  if ('token' in ep) return !!ep.token
  if ('playable' in ep) return !!ep.playable
  return true
}

function dedupeKey(ep, label) {
  // 综艺按期数区分，但同一期「上/下/加更版」是不同正片，按完整标签保留。
  if (/第\s*\d+\s*期/.test(label)) return 'label:' + label.replace(/\s+/g, '')
  const number = parseEpisodeNumber(ep)
  if (number != null && /第\s*\d+\s*(?:集|话|回)/.test(label)) return `ep:${number}`
  if (number != null && !label) return `ep:${number}`
  if (/第\s*\d+\s*(?:集|话|回)/.test(label)) return `ep:${parseEpisodeNumber(ep)}`
  return 'label:' + (label || `idx:${ep?.idx}`)
}

export function mergeEpisodes(episodes, options = {}) {
  const list = Array.isArray(episodes) ? episodes : []
  const main = []
  const extras = []
  const seen = new Map()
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
    // 同一集号保留先出现的正片；若先出现的不可播而后出现可播，则替换。
    if (!playable(old.ep) && playable(ep)) seen.set(key, entry)
  })
  main.push(...seen.values())
  const numbered = main.map((entry) => ({ ...entry, num: parseEpisodeNumber(entry.ep) }))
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

export { episodeLabel }
