#!/usr/bin/env node
// 第三轮服务端数据迁移（v18 + 3b + 3c），所有数据读取分页一律按主键范围（WHERE id/primaryKey > 上一批最后值），一律用主键范围分批。
//   1) 幂等加列/建表/建索引（shows.pinyin_full/pinyin_initials/merge_key/title_compact、show_merges(+content_kind)、
//      merged_sources、play_format_cache、外部内容 FTS shows_aux 及其触发器）
//   2) 主键分批回填拼音/title_compact/merge_key 与已有 show_merges.content_kind
//   3) 按规则合并重复条目（副条目隐藏不删除，写 show_merges 隐藏映射）
//
// 用法：
//   node scripts/round3-migrate.mjs --db <D1_DATABASE_ID> [--dry-run] [--report <json>]
//   node scripts/round3-migrate.mjs --sqlite <local.sqlite> [--dry-run] [--report <json>]
//   node scripts/round3-migrate.mjs --d1-bridge http://127.0.0.1:<port> --d1-binding DB   # 本地 wrangler dev --local 桥接，测 meta 行数
// 凭据只从环境变量 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID 读取，不写日志、不落盘。
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { backfillShowKeys, backfillMergeKinds, mergeAllDuplicates } from '../worker/api/src/show-merge.js'

export { backfillShowKeys, backfillMergeKinds }

function parseArgs(argv) {
  const args = { dryRun: false, report: '', db: '', sqlite: '', d1Bridge: '', d1Binding: 'DB' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') args.dryRun = true
    else if (a === '--db') args.db = argv[++i] || ''
    else if (a === '--sqlite') args.sqlite = argv[++i] || ''
    else if (a === '--d1-bridge') args.d1Bridge = argv[++i] || ''
    else if (a === '--d1-binding') args.d1Binding = argv[++i] || 'DB'
    else if (a === '--report') args.report = argv[++i] || ''
  }
  return args
}

function sqliteEnv(file) {
  const db = new DatabaseSync(file)
  return {
    close: () => db.close(),
    metrics: { queries: 0, rows_read: 0, rows_written: 0 },
    env: {
      DB: {
        prepare(sql) {
          let args = []
          return {
            bind(...a) { args = a; return this },
            first: async () => db.prepare(sql).get(...args) ?? null,
            all: async () => ({ results: db.prepare(sql).all(...args) }),
            run: async () => {
              const r = db.prepare(sql).run(...args)
              return { meta: { changes: Number(r.changes) || 0 } }
            },
          }
        },
      },
    },
  }
}

// 连接本地 wrangler dev --local 的 D1 桥接 Worker：每次 SQL 读返回的 meta.rows_read / meta.rows_written 精确累加。
function d1BridgeEnv(url, binding = 'DB') {
  const metrics = { queries: 0, rows_read: 0, rows_written: 0 }
  async function post(body) {
    metrics.queries++
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ binding, ...body }),
    })
    const data = await res.json()
    if (!res.ok || data?.success === false || data?.error) {
      throw new Error(`D1 bridge error: ${JSON.stringify(data).slice(0, 300)}`)
    }
    const m = data.meta || {}
    metrics.rows_read += Number(m.rows_read || 0)
    metrics.rows_written += Number(m.rows_written || 0)
    return data
  }
  return {
    close: () => {},
    metrics,
    env: {
      DB: {
        prepare(sql) {
          let args = []
          return {
            bind(...a) { args = a; return this },
            first: async () => (await post({ sql, args, mode: 'all' })).results?.[0] ?? null,
            all: async () => { const d = await post({ sql, args, mode: 'all' }); return { results: d.results || [], meta: d.meta } },
            run: async () => { const d = await post({ sql, args, mode: 'run' }); return { meta: d.meta || {} } },
          }
        },
        async batch(stmts) {
          const out = []
          for (const s of stmts) out.push((await post({ sql: s.sql, args: s.args || [], mode: 'run' })).meta || {})
          return out
        },
      },
    },
  }
}

function d1HttpEnv(dbId) {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID
  const token = process.env.CLOUDFLARE_API_TOKEN
  if (!account || !token) throw new Error('缺少 CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN 环境变量')
  const metrics = { queries: 0, rows_read: 0, rows_written: 0 }
  async function query(sql, params = []) {
    const url = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${dbId}/query`
    let lastError
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ sql, params }),
        })
        const data = await res.json()
        if (!res.ok || !data.success) throw new Error(`D1 API error: ${JSON.stringify(data.errors || data).slice(0, 400)}`)
        const r = data.result?.[0] || {}
        metrics.queries++
        metrics.rows_read += Number(r.meta?.rows_read || 0)
        metrics.rows_written += Number(r.meta?.rows_written || 0)
        return r
      } catch (error) {
        lastError = error
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)))
      }
    }
    throw lastError
  }
  return {
    close: () => {},
    metrics,
    env: {
      DB: {
        prepare(sql) {
          let args = []
          return {
            bind(...a) { args = a; return this },
            first: async () => (await query(sql, args)).results?.[0] ?? null,
            all: async () => { const r = await query(sql, args); return { results: r.results || [], meta: r.meta } },
            run: async () => {
              const r = await query(sql, args)
              return { meta: { changes: Number(r.meta?.changes ?? r.changes ?? 0) || 0, rows_read: r.meta?.rows_read, rows_written: r.meta?.rows_written } }
            },
          }
        },
        async batch(stmts) {
          const out = []
          for (const s of stmts) {
            out.push(await query(s.sql, s.args || []))
          }
          return out.map((r) => ({ meta: { changes: Number(r.meta?.changes || 0) || 0 } }))
        },
      },
    },
  }
}

const V18_DDL = [
  "CREATE TABLE IF NOT EXISTS show_merges (old_id TEXT PRIMARY KEY, primary_id TEXT NOT NULL, merged_at TEXT NOT NULL DEFAULT '')",
  'CREATE INDEX IF NOT EXISTS idx_show_merges_primary ON show_merges(primary_id)',
  `CREATE TABLE IF NOT EXISTS merged_sources (
    show_id TEXT NOT NULL, ep_idx INTEGER NOT NULL, provider TEXT NOT NULL, label TEXT NOT NULL,
    origin_show_id TEXT NOT NULL DEFAULT '', origin_label TEXT NOT NULL DEFAULT '',
    url TEXT, kind TEXT, fingerprint TEXT, segments INTEGER, duration REAL, quality INTEGER,
    status TEXT, checked_at TEXT, PRIMARY KEY (show_id, ep_idx, provider, label))`,
  'CREATE INDEX IF NOT EXISTS idx_merged_sources_show ON merged_sources(show_id, ep_idx)',
  `CREATE TABLE IF NOT EXISTS play_format_cache (
    show_id TEXT NOT NULL, ep_idx INTEGER NOT NULL, line_key TEXT NOT NULL, ext TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (show_id, ep_idx, line_key))`,
  'CREATE INDEX IF NOT EXISTS idx_shows_merge_key ON shows(merge_key)',
]

const NEW_COLUMNS = [
  ['pinyin_full', "ALTER TABLE shows ADD COLUMN pinyin_full TEXT NOT NULL DEFAULT ''"],
  ['pinyin_initials', "ALTER TABLE shows ADD COLUMN pinyin_initials TEXT NOT NULL DEFAULT ''"],
  ['merge_key', "ALTER TABLE shows ADD COLUMN merge_key TEXT NOT NULL DEFAULT ''"],
  ['title_compact', "ALTER TABLE shows ADD COLUMN title_compact TEXT NOT NULL DEFAULT ''"],
]

const MERGES_NEW_COLUMNS = [
  ['content_kind', "ALTER TABLE show_merges ADD COLUMN content_kind TEXT NOT NULL DEFAULT ''"],
]

const IDX_KIND = 'CREATE INDEX IF NOT EXISTS idx_show_merges_kind ON show_merges(content_kind, old_id)'

const AUX_TABLE_DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS shows_aux USING fts5(
    title_compact, pinyin_full, pinyin_initials,
    content='shows', content_rowid='rowid', tokenize='trigram case_sensitive 0')`

const AUX_TRIGGER_DDL = [
  `CREATE TRIGGER IF NOT EXISTS trg_shows_aux_ai AFTER INSERT ON shows BEGIN
    INSERT INTO shows_aux(rowid, title_compact, pinyin_full, pinyin_initials)
    VALUES (new.rowid, lower(replace(replace(replace(replace(replace(new.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(new.pinyin_full,''), COALESCE(new.pinyin_initials,''));
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_shows_aux_au AFTER UPDATE ON shows
  WHEN old.title_compact IS NOT new.title_compact OR old.pinyin_full IS NOT new.pinyin_full OR old.pinyin_initials IS NOT new.pinyin_initials BEGIN
    INSERT INTO shows_aux(shows_aux, rowid, title_compact, pinyin_full, pinyin_initials)
    VALUES('delete', old.rowid, lower(replace(replace(replace(replace(replace(old.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(old.pinyin_full,''), COALESCE(old.pinyin_initials,''));
    INSERT INTO shows_aux(rowid, title_compact, pinyin_full, pinyin_initials)
    VALUES (new.rowid, lower(replace(replace(replace(replace(replace(new.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(new.pinyin_full,''), COALESCE(new.pinyin_initials,''));
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_shows_aux_ad AFTER DELETE ON shows BEGIN
    INSERT INTO shows_aux(shows_aux, rowid, title_compact, pinyin_full, pinyin_initials)
    VALUES('delete', old.rowid, lower(replace(replace(replace(replace(replace(old.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(old.pinyin_full,''), COALESCE(old.pinyin_initials,''));
  END`,
]

// 幂等 schema 迁移；导出供单测在内存库直接调用。
// 顺序：先建 show_merges 等基础表 -> 幂等加列 -> 建索引与 shows_aux 触发器。
// shows_aux 触发器在列回填前建好，backfillShowKeys 更新 title_compact/pinyin 时会自动把全部 5905 行写入 shows_aux，
// 无需额外再做一次全量 FTS 重建。
export async function ensureSchema(env) {
  const added = []
  await env.DB.prepare(V18_DDL[0]).run()
  const info = await env.DB.prepare("PRAGMA table_info('shows')").all()
  const existing = new Set((info.results || []).map((row) => String(row.name)))
  for (const [name, sql] of NEW_COLUMNS) {
    if (!existing.has(name)) {
      await env.DB.prepare(sql).run()
      added.push(name)
    }
  }
  const minfo = await env.DB.prepare("PRAGMA table_info('show_merges')").all()
  const mexisting = new Set((minfo.results || []).map((row) => String(row.name)))
  for (const [name, sql] of MERGES_NEW_COLUMNS) {
    if (!mexisting.has(name)) {
      await env.DB.prepare(sql).run()
      added.push(`show_merges.${name}`)
    }
  }
  for (const sql of V18_DDL.slice(1)) await env.DB.prepare(sql).run()
  await env.DB.prepare(IDX_KIND).run()
  return { addedColumns: added }
}

// 在列回填完成后调用：先建表 -> 索引为空则整表 'rebuild'（所有 rowid 都进索引）-> 再挂触发器。
// 这样后续 UPDATE/DELETE 触发器里的 'delete' 命令操作的 rowid 一定已在索引里，避免 FTS5 external-content 报 malformed。
export async function ensureShowsAux(env) {
  await env.DB.prepare(AUX_TABLE_DDL).run()
  // 注意：外部内容 FTS 表 SELECT rowid FROM shows_aux 读的是内容表 shows，不能用来判空；必须查索引专用 docsize 表
  const first = await env.DB.prepare('SELECT id FROM shows_aux_docsize LIMIT 1').first().catch(() => null)
  if (!first) {
    await env.DB.prepare("INSERT INTO shows_aux(shows_aux) VALUES('rebuild')").run()
  }
  // 旧写法（b6f05c2 的 AFTER UPDATE OF ...）先删掉再按新写法建；没有就直接建。可重复执行。
  const oldAu = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_shows_aux_au'").first().catch(() => null)
  if (oldAu && /UPDATE\s+OF/i.test(String(oldAu.sql || ''))) await env.DB.prepare('DROP TRIGGER IF EXISTS trg_shows_aux_au').run()
  for (const sql of AUX_TRIGGER_DDL) await env.DB.prepare(sql).run()
  return { created: true }
}

function summarizeGroup(group) {
  return {
    merge_key: group.merge_key,
    primary: {
      id: group.primary.id,
      title: group.primary.title,
      year: group.primary.year,
      content_kind: group.primary.content_kind,
      episode_count: Number(group.primary.ep_count) || 0,
      fetched_at: group.primary.fetched_at || group.primary.synced_at || '',
    },
    secondaries: group.secondaries.map((row) => ({
      id: row.id,
      title: row.title,
      year: row.year,
      content_kind: row.content_kind,
      episode_count: Number(row.ep_count) || 0,
      fetched_at: row.fetched_at || row.synced_at || '',
    })),
  }
}

// 供测试或脚本共用的完整迁移入口（按顺序跑加列/回填/建 FTS 与触发器/合并），返回统计。
export async function runMigrationEnv(env, { dryRun = false, pageSize = 200 } = {}) {
  const schema = await ensureSchema(env)
  const backfill = await backfillShowKeys(env, { pageSize })
  await ensureShowsAux(env)
  const mergeKindBackfill = await backfillMergeKinds(env, { pageSize })
  const mergeResult = await mergeAllDuplicates(env, { dryRun })
  return { schema, backfill, mergeKindBackfill, mergeResult }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.db && !args.sqlite && !args.d1Bridge) {
    console.error('用法: node scripts/round3-migrate.mjs --db <D1_DATABASE_ID> | --sqlite <file> | --d1-bridge <url> [--d1-binding <name>] [--dry-run] [--report <json>]')
    process.exit(1)
  }
  const target = args.sqlite ? sqliteEnv(args.sqlite) : args.d1Bridge ? d1BridgeEnv(args.d1Bridge, args.d1Binding) : d1HttpEnv(args.db)
  const env = target.env
  try {
    const schemaResult = await ensureSchema(env)
    const backfill = await backfillShowKeys(env)
    await ensureShowsAux(env)
    const mergeKindBackfill = await backfillMergeKinds(env)
    const mergeResult = await mergeAllDuplicates(env, { dryRun: args.dryRun })
    const groups = mergeResult.groups.map(summarizeGroup)
    const summary = {
      generatedAt: new Date().toISOString(),
      target: args.sqlite ? `sqlite:${args.sqlite}` : args.d1Bridge ? `d1-bridge:${args.d1Bridge}` : `d1:${args.db}`,
      dryRun: args.dryRun,
      schema: schemaResult,
      backfill,
      mergeKindBackfill,
      mergeGroups: groups.length,
      mergedGroups: mergeResult.mergedGroups,
      mergedShows: mergeResult.mergedShows,
      d1Metrics: target.metrics || null,
      groups,
    }
    if (args.report) writeFileSync(args.report, JSON.stringify(summary, null, 2), 'utf8')
    console.log(JSON.stringify({
      target: summary.target,
      dryRun: summary.dryRun,
      addedColumns: schemaResult.addedColumns,
      backfill,
      mergeKindBackfill,
      mergeGroups: summary.mergeGroups,
      mergedGroups: summary.mergedGroups,
      mergedShows: summary.mergedShows,
      d1Metrics: summary.d1Metrics,
    }, null, 2))
  } finally {
    target.close()
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(String(error?.message || error))
    process.exit(1)
  })
}
