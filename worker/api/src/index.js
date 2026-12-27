// kanju-api —— Cloudflare Worker 版片源服务（D1）
import { syncOnce, syncSingleShow } from './sync.js'
import { handleTmdbImage } from './poster-images.js'
import { netflixFromRow, formatPeriodLabel, NETFLIX_TOP10_REGIONS, NETFLIX_REGION_NAMES, saveNetflixBadges, saveNetflixTmdbMap, saveNetflixTop10Week, relinkNetflixTop10Rows, libraryContentKindMatches } from './netflix.js'
import { syncHomeFeed, syncHotRanks } from './feed-sync.js'
import { createCountedFetch, inspectHlsResource } from './playback-probe.js'
import { mediaDimensions, readBounded } from './media-dimensions.js'
import { isSoftProbeFailure, probeCandidates, probeStatus, selectPlayable } from './source-selection.js'
import { createProbeBudget, fastPlayBudgets } from './probe-budget.js'
import { orderLines, qualityRank, compareLinePriority, linePriorityRank, isOfficial1080, isPremiumOrOverseas } from './line-order.js'
import { issuePlaybackAttempt, verifyPlaybackAttempt } from './playback-attempt.js'
import { applyOriginDefault, loadOriginDefault, markOriginDefault, mergeOriginRetry, pickOriginDefaultEpisode, planOriginRetry } from './origin-default.js'
import { lineKey, matchesLineKey, parseLineKey } from './line-key.js'
import { createThrottle } from './throttle.js'
import { GUEST_POOL_META_KEY, parseGuestPool, serializeGuestPool, pickUsableGuest, markGuestExhausted, isGuestExhaustedText, effectiveHealthVerdict } from './guest-pool.js'
import { isUsableCachedUrl, parseSqliteTimestamp } from './signed-url.js'
import { isEpisodesStale } from './episode-freshness.js'
import { syncEpisodes } from './episodes.js'
import { mergeEpisodes, officialEpisodeCount } from './episode-merge.js'
import { cleanLabel, detailRow, kindsForType, maccmsEmptyList, maccmsEmptyTvbox, maccmsList, maccmsTvbox, parseTvPath, playUrlFor, secretEqual } from './maccms.js'
import { searchFilter, readKindTotal, queryHeatRows } from './catalog-query.js'
import { kindsForCat, typeIdForKind } from './content-kind.js'
import { resolveShowId, findMergedLine, mergeShowAfterIngest, NOT_HIDDEN_SHOW_SQL, readVisibleKindTotal, hiddenSecondaryCount, loadShowMergeMap } from './show-merge.js'
// 契约与本地 server/proxy.mjs 一致：/api/health /api/list /api/show /api/lines /api/play /api/audit /api/progress
const SITE = 'https://kanju32.com'
const BUILD = 'dianyingtiantang-v2026.11.12.3-worker-flag-fix-46f791897b69-web'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const PROVIDER_PRIORITY = ['hongniu','xinlang','hhzy','subo','jinying','jszy','iqiyi','mdzy','xigua','wsyzy','ikun','bfzy','uku','dytt','maotai','wujin','maoyan','zuida','niuniu','zy360','ffzy','suoni','yyzy1080']
const priorityOf = (p) => {
  const i = PROVIDER_PRIORITY.indexOf(p)
  return i < 0 ? 90 : i
}
const AREA_GROUPS = {
  cn: ['中国大陆'],
  kr: ['韩国'],
  jp: ['日本'],
  west: [
    '美国', '英国', '加拿大', '澳大利亚', '欧美', '欧洲',
    '法国', '德国', '意大利', '西班牙', '俄罗斯', '爱尔兰', '新西兰',
    '瑞典', '丹麦', '挪威', '芬兰', '荷兰', '比利时', '奥地利', '瑞士',
    '葡萄牙', '波兰', '捷克', '希腊', '土耳其', '以色列', '冰岛',
    '卢森堡', '罗马尼亚', '匈牙利', '保加利亚', '乌克兰',
  ],
}
const isOfficial = (p) => /^(official|bytevod|bytedance)/i.test(String(p || ''))

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'access-control-max-age': '86400',
}
const json = (data, status = 200, cacheControl = 'no-store') =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': cacheControl } })

const defaultCache = () => (typeof caches !== 'undefined' && caches?.default ? caches.default : null)

// 目录缓存代次：片库同步后写入新的 epoch 并更新内存，所有列表/首页缓存键带 cv，立即失效旧缓存。
let catalogCacheEpochMemo = { value: null, at: 0 }
async function getCatalogCacheEpoch(env) {
  const now = Date.now()
  if (catalogCacheEpochMemo.value !== null && now - catalogCacheEpochMemo.at < 10_000) return catalogCacheEpochMemo.value
  const row = await dbFirst(env, "SELECT value FROM meta WHERE key='catalog_cache_epoch'").catch(() => null)
  const value = String(row?.value || '1')
  catalogCacheEpochMemo = { value, at: now }
  return value
}
async function bumpCatalogCacheEpoch(env) {
  const value = String(Date.now())
  catalogCacheEpochMemo = { value, at: Date.now() }
  await dbRun(env, "INSERT INTO meta(key,value,updated_at) VALUES('catalog_cache_epoch',?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", value).catch(() => {})
}

// 苹果CMS v10 兼容层：路径 /tv/<key>/...。密钥只从路径读取，D1 只读；
// list/detail 不调上游，只有 /play 才走现有 playUrl（进而可能用 CN 中转）。
function maccmsOrigin(request) {
  try { return new URL(request.url).origin } catch { return '' }
}

async function maccmsVod(env, u, request, tv, ctx) {
  const ac = String(u.searchParams.get('ac') || 'list').toLowerCase()
  const ids = String(u.searchParams.get('ids') || '').trim()
  // ac=detail/videolist 带 ids 时查详情；不带 ids 时是 FongMi site.type=1 的分类/列表请求。
  if ((ac === 'detail' || ac === 'videolist') && ids) return maccmsDetail(env, u, request, tv, ctx)
  const page = Math.max(1, Number(u.searchParams.get('pg') || 1) || 1)
  const limit = 60
  const t = String(u.searchParams.get('t') || '').trim()
  const wd = String(u.searchParams.get('wd') || '').trim().slice(0, 100)
  let kinds = null
  if (t) {
    kinds = kindsForType(t)
    if (!kinds) return maccmsEmptyList(page, limit)
  }
  const offset = (page - 1) * limit
  // 非搜索苹果CMS列表对所有用户一致：Cache API 缓存 5 分钟，片库同步通过 cv 立即失效。
  const cache = defaultCache()
  const cacheUrl = new URL(request.url)
  cacheUrl.search = ''
  if (t) cacheUrl.searchParams.set('t', t)
  cacheUrl.searchParams.set('pg', String(page))
  cacheUrl.searchParams.set('cv', await getCatalogCacheEpoch(env))
  cacheUrl.searchParams.set('v', 'r3b')
  const cacheKey = new Request(cacheUrl.toString(), { headers: { accept: 'application/json' } })
  if (!wd && cache) {
    const hit = await cache.match(cacheKey).catch(() => null)
    if (hit) return hit.json()
  }
  const select = 'id,title,year,content_kind,poster,backdrop,remarks,area,language,actors,directors,description,genres,episode_count,updated_at,heat_value,updated_ts,netflix_regions,netflix_original'
  let total = 0
  let rows = []
  if (wd) {
    // 搜索：原 LIKE 条件（FTS5 trigram 预筛）+ 片名包含（忽略空格/大小写）+ 首字母包含/全拼前缀。
    // 排序：片名直中在前、拼音/其他命中在后，组内保持原热度排序；total 用窗口计数保证精确。
    const sf = searchFilter(wd, ['title', 'aliases', 'genres', 'actors', 'description'], { pinyin: true })
    const conds = []
    const args = []
    if (kinds) { conds.push(`content_kind IN (${kinds.map(() => '?').join(',')})`); args.push(...kinds) }
    conds.push(NOT_HIDDEN_SHOW_SQL)
    conds.push(sf.sql)
    args.push(...sf.args)
    const fetched = await dbAll(
      env,
      `SELECT ${select}, COUNT(*) OVER() AS __total FROM shows WHERE ${conds.join(' AND ')}
       ORDER BY ${sf.groupRankSql}, heat_value DESC, updated_ts DESC LIMIT ? OFFSET ?`,
      ...args,
      ...sf.groupRankArgs,
      limit,
      offset
    ).catch(() => [])
    rows = fetched.slice(0, limit).map((row) => {
      const { __total, ...rest } = row
      return rest
    })
    if (fetched.length) total = Number(fetched[0].__total) || rows.length
    else total = Number((await dbFirst(env, `SELECT COUNT(*) n FROM shows WHERE ${conds.join(' AND ')}`, ...args).catch(() => null))?.n || 0)
  } else {
    // 非搜索总数读 stats 表（stats 不可用时才回退 COUNT(*)）。
    const kindFilter = kinds ? ` WHERE content_kind IN (${kinds.map(() => '?').join(',')}) AND ${NOT_HIDDEN_SHOW_SQL}` : ` WHERE ${NOT_HIDDEN_SHOW_SQL}`
    const kindArgs = kinds || []
    total = (await readVisibleKindTotal(env, kinds, readKindTotal))
      ?? Number((await dbFirst(env, `SELECT COUNT(*) n FROM shows${kindFilter}`, ...kindArgs).catch(() => null))?.n || 0)
    rows = await queryHeatRows(env, { select, kinds, extraWhere: NOT_HIDDEN_SHOW_SQL, offset, limit })
  }
  const body = maccmsList({ rows, total, page, limit })
  if (!wd && cache) {
    await cache.put(cacheKey, new Response(JSON.stringify(body), {
      status: 200,
      headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' },
    })).catch(() => {})
  }
  return body
}

function sourceKindOf(row) {
  if (String(row?.kind || '').toLowerCase() === 'mp4') return 'mp4'
  let path = ''
  try { path = new URL(String(row?.url || '')).pathname } catch { path = String(row?.url || '') }
  return /\.mp4$/i.test(path) ? 'mp4' : 'hls'
}

// 默认线路的返回后缀：优先用 playUrl 实际探测后落库的 play_format_cache；
// 其次按原站默认对照表命中的线路；再次按现有选线规则从已落盘 sources 推断；
// 推断不出来（没有可用记录/探测失败）保持原来的 .m3u8，不做任何上游探测。
function buildDefaultExtMap(episodes, usableRows, stats, originDefault, formatRows = []) {
  const map = new Map()
  for (const row of formatRows) {
    if (row.line_key === 'default' && (row.ext === 'mp4' || row.ext === 'm3u8')) map.set(Number(row.ep_idx), row.ext)
  }
  const rowsByEp = new Map()
  for (const row of usableRows) {
    if (String(row.status || 'ok') !== 'ok' || !String(row.url || '')) continue
    const idx = Number(row.ep_idx)
    if (!rowsByEp.has(idx)) rowsByEp.set(idx, [])
    rowsByEp.get(idx).push(row)
  }
  for (const ep of episodes) {
    const idx = Number(ep.idx)
    if (map.has(idx)) continue
    const rows = rowsByEp.get(idx) || []
    if (!rows.length) continue
    const od = rows.find((row) => originDefault?.provider && row.provider === originDefault.provider && String(row.label ?? '') === String(originDefault.label ?? ''))
    if (od) { map.set(idx, sourceKindOf(od)); continue }
    // 与 playFromVerifiedSources 的选线口径一致：已验证记录按 checked_at 倒序，质量优先用实测值，否则按标签推断。
    const ordered = [...rows].sort((a, b) => String(b.checked_at || '').localeCompare(String(a.checked_at || '')))
    const candidates = ordered.map((row) => ({
      provider: row.provider,
      label: row.label || row.provider,
      url: row.url,
      kind: sourceKindOf(row),
      quality: Number(row.quality) || qualityRank(row.label),
      ok: true,
      originDefault: false,
      stats: stats.get(String(row.provider)),
    }))
    const chosen = selectPlayable(candidates, {})
    if (chosen) map.set(idx, chosen.kind === 'mp4' ? 'mp4' : 'm3u8')
  }
  return map
}

async function maccmsDetail(env, u, request, tv, ctx) {
  const rawIds = [...new Set(String(u.searchParams.get('ids') || '').split(',').map((id) => id.trim()).filter(Boolean))].slice(0, 20)
  if (!rawIds.length) return { code: 1, msg: '数据详情', page: 1, pagecount: 0, limit: 20, total: 0, list: [] }
  const origin = maccmsOrigin(request)
  const ids = []
  for (const rawId of rawIds) {
    const mapped = await resolveShowId(env, rawId)
    if (!ids.includes(mapped)) ids.push(mapped)
  }
  const rows = await dbAll(
    env,
    `SELECT id,title,year,content_kind,poster,backdrop,remarks,area,language,actors,directors,description,genres,episode_count,updated_at,synced_at,fetched_at,netflix_regions,netflix_original
     FROM shows WHERE id IN (${ids.map(() => '?').join(',')})`,
    ...ids
  ).catch(() => [])
  const byId = new Map(rows.map((row) => [String(row.id), row]))
  const list = []
  for (const id of ids) {
    const show = byId.get(id)
    if (!show) continue
    const [episodes, sources, mergedSources, health, statsRows, formatRows, originDefault] = await Promise.all([
      dbAll(env, 'SELECT idx,number,title FROM episodes WHERE show_id=? ORDER BY idx', id).catch(() => []),
      // 只取已落盘且状态正常的线路。需要 Referer/请求头的线路在探测时已失败，不会以 ok 落盘；
      // 这里不逐集解析，也不补全缺失的集。
      dbAll(env, "SELECT provider,label,ep_idx,kind,url,status,quality,checked_at FROM sources WHERE show_id=? AND status='ok' AND url IS NOT NULL AND url<>'' AND TRIM(COALESCE(label,''))<>'' ORDER BY ep_idx", id).catch(() => []),
      dbAll(env, "SELECT provider,label,ep_idx,kind,url,status,quality,checked_at FROM merged_sources WHERE show_id=? AND status='ok' AND url IS NOT NULL AND url<>'' AND TRIM(COALESCE(label,''))<>'' ORDER BY ep_idx", id).catch(() => []),
      dbAll(env, 'SELECT provider,verdict FROM provider_health WHERE show_id=?', id).catch(() => []),
      dbAll(env, 'SELECT provider,successes,failures,successes+failures total FROM provider_playback_stats WHERE show_id=?', id).catch(() => []),
      dbAll(env, 'SELECT ep_idx,line_key,ext FROM play_format_cache WHERE show_id=?', id).catch(() => []),
      loadOriginDefault(env, id),
    ])
    const blocked = new Set(health.filter((row) => ['dup', 'member'].includes(String(row.verdict || ''))).map((row) => String(row.provider)))
    const usable = [...sources, ...mergedSources].filter((row) => !blocked.has(String(row.provider)))
    const stats = new Map(statsRows.map((row) => [String(row.provider), row]))
    const defaultExtByEp = buildDefaultExtMap(episodes, usable, stats, originDefault, formatRows)
    list.push(detailRow(show, episodes, usable, origin, tv.key, stats, { defaultExtByEp }))
    // 集数表超过 6 小时才在后台刷新；不挡本次返回。
    if (ctx?.waitUntil) scheduleEpisodeRefreshIfStale(env, id, ctx, show)
  }
  return { code: 1, msg: '数据详情', page: 1, pagecount: list.length ? 1 : 0, limit: 20, total: list.length, list }
}

// /api/lines 与 /tv/<key>/lines 共用：按集解析上游线路、合并对照表默认项并排序。
async function episodeLineData(env, request, showId, idx, owner = '') {
  let ep = await dbFirst(env, 'SELECT * FROM episodes WHERE show_id=? AND idx=?', showId, idx).catch(() => null)
  if (!ep) {
    const page = await fetchJson(env, `/v1/catalog/${showId}/episodes?limit=48&offset=0`)
    const item = (page.episodes || [])[idx]
    if (item?.token) ep = { token: item.token, number: item.number ?? idx + 1 }
  }
  if (!ep) return { notFound: true }
  let rv = null
  let note = ''
  try {
    rv = await resolveEpisode(env, ep, undefined, owner)
  } catch (e) {
    const msg = String(e.body || e.message || '')
    if (/level_required|等级不足/.test(msg)) note = '该集需要更高等级或会员'
    else if (/playback_user_session_required|login_required/.test(msg)) note = '该集为会员片源'
    else throw e
  }
  let lines = []
  let health = new Map()
  let successfulProviders = new Map()
  if (rv) {
    health = await healthMap(env, showId)
    successfulProviders = new Map((await dbAll(env, `SELECT p.provider,p.successes,p.failures,p.successes+p.failures total,MAX(s.quality) quality
      FROM provider_playback_stats p LEFT JOIN sources s ON s.show_id=p.show_id AND s.provider=p.provider
      WHERE p.show_id=? GROUP BY p.provider`, showId).catch(() => [])).map((row) => [row.provider, row]))
    lines = orderLines(await applyOriginDefault(env, showId, lineOptions(rv)), successfulProviders)
    // 合并进来的副条目线路追加在主条目线路后面（仅该集有落盘直链的线路）。
    const mergedRows = await dbAll(env, "SELECT provider,label,url,kind,quality FROM merged_sources WHERE show_id=? AND ep_idx=? AND status='ok' AND url IS NOT NULL AND url<>'' AND TRIM(COALESCE(label,''))<>'' ORDER BY provider, label", showId, Number(idx)).catch(() => [])
    for (const row of mergedRows) {
      const key = lineKey(row.provider, row.label)
      if (lines.some((l) => lineKey(l.provider, l.label) === key)) continue
      lines.push({
        provider: row.provider,
        label: row.label,
        url: row.url,
        kind: row.kind || (/\.mp4(\?|$)/i.test(row.url) ? 'mp4' : 'hls'),
        group: 'normal',
        priority: 100,
        originDefault: false,
        quality: Number(row.quality) || qualityRank(row.label),
        stats: successfulProviders.get(row.provider),
      })
    }
  }
  return { ep, rv, note, lines, health, successfulProviders }
}

function directMediaFields(url) {
  const raw = String(url || '')
  if (!raw) return {}
  let path = raw
  try { path = new URL(raw).pathname } catch { }
  if (/\.mp4$/i.test(path)) return { mp4: raw }
  if (/\.m3u8$/i.test(path)) return { m3u8: raw }
  return {}
}

async function handleTvRequest(request, env, ctx, u, tv) {
  if (!tv || tv.kind === 'invalid') return json({ error: 'not found' }, 404)
  const keyOk = await secretEqual(tv.key, env.TVBOX_KEY)
  if (tv.kind === 'vod') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405)
    if (!keyOk) return json({ error: 'unauthorized' }, 401)
    try { return json(await maccmsVod(env, u, request, tv, ctx)) } catch { return json(maccmsEmptyList()) }
  }
  if (tv.kind === 'netflix_top10') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405)
    if (!keyOk) return json({ error: 'unauthorized' }, 401)
    try { return json({ ...await netflixTop10Payload(env, maccmsOrigin(request)), code: 1 }) } catch { return json({ code: 0, object: 'netflix-top10', available: false, message: '周榜暂不可用' }, 200) }
  }
  if (tv.kind === 'tvbox') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405)
    if (!keyOk) return json({ error: 'unauthorized' }, 401)
    return json(maccmsTvbox(maccmsOrigin(request), tv.key))
  }
  if (tv.kind === 'lines') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405)
    if (!keyOk) return json({ error: 'unauthorized' }, 401)
    const rawShowId = String(u.searchParams.get('show') || '').trim()
    const showId = await resolveShowId(env, rawShowId)
    const rawEp = Number(u.searchParams.get('ep') || 0)
    const idx = Number.isInteger(rawEp) && rawEp >= 0 ? rawEp : 0
    if (!showId || !Number.isInteger(rawEp) || rawEp < 0) return json({ error: 'bad lines query' }, 400)
    try {
      const data = await episodeLineData(env, request, showId, idx, '')
      if (data.notFound) return json({ object: 'lines', showId, idx, episodeNumber: 0, options: [], note: '没有这一集' })
      const episodeNumber = data.rv?.current_episode?.episode_number ?? data.ep?.number ?? idx + 1
      if (data.note) return json({ object: 'lines', showId, idx, episodeNumber, options: [], note: data.note })
      const origin = maccmsOrigin(request)
      const formatRows = await dbAll(env, 'SELECT line_key,ext FROM play_format_cache WHERE show_id=? AND ep_idx=?', showId, idx).catch(() => [])
      const formatMap = new Map(formatRows.map((row) => [String(row.line_key), String(row.ext)]))
      const options = data.lines.map((l) => {
        const rawLabel = String(l.label ?? '')
        const lineKeyValue = lineKey(l.provider, rawLabel)
        const media = directMediaFields(l.url)
        const ext = media.mp4 || l.kind === 'mp4' || formatMap.get(lineKeyValue) === 'mp4' ? 'mp4' : 'm3u8'
        return {
          provider: l.provider,
          label: cleanLabel(rawLabel),
          lineKey: lineKeyValue,
          group: l.group,
          originDefault: !!l.originDefault,
          ...media,
          playUrl: playUrlFor(origin, tv.key, showId, idx, lineKeyValue, ext),
        }
      })
      return json({ object: 'lines', showId, idx, episodeNumber, options })
    } catch {
      return json({ object: 'lines', showId, idx, episodeNumber: 0, options: [], note: '线路获取失败' }, 502)
    }
  }
  if (tv.kind === 'play') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405)
    if (!keyOk) return json({ error: 'unauthorized' }, 401)
    if (!tv.show || !Number.isInteger(tv.ep) || tv.ep < 0) return json({ error: 'bad play path' }, 400)
    try {
      const isDefault = tv.line === 'default'
      const line = isDefault ? '' : tv.line
      // 用户指定了具体线路时必须严格匹配该 lineKey，失败就报错；只有「默认」允许按网站规则自动选线/回退。
      const out = await playUrlWithMapping(env, tv.show, tv.ep, line, 0, '', !isDefault, '', ctx, !isDefault)
      if (!out?.url) return json({ error: 'play unavailable' }, 502)
      await recordPlayFormat(env, out.showId || tv.show, tv.ep, line, out)
      if (!/^https:\/\//i.test(out.url)) return json({ error: 'play unavailable', reason: 'insecure_upstream' }, 502)
      return new Response(null, { status: 302, headers: { ...CORS, location: out.url, 'cache-control': 'no-store' } })
    } catch { return json({ error: 'play unavailable' }, 502) }
  }
  return json({ error: 'not found' }, 404)
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const sha = async (value) => {
  const bytes = value instanceof ArrayBuffer || ArrayBuffer.isView(value)
    ? value
    : new TextEncoder().encode(String(value))
  return hex(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 16)
}

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)))
}

function safeEqual(a, b) {
  const left = new TextEncoder().encode(String(a))
  const right = new TextEncoder().encode(String(b))
  if (left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i]
  return diff === 0
}

// 节流只保存槽位时间戳数值、不跨请求保存 Promise（旧 gate Promise 链会触发
// Cloudflare 的 "This promise was created by a request that has since ended"）。
const throttle = createThrottle(120)

// 主中转降级记录（只存数字时间戳，不存 Promise——跨请求 Promise 会被 Cloudflare 判为失效）。
// 主中转最近 60 秒内失败过（或单跳超 2.5 秒连续两次）：新请求直接先走 URL2，60 秒后恢复先主后客。
const RELAY_PRIMARY_COOLDOWN_MS = 60_000
const RELAY_SLOW_MS = 2500
let relayPrimaryFailsAt = 0
let relayPrimarySlowAt = 0
let relayPrimarySlowCount = 0
function recordRelayPrimarySlow() {
  relayPrimarySlowCount += 1
  if (relayPrimarySlowCount >= 2 && !relayPrimarySlowAt) relayPrimarySlowAt = Date.now()
}
function clearRelayPrimarySlow() {
  relayPrimarySlowCount = 0
  relayPrimarySlowAt = 0
}
export function resetRelayHealth() {
  relayPrimaryFailsAt = 0
  relayPrimarySlowAt = 0
  relayPrimarySlowCount = 0
}

export async function signedFetch(env, path, { method = 'GET', body, cookie = '', timeout = 20000, signal, budget } = {}) {
  const u = new URL(path, SITE)
  const ts = String(Date.now())
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
  const headers = {
    'x-ai-movie-client-name': 'dianyingtiantang-frontend',
    'x-ai-movie-client-version': '1.0.0',
    'x-ai-movie-protocol-version': '2026-07-05.library-v2.playback-v1',
    'x-ai-movie-build-version': BUILD,
    'x-ai-movie-timestamp': ts,
    'x-ai-movie-nonce': nonce,
    'x-ai-movie-signature': await hmacHex(env.KJ_SECRET, `${method}\n${u.pathname}${u.search}\n${ts}\n${nonce}`),
    accept: 'application/json',
    'accept-language': 'zh-CN,zh;q=0.9',
  }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (cookie) headers.cookie = cookie
  if (budget && !budget.canSpend(1)) throw new Error('probe_budget_exceeded')
  if (budget) budget.spend(1)
  const reqBody = body === undefined ? undefined : JSON.stringify(body)
  const relaySignal = () => signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout)
  // kanju32（CloudFront）按国家封锁，只放国内 IP。配了 CN_RELAY_URL 时经阿里云函数计算（深圳）国内出口转发解析请求；视频不走这里。
  if (env.CN_RELAY_URL && env.CN_RELAY_KEY) {
    const relayUrls = [env.CN_RELAY_URL, env.CN_RELAY_URL2].filter(Boolean)
    // 主中转最近 60 秒内失败：本请求直接先走备用（URL2）。测试里用 resetRelayHealth() 清记录。
    const relayCooling = relayUrls.length > 1 && (
      (relayPrimaryFailsAt > 0 && Date.now() - relayPrimaryFailsAt < RELAY_PRIMARY_COOLDOWN_MS)
      || (relayPrimarySlowAt > 0 && Date.now() - relayPrimarySlowAt < RELAY_PRIMARY_COOLDOWN_MS)
    )
    const ordered = relayCooling ? [...relayUrls].reverse() : relayUrls
    let primaryError
    for (const relayUrl of ordered) {
      const isPrimary = relayUrl === env.CN_RELAY_URL && relayUrls.length > 1
      const startedAt = Date.now()
      try {
        const rr = await fetch(relayUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-relay-key': env.CN_RELAY_KEY },
          body: JSON.stringify({ url: u.toString(), method, headers, body: reqBody, timeout }),
          signal: relaySignal(),
        })
        const data = await rr.json().catch(() => ({}))
        if (!rr.ok || typeof data.status !== 'number') throw new Error(`cn_relay_failed ${rr.status} ${data.error || ''}`)
        // 单跳超过 2.5 秒：记一次慢，连续两次就算主中转降级（60 秒内先走备用）。
        if (isPrimary) {
          if (Date.now() - startedAt > RELAY_SLOW_MS) recordRelayPrimarySlow()
          else clearRelayPrimarySlow()
        }
        return { status: data.status, text: data.text || '', cookies: data.cookies || [] }
      } catch (error) {
        if (isPrimary) { relayPrimaryFailsAt = Date.now(); clearRelayPrimarySlow() }
        if (relayUrls.length === 1) throw error
        if (!primaryError) {
          primaryError = error
          continue
        }
        throw new Error(`cn_relay_failed primary=${primaryError.message} backup=${error.message}`)
      }
    }
  }
  const sig = relaySignal()
  const res = await fetch(u, {
    method,
    headers,
    body: reqBody,
    redirect: 'manual',
    signal: sig,
  })
  const text = await res.text()
  return { status: res.status, text, cookies: res.headers.getSetCookie?.() || [] }
}

async function fetchJson(env, path) {
  await throttle()
  const r = await signedFetch(env, path)
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status} ${r.text.slice(0, 100)}`)
  return JSON.parse(r.text)
}

async function dbFirst(env, sql, ...args) {
  return env.DB.prepare(sql).bind(...args).first()
}
async function dbAll(env, sql, ...args) {
  const r = await env.DB.prepare(sql).bind(...args).all()
  return r.results || []
}
async function dbRun(env, sql, ...args) {
  return env.DB.prepare(sql).bind(...args).run()
}

// 匿名访客会话池（官方 1080P 必需）。旧实现全站共用 meta 里固定的 anon_id，
// 该访客的播放词元额度耗光后所有官方线永远 402。现在：访客存在 meta guest_pool_v1，
// 匿名用户共用池中可用条目，登录用户按 owner 各自绑一个上游访客；额度耗尽
// （playback_token_insufficient/level_required）就标记耗尽并用新 anonymous_id 重建。
// 模块级只按 env 缓存池子的「值」（WeakMap<env, entry[]>），不缓存任何 Promise。
const guestPoolByEnv = new WeakMap()
async function loadGuestPool(env, timing = null, io = null) {
  const cached = guestPoolByEnv.get(env)
  if (cached) return cached
  let d1Ms = 0
  let pool = []
  let queryStartedAt = timing ? Date.now() : 0
  const pooled = await dbFirst(env, `SELECT value FROM meta WHERE key='${GUEST_POOL_META_KEY}'`).catch(() => null)
  if (timing) d1Ms += Date.now() - queryStartedAt
  pool = parseGuestPool(pooled?.value)
  if (!pool.length) {
    queryStartedAt = timing ? Date.now() : 0
    const legacyCookie = (await dbFirst(env, "SELECT value FROM meta WHERE key='guest_cookie'").catch(() => null))?.value
    if (timing) d1Ms += Date.now() - queryStartedAt
    queryStartedAt = timing ? Date.now() : 0
    const legacyAnon = (await dbFirst(env, "SELECT value FROM meta WHERE key='anon_id'").catch(() => null))?.value
    if (timing) d1Ms += Date.now() - queryStartedAt
    if (legacyCookie) pool = [{ anon: legacyAnon || '', cookie: legacyCookie, owner: '', createdAt: 0 }]
  }
  guestPoolByEnv.set(env, pool)
  if (io) io.d1Ms = (io.d1Ms || 0) + d1Ms
  if (timing) timing({ phase: 'd1', ms: d1Ms, operation: 'guest_pool' })
  return pool
}
async function saveGuestPool(env, pool) {
  guestPoolByEnv.set(env, pool)
  await dbRun(env, `INSERT INTO meta(key,value,updated_at) VALUES('${GUEST_POOL_META_KEY}',?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`, serializeGuestPool(pool)).catch(() => {})
}
async function createGuest(env, owner, budget, timing = null, io = null) {
  // 每次新建都用全新 anonymous_id——旧代码复用 meta 里固定的 anon_id，force 刷新也是同一个额度。
  const anon = 'web_' + crypto.randomUUID()
  const res = await signedFetch(env, '/v1/users/anonymous', { method: 'POST', body: { anonymous_id: anon }, budget })
  if (res.status < 200 || res.status >= 300) throw new Error(`访客会话失败 HTTP ${res.status}`)
  const pick = res.cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('ai_movie_session=') && c.length > 18)
  if (!pick) throw new Error('访客会话失败：没有 cookie')
  const entry = { anon, cookie: pick, owner: String(owner || ''), createdAt: Date.now() }
  const pool = [...(await loadGuestPool(env, timing, io)), entry]
  await saveGuestPool(env, pool)
  return pick
}
async function markGuestExhaustedByCookie(env, cookie) {
  if (!cookie) return
  const pool = await loadGuestPool(env)
  if (!pool.some((e) => e.cookie === cookie && !e.exhausted)) return
  await saveGuestPool(env, markGuestExhausted(pool, cookie)).catch(() => {})
}
async function getGuest(env, force = false, _immediate = false, budget, owner = '', timing = null, io = null) {
  const started = timing ? Date.now() : 0
  if (!force) {
    const pool = await loadGuestPool(env, timing, io)
    const picked = pickUsableGuest(pool, owner)
    if (picked) {
      timing?.({ phase: 'guest', ms: Date.now() - started })
      return picked.cookie
    }
  }
  try { return await createGuest(env, owner, budget, timing, io) }
  finally { timing?.({ phase: 'guest', ms: Date.now() - started }) }
}

// 仅记录数字：resolveTicket 观测到的限流次数（供软熔断在 4s 门控时识别「429 已返回、内部重试在途」，不存 Promise）。
let rateLimitedSeq = 0
const resolveCache = new Map()
async function resolveEpisode(env, ep, budget, owner = '', timing = null) {
  const started = timing ? Date.now() : 0
  const io = timing ? { d1Ms: 0 } : null
  const d1Ms = () => (io ? io.d1Ms : 0)
  const hit = resolveCache.get(ep.token)
  if (hit && Date.now() - hit.at < 60_000) {
    timing?.({ phase: 'resolveEpisode', ms: Date.now() - started, d1Ms: d1Ms(), retries: 0, cache: true })
    return hit.value
  }
  let attempts = 1
  let emitted = false
  const emitResolve = (extra = {}) => {
    if (!timing || emitted) return
    emitted = true
    timing({ phase: 'resolveEpisode', ms: Date.now() - started, d1Ms: d1Ms(), cache: false, ...extra })
  }
  try {
    await throttle()
    let cookie = await getGuest(env, false, false, budget, owner, timing, io).catch(() => '')
    let r = await signedFetch(env, `/v1/playback/resolve/${ep.token}?view=compact`, { cookie, budget })
    const exhausted = isGuestExhaustedText(r.text) || r.status === 402
    const sessionRequired = r.status === 401 && /playback_user_session_required/.test(r.text)
    if (exhausted || sessionRequired) {
      if (exhausted) await markGuestExhaustedByCookie(env, cookie)
      cookie = await getGuest(env, true, true, budget, owner, timing, io).catch(() => '')
      attempts++
      r = await signedFetch(env, `/v1/playback/resolve/${ep.token}?view=compact`, { cookie, budget })
      if (isGuestExhaustedText(r.text) || r.status === 402) await markGuestExhaustedByCookie(env, cookie)
    }
    if (r.status < 200 || r.status >= 300) {
      const err = new Error(`HTTP ${r.status} ${r.text.slice(0, 140)}`)
      err.body = r.text
      emitResolve({ retries: Math.max(0, attempts - 1), result: 'error', reason: `http_${r.status}` })
      throw err
    }
    const value = JSON.parse(r.text)
    // 纯数据缓存（TTL 60s，key=ep.token，不存 Promise）：容量封顶 200 条，先进先出淘汰最旧条目防无限增长。
    if (resolveCache.size >= 200) {
      const oldestKey = resolveCache.keys().next().value
      if (oldestKey !== undefined) resolveCache.delete(oldestKey)
    }
    resolveCache.set(ep.token, { at: Date.now(), value })
    emitResolve({ retries: Math.max(0, attempts - 1), result: 'ok' })
    return value
  } catch (error) {
    emitResolve({ retries: Math.max(0, attempts - 1), result: 'error', reason: String(error?.message || error).slice(0, 80) })
    throw error
  }
}

// 原站对 resolve-line 会按会话/IP 限流（实测 Worker 侧曾返回 429），
// 本地客户端有重试，Worker 旧实现一次失败就丢掉整条官方线。这里补上有界重试。
const RESOLVE_RETRY_STATUS = new Set([403, 429, 500, 502, 503, 504])
async function resolveTicket(env, ticket, signal, retries = 1, budget, owner = '', timing = null, line = null) {
  const started = timing ? Date.now() : 0
  const io = timing ? { d1Ms: 0 } : null
  let attempts = 0
  try {
    await throttle()
    if (signal?.aborted) throw new Error('probe_aborted')
    let cookie = await getGuest(env, false, false, budget, owner, timing, io).catch(() => '')
    let last
    for (let attempt = 0; attempt <= retries; attempt++) {
      attempts++
      if (signal?.aborted) throw new Error('probe_aborted')
      const r = await signedFetch(env, '/v1/playback/resolve-line', { method: 'POST', body: { ticket }, cookie, timeout: fastPlayBudgets(!!(env.CN_RELAY_URL && env.CN_RELAY_KEY)).resolveTicketTimeoutMs, signal, budget })
      if (r.status >= 200 && r.status < 300) return JSON.parse(r.text)?.line?.url || ''
      const code = (() => { try { return JSON.parse(r.text)?.code || '' } catch { return '' } })()
      if (r.status === 429 || code === 'rate_limited') rateLimitedSeq++
      const retryAfterHeader = Number(r.headers?.get?.('retry-after'))
      last = { status: r.status, body: r.text, code, retryAfterMs: Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader * 1000 : 0 }
      if (/too many subrequests/i.test(r.text)) break
      const sessionExpired = (r.status === 401 || r.status === 403) && /playback_user_session_required|login_required|session/i.test(r.text)
      const guestExhausted = isGuestExhaustedText(r.text) || r.status === 402
      if (attempt < retries && guestExhausted) {
        await markGuestExhaustedByCookie(env, cookie)
        cookie = await getGuest(env, true, true, budget, owner, timing, io).catch(() => cookie)
        continue
      }
      if (attempt === 0 && sessionExpired) {
        cookie = await getGuest(env, true, true, budget, owner, timing, io).catch(() => '')
        continue
      }
      if (attempt < retries && (RESOLVE_RETRY_STATUS.has(r.status) || sessionExpired)) {
        await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)))
        continue
      }
      break
    }
    const budgetExceeded = /too many subrequests|probe_budget_exceeded/i.test(last.body)
    const err = new Error(budgetExceeded ? 'probe_budget_exceeded' : `HTTP ${last.status} ${last.body.slice(0, 120)}`)
    err.body = last.body
    err.status = last.status
    err.code = last.code
    err.retryAfterMs = last.retryAfterMs || 0
    throw err
  } finally {
    timing?.({ phase: 'resolveTicket', ms: Date.now() - started, d1Ms: io ? io.d1Ms : 0, retries: Math.max(0, attempts - 1), provider: line?.provider || '', label: line?.label || '', relayConfigured: !!(env.CN_RELAY_URL && env.CN_RELAY_KEY) })
  }
}

// ---------- 线路与内容指纹 ----------
function lineOptions(rv) {
  return (rv?.line_options || [])
    .map((o, index) => {
      const raw = String(o.url || '')
      const ticket = raw.startsWith('resolve://') ? raw.slice('resolve://'.length) : ''
      const provider = o.provider_id || ''
      return {
        provider,
        label: o.label || o.display_label || '',
        ticket,
        url: ticket ? '' : raw,
        index,
        selected: !!o.selected,
        group: isOfficial(provider) ? 'official' : 'normal',
        priority: priorityOf(provider),
      }
    })
    .filter((x) => x.provider && (x.ticket || x.url))
}


function probeMediaUrl(response, fallback) {
  return response?.probeFinalUrl || response?.url || fallback
}

function sniff(buf, contentType = '') {
  if (/image\//i.test(contentType)) {
    const b = new Uint8Array(buf)
    if ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50)) return 'image'
  }
  const head = new Uint8Array(buf).slice(0, 64)
  const s = String.fromCharCode(...head)
  if (s.includes('ftyp')) return 'mp4'
  if (s.includes('#EXTM3U')) return 'hls'
  if (s.trimStart().startsWith('<')) return 'html'
  if (head[0] === 0x47) return 'ts'
  return 'unknown'
}

async function inspectHls(url, signal, budget, timing = null, line = null) {
  const result = await inspectHlsResource(url, {
    fetchImpl: (resource, options) => fetch(resource, { ...options, headers: { ...options.headers, 'user-agent': UA } }),
    timeoutMs: 5000,
    signal,
    budget,
    timing: timing ? (span) => timing({ ...span, provider: line?.provider || '', label: line?.label || '', relay: false }) : undefined,
  })
  if (!result.ok) return result
  const first = result.firstSegment
  const contentFingerprint = result.firstBytes.byteLength > 1024 ? `hls-bytes:${await sha(result.firstBytes)}` : null
  return {
    ...result,
    first,
    fingerprint: contentFingerprint || (await sha(`${first.split('?')[0]}|${result.segments}|${Math.round(result.duration)}`)),
  }
}

async function inspectMp4(url, signal, budget, timing = null, line = null) {
  const countedFetch = createCountedFetch(
    (resource, options) => fetch(resource, { ...options, headers: { ...options.headers, 'user-agent': UA } }),
    budget
  )
  try {
    // 只读头部 1MB：staging 分段计时显示 resolve 约 0.4~1.4s、MP4 探测读满 8MB 要约 3s（跨网带宽）。
    // 清晰度靠首样本 SPS / 首页 moov 的 tkhd 即可解析，读满 8MB 是纯等待。
    const r = await countedFetch(url, {
      headers: { range: 'bytes=0-1048575' },
      signal: AbortSignal.any([AbortSignal.timeout(7000), ...(signal ? [signal] : [])]),
    })
    if (r.status >= 400) return { ok: false, kind: 'mp4', status: r.status, error: `http_${r.status}` }
    const ct = r.headers.get('content-type') || ''
    const len = r.headers.get('content-range') || r.headers.get('content-length') || ''
    const buf = await readBounded(r, 1024 * 1024)
    const kind = sniff(buf, ct)
    if (kind === 'hls') return inspectHls(url, signal, budget, timing, line)
    if (kind === 'image') return { ok: false, kind: 'image', error: 'placeholder_image' }
    if (kind === 'html') return { ok: false, kind: 'page', error: 'not_video' }
    if (kind !== 'mp4') return { ok: false, kind, error: 'not_video' }
    if (!buf.byteLength) return { ok: false, kind: 'mp4', error: 'empty_media' }
    const dimensions = mediaDimensions(buf)
    const mediaUrl = probeMediaUrl(r, url)
    return { ok: true, kind: 'mp4', length: len, ...dimensions, qualitySource: dimensions.height ? 'media' : 'unknown', mediaUrl, fingerprint: `mp4-url:${await sha(`${String(mediaUrl).split('?')[0]}|${len}`)}` }
  } catch (error) {
    return { ok: false, kind: 'mp4', error: error?.message === 'probe_budget_exceeded' ? 'probe_budget_exceeded' : 'fetch_failed' }
  }
}

async function inspectSource(url, signal, budget, timing = null, line = null) {
  if (/\.m3u8(\?|$)/i.test(url)) return inspectHlsResource(url, {
    fetchImpl: (resource, options) => fetch(resource, { ...options, headers: { ...options.headers, 'user-agent': UA } }),
    timeoutMs: 5000,
    signal,
    budget,
    timing: timing ? (span) => timing({ ...span, provider: line?.provider || '', label: line?.label || '', relay: false }) : undefined,
  }).then(async (result) => {
    if (!result.ok) return result
    const fingerprint = result.firstBytes.byteLength > 1024 ? `hls-bytes:${await sha(result.firstBytes)}` : null
    return { ...result, fingerprint }
  })
  return inspectMp4(url, signal, budget, timing, line)
}

// ---------- 播放 ----------
const playCache = new Map()

async function healthMap(env, showId) {
  const rows = await dbAll(env, 'SELECT provider, verdict, detail FROM provider_health WHERE show_id=?', showId).catch(() => [])
  // 访客额度耗尽误标的 member 记录视为无效（effectiveHealthVerdict），不删数据。
  return new Map(rows.map((r) => [r.provider, { ...r, verdict: effectiveHealthVerdict(r) }]))
}

async function setHealth(env, showId, provider, verdict, detail = '') {
  await dbRun(
    env,
    `INSERT INTO provider_health(show_id,provider,verdict,detail,checked_at) VALUES(?,?,?,?,datetime('now'))
     ON CONFLICT(show_id,provider) DO UPDATE SET verdict=excluded.verdict, detail=excluded.detail, checked_at=excluded.checked_at`,
    showId,
    provider,
    verdict,
    detail
  ).catch(() => {})
}

// 原站对 Worker 出口会限流 resolve-line（实测 429）。同一集上次验证过的直链仍可用时，
// 用它顶上，避免只因为限流就把原站默认线路换掉。只认同一 show+集+provider+标签的记录。
async function cachedSourceUrl(env, showId, epIdx, line) {
  const rows = await dbAll(env, `SELECT url,label,checked_at FROM sources
    WHERE show_id=? AND ep_idx=? AND provider=? AND status='ok' AND url IS NOT NULL AND url<>''
    ORDER BY checked_at DESC`, showId, Number(epIdx), line.provider).catch(() => [])
  // 空标签的旧记录不能冒充任何语言版本：必须标签完全一致才复用，否则可能把
  // 普通话直链当成粤语默认线返回。
  const hit = rows.find((row) => String(row.label || '') === String(line.label || ''))
  if (!hit) return ''
  // 按签名 URL 的真实过期时间判有效（提前 5 分钟作废）；读不到过期时间最多缓存 10 分钟。
  if (!isUsableCachedUrl(hit.url, parseSqliteTimestamp(hit.checked_at))) return ''
  return hit.url
}

async function recordLineProbe(env, showId, provider, ok) {
  await dbRun(env,
    `INSERT INTO provider_playback_stats(show_id,provider,successes,failures,updated_at) VALUES(?,?,?,?,datetime('now'))
     ON CONFLICT(show_id,provider) DO UPDATE SET successes=successes+excluded.successes, failures=failures+excluded.failures, updated_at=datetime('now')`,
    showId, provider, ok ? 1 : 0, ok ? 0 : 1).catch(() => {})
}

async function saveSource(env, showId, epIdx, s) {
  await dbRun(
    env,
    `INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,fingerprint,segments,duration,quality,status,checked_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
     ON CONFLICT(show_id,ep_idx,provider) DO UPDATE SET label=excluded.label,url=excluded.url,kind=excluded.kind,
       fingerprint=excluded.fingerprint,segments=excluded.segments,duration=excluded.duration,quality=COALESCE(excluded.quality, sources.quality),status=excluded.status,checked_at=excluded.checked_at`,
    showId,
    epIdx,
    s.provider,
    s.label ?? null,
    s.url ?? null,
    s.kind ?? null,
    s.fingerprint ?? null,
    s.segments ?? null,
    s.duration ?? null,
    s.quality ?? null,
    s.status ?? 'ok'
  ).catch(() => {})
}

// 片头片尾（原站 /v1/catalog/:id 的 playback_skip_settings_preset），按剧缓存到 D1。
async function loadSkipSettings(env, showId) {
  try {
    let srow = null
    try { srow = await dbFirst(env, 'SELECT intro_end, outro_from FROM shows WHERE id=?', showId) } catch {}
    let intro = srow?.intro_end
    let outro = srow?.outro_from
    if (intro == null) {
      const d = await fetchJson(env, `/v1/catalog/${showId}`)
      const p = d?.playback_skip_settings_preset
      if (p && Number.isFinite(Number(p.intro_end_seconds))) {
        intro = Number(p.intro_end_seconds)
        outro = Number.isFinite(Number(p.outro_from_end_seconds)) ? Number(p.outro_from_end_seconds) : null
        await dbRun(env, 'UPDATE shows SET intro_end=?, outro_from=? WHERE id=?', intro, outro, showId).catch(() => {})
      }
    }
    return intro != null ? { introEnd: intro, outroFrom: outro } : null
  } catch {
    /* 拿不到就不显示跳过按钮 */
    return null
  }
}

// 已验证直链快取。
//
// 正式站的 /api/play 是 zhuiju-web 经 service binding 嵌套调用 kanju-api：任何要跑
// 十几秒的重请求都会被平台按 CPU 上限掐断（2026-11-22 事故：cpuTime 只有 9–51ms、
// wall 2–5s 就被终止并包装成 upstream_unreachable，而同一参数公网直连 13 秒返回 200）。
// 解析上游 + 并发探测全部候选正是这类重请求。
//
// 因此：这一集在 D1 里已有近期验证过的直链时，直接按原版完全相同的选线规则
// （selectPlayable：手选线路优先 > 原站默认对照表 > 清晰度/可信历史）返回，
// 不解析上游、不探测候选。
//
// 只用于「没有手选线路」的普通播放。前端换源或严格选线（请求带 line/strict）照旧走
// 完整解析与探测；快取的直链一旦过期，播放器报错后会按线路重试，那时进入完整路径
// 重新解析，结果与旧版一致。
// 一条 D1 记录能不能直接拿来起播：按签名 URL 真实过期时间判（signed-url.js），
// 不再用 7 天上限——签名直链会过期，缓存再新、签名过期也不能返回。
function freshVerifiedRow(row) {
  return isUsableCachedUrl(row.url, parseSqliteTimestamp(row.checked_at))
}

async function localSkipSettings(env, showId, idx) {
  const local = await dbFirst(env, `SELECT e.number AS number, s.intro_end AS intro_end, s.outro_from AS outro_from
    FROM episodes e LEFT JOIN shows s ON s.id=e.show_id
    WHERE e.show_id=? AND e.idx=?`, showId, Number(idx)).catch(() => null)
  if (!local || local.intro_end == null) return { skip: null, episodeNumber: Number(local?.number ?? Number(idx) + 1) }
  return {
    skip: { introEnd: Number(local.intro_end), outroFrom: local.outro_from == null ? null : Number(local.outro_from) },
    episodeNumber: Number(local.number ?? Number(idx) + 1),
  }
}

// 语言桶（D-a 与服务端选线共用）：label 末尾「 · 后缀」为语言桶，无后缀归默认语言桶 ''。
function lineStartLangBucket(label = '') {
  const text = String(label || '')
  const at = text.lastIndexOf(' · ')
  return at >= 0 ? text.slice(at + 3).trim() : ''
}

const isOfficialLineLabel = (line) => line?.group === 'official' || isOfficial(line?.provider) || /官方/.test(String(line?.label || ''))
const isOfficial1080Line = (line) => qualityRank(line?.label || '') === 1080 && isOfficialLineLabel(line)
// 非手选、无 preferred 的五层顺序；同层内沿用历史成功率 tie-break。
function startFiveTierRank(line, bucket) {
  const sameBucket = lineStartLangBucket(line?.label || '') === bucket
  const premium = isPremiumOrOverseas(line)
  if (sameBucket && isOfficial1080Line(line) && !premium) return 0
  if (sameBucket && isOfficialLineLabel(line) && !premium) return 1
  if (!sameBucket && isOfficialLineLabel(line) && !premium) return isOfficial1080Line(line) ? 2 : 3
  if (sameBucket && !premium) return 4
  return 5
}

async function playFromVerifiedSources(env, showId, idx, targetQuality, preferred = '') {
  if (!showId) return null
  // 有界读取：这一集最多 40 条记录、一次查完；命中路径总共不超过 4 次 D1 查询、0 次上游请求。
  // LEFT JOIN 历史成功率（主键 show_id+provider 一对一，不放大行数），一次查询同时带回排序依据。
  const rows = await dbAll(env, `SELECT sources.provider AS provider,sources.label AS label,sources.url AS url,sources.kind AS kind,sources.segments AS segments,sources.duration AS duration,sources.quality AS quality,sources.status AS status,sources.checked_at AS checked_at,st.successes AS stat_successes,st.failures AS stat_failures FROM sources LEFT JOIN provider_playback_stats st ON st.show_id = sources.show_id AND st.provider = sources.provider
    WHERE sources.show_id=? AND sources.ep_idx=? AND sources.url IS NOT NULL AND sources.url<>''
    ORDER BY sources.checked_at DESC LIMIT 40`, showId, Number(idx)).catch(() => [])
  const fresh = rows.filter(freshVerifiedRow)
  if (!fresh.length) return null
  const health = await healthMap(env, showId)
  // 被判为串集（dup）或需要会员的线路不得从快取里返回；
  // 空标签的旧记录同样不能冒充任何语言版本（与 cachedSourceUrl 的规则一致），
  // 否则可能把普通话直链当成粤语默认线返回。
  const usable = fresh.filter((row) => String(row.label || '').trim() !== ''
    && String(row.status || 'ok') === 'ok'
    && !['dup', 'member'].includes(String(health.get(row.provider)?.verdict || '')))
  if (!usable.length) return null
  const originDefault = await loadOriginDefault(env, showId)
  const candidates = markOriginDefault(usable.map((row) => ({
    provider: row.provider,
    label: row.label || row.provider,
    url: row.url,
    kind: row.kind || (/\.m3u8(\?|$)/i.test(row.url) ? 'hls' : 'mp4'),
    group: isOfficialLineLabel({ provider: row.provider, label: row.label }) ? 'official' : 'normal',
    segments: row.segments ?? null,
    duration: row.duration ?? null,
    // 只在这一集没有实测清晰度时按线路标签兜底（例如 1080P-官方V），不覆盖实测值。
    quality: Number(row.quality) || qualityRank(row.label),
    ok: true,
  })), originDefault.provider, originDefault.label)
  // 原站默认线路这一集没有已验证直链时不能吃快取：否则默认线路会被换成别家，与原站不一致。
  if (originDefault.provider && !candidates.some((line) => line.originDefault)) return null
  // 不能降清晰度：库里这一集从未记录过请求的清晰度时，上游可能还有一条更高的线路，
  // 只按库里现有记录选就会降级（2026-11-22 审核 P1-1）。这种情况回完整路径重新探测。
  // 例外：没有任何手选/上次成功线路时，原版就是用对照表的原站默认线路，不管它清晰度多少；
  // 这时库里那条默认线路就是原版会选的，按原版语义直接返回。
  const target = Number(targetQuality) || 0
  // 只算「可用」记录的清晰度（非 dead/dup/member、标签非空）：一条 dead 的 1080 不能证明
  // 库里已有 1080，否则 1080 请求会被降成只剩下的 720（2026-11-22 审核 P1-1）。
  const bestKnown = candidates.reduce((best, line) => Math.max(best, Number(line.quality) || 0), 0)
  const defaultDecides = !preferred && candidates.some((line) => line.originDefault)
  if (!defaultDecides && target > 0 && bestKnown < target) return null
  // 非手选、无 preferred 起播的缓存选线（D-a 一致）：
  // 缓存里有与原站默认同语言桶的候选时只在同桶内选（不跨外语桶）；同桶有标签 1080P 官方时优先它（不被实测 816 等清晰度重排挤掉）。
  // 缓存里无同桶候选时保持原 selectPlayable 行为（D-b 边界不动，也不破坏旧测试契约）。
  let chosen = null
  const startOdCache = !preferred ? candidates.find((l) => l.originDefault) : null
  if (startOdCache) {
    const odBucket = lineStartLangBucket(startOdCache.label)
    // 默认桶已确定时缓存候选也用统一五层次序；同层内沿用原有默认优先与历史成功率 tie-break。
    const stats = new Map(rows.map((r) => [String(r.provider), { successes: Number(r.stat_successes) || 0, failures: Number(r.stat_failures) || 0, total: (Number(r.stat_successes) || 0) + (Number(r.stat_failures) || 0) }]))
    const ordered = [...candidates].sort((a, b) => (startFiveTierRank(a, odBucket) - startFiveTierRank(b, odBucket)) || compareLinePriority(a, b, stats))
    chosen = ordered[0] || null
  }
  if (!chosen) chosen = selectPlayable(candidates, { preferred, targetQuality: target })
  if (!chosen) return null
  // 选中的线路排到换源列表最前，前端按顺序换源时先试它。
  const ordered = [chosen, ...candidates.filter((item) => item !== chosen)]
  // 片头片尾只用库里已有的设置；缺了就不显示跳过按钮，绝不在命中路径上等 /v1/catalog。
  const { skip, episodeNumber } = await localSkipSettings(env, showId, idx)
  return {
    showId,
    idx: Number(idx),
    url: chosen.url,
    kind: chosen.kind,
    episodeNumber,
    line: chosen.label,
    provider: chosen.provider,
    segments: chosen.segments,
    duration: chosen.duration,
    width: 0,
    quality: chosen.quality,
    qualitySource: 'sources',
    firstSegmentMs: null,
    fingerprint: null,
    verified: true,
    probeDegraded: false,
    originDefaultStatus: !originDefault.provider ? 'not_in_lines' : chosen.originDefault ? 'ok' : 'unknown',
    sourceFromCache: true,
    verifiedSourceCache: true,
    // 这里的 options 只是库里已验证过的线路，不是这一集的完整线路清单：
    // 播放器必须据此再补拉一次完整列表，否则自动换线会以为没有候选。
    optionsPartial: true,
    skip,
    options: ordered.map((item) => ({
      provider: item.provider,
      label: item.label,
      key: lineKey(item.provider, item.label),
      group: item.group || (isOfficialLineLabel(item) ? 'official' : 'normal'),
      originDefault: !!item.originDefault,
      mode: 'direct',
      status: 'ok',
      quality: item.quality,
      successRate: null,
      selected: item.provider === chosen.provider && String(item.label) === String(chosen.label),
    })),
    candidateProviders: ordered.map((item) => item.provider),
    tried: [],
  }
}

async function playFromVerifiedLineSource(env, showId, idx, requestedLine) {
  const rows = await dbAll(env, `SELECT provider,label,url,kind,segments,duration,quality,status,checked_at FROM sources
    WHERE show_id=? AND ep_idx=? AND url IS NOT NULL AND url<>''
    ORDER BY checked_at DESC LIMIT 40`, showId, Number(idx)).catch(() => [])
  const fresh = rows.filter(freshVerifiedRow)
  if (!fresh.length) return null
  const matches = fresh.filter((row) => String(row.status || 'ok') === 'ok'
    && String(row.label || '').trim() !== ''
    && matchesLineKey({ provider: row.provider, label: row.label }, requestedLine))
  if (!matches.length) return null
  const health = await healthMap(env, showId)
  const chosen = matches.find((row) => !['dup', 'member'].includes(String(health.get(row.provider)?.verdict || '')))
  if (!chosen) return null
  const { skip, episodeNumber } = await localSkipSettings(env, showId, idx)
  const quality = Number(chosen.quality) || qualityRank(chosen.label) || 0
  return {
    showId,
    idx: Number(idx),
    url: chosen.url,
    kind: chosen.kind || (/\.m3u8(\?|$)/i.test(chosen.url) ? 'hls' : 'mp4'),
    episodeNumber,
    line: chosen.label,
    provider: chosen.provider,
    segments: chosen.segments ?? null,
    duration: chosen.duration ?? null,
    width: 0,
    quality,
    qualitySource: 'sources',
    firstSegmentMs: null,
    fingerprint: null,
    verified: true,
    probeDegraded: false,
    originDefaultStatus: 'unknown',
    sourceFromCache: true,
    verifiedSourceCache: true,
    optionsPartial: true,
    skip,
    options: [{
      provider: chosen.provider,
      label: chosen.label,
      key: lineKey(chosen.provider, chosen.label),
      group: '',
      mode: 'direct',
      status: 'ok',
      quality,
      successRate: null,
      selected: true,
    }],
    candidateProviders: [chosen.provider],
    tried: [],
  }
}

// 集数同步：集数表超过 6 小时未更新时从原站拉最新集列表写回 D1。
// 只存「正在刷新的 showId」字符串集合（值），不保存进行中的 Promise（跨请求安全）。
const episodeRefreshInFlight = new Set()
async function refreshShowEpisodes(env, showId) {
  if (!showId || episodeRefreshInFlight.has(showId)) return false
  episodeRefreshInFlight.add(showId)
  try {
    const existing = await dbFirst(env, 'SELECT COUNT(*) c FROM episodes WHERE show_id=?', showId).catch(() => null)
    await syncEpisodes(env, (p) => fetchJson(env, p), { id: showId, episode_count: 0, available_episode_count: 0, remarks: '' }, { existing: Number(existing?.c || 0) })
    await dbRun(env, "INSERT INTO meta(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", `episodes_synced_at:${showId}`, new Date().toISOString()).catch(() => {})
    return true
  } finally {
    episodeRefreshInFlight.delete(showId)
  }
}
function scheduleEpisodeRefreshIfStale(env, showId, ctx, showRow) {
  if (!ctx?.waitUntil || !showId || episodeRefreshInFlight.has(showId)) return
  const task = (async () => {
    try {
      const meta = await dbFirst(env, 'SELECT value FROM meta WHERE key=?', `episodes_synced_at:${showId}`).catch(() => null)
      const showDb = showRow || await dbFirst(env, 'SELECT synced_at,fetched_at FROM shows WHERE id=?', showId).catch(() => null)
      const syncedAt = meta?.value || showDb?.synced_at || showDb?.fetched_at || null
      if (isEpisodesStale(syncedAt)) await refreshShowEpisodes(env, showId)
    } catch { /* 后台刷新失败不影响本次响应 */ }
  })()
  ctx.waitUntil(task)
}
// strict=1 表示前端播放失败后要求回源：把已经按真实过期时间判失效的缓存行删掉，
// 免得下次又被当成可用直链返回。
async function invalidateExpiredSources(env, showId, idx) {
  const rows = await dbAll(env, 'SELECT provider,url,checked_at FROM sources WHERE show_id=? AND ep_idx=?', showId, Number(idx)).catch(() => [])
  for (const row of rows) {
    if (!isUsableCachedUrl(row.url, parseSqliteTimestamp(row.checked_at))) {
      await dbRun(env, 'DELETE FROM sources WHERE show_id=? AND ep_idx=? AND provider=?', showId, Number(idx), row.provider).catch(() => {})
    }
  }
}

async function savePlayFormat(env, showId, idx, lineKeyValue, kind) {
  const ext = kind === 'mp4' ? 'mp4' : kind === 'hls' ? 'm3u8' : ''
  if (!ext || !showId) return
  await dbRun(env,
    `INSERT INTO play_format_cache(show_id,ep_idx,line_key,ext,updated_at) VALUES(?,?,?,?,datetime('now'))
     ON CONFLICT(show_id,ep_idx,line_key) DO UPDATE SET ext=excluded.ext, updated_at=excluded.updated_at`,
    String(showId), Number(idx), String(lineKeyValue || 'default'), ext).catch(() => {})
}

// 合并进来的副条目线路：先用 merged_sources 里未过期的已验证直链；
// 过期时回原条目（origin_show_id）重新解析同一条线路并探测，结果写回 merged_sources。
async function playMergedLine(env, showId, idx, requestedLine, budget, guestOwner) {
  const { provider, label } = parseLineKey(requestedLine)
  if (!provider) return null
  const row = await findMergedLine(env, showId, idx, provider, label)
  if (!row) return null
  const finish = async (url, kind, verified, sourceFromCache) => {
    const { skip, episodeNumber } = await localSkipSettings(env, showId, idx)
    const quality = Number(row.quality) || qualityRank(row.label) || 0
    return {
      showId,
      idx: Number(idx),
      url,
      kind: kind === 'mp4' ? 'mp4' : 'hls',
      episodeNumber,
      line: row.label,
      provider: row.provider,
      segments: row.segments ?? null,
      duration: row.duration ?? null,
      width: 0,
      quality,
      qualitySource: 'sources',
      firstSegmentMs: null,
      fingerprint: null,
      verified: !!verified,
      probeDegraded: false,
      originDefaultStatus: 'unknown',
      sourceFromCache: !!sourceFromCache,
      verifiedSourceCache: !!sourceFromCache,
      optionsPartial: true,
      skip,
      options: [{
        provider: row.provider,
        label: row.label,
        key: `${row.provider}|${row.label}`,
        group: '',
        mode: 'direct',
        status: 'ok',
        quality,
        successRate: null,
        selected: true,
      }],
      candidateProviders: [row.provider],
      tried: [],
    }
  }
  if (row.url && String(row.status || 'ok') === 'ok' && freshVerifiedRow(row)) {
    return finish(row.url, row.kind || (/\.mp4(\?|$)/i.test(row.url) ? 'mp4' : 'hls'), true, true)
  }
  if (!row.origin_show_id) return null
  try {
    const page = await fetchJson(env, `/v1/catalog/${row.origin_show_id}/episodes?limit=48&offset=0`)
    const item = (page.episodes || [])[Number(idx)]
    if (!item?.token) return null
    const rv = await resolveEpisode(env, { token: item.token, number: item.number ?? Number(idx) + 1 }, budget, guestOwner)
    const options = lineOptions(rv)
    const line = options.find((l) => l.provider === row.provider && String(l.label ?? '') === String(row.origin_label ?? ''))
      || options.find((l) => l.provider === row.provider && String(l.label ?? '') === String(label))
    if (!line) return null
    let url = line.url || ''
    if (!url && line.ticket) url = await resolveTicket(env, line.ticket, undefined, 1, budget, guestOwner)
    if (!url) return null
    const info = await inspectSource(url, undefined, budget).catch(() => null)
    const kind = info?.ok ? info.kind : (row.kind || (/\.mp4(\?|$)/i.test(url) ? 'mp4' : 'hls'))
    await dbRun(env,
      `UPDATE merged_sources SET url=?, kind=?, checked_at=datetime('now') WHERE show_id=? AND ep_idx=? AND provider=? AND label=?`,
      url, kind, showId, Number(idx), row.provider, row.label).catch(() => {})
    return finish(url, kind, !!info?.ok, false)
  } catch {
    return null
  }
}

async function recordPlayFormat(env, showId, idx, requestedLine, out) {
  if (!out?.url) return
  const kind = out.kind || (/\.mp4(\?|$)/i.test(out.url) ? 'mp4' : 'hls')
  if (!requestedLine) await savePlayFormat(env, showId, idx, 'default', kind)
  else {
    await savePlayFormat(env, showId, idx, requestedLine, kind)
    if (out.provider) await savePlayFormat(env, showId, idx, `${out.provider}|${out.line ?? ''}`, kind)
  }
}

// 旧 id 播放：先按传入 id 走原路径（不增加命中路径的 D1 查询），失败/无结果时再查合并映射重试。
function formatServerTiming(spans) {
  return spans.map((span) => {
    const detail = Object.entries(span)
      .filter(([key]) => key !== 'phase' && key !== 'ms')
      .map(([key, value]) => key + '=' + encodeURIComponent(String(value)))
      .join(' ')
    const duration = Number(span.ms) || 0
    const quoted = detail.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')
    return span.phase + ';dur=' + duration.toFixed(1) + (quoted ? ';desc="' + quoted + '"' : '')
  }).join(', ')
}

async function playUrlWithMapping(env, rawShowId, idx, requestedLine, targetQuality, preferred, strictLine, guestOwner, ctx, fastRequestedLine, timing = null) {
  try {
    const out = await playUrl(env, rawShowId, idx, requestedLine, targetQuality, preferred, strictLine, guestOwner, ctx, fastRequestedLine, timing)
    if (out?.url) return out
  } catch (e) {
    const mapped = await resolveShowId(env, rawShowId)
    if (mapped !== rawShowId) return await playUrl(env, mapped, idx, requestedLine, targetQuality, preferred, strictLine, guestOwner, ctx, fastRequestedLine, timing)
    throw e
  }
  const mapped = await resolveShowId(env, rawShowId)
  if (mapped !== rawShowId) return await playUrl(env, mapped, idx, requestedLine, targetQuality, preferred, strictLine, guestOwner, ctx, fastRequestedLine, timing)
  return null
}

async function playUrl(env, showId, idx, requestedLine = '', targetQuality = 0, preferred = '', strictLine = false, guestOwner = '', ctx = null, fastRequestedLine = false, timing = null) {
  const playStartedAt = Date.now()
  const budget = createProbeBudget()
  const memoryCacheStartedAt = timing ? Date.now() : 0
  const requestedQuality = Number(targetQuality) || 0
  const key = `${showId}#${idx}#${requestedLine}#${requestedQuality}#${preferred}`
  const useFastRequestedLine = fastRequestedLine && !!requestedLine
  const hit = playCache.get(key)
  const memoryCacheEligible = ((!requestedLine && !strictLine) || useFastRequestedLine) && !!hit && Date.now() - hit.at < 90_000
  if (timing) timing({ phase: 'memory_cache', ms: Date.now() - memoryCacheStartedAt, hit: memoryCacheEligible })
  // strict=1 是调用方在说「先验证再回答」：这种请求连 90 秒内存快取也不吃；
  // TV 播放端点的指定线路允许按 剧/集/线路 吃 90 秒内存快取。
  if (memoryCacheEligible) {
    const healthStartedAt = timing ? Date.now() : 0
    const health = await healthMap(env, showId)
    if (timing) timing({ phase: 'd1', ms: Date.now() - healthStartedAt, operation: 'health' })
    // 内存快取也要守住串集与会员：线路刚被判为这两种状态时不能再返回它。
    if (!['dup', 'member'].includes(String(health.get(hit.value.provider)?.verdict || ''))) {
      return { ...hit.value, cached: true }
    }
    playCache.delete(key)
  }

  // 合并进来的副条目线路：命中 merged_sources 时直接按该线路解析/复用，不走主条目选线。
  if (requestedLine) {
    const mergedOut = await playMergedLine(env, showId, idx, requestedLine, budget, guestOwner).catch(() => null)
    if (mergedOut) {
      playCache.set(key, { at: Date.now(), value: mergedOut })
      return mergedOut
    }
  }

  // strict=1：前端播放失败回源时先把已按真实过期时间判失效的缓存行清掉。
  // TV 指定线路先查已验证直链，命中时不删库、不解析；只有没命中才完整解析。
  if (strictLine && !useFastRequestedLine) await invalidateExpiredSources(env, showId, idx).catch(() => {})

  if (useFastRequestedLine) {
    const fastLine = await playFromVerifiedLineSource(env, showId, idx, requestedLine).catch(() => null)
    if (fastLine) {
      playCache.set(key, { at: Date.now(), value: fastLine })
      return fastLine
    }
  }

  // strict=1 是调用方在说「先验证再回答」：这种请求不吃快取，照旧走完整解析与探测。
  if (!requestedLine && !strictLine) {
    const verifiedCacheStartedAt = timing ? Date.now() : 0
    const fast = await playFromVerifiedSources(env, showId, idx, requestedQuality, preferred).catch(() => null)
    timing?.({ phase: 'cache', ms: Date.now() - verifiedCacheStartedAt })
    if (fast) {
      playCache.set(key, { at: Date.now(), value: fast })
      return fast
    }
  }

  // 集数表超过 6 小时未更新：后台刷新不挡本次起播（新集列表下次请求生效）。
  scheduleEpisodeRefreshIfStale(env, showId, ctx, null)

  const episodeDbStartedAt = timing ? Date.now() : 0
  let ep = await dbFirst(env, 'SELECT * FROM episodes WHERE show_id=? AND idx=?', showId, Number(idx)).catch(() => null)
  timing?.({ phase: 'd1_episode', ms: Date.now() - episodeDbStartedAt })
  if (!ep) {
    // 旧 id（已合并进主条目）：先按 show_merges 映射到主条目再解析，不去上游拉副条目的分集。
    const mapped = await resolveShowId(env, showId)
    if (mapped !== showId) return await playUrl(env, mapped, idx, requestedLine, targetQuality, preferred, strictLine, guestOwner, ctx, fastRequestedLine, timing)
    const page = await fetchJson(env, `/v1/catalog/${showId}/episodes?limit=48&offset=0`)
    const item = (page.episodes || [])[Number(idx)]
    if (item?.token) ep = { token: item.token, number: item.number ?? Number(idx) + 1 }
  }
  if (!ep) throw new Error('没有这一集')
  if (!ep.token) throw new Error('这一集缺少播放凭证')

  let rv
  try {
    rv = await resolveEpisode(env, ep, budget, guestOwner, timing)
  } catch (e) {
    // 集数凭证失效（原站已换新集/token 轮换）：刷新集列表后用新 token 重试一次。
    const msg0 = String(e.body || e.message || '')
    if (/HTTP (401|403|404)|unauthorized|not[_ ]?found|invalid.*token|token.*invalid/i.test(msg0)) {
      await refreshShowEpisodes(env, showId).catch(() => {})
      const refreshed = await dbFirst(env, 'SELECT * FROM episodes WHERE show_id=? AND idx=?', showId, Number(idx)).catch(() => null)
      if (refreshed?.token && refreshed.token !== ep.token) {
        ep = refreshed
        try {
          rv = await resolveEpisode(env, ep, budget, guestOwner, timing)
        } catch (e2) {
          const msg2 = String(e2.body || e2.message || '')
          if (/playback_line_level_required|level_required|等级不足/.test(msg2)) throw new Error('该集需要更高等级或会员，匿名无法播放')
          throw e2
        }
      } else {
        throw e
      }
    } else {
      if (/playback_line_level_required|level_required|等级不足/.test(msg0)) throw new Error('该集需要更高等级或会员，匿名无法播放')
      throw e
    }
  }
  const gotNum = rv?.current_episode?.episode_number
  const wantNum = ep.number || Number(idx) + 1
  if (gotNum != null && Number(gotNum) !== Number(wantNum)) throw new Error(`集数不一致：请求第${wantNum}集，原站返回第${gotNum}集`)

  // 探测前的四项读取互不依赖，并行取（串行各等一次 D1 往返，staging 实测占冷启动约 1s）。
  const d1StartedAt = timing ? Date.now() : 0
  const healthStartedAt = timing ? Date.now() : 0
  const healthRead = (async () => {
    try { return await healthMap(env, showId) }
    finally { if (timing) timing({ phase: 'd1', ms: Date.now() - healthStartedAt, operation: 'health' }) }
  })()
  const [firstEp, health, successfulProviders, originDefault] = await Promise.all([
    dbFirst(env, 'SELECT idx, number, token FROM episodes WHERE show_id=? ORDER BY idx LIMIT 1', showId).catch(() => null),
    healthRead,
    dbAll(env, `SELECT p.provider,p.successes,p.failures,p.successes+p.failures total,MAX(s.quality) quality
       FROM provider_playback_stats p LEFT JOIN sources s ON s.show_id=p.show_id AND s.provider=p.provider
       WHERE p.show_id=? GROUP BY p.provider`, showId).catch(() => []).then((rows) => new Map(rows.map((row) => [row.provider, row]))),
    loadOriginDefault(env, showId),
  ])
  timing?.({ phase: 'd1_metadata', ms: Date.now() - d1StartedAt })
  for (const [provider, row] of health) {
    if (row.verdict === 'dup' && !String(row.detail || '').startsWith('fingerprint-v2:') && /与第\d+集同内容|所有集指向第1集/.test(row.detail || '')) {
      await dbRun(env, 'UPDATE provider_health SET verdict=\'unknown\',detail=\'需要按 HLS 首片字节指纹复核\' WHERE show_id=? AND provider=?', showId, provider).catch(() => {})
      health.set(provider, { ...row, verdict: 'unknown', detail: '需要按 HLS 首片字节指纹复核' })
    }
  }

  // 片头片尾设置不在探测前现拉 /v1/catalog（完整路径在选好线路后才加载，快速路径只读本地 D1）：
  // 这次多余的上游请求是完整路径的固定延迟与 CPU 浪费，且可能挡在快速返回之前。
  let skip = null
  const lines = orderLines(markOriginDefault(lineOptions(rv), originDefault.provider, originDefault.label).map((line) => ({
    ...line,
    quality: qualityRank(line.label) || 0,
    stats: successfulProviders.get(line.provider),
  })), successfulProviders).filter((line) => health.get(line.provider)?.verdict !== 'dup')
  const requestedHit = requestedLine ? lines.find((line) => matchesLineKey(line, requestedLine)) : null
  // D-a：语言桶 = label 末尾「 · 后缀」，无后缀归默认语言桶 ''。
  // 仅用于非手选、没带 preferred 的起播（有 preferred、手选、自动换线/升级均不走这里）。
  const startLangOf = lineStartLangBucket
  const startOd = lines.find((l) => l.originDefault) || null
  const inStartLang = (l) => startLangOf(l.label) === startLangOf(startOd?.label || '')
  const isStartOfficial1080 = (l) => isOfficial1080Line(l) && !isPremiumOrOverseas(l)
  const startOff1080InLang = startOd ? lines.filter((l) => inStartLang(l) && isStartOfficial1080(l)) : []
  const startRank = (l) => (startOd ? startFiveTierRank(l, startLangOf(startOd.label)) : 0)
  if (!requestedLine && !preferred) {
    // 同语言桶 1080P 官方 > 同桶其他官方 > 桶外官方（1080 优先）> 同桶非官方 > 其余；同层沿用历史成功率排序。
    if (startOd) lines.sort((a, b) => (startRank(a) - startRank(b)) || compareLinePriority(a, b, successfulProviders))
  } else if (!requestedLine) {
    const at = lines.findIndex((line) => line.originDefault)
    if (at > 0) lines.unshift(lines.splice(at, 1)[0])
  }
  if (requestedLine) {
    if (!requestedHit) throw new Error('所选线路在本集不可用')
    const at = lines.indexOf(requestedHit)
    if (at > 0) lines.unshift(lines.splice(at, 1)[0])
  } else if (preferred) {
    const at = lines.findIndex((line) => line.provider === preferred)
    if (at > 0) lines.unshift(lines.splice(at, 1)[0])
  }
  const candidates = requestedLine
    ? strictLine ? [requestedHit] : [requestedHit, ...lines.filter((line) => line !== requestedHit)]
    : lines
  const tried = []
  const probeOne = async (line, signal, state = null) => {
    const probeState = state || { recorded: false }
    const lineStartedAt = timing ? Date.now() : (probeState.startedAt || 0)
    const recordLineProbe = (result, reason = '') => {
      if (probeState.recorded || !timing) return
      probeState.recorded = true
      timing({ phase: 'line_probe', ms: Date.now() - lineStartedAt, provider: line.provider, label: line.label, result, reason })
    }
    if (!budget.canSpend(1)) { recordLineProbe('deferred', 'probe_budget_exceeded'); return { line, ok: false, deferred: true, error: 'probe_budget_exceeded' } }
    let url = line.url
    let fromCache = false
    if (!url && line.ticket) {
      try { url = await resolveTicket(env, line.ticket, signal, line.originDefault ? 2 : 1, budget, guestOwner, timing, line) } catch (error) {
        const body = String(error.body || error.message || '')
        const member = /playback_user_session_required|login_required/.test(body)
        if (member) {
          recordLineProbe('failed', 'member')
          await setHealth(env, showId, line.provider, 'member', '需要登录/会员')
          return { line, ok: false, url: '', kind: '', error: 'member' }
        }
        const budgetHit = /too many subrequests|probe_budget_exceeded/i.test(body)
        const rateLimited = error.status === 429 || budgetHit
        if (rateLimited) {
          const cached = await cachedSourceUrl(env, showId, idx, line)
          if (cached) { url = cached; fromCache = true } else {
            recordLineProbe('deferred', budgetHit ? 'probe_budget_exceeded' : 'rate_limited')
            // 限流不是死线：没有缓存就如实标「未知」，不能把默认线路标 dead 后换别家。
            return { line, ok: false, url: '', kind: '', error: budgetHit ? 'probe_budget_exceeded' : 'rate_limited', deferred: true, retryAfterMs: Number(error.retryAfterMs) || 0 }
          }
        } else {
          const detail = error.status ? `resolve_http_${error.status}${error.code ? `_${error.code}` : ''}` : `resolve_${String(error.message).slice(0, 40)}`
          recordLineProbe('failed', detail)
          return { line, ok: false, url: '', kind: '', error: detail }
        }
      }
    }
    if (!url) { recordLineProbe('failed', 'no_url'); return { line, ok: false, url: '', kind: '', error: 'no_url' } }
    const info = await inspectSource(url, signal, budget, timing, line)
    if (!info.ok) {
      recordLineProbe('failed', info.error || '')
      // 线路已经解析出真实地址，但 Worker 自己的出口拿不到媒体。
      // 这是探测器的网络限制，不等于浏览器也拿不到；留给选线阶段做未验证兜底。
      const soft = isSoftProbeFailure(info.error)
      return { line, ok: false, url, ...info, tentative: soft || undefined }
    }
    const rows = await dbAll(env, 'SELECT ep_idx, kind, fingerprint FROM sources WHERE show_id=? AND provider=? AND fingerprint IS NOT NULL', showId, line.provider).catch(() => [])
    // Old HLS hashes were invalid; old MP4 URL hashes remain comparable within MP4 only.
    const comparableFingerprint = (kind, fingerprint) => {
      if (!fingerprint) return null
      if (kind === 'mp4') return fingerprint.startsWith('mp4-url:') ? fingerprint : /^[a-f0-9]{16}$/.test(fingerprint) ? `mp4-url:${fingerprint}` : null
      return kind === 'hls' && fingerprint.startsWith('hls-bytes:') ? fingerprint : null
    }
    const fingerprint = comparableFingerprint(info.kind, info.fingerprint)
    const collision = fingerprint && rows.find((row) => Number(row.ep_idx) !== Number(idx)
      && comparableFingerprint(row.kind, row.fingerprint) === fingerprint)
    if (collision) {
      recordLineProbe('failed', 'episode_collision')
      await setHealth(env, showId, line.provider, 'dup', `fingerprint-v2:第${Number(collision.ep_idx) + 1}集与第${Number(idx) + 1}集同内容`)
      return { ...info, line, url, ok: false, error: 'episode_collision' }
    }
    if (fingerprint && firstEp && Number(idx) !== Number(firstEp.idx)) {
      const baseline = await dbFirst(env, 'SELECT fingerprint FROM provider_baseline WHERE show_id=? AND provider=?', showId, line.provider).catch(() => null)
      if (baseline?.fingerprint && comparableFingerprint(info.kind, baseline.fingerprint) === fingerprint) {
        recordLineProbe('failed', 'same_as_first_episode')
        await setHealth(env, showId, line.provider, 'dup', 'fingerprint-v2:所有集指向第1集')
        return { ...info, line, url, ok: false, error: 'same_as_first_episode' }
      }
    }
    recordLineProbe('ok')
    return { line, url, ...info, ok: true, fromCache }
  }
  // 先回答、后校验（无手选线路、无上次成功线路偏好时）：
  // 原站默认线路是 ticket（官方线）时只走这一条的 probeOne（解析+单线探测，含指纹串集
  // 与限流缓存复用语义），成功就立即返回，不等其余线路全量探测；其余线路的探测不在
  // 本次请求里做，播放器按 optionsPartial 补拉完整列表、自动换线时再逐条 strict 解析。
  // 默认线在 provider_health 里是 dup 时 lines 里已经把它滤掉；默认线探测硬失败最多再试
  // 下一条，两条都不行才落回下面的全量并行探测（保住既有清晰度/慢首条/egress 回归语义）。
  // 直链（非 ticket）默认线继续走全量探测：实测清晰度和并行换线依赖它，先不改语义。
  const buildFastPlayValue = (line, url, kind, extra = {}) => ({
    showId,
    idx: Number(idx),
    url,
    kind: kind || (/\.m3u8(\?|$)/i.test(url) ? 'hls' : 'mp4'),
    episodeNumber: Number(gotNum ?? wantNum),
    line: line.label,
    provider: line.provider,
    segments: extra.segments ?? null,
    duration: extra.duration ?? null,
    width: extra.width || 0,
    quality: extra.quality || qualityRank(line.label) || 0,
    qualitySource: extra.qualitySource || 'unknown',
    firstSegmentMs: extra.firstSegmentMs ?? null,
    fingerprint: extra.fingerprint || null,
    verified: !!extra.verified,
    probeDegraded: !!extra.probeDegraded,
    originDefaultStatus: extra.originDefaultStatus || (line.originDefault ? 'ok' : 'unknown'),
    sourceFromCache: !!extra.fromCache,
    fastDefault: true,
    optionsPartial: true,
    skip: extra.skip ?? skip,
    options: lines.map((l) => ({
      provider: l.provider,
      label: l.label,
      key: lineKey(l.provider, l.label),
      group: l.group || (isOfficialLineLabel(l) ? 'official' : 'normal'),
      originDefault: !!l.originDefault,
      mode: l.ticket ? 'ticket' : 'direct',
      status: l.provider === line.provider && String(l.label) === String(line.label) ? (extra.chosenStatus || 'ok') : (extra.probedItems?.find((it) => it.line.provider === l.provider && String(it.line.label) === String(l.label)) ? probeStatus(extra.probedItems.find((it) => it.line.provider === l.provider && String(it.line.label) === String(l.label))) : (extra.optionStatuses?.[`${l.provider}|${l.label}`] || 'unknown')),
      quality: qualityRank(l.label) || Number(l.stats?.quality) || 0,
      successRate: l.stats?.total >= 2 ? l.stats.successes / l.stats.total : null,
      selected: l.provider === line.provider && String(l.label) === String(line.label),
    })),
    candidateProviders: [line.provider],
    tried: extra.tried || [],
  })
  let originTicketAttempted = false
  // 无手选线路的快速路径共用一个总时限（从 playUrl 入口起算 5.2s，留 4.8s 给端到端测量余量）：
  // 默认线有界探测超时后不得在下一阶段重探同一条线（staging《挽救计划》实测 4s+4.4s 叠加到 8.4s）。
  // 已试过的线记入 attemptedFastLines，提前返回块直接跳过、由其他线接力，总耗时不叠加。
  // CN relay 开启时每趟 signedFetch 多一趟美<->深往返（staging 冷测 resolve 约 1.3s/ticket 0.5~1.3s），
  // 快路径总预算与各段上限整套放宽到 12s；关 relay 保持直连原值（WEB-REG-007/009）。
  const fastBudgets = fastPlayBudgets(!!(env.CN_RELAY_URL && env.CN_RELAY_KEY))
  const FAST_PLAY_TOTAL_MS = fastBudgets.totalMs
  const fastElapsed = () => Date.now() - playStartedAt
  const attemptedFastLines = new Set()
  const recordTimeoutProbe = (line, state) => {
    if (!timing || state.recorded) return
    state.recorded = true
    timing({ phase: 'line_probe', ms: Date.now() - state.startedAt, provider: line.provider, label: line.label, result: 'failed', reason: 'probe_timeout' })
  }
  const probeOneBounded = async (line, ms) => {
    const controller = new AbortController()
    const state = { recorded: false, startedAt: timing ? Date.now() : 0 }
    const timer = setTimeout(() => controller.abort(), ms)
    try {
      return await Promise.race([
        probeOne(line, controller.signal, state).catch(() => null),
        new Promise((resolve) => setTimeout(() => { recordTimeoutProbe(line, state); resolve({ line, ok: false, url: line.url || '', kind: '', error: 'probe_timeout' }) }, ms)),
      ])
    } finally { clearTimeout(timer) }
  }
  // 快路径：原站默认 ticket 线，或者调用方带 preferred（点下一集就是这种请求）。
  // preferred 只单独有界探测这一条，成功立刻返回；失败就落到下面的提前返回块接着试别的线，
  // 不再走 probeCandidates 全量探测（实测带 preferred 全量要 18 秒）。
  let tryPreferredSecond = false
  // 非手选、无 preferred 首探跟五层排序一致：取五层后的队首健康线。
  // 队首是 ticket 才走单条有界首探；队首是直链时交给下方并行块按五层顺序探测（前缀保护 + 慢首条放行），
  // 不再跳过直链挑后面的 ticket，也不让采集默认 ticket 越过同桶官方线。
  const topHealthyStartLine = startOd ? (lines.find((l) => health.get(l.provider)?.verdict !== 'dup') || null) : null
  const defaultFastLine = startOd
    ? (topHealthyStartLine?.ticket ? topHealthyStartLine : null)
    : (lines.find((l) => l.originDefault && l.ticket && health.get(l.provider)?.verdict !== 'dup') || null)
  if (!requestedLine && !strictLine && (preferred || defaultFastLine)) {
    const preferredLine = preferred
      ? lines.find((l) => lineKey(l.provider, l.label) === String(preferred) || l.provider === String(preferred))
      : null
    let defLine = preferred ? preferredLine : defaultFastLine
    const primaryDefLine = defLine
    tryPreferredSecond = !!preferred
    // 明确要求更高清晰度（quality=1080 而 preferred 线只有 720）时，不能为了快把用户降到低清晰度：
    // 先交给下面的已验证直链快取/完整选线按清晰度挑（审核 P1-1 语义不变）。
    const preferredQualityOk = !(Number(targetQuality) > 0 && preferredLine && (qualityRank(preferredLine.label) || 0) < Number(targetQuality))
    if (defLine && (preferredLine ? preferredQualityOk : true)) {
      originTicketAttempted = true
      const fastStartedAt = Date.now()
      attemptedFastLines.add(defLine)
      // 默认线探测上限 3.4s，并给后续接力线预留至少 0.9s：整体快取路径此前已耗时时按剩余预算收缩。
      const defBoundMs = Math.max(800, Math.min(fastBudgets.defaultMaxMs, FAST_PLAY_TOTAL_MS - fastElapsed() - fastBudgets.defaultReserveMs))
      // A2.2 单条快路径软熔断：首选超过 4s 未返回时，若首选未失败/未出现 rate_limited，
      // 并行启动 1 条备选（以首选线语言桶为准：同语言桶、优先 1080P 官方、排除 4K/海外）。
      // 首选不取消，谁先成功用谁；同时最多 2 条探测在跑。已启动过备选则不再叠旧的「第二条」串行探测。
      const SOFT_FUSE_AFTER_MS = 4000
      let primaryDone = false
      let altStarted = false
      let softFuseUsed = false
      let fuseRateLimited = false
      const rateSeqAtStart = rateLimitedSeq
      const primaryP = probeOneBounded(primaryDefLine, defBoundMs).then((v) => v, () => null)
      const defOutcome = await new Promise((resolve) => {
        let finished = false
        let primaryResult = null
        let altResult = null
        let altDone = false
        const finish = (value) => {
          if (finished) return
          finished = true
          clearTimeout(fuseTimer)
          resolve(value)
        }
        const checkBothFailed = () => {
          if (primaryDone && (!altStarted || altDone)) finish({ item: primaryResult, winnerLine: primaryDefLine, altItem: altResult })
        }
        const onItem = (which, line, item) => {
          if (finished) return
          if (item?.error === 'rate_limited') fuseRateLimited = true
          if (item?.ok && (item.mediaUrl || item.url)) {
            finish({ item, winnerLine: line, altItem: which === 'alt' ? item : null })
            return
          }
          if (which === 'primary') { primaryDone = true; primaryResult = item } else { altDone = true; altResult = item }
          checkBothFailed()
        }
        const fuseTimer = setTimeout(() => {
          if (finished || primaryDone || fuseRateLimited || rateLimitedSeq !== rateSeqAtStart) {
            timing?.({ phase: 'softFuse', triggered: false, reason: finished ? 'finished' : primaryDone ? 'primary_done' : 'rate_limited' })
            return
          }
          // 备选：与首选同一语言桶（无后缀同属默认语言桶），优先 1080P 官方，排除 4K/海外与 dup/member。
          const prefBucket = startLangOf(primaryDefLine.label)
          const altLine = lines
            .filter((l) => l !== primaryDefLine && !attemptedFastLines.has(l) && startLangOf(l.label) === prefBucket
              && !isPremiumOrOverseas(l) && !['dup', 'member'].includes(String(health.get(l.provider)?.verdict || '')))
            .sort((a, b) => {
              if (preferred) return compareLinePriority(a, b, successfulProviders)
              const bucketRank = (line) => {
                if (isStartOfficial1080(line)) return 0
                if (isOfficialLineLabel(line)) return 1
                return 2
              }
              return (bucketRank(a) - bucketRank(b)) || compareLinePriority(a, b, successfulProviders)
            })[0]
          if (!altLine) {
            timing?.({ phase: 'softFuse', triggered: false, reason: 'no_candidate' })
            return
          }
          altStarted = true
          softFuseUsed = true
          timing?.({ phase: 'softFuse', triggered: true, provider: altLine.provider, label: altLine.label })
          attemptedFastLines.add(altLine)
          const altBoundMs = Math.max(800, Math.min(fastBudgets.defaultMaxMs, FAST_PLAY_TOTAL_MS - fastElapsed() - fastBudgets.defaultReserveMs))
          probeOneBounded(altLine, altBoundMs).then((item) => onItem('alt', altLine, item), () => onItem('alt', altLine, null))
        }, SOFT_FUSE_AFTER_MS)
        primaryP.then((item) => onItem('primary', primaryDefLine, item), () => onItem('primary', primaryDefLine, null))
      })
      defLine = defOutcome.winnerLine
      const defItem = defOutcome.item
      const defUrl = defItem?.mediaUrl || defItem?.url || ''
      // 默认线探测成功：立即返回（只探了这一条）。
      if (defItem?.ok && defUrl) {
        // 片头片尾读取与落盘已验证直链互不依赖，并行做（各省一次 D1 往返的关键路径等待）。
        const [{ skip: localSkip }] = await Promise.all([
          localSkipSettings(env, showId, idx),
          defItem.tentative ? Promise.resolve() : saveSource(env, showId, Number(idx), { provider: defLine.provider, label: defLine.label, url: defUrl, kind: defItem.kind, fingerprint: defItem.fingerprint, segments: defItem.segments, duration: defItem.duration, quality: Number(defItem.height) || null, status: 'ok' }).catch(() => {}),
        ])
        const value = buildFastPlayValue(defLine, defUrl, defItem.kind, { verified: !defItem.tentative, fingerprint: defItem.fingerprint, segments: defItem.segments, duration: defItem.duration, width: defItem.width || 0, quality: Number(defItem.height || defItem.variantHeight) || 0, qualitySource: defItem.qualitySource || 'unknown', firstSegmentMs: defItem.firstSegmentMs ?? null, fromCache: defItem.fromCache, skip: localSkip })
        playCache.set(key, { at: Date.now(), value })
        return value
      }
      // 默认线软失败（探测超时/出口不可达/限流）：地址已拿到，按既有语义当未验证默认线返回，
      // 不因为 Worker 出口问题换别家（与 tentativeDefault 分支一致）。
      if (defItem?.tentative && defUrl) {
        const { skip: localSkip } = await localSkipSettings(env, showId, idx)
        const value = buildFastPlayValue(defLine, defUrl, defItem.kind || (/\.m3u8(\?|$)/i.test(defUrl) ? 'hls' : 'mp4'), { verified: false, probeDegraded: true, chosenStatus: 'unknown', fingerprint: defItem.fingerprint, quality: Number(defItem.height || defItem.variantHeight) || 0, skip: localSkip, originDefaultStatus: defItem.error || 'unknown' })
        playCache.set(key, { at: Date.now(), value })
        return value
      }
      // 默认线硬失败/会员/延迟：最多再完整探测下一条（限时），再不行落到下面的并行提前返回块，
      // 不再落回全量重探（全量会把慢线超时再吃一遍，实测拖到 19 秒）。
      // preferred 失败后不再走这里的「第二条」，直接落到提前返回块按优先顺序接着试。
      const second = (tryPreferredSecond || softFuseUsed) ? null : candidates.find((l) => l !== primaryDefLine)
      if (second && fastElapsed() < fastBudgets.secondGateMs) {
        attemptedFastLines.add(second)
        const item = await probeOneBounded(second, Math.max(600, Math.min(fastBudgets.secondMaxMs, FAST_PLAY_TOTAL_MS - fastElapsed() - fastBudgets.secondReserveMs))).catch(() => null)
        if (item?.ok) {
          const { skip: localSkip } = await localSkipSettings(env, showId, idx)
          const url2 = item.mediaUrl || item.url
          await saveSource(env, showId, Number(idx), { provider: second.provider, label: second.label, url: url2, kind: item.kind, fingerprint: item.fingerprint, segments: item.segments, duration: item.duration, quality: Number(item.height) || null, status: 'ok' }).catch(() => {})
          const defaultSoft = !!defItem && (defItem.deferred || isSoftProbeFailure(defItem.error, defItem))
          const value = buildFastPlayValue(second, url2, item.kind, { verified: true, probeDegraded: defaultSoft, fingerprint: item.fingerprint, segments: item.segments, duration: item.duration, quality: Number(item.height || item.variantHeight) || 0, skip: localSkip, originDefaultStatus: defaultSoft ? (defItem.error || 'unknown') : 'unavailable', optionStatuses: defItem ? { [`${defLine.provider}|${defLine.label}`]: probeStatus(defItem) } : {} })
          playCache.set(key, { at: Date.now(), value })
          return value
        }
      }
    }
  }

  // 没有原站默认记录时（对照表只有 87 部，热门大半不在内）：并行探测但首个达标线即返回，
  // 不再等全部线探完（顺序逐条探测会被慢失败线逐个累加超时）；达标后停止启动新探测，
  // 在途探测在 ctx.waitUntil 后台收尾（失败照旧落盘、撞指纹照旧拉黑，下次请求生效）。
  // 有原站默认记录但默认线是直链时同样走这里（前缀规则保证默认线优先，慢首条并行回归仍成立：
  // 并行启动、好线在慢首条失败前已开始探测）；默认 ticket 线在上面失败后也落到这里（限时重探另一批线）。
  if (!requestedLine && !strictLine) {
    // 无手选、无 preferred 时采用官方优先并兼顾原站默认语言桶的五层顺序；
    // preferred 请求与其它请求继续沿用此前的排序。
    // 非手选、无 preferred 时用五层 startRank；preferred 或没有原站默认记录时保持历史排序。
    const earlyTier = (l) => {
      if (!preferred && startOd) return startRank(l)
      if (l.originDefault) return 0
      return linePriorityRank(l) * 2 + (l.ticket ? 1 : 0)
    }
    const earlyCandidates = candidates.filter((l) => !attemptedFastLines.has(l)).sort((a, b) => {
      const ta = earlyTier(a)
      const tb = earlyTier(b)
      if (ta !== tb) return ta - tb
      return compareLinePriority(a, b, successfulProviders)
    })
    const queueFirstLine = earlyCandidates[0] || null
    const seqProbed = []
    let fallbackOk = null
    let tentativeFallback = null
    const saveSeqFailure = async (item) => {
      if (item.url && !item.tentative && !isSoftProbeFailure(item.error, item) && !['member', 'resolve_failed'].includes(item.error)) {
        await saveSource(env, showId, Number(idx), { provider: item.line.provider, label: item.line.label, url: item.url, kind: item.kind, quality: Number(item.height) || null, status: item.error || 'dead' }).catch(() => {})
      }
    }
    const returnSeq = async (item) => {
      const { skip: localSkip } = await localSkipSettings(env, showId, idx)
      const url = item.mediaUrl || item.url
      if (!item.tentative) await saveSource(env, showId, Number(idx), { provider: item.line.provider, label: item.line.label, url, kind: item.kind, fingerprint: item.fingerprint, segments: item.segments, duration: item.duration, quality: Number(item.height) || null, status: 'ok' }).catch(() => {})
      const value = buildFastPlayValue(item.line, url, item.kind, {
        verified: !item.tentative,
        probeDegraded: !!item.tentative,
        chosenStatus: probeStatus(item),
        fingerprint: item.fingerprint,
        segments: item.segments,
        duration: item.duration,
        width: item.width || 0,
        quality: Number(item.height || item.variantHeight) || 0,
        qualitySource: item.qualitySource || 'unknown',
        firstSegmentMs: item.firstSegmentMs ?? null,
        fromCache: item.fromCache,
        skip: localSkip,
        originDefaultStatus: item.line.originDefault ? 'ok' : (() => { const od = seqResults.find((it) => it?.line?.originDefault); if (!od) return 'not_in_lines'; const st = probeStatus(od); return st === 'unknown' ? (od.error || 'unknown') : 'unavailable' })(),
        probedItems: seqProbed,
        tried: seqProbed.filter((it) => !it.ok).map((it) => ({ label: it.line.label, provider: it.line.provider, reason: it.error || 'unavailable', quality: Number(it.height || it.variantHeight) || 0 })),
      })
      playCache.set(key, { at: Date.now(), value })
      return value
    }
    let cursor = 0
    let stopping = false
    let earlyWinner = null
    let resolveEarly
    const earlyPromise = new Promise((resolve) => { resolveEarly = resolve })
    // 按排序下标记录完成结果：靠前的线先探完才算数，避免后面的直链抢在官方 ticket 前竞速胜出；
    // 靠前线迟迟不完成超过 1.5 秒时放行后面的达标线（慢首条不绑架整单）。
    const seqResults = new Array(earlyCandidates.length)
    const seqStartedAt = new Array(earlyCandidates.length).fill(0)
    let prefixTimer = null
    const acceptable = (item) => {
      if (!item?.ok) return false
      // 非手选、无 preferred 且有原站默认桶：官方层（五层 rank<4）按层级优先，不被网页默认 quality=1080
      // 的实测清晰度门槛挤给低层采集线（与同层官方 ticket 首探成功直接返回保持一致）；
      // 原站默认线在无同桶 1080 官方时保留既有豁免（D-a 第 3 步）。preferred / 无默认记录保持原清晰度门槛。
      if (!preferred && startOd && (startRank(item.line) < 4 || (!startOff1080InLang.length && item.line === startOd))) return true
      const q = Number(item.height || item.variantHeight) || 0
      return requestedQuality <= 0 || q >= requestedQuality
    }
    const checkEarly = (force = false) => {
      if (earlyWinner) return
      for (let i = 0; i < earlyCandidates.length; i++) {
        const item = seqResults[i]
        if (!item) {
          // force（前面的线等了 1.5 秒还没结果）：跳过它继续看后面有没有已达标的线，
          // 不能在这里读 item.ok 抛错（会让提前返回失效，白等慢首条超时）。
          if (force) continue
          if (seqStartedAt[i] && Date.now() - seqStartedAt[i] > 1500) return checkEarly(true)
          if (seqStartedAt[i] && !prefixTimer) {
            prefixTimer = setTimeout(() => checkEarly(true), 1600)
          }
          return
        }
        if (item.ok && !fallbackOk) fallbackOk = item
        if (acceptable(item)) {
          earlyWinner = item
          stopping = true
          if (prefixTimer) clearTimeout(prefixTimer)
          resolveEarly(item)
          return
        }
      }
    }
    // 排在前面的线（靠前的 worker 槽）优先：队首线超时上限按剩余总预算收缩，
    // 但绝不低于 800ms，保证达标线在 deadline 前有机会返回。
    const probeWithTimeout = async (line, startedIdx = 0) => {
      // 只有 2 个 worker，且下标靠前的线最重要：worker 取到下标 0（队首）时给它完整上限，
      // 其余位置的线（下标 > 0）最多等前面窗口的 25%，用完就把槽位让给下一个候选
      // （原站默认线路在队首时它自己就是下标 0；其余线的慢探测不能挡住可播的备用线）。
      const budgetLeft = FAST_PLAY_TOTAL_MS - fastElapsed()
      const cap = startedIdx === 0 ? fastBudgets.earlyProbeTimeoutMs : Math.min(fastBudgets.earlyProbeTimeoutMs, Math.max(800, Math.round(fastBudgets.earlyProbeTimeoutMs * 0.25)))
      const ms = Math.max(800, Math.min(cap, budgetLeft))
      const controller = new AbortController()
      const state = { recorded: false, startedAt: timing ? Date.now() : 0 }
      const timer = setTimeout(() => controller.abort(), ms)
      try {
        return await Promise.race([
          probeOne(line, controller.signal, state).catch(() => null),
          new Promise((resolve) => setTimeout(() => { recordTimeoutProbe(line, state); resolve({ line, ok: false, url: line.url || '', kind: '', error: 'probe_timeout' }) }, ms)),
        ])
      } finally { clearTimeout(timer) }
    }
    // 本次请求里一旦出现 rate_limited（原站 429 或子请求预算用尽）：不再启动新的并行 worker，
    // 剩下的线按顺序一条一条试，避免继续把原站打到 429。
    let rateLimitedSeen = false
    const WAIT_RETRY_AFTER_MAX_MS = 2000
    const workerLoop = async () => {
      while (cursor < earlyCandidates.length && !stopping && !rateLimitedSeen) {
        if (!budget.canSpend(1)) break
        const myIndex = cursor++
        const line = earlyCandidates[myIndex]
        seqStartedAt[myIndex] = Date.now()
        const item = await probeWithTimeout(line, line === queueFirstLine ? 0 : 1)
        if (!item) continue
        seqResults[myIndex] = item
        seqProbed.push(item)
        if (item.error === 'rate_limited' || item.error === 'probe_budget_exceeded') rateLimitedSeen = true
        if (!item.ok) {
          await saveSeqFailure(item)
          // 限流/显式 Retry-After：>2 秒就换下一条线，不干等（resolveTicket 内部重试保持不变，不再加一层）。
          if ((item.error === 'rate_limited' || Number(item.retryAfterMs) > 0) && Number(item.retryAfterMs) > WAIT_RETRY_AFTER_MAX_MS) rateLimitedSeen = true
          if (item.tentative && (item.mediaUrl || item.url) && !tentativeFallback) tentativeFallback = item
        } else if (item.ok && !fallbackOk) {
          fallbackOk = item
        }
        checkEarly()
      }
    }
    const workers = Promise.all(Array.from({ length: Math.min(earlyCandidates.length, 2) }, () => workerLoop()))
    // 总 deadline 按全局快速路径预算剩余时间计算（不再从本块起算固定 5 秒，避免默认线超时再叠 5 秒全量）：
    // 此前没有达标线就停启动新探测并收尾，不再落回全量重探
    // （全量重探会把慢线超时再吃一遍，实测出现过 20 秒最慢；无可用线时回可重试错误，
    // 前端自动重试一次、或下次请求吃已落盘的单线结果，远好于让用户等 20 秒）。
    const earlyDeadlineMs = Math.max(400, FAST_PLAY_TOTAL_MS - fastElapsed())
    const deadline = new Promise((resolve) => setTimeout(() => resolve('deadline'), earlyDeadlineMs))
    const raceResult = await Promise.race([earlyPromise.then(() => earlyWinner), workers.then(() => null), deadline])
    const winner = raceResult === 'deadline' ? null : raceResult
    if (prefixTimer) clearTimeout(prefixTimer)
    stopping = true
    if (winner || fallbackOk || tentativeFallback) {
      // 在途探测后台收尾；未启动的线不再探，避免达标后继续烧子请求/CPU。
      if (ctx?.waitUntil) ctx.waitUntil(workers.catch(() => {}))
      else workers.catch(() => {})
      return returnSeq(winner || fallbackOk || tentativeFallback)
    }
    if (raceResult === 'deadline') {
      if (ctx?.waitUntil) ctx.waitUntil(workers.catch(() => {}))
      else workers.catch(() => {})
      const err = new Error('线路探测超时，请稍后重试')
      err.status = 502
      err.retryable = true
      throw err
    }
    // 并行提前返回全失败才落回全量并行（极少数需要原站默认软失败重试/并发挤压恢复的情况）。
  }

  // 快速路径已用完总预算仍全失败：直接回可重试错误，不落回全量重探（会把慢线超时再吃一遍）。
  if (!requestedLine && !preferred && !strictLine && fastElapsed() > FAST_PLAY_TOTAL_MS) {
    const err = new Error('线路探测超时，请稍后重试')
    err.status = 502
    err.retryable = true
    throw err
  }
  // 不再固定只探前 8 条：前 8 条全失败时第 9 条可能正好能播。
  // 真正的上限是子请求预算；预算用完的线路由 probeOne 标成「未探测」，绝不标 dead。
  const allCandidates = candidates.filter(Boolean)
  let probed = await probeCandidates(allCandidates, probeOne, { concurrency: 4, timeoutMs: 7000, budgetMs: 20000 })

  // 原站默认线路只有「超时/预算不足」这类软失败时单独再试一次：
  // 并发探测会把它挤到超时，导致默认线路被换成别的线路，与原站不一致。
  // 只对对照表命中的线路重试，上游 selected（列表第一条）不算默认项。
  const retryPlan = requestedLine ? { index: -1, retry: false } : planOriginRetry(probed, originDefault)
  if (retryPlan.retry) {
    const retried = await probeCandidates([probed[retryPlan.index].line], probeOne, { concurrency: 1, timeoutMs: 12000, budgetMs: 13000 })
    // 重试如果给出明确失败（会员/HTTP 403 等），也要用它替换，避免把该线路报成「超时、状态未知」。
    probed = mergeOriginRetry(probed, retryPlan.index, retried[0])
  }

  for (const item of probed) {
    if (!item.ok) {
      tried.push({ label: item.line.label, provider: item.line.provider, reason: item.error || 'unavailable', quality: Number(item.height || item.variantHeight) || 0 })
      // 软失败（Worker 出口拿不到媒体、限流、预算不足）不能写回 sources：
      // 否则一次 fetch_failed 就会把之前已验证的直链和指纹清掉，之后连缓存也没得复用。
      if (item.url && !item.tentative && !isSoftProbeFailure(item.error, item) && !['member', 'resolve_failed'].includes(item.error)) {
        await saveSource(env, showId, Number(idx), { provider: item.line.provider, label: item.line.label, url: item.url, kind: item.kind, quality: Number(item.height) || null, status: item.error || 'dead' })
      }
    }
  }
  skip = await loadSkipSettings(env, showId)
  const mediaCandidates = probed.map((item) => ({ ...item.line, ...item, quality: Number(item.height || item.variantHeight) || 0 }))
  // 原站默认线路解析出了地址、只是 Worker 出口探测超时/失败时，不要因为我们的网络
  // 限制把用户切到别家线路：浏览器在用户自己的网络里仍可能正常播放。标记为未验证交给播放器。
  const tentativeDefault = !requestedLine && !mediaCandidates.some((item) => item.ok && item.originDefault)
    ? mediaCandidates.find((item) => item.originDefault && item.tentative && item.url)
    : null
  const chosen = requestedLine
    ? mediaCandidates.find((item) => matchesLineKey(item, requestedLine) && item.ok) || selectPlayable(mediaCandidates.filter((item) => !matchesLineKey(item, requestedLine)), { preferred, targetQuality: requestedQuality })
    : tentativeDefault
      ? { ...tentativeDefault, ok: true, kind: tentativeDefault.kind || (/\.m3u8(\?|$)/i.test(tentativeDefault.url) ? 'hls' : 'mp4'), mediaUrl: tentativeDefault.url, quality: 0 }
      : selectPlayable(mediaCandidates, { preferred, targetQuality: requestedQuality })
  // 原站默认线路到底怎么了，要明确告诉前端：限流/出口探测失败不是「线路死了」。
  const defaultItem = mediaCandidates.find((item) => item.originDefault)
  const defaultUnverified = !!defaultItem && !defaultItem.ok && isSoftProbeFailure(defaultItem.error, defaultItem)
  const originDefaultStatus = !defaultItem ? 'not_in_lines'
    : defaultItem.ok ? 'ok'
      : defaultUnverified ? (defaultItem.error || 'unknown')
        : 'unavailable'
  if (chosen) {
    const { line, mediaUrl, fingerprint: fp, kind, segments, duration, height = 0, width = 0 } = chosen
    const quality = Number(height || chosen.variantHeight) || 0
    const url = mediaUrl || chosen.url
    // 未验证线路不能写进 sources 冒充已验证片源。
    if (!chosen.tentative) await saveSource(env, showId, Number(idx), { provider: line.provider, label: line.label, url, kind, fingerprint: fp, segments, duration, quality: quality || null, status: 'ok' })
    const value = {
      showId,
      idx: Number(idx),
      url,
      kind,
      episodeNumber: Number(gotNum ?? wantNum),
      line: line.label,
      provider: line.provider,
      segments,
      duration,
      width,
      quality,
      qualitySource: chosen.qualitySource || 'unknown',
      firstSegmentMs: chosen.firstSegmentMs ?? null,
      fingerprint: fp,
      verified: !chosen.tentative,
      probeDegraded: !!chosen.tentative || (defaultUnverified && chosen.line.provider !== defaultItem.line.provider),
      originDefaultStatus,
      sourceFromCache: !!chosen.fromCache,
      skip,
      options: probed.map((item) => ({
        provider: item.line.provider,
        label: item.line.label,
        key: lineKey(item.line.provider, item.line.label),
        group: item.line.group || (isOfficialLineLabel(item.line) ? 'official' : 'normal'),
        originDefault: !!item.line.originDefault,
        mode: item.line.ticket ? 'ticket' : 'direct',
        status: probeStatus(item),
        quality: Number(item.height || item.variantHeight) || 0,
        successRate: item.line.stats?.total >= 2 ? item.line.stats.successes / item.line.stats.total : null,
        selected: item.line.provider === line.provider && String(item.line.label) === String(line.label),
      })),
      candidateProviders: probed.filter((item) => item.ok).map((item) => item.line.provider),
      tried,
    }
    playCache.set(key, { at: Date.now(), value })
    return value
  }

  if (preferred && tried.length) {
    const reason = tried[0].reason
    const tip =
      reason === 'member'
        ? '该线路需要登录或会员，匿名无法播放'
        : reason === 'placeholder_image'
          ? '该线路匿名只返回占位图，需要登录'
          : reason === 'episode_collision' || reason === 'same_as_first_episode'
            ? '该线路内容与其它集重复（串集），已停用'
            : `该线路暂不可用（${reason}）`
    throw new Error(tip)
  }
  if (tried.length && tried.every((t) => t.reason === 'member')) throw new Error('该集为会员片源，需要登录后才能播放')
  throw new Error(`线路解析失败：${tried.map((t) => `${t.label}:${t.reason}`).slice(0, 6).join(' / ') || '没有可用线路'}`)
}

const parseJSON = (v, d) => {
  try {
    const x = JSON.parse(v ?? 'null')
    return x ?? d
  } catch {
    return d
  }
}
// 列表项统一结构（分类热榜直查 / 普通查询共用，避免前端拿到原始行）
const listItemOf = (r) => {
  const official = officialEpisodeCount(r.remarks, r.episode_count, r.available_episode_count)
  return {
    id: r.id,
    title: r.title,
    year: r.year,
    kind: r.kind,
    area: r.area,
    language: r.language,
    genres: Array.isArray(r.genres) ? r.genres : parseJSON(r.genres, []),
    poster: r.poster,
    poster_hd: r.poster_hd || '',
    backdrop_hd: r.backdrop_hd || '',
    netflix: netflixFromRow(r),
    remarks: r.remarks,
    episodeCount: official || r.episode_count,
    availableEpisodeCount: official || r.available_episode_count,
    heatValue: r.heat_value,
    updatedAt: textOf(r.updated_at),
  }
}

const textOf = (v) => {
  if (!v) return null
  if (typeof v !== 'string') return v
  if (v[0] !== '{') return v
  try {
    const o = JSON.parse(v)
    return o.display_text || o.text || null
  } catch {
    return v
  }
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const PASSWORD_ITERATIONS = 100000
const textEncoder = new TextEncoder()

function bytesToB64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function b64urlToBytes(value) {
  const base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), (c) => c.charCodeAt(0))
}

async function sha256Hex(value) {
  return hex(await crypto.subtle.digest('SHA-256', textEncoder.encode(String(value))))
}

async function hashPassword(password, salt = crypto.getRandomValues(new Uint8Array(16)), iterations = PASSWORD_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256)
  return `pbkdf2-sha256$${iterations}$${bytesToB64url(salt)}$${bytesToB64url(new Uint8Array(bits))}`
}

async function verifyPassword(password, encoded) {
  const [algorithm, iterationsText, saltText, expected] = String(encoded || '').split('$')
  const iterations = Number(iterationsText)
  if (algorithm !== 'pbkdf2-sha256' || !Number.isInteger(iterations) || iterations < 100000 || !saltText || !expected) return false
  const actual = await hashPassword(password, b64urlToBytes(saltText), iterations)
  return safeEqual(actual, encoded)
}

function cleanUsername(value) {
  return String(value || '').normalize('NFKC').trim()
}

function usernameKey(value) {
  return cleanUsername(value).toLocaleLowerCase('zh-CN')
}

function validUsername(value) {
  return /^[\p{L}\p{N}_-]{3,24}$/u.test(cleanUsername(value))
}

const AVATAR_IDS = new Set(['cat', 'dog', 'bear', 'rabbit', 'panda', 'fox', 'penguin', 'frog', 'dino', 'chick'])

function publicUser(row) {
  return { id: row.id, username: row.username, avatar: row.avatar || '', createdAt: Number(row.created_at) || null }
}

function bearerToken(request) {
  const match = /^Bearer\s+([A-Za-z0-9_-]{32,128})$/i.exec(request.headers.get('authorization') || '')
  return match ? match[1] : ''
}

async function createSession(env, userId) {
  const token = bytesToB64url(crypto.getRandomValues(new Uint8Array(32)))
  const tokenHash = await sha256Hex(token)
  const now = Date.now()
  const expiresAt = now + SESSION_TTL_MS
  await dbRun(
    env,
    'INSERT INTO auth_sessions(token_hash,user_id,created_at,expires_at,last_seen_at) VALUES(?,?,?,?,?)',
    tokenHash,
    userId,
    now,
    expiresAt,
    now
  )
  return { token, tokenHash, expiresAt }
}

async function authenticate(request, env) {
  const token = bearerToken(request)
  if (!token) return null
  const tokenHash = await sha256Hex(token)
  const row = await dbFirst(
    env,
    `SELECT u.id,u.username,u.avatar,u.created_at,s.expires_at,s.last_seen_at
     FROM auth_sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=?`,
    tokenHash
  ).catch(() => null)
  if (!row) return null
  const now = Date.now()
  if (Number(row.expires_at) <= now) {
    await dbRun(env, 'DELETE FROM auth_sessions WHERE token_hash=?', tokenHash).catch(() => {})
    return null
  }
  if (now - Number(row.last_seen_at || 0) > 24 * 60 * 60 * 1000) {
    await dbRun(env, 'UPDATE auth_sessions SET last_seen_at=? WHERE token_hash=?', now, tokenHash).catch(() => {})
  }
  return { ...publicUser(row), tokenHash }
}

function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown'
}

async function rateLimitHit(env, bucket, limit, windowMs) {
  const key = await sha256Hex(bucket)
  const now = Date.now()
  const row = await dbFirst(env, 'SELECT attempts,window_start FROM auth_attempts WHERE bucket=?', key).catch(() => null)
  if (!row || Number(row.window_start) <= now - windowMs) {
    await dbRun(
      env,
      `INSERT INTO auth_attempts(bucket,attempts,window_start) VALUES(?,?,?)
       ON CONFLICT(bucket) DO UPDATE SET attempts=excluded.attempts,window_start=excluded.window_start`,
      key,
      1,
      now
    )
    return false
  }
  if (Number(row.attempts) >= limit) return true
  await dbRun(env, 'UPDATE auth_attempts SET attempts=attempts+1 WHERE bucket=?', key)
  return false
}

async function clearRateLimit(env, bucket) {
  await dbRun(env, 'DELETE FROM auth_attempts WHERE bucket=?', await sha256Hex(bucket)).catch(() => {})
}

function parseProgress(body, fallbackShowId = '') {
  const showId = String(body.showId || fallbackShowId || '').trim().slice(0, 160)
  const idx = Number(body.idx)
  const position = Number(body.position)
  const duration = body.duration === null || body.duration === undefined || body.duration === '' ? null : Number(body.duration)
  if (!showId || !Number.isInteger(idx) || idx < 0 || idx > 1000000) return null
  if (!Number.isFinite(position) || position < 0 || position > 86400) return null
  if (duration !== null && (!Number.isFinite(duration) || duration <= 0 || duration > 86400)) return null
  return { showId, idx, position, duration }
}

async function listUserProgress(env, userId, { showId = '', limit = 100 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100))
  const rows = showId
    ? await dbAll(
        env,
        `SELECT p.show_id,p.idx,p.position,p.duration,p.updated_at,
                s.title,s.poster,s.poster_hd,s.backdrop_hd,s.content_kind,s.year,s.area,s.remarks,s.episode_count,s.available_episode_count,s.netflix_regions,s.netflix_original
         FROM user_progress p LEFT JOIN shows s ON s.id=p.show_id
         WHERE p.user_id=? AND p.show_id=? ORDER BY p.updated_at DESC LIMIT ?`,
        userId,
        showId,
        safeLimit
      )
    : await dbAll(
        env,
        `SELECT p.show_id,p.idx,p.position,p.duration,p.updated_at,
                s.title,s.poster,s.poster_hd,s.backdrop_hd,s.content_kind,s.year,s.area,s.remarks,s.episode_count,s.available_episode_count,s.netflix_regions,s.netflix_original
         FROM user_progress p LEFT JOIN shows s ON s.id=p.show_id
         WHERE p.user_id=? ORDER BY p.updated_at DESC LIMIT ?`,
        userId,
        safeLimit
      )
  return rows.map((row) => ({
    showId: row.show_id,
    idx: Number(row.idx) || 0,
    position: Number(row.position) || 0,
    duration: row.duration === null ? null : Number(row.duration),
    updatedAt: row.updated_at,
    title: row.title || row.show_id,
    poster: row.poster || '',
    poster_hd: row.poster_hd || '',
    backdrop_hd: row.backdrop_hd || '',
    netflix: netflixFromRow(row),
    kind: row.content_kind || 'series',
    year: row.year || '',
    area: row.area || '',
    remarks: row.remarks || '',
    episodeCount: Number(row.episode_count) || 0,
    availableEpisodeCount: Number(row.available_episode_count) || 0,
  }))
}

async function saveUserProgress(env, userId, item) {
  await dbRun(
    env,
    `INSERT INTO user_progress(user_id,show_id,idx,position,duration,updated_at)
     VALUES(?,?,?,?,?,datetime('now'))
     ON CONFLICT(user_id,show_id) DO UPDATE SET
       idx=excluded.idx,position=excluded.position,duration=excluded.duration,updated_at=excluded.updated_at`,
    userId,
    item.showId,
    item.idx,
    item.position,
    item.duration
  )
}

function filterCalendarDays(days, mergeMap) {
  if (!Array.isArray(days)) return []
  return days.map((day) => {
    if (!day || typeof day !== 'object') return day
    const copy = { ...day }
    for (const key of ['items', 'cards', 'shows', 'list']) {
      if (Array.isArray(day[key])) {
        copy[key] = day[key].filter((it) => it && !mergeMap.has(String(it.id || '')) && !mergeMap.has(String(it.showId || it.show_id || '')))
      }
    }
    return copy
  })
}

async function netflixTop10Payload(env, origin = '') {
  const absPoster = (raw) => (raw && String(raw).startsWith('/') && origin ? String(origin).replace(/\/+$/, '') + raw : (raw || ''))
  const meta = await dbFirst(env, 'SELECT week_start,week_end,label,fetched_at,entry_count FROM netflix_top10_meta ORDER BY week_start DESC LIMIT 1').catch(() => null)
  const regionsMeta = NETFLIX_TOP10_REGIONS.map((code) => ({ code, name: NETFLIX_REGION_NAMES[code] || code }))
  const emptyLists = () => Object.fromEntries(NETFLIX_TOP10_REGIONS.map((code) => [code, { movie: [], tv: [] }]))
  if (!meta) {
    return { object: 'netflix-top10', available: false, period: null, updatedAt: 0, regions: regionsMeta, lists: emptyLists() }
  }
  const rows = await dbAll(env, 'SELECT * FROM netflix_top10_entries WHERE week_start=? ORDER BY region,media_type,rank', meta.week_start).catch(() => [])
  const mergeMap = await loadShowMergeMap(env)
  const resolveMappedId = (id) => mergeMap.get(String(id)) || String(id)
  const showIds = [...new Set(rows.filter((r) => r.in_library && r.show_id).map((r) => resolveMappedId(r.show_id)))]
  const byId = new Map()
  const epStats = new Map()
  for (let i = 0; i < showIds.length; i += 80) {
    const chunk = showIds.slice(i, i + 80)
    const marks = chunk.map(() => '?').join(',')
    const found = await dbAll(
      env,
      `SELECT id,title,poster,poster_hd,content_kind,tmdb_media,available_episode_count,netflix_regions,netflix_original FROM shows WHERE id IN (${marks})`,
      ...chunk
    ).catch(() => [])
    for (const show of found) byId.set(String(show.id), show)
    // 只查当周涉及影片的分集 token（走 idx_episodes_show），「有条目但 0 集可播」按暂无片源处理。
    const statsRows = await dbAll(
      env,
      `SELECT show_id, COUNT(*) AS total_eps, SUM(CASE WHEN token IS NOT NULL AND token<>'' THEN 1 ELSE 0 END) AS playable_eps FROM episodes WHERE show_id IN (${marks}) GROUP BY show_id`,
      ...chunk
    ).catch(() => [])
    for (const st of statsRows) epStats.set(String(st.show_id), st)
  }
  const lists = emptyLists()
  for (const row of rows) {
    if (!lists[row.region] || !lists[row.region][row.media_type]) continue
    const show = row.in_library ? byId.get(resolveMappedId(row.show_id || '')) : null
    const st = show ? epStats.get(String(show.id)) : null
    const playableCount = !show ? 0
      : st ? Number(st.playable_eps || 0)
        : (Number(show.available_episode_count) > 0 || show.available_episode_count == null ? 1 : 0)
    const inLibrary = !!show && libraryContentKindMatches(row.media_type, show.content_kind, show) && playableCount > 0
    lists[row.region][row.media_type].push({
      rank: Number(row.rank) || 0,
      inLibrary,
      showId: inLibrary ? String(show.id) : null,
      title: inLibrary ? show.title : (row.display_title || row.netflix_title || ''),
      poster: absPoster(inLibrary ? (show.poster_hd || show.poster || '') : (row.poster || '')),
      tmdbId: row.tmdb_id ? Number(row.tmdb_id) : null,
      playableCount,
      netflix: inLibrary ? netflixFromRow(show) : { regions: [], original: false },
    })
  }
  return {
    object: 'netflix-top10',
    available: rows.length > 0,
    period: {
      weekStart: meta.week_start,
      weekEnd: meta.week_end,
      label: meta.label || formatPeriodLabel(meta.week_start, meta.week_end),
    },
    updatedAt: Number(meta.fetched_at) || 0,
    regions: regionsMeta,
    lists,
  }
}

export default {
  async fetch(request, env, ctx) {
    const u = new URL(request.url)
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
    const tvPath = parseTvPath(u.pathname)
    if (tvPath) return handleTvRequest(request, env, ctx, u, tvPath)
    try {
      if (u.pathname.startsWith('/api/img/tmdb/')) return handleTmdbImage(request, u)

      if (u.pathname === '/api/health') {
        return json({ ok: true, service: 'kanju-api', runtime: 'cloudflare-worker', time: new Date().toISOString() })
      }

      if (u.pathname === '/api/auth/register') {
        if (request.method !== 'POST') return json({ error: '只支持 POST' }, 405)
        const body = await request.json().catch(() => ({}))
        const username = cleanUsername(body.username)
        const password = String(body.password || '')
        const ip = clientIp(request)
        if (await rateLimitHit(env, `register:${ip}`, 8, 60 * 60 * 1000)) {
          return json({ error: '注册尝试过于频繁，请稍后再试' }, 429)
        }
        if (!validUsername(username)) {
          return json({ error: '账号需为 3-24 位字母、数字、中文、下划线或短横线' }, 400)
        }
        if (password.length < 8 || password.length > 128) {
          return json({ error: '密码需为 8-128 位' }, 400)
        }
        const normalized = usernameKey(username)
        const existing = await dbFirst(env, 'SELECT id FROM users WHERE normalized_username=?', normalized).catch(() => null)
        if (existing) return json({ error: '这个账号已被注册' }, 409)
        const now = Date.now()
        const userId = `usr_${crypto.randomUUID()}`
        const passwordHash = await hashPassword(password)
        try {
          await dbRun(
            env,
            'INSERT INTO users(id,username,normalized_username,password_hash,created_at,updated_at,avatar) VALUES(?,?,?,?,?,?,\'\')',
            userId,
            username,
            normalized,
            passwordHash,
            now,
            now
          )
        } catch {
          return json({ error: '这个账号已被注册' }, 409)
        }
        const session = await createSession(env, userId)
        return json(
          {
            object: 'auth',
            token: session.token,
            expiresAt: session.expiresAt,
            user: { id: userId, username, avatar: '', createdAt: now },
          },
          201
        )
      }

      if (u.pathname === '/api/auth/login') {
        if (request.method !== 'POST') return json({ error: '只支持 POST' }, 405)
        const body = await request.json().catch(() => ({}))
        const username = cleanUsername(body.username)
        const password = String(body.password || '')
        const normalized = usernameKey(username)
        if (!normalized || !password) return json({ error: '请输入账号和密码' }, 400)
        const ip = clientIp(request)
        if (
          (await rateLimitHit(env, `login:user:${normalized}`, 10, 15 * 60 * 1000)) ||
          (await rateLimitHit(env, `login:ip:${ip}`, 30, 15 * 60 * 1000))
        ) {
          return json({ error: '登录尝试过于频繁，请 15 分钟后再试' }, 429)
        }
        const user = await dbFirst(
          env,
          'SELECT id,username,password_hash,avatar,created_at FROM users WHERE normalized_username=?',
          normalized
        ).catch(() => null)
        if (!user) {
          await hashPassword(password)
          return json({ error: '账号或密码不正确' }, 401)
        }
        if (!(await verifyPassword(password, user.password_hash))) {
          return json({ error: '账号或密码不正确' }, 401)
        }
        await clearRateLimit(env, `login:user:${normalized}`)
        const session = await createSession(env, user.id)
        return json({
          object: 'auth',
          token: session.token,
          expiresAt: session.expiresAt,
          user: publicUser(user),
        })
      }

      if (u.pathname === '/api/auth/me') {
        if (request.method !== 'GET') return json({ error: '只支持 GET' }, 405)
        const user = await authenticate(request, env)
        if (!user) return json({ error: '登录已失效，请重新登录' }, 401)
        return json({ object: 'user', user: publicUser(user) })
      }

      if (u.pathname === '/api/auth/avatar') {
        if (request.method !== 'PUT' && request.method !== 'POST') return json({ error: '只支持 PUT' }, 405)
        const user = await authenticate(request, env)
        if (!user) return json({ error: '登录已失效，请重新登录' }, 401)
        const body = await request.json().catch(() => ({}))
        const avatar = String(body.avatar || '')
        if (!AVATAR_IDS.has(avatar)) return json({ error: '请选择有效的头像' }, 400)
        await dbRun(env, 'UPDATE users SET avatar=?,updated_at=? WHERE id=?', avatar, Date.now(), user.id)
        return json({ object: 'user', user: { id: user.id, username: user.username, avatar, createdAt: user.createdAt } })
      }

      if (u.pathname === '/api/auth/logout') {
        if (request.method !== 'POST') return json({ error: '只支持 POST' }, 405)
        const user = await authenticate(request, env)
        if (user) await dbRun(env, 'DELETE FROM auth_sessions WHERE token_hash=?', user.tokenHash).catch(() => {})
        return json({ ok: true })
      }

      if (u.pathname === '/api/user/progress/bulk') {
        if (request.method !== 'POST') return json({ error: '只支持 POST' }, 405)
        const user = await authenticate(request, env)
        if (!user) return json({ error: '请先登录' }, 401)
        const body = await request.json().catch(() => ({}))
        const items = Array.isArray(body.items) ? body.items.slice(0, 100) : []
        const valid = items.map((item) => parseProgress(item)).filter(Boolean)
        if (valid.length) {
          await env.DB.batch(
            valid.map((item) =>
              env.DB.prepare(
                `INSERT INTO user_progress(user_id,show_id,idx,position,duration,updated_at)
                 VALUES(?,?,?,?,?,datetime('now'))
                 ON CONFLICT(user_id,show_id) DO UPDATE SET
                   idx=excluded.idx,position=excluded.position,duration=excluded.duration,updated_at=excluded.updated_at`
              ).bind(user.id, item.showId, item.idx, item.position, item.duration)
            )
          )
        }
        return json({ ok: true, imported: valid.length })
      }

      if (u.pathname === '/api/user/progress') {
        const user = await authenticate(request, env)
        if (!user) return json({ error: '请先登录' }, 401)
        if (request.method === 'GET') {
          const items = await listUserProgress(env, user.id, {
            showId: await resolveShowId(env, u.searchParams.get('show') || ''),
            limit: Number(u.searchParams.get('limit') || 100),
          })
          return json({ object: 'user-progress', items })
        }
        if (request.method === 'POST' || request.method === 'PUT') {
          const body = await request.json().catch(() => ({}))
          const item = parseProgress(body, u.searchParams.get('show') || '')
          if (!item) return json({ error: '进度参数不正确' }, 400)
          item.showId = await resolveShowId(env, item.showId)
          await saveUserProgress(env, user.id, item)
          return json({ ok: true })
        }
        if (request.method === 'DELETE') {
          const rawShowId = String(u.searchParams.get('show') || '').trim()
          if (!rawShowId) return json({ error: '缺少 show' }, 400)
          const showId = await resolveShowId(env, rawShowId)
          await dbRun(env, 'DELETE FROM user_progress WHERE user_id=? AND show_id=?', user.id, showId)
          return json({ ok: true })
        }
        return json({ error: '不支持的请求方法' }, 405)
      }

      if (u.pathname === '/api/home-calendar') {
        const cacheKey = new Request(new URL('/api/home-calendar?v=r3b&week=current', request.url))
        const cache = defaultCache()
        const cached = cache ? await cache.match(cacheKey) : null
        if (cached) return cached
        const upstream = await fetchJson(env, '/v1/watch-calendar?view=weekly&week=current&sort=heat&kind=all&limit=4')
        const mergeMap = await loadShowMergeMap(env)
        const response = new Response(JSON.stringify({ object: 'home-calendar', days: filterCalendarDays(upstream.days || [], mergeMap) }), {
          headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=900' },
        })
        if (cache) await cache.put(cacheKey, response.clone())
        return response
      }

      if (u.pathname === '/api/home-feed') {
        const cv = await getCatalogCacheEpoch(env)
        const cacheKey = new Request(new URL(`/api/home-feed?v=r3b8&cv=${encodeURIComponent(cv)}`, request.url))
        const cache = defaultCache()
        const cached = cache ? await cache.match(cacheKey).catch(() => null) : null
        if (cached) return cached
        const itemOfRow = (row) => ({
          id: row.id,
          title: row.title,
          year: row.year,
          kind: row.kind,
          area: row.area,
          language: row.language,
          genres: parseJSON(row.genres, []),
          poster: row.poster,
          poster_hd: row.poster_hd || '',
          backdrop_hd: row.backdrop_hd || '',
          netflix: netflixFromRow(row),
          remarks: row.remarks,
          episodeCount: row.episode_count,
          availableEpisodeCount: row.available_episode_count,
          heatValue: row.heat_value,
          updatedAt: textOf(row.updated_at),
        })
        const mergeMap = await loadShowMergeMap(env)
        const [feedRows, calendar] = await Promise.all([
          dbAll(env, 'SELECT row_id,title,subtitle,position,items FROM feed_rows ORDER BY position').catch(() => []),
          fetchJson(env, '/v1/watch-calendar?view=weekly&week=current&sort=heat&kind=all&limit=4').catch(() => ({ days: [] })),
        ])
        const rows = {}
        const order = []
        if (feedRows.length) {
          // 栏目顺序、标题、条目全部来自原站 feed，逐条一致；高清图字段以 shows 表为准补入。
          const feedItems = feedRows.map((r) => ({
            ...r,
            items: parseJSON(r.items, []).filter((it) => it && !mergeMap.has(String(it.id || '')) && !mergeMap.has(String(it.show_id || ''))),
          }))
          const feedIds = [...new Set(feedItems.flatMap((r) => r.items.map((it) => it && it.id).filter(Boolean)))]
          const hdById = new Map()
          for (let i = 0; i < feedIds.length; i += 80) {
            const chunk = feedIds.slice(i, i + 80)
            const found = await dbAll(
              env,
              `SELECT id,poster_hd,backdrop_hd,netflix_regions,netflix_original FROM shows WHERE id IN (${chunk.map(() => '?').join(',')})`,
              ...chunk
            ).catch(() => [])
            for (const row of found) hdById.set(row.id, row)
          }
          for (const r of feedItems) {
            rows[r.row_id] = r.items.map((it) => {
              const hd = hdById.get(it?.id) || {}
              return { ...it, poster_hd: hd.poster_hd || it.poster_hd || '', backdrop_hd: hd.backdrop_hd || it.backdrop_hd || '', netflix: netflixFromRow(hd.netflix_regions !== undefined ? hd : it) }
            })
            order.push({ id: r.row_id, title: r.title, sub: r.subtitle || '' })
          }
        } else {
          // 还没跑过栏目同步：先用分类热度拼一版，等首次同步后自动切换
          const hideWhere = `WHERE ${NOT_HIDDEN_SHOW_SQL}`
          const hideAnd = `AND ${NOT_HIDDEN_SHOW_SQL}`
          const legacy = [
            ['hot', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows ${hideWhere} ORDER BY heat_value DESC, updated_ts DESC LIMIT 12`, []],
            ['kr', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows WHERE content_kind IN ('series','short_drama') AND area=? ${hideAnd} ORDER BY heat_value DESC, updated_ts DESC LIMIT 12`, ['韩国']],
            ['jp', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows WHERE content_kind IN ('series','short_drama') AND area=? ${hideAnd} ORDER BY updated_ts DESC, heat_value DESC LIMIT 12`, ['日本']],
            ['us', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows WHERE content_kind IN ('series','short_drama') AND area=? ${hideAnd} ORDER BY updated_ts DESC, heat_value DESC LIMIT 12`, ['美国']],
            ['cn', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows WHERE content_kind IN ('series','short_drama') AND area=? ${hideAnd} ORDER BY updated_ts DESC, heat_value DESC LIMIT 12`, ['中国大陆']],
            ['movie-high', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows WHERE content_kind='movie' ${hideAnd} ORDER BY playback_count DESC, heat_value DESC, updated_ts DESC LIMIT 12`, []],
            ['movie-hot', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows WHERE content_kind='movie' ${hideAnd} ORDER BY heat_value DESC, updated_ts DESC LIMIT 12`, []],
            ['theater', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows WHERE content_kind='movie' AND genres LIKE ? ${hideAnd} ORDER BY updated_ts DESC, heat_value DESC LIMIT 12`, ['%院线%']],
            ['anime-series', `SELECT id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,netflix_regions,netflix_original FROM shows WHERE content_kind IN ('anime','animation') AND COALESCE(episode_count,0)>=12 ${hideAnd} ORDER BY heat_value DESC, updated_ts DESC LIMIT 12`, []],
          ]
          const titles = { hot: '大家都在看', kr: '韩剧在追', jp: '日剧上新', us: '美剧续看', cn: '国产新剧', 'movie-high': '高分电影', 'movie-hot': '电影热播', theater: '院线热映', 'anime-series': '动画连载' }
          const results = await env.DB.batch(legacy.map(([, sql, args]) => env.DB.prepare(sql).bind(...args)))
          legacy.forEach(([id], i) => {
            rows[id] = (results[i]?.results || []).map(itemOfRow)
            order.push({ id, title: titles[id] || id, sub: '' })
          })
        }
        // 原站首页没有综艺栏目：按原站综艺分类热榜补一栏，位置放在剧集之后
        if (!rows['variety-hot']) {
          const variety = await dbAll(
            env,
            `SELECT s.id,s.title,s.year,s.content_kind AS kind,s.area,s.language,s.genres,s.poster,s.poster_hd,s.backdrop_hd,s.remarks,s.episode_count,s.available_episode_count,s.heat_value,s.updated_at,s.netflix_regions,s.netflix_original
             FROM hot_rank r JOIN shows s ON s.id=r.show_id WHERE r.kind='variety' AND s.id NOT IN (SELECT old_id FROM show_merges) ORDER BY r.rank LIMIT 12`
          ).catch(() => [])
          if (variety.length) {
            rows['variety-hot'] = variety.map(itemOfRow)
            const entry = { id: 'variety-hot', title: '综艺热播', sub: '热门综艺持续更新' }
            const at = order.findIndex((o) => o.id === 'cn')
            if (at >= 0) order.splice(at + 1, 0, entry)
            else order.push(entry)
          }
        }
        const body = { object: 'home-feed', rows, order, calendar: filterCalendarDays(calendar.days || [], mergeMap) }
        const response = json(body, 200, 'public, max-age=300')
        if (cache) await cache.put(cacheKey, response.clone()).catch(() => {})
        return response
      }

      if (u.pathname === '/api/netflix/top10') {
        if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: '只支持 GET' }, 405)
        return json(await netflixTop10Payload(env, maccmsOrigin(request)), 200, 'public, max-age=300')
      }

      if (u.pathname === '/api/stats') {
        const rows = await dbAll(env, "SELECT key,value,updated_at FROM stats WHERE key IN ('shows','episodes','sources','origin_defaults')").catch(() => [])
        const map = new Map(rows.map((r) => [r.key, r]))
        const val = (k) => Number(map.get(k)?.value || 0)
        const updatedAt = map.get('shows')?.updated_at || ''
        return json({ object: 'stats', shows: Math.max(0, val('shows') - await hiddenSecondaryCount(env)), episodes: val('episodes'), sources: val('sources'), origin_defaults: val('origin_defaults'), updatedAt }, 200, 'public, max-age=300')
      }

      if (u.pathname === '/api/list') {
        const cat = u.searchParams.get('cat') || ''
        const area = (u.searchParams.get('area') || '').trim()
        const areaGroup = (u.searchParams.get('areaGroup') || '').trim()
        const genre = (u.searchParams.get('genre') || '').trim()
        const minEpisodes = Math.max(0, Number(u.searchParams.get('minEpisodes') || 0))
        const q = (u.searchParams.get('q') || '').trim()
        const sort = u.searchParams.get('sort') || 'heat'
        const limit = Math.min(60, Number(u.searchParams.get('limit') || 24))
        const page = Math.max(1, Number(u.searchParams.get('page') || 1))
        const kindList = cat ? kindsForCat(cat) : null
        const kindWhere = kindList ? `content_kind IN (${kindList.map(() => '?').join(',')})` : ''
        // 非 kind 的附加过滤条件（隐藏已合并副条目）
        const where = [NOT_HIDDEN_SHOW_SQL]
        const args = []
        if (area) {
          where.push('area LIKE ?')
          args.push(`%${area}%`)
        }
        if (areaGroup && AREA_GROUPS[areaGroup]) {
          const areas = AREA_GROUPS[areaGroup]
          where.push(`area IN (${areas.map(() => '?').join(',')})`)
          args.push(...areas)
        }
        if (genre) {
          where.push('genres LIKE ?')
          args.push(`%${genre}%`)
        }
        if (minEpisodes > 0) {
          where.push('COALESCE(episode_count, 0) >= ?')
          args.push(minEpisodes)
        }
        const orderBy = sort === 'updated'
          ? 'synced_at IS NULL, synced_at DESC, updated_ts DESC, heat_value DESC, id ASC'
          : sort === 'playback'
            ? 'playback_count DESC, heat_value DESC, updated_ts DESC, id ASC'
            : 'heat_value DESC, updated_ts DESC, id ASC'

        // 首页与分类列表对所有人一致：Cache API 缓存 5 分钟；搜索不进共享缓存。
        const cache = defaultCache()
        const cv = q ? '' : await getCatalogCacheEpoch(env)
        const cacheKey = q ? null : new Request(new URL(`/api/list?v=r3b6&cv=${encodeURIComponent(cv)}&` + u.searchParams.toString(), request.url), { headers: { accept: 'application/json' } })
        if (cache && cacheKey) {
          const cached = await cache.match(cacheKey).catch(() => null)
          if (cached) return new Response(cached.body, { status: cached.status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' } })
        }

        const offset = (page - 1) * limit
        const hotKind = { tv: 'series', movie: 'movie', variety: 'variety', anime: 'anime' }[cat]
        const useHotRank = hotKind && !q && !area && !areaGroup && !genre && !minEpisodes && sort === 'heat'
        const select = 'id,title,year,content_kind AS kind,area,language,genres,poster,poster_hd,backdrop_hd,remarks,episode_count,available_episode_count,heat_value,updated_at,updated_ts,netflix_regions,netflix_original'
        let rows = []
        let total = 0
        let hasMore = false

        if (q) {
          // 搜索不返回总数：多取 1 条给 hasMore，前端据此判断是否还有下一页。
          // 支持全拼/首字母（片名直中在前、拼音/其他命中在后，组内保持原排序）。
          const sf = searchFilter(q, ['title', 'genres', 'actors', 'description'], { pinyin: true })
          const conds = []
          const qArgs = []
          if (kindWhere) { conds.push(kindWhere); qArgs.push(...kindList) }
          conds.push(...where)
          qArgs.push(...args)
          conds.push(sf.sql)
          qArgs.push(...sf.args)
          const fetched = await dbAll(
            env,
            `SELECT ${select} FROM shows WHERE ${conds.join(' AND ')} ORDER BY ${sf.groupRankSql}, ${orderBy} LIMIT ? OFFSET ?`,
            ...qArgs,
            ...sf.groupRankArgs,
            limit + 1,
            offset
          ).catch(() => [])
          hasMore = fetched.length > limit
          rows = fetched.slice(0, limit)
          total = null
        } else {
          const simpleKindOnly = !area && !areaGroup && !genre && !minEpisodes
          if (simpleKindOnly) total = (await readVisibleKindTotal(env, kindList, readKindTotal)) ?? -1
          if (total < 0 || total === null || (!simpleKindOnly)) {
            const conds = []
            const cArgs = []
            if (kindWhere) { conds.push(kindWhere); cArgs.push(...kindList) }
            conds.push(...where)
            cArgs.push(...args)
            const filter = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
            const totalRow = await dbFirst(env, `SELECT COUNT(*) n FROM shows ${filter}`, ...cArgs).catch(() => null)
            total = Number(totalRow?.n || 0)
          }
          if (useHotRank) {
            // 分类热榜：按原站 heat_desc 分类名次排序，之后按热度补足，整条排序对所有页同一口径。
            rows = await dbAll(
              env,
              `SELECT s.id,s.title,s.year,s.content_kind AS kind,s.area,s.language,s.genres,s.poster,s.poster_hd,s.backdrop_hd,s.remarks,s.episode_count,s.available_episode_count,s.heat_value,s.updated_at,s.netflix_regions,s.netflix_original
               FROM shows s LEFT JOIN hot_rank r ON r.show_id=s.id AND r.kind=? WHERE ${[kindWhere ? kindWhere.replace(/content_kind/g, 's.content_kind') : '', 's.id NOT IN (SELECT old_id FROM show_merges)'].filter(Boolean).join(' AND ')}
               ORDER BY CASE WHEN r.rank IS NOT NULL THEN 0 ELSE 1 END, r.rank ASC, s.heat_value DESC, s.updated_ts DESC, s.id ASC LIMIT ? OFFSET ?`,
              hotKind,
              ...(kindList || []),
              limit,
              offset
            ).catch(() => [])
          } else if (sort === 'heat' && simpleKindOnly) {
            rows = await queryHeatRows(env, {
              select,
              kinds: kindList,
              extraWhere: where.join(' AND '),
              extraArgs: args,
              offset,
              limit,
            })
          } else {
            const conds = []
            const qArgs = []
            if (kindWhere) { conds.push(kindWhere); qArgs.push(...kindList) }
            conds.push(...where)
            qArgs.push(...args)
            const filter = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
            rows = await dbAll(env, `SELECT ${select} FROM shows ${filter} ORDER BY ${orderBy} LIMIT ? OFFSET ?`, ...qArgs, limit, offset).catch(() => [])
          }
          hasMore = offset + rows.length < total
        }
        const cacheControl = q ? 'no-store' : 'public, max-age=300'
        const response = json({ object: 'list', total, page, limit, hasMore, items: rows.map(listItemOf) }, 200, cacheControl)
        if (cache && cacheKey) await cache.put(cacheKey, response.clone()).catch(() => {})
        return response
      }

      if (u.pathname === '/api/show') {
        const id = await resolveShowId(env, u.searchParams.get('id'))
        const s = await dbFirst(env, 'SELECT * FROM shows WHERE id=?', id).catch(() => null)
        const eps = s ? await dbAll(env, 'SELECT idx,number,title,token,quality,line_label,provider,stream_kind FROM episodes WHERE show_id=? ORDER BY idx', id).catch(() => []) : []
        const health = s ? await dbAll(env, 'SELECT provider, verdict, detail FROM provider_health WHERE show_id=?', id).catch(() => []) : []
        if (!s || !eps.length) {
          const d = await fetchJson(env, `/v1/catalog/${id}`)
          const page = await fetchJson(env, `/v1/catalog/${id}/episodes?limit=48&offset=0`)
          const liveEps = page.episodes || []
          const c = d.catalog || d.card || d
          const merged = mergeEpisodes(
            liveEps.map((e, i) => ({ idx: i, number: e.number, label: e.title || `第${e.number || i + 1}集`, token: e.token })),
            { remarks: c.remarks || s?.remarks, episodeCount: c.episode_count, availableEpisodeCount: c.available_episode_count }
          )
          const episodes = merged.episodes.map((e) => ({ idx: e.idx, label: e.label, playable: !!e.token }))
          const extras = merged.extras.map((e) => ({ idx: e.idx, label: e.label, playable: !!e.token }))
          const defaultEpisode = pickOriginDefaultEpisode(episodes, await loadOriginDefault(env, id))
          return json({
            object: 'show',
            id,
            title: c.title || s?.title || '',
            year: c.year || s?.year || '',
            area: c.area || s?.area || '',
            language: c.language || s?.language || '',
            genres: Array.isArray(c.genres) ? c.genres : parseJSON(s?.genres, []),
            actors: Array.isArray(c.actors) ? c.actors : parseJSON(s?.actors, []),
            directors: Array.isArray(c.directors) ? c.directors : parseJSON(s?.directors, []),
            kind: c.content_kind || c.kind || 'series',
            poster: c.poster_url || c.poster || s?.poster || '',
            backdrop: c.backdrop_url || c.backdrop || s?.backdrop || '',
            poster_hd: s?.poster_hd || '',
            backdrop_hd: s?.backdrop_hd || '',
            netflix: netflixFromRow(s),
            vod_score: '',
            synopsis: c.description || s?.description || '',
            remarks: c.remarks || s?.remarks || '',
            episodeCount: episodes.length,
            availableEpisodeCount: episodes.filter((e) => e.playable).length,
            providers: health,
            episodes,
            extras,
            defaultEpisode,
          })
        }
        // 集数表超过 6 小时未更新：本次先按库里返回，后台刷新最新集列表写回 D1。
        scheduleEpisodeRefreshIfStale(env, id, ctx, s)
        const merged = mergeEpisodes(
          eps.map((e) => ({ ...e, label: e.title || `第${e.number || e.idx + 1}集` })),
          { remarks: s.remarks, episodeCount: s.episode_count, availableEpisodeCount: s.available_episode_count }
        )
        const episodes = merged.episodes.map((e) => ({ idx: e.idx, label: e.label, playable: !!e.token, quality: e.quality, line: e.line_label }))
        const extras = merged.extras.map((e) => ({ idx: e.idx, label: e.label, playable: !!e.token, quality: e.quality, line: e.line_label }))
        const defaultEpisode = pickOriginDefaultEpisode(episodes, await loadOriginDefault(env, id))
        return json({
          object: 'show',
          id: s.id,
          title: s.title,
          year: s.year,
          kind: s.content_kind,
          area: s.area,
          language: s.language,
          genres: parseJSON(s.genres, []),
          actors: parseJSON(s.actors, []),
          directors: parseJSON(s.directors, []),
          poster: s.poster,
          backdrop: s.backdrop,
          poster_hd: s.poster_hd || '',
          backdrop_hd: s.backdrop_hd || '',
          netflix: netflixFromRow(s),
          vod_score: '',
          synopsis: s.description,
          remarks: s.remarks,
          episodeCount: episodes.length,
          availableEpisodeCount: episodes.filter((e) => e.playable).length,
          heatValue: s.heat_value,
          updatedAt: textOf(s.updated_at),
          providers: health,
          episodes,
          extras,
          defaultEpisode,
        })
      }

      if (u.pathname === '/api/lines') {
        const showId = await resolveShowId(env, u.searchParams.get('show'))
        const idx = Number(u.searchParams.get('ep') || 0)
        const linesUser = await authenticate(request, env)
        const data = await episodeLineData(env, request, showId, idx, linesUser ? `user:${linesUser.id}` : '')
        if (data.notFound) return json({ error: '没有这一集' }, 404)
        if (data.note) return json({ object: 'lines', episodeNumber: data.ep.number, options: [], note: data.note })
        const health = data.health
        const successfulProviders = data.successfulProviders
        return json({
          object: 'lines',
          showId,
          idx,
          episodeNumber: data.rv?.current_episode?.episode_number ?? data.ep.number,
          options: data.lines.map((l) => ({
            provider: l.provider,
            label: l.label,
            key: lineKey(l.provider, l.label),
            group: l.group,
            originDefault: !!l.originDefault,
            mode: l.ticket ? 'ticket' : 'direct',
            status: health.get(l.provider)?.verdict || 'unknown',
            quality: Number(successfulProviders.get(l.provider)?.quality) || qualityRank(l.label) || 0,
            successRate: successfulProviders.has(l.provider) && Number(successfulProviders.get(l.provider).total) > 0 ? Number(successfulProviders.get(l.provider).successes || 0) / Number(successfulProviders.get(l.provider).total) : null,
          })),
        })
      }

      if (u.pathname === '/api/playback-result' && request.method === 'POST') {
        const user = await authenticate(request, env)
        if (!user) return json({ error: '登录后才能提交播放统计' }, 401)
        const body = await request.json().catch(() => ({}))
        const showId = String(body.showId || '')
        const provider = String(body.provider || '')
        const attemptId = String(body.attemptId || '')
        if (!showId || !provider || typeof body.ok !== 'boolean' || showId.length > 160 || provider.length > 120) return json({ error: '播放结果参数无效' }, 400)
        if (!await verifyPlaybackAttempt(env.KJ_SECRET, attemptId, user.id, showId, provider)) return json({ error: '播放尝试无效或已过期' }, 403)
        const known = await dbFirst(env, 'SELECT provider FROM sources WHERE show_id=? AND provider=? AND status=\'ok\' LIMIT 1', showId, provider).catch(() => null)
        if (!known) return json({ error: '未知播放线路' }, 404)
        const inserted = await dbRun(env, 'INSERT OR IGNORE INTO provider_playback_attempts(attempt_id,user_id,show_id,provider,ok,created_at) VALUES(?,?,?,?,?,datetime(\'now\'))', attemptId, user.id, showId, provider, body.ok ? 1 : 0)
        if (Number(inserted?.meta?.changes) === 1) await recordLineProbe(env, showId, provider, body.ok)
        // Client feedback affects history only; it must not undo server-confirmed duplicate health.
        return json({ ok: true, duplicate: Number(inserted?.meta?.changes) !== 1 })
      }

      if (u.pathname === '/api/download') {
        // 网页下载已改为浏览器直连片源（下载流量不经 Cloudflare 转发）：端点下线。
        return json({ error: '网页下载不再经服务器转发，请直接打开片源地址下载，或使用 App 下载' }, 410)
      }

      if (u.pathname === '/api/play') {
        const showId = u.searchParams.get('show')
        const idx = Number(u.searchParams.get('ep') || 0)
        const line = u.searchParams.get('line') || ''
        const strictLine = u.searchParams.get('strict') === '1'
        const preferred = u.searchParams.get('preferred') || ''
        const quality = Number(u.searchParams.get('quality')) || 0
        const debugTiming = u.searchParams.get('debug_timing') === '1'
        const timingSpans = debugTiming ? [] : null
        const timing = debugTiming ? Object.assign((span) => timingSpans.push(span), { startedAt: Date.now() }) : null
        const withTiming = (response) => {
          if (!timing) return response
          if (!timingSpans.some((span) => span.phase === 'softFuse')) timing({ phase: 'softFuse', triggered: false, reason: 'not_reached' })
          timing({ phase: 'total', ms: Date.now() - timing.startedAt })
          response.headers.set('server-timing', formatServerTiming(timingSpans))
          return response
        }
        try {
          // 登录用户各自绑一个上游访客（owner=user:<id>），匿名共用访客池。
          const user = await authenticate(request, env)
          const out = await playUrlWithMapping(env, showId, idx, line, quality, preferred, strictLine, user ? `user:${user.id}` : '', ctx, false, timing)
          const attemptId = user ? await issuePlaybackAttempt(env.KJ_SECRET, user.id, out) : null
          return withTiming(json({ object: 'play', ...out, attemptId }))
        } catch (e) {
          // 与外层 catch 相同的 502 结构化响应，同时保留已采集的分段计时。
          return withTiming(json({ error: String(e?.message || e), retryable: true }, 502))
        }
      }

      if (u.pathname === '/api/progress') {
        const user = await authenticate(request, env)
        if (user) {
          if (request.method === 'POST' || request.method === 'PUT') {
            const body = await request.json().catch(() => ({}))
            const item = parseProgress(body)
            if (!item) return json({ error: '进度参数不正确' }, 400)
            item.showId = await resolveShowId(env, item.showId)
            await saveUserProgress(env, user.id, item)
            return json({ ok: true })
          }
          const items = await listUserProgress(env, user.id, {
            showId: await resolveShowId(env, u.searchParams.get('show') || ''),
            limit: Number(u.searchParams.get('limit') || 30),
          })
          return json({ object: 'progress', items })
        }
        return json({ error: '请先登录' }, 401)
      }

      // 弹幕：按 剧 + 集 存取
      if (u.pathname === '/api/danmaku') {
        const rawShowId = u.searchParams.get('show')
        if (!rawShowId) return json({ error: '缺少 show' }, 400)
        const showId = await resolveShowId(env, rawShowId)
        const idx = Number(u.searchParams.get('ep') || 0)
        if (request.method === 'POST') {
          const b = await request.json().catch(() => ({}))
          const text = String(b.text || '').trim().slice(0, 60)
          if (!text) return json({ error: '弹幕不能为空' }, 400)
          const t = Math.max(0, Math.min(4 * 3600, Number(b.t) || 0))
          await dbRun(
            env,
            `INSERT INTO danmaku(show_id,ep_idx,t,text,color,device,created_at) VALUES(?,?,?,?,?,?,datetime('now'))`,
            showId,
            Number(b.idx ?? idx),
            t,
            text,
            b.color || null,
            b.device || 'web'
          )
          return json({ ok: true })
        }
        const rows = await dbAll(
          env,
          'SELECT t, text, color FROM danmaku WHERE show_id=? AND ep_idx=? ORDER BY t ASC LIMIT 800',
          showId,
          idx
        )
        return json({ object: 'danmaku', items: rows })
      }

      // 讨论区（原站 /v1/comments，读取免登录）
      if (u.pathname === '/api/comments') {
        const showId = u.searchParams.get('show')
        if (!showId) return json({ error: '缺少 show' }, 400)
        const limit = Math.min(50, Number(u.searchParams.get('limit') || 30))
        const offset = Math.max(0, Number(u.searchParams.get('offset') || 0))
        const r = await fetchJson(
          env,
          `/v1/comments?variant_id=${encodeURIComponent(showId)}&limit=${limit}&offset=${offset}&sort=latest&include_folded=true`
        )
        const items = (r.results || []).map((c) => ({
          id: c.id,
          content: String(c.content || '').slice(0, 300),
          up: Number(c.up_count) || 0,
          replies: Number(c.reply_count) || 0,
          at: c.created_at || '',
          author:
            c.author?.display_name ||
            c.author?.nickname ||
            c.author?.name ||
            (c.author?.id ? String(c.author.id).slice(-6) : '观众'),
        }))
        return json({ object: 'comments', items, hasMore: !!r.has_more, total: r.folded_count ?? null })
      }

      if (u.pathname === '/api/audit') {
        const id = u.searchParams.get('show')
        if (!id) return json({ error: '缺少 show' }, 400)
        const health = await dbAll(env, 'SELECT provider, verdict, detail, checked_at FROM provider_health WHERE show_id=? ORDER BY verdict', id)
        const coverage = (await dbFirst(env, "SELECT COUNT(DISTINCT ep_idx) c FROM sources WHERE show_id=? AND status='ok'", id)).c
        const eps = (await dbFirst(env, 'SELECT COUNT(*) c FROM episodes WHERE show_id=?', id)).c
        return json({ show: id, episodes: eps, verifiedEpisodes: coverage, providers: health })
      }

      // Netflix 批量同步管理接口（复用 x-sync-key = sha256(KJ_SECRET + ':sync')；只做参数化写入）
      if (u.pathname === '/api/admin/netflix/library' || u.pathname === '/api/admin/netflix/badges' || u.pathname === '/api/admin/netflix/tmdb-map' || u.pathname === '/api/admin/netflix/top10' || u.pathname === '/api/admin/netflix/top10-relink' || u.pathname === '/api/admin/netflix/ingest') {
        if (!env.KJ_SECRET) return json({ error: 'forbidden' }, 403)
        const key = request.headers.get('x-sync-key') || ''
        if (!safeEqual(key, await sha(env.KJ_SECRET + ':sync'))) return json({ error: 'forbidden' }, 403)
        try {
          if (u.pathname === '/api/admin/netflix/library') {
            if (request.method !== 'GET') return json({ error: 'GET only' }, 405)
            const rows = await dbAll(env, 'SELECT id,title,year,content_kind,poster,poster_hd,heat_value,episode_count,available_episode_count,tmdb_id,tmdb_media FROM shows')
            return json({ rows })
          }
          if (u.pathname === '/api/admin/netflix/top10' && request.method === 'GET') {
            const meta = await dbFirst(env, 'SELECT week_start,week_end FROM netflix_top10_meta ORDER BY week_start DESC LIMIT 1').catch(() => null)
            if (!meta) return json({ weekStart: null, weekEnd: null, rows: [] })
            const rows = await dbAll(env, 'SELECT * FROM netflix_top10_entries WHERE week_start=? ORDER BY region,media_type,rank', meta.week_start)
            return json({ weekStart: meta.week_start, weekEnd: meta.week_end, rows })
          }
          if (request.method !== 'POST') return json({ error: 'POST only' }, 405)
          const body = await request.json().catch(() => null)
          if (!body || typeof body !== 'object') return json({ error: 'bad json' }, 400)
          if (u.pathname === '/api/admin/netflix/badges') return json(await saveNetflixBadges(env, body.items))
          if (u.pathname === '/api/admin/netflix/tmdb-map') return json(await saveNetflixTmdbMap(env, body.items))
          if (u.pathname === '/api/admin/netflix/top10-relink') return json(await relinkNetflixTop10Rows(env, body.items))
          if (u.pathname === '/api/admin/netflix/ingest') {
            // 真没片源自动补抓：单批最多 60 条，并受 meta 里按周计数上限约束（每周最多补抓 60 条）；节流沿用现有 fetchJson throttle。
            if (!Array.isArray(body.items) || body.items.length > 60) return json({ error: 'items 须为不超过 60 条的数组' }, 400)
            const metaRow = await dbFirst(env, 'SELECT week_start FROM netflix_top10_meta ORDER BY week_start DESC LIMIT 1').catch(() => null)
            const weekStart = metaRow?.week_start || new Date().toISOString().slice(0, 10)
            const countKey = `netflix_auto_ingest_count:${weekStart}`
            let used = 0
            const ingested = []
            const errors = []
            for (const it of body.items) {
              const id = String(it?.id || '').trim()
              const tmdbId = Number(it?.tmdbId)
              const tmdbMedia = it?.tmdbMedia === 'movie' || it?.tmdbMedia === 'tv' ? it.tmdbMedia : ''
              if (!id || !(tmdbId > 0) || !tmdbMedia) continue
              const claim = await env.DB.prepare("INSERT INTO meta(key,value,updated_at) VALUES(?,'1',datetime('now')) ON CONFLICT(key) DO UPDATE SET value=CAST(meta.value AS INTEGER)+1,updated_at=datetime('now') WHERE CAST(meta.value AS INTEGER)<60 RETURNING value").bind(countKey).first()
              if (!claim) break
              let keepClaim = false
              try {
                const d = await fetchJson(env, `/v1/catalog/${id}`)
                const base = d?.catalog || d?.card || d
                const card = { ...base, id: base?.id || id }
                await syncSingleShow(env, (p) => fetchJson(env, p), card, { tmdbId, tmdbMedia, requirePlayable: true })
                used = Number(claim.value) || used + 1
                ingested.push(id)
                keepClaim = true
              } catch (e) {
                errors.push({ id, error: String(e?.message || e).slice(0, 120) })
              } finally {
                if (!keepClaim) await env.DB.prepare("UPDATE meta SET value=CAST(value AS INTEGER)-1,updated_at=datetime('now') WHERE key=? AND CAST(value AS INTEGER)>0").bind(countKey).run()
              }
            }
            const finalCount = await dbFirst(env, 'SELECT value FROM meta WHERE key=?', countKey).catch(() => null)
            used = Number(finalCount?.value || 0) || 0
            return json({ ingested: ingested.length, ids: ingested, used, limit: 60, errors })
          }
          return json(await saveNetflixTop10Week(env, body))
        } catch (e) {
          return json({ error: String(e?.message || e).slice(0, 200) }, 400)
        }
      }

      // 手动触发增量同步（x-sync-key = sha256(KJ_SECRET + ':sync') 前 16 位）
      if (u.pathname === '/api/sync') {
        if (request.method !== 'POST') return json({ error: 'POST only' }, 405)
        const key = request.headers.get('x-sync-key') || ''
        const expected = await sha(env.KJ_SECRET + ':sync')
        let authorized = safeEqual(key, expected)
        if (!authorized) {
          const timestamp = request.headers.get('x-ai-movie-timestamp') || ''
          const nonce = request.headers.get('x-ai-movie-nonce') || ''
          const signature = request.headers.get('x-ai-movie-signature') || ''
          const timestampValue = Number(timestamp)
          if (Number.isFinite(timestampValue) && Math.abs(Date.now() - timestampValue) <= 300_000 && /^[a-f0-9]{32}$/i.test(nonce)) {
            const signed = await hmacHex(env.KJ_SECRET, `POST\n${u.pathname}${u.search}\n${timestamp}\n${nonce}`)
            authorized = safeEqual(signature, signed)
          }
        }
        if (!authorized) return json({ error: 'forbidden' }, 403)
        const mode = u.searchParams.get('mode') || 'all'
        const seed = Number(u.searchParams.get('seed') || 6)
        const out = { object: 'sync', mode }
        if (mode === 'feed' || mode === 'all') {
          out.feed = await syncHomeFeed(env, (p) => fetchJson(env, p), { cards: 20, seedBudget: seed })
        }
        if (mode === 'hot' || mode === 'all') {
          out.hot = await syncHotRanks(env, (p) => fetchJson(env, p), {
            pages: Number(u.searchParams.get('hotPages') || 5),
            seedBudget: Number(u.searchParams.get('hotSeed') || 3),
            kinds: (u.searchParams.get('kinds') || '').split(',').filter(Boolean).length
              ? u.searchParams.get('kinds').split(',').filter(Boolean)
              : undefined,
          })
        }
        if (mode === 'update' || mode === 'all') {
          out.update = await syncOnce(env, (p) => fetchJson(env, p), {
            maxShows: Number(u.searchParams.get('max') || 10),
            maxPages: Number(u.searchParams.get('pages') || 2),
            sort: u.searchParams.get('sort') || 'update_desc',
            kind: u.searchParams.get('kind') || '',
            force: u.searchParams.get('force') === '1',
          })
        }
        await bumpCatalogCacheEpoch(env)
        const cache = defaultCache()
        if (cache?.delete) {
          await cache.delete(new Request(new URL('/api/home-feed?v=8', request.url))).catch(() => {})
        }
        return json(out)
      }

      return json({ error: 'not found', paths: ['/api/health', '/api/list', '/api/show', '/api/lines', '/api/play', '/api/audit', '/api/progress', '/api/auth/register', '/api/auth/login', '/api/auth/me', '/api/auth/avatar', '/api/netflix/top10', '/api/user/progress', '/api/danmaku', '/api/comments', '/api/sync'] }, 404)
    } catch (e) {
      // 出错也回结构化 JSON：{error, retryable}，不再裸 500。前端据 retryable 自动重试一次。
      const msg = String(e.message || e)
      const upstream = Number(e.status >= 400 && e.status < 600 ? e.status : (/HTTP (\d{3})/.exec(msg)?.[1] || 0))
      const status = 502 // 无结构化上游状态码的服务端失败也回 502+retryable，不回裸 500
      return json({ error: msg, retryable: true }, status)
    }
  },

  // 定时增量同步：上游有新剧/新集 → 写入 D1
  async scheduled(event, env, ctx) {
    const now = Date.now()
    ctx.waitUntil(
      Promise.all([
        dbRun(env, 'DELETE FROM auth_sessions WHERE expires_at<=?', now),
        dbRun(env, 'DELETE FROM auth_attempts WHERE window_start<=?', now - 24 * 60 * 60 * 1000),
      ]).catch(() => {})
    )
    if (env.SYNC_DISABLED === '1') return
    ctx.waitUntil(
      (async () => {
        const fetch = (p) => fetchJson(env, p)
        // 先刷新首页栏目与四个分类热榜（内容与会原站保持一致），再补最近更新的新剧/新集
        const feed = await syncHomeFeed(env, fetch, { cards: 20, seedBudget: 8 }).catch((e) => ({ error: String(e.message || e) }))
        const hot = await syncHotRanks(env, fetch, { pages: 5, seedBudget: 4 }).catch((e) => ({ error: String(e.message || e) }))
        // 分批补最近更新：每批处理 30 部变更剧、最多 3 批（覆盖各热榜前 30 的量级），
        // 未变更的剧 syncOnce 会跳过不耗预算；分批避免单次 cron 把 CPU/子请求吃满。
        const updated = []
        for (let batch = 0; batch < 3; batch++) {
          updated.push(await syncOnce(env, fetch, { maxShows: 30, maxPages: 3, sort: 'update_desc' }).catch((e) => ({ error: String(e.message || e) })))
        }
        await bumpCatalogCacheEpoch(env).catch(() => {})
        return { feed, hot, updated }
      })().catch(() => {})
    )
  },
}
