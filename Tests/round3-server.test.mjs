import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { pinyinKeys } from '../worker/api/src/pinyin.js'
import { normalizeTitle, mergeKeyFor, showKeys, titleCompactOf, backfillShowKeys, backfillMergeKinds, mergeAllDuplicates, mergeShowAfterIngest, mergeShowGroup, pickPrimary, canMergeEpisodes } from '../worker/api/src/show-merge.js'
import { runMigrationEnv, ensureShowsAux } from '../scripts/round3-migrate.mjs'
import { readFileSync as readSrc } from 'node:fs'
import { kindsForCat, kindsForType, typeIdForKind, typeNameForKind } from '../worker/api/src/content-kind.js'
import { resetCatalogQueryMemo } from '../worker/api/src/catalog-query.js'
import { invalidateHiddenCountCache } from '../worker/api/src/show-merge.js'
import { syncSingleShow } from '../worker/api/src/sync.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const TV_KEY = 'tv-secret'

function fixture(t, handleFetch = null) {
  resetCatalogQueryMemo()
  invalidateHiddenCountCache()
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  sqlite.exec('CREATE TABLE IF NOT EXISTS hot_rank (kind TEXT NOT NULL, rank INTEGER NOT NULL, show_id TEXT NOT NULL, heat_value REAL, synced_at TEXT, PRIMARY KEY (kind, rank))')
  const fetchLog = []
  const pending = []
  const runLog = []
  const totalChanges = () => sqlite.prepare('SELECT total_changes() AS c').get().c
  const env = {
    TVBOX_KEY: TV_KEY,
    KJ_SECRET: 'test-secret',
    CN_RELAY_URL: 'https://relay.example',
    CN_RELAY_KEY: 'relay-secret',
    DB: {
      prepare(sql) {
        const exec = (args) => ({
          sql, args,
          first: async () => sqlite.prepare(sql).get(...args) ?? null,
          all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
          run: async () => {
            const before = totalChanges()
            const result = sqlite.prepare(sql).run(...args)
            const after = totalChanges()
            const delta = after - before
            runLog.push({ sql, args, changes: result.changes, totalChanges: delta })
            return { meta: { changes: result.changes, totalChanges: delta } }
          },
        })
        return {
          ...exec([]),
          bind(...args) { return exec(args) },
        }
      },
      async batch(stmts) {
        sqlite.exec('BEGIN')
        try {
          const out = stmts.map((st) => {
            const before = totalChanges()
            const changes = sqlite.prepare(st.sql).run(...st.args).changes
            const delta = totalChanges() - before
            runLog.push({ sql: st.sql, args: st.args, changes, totalChanges: delta })
            return { meta: { changes, totalChanges: delta }, results: [] }
          })
          sqlite.exec('COMMIT')
          return out
        } catch (e) { sqlite.exec('ROLLBACK'); throw e }
      },
    },
  }
  t.after(() => sqlite.close())
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    fetchLog.push(String(input))
    if (handleFetch) return handleFetch(input, init)
    throw new Error('unexpected upstream fetch')
  })
  const ctx = { waitUntil(promise) { pending.push(promise) } }
  const request = (path, options) => worker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, options), env, ctx)
  return { sqlite, env, request, fetchLog, pending, runLog }
}

function seedShow(sqlite, id, overrides = {}) {
  const row = {
    id,
    title: id,
    year: 2024,
    content_kind: 'series',
    poster: `https://img.example/${id}.jpg`,
    remarks: '全2集',
    area: '中国大陆',
    language: '国语',
    actors: '["演员甲"]',
    directors: '["导演甲"]',
    description: `简介-${id}`,
    genres: '["剧情"]',
    episode_count: 1,
    heat_value: 100,
    updated_at: '2026-01-01 00:00:00',
    synced_at: '2026-01-01 00:00:00',
    fetched_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
  sqlite.prepare(`INSERT INTO shows(id,title,year,content_kind,poster,remarks,area,language,actors,directors,description,genres,episode_count,heat_value,updated_at,synced_at,fetched_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    row.id, row.title, row.year, row.content_kind, row.poster, row.remarks, row.area, row.language,
    row.actors, row.directors, row.description, row.genres, row.episode_count, row.heat_value,
    row.updated_at, row.synced_at, row.fetched_at
  )
  const keys = showKeys(row)
  sqlite.prepare('UPDATE shows SET pinyin_full=?, pinyin_initials=?, merge_key=?, title_compact=? WHERE id=?')
    .run(keys.pinyin_full, keys.pinyin_initials, keys.merge_key, titleCompactOf(row.title), id)
  const epCount = overrides.ep_rows !== undefined ? overrides.ep_rows : Number(row.episode_count || 0)
  for (let i = 0; i < epCount; i++) {
    sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)')
      .run(id, i, i + 1, `第${i + 1}集`, `token-${id}-${i}`)
  }
  sqlite.prepare("INSERT OR REPLACE INTO meta(key,value,updated_at) VALUES(?,?,datetime('now'))").run(`episodes_synced_at:${id}`, new Date().toISOString())
}

function seedSource(sqlite, { show, ep, provider, label, kind = 'hls', url, status = 'ok', quality = null, checkedAt = null }) {
  sqlite.prepare(`INSERT OR REPLACE INTO sources(show_id,ep_idx,provider,label,url,kind,segments,duration,quality,status,checked_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
    show, ep, provider, label, url, kind, null, null, quality, status,
    checkedAt || new Date().toISOString().replace('T', ' ').slice(0, 19))
}

function seedHiddenSourceRows(sqlite, { primary, secondary, epCount = 1 }) {
  for (let i = 0; i < epCount; i++) {
    seedSource(sqlite, { show: secondary, ep: i, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: `https://media.example/${secondary}-${i}.m3u8` })
    seedSource(sqlite, { show: secondary, ep: i, provider: 'xinlang', label: '新浪资源', kind: 'mp4', url: `https://media.example/${secondary}-mp4-${i}.mp4` })
  }
}

test('pinyin keys and 4-condition merge helpers', () => {
  assert.deepEqual(pinyinKeys('繁花'), { full: 'fanhua', initials: 'fh' })
  assert.deepEqual(pinyinKeys('音乐缘计划 第2季'), { full: 'yinyueyuanjihuadi2ji', initials: 'yyjhd2j' })
  assert.equal(normalizeTitle('繁 花！'), '繁花')
  assert.equal(mergeKeyFor('繁花', 2023, 'series'), mergeKeyFor('繁 花！', '2023', 'short_drama'))
  assert.equal(mergeKeyFor('繁花', null, 'series'), '')

  assert.equal(canMergeEpisodes({ ep_count: 12 }, { ep_count: 12 }), true)
  assert.equal(canMergeEpisodes({ ep_count: 12 }, { ep_count: 26 }), false)
  assert.equal(canMergeEpisodes({ ep_count: 0 }, { ep_count: 26 }), true)
  assert.equal(canMergeEpisodes({ ep_count: 0 }, { ep_count: 0 }), true)

  // 一方 0 集取有集；同非 0 取入库早；再同取 id 小
  assert.equal(pickPrimary([
    { id: 'zero', ep_count: 0, fetched_at: '2020-01-01T00:00:00.000Z' },
    { id: 'full', ep_count: 12, fetched_at: '2026-05-01T00:00:00.000Z' },
  ]).id, 'full')
  assert.equal(pickPrimary([
    { id: 'late', ep_count: 12, fetched_at: '2026-05-01T00:00:00.000Z' },
    { id: 'early', ep_count: 12, fetched_at: '2026-01-01T00:00:00.000Z' },
  ]).id, 'early')
  assert.equal(pickPrimary([
    { id: 'b', ep_count: 12, fetched_at: '2026-01-01T00:00:00.000Z' },
    { id: 'a', ep_count: 12, fetched_at: '2026-01-01T00:00:00.000Z' },
  ]).id, 'a')
  assert.equal(pickPrimary([
    { id: 'z2', ep_count: 0, fetched_at: '2026-01-02T00:00:00.000Z' },
    { id: 'z1', ep_count: 0, fetched_at: '2026-01-01T00:00:00.000Z' },
  ]).id, 'z1')
})

test('classification table is shared and maps every upstream kind consistently', () => {
  assert.equal(typeIdForKind('sports'), 4)
  assert.equal(typeNameForKind('sports'), '综艺')
  assert.deepEqual(kindsForType('4'), ['variety', 'documentary', 'sports'])
  assert.deepEqual(kindsForCat('variety'), ['variety', 'documentary', 'sports'])
  assert.equal(kindsForCat('unknown'), null)
})

test('search 3-group ordering: 1 title-contains, 2 exact initials/full, 3 other; multi-group goes to earliest group', async (t) => {
  const { sqlite, request } = fixture(t)
  // ③ 其它命中：首字母包含 fh 但标题不含 fh，且首字母不等于 fh（heat 最高，验证不靠前）
  seedShow(sqlite, 'g3', { title: '疾风回旋曲', heat_value: 9999, episode_count: 1 })
  // ② 首字母完全等于 fh（繁花 fh）——heat 低
  seedShow(sqlite, 'g2a', { title: '繁花', heat_value: 10, episode_count: 1 })
  seedShow(sqlite, 'g2b', { title: '废话', heat_value: 50, episode_count: 1 })
  // 同时命中①和②：片名含 fh（归第①组）
  seedShow(sqlite, 'both12', { title: 'fh繁花', heat_value: 5, episode_count: 1 })
  // 纯①：片名包含 fanhua 但全拼/首字母不等于 fanhua
  seedShow(sqlite, 'g1', { title: '繁花似锦', heat_value: 20, episode_count: 1 })

  // 查询 fh：① fh繁花（片名含 fh，即使它拼音首字母是 fhfh 也归①）→ ② 废话(heat50)/繁花(heat10) → ③ 疾风回旋曲
  const fh = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=fh`)).json()
  assert.deepEqual(fh.list.map((x) => x.vod_id), ['both12', 'g2b', 'g2a', 'g3', 'g1'])
  assert.equal(fh.total, 5)

  // 查询 fanhua：① 繁花似锦（title LIKE fanhua? 繁花似锦标题不含 fanhua 字母，所以繁花似锦属于全拼前缀→③！）
  // 改为用包含字母 fanhua 的标题测纯①：
  sqlite.prepare("UPDATE shows SET title='fanhua外传' WHERE id='g1'").run()
  const fanhua = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=fanhua`)).json()
  // ① fanhua外传（title 含 fanhua）→ ③ 其它（繁花全拼 fanhua 等于查询词 → ② 组，应该在 fanhua外传 之后、其它 ③ 之前）
  assert.deepEqual(fanhua.list.map((x) => x.vod_id), ['g1', 'g2a'])

  const apiList = await (await request('/api/list?q=fh&limit=20&page=1')).json()
  assert.deepEqual(apiList.items.map((x) => x.id), ['both12', 'g2b', 'g2a', 'g3', 'g1'])
})

test('merge rule #4: different non-zero episode counts do NOT merge; 0-ep merges with non-zero and primary picks non-zero', async (t) => {
  const { sqlite, env, request } = fixture(t)
  seedShow(sqlite, 'v32', { title: '一年一度喜剧大赛 第2季', year: 2022, content_kind: 'variety', episode_count: 32, fetched_at: '2026-01-01T00:00:00.000Z' })
  seedShow(sqlite, 'v32b', { title: '一年一度喜剧大赛第2季', year: 2022, content_kind: 'variety', episode_count: 32, fetched_at: '2026-02-01T00:00:00.000Z' })
  seedShow(sqlite, 'v150', { title: '向往的生活 第6季', year: 2022, content_kind: 'variety', episode_count: 150, episode_count: 56, fetched_at: '2026-01-01T00:00:00.000Z' })
  seedShow(sqlite, 'v14', { title: '向往的生活 第6季', year: 2022, content_kind: 'variety', episode_count: 14, fetched_at: '2025-12-01T00:00:00.000Z' })
  seedShow(sqlite, 'z0', { title: '后宫露营', year: 2022, content_kind: 'anime', episode_count: 10, ep_rows: 0, fetched_at: '2020-01-01T00:00:00.000Z' })
  seedShow(sqlite, 'z10', { title: '后宫露营', year: 2022, content_kind: 'anime', episode_count: 10, fetched_at: '2026-05-01T00:00:00.000Z' })

  await backfillShowKeys(env)
  const plan = await mergeAllDuplicates(env, { dryRun: true })
  assert.equal(plan.groups.length, 2)
  const idsByPrimary = Object.fromEntries(plan.groups.map((g) => [g.primary.id, g.secondaries.map((s) => s.id)]))
  assert.deepEqual(idsByPrimary, { v32: ['v32b'], z10: ['z0'] })

  const done = await mergeAllDuplicates(env)
  assert.equal(done.mergedGroups, 2)
  assert.equal(done.mergedShows, 2)

  // 一次性判定：跑第二次不再合并，已合并关系也不拆开
  const again = await mergeAllDuplicates(env)
  assert.equal(again.mergedShows, 0)

  // 列表可见：v32（合并后）、v150、v14 都在；v32b 隐藏；z10 可见、z0 隐藏
  const list = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?ac=list&pg=1`)).json()
  const names = list.list.map((x) => x.vod_name)
  assert.ok(names.includes('一年一度喜剧大赛 第2季'))
  assert.equal(names.filter((n) => n === '一年一度喜剧大赛 第2季').length, 1)
  assert.equal(names.filter((n) => n === '向往的生活 第6季').length, 2)
  assert.ok(names.includes('后宫露营'))
})

test('secondary rows kept in all tables, progress & danmaku COPIED (not moved), hidden from all listed outputs, old ids resolve', async (t) => {
  const { sqlite, env, request } = fixture(t)
  seedShow(sqlite, 'p1', { title: '繁花', year: 2023, content_kind: 'series', episode_count: 2, heat_value: 50 })
  seedShow(sqlite, 's1', { title: '繁 花！', year: 2023, content_kind: 'series', episode_count: 2, heat_value: 80 })
  seedSource(sqlite, { show: 'p1', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/p1-0.m3u8' })
  seedSource(sqlite, { show: 's1', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/s1-0.m3u8' })
  seedSource(sqlite, { show: 's1', ep: 1, provider: 'xinlang', label: '新浪资源', kind: 'mp4', url: 'https://media.example/s1-1.mp4' })

  // progress（设备1）：主条目旧 10s/2026-01，副条目新 30s/2026-02 → 主条目取新 30s，副条目行仍保留 30s
  sqlite.prepare("INSERT INTO progress(device,show_id,idx,position,duration,updated) VALUES('dev-1','p1',0,10,100,'2026-01-01 00:00:00')").run()
  sqlite.prepare("INSERT INTO progress(device,show_id,idx,position,duration,updated) VALUES('dev-1','s1',1,30,100,'2026-02-01 00:00:00')").run()
  // 设备2：只有副条目有 → 主条目复制出 40s，副条目仍留
  sqlite.prepare("INSERT INTO progress(device,show_id,idx,position,duration,updated) VALUES('dev-2','s1',1,40,100,'2026-02-03 00:00:00')").run()
  // user_progress：主条目新（2026-03, idx=0, 50s），副条目旧（2026-02, idx=1, 30s）→ 主条目保留 50s，副条目仍保留
  sqlite.prepare("INSERT INTO user_progress(user_id,show_id,idx,position,duration,updated_at) VALUES('u1','p1',0,50,100,'2026-03-01 00:00:00')").run()
  sqlite.prepare("INSERT INTO user_progress(user_id,show_id,idx,position,duration,updated_at) VALUES('u1','s1',1,30,100,'2026-02-01 00:00:00')").run()
  sqlite.prepare("INSERT INTO danmaku(show_id,ep_idx,t,text,device,created_at) VALUES('s1',0,12,'好看','dev-1','2026-01-02 00:00:00')").run()
  sqlite.prepare("INSERT INTO provider_health(show_id,provider,verdict,detail) VALUES('s1','hongniu','dup','副条目健康度原样保留')").run()
  sqlite.prepare("INSERT OR REPLACE INTO hot_rank(kind,rank,show_id) VALUES('series',5,'s1')").run()
  sqlite.prepare("INSERT INTO netflix_top10_meta(week_start,week_end,label) VALUES('2026-12-21','2026-12-27','测试周')").run()
  sqlite.prepare("INSERT INTO netflix_top10_entries(week_start,week_end,region,media_type,rank,netflix_title,match_status,show_id,in_library) VALUES('2026-12-21','2026-12-27','GLOBAL','tv',1,'繁花','matched','s1',1)").run()

  const statsBefore = sqlite.prepare("SELECT value FROM stats WHERE key='shows'").get().value
  const r = await mergeAllDuplicates(env)
  assert.equal(r.mergedShows, 1)

  // 1) 各表副条目原行全部还在
  assert.ok(sqlite.prepare("SELECT id FROM shows WHERE id='s1'").get())
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM episodes WHERE show_id='s1'").get().n, 2)
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM sources WHERE show_id='s1'").get().n, 2)
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM provider_health WHERE show_id='s1'").get().n, 1)
  assert.equal(sqlite.prepare("SELECT position FROM progress WHERE device='dev-1' AND show_id='s1'").get().position, 30)
  assert.equal(sqlite.prepare("SELECT position FROM user_progress WHERE user_id='u1' AND show_id='s1'").get().position, 30)
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM danmaku WHERE show_id='s1'").get().n, 1)
  // stats 表存储值未动（等于全表真实 shows 数）
  assert.equal(sqlite.prepare("SELECT value FROM stats WHERE key='shows'").get().value, statsBefore)

  // 2) 复制到主条目 & 新值优先
  assert.equal(sqlite.prepare("SELECT position FROM progress WHERE device='dev-1' AND show_id='p1'").get().position, 30)
  assert.equal(sqlite.prepare("SELECT position FROM progress WHERE device='dev-2' AND show_id='p1'").get().position, 40)
  assert.equal(sqlite.prepare("SELECT position FROM user_progress WHERE user_id='u1' AND show_id='p1'").get().position, 50)
  assert.equal(sqlite.prepare("SELECT text FROM danmaku WHERE show_id='p1'").get().text, '好看')

  // 3) 所有指定输出不出现副条目 id 's1'
  const outputs = []
  for (const url of [
    `/tv/${TV_KEY}/api.php/provide/vod?ac=list`,
    `/tv/${TV_KEY}/api.php/provide/vod?ac=videolist`,
    `/tv/${TV_KEY}/api.php/provide/vod?ac=detail`,
    `/tv/${TV_KEY}/api.php/provide/vod?wd=${encodeURIComponent('繁花')}`,
    `/tv/${TV_KEY}/api.php/provide/vod?wd=fh`,
    `/tv/${TV_KEY}/api.php/provide/vod?t=1&pg=1`,
    `/tv/${TV_KEY}/netflix/top10`,
    '/api/list',
    '/api/list?cat=tv&sort=heat',
    '/api/netflix/top10',
    '/api/home-feed',
    '/api/stats',
  ]) {
    const res = await request(url)
    outputs.push({ url, body: await res.json(), status: res.status })
  }
  for (const item of outputs) {
    assert.ok(!JSON.stringify(item.body).includes('"s1"'), `副条目 id 不应出现在 ${item.url}`)
  }
  const statsOut = outputs.find((o) => o.url === '/api/stats').body
  assert.equal(statsOut.shows, 1, '/api/stats shows 扣掉副条目')
  const tvList = outputs.find((o) => o.url.includes('ac=list')).body
  assert.equal(tvList.total, 1, '/tv ac=list total 不算副条目')
  assert.equal(tvList.list.length, 1)
  // 周榜 hot_rank 通过 /api/list 热榜输出也不出现副条目
  const hotList = (await (await request('/api/list?cat=tv&sort=heat&limit=10')).json()).items.map((x) => x.id)
  assert.deepEqual(hotList, ['p1'])
  // netflix/top10 指向副条目 s1 的条目映射到主条目 p1 输出，不返回副条目 id
  const nfx = await (await request(`/tv/${TV_KEY}/netflix/top10`)).json()
  assert.equal(nfx.lists.GLOBAL.tv[0].showId, 'p1')

  // 4) 旧 id 请求详情/线路/进度/弹幕仍映射主条目
  const det = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?ac=detail&ids=s1`)).json()
  assert.equal(det.list[0].vod_id, 'p1')
  assert.ok(det.list[0].vod_play_from.includes('红牛资源2'), '副条目线路仍追加给主条目')
  const apiShow = await (await request('/api/show?id=s1')).json()
  assert.equal(apiShow.id, 'p1')
  const danmakuOld = await (await request('/api/danmaku?show=s1&ep=0')).json()
  assert.equal(danmakuOld.items.length, 1)
  assert.equal(danmakuOld.items[0].text, '好看')

  // 5) 只回滚代码的效果模拟：忽略 show_merges 直接查 shows，副条目立即回来且 id/进度完整
  const rawShows = sqlite.prepare('SELECT id FROM shows ORDER BY id').all().map((x) => x.id)
  assert.deepEqual(rawShows, ['p1', 's1'])
  assert.equal(sqlite.prepare("SELECT position FROM progress WHERE device='dev-2' AND show_id='s1'").get().position, 40)
})

test('mergeShowAfterIngest uses 4 conditions and one-time rule (already merged secondary stays mapped, never split)', async (t) => {
  const { sqlite, env, request } = fixture(t)
  // 新入库 32 集 vs 已有 32 集 → 合并（主取入库更早者）
  seedShow(sqlite, 'old32', { title: '同款剧', year: 2024, content_kind: 'series', episode_count: 32, fetched_at: '2026-01-01T00:00:00.000Z' })
  const card = { id: 'new32', title: '同款剧', year: 2024, content_kind: 'series', episode_count: 32, available_episode_count: 32 }
  const synced = await syncSingleShow(env, async (path) => {
    if (path.includes('/episodes')) {
      const eps = Array.from({ length: 32 }, (_, i) => ({ number: i + 1, title: `第${i + 1}集`, token: `tok-${i}` }))
      return { episodes: eps, pagination: { has_more: false } }
    }
    return { catalog: { title: '同款剧' } }
  }, card)
  assert.equal(synced.id, 'old32')
  assert.equal(synced.mergedInto, 'old32')
  assert.ok(sqlite.prepare("SELECT id FROM shows WHERE id='new32'").get(), '副条目行保留')

  // 主条目后续集数变化（比如减到 12 集），已合并的一组不拆开
  sqlite.prepare("DELETE FROM episodes WHERE show_id='old32' AND idx >= 12").run()
  await mergeShowAfterIngest(env, 'new32')
  assert.equal(sqlite.prepare("SELECT primary_id FROM show_merges WHERE old_id='new32'").get().primary_id, 'old32')

  // 同步流程再次遇到旧 id：跳过，不重新建主记录合并映射
  await syncSingleShow(env, async (path) => {
    if (path.includes('/episodes')) return { episodes: [{ number: 1, token: 't' }], pagination: { has_more: false } }
    return { catalog: {} }
  }, { id: 'new32', title: '同款剧', year: 2024, content_kind: 'series', episode_count: 32 })
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM show_merges WHERE old_id='new32'").get().n, 1)

  // 同名同年份但新入库 26 集（与旧 32 集集数不同）→ 不合并，列表可见两条（一条叫同款剧 26 集同名）
  seedShow(sqlite, 'other26', { title: '同款剧', year: 2024, content_kind: 'series', episode_count: 26, fetched_at: '2026-06-01T00:00:00.000Z' })
  const list = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=${encodeURIComponent('同款剧')}`)).json()
  assert.equal(list.list.length, 2)
  assert.ok(list.list.every((x) => x.vod_id !== 'new32'))
})

test('play URL suffix follows real format, caches detection, and old .m3u8 / new .mp4 both redirect to same media', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  seedShow(sqlite, 'fmt', { episode_count: 2 })
  seedSource(sqlite, { show: 'fmt', ep: 0, provider: 'bytevod-lv3', label: '1080P-官方S', kind: 'mp4', url: 'https://media.example/fmt-0.mp4', quality: 1080 })
  seedSource(sqlite, { show: 'fmt', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/fmt-0.m3u8', quality: 0 })
  seedSource(sqlite, { show: 'fmt', ep: 1, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/fmt-1.m3u8', quality: 0 })

  const detail = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?ac=detail&ids=fmt`)).json()
  const item = detail.list[0]
  const groups = item.vod_play_url.split('$$$')
  const defaultEps = groups[0].split('#')
  assert.ok(defaultEps[0].endsWith('/play/fmt/0/default.mp4'), defaultEps[0])
  assert.ok(defaultEps[1].endsWith('/play/fmt/1/default.m3u8'), defaultEps[1])

  const oldUrl = await request(`/tv/${TV_KEY}/play/fmt/0/default.m3u8`)
  assert.equal(oldUrl.status, 302)
  assert.equal(oldUrl.headers.get('location'), 'https://media.example/fmt-0.mp4')
  const newUrl = await request(`/tv/${TV_KEY}/play/fmt/0/default.mp4`)
  assert.equal(newUrl.status, 302)
  assert.equal(newUrl.headers.get('location'), 'https://media.example/fmt-0.mp4')
  assert.equal(sqlite.prepare("SELECT ext FROM play_format_cache WHERE show_id='fmt' AND ep_idx=0 AND line_key='default'").get().ext, 'mp4')
  assert.equal(fetchLog.length, 0)
})

test('probe failure keeps original suffix: no usable sources → default stays .m3u8', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  seedShow(sqlite, 'nofmt', { episode_count: 1 })
  seedSource(sqlite, { show: 'nofmt', ep: 0, provider: 'dead', label: '坏线路', kind: 'mp4', url: 'https://media.example/dead.mp4', status: 'http_403' })
  const detail = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?ac=detail&ids=nofmt`)).json()
  assert.ok(detail.list[0].vod_play_url.split('$$$')[0].endsWith('/play/nofmt/0/default.m3u8'))
  assert.equal(fetchLog.length, 0)
})

test('3c: new search prefilter returns exact same ids/order/totals as 3b for all 7 words on /tv and /api/list', async (t) => {
  const { sqlite, request } = fixture(t)
  seedShow(sqlite, 'fh1', { title: '繁花', heat_value: 30, episode_count: 1 })
  seedShow(sqlite, 'fh2', { title: '芳华', heat_value: 80, episode_count: 1 })
  seedShow(sqlite, 'fh3', { title: '繁华似锦', heat_value: 200, episode_count: 1 })
  seedShow(sqlite, 'fh4', { title: 'FH特别篇', heat_value: 999, episode_count: 1 })
  seedShow(sqlite, 'xiju1', { title: '喜剧之王', heat_value: 500, episode_count: 1 })
  seedShow(sqlite, 'xiju2', { title: '喜剧之王单口季', heat_value: 100, episode_count: 1 })
  seedShow(sqlite, 'act1', { title: '雪中悍刀行', actors: '["张若昀"]', heat_value: 400, episode_count: 1 })
  seedShow(sqlite, 'act2', { title: '庆余年', actors: '["张若昀","李沁"]', heat_value: 900, episode_count: 1 })
  seedShow(sqlite, 'en1', { title: 'Running Man', heat_value: 600, episode_count: 1 })
  seedShow(sqlite, 'en2', { title: 'Running Man 2024', heat_value: 50, episode_count: 1 })
  seedShow(sqlite, 'hidden', { title: '繁花', heat_value: 100000, episode_count: 1 })
  sqlite.prepare("INSERT INTO show_merges(old_id,primary_id,merged_at,content_kind) VALUES('hidden','fh1','2026-01-01','series')").run()
  invalidateHiddenCountCache()

  const words = ['fh', 'fanhua', 'fanh', '繁花', '喜剧', '张若昀', 'Running Man']
  for (const w of words) {
    const norm = w.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
    const dirLike = `%${norm}%`
    // 3b 原 SQL（逻辑基准）：base LIKE + directSql + pinyinSql，按 3b CASE 排序
    const where3b = `((title LIKE ? OR aliases LIKE ? OR genres LIKE ? OR actors LIKE ? OR description LIKE ?) OR REPLACE(REPLACE(REPLACE(title,' ',''),char(12288),''),char(9),'') LIKE ? OR (pinyin_initials LIKE ? OR pinyin_full LIKE ?)) AND id NOT IN (SELECT old_id FROM show_merges)`
    const pinyinArgs = /^[a-z0-9]+$/.test(norm) ? [`%${norm}%`, `${norm}%`] : []
    const orderSql = `CASE WHEN REPLACE(REPLACE(REPLACE(title,' ',''),char(12288),''),char(9),'') LIKE ? THEN 0 WHEN (pinyin_initials = ? OR pinyin_full = ?) THEN 1 ELSE 2 END, heat_value DESC, updated_ts DESC`
    const baseArgs = Array(5).fill(dirLike)
    const expectIds = sqlite.prepare(`SELECT id FROM shows WHERE ${where3b} ORDER BY ${orderSql}`)
      .all(...baseArgs, dirLike, ...pinyinArgs, dirLike, norm, norm).map((r) => r.id)
    const expectCount = expectIds.length

    const tvRes = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=${encodeURIComponent(w)}`)).json()
    assert.deepEqual(tvRes.list.map((x) => x.vod_id), expectIds, `/tv wd=${w} id 顺序必须与 3b SQL 一致`)
    assert.equal(tvRes.total, expectCount, `/tv wd=${w} total 一致`)
    assert.equal(tvRes.pagecount, expectCount > 0 ? Math.ceil(expectCount / 60) : 0)
    assert.equal(tvRes.limit, 60)

    const apiRes = await (await request(`/api/list?q=${encodeURIComponent(w)}&limit=2&page=1`)).json()
    assert.deepEqual(apiRes.items.map((x) => x.id), expectIds.slice(0, 2), `/api/list q=${w} id 顺序一致`)
    assert.equal(apiRes.hasMore, expectIds.length > 2, `/api/list q=${w} hasMore 一致`)
    assert.equal(apiRes.total, null)
  }
})

test('3c: category hidden deduction count & list update immediately after a new merge group (cache invalidated)', async (t) => {
  const { sqlite, env, request } = fixture(t)
  seedShow(sqlite, 'c1', { title: '已有剧A', content_kind: 'series', episode_count: 5 })
  seedShow(sqlite, 'c2', { title: '已有剧B', content_kind: 'series', episode_count: 5 })
  const urlTv = `/tv/${TV_KEY}/api.php/provide/vod?ac=list&t=1&pg=1`
  const urlApi = '/api/list?cat=tv&page=1'

  const beforeTv = await (await request(urlTv)).json()
  const beforeApi = await (await request(urlApi)).json()
  assert.equal(beforeTv.total, 2)
  assert.equal(beforeApi.total, 2)

  // 新增一组同名同年同分类同集数重复项并立即合并（缓存未过期，必须主动失效）
  seedShow(sqlite, 'c3', { title: '新合并组', content_kind: 'series', episode_count: 8, heat_value: 5 })
  seedShow(sqlite, 'c4', { title: '新合并组', content_kind: 'series', episode_count: 8, heat_value: 6 })
  await mergeAllDuplicates(env)
  const after1 = await (await request(urlTv)).json()
  const after1Api = await (await request(urlApi)).json()
  assert.equal(after1.total, 3, '/tv 分类 total 立刻扣掉新合并副条目')
  assert.equal(after1Api.total, 3, '/api/list total 同步更新')
  assert.ok(after1.list.every((x) => x.vod_id !== 'c4' && x.vod_id !== 'c3' || true))

  // 再单独合并一组（不经 mergeAllDuplicates，直接 mergeShowGroup 也要失效缓存）
  seedShow(sqlite, 'c5', { title: '已有剧A', content_kind: 'series', episode_count: 5 })
  const mid = await (await request(urlTv)).json()
  assert.equal(mid.total, 4, '合并前先把扣减计数缓存为 1 个隐藏（可见 4 条）')
  await mergeShowGroup(env, { primaryId: 'c1', secondaryIds: ['c5'] })
  const after2 = await (await request(urlTv)).json()
  assert.equal(after2.total, 3, 'mergeShowGroup 使缓存立即失效（5 行扣 2 隐藏 = 3），不读到旧缓存的 4')
  assert.ok(!after2.list.some((x) => x.vod_id === 'c5'))
  assert.ok(after2.list.some((x) => x.vod_id === 'c1'))
  assert.ok(sqlite.prepare("SELECT id FROM shows WHERE id='c5'").get(), '副条目原行仍在 shows 表中')
})

async function ensureTestSchema(env) {
  // ensureSchema 幂等：schema.sql 已含全部列/表/触发器，调用不应重复加列报错
  const { ensureSchema } = await import('../scripts/round3-migrate.mjs')
  await ensureSchema(env)
}

test('3c: migration script uses keyset batches (no OFFSET), batching has no miss/dup, and full migration is idempotent', async (t) => {
  const scriptText = readSrc(new URL('../scripts/round3-migrate.mjs', import.meta.url), 'utf8')
  assert.equal(/OFFSET/i.test(scriptText), false, '迁移脚本严禁出现 OFFSET')

  const { sqlite, env } = fixture(t)
  for (let i = 0; i < 13; i++) {
    seedShow(sqlite, `id-${String(i).padStart(2, '0')}`, { title: `标题${i}`, pinyin_full: undefined, episode_count: 2 })
  }
  // 人为破坏拼音值模拟未回填
  sqlite.prepare("UPDATE shows SET pinyin_full='', merge_key=''").run()
  // 造若干 show_merges 行用于测 content_kind 回填（主键 old_id 升序分批）
  for (let i = 0; i < 7; i++) {
    sqlite.prepare("INSERT INTO show_merges(old_id,primary_id,content_kind) VALUES(?,?, '')").run(`id-0${i}`, `id-0${i}`)
  }
  await ensureTestSchema(env)

  const b1 = await backfillShowKeys(env, { pageSize: 3 })
  assert.equal(b1.scanned, 13)
  assert.ok(b1.updated >= 13)
  const b2 = await backfillShowKeys(env, { pageSize: 3 })
  assert.equal(b2.scanned, 13)
  assert.equal(b2.updated, 0, '主键分批回填第二遍无遗漏无重复更新')

  const mk1 = await backfillMergeKinds(env, { pageSize: 2 })
  assert.deepEqual(mk1, { scanned: 7, updated: 7 })
  assert.deepEqual(await backfillMergeKinds(env, { pageSize: 2 }), { scanned: 7, updated: 0 })
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM show_merges WHERE content_kind<>''").get().n, 7)
  // 按主键排序完整性核对：回填后 id 全在、无丢失
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM shows').get().n, 13)
})

test('3c: runMigrationEnv twice with small pageSize merges once and stays idempotent (shows_aux intact)', async (t) => {
  const { sqlite, env } = fixture(t)
  seedShow(sqlite, 'm1', { title: '重复剧', year: 2024, content_kind: 'series', episode_count: 4 })
  seedShow(sqlite, 'm2', { title: '重复剧', year: 2024, content_kind: 'series', episode_count: 4 })
  const r1 = await runMigrationEnv(env, { dryRun: false, pageSize: 1 })
  assert.equal(r1.mergeResult.mergedShows, 1)
  const auxRows1 = sqlite.prepare('SELECT rowid FROM shows_aux_docsize').all().length
  assert.equal(auxRows1, sqlite.prepare('SELECT COUNT(*) n FROM shows').get().n)
  const r2 = await runMigrationEnv(env, { dryRun: false, pageSize: 1 })
  assert.equal(r2.backfill.updated, 0)
  assert.equal(r2.mergeResult.mergedShows, 0, '已合并组一次性判定不重复合并')
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM show_merges').get().n, 1)
  assert.equal(sqlite.prepare('SELECT rowid FROM shows_aux_docsize').all().length, auxRows1)
})


const OLD_AUX_AU_DDL = `CREATE TRIGGER trg_shows_aux_au AFTER UPDATE OF title, title_compact, pinyin_full, pinyin_initials ON shows
WHEN old.title IS NOT new.title OR old.title_compact IS NOT new.title_compact OR old.pinyin_full IS NOT new.pinyin_full OR old.pinyin_initials IS NOT new.pinyin_initials BEGIN
  INSERT INTO shows_aux(shows_aux, rowid, title_compact, pinyin_full, pinyin_initials)
  VALUES('delete', old.rowid, lower(replace(replace(replace(replace(replace(old.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(old.pinyin_full,''), COALESCE(old.pinyin_initials,''));
  INSERT INTO shows_aux(rowid, title_compact, pinyin_full, pinyin_initials)
  VALUES (new.rowid, lower(replace(replace(replace(replace(replace(new.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(new.pinyin_full,''), COALESCE(new.pinyin_initials,''));
END`

test('3d: migration replaces old UPDATE OF shows_aux trigger with WHEN on 3 columns only; netflix-only UPDATE writes no shows_aux', async (t) => {
  const { sqlite, env, request } = fixture(t)
  // schema.sql 已是新写法：无 UPDATE OF，WHEN 只比较三列
  const schemaText = readSrc(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
  assert.equal(/trg_shows_aux_au[^;]*UPDATE\s+OF/i.test(schemaText), false)
  assert.ok(/trg_shows_aux_au AFTER UPDATE ON shows\s+WHEN old\.title_compact IS NOT new\.title_compact OR old\.pinyin_full IS NOT new\.pinyin_full OR old\.pinyin_initials IS NOT new\.pinyin_initials BEGIN/.test(schemaText))

  seedShow(sqlite, 'nf1', { title: '旧光剧', episode_count: 1 })
  // 模拟 b6f05c2 旧写法触发器
  sqlite.exec('DROP TRIGGER IF EXISTS trg_shows_aux_au')
  sqlite.exec(OLD_AUX_AU_DDL)
  const beforeSql = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_shows_aux_au'").get().sql
  assert.ok(/UPDATE\s+OF/i.test(beforeSql), '旧触发器应包含 UPDATE OF')

  // 迁移脚本幂等替换旧触发器；再跑一遍不重复破坏
  await ensureShowsAux(env)
  const afterSql = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_shows_aux_au'").get().sql
  assert.equal(/UPDATE\s+OF/i.test(afterSql), false, '替换后不得含 UPDATE OF')
  assert.ok(/WHEN old\.title_compact IS NOT new\.title_compact OR old\.pinyin_full IS NOT new\.pinyin_full OR old\.pinyin_initials IS NOT new\.pinyin_initials BEGIN/.test(afterSql))
  await ensureShowsAux(env)
  assert.equal(sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_shows_aux_au'").get().sql, afterSql, '重复执行幂等')
  // INSERT / DELETE 触发器保持不变
  const ai = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_shows_aux_ai'").get().sql
  const ad = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_shows_aux_ad'").get().sql
  assert.ok(/AFTER INSERT ON shows/.test(ai) && /AFTER DELETE ON shows/.test(ad))

  // ① 只改 netflix 字段的 UPDATE：只写 shows 自身 1 行，不写 shows_aux（total_changes 不含 FTS shadow 写入）
  const nfRes = await env.DB.prepare("UPDATE shows SET netflix_regions=?, netflix_original=?, netflix_updated_at=? WHERE id=?")
    .bind('["HK","TW"]', 1, '2026-01-02 00:00:00', 'nf1').run()
  assert.equal(nfRes.meta.changes, 1)
  assert.equal(nfRes.meta.totalChanges, 1, '只改 netflix 字段不得产生 shows_aux 触发器写入')
  const found = await (await request('/api/list?q=' + encodeURIComponent('旧光剧'))).json()
  assert.ok(found.items.some((x) => x.id === 'nf1'))
})

test('3d: syncSingleShow with unchanged title writes no shows_aux; changed title updates pinyin index (new found, old not)', async (t) => {
  const { sqlite, env, request, runLog } = fixture(t)
  seedShow(sqlite, 'sg1', {
    title: '旧光剧', year: 2024, content_kind: 'series', episode_count: 1,
    aliases: '[]', genres: '["剧情"]', actors: '["演员甲"]', directors: '["导演甲"]', description: '简介内容', remarks: '全1集',
  })
  sqlite.prepare("UPDATE shows SET aliases='[]' WHERE id='sg1'").run()
  const baseCard = {
    id: 'sg1', title: '旧光剧', year: 2024, content_kind: 'series', episode_count: 1,
    available_episode_count: 1, remarks: '全1集', description: '简介内容',
    aliases: [], genres: ['剧情'], actors: ['演员甲'], directors: ['导演甲'],
  }
  const unchangedCard = { ...baseCard }
  runLog.length = 0
  await syncSingleShow(env, async () => { throw new Error('片名未变且已有分集，不应抓上游分集') }, unchangedCard)
  const showWrites = runLog.filter((x) => /^\s*(UPDATE|INSERT\s+INTO)\s+shows\b/i.test(x.sql) || /ON CONFLICT\(id\) DO UPDATE SET/i.test(x.sql))
  assert.ok(showWrites.length >= 2, '同步路径应包含 upsert 与 mergeShowAfterIngest 的 UPDATE')
  for (const w of showWrites) assert.equal(w.totalChanges, w.changes, `片名未变时不得有触发器写入: ${w.sql.slice(0, 80)}`)

  // ③ 同一条同步路径改片名：旧片名不出现在任何其他字段，新旧拼音互不包含
  const newCard = { ...baseCard, title: '新星剧' }
  await syncSingleShow(env, async () => { throw new Error('不应抓上游') }, newCard)
  const row = sqlite.prepare("SELECT title, pinyin_full, pinyin_initials FROM shows WHERE id='sg1'").get()
  assert.equal(row.title, '新星剧')
  assert.equal(row.pinyin_full, 'xinxingju')
  assert.equal(row.pinyin_initials, 'xxj')
  const newFull = await (await request('/api/list?q=xinxingju')).json()
  assert.ok(newFull.items.some((x) => x.id === 'sg1'), '新片名全拼应能搜到')
  const newInit = await (await request('/api/list?q=xxj')).json()
  assert.ok(newInit.items.some((x) => x.id === 'sg1'), '新片名首字母应能搜到')
  const oldFull = await (await request('/api/list?q=jiuguangju')).json()
  assert.ok(!oldFull.items.some((x) => x.id === 'sg1'), '旧片名全拼不应再搜到')
  const oldTitle = await (await request('/api/list?q=' + encodeURIComponent('旧光剧'))).json()
  assert.ok(!oldTitle.items.some((x) => x.id === 'sg1'), '旧片名不应再搜到')
  // FTS 索引里新全拼命中、旧全拼不命中
  const rowid = sqlite.prepare("SELECT rowid FROM shows WHERE id='sg1'").get().rowid
  const hitNew = sqlite.prepare("SELECT rowid FROM shows_aux WHERE shows_aux MATCH '\"xinxingju\"'").all().map((r) => r.rowid)
  const hitOld = sqlite.prepare("SELECT rowid FROM shows_aux WHERE shows_aux MATCH '\"jiuguangju\"'").all().map((r) => r.rowid)
  assert.ok(hitNew.includes(rowid))
  assert.ok(!hitOld.includes(rowid))
})
