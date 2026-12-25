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
  weekPeriodFromEnd, buildTop10WeekSql, formatPeriodLabel, matchNetflixTmdbCandidate, netflixBaseTitle, manualTmdbIdFor,
  normalizeEnglishTitle, providersHasNetflixRegion, NETFLIX_REGIONS, NETFLIX_TOP10_REGIONS, NETFLIX_TOP10_COUNTRY_REGIONS, NETFLIX_REGION_NAMES,
  libraryContentKindMatches, candidateMediaTypesForRow, cleanTitleQueries, netflixSeasonNumberOf, isAnimeDocMovieLikeRow,
} from '../worker/api/src/netflix.js'
import { NETFLIX_MANUAL_MOVIE_MAP, NETFLIX_MANUAL_TV_MAP } from '../worker/api/src/netflix-manual-map.js'
import { NETFLIX_SHOW_MANUAL_MAP, manualTmdbForShow } from '../worker/api/src/netflix-show-manual-map.js'
import { hdImagePath } from '../worker/api/src/poster-images.js'
import { syncSingleShow } from '../worker/api/src/sync.js'
import {
  tmdbCandidateYear, yearWithinOne, stripSeasonSuffixText,
  tmdbDetailMatchesMainTitle, collectTmdbAltTitles, buildLibraryTitleIndex,
  findLibraryCandidatesByTmdbTitles, confirmRoundTripByOwnTitle, chooseLibraryRowForEntry,
  rowSeasonNumber, titlesEquivalent,
} from '../worker/api/src/netflix-match.js'
import {
  matchTmdbCandidate, mediaTypeForKind, parseSeasonInfo, parseSpinOffInfo, matchSeriesCandidates,
  matchSeasonByNumber, matchSeasonByName, matchUniqueTitleCandidate,
} from './backfill-web-posters.mjs'
import { tmdbGet, curlDownloadToFile } from './lib/tmdb-client.mjs'
import { DatabaseSync } from 'node:sqlite'
import { call as upstreamCallDefault } from '../server/kanju-client.mjs'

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

export function effectiveLibraryTmdb(row) {
  const manual = manualTmdbForShow(row)
  if (manual) return manual.tmdbId
  const id = Number(row?.tmdb_id)
  return Number.isInteger(id) && id > 0 ? id : 0
}

function effectiveLibraryTmdbMedia(row) {
  const manual = manualTmdbForShow(row)
  if (manual?.mediaType) return manual.mediaType
  return row?.tmdb_media === 'movie' || row?.tmdb_media === 'tv' ? row.tmdb_media : ''
}

export function buildLibraryTmdbIndex(libraryRows = []) {
  const byType = { movie: new Map(), tv: new Map() }
  for (const r of libraryRows || []) {
    const id = effectiveLibraryTmdb(r)
    if (!id) continue
    const rowForKind = { ...r, tmdb_media: effectiveLibraryTmdbMedia(r) }
    for (const mt of ['movie', 'tv']) {
      if (!libraryContentKindMatches(mt, r?.content_kind, rowForKind)) continue
      const map = byType[mt]
      if (!map.has(id)) map.set(id, [])
      map.get(id).push(rowForKind)
    }
  }
  return byType
}

export const WEEKLY_LIBRARY_SQL = 'SELECT id,tmdb_id,tmdb_media,content_kind,title,year,poster,poster_hd,heat_value,episode_count,available_episode_count FROM shows WHERE tmdb_id IS NOT NULL'
export const ALL_LIBRARY_SQL = 'SELECT id,title,year,content_kind,tmdb_id,tmdb_media,poster,poster_hd,heat_value,episode_count,available_episode_count FROM shows'

// 本地预览 SQLite 与远程 D1（wrangler）统一读写接口；本地 SQLite 直接参数化执行，零生产 D1 写库/少读远程库。
export function makeSqlRunner({ dbName, remote = true, cwd, sqliteFile = '', queryRows = queryD1Rows }) {
  let db = null
  const getDb = () => {
    if (!db) db = new DatabaseSync(sqliteFile)
    return db
  }
  return {
    sqliteFile,
    get rawDb() { return getDb() },
    query(sql) {
      if (sqliteFile) return getDb().prepare(sql).all()
      return queryRows(dbName, sql, { remote, cwd })
    },
    execSql(sqlText) {
      if (sqliteFile) {
        const d = getDb()
        d.exec('BEGIN')
        try { d.exec(sqlText); d.exec('COMMIT') } catch (e) { d.exec('ROLLBACK'); throw e }
        return
      }
      runWranglerSql({ dbName, sqlText, remote, cwd })
    },
    applyFiles(files) {
      const sorted = [...files].sort()
      if (sqliteFile) {
        for (const f of sorted) this.execSql(readFileSync(f, 'utf8'))
        return sorted.length
      }
      applySqlFiles(sorted, dbName, remote, cwd)
      return sorted.length
    },
    close() { if (db) { try { db.close() } catch {} db = null } },
  }
}

function sqlLiteral(v) {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL'
  if (typeof v === 'bigint') return String(v)
  if (typeof v === 'boolean') return v ? '1' : '0'
  return sqlEscape(String(v))
}

function inlineSql(sql, args) {
  let i = 0
  return sql.replace(/\?/g, () => sqlLiteral(args[i++]))
}

// 给 syncSingleShow / syncEpisodes 用的最小 D1 接口适配：sqlite 直写本地库，wrangler 则批量缓冲 SQL 写目标库。
function makeD1EnvAdapter(runner) {
  if (runner.sqliteFile) {
    const db = runner.rawDb
    return {
      DB: {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                sql, args,
                async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: r.changes } } },
                async first() { return db.prepare(sql).get(...args) ?? null },
                async all() { return { results: db.prepare(sql).all(...args) } },
              }
            },
          }
        },
        async batch(stmts) {
          db.exec('BEGIN')
          try {
            const out = stmts.map((st) => ({ meta: { changes: db.prepare(st.sql).run(...st.args).changes } }))
            db.exec('COMMIT')
            return out
          } catch (e) { db.exec('ROLLBACK'); throw e }
        },
      },
    }
  }
  const buffer = []
  const flush = () => {
    if (!buffer.length) return
    const text = buffer.map((st) => inlineSql(st.sql, st.args) + ';').join('\n')
    buffer.length = 0
    runner.execSql(text)
  }
  return {
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              sql, args,
              async run() { buffer.push({ sql, args }); if (buffer.length >= 50) flush(); return { meta: {} } },
              async first() { return runner.query(inlineSql(sql, args))[0] ?? null },
              async all() { return { results: runner.query(inlineSql(sql, args)) } },
            }
          },
        }
      },
      async batch(stmts) {
        for (const st of stmts) buffer.push({ sql: st.sql, args: st.args || [] })
        flush()
        return stmts.map(() => ({}))
      },
    },
    _flush: flush,
  }
}

async function persistTmdbMapWrites(writes, { runner, pushApi = '', apiSecret = process.env.KJ_SECRET || '', apply = false, sqlDir = '', sqlName = 'tmdb-link', onLog = console.error }) {
  const dedup = new Map()
  for (const w of writes || []) {
    if (!w?.id || !(Number(w.tmdbId) > 0)) continue
    dedup.set(String(w.id), { id: String(w.id), tmdbId: Math.round(Number(w.tmdbId)), tmdbMedia: w.tmdbMedia === 'movie' || w.tmdbMedia === 'tv' ? w.tmdbMedia : '' })
  }
  const list = [...dedup.values()]
  if (!list.length) return { count: 0, items: [] }
  if (pushApi) {
    let updated = 0
    for (let i = 0; i < list.length; i += 500) {
      const r = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/tmdb-map', { items: list.slice(i, i + 500) })
      updated += Number(r.updated) || 0
    }
    onLog(`TMDB 映射已通过管理接口入库：${updated} 条`)
    return { count: list.length, pushed: updated, items: list }
  }
  const stmts = list.map((it) => `UPDATE shows SET tmdb_id=${it.tmdbId},tmdb_media=${sqlEscape(it.tmdbMedia)} WHERE id=${sqlEscape(it.id)};`)
  const dir = sqlDir || path.join(process.env.TEMP || '/tmp', `nfx-tmdb-link-${Date.now()}`)
  const files = writeBatchedSql(stmts, dir, sqlName, 250)
  if (apply) runner.applyFiles(files)
  return { count: list.length, applied: apply, files: files.length, items: list }
}

// 2a 正向：无 tmdb_id 片库行清洗标题 + 年份±1 + zh-CN/zh-TW/zh-HK 三语言搜 TMDB；候选经详情 alt titles 复核，只有唯一候选才写。
export async function linkLibraryShowsTmdb(libraryRows = [], { tmdbGetImpl = tmdbGet, languages = ['zh-CN', 'zh-TW', 'zh-HK'], concurrency = 10, limit = 0, onProgress = null, onSearchProgress = null } = {}) {
  const todo = (libraryRows || []).filter((r) => !(Number(r?.tmdb_id) > 0))
  const targets = limit > 0 ? todo.slice(0, limit) : todo
  const links = []
  const ambiguous = []
  const unmatched = []
  let done = 0

  const tasks = []
  const showCtx = targets.map((row, idx) => {
    const season = parseSeasonInfo(row.title)
    const baseRaw = season ? stripSeasonSuffixText(row.title) : ''
    const qs = season ? cleanTitleQueries(baseRaw || row.title).slice(0, 1) : cleanTitleQueries(row.title).slice(0, 2)
    const hasValidYear = Number.isInteger(Number(row.year)) && Number(row.year) >= 1900
    const mts = !hasValidYear ? [] : (season ? ['tv'] : candidateMediaTypesForRow(row))
    const ctx = { row, season, seasonBase: baseRaw, queries: qs.length ? qs : [row.title], mts }
    for (const mt of mts) {
      for (const query of ctx.queries) {
        for (const lang of languages) tasks.push({ idx, mt, lang, query })
      }
    }
    return ctx
  })

  const searchResults = new Array(tasks.length)
  await mapLimit(tasks, concurrency, async (task, i) => {
    try {
      const payload = await tmdbGetImpl(`/search/${task.mt}`, { query: task.query, language: task.lang, include_adult: 'false' })
      searchResults[i] = { ...task, ok: true, payload }
    } catch (error) {
      searchResults[i] = { ...task, ok: false, error: String(error?.message || error).slice(0, 120) }
    }
  }, onSearchProgress ? (done, total) => { if (done % 300 === 0 || done === total) onSearchProgress(done, total) } : null)

  const batchesByShow = new Map()
  for (const r of searchResults) {
    if (!r) continue
    if (!batchesByShow.has(r.idx)) batchesByShow.set(r.idx, [])
    batchesByShow.get(r.idx).push(r)
  }

  await mapLimit(targets, Math.min(6, Math.max(1, Math.floor(concurrency / 3))) || 3, async (row, pos) => {
    const ctx = showCtx[pos]
    const list = batchesByShow.get(pos) || []
    try {
      const prelim = new Map()
      for (const b of list) {
        if (!b.ok) continue
        for (const c of (Array.isArray(b.payload?.results) ? b.payload.results : [])) {
          const id = Number(c?.id)
          if (!Number.isInteger(id) || id <= 0) continue
          const year = tmdbCandidateYear(c, b.mt)
          const wy = Number(ctx.row.year)
          if (Number.isInteger(wy) && wy >= 1900) {
            if (!yearWithinOne(year, wy)) continue
          } else if (!year) continue
          const key = `${b.mt}:${id}`
          if (!prelim.has(key)) prelim.set(key, { mt: b.mt, id, popularity: Number(c.popularity) || 0 })
        }
      }
      const prelimList = [...prelim.values()].sort((a, b) => b.popularity - a.popularity).slice(0, 6)
      const verified = []
      await mapLimit(prelimList, 2, async (p) => {
        try {
          const detail = await tmdbGetImpl(`/${p.mt}/${p.id}`, { language: 'zh-CN', append_to_response: 'alternative_titles' })
          if (!tmdbDetailMatchesMainTitle(ctx.row.title, detail, p.mt)) return
          if (String(ctx.row.content_kind) === 'short_drama') {
            const sy = Number(String(p.mt === 'movie' ? detail.release_date || '' : detail.first_air_date || '').slice(0, 4))
            if (!sy || sy !== Number(ctx.row.year)) return
          }
          if (ctx.season && ctx.season.seasonNumber) {
            const seasons = Array.isArray(detail?.seasons) ? detail.seasons : []
            if (!seasons.some((s) => Number(s.season_number) === Number(ctx.season.seasonNumber))) return
          }
          const dateStr = String(p.mt === 'movie' ? detail.release_date || '' : detail.first_air_date || '')
          verified.push({
            tmdbId: p.id, tmdbMedia: p.mt,
            tmdbTitle: String((p.mt === 'movie' ? detail.title : detail.name) || '').trim(),
            tmdbYear: Number(dateStr.slice(0, 4)) || null,
          })
        } catch {}
      })
      const uniq = new Map()
      for (const v of verified) uniq.set(`${v.tmdbMedia}:${v.tmdbId}`, v)
      const vlist = [...uniq.values()]
      if (vlist.length === 1) {
        const v = vlist[0]
        links.push({ id: String(row.id), title: row.title, year: row.year, content_kind: row.content_kind, tmdbId: v.tmdbId, tmdbMedia: v.tmdbMedia, tmdbTitle: v.tmdbTitle, tmdbYear: v.tmdbYear, source: 'forward-unique' })
      } else if (vlist.length > 1) {
        ambiguous.push({ id: String(row.id), title: row.title, year: row.year, candidates: vlist.map((v) => ({ tmdbId: v.tmdbId, mediaType: v.tmdbMedia, title: v.tmdbTitle, year: v.tmdbYear })) })
      } else {
        unmatched.push({ id: String(row.id), title: row.title, year: row.year })
      }
    } catch (error) {
      unmatched.push({ id: String(row.id), title: row.title, year: row.year, error: String(error?.message || error).slice(0, 80) })
    }
    done++
    if (onProgress && (done % 25 === 0 || done === targets.length)) onProgress(done, targets.length, { matched: links.length, ambiguous: ambiguous.length, unmatched: unmatched.length })
  })

  // 片库 show_id ↔ tmdb_id 手动对照表：独立于自动匹配，命中后覆盖进 links。
  const manualOnlyIds = new Set(todo.filter((r) => manualTmdbForShow(r)).map((r) => String(r.id)))
  const manualTargets = manualOnlyIds.size
    ? (libraryRows || []).filter((r) => manualOnlyIds.has(String(r.id)) && true)
    : []
  for (const row of manualTargets) {
    const m = manualTmdbForShow(row)
    if (!m) continue
    const entry = { id: String(row.id), title: row.title, year: row.year, content_kind: row.content_kind, tmdbId: m.tmdbId, tmdbMedia: m.mediaType || 'tv', tmdbTitle: row.title, tmdbYear: row.year, source: 'manual-show-map' }
    const already = links.findIndex((l) => l.id === String(row.id))
    if (already >= 0) links[already] = entry
    else {
      const ai = ambiguous.findIndex((a) => a.id === String(row.id))
      if (ai >= 0) ambiguous.splice(ai, 1)
      const ui = unmatched.findIndex((u) => u.id === String(row.id))
      if (ui >= 0) unmatched.splice(ui, 1)
      links.push(entry)
    }
  }
  return { links, ambiguous, unmatched, inputCount: targets.length }
}

// 3. 重算当前周榜 show_id / in_library：库内 tmdb_id/tmdb_media 更新或手动表后立刻生效，不等周三、不换期。
export async function relinkCurrentTop10({ dbName, remote = true, cwd, apply = false, pushApi = '', apiSecret = process.env.KJ_SECRET || '', libraryRows: providedLibrary = null, queryRows = queryD1Rows, sqliteFile = '', sqlDir = '', onLog = console.error }) {
  const runner = makeSqlRunner({ dbName, remote, cwd, sqliteFile, queryRows })
  try {
    let weekStart = ''
    let currentRows = []
    if (pushApi) {
      const res = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/top10', null, 'GET')
      weekStart = res.weekStart || ''
      currentRows = res.rows || []
    } else {
      currentRows = runner.query('SELECT * FROM netflix_top10_entries WHERE week_start=(SELECT MAX(week_start) FROM netflix_top10_meta) ORDER BY region,media_type,rank')
      weekStart = currentRows[0]?.week_start || ''
    }
    if (!weekStart || !currentRows.length) return { weekStart: null, relinked: 0, linkedCount: 0 }

    let libraryRows = providedLibrary
    if (!libraryRows) {
      if (pushApi) libraryRows = (await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/library', null, 'GET')).rows || []
      else libraryRows = runner.query(ALL_LIBRARY_SQL)
    }
    const byTmdb = buildLibraryTmdbIndex(libraryRows)
    const manualIds = Object.keys(NETFLIX_SHOW_MANUAL_MAP)
    const items = []
    let linkedCount = 0
    for (const row of currentRows) {
      const mt = row.media_type
      const tmdbId = Number(row.tmdb_id) > 0 ? Number(row.tmdb_id) : null
      const seasonNumber = netflixSeasonNumberOf(row)
      const lib = tmdbId ? chooseLibraryRowForEntry(byTmdb[mt]?.get(tmdbId), mt, { seasonNumber, manualRowIds: manualIds }) : null
      if (lib) linkedCount++
      items.push({
        weekStart: row.week_start || weekStart, region: row.region, mediaType: mt, rank: Number(row.rank),
        showId: lib?.id || null, inLibrary: !!lib,
        displayTitle: lib ? lib.title : (row.display_title || row.netflix_title || ''),
        poster: row.poster || '',
      })
    }
    if (pushApi) {
      const r = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/top10-relink', { items })
      onLog(`当前周榜已通过管理接口重算片库关联：${r.updated} 条，命中 ${linkedCount} 条`)
      return { weekStart, relinked: items.length, linkedCount, pushed: r.updated }
    }
    const stmts = items.map((it) =>
      `UPDATE netflix_top10_entries SET show_id=${it.showId ? sqlEscape(it.showId) : 'NULL'},in_library=${it.inLibrary ? 1 : 0},display_title=${sqlEscape(it.displayTitle)},updated_at=${Date.now()} WHERE week_start=${sqlEscape(it.weekStart)} AND region=${sqlEscape(it.region)} AND media_type=${sqlEscape(it.mediaType)} AND rank=${it.rank};`
    )
    const dir = sqlDir || path.join(process.env.TEMP || '/tmp', `nfx-relink-${Date.now()}`)
    const files = writeBatchedSql(stmts, dir, 'top10-relink', 140)
    if (apply) runner.applyFiles(files)
    onLog(`当前周榜片库关联重算完成（apply=${apply}）：${items.length} 条，命中 ${linkedCount} 条`)
    return { weekStart, relinked: items.length, linkedCount, applied: apply }
  } finally {
    runner.close()
  }
}

// 4. 自动补抓真没片源的周榜条目：原站 /v1/browse/catalog 的 q 参数支持关键词搜索。
// 用 TMDB 中文名/港台名搜原站，名字等价 + 年份±1 对上就按现有 syncSingleShow 流程入库并写 tmdb_id/tmdb_media；每周最多 60 条。
export async function autoIngestMissingWeekly({ enrichedCharts, weekStart, runner, apply = false, pushApi = '', apiSecret = process.env.KJ_SECRET || '', tmdbGetImpl = tmdbGet, fetchUpstream = upstreamCallDefault, maxPerWeek = 60, onLog = console.error }) {
  const countKey = `netflix_auto_ingest_count:${weekStart}`
  let usedBefore = 0
  if (!pushApi) {
    const r = runner.query(`SELECT value FROM meta WHERE key=${sqlEscape(countKey)}`)
    usedBefore = Number(r[0]?.value || 0) || 0
  }
  const budget = Math.max(0, maxPerWeek - usedBefore)
  if (budget <= 0) return { ingested: 0, usedBefore, limit: maxPerWeek, items: [], note: '本周补抓额度已用完' }

  const seenTargets = new Set()
  const targets = []
  for (const region of NETFLIX_TOP10_REGIONS) {
    for (const mt of ['movie', 'tv']) {
      for (const it of enrichedCharts[region]?.[mt] || []) {
        if (it.in_library) continue
        const tmdbId = Number(it.tmdb_id)
        if (!(tmdbId > 0)) continue
        const seasonNumber = netflixSeasonNumberOf(it)
        const key = `${mt}:${tmdbId}:${seasonNumber || 0}`
        if (seenTargets.has(key)) continue
        seenTargets.add(key)
        targets.push({ item: it, mt, tmdbId, seasonNumber })
      }
    }
  }
  onLog(`周榜库外且已对上 TMDB 的唯一条目共 ${targets.length} 个；本周剩余补抓额度 ${budget}`)

  const ingestReport = []
  const errors = []
  const tmdbNameCache = new Map()
  let reserved = 0
  for (const targetItem of targets) {
    if (pushApi ? ingestReport.length >= budget : reserved >= budget) break
    const { item, mt, tmdbId, seasonNumber } = targetItem
    let info = tmdbNameCache.get(`${mt}:${tmdbId}`)
    if (!info) {
      info = { names: [], year: null }
      for (const lang of ['zh-CN', 'zh-TW', 'zh-HK']) {
        try {
          const d = await tmdbGetImpl(`/${mt}/${tmdbId}`, { language: lang })
          const n = String(mt === 'movie' ? d.title || d.original_title : d.name || d.original_name || '').trim()
          if (n && !info.names.includes(n)) info.names.push(n)
          if (!info.year) info.year = Number(String(mt === 'movie' ? d.release_date || '' : d.first_air_date || '').slice(0, 4)) || null
        } catch {}
      }
      if (!info.names.length) info.names.push(String(item.display_title || item.netflix_title || '').trim())
      tmdbNameCache.set(`${mt}:${tmdbId}`, info)
    }
    let matchedCard = null
    for (const name of info.names.filter(Boolean)) {
      try {
        const u = `/v1/browse/catalog?scope=public&sort=heat_desc&limit=20&page=1&q=${encodeURIComponent(name)}`
        const res = await fetchUpstream(u)
        const cards = Array.isArray(res?.cards) ? res.cards : (Array.isArray(res?.items) ? res.items : [])
        const hits = cards.filter((c) => {
          if (!c?.id || !titlesEquivalent(c.title, name)) return false
          if (!info.year || !yearWithinOne(Number(c.year), info.year)) return false
          if (!libraryContentKindMatches(mt, c.content_kind, { title: c.title, episode_count: c.episode_count })) return false
          if (seasonNumber) {
            const rn = rowSeasonNumber(c.title)
            if (rn !== null && rn !== seasonNumber) return false
          }
          return true
        })
        if (hits.length) {
          hits.sort((a, b) => (Number(b.available_episode_count || b.episode_count || 0) - Number(a.available_episode_count || a.episode_count || 0)) || (Number(b.heat_value) || 0) - (Number(a.heat_value) || 0))
          matchedCard = { card: hits[0], matchedName: name }
          break
        }
      } catch (e) {
        errors.push({ tmdbId, name, step: 'search', error: String(e?.message || e).slice(0, 100) })
      }
    }
    if (!matchedCard) continue

    let claimed = false
    if (!pushApi) {
      const claim = runner.rawDb.prepare("INSERT INTO meta(key,value,updated_at) VALUES(?,'1',datetime('now')) ON CONFLICT(key) DO UPDATE SET value=CAST(meta.value AS INTEGER)+1,updated_at=datetime('now') WHERE CAST(meta.value AS INTEGER)<? RETURNING value")
      if (!claim.get(countKey, maxPerWeek)) break
      reserved++
    }

    if (pushApi) {
      try {
        const r = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/ingest', { items: [{ id: String(matchedCard.card.id), tmdbId, tmdbMedia: mt }] })
        if (Number(r.ingested) > 0) {
          ingestReport.push({ showId: String(matchedCard.card.id), libraryTitle: matchedCard.card.title, year: Number(matchedCard.card.year), tmdbId, tmdbMedia: mt, searchedName: matchedCard.matchedName })
          for (const region of NETFLIX_TOP10_REGIONS) {
            for (const it of enrichedCharts[region]?.[mt] || []) {
              if (!it.in_library && Number(it.tmdb_id) === tmdbId) {
                it.show_id = String(matchedCard.card.id)
                it.in_library = 1
                it.display_title = matchedCard.card.title || it.display_title
                it.poster = matchedCard.card.poster_hd || matchedCard.card.poster_url || it.poster
              }
            }
          }
          onLog(`补抓入库（API）${ingestReport.length}/${budget}：${matchedCard.card.title} (${matchedCard.card.year}) -> tmdb ${tmdbId}`)
        }
      } catch (e) {
        errors.push({ tmdbId, id: matchedCard.card.id, step: 'ingest-api', error: String(e?.message || e).slice(0, 100) })
      }
      continue
    }

    try {
      const d1Env = makeD1EnvAdapter(runner)
      const detailRes = await fetchUpstream(`/v1/catalog/${matchedCard.card.id}`)
      const base = detailRes?.catalog || detailRes?.card || detailRes
      const card = { ...base, id: base?.id || matchedCard.card.id }
      const res = await syncSingleShow(d1Env, (p) => fetchUpstream(p), card, { tmdbId, tmdbMedia: mt })
      if (d1Env._flush) d1Env._flush()
      const check = runner.query(`SELECT id,title,year,poster,poster_hd,episode_count,available_episode_count FROM shows WHERE id=${sqlEscape(String(card.id))}`)
      if (!check.length) throw new Error('补抓后 shows 中仍无该条')
      const playable = runner.query(`SELECT COUNT(*) AS c FROM episodes WHERE show_id=${sqlEscape(String(card.id))} AND token IS NOT NULL AND token<>''`)[0]
      if (!(Number(playable?.c) > 0)) throw new Error('分集同步后 0 集可播')
      const libRow = check[0]
      ingestReport.push({ showId: String(card.id), libraryTitle: libRow.title, year: Number(libRow.year), tmdbId, tmdbMedia: mt, searchedName: matchedCard.matchedName, episodesSynced: res.episodes })
      claimed = true
      for (const region of NETFLIX_TOP10_REGIONS) {
        for (const it of enrichedCharts[region]?.[mt] || []) {
          if (!it.in_library && Number(it.tmdb_id) === tmdbId) {
            it.show_id = String(card.id)
            it.in_library = 1
            it.display_title = libRow.title || it.display_title
            it.poster = libRow.poster_hd || libRow.poster || it.poster
          }
        }
      }
      onLog(`补抓入库 ${ingestReport.length}/${budget}：${libRow.title} (${libRow.year}) -> tmdb ${tmdbId}，分集同步 ${res.episodes} 条`)
    } catch (e) {
      errors.push({ tmdbId, id: matchedCard.card.id, step: 'ingest-db', error: String(e?.message || e).slice(0, 120) })
    } finally {
      if (!pushApi && !claimed) {
        runner.rawDb.prepare("UPDATE meta SET value=CAST(value AS INTEGER)-1,updated_at=datetime('now') WHERE key=? AND CAST(value AS INTEGER)>0").run(countKey)
        reserved--
      }
    }
  }

  const finalCount = pushApi ? usedBefore + ingestReport.length : Number(runner.query(`SELECT value FROM meta WHERE key=${sqlEscape(countKey)}`)[0]?.value || 0)
  onLog(`真没片源自动补抓完成：本次新补抓 ${ingestReport.length} 条（本周累计 ${finalCount}/${maxPerWeek}）`)
  return { ingested: ingestReport.length, usedBefore, usedAfter: finalCount, limit: maxPerWeek, items: ingestReport, errors: errors.slice(0, 50) }
}

export async function runWeeklySync({ globalFile, countriesFile, dbName, libraryRows: providedLibraryRows = null, queryRows = queryD1Rows, remote = true, cwd, apply = false, sqlDir, auditDir, pushApi = '', apiSecret = process.env.KJ_SECRET || '', autoIngest = false, fetchUpstream = upstreamCallDefault, tmdbGetImpl = tmdbGet, sqliteFile = '', onLog = console.error }) {
  if (!globalFile) throw new Error('需要 --global-file（下载好的官方 global.tsv 路径）')
  if (!countriesFile) throw new Error('需要 --countries-file（下载好的官方 countries.tsv 路径）')
  const globalText = readFileSync(globalFile, 'utf8')
  const countryCharts = await collectCountriesWeeklyStream(Readable.toWeb(createReadStream(countriesFile)), { limit: 10, regions: NETFLIX_TOP10_COUNTRY_REGIONS })
  const weekEnd = countryCharts.week_end
  const globalCharts = parseGlobalWeeklyTsv(globalText, { limit: 10, week: weekEnd })
  const charts = { GLOBAL: { movie: globalCharts.movie, tv: globalCharts.tv } }
  for (const code of NETFLIX_TOP10_COUNTRY_REGIONS) charts[code] = { movie: countryCharts[code]?.movie || [], tv: countryCharts[code]?.tv || [] }

  for (const region of NETFLIX_TOP10_REGIONS) {
    for (const mt of ['movie', 'tv']) {
      const list = charts[region][mt]
      if (list.length !== 10) throw new Error(`Netflix ${region} ${mt} 只有 ${list.length} 条，拒绝覆盖上一期`)
    }
  }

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
  onLog(`周榜周期 ${weekEnd}（地区：${NETFLIX_TOP10_REGIONS.join('/')}），待解析唯一片目 ${lookups.length} 个（手动表命中优先）`)
  const verifyCandidate = async (mt, cand, regionsObserved) => {
    try {
      const detail = await tmdbGetImpl(`/${mt}/${cand.id}`, { append_to_response: 'watch/providers' })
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
      const payload = await tmdbGetImpl(`/search/${task.mt}`, { query: task.item.show_title, language: 'en-US', include_adult: 'false' })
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
      const d = await tmdbGetImpl(`/${mt}/${id}`, { language: 'zh-CN', append_to_response: 'alternative_titles' })
      details.set(pair, {
        raw: d, title: d.title || d.name || '', posterPath: d.poster_path || '',
        year: Number(String(mt === 'movie' ? d.release_date || '' : d.first_air_date || '').slice(0, 4)) || null,
      })
    } catch {}
  })

  const runner = makeSqlRunner({ dbName, remote, cwd, sqliteFile, queryRows })
  try {
    // 一次拉全表内存匹配（含未写 tmdb_id 的行供反向匹配候选），不在前端请求做、也不逐条 LIKE。
    let libraryRows = providedLibraryRows
    if (!libraryRows && pushApi) {
      const libRes = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/library', null, 'GET')
      libraryRows = libRes.rows || []
    }
    if (!libraryRows && !providedLibraryRows) libraryRows = runner.query(ALL_LIBRARY_SQL)
    libraryRows = libraryRows || []
    const byTmdb = buildLibraryTmdbIndex(libraryRows)
    const titleIndex = buildLibraryTitleIndex(libraryRows)
    const manualShowIds = Object.keys(NETFLIX_SHOW_MANUAL_MAP)

    // 2b 反向匹配缓存：按 (mt, tmdbId, seasonNumber) 只算一次，结果复用到各上榜地区。
    const reverseCache = new Map()
    const reverseTmdbWrites = new Map()
    const pendingMap = new Map()
    const addPending = (region, mt, item, tmdbId, candidates, reason) => {
      const key = Number(tmdbId) > 0 ? `${mt}:${tmdbId}` : `${mt}:notmdb:${item.netflix_title}`
      const posLabel = `${region} ${mt === 'movie' ? '电影' : '剧集'} #${item.rank}`
      if (pendingMap.has(key)) {
        const p = pendingMap.get(key)
        if (!p.positions.includes(posLabel)) p.positions.push(posLabel)
        if (p.candidates.length < candidates.length) p.candidates = candidates
        return
      }
      pendingMap.set(key, {
        mediaType: mt, tmdbId, netflixTitle: item.netflix_title, seasonTitle: item.season_title || '',
        positions: [posLabel], reason,
        candidates: (candidates || []).slice(0, 10).map((c) => ({ showId: String(c.id || c.showId), title: c.title, year: c.year, content_kind: c.content_kind || c.kind || '' })),
      })
    }

    const resolveReverse = async (mt, tmdbId, seasonNumber, sampleItem) => {
      const ck = `${mt}:${tmdbId}:${seasonNumber || 0}`
      if (reverseCache.has(ck)) return reverseCache.get(ck)
      const det = details.get(`${mt}:${tmdbId}`)
      const titles = new Set(collectTmdbAltTitles(det?.raw ? { 'zh-CN': det.raw } : {}, mt))
      if (tmdbGetImpl === tmdbGet) {
        // 真实运行补齐港台译名；测试注入假 tmdbGetImpl 时不额外外呼。
        for (const lang of ['zh-TW', 'zh-HK']) {
          try {
            const d = await tmdbGetImpl(`/${mt}/${tmdbId}`, { language: lang })
            const n = String(mt === 'movie' ? d.title || '' : d.name || '').trim()
            if (n) titles.add(n)
          } catch {}
        }
      }
      const tmdbTitles = [...titles].filter(Boolean)
      const candidates = findLibraryCandidatesByTmdbTitles({ tmdbTitles, year: det?.year, mediaType: mt, seasonNumber }, libraryRows, titleIndex)
      let chosen = null
      if (candidates.length) {
        const ordered = [...candidates].sort((a, b) => (Number(b.heat_value) || 0) - (Number(a.heat_value) || 0))
        const confirmed = []
        for (const cand of ordered.slice(0, 5)) {
          try {
            const payload = await tmdbGetImpl(`/search/${mt}`, { query: cand.title, language: 'zh-CN', include_adult: 'false' })
            if (confirmRoundTripByOwnTitle(cand, payload, tmdbId, mt)) confirmed.push(cand)
          } catch {
            // 搜索异常（如测试未配置 TMDB key）视为双向确认未通过，不猜、进待人工确认。
          }
        }
        chosen = confirmed.length ? chooseLibraryRowForEntry(confirmed, mt, { seasonNumber, manualRowIds: manualShowIds }) : null
        if (!chosen) {
          addPending(sampleItem.region, mt, sampleItem, tmdbId, candidates, '双向确认未通过（多候选或未搜到同一 TMDB id）')
          const val = { lib: null }
          reverseCache.set(ck, val)
          return val
        }
      }
      if (!chosen) {
        addPending(sampleItem.region, mt, sampleItem, tmdbId, [], '片库按 TMDB 港台译名/别名+年份±1 无候选')
        const val = { lib: null }
        reverseCache.set(ck, val)
        return val
      }
      if (Number(chosen.tmdb_id) !== tmdbId || effectiveLibraryTmdbMedia(chosen) !== mt) {
        reverseTmdbWrites.set(String(chosen.id), { id: String(chosen.id), tmdbId, tmdbMedia: mt })
      }
      const val = { lib: chosen }
      reverseCache.set(ck, val)
      return val
    }

    const enriched = {}
    for (const region of NETFLIX_TOP10_REGIONS) {
      enriched[region] = { movie: [], tv: [] }
      for (const mt of ['movie', 'tv']) {
        for (const item of charts[region][mt]) {
          const base = netflixBaseTitle(item).baseTitle
          const r = byKey.get(`${mt}|${base}`)
          const tmdbId = r?.tmdbId || null
          const seasonNumber = netflixSeasonNumberOf(item)
          let lib = tmdbId ? chooseLibraryRowForEntry(byTmdb[mt]?.get(tmdbId), mt, { seasonNumber, manualRowIds: manualShowIds }) : null
          const matchSource = lib ? 'direct-tmdb-id' : ''
          if (!lib && tmdbId) {
            const rev = await resolveReverse(mt, tmdbId, seasonNumber, { ...item, region })
            lib = rev.lib
          }
          if (!lib && !tmdbId && r?.status !== 'manual') {
            // TMDB 本身没对上的也进待人工确认清单（tmdbId 用 0 便于审计列展示 -）
            addPending(region, mt, item, 0, [], r?.reason || r?.status || 'TMDB 未唯一匹配')
          }
          const detail = tmdbId ? details.get(`${mt}:${tmdbId}`) : null
          const tmdbTitle = detail?.title || r?.candidates?.[0]?.title || ''
          const poster = lib?.poster_hd || lib?.poster || (detail?.posterPath ? hdImagePath('w500', detail.posterPath) : '')
          enriched[region][mt].push({
            rank: item.rank,
            netflix_title: item.netflix_title,
            season_title: item.season_title || '',
            match_status: r?.status || 'unmatched',
            match_reason: matchSource || r?.reason || '',
            tmdb_id: tmdbId,
            show_id: lib?.id || null,
            in_library: lib ? 1 : 0,
            display_title: lib ? lib.title : ((tmdbTitle && (/[\u3400-\u9fff]/.test(tmdbTitle) || normalizeEnglishTitle(tmdbTitle) === normalizeEnglishTitle(base))) ? tmdbTitle : item.netflix_title),
            poster,
          })
        }
      }
    }

    // 4. 自动补抓（显式 --auto-ingest 开启；必须配合写库 --apply 或 --push-api 才会真跑）
    let autoIngestReport = null
    if (autoIngest && (apply || pushApi)) {
      autoIngestReport = await autoIngestMissingWeekly({
        enrichedCharts: enriched, weekStart: weekPeriodFromEnd(weekEnd).weekStart, runner, apply, pushApi, apiSecret,
        tmdbGetImpl, fetchUpstream, onLog,
      })
      // 补抓后重新拉库内行，按 tmdb_id 再对齐一遍 display_title / poster（新入库行已带 show_id）
      const freshLib = pushApi ? ((await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/library', null, 'GET')).rows || []) : runner.query(ALL_LIBRARY_SQL)
      const freshById = new Map(freshLib.map((r) => [String(r.id), r]))
      for (const region of NETFLIX_TOP10_REGIONS) {
        for (const mt of ['movie', 'tv']) {
          for (const it of enriched[region][mt]) {
            if (it.in_library && it.show_id && freshById.has(String(it.show_id))) {
              const row = freshById.get(String(it.show_id))
              it.display_title = row.title
              it.poster = row.poster_hd || row.poster || it.poster
            }
          }
        }
      }
    }

    // 反向匹配新确认的 tmdb_id 也写回 shows（先于周榜，保持库内映射同步）
    if (reverseTmdbWrites.size) {
      await persistTmdbMapWrites([...reverseTmdbWrites.values()], {
        runner, pushApi, apiSecret, apply, sqlDir: sqlDir ? path.join(sqlDir, 'tmdb-reverse') : '', sqlName: 'tmdb-reverse', onLog,
      })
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
    if (apply) runner.execSql(statements.join('\n') + '\n')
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

    let inLibraryCount = 0
    let tmdbMatchedCount = 0
    for (const region of NETFLIX_TOP10_REGIONS) {
      for (const mt of ['movie', 'tv']) {
        for (const it of enriched[region][mt]) {
          if (it.tmdb_id) tmdbMatchedCount++
          if (it.in_library) inLibraryCount++
        }
      }
    }
    const summary = {
      weekStart: period.weekStart, weekEnd: period.weekEnd, label: period.label,
      regions: [...NETFLIX_TOP10_REGIONS],
      totalEntries: NETFLIX_TOP10_REGIONS.length * 2 * 10,
      tmdbMatched: tmdbMatchedCount, tmdbUnmatched: tmdbMatchedCount ? summaryTmdbUnmatched(enriched) : summaryTmdbUnmatched(enriched), inLibrary: inLibraryCount,
      tmdbMatchedNotInLibrary: tmdbMatchedCount - inLibraryCount,
      reverseNewLibraryLinks: [...reverseCache.values()].filter((v) => v.lib).length,
      reverseNewTmdbMapWrites: reverseTmdbWrites.size,
      autoIngested: autoIngestReport ? autoIngestReport.ingested : 0,
      pendingManualCount: pendingMap.size,
      manualEntries: lookups.filter((t) => t && byKey.get(t.key)?.status === 'manual').map((t) => ({ mediaType: t.mt, title: t.item.show_title, tmdbId: byKey.get(t.key).tmdbId })),
    }
    const manualListMap = new Map()
    for (const task of lookups) {
      const r = byKey.get(task.key)
      if (r?.status === 'manual') manualListMap.set(`${task.mt}|${task.item.show_title}`, { mediaType: task.mt, netflixTitle: task.item.show_title, tmdbId: r.tmdbId })
    }
    const audit = { summary, manualUsed: [...manualListMap.values()], pendingManual: [...pendingMap.values()], autoIngest: autoIngestReport || undefined, charts: enriched }
    if (auditDir) {
      mkdirSync(auditDir, { recursive: true })
      writeFileSync(path.join(auditDir, 'top10-latest-audit.json'), JSON.stringify(audit, null, 2), 'utf8')
      writeFileSync(path.join(auditDir, 'top10-latest-audit.md'), renderAuditMarkdown(audit), 'utf8')
    }
    return audit
  } finally {
    runner.close()
  }
}

function summaryTmdbUnmatched(enriched) {
  let n = 0
  for (const region of NETFLIX_TOP10_REGIONS) {
    for (const mt of ['movie', 'tv']) for (const it of enriched[region][mt]) if (!it.tmdb_id) n++
  }
  return n
}

function escapePipe(s) { return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ') }

export function renderAuditMarkdown(audit) {
  const s = audit.summary
  const regionNames = { ...NETFLIX_REGION_NAMES }
  const lines = [
    '# Netflix 最新一期周榜对账（全量条目）',
    '',
    `- 周期：${s.label}（${s.weekStart} ~ ${s.weekEnd}）；榜单地区：${(s.regions || Object.keys(audit.charts)).map((r) => regionNames[r] || r).join(' / ')}`,
    `- 总条目：${s.totalEntries}`,
    `- 对上 TMDB：${s.tmdbMatched}；对不上 TMDB：${s.tmdbUnmatched}`,
    `- 片库有（关联 show_id）：${s.inLibrary}；片库没有：${s.tmdbMatchedNotInLibrary}`,
    `- 反向匹配新确认关联（去重后 TMDB 维度）：${s.reverseNewLibraryLinks || 0}；新写库内 tmdb_id：${s.reverseNewTmdbMapWrites || 0}；本次自动补抓入库：${s.autoIngested || 0}`,
    `- 待人工确认：${s.pendingManualCount ?? (audit.pendingManual || []).length}`,
    '- 说明：片库有关联但「0 集可播」的条目，网页 /api/netflix/top10 仍按暂无片源展示，不可点击跳转。',
    '',
  ]
  for (const region of Object.keys(audit.charts)) {
    for (const mt of ['movie', 'tv']) {
      lines.push(`## ${regionNames[region] || region} · ${mt === 'tv' ? '剧集' : '电影'}`, '')
      lines.push('| 名次 | 分类 | Netflix 英文原榜名 | 季度 | TMDB id | 阿噗片名 / 展示名 | 阿噗 show_id | match_status |')
      lines.push('| ---: | --- | --- | --- | ---: | --- | --- | --- |')
      for (const item of audit.charts[region][mt]) {
        const cls = !item.tmdb_id ? '对不上的' : (item.in_library ? '对上的（片库有）' : '片库没有的')
        lines.push(`| ${item.rank} | ${cls} | ${escapePipe(item.netflix_title)} | ${escapePipe(item.season_title || '')} | ${item.tmdb_id || '-'} | ${escapePipe(item.display_title || '')} | ${item.show_id || '-'} | ${item.match_status} |`)
      }
      lines.push('')
    }
  }
  lines.push('## 待人工确认（进手动对照表：片库 show_id ↔ tmdb_id）', '')
  lines.push(`共 ${(audit.pendingManual || []).length} 项（按 mediaType+TMDB id 去重；候选为片库 show_id 与片名，供人工确认后写入 netflix-show-manual-map.js）。`, '')
  lines.push('| 出现位置 | 周榜名 | 季度 | TMDB id | 片库候选 show_id | 片库候选标题 | 原因 |')
  lines.push('| --- | --- | --- | ---: | --- | --- | --- |')
  if (!audit.pendingManual || !audit.pendingManual.length) {
    lines.push('| - | 无 | - | - | - | - | - |')
  } else {
    for (const p of audit.pendingManual) {
      const candIds = p.candidates.length ? p.candidates.map((c) => escapePipe(c.showId)).join('<br>') : '-'
      const candTitles = p.candidates.length ? p.candidates.map((c) => `${escapePipe(c.title)}${c.year ? ` (${c.year})` : ''}`).join('<br>') : '（无片库候选）'
      lines.push(`| ${escapePipe((p.positions || []).join('、'))} | ${escapePipe(p.netflixTitle)} | ${escapePipe(p.seasonTitle || '-')} | ${p.tmdbId || '-'} | ${candIds} | ${candTitles} | ${escapePipe(p.reason)} |`)
    }
  }
  lines.push('')
  if (audit.autoIngest) {
    lines.push('## 本周自动补抓入库明细', '')
    lines.push(`新补抓 ${audit.autoIngest.ingested} 条（本周累计 ${audit.autoIngest.usedAfter ?? audit.autoIngest.ingested}/${audit.autoIngest.limit || 60}）。`, '')
    lines.push('| 阿噗 show_id | 片库片名 | 年份 | TMDB id | 匹配类型 | 搜索用名 |')
    lines.push('| --- | --- | ---: | ---: | --- | --- |')
    for (const it of audit.autoIngest.items || []) {
      lines.push(`| ${it.showId} | ${escapePipe(it.libraryTitle)} | ${it.year || '-'} | ${it.tmdbId} | ${it.tmdbMedia} | ${escapePipe(it.searchedName)} |`)
    }
    lines.push('')
  }
  lines.push('## 本次用到的手动对照表条目', '')
  if (!audit.manualUsed.length) lines.push('- 无')
  for (const m of audit.manualUsed) lines.push(`- ${m.mediaType === 'movie' ? '电影' : '剧集'}：\`${m.netflixTitle}\` → TMDB ${m.tmdbId}`)
  lines.push('')
  return lines.join('\n')
}

export async function runBadges({ dbName, remote = true, cwd, apply = false, sqlDir, concurrency = 8, limit = 0, inputRows = null, pushApi = '', apiSecret = process.env.KJ_SECRET || '', tmdbCreds = {}, tmdbGetImpl = tmdbGet, sqliteFile = '', queryRows = queryD1Rows, onLog = console.error }) {
  let rows = inputRows
  if (!rows && pushApi) {
    const libRes = await pushApiJson(pushApi, apiSecret, '/api/admin/netflix/library', null, 'GET')
    rows = (libRes.rows || []).filter((r) => Number(r.tmdb_id) > 0)
  }
  if (!rows && !sqliteFile) {
    rows = queryRows(dbName, 'SELECT id,tmdb_id,content_kind,tmdb_media,title,episode_count FROM shows WHERE tmdb_id IS NOT NULL AND tmdb_id>0 ORDER BY heat_value DESC, id ASC', { remote, cwd })
  }
  if (!rows && sqliteFile) {
    const runner = makeSqlRunner({ dbName, remote, cwd, sqliteFile, queryRows })
    try { rows = runner.query('SELECT id,tmdb_id,content_kind,tmdb_media,title,episode_count FROM shows WHERE tmdb_id IS NOT NULL AND tmdb_id>0 ORDER BY heat_value DESC, id ASC') } finally { runner.close() }
  }
  if (limit > 0) rows = rows.slice(0, limit)
  rows = rows.map((r) => {
    const explicitMt = r.tmdb_media === 'movie' || r.tmdb_media === 'tv' ? r.tmdb_media : ''
    const preferredMt = explicitMt || (String(r.content_kind || r.media_type || '') === 'movie' ? 'movie' : (isAnimeDocMovieLikeRow(r) ? 'movie' : 'tv'))
    return { ...r, media_type: preferredMt }
  })
  onLog(`开始刷新 Netflix 上架标识：${rows.length} 部已匹配 TMDB id 的片，并发 ${concurrency}`)
  const updates = []
  const stats = await runNetflixBadgeBatch(rows, {
    concurrency,
    fetchDetail: async (row) => {
      // 老数据无 tmdb_media 时按推断命名空间取；若 TMDB 返回 404/结构不符则换另一命名空间再试，确认真正 namespace 并回填 tmdb_media。
      const other = row.media_type === 'movie' ? 'tv' : 'movie'
      try {
        const d = await tmdbGetImpl(`/${row.media_type}/${row.tmdb_id}`, { append_to_response: 'watch/providers' }, tmdbCreds)
        if (d && d['watch/providers'] && typeof d['watch/providers'].results === 'object') {
          d.__mediaType = row.media_type
          return d
        }
        throw new Error('bad providers')
      } catch (firstErr) {
        const d = await tmdbGetImpl(`/${other}/${row.tmdb_id}`, { append_to_response: 'watch/providers' }, tmdbCreds)
        if (d && d['watch/providers'] && typeof d['watch/providers'].results === 'object') {
          d.__mediaType = other
          return d
        }
        throw firstErr
      }
    },
    saveBadge: async (row, badge, resolvedMt) => {
      updates.push({ id: row.id, regions: badge.regions, original: badge.original, tmdbMedia: resolvedMt || row.media_type })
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
  const statements = updates.map((u) => `UPDATE shows SET netflix_regions=${sqlEscape(u.regions.join(','))},netflix_original=${u.original ? 1 : 0},netflix_updated_at=${now},tmdb_media=${sqlEscape(u.tmdbMedia || '')} WHERE id=${sqlEscape(u.id)};`)
  if (sqlDir) writeBatchedSql(statements, sqlDir, 'netflix-badges')
  if (apply && statements.length) {
    const dir = sqlDir || path.join(process.env.TEMP || '/tmp', `nfx-badges-${now}`)
    const files = writeBatchedSql(statements, dir, 'netflix-badges')
    if (sqliteFile) {
      const runner = makeSqlRunner({ dbName, remote, cwd, sqliteFile, queryRows })
      try { runner.applyFiles(files) } finally { runner.close() }
    } else {
      applySqlFiles(files, dbName, remote, cwd)
    }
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
  const sqliteFile = arg('--sqlite-file', '')
  const dbName = arg('--db-name', sqliteFile ? 'kanju-netflix-preview-local' : 'kanju-netflix-preview')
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

  // 2a 正向补 tmdb_id（新规则：清洗标题+年份±1+三语言+唯一候选+写 tmdb_media）并顺手重算当前周榜。
  if (args.includes('--link-tmdb')) {
    const pushApi = arg('--push-api')
    const runner = makeSqlRunner({ dbName, remote, cwd: apiCwd, sqliteFile })
    let result
    try {
      const libraryRows = pushApi
        ? ((await pushApiJson(pushApi, process.env.KJ_SECRET, '/api/admin/netflix/library', null, 'GET')).rows || [])
        : runner.query(ALL_LIBRARY_SQL)
      result = await linkLibraryShowsTmdb(libraryRows, {
        concurrency: Number(arg('--concurrency', '10')) || 10,
        limit: Number(arg('--limit', '0')) || 0,
        onSearchProgress: (done, total) => console.error(`link-tmdb 搜索 ${done}/${total}`),
        onProgress: (done, total, s) => console.error(`link-tmdb 复核 ${done}/${total} matched=${s.matched} ambiguous=${s.ambiguous} unmatched=${s.unmatched}`),
      })
      const outJson = arg('--out-json')
      const auditPayload = { summary: { input: result.inputCount, linked: result.links.length, ambiguous: result.ambiguous.length, unmatched: result.unmatched.length }, links: result.links, ambiguous: result.ambiguous, unmatchedSample: result.unmatched.slice(0, 200) }
      if (outJson) writeFileSync(outJson, JSON.stringify(auditPayload, null, 2), 'utf8')
      const persist = await persistTmdbMapWrites(result.links.map((l) => ({ id: l.id, tmdbId: l.tmdbId, tmdbMedia: l.tmdbMedia })), {
        runner, pushApi, apiSecret: process.env.KJ_SECRET, apply, sqlDir: arg('--sql-dir', ''), sqlName: 'tmdb-forward', onLog: (m) => console.error(m),
      })
      let relink = null
      if (apply || pushApi) {
        relink = await relinkCurrentTop10({ dbName, remote, cwd: apiCwd, apply, pushApi, apiSecret: process.env.KJ_SECRET, sqliteFile, sqlDir: arg('--sql-dir', '') ? path.join(arg('--sql-dir'), 'relink') : '', onLog: (m) => console.error(m) })
      }
      console.log(JSON.stringify({ ...auditPayload.summary, persisted: persist.count, applied: persist.applied ?? !!pushApi, relink }, null, 2))
    } finally {
      runner.close()
    }
    return
  }

  if (args.includes('--relink-top10')) {
    const pushApi = arg('--push-api')
    const r = await relinkCurrentTop10({ dbName, remote, cwd: apiCwd, apply, pushApi, apiSecret: process.env.KJ_SECRET, sqliteFile, sqlDir: arg('--sql-dir', ''), onLog: (m) => console.error(m) })
    console.log(JSON.stringify(r, null, 2))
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
      pushApi, sqliteFile,
      sqlDir: arg('--sql-dir', path.join(process.env.TEMP || '/tmp', `nfx-badges-sql-${Date.now()}`)),
      concurrency: Number(arg('--concurrency', '8')) || 8,
      limit: Number(arg('--limit', '0')) || 0,
    })
    // 每日刷新标识后顺带重算当前周榜 in_library / show_id，并借 badges 的 tmdb_media 回填纠正类型映射。
    let relink = null
    if (!args.includes('--no-relink-top10')) {
      relink = await relinkCurrentTop10({
        dbName, remote, cwd: apiCwd, apply: pushApi ? false : apply, pushApi, apiSecret: process.env.KJ_SECRET,
        sqliteFile, sqlDir: arg('--relink-sql-dir', ''), onLog: (m) => console.error(m),
      })
    }
    console.log(JSON.stringify({ ...result, relink }, null, 2))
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
      remote, cwd: apiCwd, apply: pushApi ? false : apply, sqliteFile,
      pushApi, apiSecret: process.env.KJ_SECRET,
      autoIngest: args.includes('--auto-ingest'),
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
