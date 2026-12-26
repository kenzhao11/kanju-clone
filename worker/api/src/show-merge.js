// 重复条目合并 + 拼音/合并键回填（供 Worker 运行时同步与 scripts/round3-migrate.mjs 共用）。
//
// 合并条件（必须同时满足）：
//   ① 规范化片名相同：NFKC 统一全半角、转小写、去掉所有空白与标点，只保留字母/数字；
//   ② 两个年份都非空且相同；
//   ③ 分类相同（按 content-kind.js 的对应表映射后的 type_id 相同）。
// 主条目 = 分集表实际条数更多者；一样多时取入库时间更早者（synced_at 优先，其次 fetched_at）；
// 仍相同按 id 升序保证确定性。保留主条目 id；另一条的全部线路追加到主条目（merged_sources，
// 重名标签追加「2」「3」…），旧 id 记入 show_merges 映射到主条目。
import { pinyinKeys } from './pinyin.js'
import { typeIdForKind } from './content-kind.js'

const cleanLabel = (value) => String(value ?? '').replace(/[$#]/g, ' ').trim()

export function normalizeTitle(title) {
  const text = String(title ?? '').normalize('NFKC').toLowerCase()
  let out = ''
  for (const ch of text) {
    if (/[\p{L}\p{N}]/u.test(ch)) out += ch
  }
  return out
}

export function mergeKeyFor(title, year, kind) {
  const norm = normalizeTitle(title)
  const rawYear = year === null || year === undefined ? '' : String(year).trim()
  const y = Number(rawYear)
  const typeId = typeIdForKind(kind)
  if (!norm || !rawYear || !Number.isFinite(y) || y <= 0 || !typeId) return ''
  return `${norm}|${y}|${typeId}`
}

export function showKeys(row) {
  const { full, initials } = pinyinKeys(row?.title)
  return {
    pinyin_full: full,
    pinyin_initials: initials,
    merge_key: mergeKeyFor(row?.title, row?.year, row?.content_kind),
  }
}

export function parseDbTime(value) {
  const text = String(value || '').trim()
  if (!text) return Number.POSITIVE_INFINITY
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text) ? text.replace(' ', 'T') + 'Z' : text
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY
}

export function ingestTime(row) {
  return Math.min(parseDbTime(row?.synced_at), parseDbTime(row?.fetched_at), parseDbTime(row?.updated_at))
}

export function pickPrimary(rows) {
  return [...rows].sort((a, b) => {
    const ea = Number(a.ep_count ?? a.episode_count ?? 0)
    const eb = Number(b.ep_count ?? b.episode_count ?? 0)
    if (ea !== eb) return eb - ea
    const ta = ingestTime(a)
    const tb = ingestTime(b)
    if (ta !== tb) return ta - tb
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0
  })[0] || null
}

function uniqueLabel(rawLabel, usedCleaned) {
  const base = String(rawLabel ?? '')
  const baseClean = cleanLabel(base)
  if (!baseClean) return ''
  if (!usedCleaned.has(baseClean)) {
    usedCleaned.add(baseClean)
    return base
  }
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}${n}`
    const cleaned = cleanLabel(candidate)
    if (!usedCleaned.has(cleaned)) {
      usedCleaned.add(cleaned)
      return candidate
    }
  }
  return base
}

async function dbAll(env, sql, ...args) {
  const r = await env.DB.prepare(sql).bind(...args).all()
  return r.results || []
}
async function dbFirst(env, sql, ...args) {
  return await env.DB.prepare(sql).bind(...args).first().catch(() => null)
}
async function dbRun(env, sql, ...args) {
  return await env.DB.prepare(sql).bind(...args).run()
}

// 把 secondaryIds 合并进 primaryId。调用方保证主条目已按规则选好。
export async function mergeShowGroup(env, { primaryId, secondaryIds = [], now = new Date().toISOString() }) {
  const primary = await dbFirst(env, 'SELECT id,title,year,content_kind FROM shows WHERE id=?', primaryId)
  if (!primary) return { merged: 0, skipped: secondaryIds.length }
  const episodeRows = await dbAll(env, 'SELECT idx FROM episodes WHERE show_id=?', primaryId)
  const primaryIdx = new Set(episodeRows.map((r) => Number(r.idx)))
  const usedLabels = new Set()
  for (const row of await dbAll(env, "SELECT label FROM sources WHERE show_id=? AND label IS NOT NULL AND TRIM(label)<>''", primaryId)) {
    usedLabels.add(cleanLabel(row.label))
  }
  for (const row of await dbAll(env, "SELECT label FROM merged_sources WHERE show_id=? AND TRIM(label)<>''", primaryId)) {
    usedLabels.add(cleanLabel(row.label))
  }

  let merged = 0
  let skipped = 0
  for (const rawSecondary of secondaryIds) {
    const secondaryId = String(rawSecondary || '')
    if (!secondaryId || secondaryId === primaryId) continue
    const secondary = await dbFirst(env, 'SELECT id FROM shows WHERE id=?', secondaryId)
    if (!secondary) { skipped++; continue }

    // ① 线路追加：全部 sources 记录写入 merged_sources，重名标签追加 2/3…
    const sourceRows = await dbAll(env,
      'SELECT ep_idx,provider,label,url,kind,fingerprint,segments,duration,quality,status,checked_at FROM sources WHERE show_id=? ORDER BY ep_idx, provider',
      secondaryId)
    for (const row of sourceRows) {
      const idx = Number(row.ep_idx)
      if (!primaryIdx.has(idx)) continue
      const originLabel = String(row.label ?? '')
      if (!cleanLabel(originLabel)) continue
      const label = uniqueLabel(originLabel, usedLabels)
      if (!label) continue
      await dbRun(env,
        `INSERT OR REPLACE INTO merged_sources(show_id,ep_idx,provider,label,origin_show_id,origin_label,url,kind,fingerprint,segments,duration,quality,status,checked_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        primaryId, idx, String(row.provider || ''), label, secondaryId, originLabel,
        row.url ?? null, row.kind ?? null, row.fingerprint ?? null, row.segments ?? null,
        row.duration ?? null, row.quality ?? null, row.status ?? null, row.checked_at ?? null)
    }

    // ② 观看进度迁移（保留更新的那条）
    for (const [table, keyCol] of [['progress', 'device'], ['user_progress', 'user_id']]) {
      const rows = await dbAll(env, `SELECT * FROM ${table} WHERE show_id=?`, secondaryId)
      for (const row of rows) {
        const existing = await dbFirst(env, `SELECT * FROM ${table} WHERE ${keyCol}=? AND show_id=?`, row[keyCol], primaryId)
        const timeCol = table === 'progress' ? 'updated' : 'updated_at'
        if (!existing || String(row[timeCol] || '') > String(existing[timeCol] || '')) {
          await dbRun(env,
            `INSERT INTO ${table}(${keyCol},show_id,idx,position,duration,${timeCol}) VALUES(?,?,?,?,?,?)
             ON CONFLICT(${keyCol},show_id) DO UPDATE SET idx=excluded.idx, position=excluded.position, duration=excluded.duration, ${timeCol}=excluded.${timeCol}`,
            row[keyCol], primaryId, row.idx, row.position, row.duration ?? null, row[timeCol])
        }
      }
      await dbRun(env, `DELETE FROM ${table} WHERE show_id=?`, secondaryId)
    }

    // ③ 健康度 / 播放统计 / 基线 / 原站默认线路 / 弹幕 / 播放尝试 / 周榜引用
    await dbRun(env, `INSERT OR IGNORE INTO provider_health(show_id,provider,verdict,detail,checked_at)
      SELECT ?,provider,verdict,detail,checked_at FROM provider_health WHERE show_id=?`, primaryId, secondaryId)
    await dbRun(env, 'DELETE FROM provider_health WHERE show_id=?', secondaryId)

    for (const row of await dbAll(env, 'SELECT provider,successes,failures FROM provider_playback_stats WHERE show_id=?', secondaryId)) {
      await dbRun(env,
        `INSERT INTO provider_playback_stats(show_id,provider,successes,failures,updated_at) VALUES(?,?,?,?,datetime('now'))
         ON CONFLICT(show_id,provider) DO UPDATE SET successes=successes+excluded.successes, failures=failures+excluded.failures, updated_at=datetime('now')`,
        primaryId, row.provider, Number(row.successes) || 0, Number(row.failures) || 0)
    }
    await dbRun(env, 'DELETE FROM provider_playback_stats WHERE show_id=?', secondaryId)

    await dbRun(env, `INSERT OR IGNORE INTO provider_baseline(show_id,provider,ep_idx,fingerprint,segments,duration,checked_at)
      SELECT ?,provider,ep_idx,fingerprint,segments,duration,checked_at FROM provider_baseline WHERE show_id=?`, primaryId, secondaryId)
    await dbRun(env, 'DELETE FROM provider_baseline WHERE show_id=?', secondaryId)

    await dbRun(env, `INSERT OR IGNORE INTO origin_defaults(show_id,provider,label,ep_idx,ep_label,title,source,observed_at)
      SELECT ?,provider,label,ep_idx,ep_label,title,source,observed_at FROM origin_defaults WHERE show_id=?`, primaryId, secondaryId)
    await dbRun(env, 'DELETE FROM origin_defaults WHERE show_id=?', secondaryId)

    await dbRun(env, 'UPDATE danmaku SET show_id=? WHERE show_id=?', primaryId, secondaryId)
    await dbRun(env, 'UPDATE provider_playback_attempts SET show_id=? WHERE show_id=?', primaryId, secondaryId)
    await dbRun(env, 'UPDATE netflix_top10_entries SET show_id=? WHERE show_id=?', primaryId, secondaryId)

    // ④ 旧 id 映射；若旧 id 之前还映射过别的更老 id，一并指向新主条目
    await dbRun(env, 'UPDATE show_merges SET primary_id=? WHERE primary_id=?', primaryId, secondaryId)
    await dbRun(env, 'INSERT INTO show_merges(old_id,primary_id,merged_at) VALUES(?,?,?) ON CONFLICT(old_id) DO UPDATE SET primary_id=excluded.primary_id, merged_at=excluded.merged_at',
      secondaryId, primaryId, now)

    // ⑤ 主条目缺少 tmdb 信息时继承副条目的（周榜匹配/海报用）
    const tmdbRow = await dbFirst(env, 'SELECT tmdb_id,tmdb_media,netflix_regions,netflix_original FROM shows WHERE id=?', secondaryId)
    if (tmdbRow && (Number(tmdbRow.tmdb_id) > 0 || String(tmdbRow.netflix_regions || '') || Number(tmdbRow.netflix_original || 0))) {
      await dbRun(env, `UPDATE shows SET
          tmdb_id=CASE WHEN COALESCE(tmdb_id,0)=0 AND ? > 0 THEN ? ELSE tmdb_id END,
          tmdb_media=CASE WHEN COALESCE(tmdb_media,'')='' AND ? > 0 THEN ? ELSE tmdb_media END,
          netflix_regions=CASE WHEN COALESCE(netflix_regions,'')='' AND ?<>'' THEN ? ELSE netflix_regions END,
          netflix_original=CASE WHEN COALESCE(netflix_original,0)=0 AND ?<>0 THEN ? ELSE netflix_original END
        WHERE id=?`,
        Number(tmdbRow.tmdb_id) || 0, Number(tmdbRow.tmdb_id) || 0,
        Number(tmdbRow.tmdb_id) || 0, String(tmdbRow.tmdb_media || ''),
        String(tmdbRow.netflix_regions || ''), String(tmdbRow.netflix_regions || ''),
        Number(tmdbRow.netflix_original) || 0, Number(tmdbRow.netflix_original) || 0,
        primaryId)
    }

    // ⑥ 删除副条目的线路、分集与主记录（触发器会同步 stats 与 FTS）
    await dbRun(env, 'DELETE FROM sources WHERE show_id=?', secondaryId)
    await dbRun(env, 'DELETE FROM episodes WHERE show_id=?', secondaryId)
    await dbRun(env, 'DELETE FROM shows WHERE id=?', secondaryId)
    merged++
  }

  await dbRun(env, "INSERT INTO meta(key,value,updated_at) VALUES('catalog_cache_epoch',?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", String(Date.now())).catch(() => {})
  return { merged, skipped }
}

export async function resolveShowId(env, showId) {
  let current = String(showId ?? '')
  if (!current) return current
  for (let i = 0; i < 5; i++) {
    const row = await dbFirst(env, 'SELECT primary_id FROM show_merges WHERE old_id=?', current)
    if (!row?.primary_id || String(row.primary_id) === current) break
    current = String(row.primary_id)
  }
  return current
}

// 逐条回填拼音字段与 merge_key（只更新有变化的行）。
export async function backfillShowKeys(env, { pageSize = 200, onProgress = null } = {}) {
  let lastId = ''
  let updated = 0
  let scanned = 0
  for (;;) {
    const rows = await dbAll(env,
      'SELECT id,title,year,content_kind,pinyin_full,pinyin_initials,merge_key FROM shows WHERE id > ? ORDER BY id LIMIT ?',
      lastId, pageSize)
    if (!rows.length) break
    for (const row of rows) {
      scanned++
      const keys = showKeys(row)
      if (keys.pinyin_full !== String(row.pinyin_full || '') || keys.pinyin_initials !== String(row.pinyin_initials || '') || keys.merge_key !== String(row.merge_key || '')) {
        await dbRun(env, 'UPDATE shows SET pinyin_full=?, pinyin_initials=?, merge_key=? WHERE id=?',
          keys.pinyin_full, keys.pinyin_initials, keys.merge_key, row.id)
        updated++
      }
    }
    lastId = rows[rows.length - 1].id
    if (onProgress) onProgress({ scanned, updated })
  }
  return { scanned, updated }
}

// 按合并规则扫描全库重复组；dryRun 只返回计划，不写库。
export async function mergeAllDuplicates(env, { dryRun = false } = {}) {
  const rows = await dbAll(env, `SELECT s.id,s.title,s.year,s.content_kind,s.synced_at,s.fetched_at,s.updated_at,s.merge_key,
      (SELECT COUNT(*) FROM episodes e WHERE e.show_id=s.id) AS ep_count
    FROM shows s WHERE s.merge_key<>'' ORDER BY s.merge_key, s.id`)
  const groups = new Map()
  for (const row of rows) {
    const key = await mergeKeyOfRow(env, row)
    if (!key) continue
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const plan = []
  for (const [key, list] of groups) {
    if (list.length < 2) continue
    const primary = pickPrimary(list)
    const secondaries = list.filter((row) => row.id !== primary.id)
    plan.push({ merge_key: key, primary, secondaries })
  }
  let mergedGroups = 0
  let mergedShows = 0
  if (!dryRun) {
    for (const group of plan) {
      const result = await mergeShowGroup(env, { primaryId: group.primary.id, secondaryIds: group.secondaries.map((row) => row.id) })
      if (result.merged > 0) {
        mergedGroups++
        mergedShows += result.merged
      }
    }
  }
  return { groups: plan, mergedGroups, mergedShows, dryRun }
}

async function mergeKeyOfRow(env, row) {
  if (String(row.merge_key || '')) return String(row.merge_key)
  const keys = showKeys(row)
  if (keys.merge_key) {
    await dbRun(env, 'UPDATE shows SET pinyin_full=?, pinyin_initials=?, merge_key=? WHERE id=?',
      keys.pinyin_full, keys.pinyin_initials, keys.merge_key, row.id).catch(() => {})
  }
  return keys.merge_key
}

// 新入库/更新后调用：写入拼音与合并键，发现同组合条目立即按规则合并；返回最终主条目 id。
export async function mergeShowAfterIngest(env, showId) {
  const row = await dbFirst(env, 'SELECT id,title,year,content_kind,synced_at,fetched_at,updated_at FROM shows WHERE id=?', showId)
  if (!row) return String(showId)
  const keys = showKeys(row)
  await dbRun(env, 'UPDATE shows SET pinyin_full=?, pinyin_initials=?, merge_key=? WHERE id=?',
    keys.pinyin_full, keys.pinyin_initials, keys.merge_key, row.id).catch(() => {})
  if (!keys.merge_key) return String(showId)
  const peers = await dbAll(env, `SELECT s.id,s.title,s.year,s.content_kind,s.synced_at,s.fetched_at,s.updated_at,
      (SELECT COUNT(*) FROM episodes e WHERE e.show_id=s.id) AS ep_count
    FROM shows s WHERE s.merge_key=? ORDER BY s.id`, keys.merge_key).catch(() => [])
  if (peers.length < 2) return String(showId)
  const primary = pickPrimary(peers)
  if (!primary) return String(showId)
  const secondaries = peers.filter((p) => p.id !== primary.id).map((p) => p.id)
  await mergeShowGroup(env, { primaryId: primary.id, secondaryIds: secondaries })
  return String(primary.id)
}

export async function findMergedLine(env, showId, epIdx, provider, label) {
  return await dbFirst(env,
    `SELECT * FROM merged_sources WHERE show_id=? AND ep_idx=? AND provider=? AND label=? LIMIT 1`,
    String(showId), Number(epIdx), String(provider || ''), String(label || ''))
}
