#!/usr/bin/env node
// 第三轮服务端数据迁移（v18）：
//   1) 幂等加列/建表（pinyin_full / pinyin_initials / merge_key、show_merges、merged_sources、play_format_cache）
//   2) 回填全部片名的全拼/首字母与 merge_key
//   3) 按合并规则合并重复条目（写入 show_merges，迁移进度，追加线路）
//
// 用法：
//   node scripts/round3-migrate.mjs --db <D1_DATABASE_ID> [--dry-run] [--report <json>]
//   node scripts/round3-migrate.mjs --sqlite <local.sqlite> [--dry-run] [--report <json>]
// 凭据只从环境变量 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID 读取，不写日志、不落盘。
import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { backfillShowKeys, mergeAllDuplicates } from '../worker/api/src/show-merge.js'

function parseArgs(argv) {
  const args = { dryRun: false, report: '', db: '', sqlite: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') args.dryRun = true
    else if (a === '--db') args.db = argv[++i] || ''
    else if (a === '--sqlite') args.sqlite = argv[++i] || ''
    else if (a === '--report') args.report = argv[++i] || ''
  }
  return args
}

function sqliteEnv(file) {
  const db = new DatabaseSync(file)
  return {
    close: () => db.close(),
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

function d1HttpEnv(dbId) {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID
  const token = process.env.CLOUDFLARE_API_TOKEN
  if (!account || !token) throw new Error('缺少 CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN 环境变量')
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
        return data.result?.[0] || {}
      } catch (error) {
        lastError = error
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)))
      }
    }
    throw lastError
  }
  return {
    close: () => {},
    query,
    env: {
      DB: {
        prepare(sql) {
          let args = []
          return {
            bind(...a) { args = a; return this },
            first: async () => (await query(sql, args)).results?.[0] ?? null,
            all: async () => ({ results: (await query(sql, args)).results || [] }),
            run: async () => {
              const r = await query(sql, args)
              return { meta: { changes: Number(r.meta?.changes ?? r.changes ?? 0) || 0 } }
            },
          }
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
]

async function ensureSchema(env) {
  const added = []
  const info = await env.DB.prepare("PRAGMA table_info('shows')").all()
  const existing = new Set((info.results || []).map((row) => String(row.name)))
  for (const [name, sql] of NEW_COLUMNS) {
    if (!existing.has(name)) {
      await env.DB.prepare(sql).run()
      added.push(name)
    }
  }
  for (const sql of V18_DDL) await env.DB.prepare(sql).run()
  return { addedColumns: added }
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

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.db && !args.sqlite) {
    console.error('用法: node scripts/round3-migrate.mjs --db <D1_DATABASE_ID> [--dry-run] [--report <json>] | --sqlite <file>')
    process.exit(1)
  }
  const target = args.sqlite ? sqliteEnv(args.sqlite) : d1HttpEnv(args.db)
  const env = target.env
  try {
    const schemaResult = await ensureSchema(env)
    const backfill = await backfillShowKeys(env)
    const mergeResult = await mergeAllDuplicates(env, { dryRun: args.dryRun })
    const groups = mergeResult.groups.map(summarizeGroup)
    const summary = {
      generatedAt: new Date().toISOString(),
      target: args.sqlite ? `sqlite:${args.sqlite}` : `d1:${args.db}`,
      dryRun: args.dryRun,
      schema: schemaResult,
      backfill,
      mergeGroups: groups.length,
      mergedGroups: mergeResult.mergedGroups,
      mergedShows: mergeResult.mergedShows,
      groups,
    }
    if (args.report) writeFileSync(args.report, JSON.stringify(summary, null, 2), 'utf8')
    console.log(JSON.stringify({
      target: summary.target,
      dryRun: summary.dryRun,
      addedColumns: schemaResult.addedColumns,
      backfill,
      mergeGroups: summary.mergeGroups,
      mergedGroups: summary.mergedGroups,
      mergedShows: summary.mergedShows,
      first5Groups: groups.slice(0, 5).map((g) => ({
        key: g.merge_key,
        primary: `${g.primary.id.slice(0, 16)}… (${g.primary.episode_count}集)`,
        secondaries: g.secondaries.map((s) => `${s.id.slice(0, 16)}… (${s.episode_count}集)`),
      })),
    }, null, 2))
  } finally {
    target.close()
  }
}

main().catch((error) => {
  console.error(String(error?.message || error))
  process.exit(1)
})
