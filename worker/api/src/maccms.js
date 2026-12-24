// 苹果CMS v10 兼容层：只做格式转换与排序，数据全部来自 D1，不解析直链。
import { orderLines, qualityRank } from './line-order.js'
import { netflixFromRow } from './netflix.js'

export const MACCMS_TYPES = [
  { type_id: 1, type_name: '电视剧', kinds: ['series', 'short_drama'] },
  { type_id: 2, type_name: '电影', kinds: ['movie'] },
  { type_id: 3, type_name: '动漫', kinds: ['anime', 'animation'] },
  { type_id: 4, type_name: '综艺', kinds: ['variety', 'documentary', 'sports'] },
]

const KIND_TO_TYPE = new Map()
for (const type of MACCMS_TYPES) for (const kind of type.kinds) KIND_TO_TYPE.set(kind, type)

const TYPE_ALIASES = new Map([
  ['tv', 1], ['电视剧', 1], ['剧集', 1],
  ['movie', 2], ['电影', 2],
  ['anime', 3], ['动漫', 3], ['动画', 3],
  ['variety', 4], ['综艺', 4], ['纪录片', 4],
])

export function maccmsTypes() {
  return MACCMS_TYPES.map(({ type_id, type_name }) => ({ type_id, type_name }))
}

export function kindsForType(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  const id = TYPE_ALIASES.get(text.toLowerCase()) ?? Number(text)
  const hit = MACCMS_TYPES.find((type) => type.type_id === Number(id))
  return hit ? [...hit.kinds] : null
}

export function typeIdForKind(kind) {
  return KIND_TO_TYPE.get(String(kind ?? '').trim())?.type_id ?? 0
}

export function typeNameForKind(kind) {
  return KIND_TO_TYPE.get(String(kind ?? '').trim())?.type_name ?? '其他'
}

// /tv/<key>/api.php/provide/vod
// /tv/<key>/tvbox.json
// /tv/<key>/lines?show=<id>&ep=<idx>
// /tv/<key>/play/<show>/<ep>/<lineKey|default>.m3u8|.mp4
export function parseTvPath(pathname = '') {
  const parts = String(pathname).split('/')
  if (parts[0] !== '' || parts[1] !== 'tv') return null
  let key = ''
  try { key = decodeURIComponent(parts[2] || '') } catch { key = '' }
  const rest = '/' + parts.slice(3).join('/')
  // 缺密钥时仍要识别路由类型，才能按契约返回空 list / 空 sites / 403，而不是 404。
  if (rest === '/tvbox.json') return { key, kind: 'tvbox' }
  if (rest === '/api.php/provide/vod') return { key, kind: 'vod' }
  if (rest === '/lines') return { key, kind: 'lines' }
  if (rest === '/netflix/top10') return { key, kind: 'netflix_top10' }
  const hit = /^\/play\/([^/]+)\/(\d+)\/(.+)\.(m3u8|mp4)$/.exec(rest)
  if (hit) {
    let show
    let line
    try {
      show = decodeURIComponent(hit[1])
      line = decodeURIComponent(hit[3])
    } catch { return { key, kind: 'invalid' } }
    return { key, kind: 'play', show, ep: Number(hit[2]), line, ext: hit[4] }
  }
  return { key, kind: 'invalid' }
}

export async function secretEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const enc = new TextEncoder()
  const digest = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)))
  const [left, right] = await Promise.all([digest(a), digest(b)])
  let diff = 0
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i]
  return diff === 0
}

export function maccmsEmptyList(page = 1, limit = 60) {
  return {
    code: 1,
    msg: '数据列表',
    page,
    pagecount: 0,
    limit,
    total: 0,
    list: [],
    class: maccmsTypes(),
  }
}

export function maccmsEmptyTvbox() {
  return { sites: [] }
}

export function maccmsTvbox(origin, key) {
  const base = String(origin || '').replace(/\/+$/, '')
  return {
    sites: [{
      key: 'apu',
      name: '阿噗影视',
      type: 1,
      searchable: 1,
      quickSearch: 1,
      api: `${base}/tv/${encodeURIComponent(key)}/api.php/provide/vod`,
    }],
  }
}

export function cleanLabel(value) {
  return String(value ?? '').replace(/[$#]/g, ' ').trim()
}

export function episodeLabel(ep) {
  if (!ep) return '第1集'
  const title = cleanLabel(ep.title)
  if (title) {
    if (/[第集期话回上下]/.test(title) || /[^\d.\s]/.test(title)) return title
    return `第${title}集`
  }
  const number = Number(ep.number ?? Number(ep.idx) + 1)
  return `第${Number.isFinite(number) && number > 0 ? number : 1}集`
}

export function playUrlFor(origin, key, showId, idx, line, ext) {
  const base = String(origin || '').replace(/\/+$/, '')
  const safeExt = String(ext).toLowerCase() === 'mp4' ? 'mp4' : 'm3u8'
  return `${base}/tv/${encodeURIComponent(key)}/play/${encodeURIComponent(showId)}/${Number(idx)}/${encodeURIComponent(line)}.${safeExt}`
}

function joinListText(value) {
  if (Array.isArray(value)) return value.filter((item) => item != null && String(item).trim() !== '').join(',')
  const text = String(value ?? '').trim()
  if (!text) return ''
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return parsed.filter((item) => item != null && String(item).trim() !== '').join(',')
  } catch { /* 不是 JSON 数组就按原文本返回 */ }
  return text
}

function sourceKind(row) {
  if (String(row?.kind || '').toLowerCase() === 'mp4') return 'mp4'
  let path = ''
  try { path = new URL(String(row?.url || '')).pathname } catch { path = String(row?.url || '') }
  return /\.mp4$/i.test(path) ? 'mp4' : 'hls'
}

function isOfficial(provider) {
  return /^(official|bytevod|bytedance)/i.test(String(provider || ''))
}

export function listRow(row) {
  const typeId = typeIdForKind(row.content_kind)
  return {
    vod_id: String(row.id || ''),
    vod_name: String(row.title || ''),
    vod_pic: String(row.poster || ''),
    vod_pic_slide: String(row.backdrop || ''),
    vod_remarks: String(row.remarks || ''),
    vod_year: row.year == null ? '' : String(row.year),
    vod_area: String(row.area || ''),
    vod_lang: String(row.language || ''),
    vod_actor: joinListText(row.actors),
    vod_director: joinListText(row.directors),
    vod_content: String(row.description || ''),
    vod_total: Number(row.episode_count) || 0,
    vod_time: String(row.updated_at || ''),
    type_id: typeId,
    type_name: typeNameForKind(row.content_kind),
    netflix: netflixFromRow(row),
  }
}

export function maccmsList({ rows = [], total = 0, page = 1, limit = 60 } = {}) {
  return {
    code: 1,
    msg: '数据列表',
    page,
    pagecount: total > 0 ? Math.ceil(total / limit) : 0,
    limit,
    total,
    list: rows.map(listRow),
    class: maccmsTypes(),
  }
}

// sources 只包含 status='ok' 且 url/label 非空的记录；health 里 dup/member 已在调用方过滤。
export function detailRow(show, episodes = [], sources = [], origin = '', key = '', stats = new Map()) {
  const epByIdx = new Map(episodes.map((ep) => [Number(ep.idx), ep]))
  const groups = new Map()
  for (const row of sources) {
    const rawLabel = String(row.label ?? '')
    const label = cleanLabel(rawLabel)
    if (!label) continue
    const idx = Number(row.ep_idx)
    if (!epByIdx.has(idx)) continue
    // 展示标签可清洗，但线路标识必须保留原标签，否则含 #/$ 等字符的原始线路无法被播放端点匹配。
    const lineKeyValue = `${row.provider}|${rawLabel}`
    let group = groups.get(lineKeyValue)
    if (!group) {
      group = {
        provider: String(row.provider || ''),
        label,
        lineKey: lineKeyValue,
        originDefault: false,
        group: isOfficial(row.provider) ? 'official' : 'normal',
        priority: 100,
        index: groups.size,
        quality: 0,
        rows: new Map(),
      }
      groups.set(lineKeyValue, group)
    }
    group.rows.set(idx, row)
    group.quality = Math.max(group.quality, Number(row.quality) || qualityRank(label) || 0)
  }

  const playGroups = []
  if (episodes.length) {
    playGroups.push({ label: '默认', line: 'default', episodes: episodes.map((ep) => ({ idx: Number(ep.idx), ext: 'm3u8' })) })
  }
  for (const group of orderLines([...groups.values()], stats)) {
    const entries = [...group.rows.keys()]
      .sort((a, b) => a - b)
      .map((idx) => ({ idx, ext: sourceKind(group.rows.get(idx)) }))
    if (entries.length) playGroups.push({ label: group.label, line: group.lineKey, episodes: entries })
  }

  const playFrom = playGroups.map((group) => group.label).join('$$$')
  const playUrl = playGroups.map((group) => group.episodes.map((entry) => {
    const label = episodeLabel(epByIdx.get(entry.idx))
    return `${label}$${playUrlFor(origin, key, show.id, entry.idx, group.line, entry.ext)}`
  }).join('#')).join('$$$')

  return {
    ...listRow(show),
    vod_play_from: playFrom,
    vod_play_url: playUrl,
  }
}