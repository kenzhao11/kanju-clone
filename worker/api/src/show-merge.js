// 重复条目合并 + 拼音/合并键回填（3b 规则：副条目隐藏不删除）。
//
// 合并四个条件（必须同时满足）：
//   ① 规范化片名相同：NFKC 统一全半角、转小写、去掉所有空白与标点，只保留字母/数字；
//   ② 两个年份都非空且相同；
//   ③ 分类相同（按 content-kind.js 映射后的 type_id 相同）；
//   ④ 分集数（episodes 表实际行数）相同，或其中一条是 0 集。
// 主条目选择：一方 0 集时取有集的那条；否则取入库时间更早的；再相同则 id 升序。
// 一次性判定：写入 show_merges 后永不拆开；已合并副条目不再参与后续分组。
// 副条目在 shows/episodes/sources/progress/user_progress/danmaku/health/stats 等所有表的原行全部保留不动；
// 进度与弹幕「复制」到主条目（主条目已有该用户/设备进度时保留 updated 较新者）；
// 列表/搜索/首页/周榜等输出通过 NOT IN (SELECT old_id FROM show_merges) 隐藏副条目。
// 只回滚代码时，旧代码不认识 show_merges，副条目原样重新出现在列表中，任何 id 和进度都不丢。
import { pinyinKeys } from './pinyin.js'
import { typeIdForKind } from './content-kind.js'

const cleanLabel = (value) => String(value ?? '').replace(/[$#]/g, ' ').trim()

export const NOT_HIDDEN_SHOW_SQL = "id NOT IN (SELECT old_id FROM show_merges)"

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

// 与 schema.sql 触发器里 title_compact 表达式完全一致：仅去 ASCII 空格/全角空格/tab/LF/CR 并小写 ASCII。
// 去掉的字符集合包含 3b directSql 的全部三种字符，因此 title_compact 含 norm 是 directSql 的严格超集。
export function titleCompactOf(title) {
  return String(title ?? '').replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[ \u3000\t\n\r]/g, '')
}

export function titleCompactSqlExpr(col = 'title') {
  return `lower(replace(replace(replace(replace(replace(${col},' ',''),char(12288),''),char(9),''),char(10),''),char(13),''))`
}

export function showKeys(row) {
  const { full, initials } = pinyinKeys(row?.title)
  return {
    pinyin_full: full,
    pinyin_initials: initials,
    merge_key: mergeKeyFor(row?.title, row?.year, row?.content_kind),
    title_compact: titleCompactOf(row?.title),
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
  const syncOrFetch = [parseDbTime(row?.synced_at), parseDbTime(row?.fetched_at)].filter(Number.isFinite)
  if (syncOrFetch.length) return Math.min(...syncOrFetch)
  return parseDbTime(row?.updated_at)
}

export function canMergeEpisodes(a, b) {
  const ea = Number(a?.ep_count ?? a?.episode_count ?? 0)
  const eb = Number(b?.ep_count ?? b?.episode_count ?? 0)
  return ea === eb || ea === 0 || eb === 0
}

export function pickPrimary(rows) {
  return [...rows].sort((a, b) => {
    const ea = Number(a.ep_count ?? a.episode_count ?? 0)
    const eb = Number(b.ep_count ?? b.episode_count ?? 0)
    // 一方 0 集时取有集的那条；否则取入库更早；再同则 id 升序
    if ((ea === 0) !== (eb === 0)) return ea === 0 ? 1 : -1
    const ta = ingestTime(a)
    const tb = ingestTime(b)
    if (ta !== tb) return ta - tb
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0
  })[0] || null
}

// 同一 merge_key 下按第④条分组：
// - 非 0 集按实际集数分桶，每桶内部可合并；
// - 0 集可并入任意非 0 桶（若多个非 0 桶，固定并入入库最早的主条目所在桶，保证确定性；现实数据中 0 集与多非 0 桶混合的组数为 0）。
function planGroupsForKey(list) {
  if (list.length < 2) return []
  const nonZeroBuckets = new Map()
  const zeroRows = []
  for (const row of list) {
    const ep = Number(row.ep_count ?? 0)
    if (ep === 0) zeroRows.push(row)
    else {
      if (!nonZeroBuckets.has(ep)) nonZeroBuckets.set(ep, [])
      nonZeroBuckets.get(ep).push(row)
    }
  }
  const groups = []
  let absorbTarget = null
  if (nonZeroBuckets.size) {
    const firstNonZero = [...nonZeroBuckets.values()].flat().sort((a, b) => {
      const ta = ingestTime(a)
      const tb = ingestTime(b)
      if (ta !== tb) return ta - tb
      return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0
    })[0]
    absorbTarget = nonZeroBuckets.get(Number(firstNonZero.ep_count ?? 0))
  }
  if (zeroRows.length && absorbTarget) absorbTarget.push(...zeroRows)
  for (const rows of nonZeroBuckets.values()) {
    if (rows.length >= 2) groups.push(rows)
  }
  if (!absorbTarget && zeroRows.length >= 2) groups.push(zeroRows)
  return groups.filter((rows) => rows.length >= 2).map((rows) => {
    const primary = pickPrimary(rows)
    return { primary, secondaries: rows.filter((row) => row.id !== primary.id) }
  })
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
    if (!usedCleaned.has(cleanLabel(candidate))) {
      usedCleaned.add(cleanLabel(candidate))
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

// 合并一组：副条目行全部保留，只复制进度与弹幕、追加线路到 merged_sources、写 show_merges 隐藏映射。
export async function mergeShowGroup(env, { primaryId, secondaryIds = [], now = new Date().toISOString() }) {
  const primary = await dbFirst(env, 'SELECT id FROM shows WHERE id=?', primaryId)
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
    const already = await dbFirst(env, 'SELECT primary_id FROM show_merges WHERE old_id=?', secondaryId)
    if (already?.primary_id) {
      // 一次性判定：已合并的副条目保持原映射，不重复合并也不改指新主条目
      skipped++
      continue
    }
    const secondary = await dbFirst(env, 'SELECT id,content_kind FROM shows WHERE id=?', secondaryId)
    if (!secondary) { skipped++; continue }

    // ① 线路追加到 merged_sources（副条目 sources 原表行不动）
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

    // ② 进度「复制」（不搬不删）：副条目 progress/user_progress 行保留，主条目同名冲突取 updated 较新者
    for (const row of await dbAll(env, 'SELECT * FROM progress WHERE show_id=?', secondaryId)) {
      await dbRun(env,
        `INSERT INTO progress(device,show_id,idx,position,duration,updated) VALUES(?,?,?,?,?,?)
         ON CONFLICT(device,show_id) DO UPDATE SET idx=excluded.idx, position=excluded.position, duration=excluded.duration, updated=excluded.updated
         WHERE excluded.updated > progress.updated`,
        row.device, primaryId, row.idx, row.position, row.duration ?? null, row.updated)
    }
    for (const row of await dbAll(env, 'SELECT * FROM user_progress WHERE show_id=?', secondaryId)) {
      await dbRun(env,
        `INSERT INTO user_progress(user_id,show_id,idx,position,duration,updated_at) VALUES(?,?,?,?,?,?)
         ON CONFLICT(user_id,show_id) DO UPDATE SET idx=excluded.idx, position=excluded.position, duration=excluded.duration, updated_at=excluded.updated_at
         WHERE excluded.updated_at > user_progress.updated_at`,
        row.user_id, primaryId, row.idx, row.position, row.duration ?? null, row.updated_at)
    }

    // ③ 弹幕「复制」（副条目弹幕原行保留；幂等防重复插入）
    await dbRun(env,
      `INSERT INTO danmaku(show_id,ep_idx,t,text,color,device,created_at)
       SELECT ?, d.ep_idx, d.t, d.text, d.color, d.device, d.created_at FROM danmaku d WHERE d.show_id=?
       AND NOT EXISTS (
         SELECT 1 FROM danmaku p WHERE p.show_id=? AND p.ep_idx=d.ep_idx AND p.t=d.t AND p.text=d.text
         AND COALESCE(p.device,'')=COALESCE(d.device,'') AND COALESCE(p.created_at,'')=COALESCE(d.created_at,'')
       )`,
      primaryId, secondaryId, primaryId)

    // ④ 写隐藏映射（主条目的 stats 计数刻意不动，副条目行还在表里）
    await dbRun(env,
      `INSERT INTO show_merges(old_id,primary_id,merged_at,content_kind) VALUES(?,?,?,?)
       ON CONFLICT(old_id) DO UPDATE SET primary_id=excluded.primary_id, content_kind=excluded.content_kind`,
      secondaryId, primaryId, now, String(secondary.content_kind ?? ''))
    merged++
  }

  if (merged > 0) {
    invalidateHiddenCountCache()
    await dbRun(env, "INSERT INTO meta(key,value,updated_at) VALUES('catalog_cache_epoch',?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", String(Date.now())).catch(() => {})
  }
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

// 一次读出全部旧 id -> 主条目 id 映射（用于列表/周榜/首页过滤或替换 id，避免逐行查 show_merges）。
export async function loadShowMergeMap(env) {
  try {
    const rows = await dbAll(env, 'SELECT old_id, primary_id FROM show_merges')
    return new Map(rows.map((row) => [String(row.old_id), String(row.primary_id)]))
  } catch {
    return new Map()
  }
}

// 从 stats 表读到的 show 计数中扣除指定分类下已隐藏副条目数（不修改 stats 表本身）。
// 内存缓存 30s；mergeShowGroup 每次写入 show_merges 后立即调用 invalidateHiddenCountCache() 失效。
const hiddenCountCache = new Map()
const HIDDEN_COUNT_TTL_MS = 30_000

export function invalidateHiddenCountCache() {
  hiddenCountCache.clear()
}

export async function hiddenSecondaryCount(env, kinds = null) {
  const cacheKey = kinds && kinds.length ? [...kinds].sort().join(',') : '*'
  const now = Date.now()
  const hit = hiddenCountCache.get(cacheKey)
  if (hit && now - hit.at < HIDDEN_COUNT_TTL_MS) return hit.value
  try {
    // 只查 show_merges 小表的 (content_kind, old_id) 覆盖索引，绝不 JOIN/扫描 shows 分类行；
    // 不用 SQL COUNT(*)，避免触发「纯分类列表不得跑 COUNT」约束。读出几十行在内存计数。
    let rows
    if (kinds && kinds.length) {
      try {
        rows = await dbAll(env, `SELECT old_id FROM show_merges WHERE content_kind IN (${kinds.map(() => '?').join(',')})`, ...kinds)
      } catch {
        // 未跑 3c 迁移补列时的兜底（旧 3b 列结构）
        rows = await dbAll(env, `SELECT m.old_id FROM show_merges m JOIN shows s ON s.id=m.old_id WHERE s.content_kind IN (${kinds.map(() => '?').join(',')})`, ...kinds)
      }
    } else {
      rows = await dbAll(env, 'SELECT old_id FROM show_merges')
    }
    hiddenCountCache.set(cacheKey, { at: now, value: rows.length })
    return rows.length
  } catch {
    return 0
  }
}

export async function readVisibleKindTotal(env, kinds, readKindTotal) {
  const base = await readKindTotal(env, kinds)
  if (base === null) return null
  return Math.max(0, base - await hiddenSecondaryCount(env, kinds))
}

// 全部按主键 id 范围分批（WHERE id > lastId），禁止 OFFSET。
export async function backfillShowKeys(env, { pageSize = 200, onProgress = null } = {}) {
  let lastId = ''
  let updated = 0
  let scanned = 0
  for (;;) {
    const rows = await dbAll(env,
      'SELECT id,title,year,content_kind,pinyin_full,pinyin_initials,merge_key,title_compact FROM shows WHERE id > ? ORDER BY id LIMIT ?',
      lastId, pageSize)
    if (!rows.length) break
    for (const row of rows) {
      scanned++
      const keys = showKeys(row)
      if (keys.pinyin_full !== String(row.pinyin_full || '') || keys.pinyin_initials !== String(row.pinyin_initials || '')
          || keys.merge_key !== String(row.merge_key || '') || keys.title_compact !== String(row.title_compact || '')) {
        await dbRun(env, 'UPDATE shows SET pinyin_full=?, pinyin_initials=?, merge_key=?, title_compact=? WHERE id=?',
          keys.pinyin_full, keys.pinyin_initials, keys.merge_key, keys.title_compact, row.id)
        updated++
      }
    }
    lastId = rows[rows.length - 1].id
    if (onProgress) onProgress({ scanned, updated })
  }
  return { scanned, updated }
}

// 补 show_merges.content_kind（已有行回填），同样按主键 old_id 分批。
export async function backfillMergeKinds(env, { pageSize = 200 } = {}) {
  let lastId = ''
  let updated = 0
  let scanned = 0
  for (;;) {
    const rows = await dbAll(env,
      `SELECT m.old_id, m.content_kind, s.content_kind AS kind
       FROM show_merges m LEFT JOIN shows s ON s.id=m.old_id WHERE m.old_id > ? ORDER BY m.old_id LIMIT ?`,
      lastId, pageSize)
    if (!rows.length) break
    for (const row of rows) {
      scanned++
      const want = String(row.kind ?? '')
      if (String(row.content_kind ?? '') !== want) {
        await dbRun(env, 'UPDATE show_merges SET content_kind=? WHERE old_id=?', want, row.old_id)
        updated++
      }
    }
    lastId = rows[rows.length - 1].old_id
  }
  return { scanned, updated }
}

// 外部内容 FTS 表 shows_aux 全量重建（幂等）：'rebuild' 由 SQLite FTS5 内部实现从 content 表重建索引。
export async function rebuildShowsAux(env) {
  await dbRun(env, "INSERT INTO shows_aux(shows_aux) VALUES('rebuild')")
  return { rebuilt: true }
}

const PEER_SELECT = `SELECT s.id,s.title,s.year,s.content_kind,s.synced_at,s.fetched_at,s.updated_at,s.merge_key,
  (SELECT COUNT(*) FROM episodes e WHERE e.show_id=s.id) AS ep_count
  FROM shows s`

export async function mergeAllDuplicates(env, { dryRun = false } = {}) {
  // 只从未被合并过的副条目里挑（主条目可参与新组合并，但已合并副条目绝不再动）。
  const rows = await dbAll(env, `${PEER_SELECT} WHERE s.merge_key<>'' AND s.id NOT IN (SELECT old_id FROM show_merges) ORDER BY s.merge_key, s.id`)
  const byKey = new Map()
  for (const row of rows) {
    if (!byKey.has(row.merge_key)) byKey.set(row.merge_key, [])
    byKey.get(row.merge_key).push(row)
  }
  const plan = []
  for (const [key, list] of byKey) {
    for (const group of planGroupsForKey(list)) {
      plan.push({ merge_key: key, primary: group.primary, secondaries: group.secondaries })
    }
  }
  plan.sort((a, b) => String(a.merge_key).localeCompare(String(b.merge_key)) || String(a.primary.id).localeCompare(String(b.primary.id)))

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

// 新入库/更新后：只合并「未合并过且与新条目本身满足第④条」的条目；主条目与副条目仍须彼此满足第④条。
export async function mergeShowAfterIngest(env, showId) {
  const mapped = await resolveShowId(env, showId)
  if (mapped !== String(showId)) return mapped // 已合并过的副条目不再处理
  const row = await dbFirst(env, 'SELECT id,title,year,content_kind,synced_at,fetched_at,updated_at FROM shows WHERE id=?', showId)
  if (!row) return String(showId)
  const keys = showKeys(row)
  await dbRun(env, 'UPDATE shows SET pinyin_full=?, pinyin_initials=?, merge_key=? WHERE id=?',
    keys.pinyin_full, keys.pinyin_initials, keys.merge_key, row.id).catch(() => {})
  if (!keys.merge_key) return String(showId)
  const peers = await dbAll(env, `${PEER_SELECT} WHERE s.merge_key=? AND s.id NOT IN (SELECT old_id FROM show_merges) ORDER BY s.id`, keys.merge_key).catch(() => [])
  const selfWithEp = await dbFirst(env, `SELECT s.id,(SELECT COUNT(*) FROM episodes e WHERE e.show_id=s.id) AS ep_count FROM shows s WHERE s.id=?`, showId)
  row.ep_count = Number(selfWithEp?.ep_count || 0)
  if (peers.length < 2) return String(showId)
  // 只把与当前条目满足第④条的候选拿进来，再确保组内与主条目都满足第④条
  const candidates = peers.filter((peer) => String(peer.id) === String(showId) || canMergeEpisodes(row, peer))
  if (candidates.length < 2) return String(showId)
  const primary = pickPrimary(candidates)
  if (!primary) return String(showId)
  const secondaries = candidates.filter((p) => p.id !== primary.id && canMergeEpisodes(primary, p)).map((p) => p.id)
  if (secondaries.length) await mergeShowGroup(env, { primaryId: primary.id, secondaryIds: secondaries })
  return String(primary.id)
}

export async function findMergedLine(env, showId, epIdx, provider, label) {
  return await dbFirst(env,
    `SELECT * FROM merged_sources WHERE show_id=? AND ep_idx=? AND provider=? AND label=? LIMIT 1`,
    String(showId), Number(epIdx), String(provider || ''), String(label || ''))
}
