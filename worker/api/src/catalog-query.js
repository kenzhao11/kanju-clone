// 列表/搜索 D1 读取优化：stats 缓存计数、按 content_kind 拆查热度索引再归并、FTS5 trigram + LIKE 回退。
// 保持返回字段、非搜索 total 和排序口径与原接口一致。

const dbAll = async (env, sql, ...args) => {
  const r = await env.DB.prepare(sql).bind(...args).all()
  return r.results || []
}

// 与 SQLite ORDER BY heat_value DESC, updated_ts DESC, id ASC 完全一致的全序：
// SQLite DESC 默认 NULL 排在所有非 NULL 值之后（包括 0 和负数），不能用 0 或 '' 顶替 NULL 参与比较。
export function heatRowCompare(a, b) {
  const haNull = a?.heat_value === null || a?.heat_value === undefined
  const hbNull = b?.heat_value === null || b?.heat_value === undefined
  if (haNull !== hbNull) return haNull ? 1 : -1
  if (!haNull) {
    const diff = Number(b.heat_value) - Number(a.heat_value)
    if (diff !== 0 && !Number.isNaN(diff)) return diff
  }
  const taNull = a?.updated_ts === null || a?.updated_ts === undefined
  const tbNull = b?.updated_ts === null || b?.updated_ts === undefined
  if (taNull !== tbNull) return taNull ? 1 : -1
  if (!taNull) {
    const ta = String(a.updated_ts)
    const tb = String(b.updated_ts)
    if (ta !== tb) return ta < tb ? 1 : -1
  }
  const ia = String(a?.id ?? '')
  const ib = String(b?.id ?? '')
  return ia < ib ? -1 : ia > ib ? 1 : 0
}

// 输入规范化：全半角统一、转小写、去掉所有空白（全拼/首字母搜索忽略大小写与空格）。
export function normalizeQueryText(q) {
  return String(q || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

// trigram 分词要求至少有连续 >=3 个字母/数字字符才能走 FTS 索引；
// 不满足（单字、两字中文名等）回退 LIKE。FTS 只用来筛候选超集，最终仍套原 LIKE 条件保证结果完全一致。
// pinyin=true 时额外支持：片名包含（忽略空格/大小写）、首字母包含、全拼前缀。
// directSql 供调用方做「片名直中在前、拼音/其他命中在后」的排序前缀。
export function searchFilter(q, columns, { pinyin = false } = {}) {
  const keyword = String(q || '').trim()
  if (!keyword) return null
  const like = `%${keyword}%`
  const likeSql = '(' + columns.map((c) => `${c} LIKE ?`).join(' OR ') + ')'
  const args = columns.map(() => like)
  const runs = keyword.match(/[\p{L}\p{N}]+/gu) || []
  let token = ''
  for (const run of runs) {
    const len = [...run].length
    if (len >= 3 && len > [...token].length) token = run
  }
  let baseSql = likeSql
  let baseArgs = args
  let usedFts = false
  if (token) {
    if ([...token].length > 60) token = [...token].slice(0, 60).join('')
    const phrase = '"' + token.replace(/"/g, '""') + '"'
    // 注意：外层查询 FROM shows（不加别名），shows.rowid 指向 shows 主表行
    baseSql = `shows.rowid IN (SELECT rowid FROM shows_fts WHERE shows_fts MATCH ?) AND ${likeSql}`
    baseArgs = [phrase, ...args]
    usedFts = true
  }
  const norm = normalizeQueryText(keyword)
  const directSql = `REPLACE(REPLACE(REPLACE(title,' ',''),char(12288),''),char(9),'') LIKE ?`
  const directArgs = [`%${norm}%`]
  // 三组排序：① 片名包含 ② 首字母或全拼完全等于 ③ 其它命中（一部命中多组归最前组）
  const groupRankSql = `CASE WHEN ${directSql} THEN 0 WHEN (pinyin_initials = ? OR pinyin_full = ?) THEN 1 ELSE 2 END`
  const groupRankArgs = [...directArgs, norm, norm]
  if (!pinyin) return { sql: baseSql, args: baseArgs, usedFts, directSql, directArgs, groupRankSql, groupRankArgs }
  const pinyinSql = /^[a-z0-9]+$/.test(norm) ? '(pinyin_initials LIKE ? OR pinyin_full LIKE ?)' : ''
  const pinyinArgs = pinyinSql ? [`%${norm}%`, `${norm}%`] : []
  const directPartSql = `(${directSql}${pinyinSql ? ` OR ${pinyinSql}` : ''})`
  const directPartArgs = [...directArgs, ...pinyinArgs]
  // 3c 省读取：baseSql（演员/类型/简介/原标题 LIKE 或 FTS）保持原样直接匹配；
  // directSql / pinyinSql 分支外面套一层 shows_aux（外部内容 FTS5 trigram）候选超集预筛。
  // title_compact 是去掉空白的小写片名（严格超集于 directSql），pinyin_* 精确包含于自身，
  // 因此 (directSql OR pinyinSql) AND rowid IN (aux MATCH token) 与原 (directSql OR pinyinSql) 逻辑恒等，
  // 同时让 SQLite 只按候选 rowid 回表，不再因 OR 退化成全表扫 shows。
  const auxRuns = norm.match(/[\p{L}\p{N}]+/gu) || []
  let auxToken = ''
  for (const run of auxRuns) {
    if ([...run].length > [...auxToken].length) auxToken = run
  }
  if ([...auxToken].length >= 3) {
    if ([...auxToken].length > 60) auxToken = [...auxToken].slice(0, 60).join('')
    const auxPhrase = '"' + auxToken.replace(/"/g, '""') + '"'
    return {
      sql: `((${baseSql}) OR (${directPartSql} AND shows.rowid IN (SELECT rowid FROM shows_aux WHERE shows_aux MATCH ?)))`,
      args: [...baseArgs, ...directPartArgs, auxPhrase],
      usedFts,
      directSql,
      directArgs,
      groupRankSql,
      groupRankArgs,
    }
  }
  return {
    sql: `((${baseSql}) OR ${directPartSql})`,
    args: [...baseArgs, ...directPartArgs],
    usedFts,
    directSql,
    directArgs,
    groupRankSql,
    groupRankArgs,
  }
}

// 从 stats 表读总数或若干 content_kind 计数；stats 不可用（如未迁移）返回 null，调用方回退 COUNT(*)。
export async function readKindTotal(env, kinds = null) {
  try {
    if (!kinds || !kinds.length) {
      const rows = await dbAll(env, "SELECT value FROM stats WHERE key='shows'")
      if (!rows.length) return null
      return Number(rows[0].value) || 0
    }
    const keys = kinds.map((k) => `kind:${k}`)
    const rows = await dbAll(env, `SELECT key, value FROM stats WHERE key IN (${keys.map(() => '?').join(',')})`, ...keys)
    if (!rows.length) return null
    let sum = 0
    for (const row of rows) sum += Number(row.value) || 0
    return sum
  } catch {
    return null
  }
}

let contentKindsMemo = { kinds: null, at: 0 }

// 返回库内出现过的全部 content_kind（含 null 项表示 IS NULL），供全站热度列表按类型拆查。
export async function listContentKinds(env) {
  const now = Date.now()
  if (contentKindsMemo.kinds && now - contentKindsMemo.at < 60_000) return contentKindsMemo.kinds
  try {
    const rows = await dbAll(env, "SELECT key FROM stats WHERE key LIKE 'kind:%'")
    const kinds = rows.map((r) => (String(r.key) === 'kind:' ? null : String(r.key).slice(5))).sort()
    contentKindsMemo = { kinds, at: now }
    return kinds
  } catch {
    return null
  }
}

export function resetCatalogQueryMemo() {
  contentKindsMemo = { kinds: null, at: 0 }
}

async function runKindHeat(env, select, kind, hasKind, extraWhere, extraArgs, orderBy, cap) {
  const conds = []
  const args = []
  if (hasKind) {
    if (kind === null) conds.push('content_kind IS NULL')
    else { conds.push('content_kind = ?'); args.push(kind) }
  }
  if (extraWhere) { conds.push(extraWhere); args.push(...extraArgs) }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const rows = await env.DB.prepare(`SELECT ${select} FROM shows ${where} ORDER BY ${orderBy} LIMIT ? OFFSET 0`)
    .bind(...args, cap).all()
  return rows.results || []
}

// 热度排序列表：按单个 content_kind 走 (content_kind, heat_value DESC, updated_ts DESC) 索引顺序扫描，
// 避免 IN (...) 触发全量临时 B 树排序，再在 Worker 内做 k 路归并。
// 每类 SQL 与 JS 归并统一使用完整全序 heat_value DESC, updated_ts DESC, id ASC（含 id tie-break）：
// 若 SQL 少排 id 而 JS 多排 id，同热度同时间的大分组被单类 LIMIT 截断后各页候选集不同，会造成跨页重复/漏片。
// 返回行必须包含 id、heat_value、updated_ts 供归并比较。
export async function queryHeatRows(env, { select, kinds = null, extraWhere = '', extraArgs = [], offset = 0, limit }) {
  const orderBy = 'heat_value DESC, updated_ts DESC, id ASC'
  const cap = Math.max(0, offset + limit)
  if (cap <= 0) return []
  let kindList
  if (Array.isArray(kinds) && kinds.length) {
    kindList = kinds
  } else if (kinds === null) {
    // 未限定分类：优先取 stats 里所有分类逐个查；取不到时退回单条 SQL
    kindList = await listContentKinds(env)
    if (!kindList || !kindList.length) {
      const cond = extraWhere ? `WHERE ${extraWhere}` : ''
      const r = await env.DB.prepare(`SELECT ${select} FROM shows ${cond} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
        .bind(...extraArgs, limit, offset).all()
      return r.results || []
    }
  } else {
    kindList = [null]
  }
  if (kindList.length === 1) {
    return runKindHeat(env, select, kindList[0], true, extraWhere, extraArgs, orderBy, cap)
      .then((rows) => rows.slice(offset, offset + limit))
  }
  const batches = await Promise.all(kindList.map((kind) =>
    runKindHeat(env, select, kind, true, extraWhere, extraArgs, orderBy, cap).catch(() => [])
  ))
  const all = []
  for (const batch of batches) all.push(...batch)
  all.sort(heatRowCompare)
  return all.slice(offset, offset + limit)
}
