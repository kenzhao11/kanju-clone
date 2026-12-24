#!/usr/bin/env node
// 网页版海报高清化补图脚本：用 TMDB 搜索 API（中文片名 + 年份，language=zh-CN）批量匹配，
// 只有「标题（标准化后）完全相等 + 年份完全相等」才采用；配不上保持空。
// 写入 D1 shows.poster_hd / backdrop_hd（相对路径，由 kanju-api 的 /api/img/tmdb/<size>/<file> 代理并缓存）。
//
// 用法（默认只读本地库并打印统计，不写库）：
//   TMDB_API_KEY=xxx node scripts/backfill-web-posters.mjs --db server/data/kanju.db --sql /tmp/posters.sql
//   TMDB_API_KEY=xxx node scripts/backfill-web-posters.mjs --db server/data/kanju.db --apply
//   生产 D1（推荐先生成 SQL 人工核对，再执行）：
//   TMDB_API_KEY=xxx node scripts/backfill-web-posters.mjs --remote --sql /tmp/posters-remote.sql
//   npx wrangler d1 execute kanju-db --remote --file=/tmp/posters-remote.sql
//   生产直写（需 --apply）：TMDB_API_KEY=xxx node scripts/backfill-web-posters.mjs --remote --apply
//
// 可选环境变量：TMDB_API_BASE（默认 https://api.themoviedb.org/3）、TMDB_READ_TOKEN（v4 Bearer，配了就不需要 API_KEY）。
import { DatabaseSync } from 'node:sqlite'
import { spawn, spawnSync } from 'node:child_process'
import { writeFileSync, unlinkSync, existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { hdImagePath } from '../worker/api/src/poster-images.js'

export const DEFAULT_TMDB_API_BASE = 'https://api.themoviedb.org/3'

export function normalizeTitle(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, '')
    .replace(/[：:·・‧•∙,，.。!！?？\-—–_()（）【】\[\]《》'"“”‘’]/g, '')
    .toLowerCase()
}

function chineseNumberToInt(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return 0
  if (/^\d+$/.test(raw)) return Number(raw)
  const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (raw === '十') return 10
  if (raw.includes('十')) {
    const [a, b] = raw.split('十')
    return (a ? digits[a] || 0 : 1) * 10 + (b ? digits[b] || 0 : 0)
  }
  return digits[raw] || 0
}

// "风骚律师 第2季" → { baseTitle: '风骚律师', seasonNumber: 2 }
export function parseSeasonInfo(title) {
  const norm = normalizeTitle(title)
  const m = /^(.+?)第([0-9]+|[零一二两三四五六七八九十]+)季$/.exec(norm)
  if (!m) return null
  const seasonNumber = chineseNumberToInt(m[2])
  if (!m[1] || !Number.isInteger(seasonNumber) || seasonNumber <= 0 || seasonNumber > 99) return null
  return { baseTitle: m[1], seasonNumber }
}

// "奔跑吧·大湾区篇" → { baseTitle: '奔跑吧', suffix: '大湾区篇' }
export function parseSpinOffInfo(title) {
  const raw = String(title ?? '').trim()
  const m = /^(.+?)[·・‧•∙](.+)$/.exec(raw)
  if (!m) return null
  const baseTitle = normalizeTitle(m[1])
  const suffix = normalizeTitle(m[2])
  if (!baseTitle || !suffix) return null
  return { baseTitle, suffix }
}

export function matchSeriesCandidates(payload, baseTitle, { prefix = false } = {}) {
  const want = normalizeTitle(baseTitle)
  if (!want) return []
  const results = Array.isArray(payload?.results) ? payload.results : []
  const seen = new Set()
  const hits = []
  for (const c of results) {
    if (c?.id == null || seen.has(c.id)) continue
    const got = normalizeTitle(candidateTitle(c))
    if (!got) continue
    if (prefix ? !got.startsWith(want) : got !== want) continue
    seen.add(c.id)
    hits.push(c)
  }
  hits.sort((a, b) => (Number(b.popularity) || 0) - (Number(a.popularity) || 0) || Number(a.id) - Number(b.id))
  return hits
}

function yearFromDate(date) {
  const m = /^(\d{4})/.exec(String(date || ''))
  return m ? Number(m[1]) : null
}

export function matchSeasonByNumber(details, seasonNumber, year, { tolerance = 1 } = {}) {
  const seasons = Array.isArray(details?.seasons) ? details.seasons : []
  const season = seasons.find((s) => Number(s.season_number) === Number(seasonNumber))
  if (!season) return null
  const wy = Number(year)
  if (!Number.isInteger(wy) || wy < 1900) return season
  const sy = yearFromDate(season.air_date)
  if (!sy) return null
  const diff = Math.abs(sy - wy)
  if (diff === 0) return season
  if (tolerance >= 1 && diff <= tolerance) return season
  return null
}

export function matchSeasonByName(details, suffix, year) {
  const want = normalizeTitle(suffix)
  if (!want) return null
  const seasons = Array.isArray(details?.seasons) ? details.seasons : []
  const wy = Number(year)
  const hasYear = Number.isInteger(wy) && wy >= 1900
  const exact = []
  const partial = []
  for (const s of seasons) {
    const got = normalizeTitle(s.name)
    if (!got) continue
    if (got === want) exact.push(s)
    else if (got.includes(want)) partial.push(s)
  }
  for (const s of [...exact, ...partial]) {
    if (!hasYear) return s
    if (yearFromDate(s.air_date) === wy) return s
  }
  return null
}

export function matchUniqueTitleCandidate(show, payload) {
  const wy = Number(show?.year)
  if (Number.isInteger(wy) && wy >= 1900) return null
  const want = normalizeTitle(show?.title)
  if (!want) return null
  const results = Array.isArray(payload?.results) ? payload.results : []
  const byId = new Map()
  for (const c of results) {
    if (c?.id == null) continue
    if (normalizeTitle(candidateTitle(c)) !== want) continue
    if (!byId.has(c.id)) byId.set(c.id, c)
  }
  if (byId.size !== 1) return null
  return [...byId.values()][0]
}

export function mediaTypeForKind(kind) {
  return String(kind || '') === 'movie' ? 'movie' : 'tv'
}

function candidateTitle(c) {
  return c?.title || c?.name || ''
}

function candidateYear(c, mediaType) {
  const date = String(c?.release_date || c?.first_air_date || '')
  const m = /^(\d{4})/.exec(date)
  return m ? Number(m[1]) : null
}

// 标题 + 年份都对才返回候选（多个候选取 popularity 最高的那个；没有返回 null）。
export function matchTmdbCandidate(show, payload, mediaType = mediaTypeForKind(show?.kind)) {
  const wantTitle = normalizeTitle(show?.title)
  const wantYear = Number(show?.year)
  if (!wantTitle || !Number.isInteger(wantYear) || wantYear < 1900) return null
  const results = Array.isArray(payload?.results) ? payload.results : []
  const hits = results.filter((c) => {
    if (normalizeTitle(candidateTitle(c)) !== wantTitle) return false
    if (candidateYear(c, mediaType) !== wantYear) return false
    return true
  })
  if (!hits.length) return null
  hits.sort((a, b) => (Number(b.popularity) || 0) - (Number(a.popularity) || 0) || Number(a.id) - Number(b.id))
  return hits[0]
}

// 海报用 w500；横图只选原图宽 >= 1280 且宽高比 >= 1.2 的，没有就返回 null（保持空）。
export function pickHdPaths(candidate, images) {
  const posterFile = candidate?.poster_path || pickPosterFile(images)
  let backdropFile = null
  const backdrops = Array.isArray(images?.backdrops) ? images.backdrops : []
  const usable = backdrops
    .filter((b) => {
      const width = Number(b.width) || 0
      const ratio = Number(b.aspect_ratio) || (Number(b.height) ? width / Number(b.height) : 0)
      return width >= 1280 && ratio >= 1.2 && b.file_path
    })
    .sort((a, b) => {
      const zhA = a.iso_639_1 === null ? 0 : 1
      const zhB = b.iso_639_1 === null ? 0 : 1
      return zhA - zhB || (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0) || (Number(b.width) || 0) - (Number(a.width) || 0)
    })
  if (usable.length) backdropFile = usable[0].file_path
  return {
    poster_hd: posterFile ? hdImagePath('w500', posterFile) : null,
    backdrop_hd: backdropFile ? hdImagePath('w1280', backdropFile) : null,
  }
}

function pickPosterFile(images) {
  const posters = Array.isArray(images?.posters) ? images.posters : []
  const ok = posters.filter((p) => p && p.file_path && Number(p.width) >= 300)
  const lang = (p) => (p.iso_639_1 === 'zh' ? 0 : p.iso_639_1 === null ? 1 : 2)
  ok.sort((a, b) => lang(a) - lang(b) || (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0))
  return ok[0]?.file_path || null
}

function hasUsableBackdrop(images) {
  const backdrops = Array.isArray(images?.backdrops) ? images.backdrops : []
  return backdrops.some((b) => {
    const width = Number(b.width) || 0
    const ratio = Number(b.aspect_ratio) || (Number(b.height) ? width / Number(b.height) : 0)
    return width >= 1280 && ratio >= 1.2 && b.file_path
  })
}

// 分季条目：优先该季海报；该季没有合格横图时退回整部剧的合格横图。
export function pickSeasonHdPaths(season, seasonImages, seriesImages = null) {
  const posters = seasonImages?.posters?.length ? seasonImages.posters : (seriesImages?.posters || [])
  const backdropPool = hasUsableBackdrop(seasonImages) ? seasonImages : (hasUsableBackdrop(seriesImages) ? seriesImages : seasonImages)
  return pickHdPaths(
    { poster_path: season?.poster_path || pickPosterFile({ posters }) || null },
    { posters, backdrops: backdropPool?.backdrops || [] }
  )
}

export function buildUpdateSql(show, posterHd, backdropHd) {
  const id = String(show.id ?? '').replace(/'/g, "''")
  const val = (v) => (v ? `'${String(v).replace(/'/g, "''")}'` : 'NULL')
  return `UPDATE shows SET poster_hd=${val(posterHd)}, backdrop_hd=${val(backdropHd)} WHERE id='${id}';`
}

async function tmdbGet(pathname, query, { apiKey, token }) {
  const base = (process.env.TMDB_API_BASE || DEFAULT_TMDB_API_BASE).replace(/\/+$/, '')
  const url = new URL(base + pathname)
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v)
  const headers = { accept: 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  else url.searchParams.set('api_key', apiKey)
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || ''
  if (proxy && process.env.KANJU_TMDB_USE_CURL !== '0') {
    const out = await new Promise((resolve, reject) => {
      const child = spawn('curl', ['-sS', '-m', '25', '--retry', '3', '--retry-delay', '1', '--retry-all-errors', '-w', '\n%{http_code}', url.href], { timeout: 120000 })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('error', reject)
      child.on('close', (code) => {
        if (code !== 0) reject(new Error(`TMDB ${pathname} curl_failed ${stderr.slice(0, 80)}`))
        else resolve(stdout)
      })
    })
    const at = out.lastIndexOf('\n')
    const status = at >= 0 ? Number(out.slice(at + 1)) : 0
    if (status < 200 || status >= 300) throw new Error(`TMDB ${pathname} HTTP ${status}`)
    return JSON.parse(out.slice(0, at))
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(`TMDB ${pathname} HTTP ${res.status}`)
  return res.json()
}

async function resolveSeasonAssets(seriesId, season, creds) {
  let seasonImages = null
  try {
    seasonImages = await tmdbGet(`/tv/${seriesId}/season/${season.season_number}/images`, { include_image_language: 'zh,en,null' }, creds)
  } catch {}
  let seriesImages = null
  if (!hasUsableBackdrop(seasonImages)) {
    try {
      seriesImages = await tmdbGet(`/tv/${seriesId}/images`, { include_image_language: 'zh,en,null' }, creds)
    } catch {}
  }
  return pickSeasonHdPaths(season, seasonImages, seriesImages)
}

async function resolveShow(show, creds) {
  const mediaType = mediaTypeForKind(show.kind)
  const search = await tmdbGet(`/search/${mediaType}`, {
    query: show.title,
    year: show.year,
    language: 'zh-CN',
    include_adult: 'false',
  }, creds)
  let candidate = matchTmdbCandidate(show, search, mediaType)

  if (!candidate && mediaType === 'tv') {
    const wy = Number(show.year)
    const targetYear = Number.isInteger(wy) && wy >= 1900 ? wy : null
    const trySeason = async (seriesId, season) => {
      if (!season) return null
      const picked = await resolveSeasonAssets(seriesId, season, creds)
      if (!picked.poster_hd && !picked.backdrop_hd) return null
      return { matched: true, tmdbId: seriesId, seasonNumber: season.season_number, ...picked }
    }
    const seasonInfo = parseSeasonInfo(show.title)
    if (seasonInfo) {
      const baseSearch = await tmdbGet('/search/tv', { query: seasonInfo.baseTitle, language: 'zh-CN', include_adult: 'false' }, creds)
      for (const series of matchSeriesCandidates(baseSearch, seasonInfo.baseTitle)) {
        let details = null
        try { details = await tmdbGet(`/tv/${series.id}`, { language: 'zh-CN' }, creds) } catch { continue }
        const season = matchSeasonByNumber(details, seasonInfo.seasonNumber, targetYear, { tolerance: 1 })
        const resolved = await trySeason(series.id, season)
        if (resolved) return resolved
      }
    }
    const spin = parseSpinOffInfo(show.title)
    if (spin) {
      const baseSearch = await tmdbGet('/search/tv', { query: spin.baseTitle, language: 'zh-CN', include_adult: 'false' }, creds)
      for (const series of matchSeriesCandidates(baseSearch, spin.baseTitle, { prefix: true })) {
        let details = null
        try { details = await tmdbGet(`/tv/${series.id}`, { language: 'zh-CN' }, creds) } catch { continue }
        const season = matchSeasonByName(details, spin.suffix, targetYear)
        const resolved = await trySeason(series.id, season)
        if (resolved) return resolved
      }
    }
  }

  // 片库缺年份的重复条目：仅当同一常规名在 TMDB 只命中唯一一部时才采用，仍不猜测同名多部。
  if (!candidate && mediaType === 'tv') candidate = matchUniqueTitleCandidate(show, search)
  if (!candidate) return { matched: false, poster_hd: null, backdrop_hd: null }
  let images = null
  try {
    images = await tmdbGet(`/${mediaType}/${candidate.id}/images`, { include_image_language: 'zh,en,null' }, creds)
  } catch {
    // images 失败时仍可使用搜索结果的 poster_path；backdrop_hd 保持空，不猜宽度。
  }
  const picked = pickHdPaths(candidate, images)
  // 搜索结果的 poster_path 必须通过 w500 路径校验，不合法则视为无海报。
  return { matched: true, tmdbId: candidate.id, ...picked }
}

function loadShowsFromSqlite(dbPath) {
  const db = new DatabaseSync(dbPath)
  const cols = new Set(db.prepare('PRAGMA table_info(shows)').all().map((r) => r.name))
  if (!cols.has('poster_hd') || !cols.has('backdrop_hd')) {
    db.close()
    throw new Error('shows 表缺少 poster_hd/backdrop_hd，请先执行 worker/api/migrate-v13.sql')
  }
  const rows = db.prepare('SELECT id,title,year,content_kind AS kind FROM shows ORDER BY heat_value DESC, id ASC').all()
  return { db, rows }
}

function loadShowsFromRemote() {
  const sql = 'SELECT id,title,year,content_kind AS kind FROM shows ORDER BY heat_value DESC, id ASC LIMIT 100000'
  const command = `npx wrangler d1 execute kanju-db --remote --json --command "${String(sql).replace(/"/g, '\\"')}"`
  const r = spawnSync(command, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (r.status !== 0) throw new Error(`wrangler d1 execute failed: ${(r.stderr || r.stdout || '').slice(0, 400)}`)
  const text = r.stdout || ''
  const start = text.indexOf('[')
  const parsed = JSON.parse(start >= 0 ? text.slice(start) : text)
  const rows = (Array.isArray(parsed) ? parsed : [parsed]).flatMap((p) => p?.results || [])
  return rows.map((r) => ({ id: r.id, title: r.title, year: r.year, kind: r.kind }))
}

async function mapLimit(items, concurrency, fn) {
  const results = new Array(items.length)
  let next = 0
  let done = 0
  const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (true) {
      const i = next++
      if (i >= items.length) return
      results[i] = await fn(items[i], i)
      done++
      if (done % 250 === 0 || done === items.length) console.error(`backfill progress: ${done}/${items.length}`)
    }
  })
  await Promise.all(workers)
  return results
}

async function main() {
  const args = process.argv.slice(2)
  const arg = (name, fallback = '') => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] || '' : fallback
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log('用法见文件头部注释')
    return
  }
  const apiKey = process.env.TMDB_API_KEY || ''
  const token = process.env.TMDB_READ_TOKEN || ''
  if (!apiKey && !token) throw new Error('缺少 TMDB_API_KEY（或 TMDB_READ_TOKEN）')
  const remote = args.includes('--remote')
  const apply = args.includes('--apply')
  const dbPath = arg('--db', fileURLToPath(new URL('../server/data/kanju.db', import.meta.url)))
  const sqlOut = arg('--sql', '')
  const limit = Number(arg('--limit', '0')) || 0
  const concurrency = Number(arg('--concurrency', '4')) || 4
  const resume = args.includes('--resume')
  let priorSqls = []
  let processedIds = new Set()
  if (resume && sqlOut && existsSync(sqlOut)) {
    priorSqls = readFileSync(sqlOut, 'utf8').split(/\r?\n/).filter(Boolean)
    for (const line of priorSqls) {
      const m = / WHERE id='((?:[^']|'')*)';$/.exec(line)
      if (m) processedIds.add(m[1].replace(/''/g, "'"))
    }
  }

  let db = null
  let rows
  if (remote) rows = loadShowsFromRemote()
  else ({ db, rows } = loadShowsFromSqlite(dbPath))
  if (limit > 0) rows = rows.slice(0, limit)
  if (processedIds.size) rows = rows.filter((r) => !processedIds.has(String(r.id ?? '')))

  const stats = { total: rows.length, skippedPrior: processedIds.size, matched: 0, posterHd: 0, backdropHd: 0, unmatched: 0, errors: 0 }
  const sqls = [...priorSqls]
  const errors = []
  const results = await mapLimit(rows, concurrency, async (show) => {
    try {
      return { show, ...(await resolveShow(show, { apiKey, token })) }
    } catch (e) {
      errors.push(`${show.id}: ${String(e.message || e).slice(0, 120)}`)
      return { show, error: true }
    }
  })
  for (const r of results) {
    if (r.error) { stats.errors++; continue }
    if (!r.matched) {
      stats.unmatched++
      sqls.push(buildUpdateSql(r.show, null, null))
      continue
    }
    stats.matched++
    if (r.poster_hd) stats.posterHd++
    if (r.backdrop_hd) stats.backdropHd++
    sqls.push(buildUpdateSql(r.show, r.poster_hd, r.backdrop_hd))
  }
  if (sqlOut) {
    writeFileSync(sqlOut, sqls.join('\n') + (sqls.length ? '\n' : ''), 'utf8')
    if (errors.length) writeFileSync(`${sqlOut}.errors.json`, JSON.stringify(errors, null, 2), 'utf8')
    console.log(`SQL 已写入 ${sqlOut}（${sqls.length} 条）`)
  }
  if (apply && !remote && db) {
    const tx = db.prepare('BEGIN'); tx.run()
    try {
      const stmt = db.prepare('UPDATE shows SET poster_hd=?, backdrop_hd=? WHERE id=?')
      for (const r of results) {
        if (r.error) continue
        stmt.run(r.poster_hd || null, r.backdrop_hd || null, r.show.id)
      }
      db.prepare('COMMIT').run()
    } catch (e) {
      db.prepare('ROLLBACK').run()
      throw e
    }
  }
  if (apply && remote) {
    const tmp = sqlOut || path.join(process.env.TEMP || '/tmp', `kanju-posters-${Date.now()}.sql`)
    if (!sqlOut) writeFileSync(tmp, sqls.join('\n') + (sqls.length ? '\n' : ''), 'utf8')
    const r = spawnSync('npx', ['wrangler', 'd1', 'execute', 'kanju-db', '--remote', `--file=${tmp}`], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
      timeout: 300000,
    })
    if (r.status !== 0) throw new Error(`wrangler d1 execute failed: ${(r.stderr || r.stdout || '').slice(0, 400)}`)
  }
  db?.close()
  console.log(JSON.stringify({ ...stats, applied: apply, remote, errors: errors.slice(0, 20) }, null, 2))
  if (stats.errors) process.exitCode = 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(String(e.message || e))
    process.exit(1)
  })
}
