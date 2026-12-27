import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const mig16 = readFileSync(new URL('../worker/api/migrate-v16.sql', import.meta.url), 'utf8')
const mig5 = readFileSync(new URL('../worker/api/migrate-v5.sql', import.meta.url), 'utf8')

function fixture(t, { caches: withCaches = false } = {}) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  sqlite.exec(mig5)
  const sqlLog = []
  const env = {
    TVBOX_KEY: 'tv-secret',
    KJ_SECRET: 'test-secret',
    DB: {
      prepare(sql) {
        sqlLog.push(sql)
        return {
          bind(...args) {
            return {
              first: async () => sqlite.prepare(sql).get(...args) ?? null,
              all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
              run: async () => {
                const result = sqlite.prepare(sql).run(...args)
                return { meta: { changes: result.changes } }
              },
            }
          },
        }
      },
    },
  }
  const oldCaches = globalThis.caches
  if (withCaches) {
    const store = new Map()
    globalThis.caches = {
      default: {
        match: async (req) => {
          const r = store.get(String(req.url || req))
          return r ? r.clone() : undefined
        },
        put: async (req, res) => {
          if (!/public/.test(res.headers.get('cache-control') || '')) throw new Error('refusing to cache non-public response')
          store.set(String(req.url || req), res)
        },
        delete: async (req) => store.delete(String(req.url || req)),
      },
      _store: store,
    }
  } else {
    globalThis.caches = undefined
  }
  t.after(() => {
    sqlite.close()
    globalThis.caches = oldCaches
  })
  const pending = []
  const ctx = { waitUntil(p) { pending.push(p) } }
  const request = (path, options) => worker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, options), env, ctx)
  return { sqlite, env, request, sqlLog, pending, cacheStore: globalThis.caches?._store }
}

const now = () => new Date().toISOString()

function seedShow(sqlite, id, overrides = {}) {
  const row = {
    title: id,
    content_kind: 'series',
    heat_value: 100,
    updated_ts: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    aliases: '[]',
    genres: '["剧情"]',
    actors: '["演员甲"]',
    description: `简介-${id}`,
    remarks: '全4集',
    area: '中国大陆',
    episode_count: 4,
    available_episode_count: 4,
    synced_at: now(),
    ...overrides,
  }
  sqlite.prepare(`INSERT INTO shows(id,title,content_kind,heat_value,updated_ts,updated_at,aliases,genres,actors,description,remarks,area,episode_count,available_episode_count,synced_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, row.title, row.content_kind, row.heat_value, row.updated_ts, row.updated_at, row.aliases, row.genres,
    row.actors, row.description, row.remarks, row.area, row.episode_count, row.available_episode_count, row.synced_at
  )
  return row
}

test('schema 去掉被覆盖旧索引、建立复合索引；单类型热度查询 EXPLAIN 无临时 B 树排序', (t) => {
  const { sqlite } = fixture(t)
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='shows'").all().map((r) => r.name)
  assert.ok(!indexes.includes('idx_shows_kind'))
  assert.ok(!indexes.includes('idx_shows_kind_heat'))
  assert.ok(indexes.includes('idx_shows_kind_heat_updated'))

  const plan = sqlite.prepare('EXPLAIN QUERY PLAN SELECT id FROM shows WHERE content_kind=? ORDER BY heat_value DESC, updated_ts DESC LIMIT 60 OFFSET 0').all('series')
    .map((r) => r.detail).join(' | ')
  assert.match(plan, /idx_shows_kind_heat_updated/)
  assert.ok(!plan.includes('USE TEMP B-TREE FOR ORDER BY'), plan)
  assert.ok(!plan.includes('TEMP B-TREE'), plan)

  // 带 id tie-break 时也只对同热度同时间的小分组排序，不做全量 ORDER BY B 树
  const plan2 = sqlite.prepare('EXPLAIN QUERY PLAN SELECT id FROM shows WHERE content_kind=? ORDER BY heat_value DESC, updated_ts DESC, id ASC LIMIT 24 OFFSET 0').all('series')
    .map((r) => r.detail).join(' | ')
  assert.ok(!plan2.includes('USE TEMP B-TREE FOR ORDER BY'), plan2)
})

test('migrate-v16 在已有数据的旧库上幂等回填 stats 与 FTS，并修正索引', (t) => {
  const { sqlite } = fixture(t)
  // 先撤掉新触发器/新表/新索引，模拟迁移前旧库
  sqlite.exec(`DROP TRIGGER trg_stats_shows_ai; DROP TRIGGER trg_stats_shows_au; DROP TRIGGER trg_stats_shows_ad;
    DROP TRIGGER trg_stats_episodes_ai; DROP TRIGGER trg_stats_episodes_ad; DROP TRIGGER trg_stats_sources_ai; DROP TRIGGER trg_stats_sources_ad;
    DROP TRIGGER trg_stats_od_ai; DROP TRIGGER trg_stats_od_ad; DROP TRIGGER trg_shows_fts_ai; DROP TRIGGER trg_shows_fts_au; DROP TRIGGER trg_shows_fts_ad;
    DROP TABLE stats; DROP INDEX idx_shows_kind_heat_updated; CREATE INDEX idx_shows_kind ON shows(content_kind); CREATE INDEX idx_shows_kind_heat ON shows(content_kind, heat_value DESC); DROP TABLE shows_fts;`)
  seedShow(sqlite, 'a', { content_kind: 'series', title: '折月亮' })
  seedShow(sqlite, 'b', { content_kind: 'series', title: '另一部剧' })
  seedShow(sqlite, 'c', { content_kind: 'movie', title: '满江红' })
  sqlite.prepare("INSERT INTO episodes(show_id,idx,number) VALUES('a',0,1),('b',0,1)").run()

  sqlite.exec(mig16)
  sqlite.exec(mig16) // 重复执行幂等

  const stats = Object.fromEntries(sqlite.prepare('SELECT key,value FROM stats').all().map((r) => [r.key, r.value]))
  assert.equal(stats.shows, 3)
  assert.equal(stats['kind:series'], 2)
  assert.equal(stats['kind:movie'], 1)
  assert.equal(stats.episodes, 2)
  assert.deepEqual(sqlite.prepare("SELECT rowid FROM shows_fts WHERE shows_fts MATCH '折月亮'").all().length, 1)
  assert.deepEqual(sqlite.prepare("SELECT rowid FROM shows_fts WHERE shows_fts MATCH '满江红'").all().length, 1)
  // 删除/改名后 FTS 不残留旧标题
  sqlite.prepare("UPDATE shows SET title='新片名测试' WHERE id='a'").run()
  assert.equal(sqlite.prepare("SELECT rowid FROM shows_fts WHERE shows_fts MATCH '折月亮'").all().length, 0)
  assert.equal(sqlite.prepare("SELECT rowid FROM shows_fts WHERE shows_fts MATCH '新片名'").all().length, 1)
  sqlite.prepare("DELETE FROM shows WHERE id='c'").run()
  assert.equal(sqlite.prepare('SELECT value FROM stats WHERE key=\'shows\'').get().value, 2)
  assert.equal(sqlite.prepare("SELECT rowid FROM shows_fts WHERE shows_fts MATCH '满江红'").all().length, 0)
})

test('stats 触发器精确维护 INSERT / UPSERT 更新与改类 / DELETE 计数，/api/stats 零 COUNT', async (t) => {
  const { sqlite, request, sqlLog } = fixture(t)
  seedShow(sqlite, 's1', { content_kind: 'series' })
  seedShow(sqlite, 's2', { content_kind: 'series' })
  seedShow(sqlite, 'm1', { content_kind: 'movie' })
  sqlite.prepare("INSERT INTO episodes(show_id,idx,number) VALUES('s1',0,1),('s1',1,2)").run()
  sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider) VALUES('s1',0,'p1')").run()
  sqlite.prepare("INSERT INTO origin_defaults(show_id,provider,label) VALUES('s1','p1','l1')").run()

  const upsert = sqlite.prepare(`INSERT INTO shows(id,title,content_kind) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, content_kind=COALESCE(excluded.content_kind, shows.content_kind)`)
  upsert.run('s2', 's2-updated', 'series') // 同 kind 更新不应加计数
  upsert.run('m1', 'm1-moved', 'series') // movie -> series
  upsert.run('s3', 's3-new', 'variety')
  assert.equal(sqlite.prepare("SELECT value FROM stats WHERE key='kind:series'").get().value, 3) // s1,s2,m1
  assert.equal(sqlite.prepare("SELECT value FROM stats WHERE key='kind:movie'").get().value, 0)
  sqlite.prepare("DELETE FROM shows WHERE id='s1'").run()

  sqlLog.length = 0
  const res = await (await request('/api/stats')).json()
  assert.deepEqual([res.shows, res.episodes, res.sources, res.origin_defaults], [3, 2, 1, 1])
  assert.equal(sqlLog.filter((s) => /COUNT\(/i.test(s)).length, 0, '后台统计接口不得执行 COUNT(*)')
})

test('/api/list 纯分类与全站列表读 stats 不跑 COUNT，跨页顺序和总数与基线 SQL 完全一致', async (t) => {
  const { sqlite, request, sqlLog } = fixture(t)
  // 故意制造 heat_value / updated_ts 并列，验证跨页不重复不跳条
  for (let i = 0; i < 137; i++) {
    seedShow(sqlite, `id-${String(i).padStart(4, '0')}`, {
      content_kind: i % 2 ? 'series' : 'short_drama',
      heat_value: 500 - (i % 30) * 10,
      updated_ts: `2026-12-${String(20 - (i % 5)).padStart(2, '0')}T10:00:00Z`,
    })
  }
  seedShow(sqlite, 'mv-1', { content_kind: 'movie', heat_value: 999 })

  // 分类 cat=tv 不走路由热榜（带 areaGroup 之外的验证）：sort=updated 不查 heat 合并；用 area 触发非 hotRank 但另算 total。
  // 直接验证无 hot_rank 记录的纯 cat=tv 第 1~3 页（此时 useHotRank 查询结果为空——故用带 area 或 sort 验证 queryHeatRows，
  // 另用 maccms t=1 验证无 hot_rank 的热度分页）。
  const ref = sqlite.prepare("SELECT id FROM shows WHERE content_kind IN ('series','short_drama') ORDER BY heat_value DESC, updated_ts DESC LIMIT 200 OFFSET 0").all().map((r) => r.id)

  const mPages = []
  sqlLog.length = 0
  for (const pg of [1, 2, 3]) {
    const body = await (await request(`/tv/tv-secret/api.php/provide/vod?t=1&pg=${pg}`)).json()
    assert.equal(body.total, 137)
    mPages.push(...body.list.map((x) => x.vod_id))
  }
  assert.deepEqual(mPages, ref.slice(0, 180))
  assert.equal(new Set(mPages).size, mPages.length, '跨页不得重复')
  assert.equal(sqlLog.filter((s) => /COUNT\(/i.test(s)).length, 0, '苹果CMS纯分类列表不得执行 COUNT(*)')

  sqlLog.length = 0
  const apiBody = await (await request('/api/list?cat=movie&sort=heat&limit=10&page=1')).json()
  assert.equal(apiBody.total, 1)
  assert.equal(apiBody.hasMore, false)
  assert.equal(apiBody.items[0].id, 'mv-1')
  assert.equal(sqlLog.filter((s) => /COUNT\(/i.test(s)).length, 0, '/api/list 纯分类不得执行 COUNT(*)')

  // 无 cat 全站 /api/list?areaGroup= 非 simpleKind 除外：验证 sort=heat 无 cat 跨页合并（stats 读取分类键）
  sqlLog.length = 0
  const allP1 = await (await request('/api/list?sort=heat&limit=40&page=1&areaGroup=cn')).json() // areaGroup 非 simpleKind，orderBy heat 仍走按类合并
  const allP2 = await (await request('/api/list?sort=heat&limit=40&page=2&areaGroup=cn')).json()
  const refAll = sqlite.prepare("SELECT id FROM shows WHERE area LIKE '%中国大陆%' ORDER BY heat_value DESC, updated_ts DESC, id ASC").all().map((r) => r.id)
  assert.deepEqual([...allP1.items, ...allP2.items].map((x) => x.id), refAll.slice(0, 80))
})

test('搜索：>=3字走 FTS 与 LIKE 结果/顺序一致，2字与单字回退 LIKE 一致；搜索不返回总数且 hasMore 精确', async (t) => {
  const { sqlite, request, sqlLog } = fixture(t)
  seedShow(sqlite, 'd1', { title: '折月亮', actors: '["肖战"]', description: '都市爱情', heat_value: 90 })
  seedShow(sqlite, 'd2', { title: '月亮与六便士', actors: '["张三"]', description: '改编作品', heat_value: 80 })
  seedShow(sqlite, 'd3', { title: '张艺谋电影合集', description: '满江红导演', heat_value: 70 })
  for (let i = 0; i < 8; i++) seedShow(sqlite, `q${i}`, { title: `肖战作品第${i}部`, heat_value: 60 - i })

  // 排序口径随 3b 全拼搜索三组排序需求更新：①片名包含（忽略空格/大小写）②首字母或全拼完全等于 ③其它命中，
  // 组内保持原热度排序；列表同样排除 show_merges 中的隐藏副条目。本夹具未写拼音列，②组为空。
  const cases = ['折月亮', '肖战', '肖', '张艺谋', '满江红']
  for (const q of cases) {
    const likeIds = sqlite.prepare("SELECT id FROM shows WHERE (title LIKE ? OR genres LIKE ? OR actors LIKE ? OR description LIKE ?) AND id NOT IN (SELECT old_id FROM show_merges) ORDER BY CASE WHEN REPLACE(REPLACE(REPLACE(title,' ',''),char(12288),''),char(9),'') LIKE ? THEN 0 WHEN (pinyin_initials = ? OR pinyin_full = ?) THEN 1 ELSE 2 END, heat_value DESC, updated_ts DESC, id ASC")
      .all(...Array(4).fill(`%${q}%`), `%${q}%`, q, q).map((r) => r.id)
    sqlLog.length = 0
    const res = await (await request(`/api/list?q=${encodeURIComponent(q)}&limit=3&page=1`)).json()
    assert.equal(res.total, null, '搜索不返回总数')
    assert.deepEqual(res.items.map((x) => x.id), likeIds.slice(0, 3), `关键词 ${q} 顺序/结果须与 LIKE 一致`)
    assert.equal(res.hasMore, likeIds.length > 3, `关键词 ${q} hasMore 准确`)
    assert.equal(sqlLog.filter((s) => /COUNT\(/i.test(s)).length, 0, '搜索不得执行 COUNT(*)')

    const mLikeIds = sqlite.prepare("SELECT id FROM shows WHERE (title LIKE ? OR aliases LIKE ? OR genres LIKE ? OR actors LIKE ? OR description LIKE ?) AND id NOT IN (SELECT old_id FROM show_merges) ORDER BY CASE WHEN REPLACE(REPLACE(REPLACE(title,' ',''),char(12288),''),char(9),'') LIKE ? THEN 0 WHEN (pinyin_initials = ? OR pinyin_full = ?) THEN 1 ELSE 2 END, heat_value DESC, updated_ts DESC")
      .all(...Array(5).fill(`%${q}%`), `%${q}%`, q, q).map((r) => r.id)
    const mRes = await (await request(`/tv/tv-secret/api.php/provide/vod?wd=${encodeURIComponent(q)}`)).json()
    assert.deepEqual(mRes.list.map((x) => x.vod_id), mLikeIds.slice(0, 60))
    if (mLikeIds.length <= 60) assert.equal(mRes.total, mLikeIds.length)
  }

  // 精确满页倍数边界：FTS 4 字词『肖战作品』恰 8 条匹配，limit=4 -> 第1页 hasMore=true，第2页 hasMore=false
  const p1 = await (await request(`/api/list?q=${encodeURIComponent('肖战作品')}&limit=4&page=1`)).json()
  const p2 = await (await request(`/api/list?q=${encodeURIComponent('肖战作品')}&limit=4&page=2`)).json()
  assert.equal(p1.hasMore, true)
  assert.equal(p1.items.length, 4)
  assert.equal(p2.hasMore, false)
  assert.equal(p2.items.length, 4)

  // FTS 同步直接 SQL UPDATE description 后能被搜到
  sqlite.prepare("UPDATE shows SET description='含神秘关键词量子纠缠' WHERE id='d2'").run()
  const afterUpd = await (await request(`/api/list?q=${encodeURIComponent('量子纠缠')}`)).json()
  assert.deepEqual(afterUpd.items.map((x) => x.id), ['d2'])
})

test('回归（审核阻塞1）：同热度同更新时间大分组跨单类截断边界，连续分页无重复无漏片且顺序统一', async (t) => {
  const { sqlite, request } = fixture(t)
  // 复现审核用例：160 部、两类型、完全相同的 heat_value/updated_ts、逆序插入 ID（rowid 顺序与 id 顺序相反）
  for (let i = 159; i >= 0; i--) {
    seedShow(sqlite, `id-${String(i).padStart(3, '0')}`, {
      content_kind: i % 2 ? 'series' : 'short_drama',
      heat_value: 100,
      updated_ts: '2026-12-20T10:00:00Z',
    })
  }
  const refIds = sqlite.prepare("SELECT id FROM shows WHERE content_kind IN ('series','short_drama') ORDER BY heat_value DESC, updated_ts DESC, id ASC").all().map((r) => r.id)

  // 苹果CMS t=1 连续 3 页（limit=60）
  const mIds = []
  for (const pg of [1, 2, 3]) {
    const body = await (await request(`/tv/tv-secret/api.php/provide/vod?t=1&pg=${pg}`)).json()
    assert.equal(body.list.length, pg === 3 ? 40 : 60)
    assert.equal(body.total, 160)
    mIds.push(...body.list.map((x) => x.vod_id))
  }
  assert.equal(new Set(mIds).size, 160, '苹果CMS 3 页不得出现重复 ID')
  assert.deepEqual(mIds, refIds, '苹果CMS 分页结果须与统一全序 SQL 完全一致')

  // /api/list 无分类非 hotRank 分支同样走按类合并，跨页也不得重复漏片
  const aIds = []
  for (const page of [1, 2, 3]) {
    const body = await (await request(`/api/list?sort=heat&limit=60&page=${page}`)).json()
    aIds.push(...body.items.map((x) => x.id))
  }
  assert.equal(new Set(aIds).size, 160, '/api/list 3 页不得出现重复 ID')
  assert.deepEqual(aIds, refIds)
})

test('回归（审核阻塞2）：heat_value/updated_ts 为 NULL 时排序与 SQLite DESC（NULL 排最后）完全一致', async (t) => {
  const { sqlite, request } = fixture(t)
  seedShow(sqlite, 'null-heat-new', { title: '无热度新剧', content_kind: 'series', heat_value: null, updated_ts: '2026-12-25T00:00:00Z' })
  seedShow(sqlite, 'neg-heat', { title: '负热度片', content_kind: 'short_drama', heat_value: -5, updated_ts: '2026-12-20T00:00:00Z' })
  seedShow(sqlite, 'zero-heat', { title: '零热度片', content_kind: 'series', heat_value: 0, updated_ts: '2026-12-24T00:00:00Z' })
  seedShow(sqlite, 'pos-heat', { title: '正热度片', content_kind: 'short_drama', heat_value: 10, updated_ts: '2026-12-19T00:00:00Z' })
  // NULL updated_ts 与空串/正常时间戳混合，验证 NULL 同样排在最后
  seedShow(sqlite, 'null-ts', { title: '空时间片', content_kind: 'series', heat_value: 10, updated_ts: null })

  const refIds = sqlite.prepare("SELECT id FROM shows ORDER BY heat_value DESC, updated_ts DESC, id ASC").all().map((r) => r.id)
  assert.deepEqual(refIds, ['pos-heat', 'null-ts', 'zero-heat', 'neg-heat', 'null-heat-new'])

  const mBody = await (await request('/tv/tv-secret/api.php/provide/vod?t=1')).json()
  assert.deepEqual(mBody.list.map((x) => x.vod_id), refIds, '苹果CMS 归并顺序须与 SQLite DESC NULLS LAST 一致')
})

test('首页与列表缓存 5 分钟命中不再读 D1，同步后 bump epoch 使缓存失效', async (t) => {
  const { sqlite, env, request, sqlLog } = fixture(t, { caches: true })
  for (let i = 0; i < 5; i++) seedShow(sqlite, `c${i}`, { content_kind: 'movie', heat_value: 10 - i })

  const r1 = await request('/api/list?cat=movie&sort=heat&limit=3&page=1')
  assert.equal(r1.headers.get('cache-control'), 'public, max-age=300')
  await r1.json()
  sqlLog.length = 0
  const r2 = await request('/api/list?cat=movie&sort=heat&limit=3&page=1')
  const b2 = await r2.json()
  assert.equal(b2.items.length, 3)
  assert.equal(sqlLog.length, 0, '缓存命中不得查 D1')

  // 触发合法 /api/sync（mode=none 只跑 bump）
  const syncKey = createHash('sha256').update(env.KJ_SECRET + ':sync').digest('hex').slice(0, 16)
  const sr = await request('/api/sync?mode=none', { method: 'POST', headers: { 'x-sync-key': syncKey } })
  assert.equal(sr.status, 200)
  // getCatalogCacheEpoch 内存 memo 由 bump 立即更新，新请求 cache key cv 变化 -> 重新查库
  sqlLog.length = 0
  const r3 = await request('/api/list?cat=movie&sort=heat&limit=3&page=1')
  assert.equal(r3.headers.get('cache-control'), 'public, max-age=300')
  assert.ok(sqlLog.length > 0, '同步后缓存必须失效并重新查询 D1')
})
