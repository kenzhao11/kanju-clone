import { NETFLIX_MANUAL_MOVIE_MAP, NETFLIX_MANUAL_TV_MAP } from './netflix-manual-map.js'

// Netflix 平台与地区常量：全站唯一口径，固定顺序，改这里同时影响接口与 UI 展示。
export const NETFLIX_PROVIDER_ID = 8
export const NETFLIX_NETWORK_ID = 213
// 海报 N 标上架标识地区保持 HK/TW/SG/KR/US 五地；周榜地区额外包含日本 JP（两者分开，互不影响）。
export const NETFLIX_REGIONS = ['HK', 'TW', 'SG', 'KR', 'US']
export const NETFLIX_TOP10_REGIONS = ['GLOBAL', 'HK', 'TW', 'SG', 'KR', 'JP', 'US']
export const NETFLIX_TOP10_COUNTRY_REGIONS = NETFLIX_TOP10_REGIONS.filter((code) => code !== 'GLOBAL')
export const NETFLIX_REGION_NAMES = {
  GLOBAL: '全球',
  HK: '香港',
  TW: '台湾',
  SG: '新加坡',
  KR: '韩国',
  JP: '日本',
  US: '美国',
}

export function parseNetflixRegions(value) {
  let list = []
  if (Array.isArray(value)) list = value
  else list = String(value || '').split(',')
  const wanted = new Set(list.map((x) => String(x || '').trim().toUpperCase()))
  return NETFLIX_REGIONS.filter((code) => wanted.has(code))
}

export function netflixFromRow(row) {
  const regions = parseNetflixRegions(row?.netflix_regions)
  const original = Number(row?.netflix_original) === 1
  return { regions, original }
}

export function hasNetflixBadge(badge) {
  return !!badge && ((Array.isArray(badge.regions) && badge.regions.length > 0) || badge.original === true)
}

function providerBucketHas8(providersPayload, region) {
  const results = providersPayload?.results || {}
  const entry = results?.[region]
  if (!entry || typeof entry !== 'object') return false
  const flatrate = Array.isArray(entry.flatrate) ? entry.flatrate : []
  const ads = Array.isArray(entry.ads) ? entry.ads : []
  return [...flatrate, ...ads].some((p) => Number(p?.provider_id) === NETFLIX_PROVIDER_ID)
}

function hasNetflixOriginal(details, mediaType) {
  if (String(mediaType) === 'movie') {
    const companies = Array.isArray(details?.production_companies) ? details.production_companies : []
    return companies.some((c) => /netflix/i.test(String(c?.name || '')))
  }
  const networks = Array.isArray(details?.networks) ? details.networks : []
  return networks.some((n) => Number(n?.id) === NETFLIX_NETWORK_ID)
}

// 解析 watch/providers + 详情（支持单次请求 append_to_response=watch/providers 合并对象）。
// 只统计 flatrate 和 ads 中的 provider_id=8；rent/buy 不算上架。
export function parseNetflixBadge(providersPayload, detailsPayload = null, mediaType = 'tv') {
  const merged = providersPayload && providersPayload['watch/providers']
  const providers = merged ? providersPayload['watch/providers'] : providersPayload
  const details = detailsPayload || (merged ? providersPayload : null)
  if (!providers || typeof providers !== 'object' || !providers.results || typeof providers.results !== 'object') {
    return { regions: [], original: false }
  }
  const regions = NETFLIX_REGIONS.filter((region) => providerBucketHas8(providers, region))
  return { regions, original: hasNetflixOriginal(details, mediaType) }
}

export function serializeNetflixBadge(badge) {
  return {
    regions: parseNetflixRegions(badge?.regions),
    original: badge?.original ? 1 : 0,
  }
}

// 英文片名标准化：只处理大小写、变音符号、& 与标点空格，不做跨语言翻译或模糊相似度匹配。
export function normalizeEnglishTitle(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// 从 Netflix 标题/季度标题解析基础剧名和第 N 季（仅识别季度后缀，系列剧一律映射同一 TV id）。
export function netflixBaseTitle(entry) {
  const raw = String(entry?.show_title || entry?.netflix_title || entry?.title || '').trim()
  const rawSeason = String(entry?.season_title || '').trim()
  const seasonRe = /^(.*?)\s*(?:[:\-]\s*)?(?:Season\s*(\d+)|第\s*([0-9一二三四五六七八九十]+)\s*季)\s*$/i
  const fromRaw = seasonRe.exec(raw)
  if (fromRaw) {
    return { baseTitle: fromRaw[1].trim(), seasonNumber: Number(fromRaw[2] || 0) || null }
  }
  const fromSeason = seasonRe.exec(rawSeason)
  if (!raw && fromSeason) return { baseTitle: fromSeason[1].trim(), seasonNumber: Number(fromSeason[2] || 0) || null }
  // season_title 常见 "Name: Season N"，但 show_title 已是基础剧名时优先使用 show_title。
  return { baseTitle: raw, seasonNumber: null }
}

export function manualTmdbIdFor(entry, mediaType) {
  const map = String(mediaType) === 'movie' ? NETFLIX_MANUAL_MOVIE_MAP : NETFLIX_MANUAL_TV_MAP
  const { baseTitle } = netflixBaseTitle(entry)
  const raw = String(entry?.show_title || entry?.netflix_title || '').trim()
  const id = map[raw] ?? map[baseTitle]
  return Number.isInteger(Number(id)) && Number(id) > 0 ? Number(id) : null
}

function candidateTitle(c, mediaType) {
  return String(mediaType === 'movie' ? c?.title || '' : c?.name || '').trim()
}

function candidateOriginalTitle(c, mediaType) {
  return String(mediaType === 'movie' ? c?.original_title || '' : c?.original_name || '').trim()
}

export function candidateYear(c, mediaType) {
  const date = String(mediaType === 'movie' ? c?.release_date || '' : c?.first_air_date || '')
  const m = /^(\d{4})/.exec(date)
  return m ? Number(m[1]) : null
}

// 英文名 + 类型（+ 年份上限约束：首播/上映年不得晚于该周榜结束年）匹配 TMDB。
// 手动对照表优先；自动匹配要求标准化英文名完全相等且年份有效；同名多个候选绝不自动猜。
export function matchNetflixTmdbCandidate(entry, payload, mediaType, { weekEndYear = null, manualMapEnabled = true } = {}) {
  if (manualMapEnabled) {
    const manual = manualTmdbIdFor(entry, mediaType)
    if (manual) return { status: 'manual', tmdbId: manual, candidates: [] }
  }
  const { baseTitle } = netflixBaseTitle(entry)
  const want = normalizeEnglishTitle(baseTitle)
  const maxYear = Number(weekEndYear) || null
  if (!want) return { status: 'unmatched', tmdbId: null, candidates: [] }
  const results = Array.isArray(payload?.results) ? payload.results : []
  const byId = new Map()
  for (const c of results) {
    const id = Number(c?.id)
    if (!Number.isInteger(id) || id <= 0 || byId.has(id)) continue
    const titles = [candidateTitle(c, mediaType), candidateOriginalTitle(c, mediaType)].filter(Boolean)
    if (!titles.some((t) => normalizeEnglishTitle(t) === want)) continue
    const year = candidateYear(c, mediaType)
    if (!Number.isInteger(year) || year < 1900) continue
    if (maxYear && year > maxYear) continue
    byId.set(id, {
      id,
      year,
      title: candidateTitle(c, mediaType) || candidateOriginalTitle(c, mediaType),
      originalTitle: candidateOriginalTitle(c, mediaType),
      popularity: Number(c.popularity) || 0,
      posterPath: c.poster_path || '',
    })
  }
  const candidates = [...byId.values()].sort((a, b) => b.popularity - a.popularity || a.id - b.id)
  if (!candidates.length) return { status: 'unmatched', tmdbId: null, candidates: [] }
  if (candidates.length > 1) return { status: 'ambiguous', tmdbId: null, candidates }
  return { status: 'matched', tmdbId: candidates[0].id, candidates }
}

// ---------- Netflix 官方 Top 10 TSV 解析（官方下载文件） ----------

export function parseTsv(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '')
  const lines = clean.split(/\r?\n/).filter((line) => line.trim() !== '')
  if (!lines.length) return []
  const header = lines[0].split('\t').map((h) => h.trim())
  return lines.slice(1).map((line) => {
    const parts = line.split('\t')
    const row = {}
    header.forEach((key, i) => { row[key] = parts[i] ?? '' })
    return row
  })
}

// 流式 TSV 解析：按行回调，用于 30MB+ 官方国家周榜文件，避免一次性把全文读进内存。
export async function parseTsvStream(stream, onRow) {
  const reader = stream.getReader()
  const decoder = new TextDecoder('utf-8')
  let carry = ''
  let header = null
  const handleLine = (line) => {
    const text = line.replace(/\r$/, '')
    if (!text.trim()) return
    if (!header) {
      header = text.replace(/^\uFEFF/, '').split('\t').map((h) => h.trim())
      return
    }
    const parts = text.split('\t')
    if (parts.length !== header.length) return
    const row = {}
    header.forEach((key, i) => { row[key] = parts[i] })
    onRow(row)
  }
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (value) carry += typeof value === 'string' ? value : decoder.decode(value, { stream: true })
      const lines = carry.split('\n')
      carry = lines.pop() || ''
      for (const line of lines) handleLine(line)
      if (done) break
    }
    if (carry.trim()) handleLine(carry)
  } finally {
    try { reader.releaseLock() } catch {}
  }
}

function viewsOf(row) {
  const n = Number(row.weekly_views)
  return Number.isFinite(n) && n > 0 ? n : 0
}

// 全球官方发布四个榜（电影英语/非英语、剧集英语/非英语）；同类型合并时按官方 weekly_views 排序取前 10。
// 保留 official_ranks 便于审计（列表名次为合并后的 1..10）。
export function parseGlobalWeeklyTsv(text, { limit = 10, week = '' } = {}) {
  const rows = Array.isArray(text) ? text : parseTsv(text)
  if (!rows.length) throw new Error('Netflix 全球 Top10 TSV 为空')
  const wantedWeek = week || rows.reduce((max, r) => (String(r.week) > max ? String(r.week) : max), '')
  const byCat = new Map()
  for (const row of rows) {
    if (String(row.week) !== wantedWeek) continue
    if (!byCat.has(row.category)) byCat.set(row.category, [])
    byCat.get(row.category).push(row)
  }
  const pickType = (englishCat, nonEnglishCat, mediaType) => {
    const merged = [...(byCat.get(englishCat) || []), ...(byCat.get(nonEnglishCat) || [])].map((row) => ({
      netflix_title: String(row.show_title || '').trim(),
      season_title: String(row.season_title || '').trim(),
      media_type: mediaType,
      views: viewsOf(row),
      official_rank: Number(row.weekly_rank) || 0,
      official_category: row.category,
    })).filter((x) => x.netflix_title)
    merged.sort((a, b) => b.views - a.views || a.official_rank - b.official_rank || a.netflix_title.localeCompare(b.netflix_title, 'en'))
    return merged.slice(0, limit).map((item, i) => ({ ...item, rank: i + 1 }))
  }
  return {
    week_end: wantedWeek,
    movie: pickType('Films (English)', 'Films (Non-English)', 'movie'),
    tv: pickType('TV (English)', 'TV (Non-English)', 'tv'),
  }
}

// 单次流式收集目标五地行（五地历史行数约 2.5 万行，内存可控；绝不收集其余 90 个国家）。
export async function collectCountriesWeeklyStream(stream, { regions = NETFLIX_REGIONS, limit = 10, week = '' } = {}) {
  const targetRows = []
  await parseTsvStream(stream, (row) => {
    const code = String(row.country_iso2 || '').toUpperCase()
    if (!regions.includes(code)) return
    if (row.category !== 'Films' && row.category !== 'TV') return
    targetRows.push({
      region: code,
      media_type: row.category === 'Films' ? 'movie' : 'tv',
      week: String(row.week || ''),
      rank: Number(row.weekly_rank) || 0,
      netflix_title: String(row.show_title || '').trim(),
      season_title: String(row.season_title || '').trim(),
      views: 0,
      official_rank: Number(row.weekly_rank) || 0,
      official_category: row.category,
    })
  })
  return buildCountryCharts(targetRows, { regions, limit, week })
}

export function parseCountriesWeeklyTsv(text, opts = {}) {
  const targetRows = []
  for (const row of parseTsv(text)) {
    const code = String(row.country_iso2 || '').toUpperCase()
    if (!(opts.regions || NETFLIX_REGIONS).includes(code)) continue
    if (row.category !== 'Films' && row.category !== 'TV') continue
    targetRows.push({
      region: code,
      media_type: row.category === 'Films' ? 'movie' : 'tv',
      week: String(row.week || ''),
      rank: Number(row.weekly_rank) || 0,
      netflix_title: String(row.show_title || '').trim(),
      season_title: String(row.season_title || '').trim(),
      views: 0,
      official_rank: Number(row.weekly_rank) || 0,
      official_category: row.category,
    })
  }
  return buildCountryCharts(targetRows, opts)
}

function buildCountryCharts(targetRows, { regions = NETFLIX_REGIONS, limit = 10, week = '' } = {}) {
  let wantedWeek = week
  if (!wantedWeek) {
    const weeks = [...new Set(targetRows.map((r) => r.week))].sort().reverse()
    for (const candidate of weeks) {
      const ok = regions.every((code) => ['movie', 'tv'].every((mt) => targetRows.filter((r) => r.week === candidate && r.region === code && r.media_type === mt && r.rank >= 1 && r.rank <= limit).length >= limit))
      if (ok) { wantedWeek = candidate; break }
    }
    if (!wantedWeek) wantedWeek = weeks[0] || ''
  }
  const out = { week_end: wantedWeek }
  for (const code of regions) {
    out[code] = { movie: [], tv: [] }
    for (const mt of ['movie', 'tv']) {
      out[code][mt] = targetRows
        .filter((r) => r.week === wantedWeek && r.region === code && r.media_type === mt && r.rank >= 1 && r.rank <= limit)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, limit)
        .map((r) => ({ ...r, rank: r.rank }))
    }
  }
  return out
}

// 严格 ISO 日期校验：正则 + UTC 年月日往返一致，拒绝 2026-02-30 这类被 Date 自动进位的伪日期。
export function isValidIsoDate(value) {
  const s = String(value || '')
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (y < 1990 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d && dt.toISOString().slice(0, 10) === s
}

// 阿噗 shows 与榜单媒体类型匹配：优先看独立命名空间字段 tmdb_media（这条 tmdb_id 在 TMDB /movie 还是 /tv 下对上），
// 不盲信 content_kind（anime/documentary 里的剧场版/纪录电影 content_kind 并不是 movie）。
// 老数据 tmdb_media 为空时回退 content_kind：anime/documentary 里只有 1 集或标题含「剧场版/电影版」的可按 movie 两边都试。
export function isAnimeDocMovieLikeRow(row) {
  if (!row || typeof row !== 'object') return false
  const kind = String(row.content_kind || '').trim()
  if (kind !== 'anime' && kind !== 'documentary') return false
  const ep = Number(row.episode_count)
  return (Number.isFinite(ep) && ep > 0 && ep <= 1) || /剧场版|劇場版|电影版|電影版/.test(String(row.title || ''))
}

export function libraryContentKindMatches(mediaType, contentKind, row = null) {
  const tmdbMedia = typeof row === 'string'
    ? (row === 'movie' || row === 'tv' ? row : '')
    : (row && typeof row.tmdb_media === 'string' ? row.tmdb_media.trim() : '')
  if (tmdbMedia === 'movie' || tmdbMedia === 'tv') return tmdbMedia === mediaType
  const kind = String(contentKind || '').trim()
  if (mediaType === 'movie') {
    if (kind === 'movie') return true
    if ((kind === 'anime' || kind === 'documentary') && row && typeof row === 'object' && isAnimeDocMovieLikeRow(row)) return true
    return false
  }
  if (mediaType === 'tv') return kind !== '' && kind !== 'movie'
  return false
}

// 该片库行去 TMDB 搜索时应尝试的媒体命名空间列表。
export function candidateMediaTypesForRow(row) {
  const tmdbMedia = String(row?.tmdb_media || '').trim()
  if (tmdbMedia === 'movie' || tmdbMedia === 'tv') return [tmdbMedia]
  const kind = String(row?.content_kind || row?.kind || '').trim()
  if (kind === 'movie') return ['movie']
  if (isAnimeDocMovieLikeRow({ ...row, content_kind: kind })) return ['movie', 'tv']
  return ['tv']
}

function chineseDigitsToInt(text) {
  const raw = String(text || '')
  if (!raw) return 0
  if (/^\d+$/.test(raw)) return Number(raw)
  const d = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (raw === '十') return 10
  if (raw.includes('十')) {
    const [a, b] = raw.split('十')
    return (a ? d[a] || 0 : 1) * 10 + (b ? d[b] || 0 : 0)
  }
  return d[raw] || 0
}

// 标题清洗：NFKC 统一全半角（含全角冒号/数字），去【】/[]标签、EVA 这类前置英文缩写、「国语/粤语」等语言后缀。
// 返回可供搜索的查询串列表（保留原标题变体 + 去前缀/去后缀变体），比较键由 cleanTitleKey 统一生成。
export function cleanTitleQueries(value) {
  const noBracket = String(value || '').normalize('NFKC')
    .replace(/\[[^\]]*\]/g, ' ').replace(/【[^】]*】/g, ' ').trim()
    .replace(/[：︰]/g, ':')
  const stripLang = (x) => {
    let out = String(x || '').trim()
    const langRe = /^(.*?)\s*(?:[（(]\s*)?(?:台配国语|国语|粤语|普通话|英语|日语|韩语|中字|双语字幕|双语|配音版|国语版|粤语版|港版|台版)(?:\s*[）)])?\s*$/
    for (let i = 0; i < 3; i++) {
      const m = langRe.exec(out)
      if (!m || !m[1].trim()) break
      out = m[1].trim()
    }
    return out
  }
  const stripPrefix = (x) => x.replace(/^[A-Za-z]{2,8}\s+(?=[\u3400-\u9fff])/, '').trim()
  const unifySeasonNum = (x) => x.replace(/第\s*([0-9零一二两三四五六七八九十]+)\s*季/g, (_, n) => `第${chineseDigitsToInt(n)}季`)
  const base = stripLang(noBracket)
  const variants = [base, stripPrefix(base), stripLang(base.replace(/[·・]/g, ' ')), base ]
  const out = []
  for (const v of variants) {
    const q = unifySeasonNum(String(v).replace(/\s+/g, ' ').replace(/\s*:\s*/g, '：').trim())
    if (q && !out.includes(q)) out.push(q)
  }
  return out
}

// 匹配用归一化键：在查询变体基础上去掉标点/空格/「剧场版/电影版」后缀词并统一第N季数字。
export function cleanTitleKey(value) {
  const q = cleanTitleQueries(value)[0] || ''
  return q
    .replace(/[\s:：·・‧•∙,，.。!！?？\-—–_()（）\[\]【】《》<>〈〉「」『』'"“”‘’~～&＆]/g, '')
    .toLowerCase()
}

// 周榜条目的季号：Netflix season_title 形如 "Name: Season 2" / "Season 2" / "第2季"，"N/A" 视为无季号。
export function netflixSeasonNumberOf(item) {
  const st = String(item?.season_title || '').trim()
  if (st && st !== 'N/A') {
    const m = /Season\s*(\d+)|第\s*([0-9零一二两三四五六七八九十]+)\s*季/i.exec(st)
    if (m) return Number(m[1] || chineseDigitsToInt(m[2])) || null
  }
  const raw = String(item?.show_title || item?.netflix_title || '').trim()
  const m2 = /Season\s*(\d+)|第\s*([0-9零一二两三四五六七八九十]+)\s*季\s*$/i.exec(raw)
  if (m2) return Number(m2[1] || chineseDigitsToInt(m2[2])) || null
  return null
}

export function weekPeriodFromEnd(weekEnd) {
  if (!isValidIsoDate(weekEnd)) throw new Error(`非法 Netflix 周期日期: ${weekEnd}`)
  const end = new Date(weekEnd + 'T00:00:00Z')
  const start = new Date(end.getTime() - 6 * 86400000)
  const iso = (d) => d.toISOString().slice(0, 10)
  const startIso = iso(start)
  const endIso = iso(end)
  return { weekStart: startIso, weekEnd: endIso, label: formatPeriodLabel(startIso, endIso) }
}

export function sqlString(value) {
  if (value === null || value === undefined || value === '') return 'NULL'
  return `'${String(value).replace(/'/g, "''")}'`
}

export function sqlInt(value) {
  const n = Number(value)
  return Number.isFinite(n) ? String(Math.round(n)) : 'NULL'
}

// 生成周榜入库 SQL：只追加/替换新 week_start 的行，全部成功插入后才清理非最新期；任何前置失败旧数据不动。
export function buildTop10WeekSql(weekResult) {
  const period = weekPeriodFromEnd(weekResult.period.week_end)
  const statements = []
  for (const region of Object.keys(weekResult.charts)) {
    for (const mediaType of ['movie', 'tv']) {
      const items = weekResult.charts[region]?.[mediaType] || []
      for (const item of items) {
        statements.push(
          `INSERT OR REPLACE INTO netflix_top10_entries(week_start,week_end,region,media_type,rank,netflix_title,season_title,match_status,tmdb_id,show_id,in_library,display_title,poster,updated_at) VALUES(` +
          `${sqlString(period.weekStart)},${sqlString(period.weekEnd)},${sqlString(region)},${sqlString(mediaType)},${sqlInt(item.rank)},` +
          `${sqlString(item.netflix_title)},${sqlString(item.season_title)},${sqlString(item.match_status || 'unmatched')},${item.tmdb_id ? sqlInt(item.tmdb_id) : 'NULL'},` +
          `${item.show_id ? sqlString(item.show_id) : 'NULL'},${item.in_library ? 1 : 0},${sqlString(item.display_title)},${sqlString(item.poster)},${sqlInt(weekResult.fetchedAt)});`
        )
      }
    }
  }
  statements.push(
    `INSERT OR REPLACE INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(${sqlString(period.weekStart)},${sqlString(period.weekEnd)},${sqlString(period.label)},${sqlInt(weekResult.fetchedAt)},${sqlInt(statements.length)});`
  )
  statements.push(`DELETE FROM netflix_top10_entries WHERE week_start<>${sqlString(period.weekStart)};`)
  statements.push(`DELETE FROM netflix_top10_meta WHERE week_start<>${sqlString(period.weekStart)};`)
  return { period, statements }
}

export function formatPeriodLabel(weekStart, weekEnd) {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(weekStart || ''))
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(weekEnd || ''))
  if (!m1 || !m2) return ''
  const sameYear = m1[1] === m2[1]
  return `${Number(m1[1])}年${Number(m1[2])}月${Number(m1[3])}日 – ${sameYear ? `${Number(m2[2])}月${Number(m2[3])}日` : `${Number(m2[1])}年${Number(m2[2])}月${Number(m2[3])}日`}`
}

export function netflixBadgeLabel(badge, names = NETFLIX_REGION_NAMES) {
  const regions = parseNetflixRegions(badge?.regions)
  if (!regions.length) return badge?.original ? 'Netflix 自制' : ''
  return `Netflix：${regions.map((code) => names[code] || code).join(' · ')}`
}

function validProvidersPayload(payload) {
  const providers = payload?.['watch/providers'] ? payload['watch/providers'] : payload
  return !!providers && typeof providers === 'object' && !!providers.results && typeof providers.results === 'object' && !Array.isArray(providers.results)
}

// 批量刷新上架标识：只处理有 tmdb_id 的条目；接口报错或返回结构异常时不调用 saveBadge（旧值保留），并发受控。
// fetchDetail 可在返回对象上附非枚举/普通字段 __mediaType（TMDB 实际命中的是 /movie 还是 /tv），供回填 tmdb_media。
export async function runNetflixBadgeBatch(rows, { fetchDetail, saveBadge, concurrency = 6, onProgress = null } = {}) {
  const list = (rows || []).filter((r) => Number(r?.tmdb_id) > 0)
  const stats = { total: list.length, updated: 0, failed: 0, skipped: (rows || []).length - list.length, errors: [] }
  let next = 0
  let done = 0
  const workers = Array.from({ length: Math.max(1, Math.min(32, Number(concurrency) || 6)) }, async () => {
    while (next < list.length) {
      const row = list[next++]
      try {
        const detail = await fetchDetail(row)
        if (!validProvidersPayload(detail)) throw new Error('TMDB watch/providers 返回结构无效')
        const resolvedMt = detail.__mediaType === 'movie' || detail.__mediaType === 'tv' ? detail.__mediaType : null
        const badge = parseNetflixBadge(detail, null, resolvedMt || row.media_type || row.kind || 'tv')
        const saved = await saveBadge(row, badge, resolvedMt)
        if (saved === false) throw new Error('写入失败')
        stats.updated++
      } catch (error) {
        stats.failed++
        if (stats.errors.length < 200) stats.errors.push({ id: row.id, tmdbId: row.tmdb_id, error: String(error?.message || error).slice(0, 160) })
      }
      done++
      if (onProgress && (done % 100 === 0 || done === list.length)) onProgress(done, list.length, { ...stats })
    }
  })
  await Promise.all(workers)
  return stats
}

// 判断候选 TMDB 条目是否真在 Netflix 上架：检查 flatrate/ads 里的 provider_id=8。
// 给 codes 时只检查这些地区；未给 codes 时检查返回的所有地区（用于全球榜候选核验）。
export function providersHasNetflixRegion(providersPayload, codes = null) {
  const providers = providersPayload?.['watch/providers'] || providersPayload
  const results = providers?.results || {}
  const list = Array.isArray(codes) && codes.length ? codes : Object.keys(results)
  return list.some((code) => {
    const entry = results[code]
    if (!entry) return false
    return [...(entry.flatrate || []), ...(entry.ads || [])].some((p) => Number(p?.provider_id) === NETFLIX_PROVIDER_ID)
  })
}

// ---------- 受控批量入库（管理接口调用，全部参数化写入；周榜整期原子替换） ----------

function assertPlainObjectArray(value, maxLen, name) {
  if (!Array.isArray(value) || !value.length || value.length > maxLen || value.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) {
    throw new Error(`${name} 必须为非空数组且不超过 ${maxLen} 项`)
  }
}

// 只更新 shows 的 netflix_regions / netflix_original / netflix_updated_at（及显式传入时的 tmdb_media），绝不触碰 poster/poster_hd/片名等旧字段。
export async function saveNetflixBadges(env, items, { now = Date.now() } = {}) {
  assertPlainObjectArray(items, 500, 'items')
  const clean = items.map((it) => {
    const id = String(it.id || '').trim()
    if (!id) throw new Error('id 不能为空')
    const codes = it.regions === undefined ? [] : it.regions
    if (!Array.isArray(codes) || codes.some((c) => !NETFLIX_REGIONS.includes(c))) throw new Error('regions 含非法地区码')
    const ordered = NETFLIX_REGIONS.filter((c) => codes.includes(c))
    const tmdbMedia = it.tmdbMedia === 'movie' || it.tmdbMedia === 'tv' ? it.tmdbMedia : ''
    return { id, regions: ordered.join(','), original: it.original === true || it.original === 1 ? 1 : 0, tmdbMedia }
  })
  for (let i = 0; i < clean.length; i += 100) {
    const chunk = clean.slice(i, i + 100)
    await env.DB.batch(chunk.map((it) => env.DB.prepare(
      "UPDATE shows SET netflix_regions=?,netflix_original=?,netflix_updated_at=?,tmdb_media=CASE WHEN ?<>'' THEN ? ELSE tmdb_media END WHERE id=?"
    ).bind(it.regions, it.original, now, it.tmdbMedia, it.tmdbMedia, it.id)))
  }
  return { updated: clean.length }
}

// 一次性/补登 TMDB id 映射：只写 tmdb_id（及显式传入的 tmdb_media），不碰展示与海报字段。
export async function saveNetflixTmdbMap(env, items) {
  assertPlainObjectArray(items, 500, 'items')
  const clean = items.map((it) => {
    const id = String(it.id || '').trim()
    const n = Number(it.tmdbId)
    const tmdbMedia = it.tmdbMedia === 'movie' || it.tmdbMedia === 'tv' ? it.tmdbMedia : ''
    if (!id || !Number.isInteger(n) || n <= 0) throw new Error('tmdbId 必须为正整数且 id 非空')
    return { id, tmdbId: n, tmdbMedia }
  })
  for (let i = 0; i < clean.length; i += 100) {
    const chunk = clean.slice(i, i + 100)
    await env.DB.batch(chunk.map((it) => env.DB.prepare(
      "UPDATE shows SET tmdb_id=?,tmdb_media=CASE WHEN ?<>'' THEN ? ELSE tmdb_media END WHERE id=?"
    ).bind(it.tmdbId, it.tmdbMedia, it.tmdbMedia, it.id)))
  }
  return { updated: clean.length }
}

// 每日刷新标识后重算当前周榜：只更新已存在条目的 show_id/in_library/display_title/poster，不增删条目、不改周期。
export async function relinkNetflixTop10Rows(env, items, { now = Date.now() } = {}) {
  if (!Array.isArray(items) || items.length > 200) throw new Error('relink items 必须是不超过 200 条的数组')
  const stmts = []
  for (const it of items) {
    const weekStart = String(it.weekStart || '')
    if (!isValidIsoDate(weekStart)) throw new Error('relink weekStart 无效')
    if (!NETFLIX_TOP10_REGIONS.includes(it.region)) throw new Error('relink 非法地区')
    if (it.mediaType !== 'movie' && it.mediaType !== 'tv') throw new Error('relink 非法类型')
    const rank = Number(it.rank)
    if (!Number.isInteger(rank) || rank < 1 || rank > 10) throw new Error('relink 非法名次')
    const showId = it.showId ? String(it.showId) : null
    const inLibrary = it.inLibrary && showId ? 1 : 0
    stmts.push(env.DB.prepare(
      'UPDATE netflix_top10_entries SET show_id=?,in_library=?,display_title=?,poster=?,updated_at=? WHERE week_start=? AND region=? AND media_type=? AND rank=?'
    ).bind(inLibrary ? showId : null, inLibrary, String(it.displayTitle || ''), String(it.poster || ''), now,
      weekStart, it.region, it.mediaType, rank))
  }
  for (let i = 0; i < stmts.length; i += 100) {
    await env.DB.batch(stmts.slice(i, i + 100))
  }
  return { updated: items.length }
}

// 周榜整期原子替换：严格日期 + 地区列表（全球+HK/TW/SG/KR/JP/US）×两类型×名次1–10 完整唯一条目校验（全部在写库前完成）；
// 随后单个 env.DB.batch 原子提交，任何校验或写库失败均保留旧期，entry_count 与实际写入行数一致。
export async function saveNetflixTop10Week(env, payload) {
  const p = payload?.period || {}
  const weekStart = String(p.weekStart || '')
  const weekEnd = String(p.weekEnd || '')
  if (!isValidIsoDate(weekStart) || !isValidIsoDate(weekEnd)) throw new Error('period 日期无效（须真实存在的 YYYY-MM-DD）')
  const endMs = Date.parse(weekEnd + 'T00:00:00Z')
  if (new Date(endMs).getUTCDay() !== 0 || endMs - Date.parse(weekStart + 'T00:00:00Z') !== 6 * 86400000) {
    throw new Error('period 必须为周一至周日（weekEnd 为周日）')
  }
  const list = payload?.entries
  const expectedCount = NETFLIX_TOP10_REGIONS.length * 2 * 10
  if (!Array.isArray(list) || list.length !== expectedCount) throw new Error(`周榜条目数必须为 ${expectedCount}，拒绝替换旧期`)
  const seen = new Set()
  const clean = list.map((it) => {
    if (!NETFLIX_TOP10_REGIONS.includes(it.region)) throw new Error('非法榜单地区')
    if (it.mediaType !== 'movie' && it.mediaType !== 'tv') throw new Error('非法榜单类型')
    const rank = Number(it.rank)
    if (!Number.isInteger(rank) || rank < 1 || rank > 10) throw new Error('非法名次')
    const key = `${it.region}|${it.mediaType}|${rank}`
    if (seen.has(key)) throw new Error(`重复榜单键 ${key}，拒绝替换旧期`)
    seen.add(key)
    const title = String(it.netflixTitle || '').trim()
    if (!title) throw new Error('榜单英文片名不能为空')
    const tmdbId = Number(it.tmdbId) > 0 ? Math.round(Number(it.tmdbId)) : null
    const showId = it.showId ? String(it.showId) : null
    return {
      region: it.region, mediaType: it.mediaType, rank, netflixTitle: title,
      seasonTitle: String(it.seasonTitle || ''), matchStatus: String(it.matchStatus || (tmdbId ? 'matched' : 'unmatched')),
      tmdbId, showId, inLibrary: it.inLibrary && showId ? 1 : 0,
      displayTitle: String(it.displayTitle || title), poster: String(it.poster || ''),
    }
  })
  if (seen.size !== expectedCount) throw new Error('周榜键不完整，拒绝替换旧期')
  const fetchedAt = Number(payload.fetchedAt) || Date.now()
  const label = String(p.label || formatPeriodLabel(weekStart, weekEnd))
  const sqlInsert = 'INSERT OR REPLACE INTO netflix_top10_entries(week_start,week_end,region,media_type,rank,netflix_title,season_title,match_status,tmdb_id,show_id,in_library,display_title,poster,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
  const stmts = [
    env.DB.prepare('DELETE FROM netflix_top10_entries WHERE week_start=?').bind(weekStart),
    ...clean.map((it) => env.DB.prepare(sqlInsert).bind(
      weekStart, weekEnd, it.region, it.mediaType, it.rank, it.netflixTitle, it.seasonTitle, it.matchStatus,
      it.tmdbId, it.showId, it.inLibrary, it.displayTitle, it.poster, fetchedAt
    )),
    env.DB.prepare('INSERT OR REPLACE INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(?,?,?,?,?)')
      .bind(weekStart, weekEnd, label, fetchedAt, clean.length),
    env.DB.prepare('DELETE FROM netflix_top10_entries WHERE week_start<>?').bind(weekStart),
    env.DB.prepare('DELETE FROM netflix_top10_meta WHERE week_start<>?').bind(weekStart),
  ]
  await env.DB.batch(stmts)
  return { weekStart, weekEnd, count: clean.length }
}
