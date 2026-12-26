import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { pinyinKeys } from '../worker/api/src/pinyin.js'
import { normalizeTitle, mergeKeyFor, showKeys, backfillShowKeys, mergeAllDuplicates, mergeShowAfterIngest, pickPrimary } from '../worker/api/src/show-merge.js'
import { kindsForCat, kindsForType, typeIdForKind, typeNameForKind } from '../worker/api/src/content-kind.js'
import { syncSingleShow } from '../worker/api/src/sync.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const TV_KEY = 'tv-secret'

function fixture(t, handleFetch = null) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const fetchLog = []
  const pending = []
  const env = {
    TVBOX_KEY: TV_KEY,
    KJ_SECRET: 'test-secret',
    CN_RELAY_URL: 'https://relay.example',
    CN_RELAY_KEY: 'relay-secret',
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              sql, args,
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
      async batch(stmts) {
        sqlite.exec('BEGIN')
        try {
          const out = stmts.map((st) => ({ meta: { changes: sqlite.prepare(st.sql).run(...st.args).changes }, results: [] }))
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
  return { sqlite, env, request, fetchLog, pending }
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
  sqlite.prepare('UPDATE shows SET pinyin_full=?, pinyin_initials=?, merge_key=? WHERE id=?')
    .run(keys.pinyin_full, keys.pinyin_initials, keys.merge_key, id)
  for (let i = 0; i < Number(row.episode_count || 0); i++) {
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

test('pinyin keys: full pinyin + initials, full/half width and punctuation normalization', () => {
  assert.deepEqual(pinyinKeys('繁花'), { full: 'fanhua', initials: 'fh' })
  assert.deepEqual(pinyinKeys('庆余年'), { full: 'qingyunian', initials: 'qyn' })
  assert.deepEqual(pinyinKeys('音乐缘计划 第2季'), { full: 'yinyueyuanjihuadi2ji', initials: 'yyjhd2j' })
  assert.equal(normalizeTitle('繁 花！'), '繁花')
  assert.equal(normalizeTitle('繁　花'), '繁花')
  assert.equal(normalizeTitle('ＡＢＣ·剧'), 'abc剧')
  assert.equal(mergeKeyFor('繁花', 2023, 'series'), mergeKeyFor('繁 花！', '2023', 'short_drama'))
  assert.notEqual(mergeKeyFor('繁花', 2023, 'series'), mergeKeyFor('繁花', 2024, 'series'))
  assert.notEqual(mergeKeyFor('繁花', 2023, 'series'), mergeKeyFor('繁花', 2023, 'movie'))
  assert.equal(mergeKeyFor('繁花', null, 'series'), '')
  assert.equal(mergeKeyFor('', 2023, 'series'), '')
})

test('classification table is shared and maps every upstream kind consistently', () => {
  assert.equal(typeIdForKind('series'), 1)
  assert.equal(typeIdForKind('short_drama'), 1)
  assert.equal(typeIdForKind('movie'), 2)
  assert.equal(typeIdForKind('anime'), 3)
  assert.equal(typeIdForKind('variety'), 4)
  assert.equal(typeIdForKind('documentary'), 4)
  assert.equal(typeIdForKind('sports'), 4)
  assert.equal(typeNameForKind('sports'), '综艺')
  assert.deepEqual(kindsForType('4'), ['variety', 'documentary', 'sports'])
  assert.deepEqual(kindsForCat('variety'), ['variety', 'documentary', 'sports'])
  assert.deepEqual(kindsForCat('tv'), ['series', 'short_drama'])
  assert.equal(kindsForCat('unknown'), null)
})

test('TVBox + /api/list full-pinyin search: fh / fanhua / fanh all find 繁花, ignores case and spaces, exact totals, title direct first', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  seedShow(sqlite, 'fanhua', { title: '繁花', heat_value: 10, episode_count: 1 })
  seedShow(sqlite, 'fanhua2', { title: '繁花似锦', heat_value: 90, episode_count: 1 })
  seedShow(sqlite, 'other', { title: '其他剧', actors: '["繁花"]', heat_value: 100, episode_count: 1 })

  for (const wd of ['fh', 'fanhua', 'fanh', 'Fan Hua', 'FANHUA']) {
    const body = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=${encodeURIComponent(wd)}`)).json()
    const names = body.list.map((item) => item.vod_name)
    assert.ok(names.includes('繁花'), `${wd} 必须搜到繁花: ${names}`)
    assert.equal(body.total, names.length, `${wd} total 与结果一致`)
    assert.equal(body.pagecount, Math.ceil(body.total / 60))
  }

  const direct = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=${encodeURIComponent('繁花')}`)).json()
  assert.deepEqual(direct.list.map((item) => item.vod_name), ['繁花似锦', '繁花', '其他剧'], '片名直中在前，组内按原热度排序')
  assert.equal(direct.total, 3)
  assert.equal(direct.pagecount, 1)

  const pinyinOnly = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=fanhua`)).json()
  assert.deepEqual(pinyinOnly.list.map((item) => item.vod_name), ['繁花似锦', '繁花'])
  assert.equal(pinyinOnly.total, 2)

  const apiList = await (await request('/api/list?q=fanh&limit=10&page=1')).json()
  assert.deepEqual(apiList.items.map((item) => item.title), ['繁花似锦', '繁花'])
  assert.equal(apiList.total, null)
  assert.equal(apiList.hasMore, false)
  assert.equal(fetchLog.length, 0)
})

test('pinyin hits count toward pagecount and total across pages', async (t) => {
  const { sqlite, request } = fixture(t)
  for (let i = 0; i < 62; i++) {
    seedShow(sqlite, `fh-${String(i).padStart(2, '0')}`, { title: `繁花第${i}部`, heat_value: 1000 - i, episode_count: 1 })
  }
  const p1 = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=fanhua&pg=1`)).json()
  assert.equal(p1.total, 62)
  assert.equal(p1.pagecount, 2)
  assert.equal(p1.list.length, 60)
  const p2 = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=fanhua&pg=2`)).json()
  assert.equal(p2.total, 62)
  assert.equal(p2.pagecount, 2)
  assert.equal(p2.list.length, 2)
  assert.equal(new Set([...p1.list, ...p2.list].map((item) => item.vod_id)).size, 62)
})

test('duplicate merge: normalized title + same non-null year + same kind; primary keeps more episodes, lines appended with renamed conflicts, old ids resolve', async (t) => {
  const { sqlite, env, request, fetchLog } = fixture(t)
  // 主条目：集数更多
  seedShow(sqlite, 'p1', { title: '繁花', year: 2023, content_kind: 'series', episode_count: 2, fetched_at: '2026-01-01T00:00:00.000Z', heat_value: 50 })
  seedSource(sqlite, { show: 'p1', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/p1-hongniu-0.m3u8' })
  seedSource(sqlite, { show: 'p1', ep: 1, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/p1-hongniu-1.m3u8' })
  // 副条目 1：规范化片名相同（空格+标点），同一年，集数更少；线路名与主条目重名
  seedShow(sqlite, 's1', { title: '繁 花！', year: 2023, content_kind: 'series', episode_count: 1, fetched_at: '2025-12-01T00:00:00.000Z', heat_value: 60 })
  seedSource(sqlite, { show: 's1', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/s1-hongniu-0.m3u8' })
  seedSource(sqlite, { show: 's1', ep: 0, provider: 'xinlang', label: '新浪资源', kind: 'mp4', url: 'https://media.example/s1-xinlang-0.mp4' })
  // 副条目 2：同年同分类同集数但入库更晚
  seedShow(sqlite, 's2', { title: '繁花', year: 2023, content_kind: 'series', episode_count: 2, fetched_at: '2026-02-01T00:00:00.000Z' })
  // 集数一样时保留入库更早的 tie-b
  seedShow(sqlite, 'tie-a', { title: '同名', year: 2024, content_kind: 'movie', episode_count: 1, fetched_at: '2026-01-01T00:00:00.000Z' })
  seedShow(sqlite, 'tie-b', { title: '同名！', year: 2024, content_kind: 'movie', episode_count: 1, fetched_at: '2025-12-01T00:00:00.000Z' })
  // 新聊斋：年份一条为空 → 不合并
  seedShow(sqlite, 'xlz-1', { title: '新聊斋', year: 2026, content_kind: 'series', episode_count: 2 })
  seedShow(sqlite, 'xlz-2', { title: '新聊斋', year: null, content_kind: 'series', episode_count: 1 })
  // 分类不同 → 不合并
  seedShow(sqlite, 'kind-a', { title: '鱿鱼游戏 第2季', year: 2024, content_kind: 'series', episode_count: 1 })
  seedShow(sqlite, 'kind-b', { title: '鱿鱼游戏 第2季', year: 2024, content_kind: 'variety', episode_count: 1 })
  // 进度/观看记录：副条目上更新的进度要迁移到主条目
  sqlite.prepare("INSERT INTO progress(device,show_id,idx,position,duration,updated) VALUES('dev-1','p1',0,10,100,'2026-01-01 00:00:00')").run()
  sqlite.prepare("INSERT INTO progress(device,show_id,idx,position,duration,updated) VALUES('dev-1','s1',1,30,100,'2026-02-01 00:00:00')").run()
  sqlite.prepare("INSERT INTO user_progress(user_id,show_id,idx,position,duration,updated_at) VALUES('u1','s1',1,30,100,'2026-02-01 00:00:00')").run()

  const backfill = await backfillShowKeys(env)
  assert.ok(backfill.updated >= 0)
  const dry = await mergeAllDuplicates(env, { dryRun: true })
  assert.equal(dry.groups.length, 2)
  const fanhuaGroup = dry.groups.find((group) => group.primary.id === 'p1')
  assert.ok(fanhuaGroup, 'p1 必须成为繁花组主条目')
  assert.deepEqual(fanhuaGroup.secondaries.map((row) => row.id).sort(), ['s1', 's2'])
  const tieGroup = dry.groups.find((group) => group.primary.id === 'tie-b')
  assert.ok(tieGroup, '同集数取入库更早的 tie-b 为主条目')

  const result = await mergeAllDuplicates(env)
  assert.equal(result.mergedGroups, 2)
  assert.equal(result.mergedShows, 3)

  const ids = sqlite.prepare('SELECT id FROM shows ORDER BY id').all().map((row) => row.id)
  assert.ok(ids.includes('p1') && ids.includes('tie-b'))
  assert.ok(!ids.includes('s1') && !ids.includes('s2') && !ids.includes('tie-a'))
  assert.ok(ids.includes('xlz-1') && ids.includes('xlz-2'), '年份为空的新聊斋保持两条')
  assert.ok(ids.includes('kind-a') && ids.includes('kind-b'), '分类不同不合并')

  const merges = sqlite.prepare('SELECT old_id, primary_id FROM show_merges ORDER BY old_id').all()
  assert.deepEqual(merges.map((row) => ({ ...row })), [
    { old_id: 's1', primary_id: 'p1' },
    { old_id: 's2', primary_id: 'p1' },
    { old_id: 'tie-a', primary_id: 'tie-b' },
  ])
  const mergedRows = sqlite.prepare("SELECT ep_idx,provider,label,origin_show_id,origin_label,url,kind FROM merged_sources WHERE show_id='p1' ORDER BY ep_idx, provider").all()
  assert.deepEqual(mergedRows.map((row) => ({ ...row })), [
    { ep_idx: 0, provider: 'hongniu', label: '红牛资源2', origin_show_id: 's1', origin_label: '红牛资源', url: 'https://media.example/s1-hongniu-0.m3u8', kind: 'hls' },
    { ep_idx: 0, provider: 'xinlang', label: '新浪资源', origin_show_id: 's1', origin_label: '新浪资源', url: 'https://media.example/s1-xinlang-0.mp4', kind: 'mp4' },
  ])

  const progress = sqlite.prepare("SELECT idx,position FROM progress WHERE device='dev-1' AND show_id='p1'").get()
  assert.deepEqual({ ...progress }, { idx: 1, position: 30 })
  const userProgress = sqlite.prepare("SELECT idx,position FROM user_progress WHERE user_id='u1' AND show_id='p1'").get()
  assert.deepEqual({ ...userProgress }, { idx: 1, position: 30 })

  // 列表/搜索只返回主条目
  const list = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?wd=${encodeURIComponent('繁花')}`)).json()
  assert.deepEqual(list.list.map((item) => item.vod_id), ['p1'])

  // 旧 id 详情返回主条目内容，线路含追加线路与重名编号
  const detail = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?ac=detail&ids=s1`)).json()
  assert.equal(detail.list.length, 1)
  const item = detail.list[0]
  assert.equal(item.vod_id, 'p1')
  assert.equal(item.vod_name, '繁花')
  assert.equal(item.vod_score, '')
  const from = item.vod_play_from.split('$$$')
  assert.deepEqual(from, ['默认', '红牛资源', '红牛资源2', '新浪资源'])
  const groups = item.vod_play_url.split('$$$')
  assert.equal(groups[1].split('#')[0], '第1集$https://zhuiju.dpdns.org/tv/tv-secret/play/p1/0/' + encodeURIComponent('hongniu|红牛资源') + '.m3u8')
  assert.ok(groups[2].split('#')[0].endsWith('.m3u8'))
  assert.ok(groups[2].split('#')[0].includes(encodeURIComponent('hongniu|红牛资源2')))
  assert.ok(groups[3].split('#')[0].endsWith('.mp4'))
  assert.ok(groups[3].split('#')[0].includes(encodeURIComponent('xinlang|新浪资源')))

  // 旧 id 请求 /api/show 返回主条目
  const apiShow = await (await request('/api/show?id=s2')).json()
  assert.equal(apiShow.id, 'p1')

  // 追加线路可直接播放（命中 merged_sources 已验证直链，不探测上游）
  const mergedPlay = await request(`/tv/${TV_KEY}/play/p1/0/${encodeURIComponent('hongniu|红牛资源2')}.m3u8`)
  assert.equal(mergedPlay.status, 302)
  assert.equal(mergedPlay.headers.get('location'), 'https://media.example/s1-hongniu-0.m3u8')
  // 旧 id 播放映射到主条目
  const oldPlay = await request(`/tv/${TV_KEY}/play/s1/0/default.m3u8`)
  assert.equal(oldPlay.status, 302)
  assert.equal(oldPlay.headers.get('location'), 'https://media.example/p1-hongniu-0.m3u8')
  assert.equal(fetchLog.length, 0)

  // 新入库数据按同规则合并
  seedShow(sqlite, 'new-dup', { title: '繁花', year: 2023, content_kind: 'series', episode_count: 1, fetched_at: '2026-03-01T00:00:00.000Z' })
  const primary = await mergeShowAfterIngest(env, 'new-dup')
  assert.equal(primary, 'p1')
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM shows WHERE id='new-dup'").get().n, 0)
  assert.equal(sqlite.prepare("SELECT primary_id FROM show_merges WHERE old_id='new-dup'").get().primary_id, 'p1')

  // syncSingleShow 新入库同组条目同样合并进主条目
  const card = { id: 'new-dup-2', title: '繁花', year: 2023, content_kind: 'series', episode_count: 1, available_episode_count: 1 }
  const synced = await syncSingleShow(env, async (path) => {
    if (path.includes('/episodes')) return { episodes: [{ number: 1, title: '正片', token: 'tok-1' }], pagination: { has_more: false } }
    return { catalog: { title: '繁花', description: '简介' } }
  }, card)
  assert.equal(synced.id, 'p1')
  assert.equal(synced.mergedInto, 'p1')
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM shows WHERE id='new-dup-2'").get().n, 0)
  assert.equal(sqlite.prepare("SELECT primary_id FROM show_merges WHERE old_id='new-dup-2'").get().primary_id, 'p1')
})

test('pickPrimary prefers more episodes, then earlier ingest time, then id', () => {
  const rows = [
    { id: 'b', ep_count: 2, fetched_at: '2025-12-01T00:00:00.000Z' },
    { id: 'a', ep_count: 2, fetched_at: '2025-12-01T00:00:00.000Z' },
    { id: 'c', ep_count: 3, fetched_at: '2026-05-01T00:00:00.000Z' },
  ]
  assert.equal(pickPrimary(rows).id, 'c')
  assert.equal(pickPrimary(rows.filter((row) => row.id !== 'c')).id, 'a')
})

test('play URL suffix follows real format, caches detection, and old .m3u8 / new .mp4 both redirect to same media', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  seedShow(sqlite, 'fmt', { episode_count: 2 })
  seedSource(sqlite, { show: 'fmt', ep: 0, provider: 'bytevod-lv3', label: '1080P-官方S', kind: 'mp4', url: 'https://media.example/fmt-0.mp4', quality: 1080 })
  seedSource(sqlite, { show: 'fmt', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/fmt-0.m3u8', quality: 0 })
  seedSource(sqlite, { show: 'fmt', ep: 1, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/fmt-1.m3u8', quality: 0 })

  // 第 1 集默认线路按已落盘 1080P mp4 推断为 .mp4；第 2 集只有 hls → .m3u8
  const detail = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?ac=detail&ids=fmt`)).json()
  const item = detail.list[0]
  const groups = item.vod_play_url.split('$$$')
  const defaultEps = groups[0].split('#')
  assert.ok(defaultEps[0].endsWith('/play/fmt/0/default.mp4'), defaultEps[0])
  assert.ok(defaultEps[1].endsWith('/play/fmt/1/default.m3u8'), defaultEps[1])

  // 旧 .m3u8 与新 .mp4 都 302 到同一视频
  const oldUrl = await request(`/tv/${TV_KEY}/play/fmt/0/default.m3u8`)
  assert.equal(oldUrl.status, 302)
  assert.equal(oldUrl.headers.get('location'), 'https://media.example/fmt-0.mp4')
  const newUrl = await request(`/tv/${TV_KEY}/play/fmt/0/default.mp4`)
  assert.equal(newUrl.status, 302)
  assert.equal(newUrl.headers.get('location'), 'https://media.example/fmt-0.mp4')

  // 格式判断结果已缓存
  const cached = sqlite.prepare("SELECT ext FROM play_format_cache WHERE show_id='fmt' AND ep_idx=0 AND line_key='default'").get()
  assert.equal(cached.ext, 'mp4')

  // 即使 sources 已清空，详情仍从缓存返回 .mp4（不再探测上游）
  sqlite.prepare("DELETE FROM sources WHERE show_id='fmt'").run()
  const detailAfter = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?ac=detail&ids=fmt`)).json()
  const defaultAfter = detailAfter.list[0].vod_play_url.split('$$$')[0].split('#')
  assert.ok(defaultAfter[0].endsWith('/play/fmt/0/default.mp4'), defaultAfter[0])
  assert.ok(defaultAfter[1].endsWith('/play/fmt/1/default.m3u8'), defaultAfter[1])
  assert.equal(fetchLog.length, 0)
})

test('explicit line format cache and /tv/lines playUrl suffix match real media format', async (t) => {
  const rawLines = [
    { provider_id: 'official-m', label: '1080P-官方M', url: 'https://media.example/m.mp4' },
    { provider_id: 'hongniu', label: '红牛资源', url: 'https://media.example/h.m3u8' },
  ]
  const { sqlite, request, env, fetchLog } = fixture(t, async (input) => {
    const url = new URL(input)
    if (url.hostname === 'kanju32.com' && url.pathname.startsWith('/v1/playback/resolve/')) {
      return Response.json({ current_episode: { episode_number: 1 }, line_options: rawLines })
    }
    if (url.hostname === 'media.example') {
      if (url.pathname.endsWith('.m3u8')) {
        return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttps://media.example/seg.ts\n#EXT-X-ENDLIST\n', { headers: { 'access-control-allow-origin': '*', 'content-type': 'application/vnd.apple.mpegurl' } })
      }
      if (url.pathname.endsWith('.ts')) {
        const ts = new Uint8Array(2048)
        for (const offset of [0, 188, 376]) { ts[offset] = 0x47; ts[offset + 3] = 0x10 }
        return new Response(ts, { headers: { 'access-control-allow-origin': '*', 'content-type': 'video/mp2t' } })
      }
      if (url.pathname.endsWith('.mp4')) {
        const mp4 = new Uint8Array(2048)
        mp4.set(new TextEncoder().encode('ftyp'), 4)
        return new Response(mp4, { headers: { 'access-control-allow-origin': '*', 'content-type': 'video/mp4' } })
      }
    }
    return new Response(null, { status: 404 })
  })
  delete env.CN_RELAY_URL
  seedShow(sqlite, 'linefmt', { episode_count: 1 })
  seedSource(sqlite, { show: 'linefmt', ep: 0, provider: 'official-m', label: '1080P-官方M', kind: 'mp4', url: 'https://media.example/m.mp4', quality: 1080 })

  const lines = await (await request(`/tv/${TV_KEY}/lines?show=linefmt&ep=0`)).json()
  const byKey = new Map(lines.options.map((option) => [option.lineKey, option]))
  assert.ok(byKey.get('official-m|1080P-官方M').playUrl.endsWith('.mp4'))
  assert.ok(byKey.get('hongniu|红牛资源').playUrl.endsWith('.m3u8'))

  const play = await request(`/tv/${TV_KEY}/play/linefmt/0/${encodeURIComponent('hongniu|红牛资源')}.m3u8`)
  assert.equal(play.status, 302)
  assert.equal(play.headers.get('location'), 'https://media.example/h.m3u8')
  const cached = sqlite.prepare("SELECT ext FROM play_format_cache WHERE show_id='linefmt' AND ep_idx=0 AND line_key=?").get('hongniu|红牛资源')
  assert.equal(cached.ext, 'm3u8')
  assert.ok(fetchLog.some((url) => url.includes('/v1/playback/resolve/')))
})

test('probe failure keeps original suffix: no usable sources → default stays .m3u8', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  seedShow(sqlite, 'nofmt', { episode_count: 1 })
  seedSource(sqlite, { show: 'nofmt', ep: 0, provider: 'dead', label: '坏线路', kind: 'mp4', url: 'https://media.example/dead.mp4', status: 'http_403' })
  const detail = await (await request(`/tv/${TV_KEY}/api.php/provide/vod?ac=detail&ids=nofmt`)).json()
  assert.ok(detail.list[0].vod_play_url.split('$$$')[0].endsWith('/play/nofmt/0/default.m3u8'))
  assert.equal(fetchLog.length, 0)
})
