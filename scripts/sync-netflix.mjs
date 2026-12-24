#!/usr/bin/env node
// Netflix 上架标识与官方周榜批量同步（只读写指定 D1，绝不在前端请求里调 TMDB）。
//
// 常用命令（生产写库需额外 --allow-prod-write；预览库直接 --db-name <name>）：
//   1) 计算片库 tmdb_id 映射（严格中文名+年份/分季，不按片名直接对 Netflix）：
//      TMDB_API_KEY=xxx node scripts/sync-netflix.mjs --link-tmdb-map <map.json> [--input-rows allshows.txt]
//   2) 把 tmdb_id 映射生成 SQL 并应用到目标库：
//      node scripts/sync-netflix.mjs --write-sql-from-map <map.json> --sql-dir <dir>
//      node scripts/sync-netflix.mjs --apply-sql-dir <dir> --db-name <db> --remote
//   3) 每日刷新上架标识（并发受控；接口报错的条目保留旧值）：
//      TMDB_API_KEY=xxx node scripts/sync-netflix.mjs --badges --db-name <db> --remote --apply
//   4) 每周三抓官方 Top 10 周榜并解析 TMDB → 片库：
//      TMDB_API_KEY=xxx node scripts/sync-netflix.mjs --weekly --db-name <db> --remote --apply --audit-dir evidence/netflix

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  parseNetflixBadge, runNetflixBadgeBatch, parseGlobalWeeklyTsv, collectCountriesWeeklyStream,
  weekPeriodFromEnd, buildTop10WeekSql, formatPeriodLabel, matchNetflixTmdbCandidate, netflixBaseTitle,
  manualTmdbIdFor, normalizeEnglishTitle, providersHasNetflixRegion, NETFLIX_REGIONS, NETFLIX_TOP10_REGIONS, libraryContentKindMatches,
} from '../worker/api/src/netflix.js'
import { NETFLIX_MANUAL_MOVIE_MAP, NETFLIX_MANUAL_TV_MAP } from '../worker/api/src/netflix-manual-map.js'
import { hdImagePath } from '../worker/api/src/poster-images.js'
import {
  matchTmdbCandidate, mediaTypeForKind, parseSeasonInfo, parseSpinOffInfo, matchSeriesCandidates,
  matchSeasonByNumber, matchSeasonByName, matchUniqueTitleCandidate,
} from './backfill-web-posters.mjs'
import { tmdbGet, curlDownloadToFile } from './lib/tmdb-client.mjs'

export const NETFLIX_GLOBAL_TSV_URL = 'https://www.netflix.com/tudum/top10/data/all-weeks-global.tsv'
export const NETFLIX_COUNTRIES_TSV_URL = 'https://www.netflix.com/tudum/top10/data/all-weeks-countries.tsv'

export async function linkShowTmdbId(show, creds = {}) {
  const mediaType = mediaTypeForKind(show.kind || show.content_kind)
  const search = await tmdbGet(`/search/${mediaType}`, {
    query: show.title,
    year: show.year || undefined,
    language: 'zh-CN',
    include_adult: 'false',
  }, creds)
  let candidate = matchTmdbCandidate(show, search, mediaType)
  const wy = Number(show.year)
  const targetYear = Number.isInteger(wy) && wy >= 1900 ? wy : null
  if (!candidate && mediaType === 'tv') {
    const seasonInfo = parseSeasonInfo(show.title)
    if (seasonInfo) {
      const baseSearch = await tmdbGet('/search/tv', { query: seasonInfo.baseTitle, language: 'zh-CN', include_adult: 'false' }, creds)
      for (const series of matchSeriesCandidates(baseSearch, seasonInfo.baseTitle)) {
        try {
          const details = await tmdbGet(`/tv/${series.id}`, { language: 'zh-CN' }, creds)
          if (matchSeasonByNumber(details, seasonInfo.seasonNumber, targetYear, { tolerance: 1 })) return { tmdbId: Number(series.id), mediaType }
        } catch {}
      }
    }
    const spin = parseSpinOffInfo(show.title)
    if (spin) {
      const baseSearch = await tmdbGet('/search/tv', { query: spin.baseTitle, language: 'zh-CN', include_adult: 'false' }, creds)
      for (const series of matchSeriesCandidates(baseSearch, spin.baseTitle, { prefix: true })) {
        try {
          const details = await tmdbGet(`/tv/${series.id}`, { language: 'zh-CN' }, creds)
          if (matchSeasonByName(details, spin.suffix, targetYear)) return { tmdbId: Number(series.id), mediaType }
        } catch {}
      }
    }
  }
  if (!candidate && mediaType === 'tv') candidate = matchUniqueTitleCandidate(show, search)
  return candidate ? { tmdbId: Number(candidate.id), mediaType } : { tmdbId: null, mediaType }
}

function pickLibraryShow(list = []) {
  return [...list].sort((a, b) => {
    const playA = Number(a.available_episode_count) > 0 || Number(a.episode_count) > 0 ? 1 : 0
    const playB = Number(b.available_episode_count) > 0 || Number(b.episode_count) > 0 ? 1 : 0
    return playB - playA || (Number(b.heat_value) || 0) - (Number(a.heat_value) || 0) || String(a.id).localeCompare(String(b.id))
  })[0] || null
}

function sqlEscape(v) {
  return `'${String(v).replace(/'/g, "''")}'`
}

async function mapLimit(items, concurrency, fn, onDone = null) {
  const out = new Array(items.length)
  let next = 0
  let done = 0
  const workers = Array.from({ length: Math.max(1, Number(concurrency) || 4) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
      done++
      if (onDone) onDone(done, items.length)
    }
  })
  await Promise.all(workers)
  return out
}

function runWranglerSql({ dbName, sqlText, sqlFile = null, remote = true, cwd }) {
  const tmp = sqlFile || path.join(process.env.TEMP || '/tmp', `nfx-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`)
  if (!sqlFile) writeFileSync(tmp, sqlText, 'utf8')
  try {
    const args = ['wrangler', 'd1', 'execute', dbName, remote ? '--remote' : '--local', `--file=${tmp}`]
    const r = spawnSync('npx', args, { encoding: 'utf8', shell: process.platform === 'win32', timeout: 300000, maxBuffer: 32 * 1024 * 1024, cwd })
    if (r.status !== 0) throw new Error(`wrangler d1 execute 失败: ${(r.stderr || r.stdout || '').slice(0, 500)}`)
    return r.stdout || ''
  } finally {
    if (!sqlFile) { try { writeFileSync(tmp, '', 'utf8') } catch {} }
  }
}

function queryD1Rows(dbName, sql, { remote = true, cwd }) {
  const command = `npx wrangler d1 execute ${dbName} ${remote ? '--remote' : '--local'} --json --command "${sql.replace(/"/g, '\\"')}"`
  const r = spawnSync(command, { encoding: 'utf8', shell: true, timeout: 180000, maxBuffer: 128 * 1024 * 1024, cwd })
  if (r.status !== 0) throw new Error(`wrangler 查询失败: ${(r.stderr || r.stdout || '').slice(0, 300)}`)
  const text = r.stdout || ''
  const start = text.indexOf('[\n  {')
  const parsed = JSON.parse(start >= 0 ? text.slice(start) : text.slice(text.indexOf('[')))
  return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((p) => p?.results || [])
}

function writeBatchedSql(statements, dir, prefix, batchSize = 200) {
  mkdirSync(dir, { recursive: true })
  const files = []
  for (let i = 0; i < statements.length; i += batchSize) {
    const file = path.join(dir, `${prefix}-${String(files.length + 1).padStart(3, '0')}.sql`)
    writeFileSync(file, statements.slice(i, i + batchSize).join('\n') + '\n', 'utf8')
    files.push(file)
  }
  return files
}

function applySqlFiles(files, dbName, remote, cwd) {
  let applied = 0
  for (const file of files.sort()) {
    runWranglerSql({ dbName, sqlFile: file, remote, cwd })
    applied++
    if (applied % 5 === 0 || applied === files.length) console.error(`SQL files applied: ${applied}/${files.length}`)
  }
  return applied
}

export function syncAuthKey(secret) {
  return createHash('sha256').update(String(secret || '') + ':sync').digest('hex').slice(0, 16)
}

// 通过 Worker 管理接口读写数据（curl 发送 JSON，兼容本机代理环境；带 x-sync-key 鉴权）。
export async function pushApiJson(apiOrigin, secret, apiPath, body = null, method = 'POST') {
  if (!apiOrigin || !secret) throw new Error('pushApi 模式需要 API 地址与 KJ_SECRET')
  const url = String(apiOrigin).replace(/\/+$/, '') + apiPath
  const args = ['-sS', '-m', '180', '--retry', '3', '--retry-all-errors', '-X', method, '-H', `x-sync-key: ${syncAuthKey(secret)}`, '-w', '\n%{http_code}']
  if (method !== 'GET') args.push('-H', 'content-type: application/json', '--data-binary', '@-')
  args.push(url)
  const r = spawnSync('curl', args, {
    input: method !== 'GET' ? JSON.stringify(body) : undefined,
    encoding: 'utf8', timeout: 240000, maxBuffer: 64 * 1024 * 1024,
  })
  const out = String(r.stdout || '').trim()
  const nl = out.lastIndexOf('\n')
  const status = Number(nl >= 0 ? out.slice(nl + 1) : 0)
  let json = null
  try { json = JSON.parse(nl >= 0 ? out.slice(0, nl) : out) } catch {}
  if (r.status !== 0 || !(status >= 200 && status < 300) || !json) {
    throw new Error(`接口 ${apiPath} 失败 status=${status}: ${String(json?.error || out.slice(0, 200))}`)
  }
  return json
}

function assertWriteAllowed(dbName, apply, allowProd) {
  if (!apply) return
  if (!dbName) throw new Error('指定 --apply 时必须同时指定 --db-name')
  if (dbName === 'kanju-db' && !allowProd) throw new Error('拒绝未经 --allow-prod-write 写生产 kanju-db')
}

export function buildLibraryTmdbIndex(libraryRows = []) {
  const byType = { movie: new Map(), tv: new Map() }
  for (const r of libraryRows || []) {
    const id = Number(r?.tmdb_id)
    if (!Number.isInteger(id) || id <= 0) continue
    for (const mt of ['movie', 'tv']) {
      if (!libraryContentKindMatches(mt, r?.content_kind)) continue
      const map = byType[mt]
      if (!map.has(id)) map.set(id, [])
      map.get(id).push(r)
    }
  }
  return byType
}

export const WEEKLY_LIBRARY_SQL = 'SELECT id,tmdb_id,content_kind,title,poster,poster_hd,heat_value,episode_count,available_episode_count FROM shows WHERE tmdb_id IS NOT NULL'

export async function runWeeklySync({ globalFile, countriesFile, dbName, libraryRows: providedLibraryRows = null, queryRows = queryD1Rows, remote = true, cwd, apply = false, sqlDir, auditDir, pushApi = '', apiSecret = process.env.KJ_SECRET || '', onLog = console.error }) {
  if (!globalFile) throw new Error('需要 --global-file（下载好的官方 global.tsv 路径）')
  if (!countriesFile) throw new Error('需要 --countries-file（下载好的官方 countries.tsv 路径）')
  const globalText = readFileSync(globalFile, 'utf8')
  const countryCharts = await collectCountriesWeeklyStream(Readable.toWeb(createReadStream(countriesFile)), { limit: 10 })
  const weekEnd = countryCharts.week_end
  const globalCharts = parseGlobalWeeklyTsv(globalText, { limit: 10, week: weekEnd })
  const charts = {
    GLOBAL: { movie: globalCharts.movie, tv: globalCharts.tv },
  }
  for (const code of NETFLIX_REGIONS) charts[code] = { movie: countryCharts[code]?.movie || [], tv: countryCharts[code]?.tv || [] }

  // 完整性门禁：任一周榜缺片或名次不齐则不写库，保留上一期。
  for (const region of NETFLIX_TOP10_REGIONS) {
    for (const mt of ['movie', 'tv']) {
      const list = charts[region][mt]
      if (list.length !== 10) throw new Error(`Netflix ${region} ${mt} 只有 ${list.length} 条，拒绝覆盖上一期`)
    }
  }

  // 按「类型 + 基础英文片名」去重解析 TMDB id；不同 Season N 自动共享同一 TMDB series id。
  const lookupMap = new Map()
  for (const region of NETFLIX_TOP10_REGIONS) {
    for (const mt of ['movie', 'tv']) {
      for (const item of charts[region][mt]) {
        const base = netflixBaseTitle(item).baseTitle
        const key = `${mt}|${base}`
        if (!lookupMap.has(key)) lookupMap.set(key, { key, mt, item: { show_title: base, season_title: item.season_title, netflix_title: item.netflix_title }, observedRegions: new Set() })
        if (region !== 'GLOBAL') lookupMap.get(key).observedRegions.add(region)
      }
    }
  }
  const lookups = [...lookupMap.values()]
  onLog(`周榜周期 ${weekEnd}，待解析唯一片目 ${lookups.length} 个（手动表命中优先）`)
  // 核验候选是否真在 Netflix 上架：按条目出现的地区（或全球任意地区）查 watch/providers 中 8 号 flatrate/ads，或 Netflix 自制；
  // 同名候选只信核验通过的唯一项，多个通过或无人通过一律进手动表/对不上，不猜。
  const verifyCandidate = async (mt, cand, regionsObserved) => {
    try {
      const detail = await tmdbGet(`/${mt}/${cand.id}`, { append_to_response: 'watch/providers' })
      const orig = mt === 'tv'
        ? (Array.isArray(detail.networks) && detail.networks.some((n) => Number(n.id) === 213))
        : (Array.isArray(detail.production_companies) && detail.production_companies.some((c) => /netflix/i.test(String(c.name || ''))))
      const regionList = regionsObserved && regionsObserved.size ? [...regionsObserved] : null
      return orig || providersHasNetflixRegion(detail, regionList)
    } catch {
      return false
    }
  }
  const resolved = await mapLimit(lookups, 6, async (task) => {
    const manual = manualTmdbIdFor(task.item, task.mt)
    if (manual) return { ...task, tmdbId: manual, status: 'manual', candidates: [] }
    try {
      const payload = await tmdbGet(`/search/${task.mt}`, { query: task.item.show_title, language: 'en-US', include_adult: 'false' })
      const yearEnd = Number(weekEnd.slice(0, 4))
      const match = matchNetflixTmdbCandidate(task.item, payload, task.mt, { weekEndYear: yearEnd, manualMapEnabled: false })
      if (match.status === 'unmatched') return { ...task, tmdbId: null, status: 'unmatched', reason: 'title_not_found', candidates: [] }
      const rawCands = match.candidates.slice(0, 8)
      const verifiedFlags = await mapLimit(rawCands, 4, (c) => verifyCandidate(task.mt, c, task.observedRegions))
      const verified = rawCands.filter((_, i) => verifiedFlags[i])
      if (!verified.length) return { ...task, tmdbId: null, status: 'unmatched', reason: 'no_netflix_provider', candidates: rawCands }
      if (verified.length > 1) return { ...task, tmdbId: null, status: 'ambiguous', candidates: verified }
      return { ...task, tmdbId: verified[0].id, status: 'matched', candidates: verified }
    } catch (error) {
      return { ...task, tmdbId: null, status: 'unmatched', error: String(error?.message || error), candidates: [] }
    }
  })
  const byKey = new Map(resolved.map((r) => [r.key, r]))
  const idsToDetail = [...new Set(resolved.filter((r) => r.tmdbId).map((r) => `${r.mt}:${r.tmdbId}`))]
  const details = new Map()
  await mapLimit(idsToDetail, 6, async (pair) => {
    const [mt, id] = pair.split(':')
    try {
      const d = await tmdbGet(`/${mt}/${id}`, { language: 'zh-CN' })
      details.set(pair, {
        title: d.title || d.name || '',
        posterPath: d.poster_path || '',
      })
    } catch {}
  })

  // 用 D1 的 shows.tmdb_id 映射到阿噗片库（绝不按片名对 Netflix）。
  let libraryRows = providedLibraryRows || []
  if (!libraryRows.length && pushApi) {
    const libRes = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/library', null, 'GET')
    libraryRows = libRes.rows || []
  }
  if (!libraryRows.length && dbName) {
    libraryRows = queryRows(dbName, WEEKLY_LIBRARY_SQL, { remote, cwd })
  }
  const byTmdb = buildLibraryTmdbIndex(libraryRows)

  let inLibraryCount = 0
  let tmdbMatchedCount = 0
  let unmatchedCount = 0
  const enriched = {}
  for (const region of NETFLIX_TOP10_REGIONS) {
    enriched[region] = { movie: [], tv: [] }
    for (const mt of ['movie', 'tv']) {
      enriched[region][mt] = charts[region][mt].map((item) => {
        const base = netflixBaseTitle(item).baseTitle
        const r = byKey.get(`${mt}|${base}`)
        const tmdbId = r?.tmdbId || null
        const lib = tmdbId ? pickLibraryShow((byTmdb[mt]?.get(tmdbId) || []).filter((r) => libraryContentKindMatches(mt, r.content_kind))) : null
        const detail = tmdbId ? details.get(`${mt}:${tmdbId}`) : null
        const tmdbTitle = detail?.title || r?.candidates?.[0]?.title || ''
        const poster = detail?.posterPath ? hdImagePath('w500', detail.posterPath) : (lib?.poster_hd || '')
        if (lib) inLibraryCount++
        if (tmdbId) tmdbMatchedCount++; else unmatchedCount++
        return {
          rank: item.rank,
          netflix_title: item.netflix_title,
          season_title: item.season_title || '',
          match_status: r?.status || 'unmatched',
          match_reason: r?.reason || '',
          tmdb_id: tmdbId,
          show_id: lib?.id || null,
          in_library: lib ? 1 : 0,
          display_title: lib ? lib.title : ((tmdbTitle && (/[\u3400-\u9fff]/.test(tmdbTitle) || normalizeEnglishTitle(tmdbTitle) === normalizeEnglishTitle(base))) ? tmdbTitle : item.netflix_title),
          poster,
        }
      })
    }
  }
  const period = weekPeriodFromEnd(weekEnd)
  const fetchedAt = Date.now()
  const { statements } = buildTop10WeekSql({ period: { week_end: weekEnd }, charts: enriched, fetchedAt })
  if (sqlDir) {
    mkdirSync(sqlDir, { recursive: true })
    const sqlPath = path.join(sqlDir, `netflix-top10-${weekEnd}.sql`)
    writeFileSync(sqlPath, statements.join('\n') + '\n', 'utf8')
    onLog(`周榜 SQL 已写入 ${sqlPath}（${statements.length} 条）`)
  }
  if (apply) runWranglerSql({ dbName, sqlText: statements.join('\n') + '\n', remote, cwd })
  if (pushApi) {
    const entries = []
    for (const region of NETFLIX_TOP10_REGIONS) {
      for (const mt of ['movie', 'tv']) {
        for (const it of enriched[region][mt]) {
          entries.push({
            region, mediaType: mt, rank: it.rank, netflixTitle: it.netflix_title, seasonTitle: it.season_title,
            matchStatus: it.match_status, tmdbId: it.tmdb_id, showId: it.show_id, inLibrary: !!it.in_library,
            displayTitle: it.display_title, poster: it.poster,
          })
        }
      }
    }
    const r = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/top10', { period, fetchedAt, entries })
    onLog(`周榜已通过管理接口入库：${r.count} 条（${r.weekStart}）`)
  }

  const summary = {
    weekStart: period.weekStart, weekEnd: period.weekEnd, label: period.label,
    totalEntries: NETFLIX_TOP10_REGIONS.length * 2 * 10,
    tmdbMatched: tmdbMatchedCount, tmdbUnmatched: unmatchedCount, inLibrary: inLibraryCount,
    tmdbMatchedNotInLibrary: tmdbMatchedCount - inLibraryCount,
    manualEntries: lookups.filter((t) => t && byKey.get(t.key)?.status === 'manual').map((t) => ({ mediaType: t.mt, title: t.item.show_title, tmdbId: byKey.get(t.key).tmdbId })),
  }
  const manualListMap = new Map()
  for (const task of lookups) {
    const r = byKey.get(task.key)
    if (r?.status === 'manual') manualListMap.set(`${task.mt}|${task.item.show_title}`, { mediaType: task.mt, netflixTitle: task.item.show_title, tmdbId: r.tmdbId })
  }
  const audit = { summary, manualUsed: [...manualListMap.values()], charts: enriched }
  if (auditDir) {
    mkdirSync(auditDir, { recursive: true })
    writeFileSync(path.join(auditDir, 'top10-latest-audit.json'), JSON.stringify(audit, null, 2), 'utf8')
    writeFileSync(path.join(auditDir, 'top10-latest-audit.md'), renderAuditMarkdown(audit), 'utf8')
  }
  return audit
}

export function renderAuditMarkdown(audit) {
  const s = audit.summary
  const lines = [
    '# Netflix 最新一期周榜对账（全量条目）',
    '',
    `- 周期：${s.label}（${s.weekStart} ~ ${s.weekEnd}）`,
    `- 总条目（6 地区 × 剧集/电影 × 10 名）：${s.totalEntries}`,
    `- 对上 TMDB：${s.tmdbMatched}；对不上 TMDB（ambiguous/unmatched）：${s.tmdbUnmatched}`,
    `- TMDB 对上且阿噗片库有：${s.inLibrary}；片库没有的：${s.tmdbMatchedNotInLibrary}`,
    '- 全球榜口径：Netflix 官方全球榜只分「英语/非英语」两个电影榜与两个剧集榜；合并为电影/剧集各 Top 10 时按官方 weekly_views（每周播放次数）降序排列，不混算小时数。页面展示阿噗片库里的片名。',
    '',
  ]
  const regionNames = { GLOBAL: '全球', HK: '香港', TW: '台湾', SG: '新加坡', KR: '韩国', US: '美国' }
  for (const region of Object.keys(audit.charts)) {
    for (const mt of ['movie', 'tv']) {
      lines.push(`## ${regionNames[region] || region} · ${mt === 'tv' ? '剧集' : '电影'}`, '')
      lines.push('| 名次 | 分类 | Netflix 英文原榜名 | 季度 | TMDB id | 阿噗片名 / 展示名 | 阿噗 show_id | match_status |')
      lines.push('| ---: | --- | --- | --- | ---: | --- | --- | --- |')
      for (const item of audit.charts[region][mt]) {
        const cls = !item.tmdb_id ? '对不上的' : (item.in_library ? '对上的（片库有）' : '片库没有的')
        lines.push(`| ${item.rank} | ${cls} | ${item.netflix_title.replace(/\|/g, '\\|')} | ${(item.season_title || '').replace(/\|/g, '\\|')} | ${item.tmdb_id || '-'} | ${String(item.display_title || '').replace(/\|/g, '\\|')} | ${item.show_id || '-'} | ${item.match_status} |`)
      }
      lines.push('')
    }
  }
  lines.push('## 本次用到的手动对照表条目', '')
  if (!audit.manualUsed.length) lines.push('- 无')
  for (const m of audit.manualUsed) lines.push(`- ${m.mediaType === 'movie' ? '电影' : '剧集'}：\`${m.netflixTitle}\` → TMDB ${m.tmdbId}`)
  lines.push('')
  return lines.join('\n')
}

export async function runBadges({ dbName, remote = true, cwd, apply = false, sqlDir, concurrency = 8, limit = 0, inputRows = null, pushApi = '', apiSecret = process.env.KJ_SECRET || '', tmdbCreds = {}, onLog = console.error }) {
  let rows = inputRows
  if (!rows && pushApi) {
    const libRes = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/library', null, 'GET')
    rows = (libRes.rows || []).filter((r) => Number(r.tmdb_id) > 0)
  }
  if (!rows) {
    rows = queryD1Rows(dbName, 'SELECT id,tmdb_id,content_kind FROM shows WHERE tmdb_id IS NOT NULL AND tmdb_id>0 ORDER BY heat_value DESC, id ASC', { remote, cwd })
  }
  if (limit > 0) rows = rows.slice(0, limit)
  rows = rows.map((r) => ({ ...r, media_type: String(r.content_kind || r.media_type || '') === 'movie' ? 'movie' : 'tv' }))
  onLog(`开始刷新 Netflix 上架标识：${rows.length} 部已匹配 TMDB id 的片，并发 ${concurrency}`)
  const updates = []
  const stats = await runNetflixBadgeBatch(rows, {
    concurrency,
    fetchDetail: (row) => tmdbGet(`/${row.media_type}/${row.tmdb_id}`, { append_to_response: 'watch/providers' }, tmdbCreds),
    saveBadge: async (row, badge) => {
      updates.push({ id: row.id, regions: badge.regions, original: badge.original })
      return true
    },
    onProgress: (done, total, s) => onLog(`badges ${done}/${total} updated=${s.updated} failed=${s.failed}`),
  })
  if (pushApi) {
    let pushed = 0
    for (let i = 0; i < updates.length; i += 200) {
      const r = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/badges', { items: updates.slice(i, i + 200) })
      pushed += Number(r.updated) || 0
    }
    onLog(`上架标识已通过管理接口入库：${pushed} 条`)
    return { ...stats, pushed, sqlStatements: updates.length }
  }
  const now = Date.now()
  const statements = updates.map((u) => `UPDATE shows SET netflix_regions=${sqlEscape(u.regions.join(','))},netflix_original=${u.original ? 1 : 0},netflix_updated_at=${now} WHERE id=${sqlEscape(u.id)};`)
  if (sqlDir) writeBatchedSql(statements, sqlDir, 'netflix-badges')
  if (apply && statements.length) {
    const files = writeBatchedSql(statements, sqlDir || path.join(process.env.TEMP || '/tmp', `nfx-badges-${now}`), 'netflix-badges')
    applySqlFiles(files, dbName, remote, cwd)
  }
  return { ...stats, sqlStatements: statements.length }
}

async function main() {
  const args = process.argv.slice(2)
  const arg = (name, fallback = '') => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] || '' : fallback
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const apiCwd = path.join(root, 'worker', 'api')
  const remote = args.includes('--remote') ? true : (args.includes('--local') ? false : true)
  const apply = args.includes('--apply')
  const allowProd = args.includes('--allow-prod-write')
  const dbName = arg('--db-name', 'kanju-netflix-preview')
  assertWriteAllowed(dbName, (apply || args.includes('--apply-sql-dir')) ? true : false, allowProd)

  if (args.includes('--link-tmdb-map')) {
    const outMap = arg('--link-tmdb-map')
    const input = arg('--input-rows')
    if (!input) throw new Error('--link-tmdb-map 需要 --input-rows <rows json>')
    const raw = JSON.parse(readFileSync(input, 'utf8'))
    const rows = Array.isArray(raw)
      ? (raw[0]?.results ? raw.flatMap((p) => p.results || []) : raw)
      : (Array.isArray(raw?.results) ? raw.results : [])
    const map = existsSync(outMap) ? JSON.parse(readFileSync(outMap, 'utf8')) : {}
    const todo = rows.filter((r) => !(String(r.id) in map))
    let dirty = false
    const writeCheckpoint = () => {
      const tmp = `${outMap}.tmp`
      writeFileSync(tmp, JSON.stringify(map), 'utf8')
      renameSync(tmp, outMap)
      dirty = false
    }
    await mapLimit(todo, Number(arg('--concurrency', '16')) || 16, async (show) => {
      try {
        const r = await linkShowTmdbId({ id: show.id, title: show.title, year: show.year, kind: show.kind || show.content_kind })
        map[String(show.id)] = r.tmdbId || 0
      } catch {
        // 网络异常不写 0，留给下一轮重试，避免把瞬时错误当永久不匹配。
      }
      dirty = true
    }, (done, total) => {
      if (done % 50 === 0 || done === total) {
        writeCheckpoint()
        const matched = Object.values(map).filter((v) => v > 0).length
        console.error(`tmdb link ${done}/${total} (map size ${Object.keys(map).length}, matched ${matched})`)
      }
    })
    if (dirty) writeCheckpoint()
    const matched = Object.values(map).filter((v) => v > 0).length
    console.log(JSON.stringify({ input: rows.length, resolvedInMap: Object.keys(map).length, matched }, null, 2))
    return
  }

  if (args.includes('--write-sql-from-map')) {
    const map = JSON.parse(readFileSync(arg('--write-sql-from-map'), 'utf8'))
    const stmts = []
    for (const [id, tmdbId] of Object.entries(map)) {
      const n = Number(tmdbId)
      if (n > 0) stmts.push(`UPDATE shows SET tmdb_id=${Math.round(n)} WHERE id=${sqlEscape(id)};`)
    }
    const files = writeBatchedSql(stmts, arg('--sql-dir'), 'tmdb-map', 250)
    console.log(JSON.stringify({ statements: stmts.length, files: files.length }))
    return
  }

  if (args.includes('--apply-sql-dir')) {
    assertWriteAllowed(dbName, true, allowProd)
    const dir = arg('--apply-sql-dir')
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).map((f) => path.join(dir, f)).sort()
    const applied = applySqlFiles(files, dbName, remote, apiCwd)
    console.log(JSON.stringify({ applied, dbName }))
    return
  }


  if (arg('--push-tmdb-map')) {
    const map = JSON.parse(readFileSync(arg('--push-tmdb-map'), 'utf8'))
    const items = Object.entries(map).filter(([, v]) => Number(v) > 0).map(([id, tmdbId]) => ({ id, tmdbId: Number(tmdbId) }))
    let updated = 0
    for (let i = 0; i < items.length; i += 500) {
      const r = await pushApiJson(arg('--push-api'), process.env.KJ_SECRET, '/api/admin/netflix/tmdb-map', { items: items.slice(i, i + 500) })
      updated += Number(r.updated) || 0
    }
    console.log(JSON.stringify({ tmdbMapUpdated: updated }, null, 2))
    return
  }

  if (args.includes('--badges')) {
    let inputRows = null
    if (arg('--input-rows')) inputRows = JSON.parse(readFileSync(arg('--input-rows'), 'utf8'))
    const pushApi = arg('--push-api')
    const result = await runBadges({
      dbName: pushApi && inputRows ? '' : dbName, inputRows, remote, cwd: apiCwd, apply: (inputRows || pushApi) ? false : apply,
      pushApi,
      sqlDir: arg('--sql-dir', path.join(process.env.TEMP || '/tmp', `nfx-badges-sql-${Date.now()}`)),
      concurrency: Number(arg('--concurrency', '8')) || 8,
      limit: Number(arg('--limit', '0')) || 0,
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (args.includes('--weekly')) {
    const work = path.join(process.env.TEMP || '/tmp', 'nfx-weekly-cache')
    mkdirSync(work, { recursive: true })
    const globalFile = arg('--global-file', path.join(work, 'all-weeks-global.tsv'))
    const countriesFile = arg('--countries-file', path.join(work, 'all-weeks-countries.tsv'))
    if (!args.includes('--use-cached')) {
      console.error(`下载官方 TSV: ${NETFLIX_GLOBAL_TSV_URL}`)
      await curlDownloadToFile(NETFLIX_GLOBAL_TSV_URL, globalFile)
      console.error(`下载官方 TSV: ${NETFLIX_COUNTRIES_TSV_URL}`)
      await curlDownloadToFile(NETFLIX_COUNTRIES_TSV_URL, countriesFile)
    }
    const pushApi = arg('--push-api')
    const audit = await runWeeklySync({
      globalFile, countriesFile, dbName: (arg('--library-rows') || pushApi) ? '' : dbName,
      libraryRows: arg('--library-rows') ? JSON.parse(readFileSync(arg('--library-rows'), 'utf8')) : null,
      remote, cwd: apiCwd, apply: pushApi ? false : apply,
      pushApi,
      sqlDir: arg('--sql-dir', path.join(work, `sql-${Date.now()}`)),
      auditDir: arg('--audit-dir', path.join(root, 'evidence', 'netflix')),
      onLog: (m) => console.error(m),
    })
    console.log(JSON.stringify(audit.summary, null, 2))
    return
  }

  console.log('用法见文件头部注释')
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]).replace(/\\/g, '/'))) {
  main().catch((e) => { console.error(String(e.message || e)); process.exit(1) })
}
