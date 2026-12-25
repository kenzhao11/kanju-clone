import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import {
  NETFLIX_REGIONS, parseNetflixBadge, netflixFromRow, runNetflixBadgeBatch,
  parseGlobalWeeklyTsv, parseCountriesWeeklyTsv, weekPeriodFromEnd, parseTsvStream,
  matchNetflixTmdbCandidate, netflixBaseTitle, buildTop10WeekSql, NETFLIX_TOP10_REGIONS,
} from '../worker/api/src/netflix.js'
import { NETFLIX_MANUAL_TV_MAP } from '../worker/api/src/netflix-manual-map.js'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

function makeEnvDb(sqlite) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => sqlite.prepare(sql).get(...args) ?? null,
            all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
            run: async () => {
              const r = sqlite.prepare(sql).run(...args)
              return { meta: { changes: r.changes } }
            },
          }
        },
      }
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
  const env = { DB: makeEnvDb(sqlite), TVBOX_KEY: 'tv-secret', KJ_SECRET: 'secret' }
  t.after(() => sqlite.close())
  const request = (path, options) => worker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, options), env, { waitUntil() {} })
  return { sqlite, request, env }
}

function insertShow(sqlite, id, extra = {}) {
  const row = {
    id, title: id, year: 2026, content_kind: 'series', poster: `https://img.example/${id}.jpg`,
    poster_hd: `/api/img/tmdb/w500/${id}_poster12345.jpg`, backdrop_hd: '',
    remarks: '全8集', area: '美国', language: '英语', actors: '[]', directors: '[]', description: '',
    genres: '["剧情"]', episode_count: 8, available_episode_count: 8, heat_value: 100,
    updated_at: '2026-12-20', synced_at: '2026-12-20', fetched_at: '2026-12-20',
    tmdb_id: null, netflix_regions: '', netflix_original: 0, netflix_updated_at: null,
    ...extra,
  }
  const cols = Object.keys(row)
  sqlite.prepare(`INSERT INTO shows(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]))
}

test('v15 迁移可在已有 shows 库上增量添加 tmdb_id/netflix 字段与周榜表', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE shows(id TEXT PRIMARY KEY, title TEXT); INSERT INTO shows VALUES(\'s1\',\'老片\');')
  db.exec(read('worker/api/migrate-v15.sql'))
  const cols = db.prepare('PRAGMA table_info(shows)').all().map((r) => r.name)
  for (const col of ['tmdb_id', 'netflix_regions', 'netflix_original', 'netflix_updated_at']) assert.ok(cols.includes(col), col)
  const row = db.prepare('SELECT netflix_regions,netflix_original,tmdb_id FROM shows WHERE id=?').get('s1')
  assert.deepEqual({ ...row }, { netflix_regions: '', netflix_original: 0, tmdb_id: null })
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('netflix_top10_meta','netflix_top10_entries')").all().length === 2)
  db.close()
})

test('providers 解析：五地/部分地区/ads 桶/rent 不算/自制判定与固定顺序', () => {
  const providers = {
    results: {
      US: { flatrate: [{ provider_id: 8 }], rent: [{ provider_id: 8 }] },
      HK: { flatrate: [{ provider_id: 8 }], ads: [{ provider_id: 8 }] },
      TW: { flatrate: [{ provider_id: 157 }] },
      SG: { ads: [{ provider_id: 8 }] },
      KR: { flatrate: [{ provider_id: 8 }], rent: [{ provider_id: 8 }] },
    },
  }
  const tvDetails = { networks: [{ id: 213, name: 'Netflix' }] }
  const badge = parseNetflixBadge(providers, tvDetails, 'tv')
  assert.deepEqual(badge.regions, ['HK', 'SG', 'KR', 'US'], '固定 HK,TW,SG,KR,US 顺序；ads 中的 8 也算')
  assert.equal(badge.original, true)
  assert.deepEqual(netflixFromRow({ netflix_regions: 'US,XX,HK', netflix_original: 1 }), { regions: ['HK', 'US'], original: true })

  // append_to_response 合并对象直接传入也可解析
  const merged = { id: 1, networks: [{ id: 213 }], 'watch/providers': { results: { HK: { flatrate: [{ provider_id: 8 }] } } } }
  assert.deepEqual(parseNetflixBadge(merged, null, 'tv'), { regions: ['HK'], original: true })

  // 仅 rent / buy 有 8 不算；无 watch/providers results 视为无效空
  const rentOnly = { results: { HK: { rent: [{ provider_id: 8 }], buy: [{ provider_id: 8 }] }, TW: { flatrate: [{ provider_id: 99 }] } } }
  assert.deepEqual(parseNetflixBadge(rentOnly, { networks: [{ id: 1 }] }, 'tv'), { regions: [], original: false })
  assert.deepEqual(parseNetflixBadge({ error: 'bad gateway' }, {}, 'tv'), { regions: [], original: false })

  // 电影 production_companies 含 Netflix 记自制（即便地区 providers 为空也不丢自制标记）
  const movieBadge = parseNetflixBadge({ results: {} }, { production_companies: [{ id: 1, name: 'Netflix' }] }, 'movie')
  assert.deepEqual(movieBadge, { regions: [], original: true })
})

test('批量刷新上架标识：跳过无 tmdb_id 的片；接口报错/坏返回保留旧值且不写空；并发受控', async () => {
  const rows = [
    { id: 'a', tmdb_id: 101, media_type: 'tv', old: 'HK' },
    { id: 'b', tmdb_id: 102, media_type: 'tv', old: 'HK,TW' },
    { id: 'c', tmdb_id: 103, media_type: 'tv', old: 'US' },
    { id: 'd', tmdb_id: null, media_type: 'tv', old: '' },
  ]
  const store = new Map(rows.map((r) => [r.id, r.old]))
  let inFlight = 0
  let maxInFlight = 0
  const stats = await runNetflixBadgeBatch(rows, {
    concurrency: 2,
    fetchDetail: async (row) => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 10))
      inFlight--
      if (row.id === 'b') throw new Error('TMDB /tv/102 HTTP 503')
      if (row.id === 'c') return { message: 'upstream error, no results' }
      return { id: row.tmdb_id, networks: [{ id: 213 }], 'watch/providers': { results: { TW: { flatrate: [{ provider_id: 8 }] } } } }
    },
    saveBadge: async (row, badge) => { store.set(row.id, badge.regions.join(',')); return true },
  })
  assert.equal(stats.updated, 1)
  assert.equal(stats.failed, 2)
  assert.equal(stats.skipped, 1)
  assert.ok(maxInFlight <= 2)
  assert.equal(store.get('a'), 'TW')
  assert.equal(store.get('b'), 'HK,TW', 'b 接口 503，旧地区值保持不变')
  assert.equal(store.get('c'), 'US', 'c 返回异常结构，旧地区值保持不变')
})

test('官方 TSV 解析：全球榜按 views 合并英语/非英语取前 10，国家榜只取目标五地并识别完整周', () => {
  const globalHeader = 'week\tcategory\tweekly_rank\tshow_title\tseason_title\tweekly_hours_viewed\truntime\tweekly_views\tcumulative_weeks_in_top_10'
  const gRows = [globalHeader]
  const cats = ['Films (English)', 'Films (Non-English)', 'TV (English)', 'TV (Non-English)']
  cats.forEach((cat, ci) => {
    for (let rank = 1; rank <= 10; rank++) {
      const views = (cat.startsWith('Films') ? 1000 : 5000) - rank * (ci % 2 === 0 ? 10 : 5)
      gRows.push(`2026-12-20\t${cat}\t${rank}\tTitle ${cat} ${rank}\tN/A\t100\t2\t${views}\t1`)
    }
  })
  // 混入上一周的数据不应串入本期
  gRows.push('2026-12-13\tFilms (English)\t1\tOLD FILM\tN/A\t1\t1\t999999\t1')
  const global = parseGlobalWeeklyTsv(gRows.join('\n'), { limit: 10 })
  assert.equal(global.week_end, '2026-12-20')
  assert.equal(global.movie.length, 10)
  assert.equal(global.tv.length, 10)
  assert.deepEqual(global.movie.map((x) => x.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  // movie views 从 990 开始排第一（英语 rank1）再 985（非英语 rank1）
  assert.equal(global.movie[0].netflix_title, 'Title Films (Non-English) 1')
  assert.equal(global.movie[1].netflix_title, 'Title Films (English) 1')
  assert.ok(!global.movie.some((x) => x.netflix_title === 'OLD FILM'))

  const cHeader = 'country_name\tcountry_iso2\tweek\tcategory\tweekly_rank\tshow_title\tseason_title\tcumulative_weeks_in_top_10'
  const cLines = [cHeader]
  for (const code of ['HK', 'TW', 'SG', 'KR', 'US', 'FR']) {
    for (const [cat, mt] of [['Films', 'movie'], ['TV', 'tv']]) {
      for (let rank = 1; rank <= 10; rank++) {
        cLines.push(`${code}\t${code}\t2026-12-20\t${cat}\t${rank}\t${code}-${mt}-${rank}\tN/A\t1`)
      }
      // 给新一周只放 HK 完整 10 条（其他地还没出，不能选这一周作为完整周）
      if (code === 'HK') cLines.push(`${code}\t${code}\t2026-12-27\t${cat}\t1\tONLY-HK\tN/A\t1`)
    }
  }
  const countries = parseCountriesWeeklyTsv(cLines.join('\n'))
  assert.equal(countries.week_end, '2026-12-20', '未五地齐整的周不选作最新完整周')
  assert.equal(countries.HK.tv.length, 10)
  assert.equal(countries.US.movie[0].netflix_title, 'US-movie-1')
  assert.equal(countries.TW.tv[3].rank, 4)
  assert.equal(weekPeriodFromEnd('2026-12-20').weekStart, '2026-12-14')
  assert.equal(weekPeriodFromEnd('2026-12-20').label, '2026年12月14日 – 12月20日')
})

test('流式 TSV 解析：跨 chunk 断行不丢列', async () => {
  const text = 'week\tcategory\tweekly_rank\tshow_title\n2026-12-20\tTV\t1\tHello World\n2026-12-20\tTV\t2\t第二行'
  const enc = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(text.slice(0, 33)))
      controller.enqueue(enc.encode(text.slice(33, 61)))
      controller.enqueue(enc.encode(text.slice(61)))
      controller.close()
    },
  })
  const seen = []
  await parseTsvStream(stream, (row) => seen.push(row))
  assert.equal(seen.length, 2)
  assert.equal(seen[0].show_title, 'Hello World')
})

test('英文名 + 类型 + 年份对 TMDB id：季度映射同一部剧、同名不同年判歧义、手动表优先', () => {
  assert.deepEqual(netflixBaseTitle({ show_title: 'Stranger Things', season_title: 'Stranger Things: Season 2' }), { baseTitle: 'Stranger Things', seasonNumber: null })
  assert.deepEqual(netflixBaseTitle({ show_title: 'Stranger Things: Season 2' }), { baseTitle: 'Stranger Things', seasonNumber: 2 })
  const stPayload = {
    results: [
      { id: 66732, name: 'Stranger Things', original_name: 'Stranger Things', first_air_date: '2016-07-15', popularity: 50 },
      { id: 99999, name: 'Stranger Things Untold', first_air_date: '2020-01-01', popularity: 1 },
    ],
  }
  const s1 = matchNetflixTmdbCandidate({ show_title: 'Stranger Things', season_title: 'Stranger Things: Season 1' }, stPayload, 'tv', { weekEndYear: 2026 })
  const s2 = matchNetflixTmdbCandidate({ show_title: 'Stranger Things', season_title: 'Stranger Things: Season 2' }, stPayload, 'tv', { weekEndYear: 2026 })
  assert.equal(s1.status, 'matched')
  assert.equal(s1.tmdbId, 66732)
  assert.equal(s2.tmdbId, s1.tmdbId, '不同 Season N 对同一 TMDB TV id')

  // 同名不同年份：绝不自动选 popularity 或第一个
  const matrix = {
    results: [
      { id: 603, title: 'The Matrix', original_title: 'The Matrix', release_date: '1999-03-31', popularity: 80 },
      { id: 1000, title: 'The Matrix', original_title: 'The Matrix', release_date: '2024-06-01', popularity: 20 },
      { id: 1001, title: 'The Matrix', original_title: 'The Matrix', release_date: '2028-01-01', popularity: 99 },
    ],
  }
  const amb = matchNetflixTmdbCandidate({ show_title: 'The Matrix', season_title: 'N/A' }, matrix, 'movie', { weekEndYear: 2026 })
  assert.equal(amb.status, 'ambiguous')
  assert.equal(amb.tmdbId, null)
  assert.equal(amb.candidates.length, 2, '2028 尚未上映到本周的条目先排除')

  // 手动表优先于同名歧义
  NETFLIX_MANUAL_TV_MAP['The Matrix Test Show'] = 424242
  try {
    const manual = matchNetflixTmdbCandidate({ show_title: 'The Matrix Test Show' }, { results: [{ id: 1, name: 'The Matrix Test Show', first_air_date: '2020-01-01' }, { id: 2, name: 'The Matrix Test Show', first_air_date: '2021-01-01' }] }, 'tv', { weekEndYear: 2026 })
    assert.deepEqual({ status: manual.status, tmdbId: manual.tmdbId }, { status: 'manual', tmdbId: 424242 })
  } finally {
    delete NETFLIX_MANUAL_TV_MAP['The Matrix Test Show']
  }

  // 片名完全不同即使年份相同也不采用
  assert.equal(matchNetflixTmdbCandidate({ show_title: 'Squid Game' }, { results: [{ id: 5, name: 'Squid Game 2 Special', first_air_date: '2026-01-01' }] }, 'tv', { weekEndYear: 2026 }).status, 'unmatched')
})

test('周榜 SQL 只在新期全部写入后清旧期；D1 存周期/名次/TMDB id/是否在片库', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE shows(id TEXT PRIMARY KEY)')
  db.exec(read('worker/api/migrate-v15.sql'))
  const makeWeek = (weekEnd, titlePrefix) => {
    const charts = {}
    for (const region of NETFLIX_TOP10_REGIONS) {
      charts[region] = { movie: [], tv: [] }
      for (const mt of ['movie', 'tv']) {
        for (let rank = 1; rank <= 10; rank++) {
          charts[region][mt].push({ rank, netflix_title: `${titlePrefix}-${region}-${mt}-${rank}`, season_title: '', match_status: 'matched', tmdb_id: rank === 1 ? 66732 : rank, show_id: rank === 1 ? 's1' : null, in_library: rank === 1 ? 1 : 0, display_title: `${titlePrefix}-标题${rank}`, poster: '/api/img/tmdb/w500/abcdefghijk.jpg' })
        }
      }
    }
    return buildTop10WeekSql({ period: { week_end: weekEnd }, charts, fetchedAt: 123456 })
  }
  const w1 = makeWeek('2026-12-13', '上周')
  db.exec(w1.statements.join('\n'))
  assert.equal(db.prepare('SELECT COUNT(*) n FROM netflix_top10_entries').get().n, NETFLIX_TOP10_REGIONS.length * 20)
  const w2 = makeWeek('2026-12-20', '本周')
  // 先执行 INSERT 段，尚未执行 DELETE 时上周数据仍在
  const firstDelete = w2.statements.findIndex((s) => s.startsWith('DELETE FROM'))
  db.exec(w2.statements.slice(0, firstDelete).join('\n'))
  assert.equal(db.prepare('SELECT COUNT(DISTINCT week_start) n FROM netflix_top10_entries').get().n, 2)
  db.exec(w2.statements.slice(firstDelete).join('\n'))
  assert.equal(db.prepare('SELECT COUNT(DISTINCT week_start) n FROM netflix_top10_entries').get().n, 1)
  const meta = db.prepare('SELECT week_start,entry_count FROM netflix_top10_meta').get()
  assert.deepEqual({ ...meta }, { week_start: '2026-12-14', entry_count: NETFLIX_TOP10_REGIONS.length * 20 })
  db.close()
})

test('接口：list/show/home-feed 与 TV /tv/ 返回 netflix；周榜接口只读 D1、用阿噗片名、不实时调 TMDB', async (t) => {
  const { sqlite, request, env } = fixture(t)
  insertShow(sqlite, 'showA', { title: '阿噗库里的怪奇片名', tmdb_id: 66732, netflix_regions: 'HK,TW,US', netflix_original: 1 })
  insertShow(sqlite, 'showB', { title: '未上架片', tmdb_id: 88888, netflix_regions: '', netflix_original: 0 })
  insertShow(sqlite, 'noTmdb', { title: '未匹配片', tmdb_id: null, netflix_regions: '', netflix_original: 0 })
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run('showA', 0, 1, '第1集', 'tok-a')
  sqlite.prepare('INSERT INTO feed_rows(row_id,section_id,title,subtitle,position,items,synced_at) VALUES(?,?,?,?,?,?,?)')
    .run('hot', 'sec', '热门', '', 0, JSON.stringify([{ id: 'showA', title: '原站快照名', poster: 'x' }, { id: 'noTmdb', title: '未匹配片', poster: 'y' }]), '2026-12-20')

  // 周榜数据：1 对上的 + 1 片库没有的（TMDB 555）+ 1 对不上的（无 TMDB id）
  const period = weekPeriodFromEnd('2026-12-20')
  sqlite.prepare('INSERT INTO netflix_top10_meta(week_start,week_end,label,fetched_at,entry_count) VALUES(?,?,?,?,?)')
    .run(period.weekStart, period.weekEnd, period.label, 1700000000000, 3)
  const ins = sqlite.prepare('INSERT INTO netflix_top10_entries(week_start,week_end,region,media_type,rank,netflix_title,match_status,tmdb_id,show_id,in_library,display_title,poster,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
  ins.run(period.weekStart, period.weekEnd, 'HK', 'tv', 1, 'Stranger Things', 'matched', 66732, 'showA', 1, 'Stranger Things', '', 1)
  ins.run(period.weekStart, period.weekEnd, 'HK', 'tv', 2, 'External Only Show', 'matched', 555, null, 0, '外部片的TMDB中文名', '/api/img/tmdb/w500/external123.jpg', 1)
  ins.run(period.weekStart, period.weekEnd, 'HK', 'tv', 3, 'Ambiguous Show', 'ambiguous', null, null, 0, 'Ambiguous Show', '', 1)

  let tmdbFetches = 0
  const origFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    if (/themoviedb\.org/.test(String(input))) { tmdbFetches++; throw new Error('禁止前端接口实时调 TMDB') }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  t.after(() => { globalThis.fetch = origFetch })

  const list = await (await request('/api/list?sort=heat&limit=20')).json()
  const a = list.items.find((x) => x.id === 'showA')
  const b = list.items.find((x) => x.id === 'showB')
  const nt = list.items.find((x) => x.id === 'noTmdb')
  assert.deepEqual(a.netflix, { regions: ['HK', 'TW', 'US'], original: true })
  assert.deepEqual(b.netflix, { regions: [], original: false })
  assert.deepEqual(nt.netflix, { regions: [], original: false })

  const show = await (await request('/api/show?id=showA')).json()
  assert.deepEqual(show.netflix, { regions: ['HK', 'TW', 'US'], original: true })

  const feed = await (await request('/api/home-feed')).json()
  assert.deepEqual(feed.rows.hot[0].netflix, { regions: ['HK', 'TW', 'US'], original: true })
  assert.deepEqual(feed.rows.hot[1].netflix, { regions: [], original: false })

  // TV /tv/ 接口（苹果CMS列表与详情）同样返回 netflix 字段
  const tvList = await (await request(`/tv/${encodeURIComponent(env.TVBOX_KEY)}/api.php/provide/vod?ac=list`)).json()
  const tvItem = tvList.list.find((x) => x.vod_id === 'showA')
  assert.deepEqual(tvItem.netflix, { regions: ['HK', 'TW', 'US'], original: true })
  const tvDetail = await (await request(`/tv/${encodeURIComponent(env.TVBOX_KEY)}/api.php/provide/vod?ac=detail&ids=showA`)).json()
  assert.deepEqual(tvDetail.list[0].netflix, { regions: ['HK', 'TW', 'US'], original: true })
  assert.equal(tvDetail.list[0].vod_name, '阿噗库里的怪奇片名')

  // 周榜接口：网页 /api 与 TV /tv/<key> 同源数据
  const top = await (await request('/api/netflix/top10')).json()
  assert.equal(top.period.label, '2026年12月14日 – 12月20日')
  const hkTv = top.lists.HK.tv
  assert.equal(hkTv.length, 3)
  assert.equal(hkTv[0].inLibrary, true)
  assert.equal(hkTv[0].title, '阿噗库里的怪奇片名', '对上片库的必须显示阿噗片库里的片名，而不是 Netflix 英文名')
  assert.equal(hkTv[0].showId, 'showA')
  assert.deepEqual(hkTv[0].netflix, { regions: ['HK', 'TW', 'US'], original: true })
  assert.equal(hkTv[1].inLibrary, false)
  assert.equal(hkTv[1].showId, null)
  assert.equal(hkTv[1].title, '外部片的TMDB中文名')
  assert.equal(hkTv[2].inLibrary, false)
  assert.equal(hkTv[2].tmdbId, null)
  assert.equal(hkTv[2].showId, null)

  const tvTopRes = await request(`/tv/${encodeURIComponent(env.TVBOX_KEY)}/netflix/top10`)
  assert.equal(tvTopRes.status, 200)
  const tvTop = await tvTopRes.json()
  assert.equal(tvTop.code, 1)
  assert.deepEqual(tvTop.lists.HK.tv[0], hkTv[0])
  assert.equal((await request('/tv/wrong-key/netflix/top10')).status, 401)
  assert.equal(tmdbFetches, 0, '页面接口全程零 TMDB 实时请求')
})

test('前端/TV 代码契约：海报 N 标、详情地区与 JustWatch 来源、周榜入口与灰色暂无片源', () => {
  const shell = read('src/shell.js')
  const player = read('src/pages/player.js')
  const playerHbo = read('src/player-hbo.js')
  const css = read('src/styles-premium.css')
  assert.match(shell, /netflixBadgeHTML/)
  assert.match(shell, /class="[^"]*nf-badge/)
  assert.match(shell, /label: 'Netflix 周榜', href: u\('\/netflix\/'\)/)
  assert.match(css, /\.nf-badge[\s\S]*?#e50914/i)
  assert.match(player, /netflixDetailHTML/)
  assert.match(playerHbo, /netflixDetailHTML|premium-detail-netflix/)
  assert.match(read('src/pages/netflix.js'), /暂无片源/)
  assert.match(read('src/pages/netflix.js'), /香港/)
  assert.match(read('src/pages/netflix.js'), /剧集/)
  assert.match(read('src/pages/netflix.js'), /电影/)
  assert.match(read('vite.config.js'), /netflix:/)
})

test('管理接口鉴权与批量入库：未授权拒绝、参数校验保留旧数据、周榜原子替换且不改海报', async () => {
  const crypto = await import('node:crypto')
  const secret = 'test-sync-secret'
  const key = crypto.createHash('sha256').update(secret + ':sync').digest('hex').slice(0, 16)
  const shows = new Map([
    ['s1', { id: 's1', title: '旧名A', poster: 'p1', poster_hd: 'hd1', netflix_regions: 'HK', netflix_original: 0, netflix_updated_at: 1, tmdb_id: 11 }],
    ['s2', { id: 's2', title: '旧名B', poster: 'p2', poster_hd: 'hd2', netflix_regions: '', netflix_original: 0, netflix_updated_at: 1, tmdb_id: null }],
  ])
  const topRows = [{ week_start: '2026-12-13', week_end: '2026-12-13', region: 'HK', media_type: 'tv', rank: 1, netflix_title: 'Old Week', season_title: '', match_status: 'matched', tmdb_id: 999, show_id: 's1', in_library: 1, display_title: '上周片', poster: 'old', updated_at: 1 }]
  const metaRows = [{ week_start: '2026-12-13', week_end: '2026-12-13', label: '上周', fetched_at: 1, entry_count: 1 }]
  let batchCalls = 0
  let failNextBatch = false

  function runOne(stmt, targetShows, targetTop, targetMeta) {
    const { sql, args } = stmt
    if (/^UPDATE shows SET netflix_regions=/.test(sql)) {
      const [regions, orig, ts, , tmVal, id] = args
      const r = targetShows.get(id)
      if (r) { r.netflix_regions = regions; r.netflix_original = orig; r.netflix_updated_at = ts; if (tmVal) r.tmdb_media = tmVal }
      return { meta: { changes: r ? 1 : 0 } }
    }
    if (/^UPDATE shows SET tmdb_id=/.test(sql)) {
      const [tid, , tmVal, id] = args
      const r = targetShows.get(id)
      if (r) { r.tmdb_id = tid; if (tmVal) r.tmdb_media = tmVal }
      return { meta: { changes: r ? 1 : 0 } }
    }
    if (/^DELETE FROM netflix_top10_entries WHERE week_start=\?/.test(sql)) {
      for (let i = targetTop.length - 1; i >= 0; i--) if (targetTop[i].week_start === args[0]) targetTop.splice(i, 1)
      return { meta: {} }
    }
    if (/^DELETE FROM netflix_top10_entries WHERE week_start<>/.test(sql)) {
      for (let i = targetTop.length - 1; i >= 0; i--) if (targetTop[i].week_start !== args[0]) targetTop.splice(i, 1)
      return { meta: {} }
    }
    if (/^INSERT OR REPLACE INTO netflix_top10_entries/.test(sql)) {
      const cols = ['week_start', 'week_end', 'region', 'media_type', 'rank', 'netflix_title', 'season_title', 'match_status', 'tmdb_id', 'show_id', 'in_library', 'display_title', 'poster', 'updated_at']
      const row = Object.fromEntries(cols.map((c, i) => [c, args[i]]))
      const idx = targetTop.findIndex((x) => x.week_start === row.week_start && x.region === row.region && x.media_type === row.media_type && x.rank === row.rank)
      if (idx >= 0) targetTop[idx] = row; else targetTop.push(row)
      return { meta: {} }
    }
    if (/^INSERT OR REPLACE INTO netflix_top10_meta/.test(sql)) {
      const cols = ['week_start', 'week_end', 'label', 'fetched_at', 'entry_count']
      const row = Object.fromEntries(cols.map((c, i) => [c, args[i]]))
      const idx = targetMeta.findIndex((x) => x.week_start === row.week_start)
      if (idx >= 0) targetMeta[idx] = row; else targetMeta.push(row)
      return { meta: {} }
    }
    if (/^DELETE FROM netflix_top10_meta/.test(sql)) {
      for (let i = targetMeta.length - 1; i >= 0; i--) if (targetMeta[i].week_start !== args[0]) targetMeta.splice(i, 1)
      return { meta: {} }
    }
    throw new Error('unexpected sql: ' + sql)
  }

  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql, args,
            async all() {
              if (/SELECT id,title,year,content_kind,poster,poster_hd/.test(sql)) return { results: [...shows.values()] }
              return { results: [] }
            },
            async run() { return runOne({ sql, args }, shows, topRows, metaRows) },
            async first() { return null },
          }
        },
      }
    },
    async batch(stmts) {
      batchCalls++
      if (failNextBatch) { failNextBatch = false; throw new Error('simulated d1 failure') }
      const sCopy = new Map([...shows].map(([k, v]) => [k, { ...v }]))
      const tCopy = topRows.map((r) => ({ ...r }))
      const mCopy = metaRows.map((r) => ({ ...r }))
      for (const st of stmts) runOne(st, sCopy, tCopy, mCopy)
      shows.clear(); for (const [k, v] of sCopy) shows.set(k, v)
      topRows.splice(0, topRows.length, ...tCopy)
      metaRows.splice(0, metaRows.length, ...mCopy)
      return stmts.map(() => ({ results: [] }))
    },
  }
  const env = { DB, KJ_SECRET: secret, TVBOX_KEY: 'tv-secret' }
  const post = (path, body, auth = true) => worker.fetch(new Request('https://api.test' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { 'x-sync-key': key } : {}) }, body: JSON.stringify(body),
  }), env, { waitUntil() {} })

  // 1) 未带鉴权：403，绝不写库
  assert.equal((await post('/api/admin/netflix/badges', { items: [{ id: 's1', regions: ['US'], original: true }] }, false)).status, 403)
  assert.equal(shows.get('s1').netflix_regions, 'HK')
  assert.equal(batchCalls, 0)

  // 2) 非法地区：400 且在写库前拦截
  assert.equal((await post('/api/admin/netflix/badges', { items: [{ id: 's1', regions: ['JP'], original: false }] })).status, 400)
  assert.equal(shows.get('s1').netflix_regions, 'HK')

  // 3) 正常 badges 推送：只改 netflix_* 字段，不动 poster/title/poster_hd
  const bRes = await post('/api/admin/netflix/badges', { items: [{ id: 's1', regions: ['US', 'HK'], original: true }, { id: 's2', regions: ['KR'], original: false }] })
  assert.equal(bRes.status, 200)
  assert.equal(shows.get('s1').netflix_regions, 'HK,US')
  assert.equal(shows.get('s1').netflix_original, 1)
  assert.equal(shows.get('s1').poster, 'p1')
  assert.equal(shows.get('s1').poster_hd, 'hd1')
  assert.equal(shows.get('s1').title, '旧名A')
  assert.equal(shows.get('s2').netflix_regions, 'KR')

  // 4) D1 批量失败原子回滚：旧值保留
  const beforeBatch = batchCalls
  failNextBatch = true
  assert.equal((await post('/api/admin/netflix/badges', { items: [{ id: 's1', regions: [] }] })).status, 400)
  assert.equal(shows.get('s1').netflix_regions, 'HK,US')
  assert.equal(batchCalls, beforeBatch + 1)

  // 5) tmdb-map 推送只写 tmdb_id
  assert.equal((await post('/api/admin/netflix/tmdb-map', { items: [{ id: 's2', tmdbId: 135840 }] })).status, 200)
  assert.equal(shows.get('s2').tmdb_id, 135840)
  assert.equal(shows.get('s2').title, '旧名B')

  // 6) 周榜异常条目数/非周日：400，旧期保留且未调用 batch
  const bBeforeTop = batchCalls
  assert.equal((await post('/api/admin/netflix/top10', { period: { weekStart: '2026-12-14', weekEnd: '2026-12-20' }, entries: [] })).status, 400)
  assert.equal((await post('/api/admin/netflix/top10', { period: { weekStart: '2026-12-13', weekEnd: '2026-12-20' }, entries: Array.from({ length: 60 }, () => ({})) })).status, 400)
  assert.equal(topRows[0].netflix_title, 'Old Week')
  assert.equal(batchCalls, bBeforeTop)

  // 7) 合法全量条目（含 JP）：整期原子替换，片名/字段完整；GET library 返回全部行
  const expectedTopCount = NETFLIX_TOP10_REGIONS.length * 20
  const entries = []
  for (const region of NETFLIX_TOP10_REGIONS) {
    for (const mediaType of ['movie', 'tv']) {
      for (let rank = 1; rank <= 10; rank++) entries.push({ region, mediaType, rank, netflixTitle: `${region}-${mediaType}-${rank}`, matchStatus: 'unmatched', tmdbId: 0, showId: null, inLibrary: false, displayTitle: `D${rank}`, poster: '/api/img/tmdb/w500/x.jpg' })
    }
  }
  const tRes = await post('/api/admin/netflix/top10', { period: { weekStart: '2026-12-14', weekEnd: '2026-12-20' }, fetchedAt: 1798137000000, entries })
  assert.equal(tRes.status, 200)
  assert.equal(topRows.length, expectedTopCount)
  assert.equal(topRows.some((r) => r.week_start === '2026-12-13'), false)
  assert.equal(metaRows[0].entry_count, expectedTopCount)
  const libRes = await worker.fetch(new Request('https://api.test/api/admin/netflix/library', { headers: { 'x-sync-key': key } }), env, { waitUntil() {} })
  assert.equal(libRes.status, 200)
  assert.equal((await libRes.json()).rows.length, 2)
})

test('返工回归：--apply-sql-dir 等所有写分支在 kanju-db 上无 --allow-prod-write 一律在写前拒绝', async () => {
  const { spawnSync } = await import('node:child_process')
  const run = (cliArgs) => spawnSync(process.execPath, ['scripts/sync-netflix.mjs', ...cliArgs], { encoding: 'utf8', timeout: 20000 })
  const r1 = run(['--apply-sql-dir', 'C:/definitely-not-existing-dir-9999', '--db-name', 'kanju-db', '--remote'])
  assert.notEqual(r1.status, 0)
  const out1 = `${r1.stdout || ''}${r1.stderr || ''}`
  assert.match(out1, /拒绝未经 --allow-prod-write 写生产 kanju-db/)
  assert.doesNotMatch(out1, /wrangler d1 execute 失败|ENOENT/, '必须在调用 wrangler/读目录之前拦截')

  const r2 = run(['--badges', '--apply', '--db-name', 'kanju-db', '--remote'])
  assert.notEqual(r2.status, 0)
  assert.match(`${r2.stdout || ''}${r2.stderr || ''}`, /拒绝未经 --allow-prod-write 写生产 kanju-db/)
})

test('返工回归：严格 UTC 日期往返校验拒绝 2026-02-30，伪日期绝不进入 DB.batch', async () => {
  const { isValidIsoDate, weekPeriodFromEnd, saveNetflixTop10Week } = await import('../worker/api/src/netflix.js')
  assert.equal(isValidIsoDate('2026-02-30'), false)
  assert.equal(isValidIsoDate('2026-03-01'), true)
  assert.equal(isValidIsoDate('2024-02-29'), true, '闰年 2 月 29 合法')
  assert.equal(isValidIsoDate('2026-13-01'), false)
  assert.throws(() => weekPeriodFromEnd('2026-02-30'), /非法 Netflix 周期日期/)
  let batchCalls = 0
  const env = { DB: { prepare: (sql) => ({ bind: (...args) => ({ sql, args }) }), batch: async () => { batchCalls++ } } }
  const entries = []
  for (const region of NETFLIX_TOP10_REGIONS) {
    for (const mediaType of ['movie', 'tv']) {
      for (let rank = 1; rank <= 10; rank++) entries.push({ region, mediaType, rank, netflixTitle: `${region}-${mediaType}-${rank}` })
    }
  }
  await assert.rejects(saveNetflixTop10Week(env, { period: { weekStart: '2026-02-30', weekEnd: '2026-03-08' }, entries }), /日期无效/)
  assert.equal(batchCalls, 0)
})

test('返工回归：TV 与电影 tmdb_id 同号分命名空间，库匹配校验 content_kind；重复/缺项周榜键拒绝且保留旧期', async () => {
  const expectedTopCount = NETFLIX_TOP10_REGIONS.length * 20
  const { buildLibraryTmdbIndex } = await import('../scripts/sync-netflix.mjs')
  const { libraryContentKindMatches, saveNetflixTop10Week } = await import('../worker/api/src/netflix.js')
  const libRows = [
    { id: 'movie-500', tmdb_id: 500, content_kind: 'movie', title: '同号电影', poster: 'mp' },
    { id: 'tv-500', tmdb_id: 500, content_kind: 'series', title: '同号剧集', poster: 'tp' },
    { id: 'unknown-kind', tmdb_id: 500, content_kind: '', title: '类型未知行' },
  ]
  const idx = buildLibraryTmdbIndex(libRows)
  assert.deepEqual(idx.movie.get(500).map((r) => r.id), ['movie-500'], '电影榜只能看到 content_kind=movie 的行')
  assert.deepEqual(idx.tv.get(500).map((r) => r.id), ['tv-500'], '剧集榜不能选到同 tmdb_id 的电影行或类型未知行')
  assert.equal(libraryContentKindMatches('tv', 'movie'), false)
  assert.equal(libraryContentKindMatches('movie', 'anime'), false)

  // 接口侧防御：即便库中已有错误 media_type 的 show_id 指向，也当作库外，不返回错误片名/链接
  const mkEnv = (failCount = false) => {
    const state = { batch: 0 }
    return {
      state,
      env: {
        TVBOX_KEY: 'tv-secret',
        DB: {
          prepare(sql) {
            return {
              bind(...args) {
                return {
                  sql, args,
                  async all() {
                    if (/SELECT \* FROM netflix_top10_entries/.test(sql)) return { results: [{ week_start: '2026-12-14', week_end: '2026-12-20', region: 'GLOBAL', media_type: 'tv', rank: 1, netflix_title: 'SameIdTitle', match_status: 'matched', tmdb_id: 500, show_id: 'movie-500', in_library: 1, display_title: '英文原名', poster: '/api/img/tmdb/w500/x.jpg' }] }
                    if (/SELECT id,title,poster,poster_hd,content_kind/.test(sql)) return { results: [{ id: 'movie-500', title: '电影片名', poster: 'mp', poster_hd: '', content_kind: 'movie', netflix_regions: 'US', netflix_original: 0 }] }
                    return { results: [] }
                  },
                  async first() { return /netflix_top10_meta/.test(sql) ? { week_start: '2026-12-14', week_end: '2026-12-20', label: 'L', fetched_at: 1, entry_count: 1 } : null },
                }
              },
            }
          },
          async batch(stmts) {
            if (failCount) throw new Error('should not run')
            state.batch++
            return stmts.map(() => ({}))
          },
        },
      },
    }
  }

  const entries = []
  for (const region of NETFLIX_TOP10_REGIONS) {
    for (const mediaType of ['movie', 'tv']) {
      for (let rank = 1; rank <= 10; rank++) entries.push({ region, mediaType, rank, netflixTitle: `${region}-${mediaType}-${rank}` })
    }
  }
  // 重复键：120 条里把 HK tv #2 的 rank 改成 1 → 出现两个 (HK,tv,1)，缺 (HK,tv,2)
  const dup = entries.map((e) => ({ ...e }))
  dup.find((e) => e.region === 'HK' && e.mediaType === 'tv' && e.rank === 2).rank = 1
  const a1 = mkEnv(true)
  await assert.rejects(saveNetflixTop10Week(a1.env, { period: { weekStart: '2026-12-14', weekEnd: '2026-12-20' }, entries: dup }), /重复榜单键/)
  assert.equal(a1.state.batch, 0, '重复键在写库前拦截，旧期不动')
  // 缺项：少 1 条直接拒绝
  const a2 = mkEnv(true)
  await assert.rejects(saveNetflixTop10Week(a2.env, { period: { weekStart: '2026-12-14', weekEnd: '2026-12-20' }, entries: entries.slice(0, expectedTopCount - 1) }), new RegExp(`条目数必须为 ${expectedTopCount}`))
  assert.equal(a2.state.batch, 0)

  // 端到端接口侧：GLOBAL tv 榜存了指向 movie 行 show_id，返回库外英文原名、无 showId、不挂 N 标
  const a3 = mkEnv()
  const r = await worker.fetch(new Request('https://api.test/api/netflix/top10'), a3.env, { waitUntil() {} })
  assert.equal(r.status, 200)
  const j = await r.json()
  const item = j.lists.GLOBAL.tv[0]
  assert.equal(item.inLibrary, false)
  assert.equal(item.showId, null)
  assert.equal(item.title, '英文原名')
  assert.deepEqual(item.netflix, { regions: [], original: false })
})

test('返工回归：--db-name 直读 D1 库映射查询选出 content_kind，movie/tv 均正确入索引匹配片库', async () => {
  const { runWeeklySync, WEEKLY_LIBRARY_SQL } = await import('../scripts/sync-netflix.mjs')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfx-weekly-direct-'))
  const week = '2026-12-20'
  const cHead = 'country_name\tcountry_iso2\tweek\tcategory\tweekly_rank\tshow_title\tseason_title\tcumulative_weeks_in_top_10'
  const cLines = [cHead]
  for (const code of ['HK', 'TW', 'SG', 'KR', 'JP', 'US']) {
    for (const [cat, mt] of [['TV', 'tv'], ['Films', 'movie']]) {
      for (let rank = 1; rank <= 10; rank++) {
        const title = code === 'HK' && mt === 'tv' && rank === 1 ? 'Special Ops: Lioness'
          : code === 'HK' && mt === 'movie' && rank === 1 ? "Dr. Seuss' The Grinch"
          : `${code}-${mt}-${rank}-UniqueTitle`
        cLines.push([code, code, week, cat, rank, title, 'N/A', 1].join('\t'))
      }
    }
  }
  const gHead = 'week\tcategory\tweekly_rank\tshow_title\tseason_title\tweekly_hours_viewed\truntime\tweekly_views\tcumulative_weeks_in_top_10'
  const gLines = [gHead]
  for (const cat of ['TV (English)', 'TV (Non-English)', 'Films (English)', 'Films (Non-English)']) {
    for (let rank = 1; rank <= 10; rank++) gLines.push([week, cat, rank, `G-${cat}-${rank}`, 'N/A', 1000, 45, 50000 - rank * 10, 1].join('\t'))
  }
  const gFile = path.join(dir, 'global.tsv')
  const cFile = path.join(dir, 'countries.tsv')
  fs.writeFileSync(gFile, gLines.join('\n'), 'utf8')
  fs.writeFileSync(cFile, cLines.join('\n'), 'utf8')

  const dbRows = [
    { id: 'lib-lioness', tmdb_id: 113962, content_kind: 'series', title: '阿噗雌狮', poster: 'p1', poster_hd: 'hd1', heat_value: 10, episode_count: 8, available_episode_count: 8 },
    { id: 'lib-grinch', tmdb_id: 360920, content_kind: 'movie', title: '阿噗怪杰', poster: 'p2', poster_hd: 'hd2', heat_value: 10, episode_count: 0, available_episode_count: 0 },
  ]
  const prevKey = process.env.TMDB_API_KEY
  delete process.env.TMDB_API_KEY // 手动表直接命中，details 请求失败被内部捕获，确保测试零外网调用
  try {
    let seenSql = ''
    const audit = await runWeeklySync({
      globalFile: gFile, countriesFile: cFile, dbName: 'local-test-d1', libraryRows: null,
      queryRows: (_db, sql) => {
        seenSql = sql
        // 模拟 SQLite：只返回 SQL SELECT 中列出的字段
        const colPart = sql.slice(0, sql.toUpperCase().indexOf('FROM')).replace(/^\s*SELECT\s+/i, '')
        const cols = colPart.split(',').map((c) => c.trim())
        return dbRows.map((row) => Object.fromEntries(cols.map((c) => [c, row[c]])))
      },
      remote: false, cwd: dir, apply: false, sqlDir: path.join(dir, 'sql'), auditDir: '', onLog: () => {},
    })
    assert.match(seenSql, /\bcontent_kind\b/, '直读 D1 的 SELECT 必须包含 content_kind')
    assert.ok(audit.summary.inLibrary >= 2)
    const hkTv = audit.charts.HK.tv.find((x) => x.rank === 1)
    const hkMv = audit.charts.HK.movie.find((x) => x.rank === 1)
    assert.equal(hkTv.in_library, 1)
    assert.equal(hkTv.show_id, 'lib-lioness')
    assert.equal(hkTv.display_title, '阿噗雌狮')
    assert.equal(hkMv.in_library, 1)
    assert.equal(hkMv.show_id, 'lib-grinch')
    assert.equal(hkMv.display_title, '阿噗怪杰')
  } finally {
    if (prevKey === undefined) delete process.env.TMDB_API_KEY; else process.env.TMDB_API_KEY = prevKey
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
