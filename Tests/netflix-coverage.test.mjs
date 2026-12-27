import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import {
  NETFLIX_REGIONS, NETFLIX_TOP10_REGIONS, NETFLIX_TOP10_COUNTRY_REGIONS, NETFLIX_REGION_NAMES,
  libraryContentKindMatches, cleanTitleQueries, saveNetflixTop10Week, saveNetflixTmdbMap,
  weekPeriodFromEnd, isValidIsoDate,
} from '../worker/api/src/netflix.js'
import { titlesEquivalent, findLibraryCandidatesByTmdbTitles, confirmRoundTripByOwnTitle, chooseLibraryRowForEntry } from '../worker/api/src/netflix-match.js'
import { NETFLIX_SHOW_MANUAL_MAP, manualTmdbForShow } from '../worker/api/src/netflix-show-manual-map.js'
import {
  linkLibraryShowsTmdb, relinkCurrentTop10, autoIngestMissingWeekly, makeSqlRunner, buildLibraryTmdbIndex, ALL_LIBRARY_SQL,
} from '../scripts/sync-netflix.mjs'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

function makeEnvDb(sqlite) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql, args,
            first: async () => sqlite.prepare(sql).get(...args) ?? null,
            all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
            run: async () => { const r = sqlite.prepare(sql).run(...args); return { meta: { changes: r.changes } } },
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
  }
}

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(read('worker/api/schema.sql'))
  sqlite.exec(read('worker/api/migrate-v5.sql'))
  const cacheStore = new Map()
  globalThis.caches = {
    default: {
      async match(req) { const hit = cacheStore.get(typeof req === 'string' ? req : req.url); return hit ? hit.clone() : null },
      async put(req, res) { cacheStore.set(typeof req === 'string' ? req : req.url, res.clone()) },
      async delete(req) { cacheStore.delete(typeof req === 'string' ? req : req.url) },
    },
  }
  const secret = 'test-sync-secret'
  const key = crypto.createHash('sha256').update(secret + ':sync').digest('hex').slice(0, 16)
  const env = { DB: makeEnvDb(sqlite), TVBOX_KEY: 'test-tv-key', KJ_SECRET: secret }
  t.after(() => sqlite.close())
  const request = (p, options) => worker.fetch(new Request(`https://zhuiju.dpdns.org${p}`, options), env, { waitUntil() {} })
  const admin = (p, method = 'POST', body = undefined) => request(p, {
    method, headers: { 'content-type': 'application/json', 'x-sync-key': key },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { sqlite, request, admin, env }
}

function insertShow(sqlite, id, extra = {}) {
  const row = {
    id, title: id, year: 2026, content_kind: 'series', poster: '', poster_hd: '',
    remarks: '', area: '', language: '', actors: '[]', directors: '[]', description: '',
    genres: '[]', episode_count: 8, available_episode_count: 8, heat_value: 10,
    updated_at: '2026-12-20', synced_at: '2026-12-20', fetched_at: '2026-12-20',
    tmdb_id: null, tmdb_media: '', netflix_regions: '', netflix_original: 0, netflix_updated_at: null,
    ...extra,
  }
  const cols = Object.keys(row)
  sqlite.prepare(`INSERT INTO shows(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]))
}

test('migrate-v17 新增 tmdb_media；周榜地区含 JP 为 7 地区 140 条而海报标识仍 5 地区', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE shows(id TEXT PRIMARY KEY, title TEXT, tmdb_id INTEGER); INSERT INTO shows(id,title) VALUES(\'a\',\'片\');')
  db.exec(read('worker/api/migrate-v17.sql'))
  assert.ok(db.prepare('PRAGMA table_info(shows)').all().some((r) => r.name === 'tmdb_media'))
  assert.equal(db.prepare('SELECT tmdb_media FROM shows WHERE id=?').get('a').tmdb_media, '')
  db.close()

  assert.deepEqual(NETFLIX_REGIONS, ['HK', 'TW', 'SG', 'KR', 'US'], '海报 N 标仍为 5 地，不加 JP')
  assert.deepEqual(NETFLIX_TOP10_REGIONS, ['GLOBAL', 'HK', 'TW', 'SG', 'KR', 'JP', 'US'])
  assert.ok(NETFLIX_TOP10_COUNTRY_REGIONS.includes('JP'))
  assert.equal(NETFLIX_REGION_NAMES.JP, '日本')
})

test('周榜原子替换支持含 JP 的 140 条，缺 JP 行拒绝且不动旧期；JP 不完整时 TSV 解析不选新周', async () => {
  const { sqlite, admin } = fixture({ after() {} })
  const period = weekPeriodFromEnd('2026-12-20')
  sqlite.prepare('INSERT INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(?,?,?,?,?)').run('2026-12-07', '2026-12-13', 'old', 1, 0)
  const mk = (withJp) => {
    const regions = withJp ? NETFLIX_TOP10_REGIONS : NETFLIX_TOP10_REGIONS.filter((r) => r !== 'JP')
    const entries = []
    for (const region of regions) for (const mediaType of ['movie', 'tv']) for (let rank = 1; rank <= 10; rank++) {
      entries.push({ region, mediaType, rank, netflixTitle: `${region}-${mediaType}-${rank}`, matchStatus: 'unmatched', tmdbId: 0, showId: null, inLibrary: false, displayTitle: 'D', poster: '' })
    }
    return { period: { weekStart: period.weekStart, weekEnd: period.weekEnd, label: period.label }, entries }
  }
  const bad = await admin('/api/admin/netflix/top10', 'POST', mk(false))
  assert.equal(bad.status, 400, '120 条缺 JP 必须拒绝')
  const ok = await admin('/api/admin/netflix/top10', 'POST', mk(true))
  assert.equal(ok.status, 200)
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM netflix_top10_entries').get().n, 140)
  const meta = await (await admin('/api/admin/netflix/top10', 'GET')).json()
  assert.equal(meta.rows.length, 140)
  assert.ok(meta.rows.some((r) => r.region === 'JP'))

  const { parseCountriesWeeklyTsv } = await import('../worker/api/src/netflix.js')
  const rows = ['country_name\tcountry_iso2\tweek\tcategory\tweekly_rank\tshow_title\tseason_title\tcumulative_weeks_in_top_10']
  for (const code of ['HK', 'TW', 'SG', 'KR', 'US', 'JP']) {
    for (const [cat] of [['Films'], ['TV']]) {
      for (let rank = 1; rank <= 10; rank++) rows.push(`${code}\t${code}\t2026-12-20\t${cat}\t${rank}\tT-${code}-${cat}-${rank}\tN/A\t1`)
    }
  }
  // 新一周只有其他地区齐，JP 缺一条：含 JP 解析时不能选这一周
  for (const code of ['HK', 'TW', 'SG', 'KR', 'US']) {
    for (const cat of ['Films', 'TV']) for (let rank = 1; rank <= 10; rank++) rows.push(`${code}\t${code}\t2026-12-27\t${cat}\t${rank}\tT2\tN/A\t1`)
  }
  const parsed = parseCountriesWeeklyTsv(rows.join('\n'), { regions: NETFLIX_TOP10_COUNTRY_REGIONS })
  assert.equal(parsed.week_end, '2026-12-20')
  assert.equal(parsed.JP.movie.length, 10)
})

test('媒体命名空间 tmdb_media 优先于 content_kind；老数据 anime/documentary 剧场版或 1 集可两边试', () => {
  const animeMovie = { id: 'am1', title: '某剧场版', content_kind: 'anime', episode_count: 1, tmdb_media: 'movie' }
  assert.equal(libraryContentKindMatches('movie', animeMovie.content_kind, animeMovie), true)
  assert.equal(libraryContentKindMatches('tv', animeMovie.content_kind, animeMovie), false, '已有 tmdb_media=movie 后剧集榜不能再选它')

  const legacyAnime = { id: 'a2', title: 'EVA 新剧场版', content_kind: 'anime', episode_count: 1, tmdb_media: '' }
  assert.equal(libraryContentKindMatches('movie', 'anime', legacyAnime), true)
  assert.equal(libraryContentKindMatches('tv', 'anime', legacyAnime), true)
  const plainAnime = { id: 'a3', title: '某连载动漫', content_kind: 'anime', episode_count: 24, tmdb_media: '' }
  assert.equal(libraryContentKindMatches('movie', 'anime', plainAnime), false)
  assert.equal(libraryContentKindMatches('tv', 'movie', {}), false)
})

test('标题清洗与等价：去 EVA 前缀/国语后缀、统一全角冒号、简繁折叠、冒号主标题，不误判异片', () => {
  const qs = cleanTitleQueries('EVA 新世纪福音战士新剧场版1.11序（国语）')
  assert.ok(qs.some((q) => !q.includes('EVA')), `去前缀变体缺失：${JSON.stringify(qs)}`)
  assert.ok(qs.every((q) => !q.includes('国语')))
  assert.ok(cleanTitleQueries('潜伏6：暗界')[0].includes('潜伏6：暗界'))
  assert.equal(titlesEquivalent('信號', '信号'), true)
  assert.equal(titlesEquivalent('潜伏6：暗界', '潜伏6'), true)
  assert.equal(titlesEquivalent('潜伏5：暗界', '潜伏6'), false)
  assert.equal(titlesEquivalent('潜伏6：暗界', '潜伏6：另一个故事'), false)
  assert.equal(titlesEquivalent('名侦探柯南剧场版', '名侦探柯南：唐红的恋歌'), false, '系列统称剧场版不能靠主标题前缀配到具体某部剧场版')
})

test('2a 正向严规则：只认主名/原名/冒号主标题+短剧同年；仅别名撞名不自动写；信号由人工核实手动表生效', async () => {
  const signalId = 'av_eqfnx5IiE4uiZ8boXgaMwSt-illjl3B9X6KgQnqqRLoWzW0bU-3FnZucWYv7TVP3jfroy24kwPVTd-k'
  const shows = [
    { id: signalId, title: '信号', year: 2016, content_kind: 'series', tmdb_id: null },
    { id: 'lib-ins6', title: '潜伏6', year: 2026, content_kind: 'movie', tmdb_id: null },
    { id: 'lib-alt-only', title: '柳条人', year: 2026, content_kind: 'movie', tmdb_id: null },
    { id: 'lib-short', title: '神龙出渊', year: 2024, content_kind: 'short_drama', tmdb_id: null },
    { id: 'lib-amb', title: '同名剧', year: 2020, content_kind: 'series', tmdb_id: null },
    { id: 'lib-no-year', title: '发财日记', year: null, content_kind: 'movie', tmdb_id: null },
    { id: 'lib-movie-word', title: '名侦探柯南剧场版（国语）', year: 2018, content_kind: 'anime', episode_count: 1, tmdb_id: null },
  ]
  const searchMap = {
    'tv:信号': [{ id: 64840, name: '第二个信号', first_air_date: '2016-01-22', popularity: 80 }],
    'movie:潜伏6': [{ id: 1291595, title: '潜伏6：暗界', release_date: '2026-08-19', popularity: 50 }],
    'movie:柳条人': [{ id: 1195803, title: '编个丈夫', release_date: '2026-06-01', popularity: 50 }],
    'tv:神龙出渊': [{ id: 290123, name: '神龙出渊', first_air_date: '2025-03-01', popularity: 50 }],
    'movie:发财日记': [{ id: 796120, title: '发财日记', release_date: '2021-02-01' }],
    'movie:名侦探柯南剧场版': [{ id: 438058, title: '名侦探柯南：唐红的恋歌', release_date: '2017-04-15' }],
    'tv:同名剧': [
      { id: 111, name: '同名剧', first_air_date: '2020-01-01', popularity: 50 },
      { id: 222, name: '同名剧', first_air_date: '2020-06-01', popularity: 40 },
    ],
  }
  const details = {
    'tv/64840': { name: '第二个信号', original_name: '시그널', first_air_date: '2016-01-22', alternative_titles: { results: [{ title: '信號' }] } },
    'movie/1291595': { title: '潜伏6：暗界', original_title: 'Insidious: Out of the Further', release_date: '2026-08-19' },
    'movie/1195803': { title: '编个丈夫', original_title: 'Wicker', release_date: '2026-06-01', alternative_titles: { titles: [{ title: '柳条人' }] } },
    'tv/290123': { name: '神龙出渊', original_name: '神龙出渊', first_air_date: '2025-03-01' },
    'movie/796120': { title: '发财日记', original_title: '发财日记', release_date: '2021-02-01' },
    'movie/438058': { title: '名侦探柯南：唐红的恋歌', original_title: '名探偵コナン から紅の恋歌', release_date: '2017-04-15' },
    'tv/111': { name: '同名剧', first_air_date: '2020-01-01' },
    'tv/222': { name: '同名剧', first_air_date: '2020-06-01' },
  }
  let lastQuery = ''
  const tmdbGetImpl = async (pathname, query) => {
    if (pathname.startsWith('/search/')) { lastQuery = query.query; return { results: searchMap[pathname.split('/')[2] + ':' + lastQuery] || [] } }
    return details[pathname.slice(1)] || { name: '无关', alternative_titles: { results: [] } }
  }
  const res = await linkLibraryShowsTmdb(shows, { tmdbGetImpl, concurrency: 3 })
  const lSignal = res.links.find((l) => l.id === signalId)
  assert.ok(lSignal)
  assert.equal(lSignal.tmdbId, 64840)
  assert.equal(lSignal.tmdbMedia, 'tv')
  assert.equal(lSignal.source, 'manual-show-map')

  const lIns = res.links.find((l) => l.id === 'lib-ins6')
  assert.ok(lIns)
  assert.equal(lIns.tmdbId, 1291595)
  assert.equal(lIns.tmdbMedia, 'movie')

  assert.equal(res.links.some((l) => l.id === 'lib-alt-only'), false, '仅别名撞名、主名不同绝不自动写库')
  assert.equal(res.links.some((l) => l.id === 'lib-short'), false, '短剧跨年同名不自动写库')
  assert.equal(res.links.some((l) => l.id === 'lib-amb'), false, '多候选绝不自动写')
  assert.equal(res.links.some((l) => l.id === 'lib-no-year'), false, '库内无年份行不自动写库（即使搜索结果看似唯一）')
  assert.equal(res.links.some((l) => l.id === 'lib-movie-word'), false, 'XX剧场版统称不能自动配到具体某部剧场版')
})

test('2a 手动片库对照表独立于英文名表，EVA 15137 生效；反向候选+双向确认与季剧选择', async () => {
  const evaShowId = 'av_SqsKvO731-gs0xwHWhTz0rGd6DCmZ2JO6nj4XOi35QnTAp2gyz_o4hGsJrAfghiJpHyteUhDBb5oouU'
  assert.ok(NETFLIX_SHOW_MANUAL_MAP[evaShowId])
  assert.deepEqual(manualTmdbForShow({ id: evaShowId }), { tmdbId: 15137, mediaType: 'movie' })
  const res = await linkLibraryShowsTmdb([{ id: evaShowId, title: 'EVA 新世纪福音战士新剧场版1.11序', year: 2007, content_kind: 'movie', tmdb_id: null }], {
    tmdbGetImpl: async () => ({ results: [] }),
  })
  assert.equal(res.links.length, 1)
  assert.equal(res.links[0].tmdbId, 15137)
  assert.equal(res.links[0].tmdbMedia, 'movie')

  const libraryRows = [
    { id: 'cand-a', title: '潜伏6', year: 2026, content_kind: 'movie', tmdb_id: null, heat_value: 20 },
    { id: 'cand-bad-year', title: '潜伏6', year: 2010, content_kind: 'movie', tmdb_id: null, heat_value: 99 },
  ]
  const cands = findLibraryCandidatesByTmdbTitles({ tmdbTitles: ['潜伏6：暗界', '潜伏6'], year: 2026, mediaType: 'movie' }, libraryRows)
  assert.deepEqual(cands.map((c) => c.id), ['cand-a'])
  assert.equal(confirmRoundTripByOwnTitle(libraryRows[0], { results: [{ id: 1291595, title: '潜伏6：暗界', release_date: '2026-08-19' }] }, 1291595, 'movie'), true)
  assert.equal(confirmRoundTripByOwnTitle(libraryRows[0], { results: [{ id: 1291595, title: '潜伏6', release_date: '2026-08-19' }, { id: 999, title: '潜伏6', release_date: '2026-03-01' }] }, 1291595, 'movie'), false)

  const seasonRows = [
    { id: 's1', title: '示例剧 第1季', content_kind: 'series', tmdb_id: 999 },
    { id: 's2', title: '示例剧 第二季', content_kind: 'series', tmdb_id: 999 },
  ]
  const idx = buildLibraryTmdbIndex(seasonRows)
  assert.equal(chooseLibraryRowForEntry(idx.tv.get(999), 'tv', { seasonNumber: 2 }).id, 's2', '季剧选对应季 show_id')
})

test('接口 inLibrary 对「0 集可播」与错误命名空间返回暂无片源，并返回 playableCount 与 JP 列表', async (t) => {
  const { sqlite, request } = fixture(t)
  insertShow(sqlite, 'm-anime', { title: '动漫剧场版', content_kind: 'anime', tmdb_id: 777, tmdb_media: 'movie' })
  insertShow(sqlite, 'zero-play', { title: '零可播剧', content_kind: 'series', tmdb_id: 888, tmdb_media: 'tv', available_episode_count: 0 })
  insertShow(sqlite, 'ok-show', { title: '正常剧', content_kind: 'series', tmdb_id: 888, tmdb_media: 'tv' })
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run('m-anime', 0, 1, '正片', 'tok-m')
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run('zero-play', 0, 1, '第1集', '')
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run('ok-show', 0, 1, '第1集', 'tok-ok')
  const period = weekPeriodFromEnd('2026-12-20')
  sqlite.prepare('INSERT INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(?,?,?,?,?)').run(period.weekStart, period.weekEnd, period.label, 1, 4)
  const ins = sqlite.prepare('INSERT INTO netflix_top10_entries(week_start,week_end,region,media_type,rank,netflix_title,match_status,tmdb_id,show_id,in_library,display_title,poster,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
  ins.run(period.weekStart, period.weekEnd, 'JP', 'movie', 1, 'Anime Movie', 'matched', 777, 'm-anime', 1, 'Anime Movie', '', 1)
  ins.run(period.weekStart, period.weekEnd, 'HK', 'tv', 1, 'Zero Play', 'matched', 888, 'zero-play', 1, 'Zero Play', '', 1)
  ins.run(period.weekStart, period.weekEnd, 'HK', 'tv', 2, 'Wrong Namespace', 'matched', 777, 'm-anime', 1, 'Wrong NS', '', 1)
  ins.run(period.weekStart, period.weekEnd, 'HK', 'tv', 3, 'Ok Show', 'matched', 888, 'ok-show', 1, 'Ok Show', '', 1)

  const top = await (await request('/api/netflix/top10')).json()
  assert.deepEqual(top.regions.map((r) => r.code), NETFLIX_TOP10_REGIONS)
  assert.equal(top.lists.JP.movie[0].inLibrary, true)
  assert.equal(top.lists.JP.movie[0].showId, 'm-anime')
  assert.equal(top.lists.JP.movie[0].title, '动漫剧场版')
  assert.equal(top.lists.HK.tv[0].inLibrary, false, '0 集可播算暂无片源')
  assert.equal(top.lists.HK.tv[0].showId, null)
  assert.equal(top.lists.HK.tv[0].playableCount, 0)
  assert.equal(top.lists.HK.tv[1].inLibrary, false, 'tmdb_media=movie 的行不能进剧集榜')
  assert.equal(top.lists.HK.tv[2].inLibrary, true)
  assert.equal(top.lists.HK.tv[2].playableCount, 1)
})

test('3. 每日重算 relinkCurrentTop10 立刻把新写入的 tmdb_id 反映到当周榜，不改条目总数/周期', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nfx-relink-test-'))
  const file = path.join(dir, 'preview.sqlite')
  const initDb = new DatabaseSync(file)
  initDb.exec(read('worker/api/schema.sql'))
  const period = weekPeriodFromEnd('2026-12-20')
  initDb.prepare('INSERT INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(?,?,?,?,?)').run(period.weekStart, period.weekEnd, period.label, 1, 140)
  const ins = initDb.prepare('INSERT INTO netflix_top10_entries(week_start,week_end,region,media_type,rank,netflix_title,match_status,tmdb_id,show_id,in_library,display_title,poster,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
  for (const region of NETFLIX_TOP10_REGIONS) for (const mt of ['movie', 'tv']) for (let rank = 1; rank <= 10; rank++) {
    ins.run(period.weekStart, period.weekEnd, region, mt, rank, `Title ${region} ${mt} ${rank}`, 'matched', 555001, null, 0, `Title ${region} ${mt} ${rank}`, 'p.jpg', 1)
  }
  initDb.close()

  // 库内新增一行对上 tmdb_id=555001（tmdb_media=movie），调用脚本重算后当前周榜立刻关联
  const runner = makeSqlRunner({ dbName: 'local', sqliteFile: file })
  runner.query('SELECT 1')
  runner.close()
  const seedDb = new DatabaseSync(file)
  seedDb.prepare("INSERT INTO shows(id,title,content_kind,tmdb_id,tmdb_media,year,available_episode_count) VALUES('show-new-map','片库新名','movie',555001,'movie',2026,2)").run()
  seedDb.close()

  const relink = await relinkCurrentTop10({ dbName: 'local', sqliteFile: file, apply: true, onLog: () => {} })
  assert.equal(relink.relinked, 140)
  assert.equal(relink.linkedCount, 70, '7 个地区 movie 槽位全部命中')
  {
    const checkDb = new DatabaseSync(file)
    try {
      assert.equal(checkDb.prepare("SELECT COUNT(*) n FROM netflix_top10_entries WHERE show_id='show-new-map'").get().n, 70)
      assert.equal(checkDb.prepare("SELECT COUNT(*) n FROM netflix_top10_entries WHERE week_start=?").get(period.weekStart).n, 140)
      assert.equal(checkDb.prepare("SELECT display_title FROM netflix_top10_entries WHERE region='JP' AND media_type='movie' AND rank=1").get().display_title, '片库新名')
      assert.equal(checkDb.prepare("SELECT show_id FROM netflix_top10_entries WHERE region='HK' AND media_type='tv' AND rank=1").get().show_id, null)
    } finally {
      checkDb.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('4. autoIngestMissingWeekly：原站 q 搜索+名字年份核对+现有流程入库写 tmdb_id，去重且每周最多 60 条', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nfx-ingest-test-'))
  const file = path.join(dir, 'preview.sqlite')
  const initDb = new DatabaseSync(file)
  initDb.exec(read('worker/api/schema.sql'))
  initDb.close()
  const runner = makeSqlRunner({ dbName: 'local', sqliteFile: file })
  const charts = {}
  for (const r of NETFLIX_TOP10_REGIONS) charts[r] = { movie: [], tv: [] }
  charts.GLOBAL.movie.push({ rank: 1, netflix_title: 'Alpha Film', tmdb_id: 555001, in_library: 0, display_title: '测试甲片', poster: '' })
  charts.HK.movie.push({ rank: 2, netflix_title: 'Alpha Film', tmdb_id: 555001, in_library: 0, display_title: '测试甲片', poster: '' })
  // 另一个同周目标在测试第二轮用于检验 60 条周上限
  const enriched2 = JSON.parse(JSON.stringify(charts))

  const tmdbGetImpl = async (pathname) => {
    if (pathname === '/movie/555001') return { title: '测试甲片', release_date: '2025-05-01' }
    if (pathname === '/movie/555002') return { title: '测试乙片', release_date: '2025-06-01' }
    if (pathname === '/movie/555003') return { title: '测试丙片', release_date: '2025-07-01' }
    return { title: '其他', release_date: '2025-01-01' }
  }
  const fetchUpstream = async (p) => {
    if (p.startsWith('/v1/browse/catalog?')) {
      const q = new URL(p, 'https://kanju32.com').searchParams.get('q')
      if (q === '测试甲片') {
        return { cards: [
          { id: 'wrong-year', title: '测试甲片', year: 2010, content_kind: 'movie', episode_count: 1, available_episode_count: 1, heat_value: 999 },
          { id: 'up-alpha', title: '测试甲片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1, heat_value: 10 },
        ] }
      }
      if (q === '测试乙片') return { cards: [{ id: 'up-beta', title: '测试乙片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }] }
      if (q === '测试丙片') return { cards: [{ id: 'up-gamma', title: '测试丙片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }] }
      return { cards: [] }
    }
    if (p === '/v1/catalog/up-alpha') return { id: 'up-alpha', title: '测试甲片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1, poster_url: 'p1.jpg' }
    if (p.startsWith('/v1/catalog/up-alpha/episodes')) return { episodes: [{ number: 1, title: '正片', token: 'tok-alpha' }], pagination: { has_more: false, offset: 0, limit: 48 } }
    if (p === '/v1/catalog/up-gamma') return { id: 'up-gamma', title: '测试丙片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }
    if (p.startsWith('/v1/catalog/up-gamma/episodes')) return { episodes: [{ number: 1, title: '正片', token: 'tok-gamma' }], pagination: { has_more: false, offset: 0, limit: 48 } }
    if (p === '/v1/catalog/up-beta') return { id: 'up-beta', title: '测试乙片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }
    if (p.startsWith('/v1/catalog/up-beta/episodes')) return { episodes: [{ number: 1, title: '正片', token: 'tok-beta' }], pagination: { has_more: false, offset: 0, limit: 48 } }
    throw new Error('unexpected upstream ' + p)
  }

  try {
    const first = await autoIngestMissingWeekly({ enrichedCharts: charts, weekStart: '2026-12-14', runner, apply: true, tmdbGetImpl, fetchUpstream, onLog: () => {} })
    assert.equal(first.ingested, 1, '两个地区同一 tmdb_id 去重只抓一次，错误年份 card 不抓')
    assert.equal(first.items[0].showId, 'up-alpha')
    assert.equal(charts.GLOBAL.movie[0].in_library, 1)
    assert.equal(charts.HK.movie[0].show_id, 'up-alpha')
    assert.equal(charts.HK.movie[0].in_library, 1)
    const stored = runner.query("SELECT tmdb_id,tmdb_media FROM shows WHERE id='up-alpha'")[0]
    assert.deepEqual({ ...stored }, { tmdb_id: 555001, tmdb_media: 'movie' })
    assert.equal(runner.query("SELECT COUNT(*) n FROM episodes WHERE show_id='up-alpha' AND token='tok-alpha'")[0].n, 1)
    assert.equal(runner.query("SELECT COUNT(*) n FROM shows WHERE id='wrong-year'")[0].n, 0)

    // 预置本周已用 59 条：再有两个目标时只能再补 1 条，随后额度归零不再抓
    runner.execSql("INSERT INTO meta(key,value) VALUES('netflix_auto_ingest_count:2026-12-14','59') ON CONFLICT(key) DO UPDATE SET value='59';")
    // 两个本周尚未入库的新目标（tmdb 555002 / 555003），额度仅剩 1 条 -> 只入库按顺序先命中的一个。
    enriched2.GLOBAL.movie = [
      { rank: 1, netflix_title: 'Beta Film', tmdb_id: 555002, in_library: 0, display_title: '测试乙片' },
      { rank: 2, netflix_title: 'Gamma Film', tmdb_id: 555003, in_library: 0, display_title: '测试丙片' },
    ]
    enriched2.HK.movie = []
    const capped = await autoIngestMissingWeekly({ enrichedCharts: enriched2, weekStart: '2026-12-14', runner, apply: true, tmdbGetImpl, fetchUpstream, onLog: () => {} })
    assert.equal(capped.ingested, 1)
    assert.equal(capped.usedAfter, 60)
    assert.equal(capped.items[0].showId, 'up-beta')
    const zero = await autoIngestMissingWeekly({ enrichedCharts: enriched2, weekStart: '2026-12-14', runner, apply: true, tmdbGetImpl, fetchUpstream, onLog: () => {} })
    assert.equal(zero.ingested, 0)
  } finally {
    runner.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Worker /api/admin/netflix/ingest 需鉴权、超 60 拒绝、本周计数到 60 时零上游请求直接返回 0', async (t) => {
  const { sqlite, admin, env } = fixture(t)
  const period = weekPeriodFromEnd('2026-12-20')
  sqlite.prepare('INSERT INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(?,?,?,?,?)').run(period.weekStart, period.weekEnd, period.label, 1, 0)
  const noAuth = await worker.fetch(new Request('https://zhuiju.dpdns.org/api/admin/netflix/ingest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), env, { waitUntil() {} })
  assert.equal(noAuth.status, 403)
  const tooMany = await admin('/api/admin/netflix/ingest', 'POST', { items: Array.from({ length: 61 }, (_, i) => ({ id: 'x' + i, tmdbId: 1000 + i, tmdbMedia: 'movie' })) })
  assert.equal(tooMany.status, 400)

  sqlite.prepare("INSERT INTO meta(key,value) VALUES('netflix_auto_ingest_count:' || ?, '60')").run(period.weekStart)
  let upstreamCalls = 0
  const origFetch = globalThis.fetch
  globalThis.fetch = async () => { upstreamCalls++; return new Response('{}', { status: 200 }) }
  t.after(() => { globalThis.fetch = origFetch })
  const res = await admin('/api/admin/netflix/ingest', 'POST', { items: [{ id: 'up-new', tmdbId: 999001, tmdbMedia: 'movie' }] })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.ingested, 0)
  assert.equal(upstreamCalls, 0)
})

test('Worker Netflix 并发补抓通过原子领取额度最多写入 60 条', async (t) => {
  const { sqlite, admin } = fixture(t)
  const period = weekPeriodFromEnd('2026-12-20')
  sqlite.prepare('INSERT INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(?,?,?,?,?)').run(period.weekStart, period.weekEnd, period.label, 1, 0)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes('/episodes?')) return new Response(JSON.stringify({ episodes: [{ number: 1, title: '正片', token: 'token' }], pagination: { has_more: false, offset: 0, limit: 48 } }), { status: 200 })
    const id = decodeURIComponent(new URL(url).pathname.split('/').pop())
    // 标题带 id，避免 60 部同名同年同分类影片按 0.1.16 合并规则并成 1 条（本用例只测并发额度）。
    return new Response(JSON.stringify({ id, title: '并发测试-' + id, year: 2026, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }), { status: 200 })
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const itemsA = Array.from({ length: 60 }, (_, i) => ({ id: 'concurrent-a-' + i, tmdbId: 900000 + i, tmdbMedia: 'movie' }))
  const itemsB = Array.from({ length: 60 }, (_, i) => ({ id: 'concurrent-b-' + i, tmdbId: 910000 + i, tmdbMedia: 'movie' }))
  const responses = await Promise.all([admin('/api/admin/netflix/ingest', 'POST', { items: itemsA }), admin('/api/admin/netflix/ingest', 'POST', { items: itemsB })])
  const bodies = await Promise.all(responses.map((response) => response.json()))
  assert.equal(bodies.reduce((sum, body) => sum + body.ingested, 0), 60)
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM shows WHERE tmdb_id IS NOT NULL').get().n, 60)
  assert.equal(Number(sqlite.prepare('SELECT value FROM meta WHERE key=?').get('netflix_auto_ingest_count:' + period.weekStart).value), 60)
})

test('Worker 补抓分集失败或 0 集可播不计成功、归还周额度', async (t) => {
  const { sqlite, admin } = fixture(t)
  const period = weekPeriodFromEnd('2026-12-20')
  sqlite.prepare('INSERT INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(?,?,?,?,?)').run(period.weekStart, period.weekEnd, period.label, 1, 0)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes('/catalog/bad-ep/episodes')) return new Response('upstream down', { status: 500 })
    if (url.includes('/catalog/empty-ep/episodes')) return new Response(JSON.stringify({ episodes: [], pagination: { has_more: false, offset: 0, limit: 48 } }), { status: 200 })
    if (url.includes('/catalog/good-ep/episodes')) return new Response(JSON.stringify({ episodes: [{ number: 1, title: '正片', token: 'tok-good' }], pagination: { has_more: false, offset: 0, limit: 48 } }), { status: 200 })
    const id = decodeURIComponent(new URL(url).pathname.split('/').pop())
    return new Response(JSON.stringify({ id, title: '分集失败测试', year: 2026, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }), { status: 200 })
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const res = await admin('/api/admin/netflix/ingest', 'POST', { items: [
    { id: 'bad-ep', tmdbId: 920001, tmdbMedia: 'movie' },
    { id: 'empty-ep', tmdbId: 920002, tmdbMedia: 'movie' },
    { id: 'good-ep', tmdbId: 920003, tmdbMedia: 'movie' },
  ] })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.ingested, 1)
  assert.deepEqual(body.ids, ['good-ep'])
  assert.equal(body.errors.length, 2)
  assert.equal(body.used, 1)
  assert.equal(Number(sqlite.prepare('SELECT value FROM meta WHERE key=?').get('netflix_auto_ingest_count:' + period.weekStart).value), 1, '失败的两条必须归还周额度')
  const linked = sqlite.prepare('SELECT id FROM shows WHERE tmdb_id IS NOT NULL').all().map((r) => r.id)
  assert.deepEqual(linked, ['good-ep'], '分集失败与 0 集可播都不得写入 tmdb_id')
  const emptyRow = sqlite.prepare("SELECT tmdb_id, tmdb_media FROM shows WHERE id='empty-ep'").get()
  assert.ok(emptyRow && emptyRow.tmdb_id == null && (emptyRow.tmdb_media == null || emptyRow.tmdb_media === ''), 'empty-ep 的 tmdb_id/tmdb_media 必须为空')
})

test('脚本直连库补抓分集失败不计成功、归还周额度', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nfx-ingest-fail-'))
  const file = path.join(dir, 'preview.sqlite')
  const initDb = new DatabaseSync(file)
  initDb.exec(read('worker/api/schema.sql'))
  initDb.close()
  const runner = makeSqlRunner({ dbName: 'local', sqliteFile: file })
  const charts = {}
  for (const r of NETFLIX_TOP10_REGIONS) charts[r] = { movie: [], tv: [] }
  charts.GLOBAL.movie.push({ rank: 1, netflix_title: 'Fail Film', tmdb_id: 555101, in_library: 0, display_title: '失败片', poster: '' })
  charts.GLOBAL.movie.push({ rank: 2, netflix_title: 'Empty Film', tmdb_id: 555102, in_library: 0, display_title: '空集片', poster: '' })
  const tmdbGetImpl = async (pathname) => (pathname === '/movie/555102' ? { title: '空集片', release_date: '2025-06-01' } : { title: '失败片', release_date: '2025-05-01' })
  const fetchUpstream = async (p) => {
    if (p.startsWith('/v1/browse/catalog?')) {
      const q = new URL(p, 'https://kanju32.com').searchParams.get('q')
      if (q === '空集片') return { cards: [{ id: 'up-empty', title: '空集片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }] }
      return { cards: [{ id: 'up-fail', title: '失败片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }] }
    }
    if (p === '/v1/catalog/up-fail') return { id: 'up-fail', title: '失败片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }
    if (p.startsWith('/v1/catalog/up-fail/episodes')) throw new Error('HTTP 500 upstream down')
    if (p === '/v1/catalog/up-empty') return { id: 'up-empty', title: '空集片', year: 2025, content_kind: 'movie', episode_count: 1, available_episode_count: 1 }
    if (p.startsWith('/v1/catalog/up-empty/episodes')) return { episodes: [], pagination: { has_more: false, offset: 0, limit: 48 } }
    throw new Error('unexpected upstream ' + p)
  }
  try {
    const r = await autoIngestMissingWeekly({ enrichedCharts: charts, weekStart: '2026-12-14', runner, apply: true, tmdbGetImpl, fetchUpstream, onLog: () => {} })
    assert.equal(r.ingested, 0)
    assert.equal(r.usedAfter, 0)
    assert.equal(r.errors.length, 2)
    assert.equal(charts.GLOBAL.movie[0].in_library, 0)
    assert.equal(charts.GLOBAL.movie[1].in_library, 0)
    assert.equal(runner.query("SELECT COUNT(*) n FROM shows WHERE tmdb_id IS NOT NULL OR (tmdb_media IS NOT NULL AND tmdb_media<>'')")[0].n, 0, '分集失败与 0 集可播都不得写 TMDB 映射')
    assert.equal(Number(runner.query("SELECT value FROM meta WHERE key='netflix_auto_ingest_count:2026-12-14'")[0]?.value || 0), 0)
  } finally {
    runner.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('renderAuditMarkdown 输出含日本地区与「待人工确认」清单（周榜名/TMDB id/片库候选 id 和标题）', async () => {
  const { renderAuditMarkdown } = await import('../scripts/sync-netflix.mjs')
  const audit = {
    summary: { label: 'L', weekStart: '2026-12-14', weekEnd: '2026-12-20', regions: NETFLIX_TOP10_REGIONS, totalEntries: 140, tmdbMatched: 130, tmdbUnmatched: 10, inLibrary: 100, tmdbMatchedNotInLibrary: 30, pendingManualCount: 1 },
    manualUsed: [],
    pendingManual: [{ positions: ['HK 电影 #3'], netflixTitle: 'Demo', seasonTitle: 'N/A', tmdbId: 123, reason: '多候选', candidates: [{ showId: 'cand1', title: '候选片', year: 2026 }] }],
    charts: { JP: { movie: [], tv: [] } },
  }
  const md = renderAuditMarkdown(audit)
  assert.ok(md.includes('日本'))
  assert.ok(md.includes('待人工确认'))
  assert.ok(md.includes('cand1') && md.includes('候选片') && md.includes('123'))
})

test('2b 反向匹配端到端：周榜 tmdb_id 通过港台译名+双向确认找到无 tmdb_id 片库行并写回 tmdb_id/tmdb_media', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nfx-weekly-reverse-test-'))
  const file = path.join(dir, 'preview.sqlite')
  const init = new DatabaseSync(file)
  init.exec(read('worker/api/schema.sql'))
  init.prepare("INSERT INTO shows(id,title,year,content_kind,tmdb_id,poster,episode_count,available_episode_count,heat_value) VALUES('lib-sz','深港迷城',2025,'movie',NULL,'p.jpg',1,1,10)").run()
  init.prepare("INSERT INTO episodes(show_id,idx,number,title,token) VALUES('lib-sz',0,1,'正片','tok-sz')").run()
  init.close()

  const week = '2026-12-20'
  const cHead = 'country_name\tcountry_iso2\tweek\tcategory\tweekly_rank\tshow_title\tseason_title\tcumulative_weeks_in_top_10'
  const cLines = [cHead]
  for (const code of ['HK', 'TW', 'SG', 'KR', 'JP', 'US']) {
    for (const [cat] of [['TV'], ['Films']]) {
      for (let rank = 1; rank <= 10; rank++) {
        const title = code === 'HK' && cat === 'Films' && rank === 1 ? 'LibOnly Backfilm' : `${code}-${cat}-${rank}-UnknownX`
        cLines.push([code, code, week, cat, rank, title, 'N/A', 1].join('\t'))
      }
    }
  }
  const gHead = 'week\tcategory\tweekly_rank\tshow_title\tseason_title\tweekly_hours_viewed\truntime\tweekly_views\tcumulative_weeks_in_top_10'
  const gLines = [gHead]
  for (const cat of ['TV (English)', 'TV (Non-English)', 'Films (English)', 'Films (Non-English)']) {
    for (let rank = 1; rank <= 10; rank++) gLines.push([week, cat, rank, `G-${cat}-${rank}`, 'N/A', 1000, 45, 50000 - rank * 10, 1].join('\t'))
  }
  const gFile = path.join(dir, 'g.tsv'), cFile = path.join(dir, 'c.tsv')
  const { writeFileSync } = await import('node:fs')
  writeFileSync(gFile, gLines.join('\n'), 'utf8')
  writeFileSync(cFile, cLines.join('\n'), 'utf8')

  const tmdbGetImpl = async (pathname, query = {}) => {
    if (pathname === '/search/movie') {
      if (query.query === 'LibOnly Backfilm') return { results: [{ id: 881122, title: 'LibOnly Backfilm', release_date: '2025-03-01', popularity: 10 }] }
      if (query.query === '深港迷城') return { results: [{ id: 881122, title: '深港迷城', release_date: '2025-03-01', popularity: 10 }] }
      return { results: [] }
    }
    if (pathname.startsWith('/search/')) return { results: [] }
    if (pathname === '/movie/881122') {
      return {
        title: '深港迷城', original_title: 'LibOnly Backfilm', release_date: '2025-03-01',
        production_companies: [{ id: 1, name: 'Netflix' }],
        'watch/providers': { results: { HK: { flatrate: [{ provider_id: 8 }] } } },
        alternative_titles: { titles: [{ title: '深港迷城' }] },
      }
    }
    return { title: 'Other', release_date: '2025-01-01' }
  }
  try {
    const { runWeeklySync } = await import('../scripts/sync-netflix.mjs')
    const audit = await runWeeklySync({
      globalFile: gFile, countriesFile: cFile, dbName: 'local', sqliteFile: file, apply: true, remote: false, cwd: dir,
      tmdbGetImpl, onLog: () => {},
    })
    const hkItem = audit.charts.HK.movie.find((x) => x.netflix_title === 'LibOnly Backfilm')
    assert.equal(hkItem.tmdb_id, 881122)
    assert.equal(hkItem.in_library, 1, '反向双向确认后应关联片库')
    assert.equal(hkItem.show_id, 'lib-sz')
    assert.equal(hkItem.display_title, '深港迷城', '显示阿噗片库片名')
    assert.ok(audit.summary.reverseNewLibraryLinks >= 1)
    assert.ok(audit.pendingManual.filter((x) => !x.tmdbId).length >= 2, '不同未匹配 TMDB 的周榜片在待人工确认清单中各自独立成行')
    const check = new DatabaseSync(file)
    const saved = check.prepare("SELECT tmdb_id,tmdb_media FROM shows WHERE id='lib-sz'").get()
    check.close()
    assert.deepEqual({ ...saved }, { tmdb_id: 881122, tmdb_media: 'movie' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runBadges 对无 tmdb_media 的老数据自动回退正确命名空间并回填 tmdb_media，写完可立即重算周榜', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nfx-badges-mt-test-'))
  const file = path.join(dir, 'preview.sqlite')
  const init = new DatabaseSync(file)
  init.exec(read('worker/api/schema.sql'))
  init.prepare("INSERT INTO shows(id,title,year,content_kind,tmdb_id,tmdb_media,episode_count) VALUES('b-am','某动漫电影',2025,'movie',424242,'',1)").run()
  init.close()
  const { runBadges } = await import('../scripts/sync-netflix.mjs')
  const tmdbGetImpl = async (pathname) => {
    if (pathname.startsWith('/tv/')) throw new Error('TMDB 404')
    if (pathname.startsWith('/movie/')) return { title: '某动漫电影', 'watch/providers': { results: { HK: { flatrate: [{ provider_id: 8 }] } } } }
    throw new Error('unexpected ' + pathname)
  }
  try {
    const r = await runBadges({ dbName: 'local', sqliteFile: file, apply: true, concurrency: 2, tmdbGetImpl, sqlDir: path.join(dir, 'sql'), onLog: () => {} })
    assert.equal(r.updated, 1)
    const check = new DatabaseSync(file)
    const row = check.prepare("SELECT netflix_regions,tmdb_media FROM shows WHERE id='b-am'").get()
    check.close()
    assert.equal(row.netflix_regions, 'HK')
    assert.equal(row.tmdb_media, 'movie')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
