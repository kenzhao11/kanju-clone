import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { hdImagePath, parseTmdbImagePath, isHdImagePath, TMDB_IMAGE_SIZES } from '../worker/api/src/poster-images.js'
import { normalizeTitle, matchTmdbCandidate, pickHdPaths, buildUpdateSql, mediaTypeForKind, parseSeasonInfo, parseSpinOffInfo, matchSeasonByNumber, matchSeasonByName, matchUniqueTitleCandidate, matchSeriesCandidates, pickSeasonHdPaths } from '../scripts/backfill-web-posters.mjs'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const schema = read('worker/api/schema.sql')
const now = () => new Date().toISOString()

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  if (existsSync(new URL('../worker/api/migrate-v5.sql', import.meta.url))) sqlite.exec(read('worker/api/migrate-v5.sql'))
  const cacheStore = new Map()
  globalThis.caches = {
    default: {
      async match(req) {
        const hit = cacheStore.get(typeof req === 'string' ? req : req.url)
        return hit ? hit.clone() : null
      },
      async put(req, res) {
        cacheStore.set(typeof req === 'string' ? req : req.url, res.clone())
      },
      async delete(req) {
        cacheStore.delete(typeof req === 'string' ? req : req.url)
      },
    },
  }
  const env = {
    TVBOX_KEY: 'tv-secret',
    KJ_SECRET: 'secret',
    DB: {
      prepare(sql) {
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
  t.after(() => sqlite.close())
  const request = (path, options) => worker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, options), env, { waitUntil() {} })
  return { sqlite, request, cacheStore }
}

function seedShow(sqlite, id, overrides = {}) {
  const row = {
    id,
    title: id,
    year: 2026,
    content_kind: 'series',
    poster: `https://img.example/${id}.jpg`,
    backdrop: `https://img.example/${id}-bd.jpg`,
    poster_hd: `/api/img/tmdb/w500/${id.replace(/[^A-Za-z0-9_]/g, '_')}_poster.jpg`,
    backdrop_hd: `/api/img/tmdb/w1280/${id.replace(/[^A-Za-z0-9_]/g, '_')}_backdrop.jpg`,
    remarks: '全2集',
    area: '中国大陆',
    language: '国语',
    actors: '[]',
    directors: '[]',
    description: '',
    genres: '["剧情"]',
    episode_count: 2,
    available_episode_count: 2,
    heat_value: 100,
    updated_at: now(),
    synced_at: now(),
    fetched_at: now(),
    ...overrides,
  }
  sqlite.prepare(`INSERT INTO shows(id,title,year,content_kind,poster,backdrop,poster_hd,backdrop_hd,remarks,area,language,actors,directors,description,genres,episode_count,available_episode_count,heat_value,updated_at,synced_at,fetched_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    row.id, row.title, row.year, row.content_kind, row.poster, row.backdrop, row.poster_hd, row.backdrop_hd,
    row.remarks, row.area, row.language, row.actors, row.directors, row.description, row.genres,
    row.episode_count, row.available_episode_count, row.heat_value, row.updated_at, row.synced_at, row.fetched_at
  )
}

test('D1 schema / migrate-v13 增加 poster_hd、backdrop_hd 字段', () => {
  assert.match(schema, /poster_hd TEXT/)
  assert.match(schema, /backdrop_hd TEXT/)
  const migrate = read('worker/api/migrate-v13.sql')
  assert.match(migrate, /ALTER TABLE shows ADD COLUMN poster_hd TEXT/)
  assert.match(migrate, /ALTER TABLE shows ADD COLUMN backdrop_hd TEXT/)
})

test('API /api/list 与 /api/show 返回 poster_hd / backdrop_hd', async (t) => {
  const { sqlite, request } = fixture(t)
  seedShow(sqlite, 'show-a')
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run('show-a', 0, 1, '第1集', 'tok-a')
  const list = await (await request('/api/list?cat=tv&limit=10&page=1')).json()
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0].poster_hd, '/api/img/tmdb/w500/show_a_poster.jpg')
  assert.equal(list.items[0].backdrop_hd, '/api/img/tmdb/w1280/show_a_backdrop.jpg')
  const show = await (await request('/api/show?id=show-a')).json()
  assert.equal(show.poster_hd, '/api/img/tmdb/w500/show_a_poster.jpg')
  assert.equal(show.backdrop_hd, '/api/img/tmdb/w1280/show_a_backdrop.jpg')
})

test('API /api/home-feed 从 shows 表补齐 feed 条目的 poster_hd / backdrop_hd', async (t) => {
  const { sqlite, request } = fixture(t)
  seedShow(sqlite, 'feed-show')
  seedShow(sqlite, 'feed-no-hd', { poster_hd: null, backdrop_hd: null })
  const items = [
    { id: 'feed-show', title: '甲', poster: 'https://img.example/a.jpg', backdrop: 'https://img.example/a-bd.jpg' },
    { id: 'feed-no-hd', title: '乙', poster: 'https://img.example/b.jpg' },
  ]
  sqlite.prepare('INSERT INTO feed_rows(row_id,section_id,title,subtitle,position,items,synced_at) VALUES(?,?,?,?,?,?,?)')
    .run('hot', 'feed_sec_everyone_watching', '大家都在看', '', 0, JSON.stringify(items), now())
  const feed = await (await request('/api/home-feed')).json()
  const row = feed.rows.hot
  assert.equal(row[0].poster_hd, '/api/img/tmdb/w500/feed_show_poster.jpg')
  assert.equal(row[0].backdrop_hd, '/api/img/tmdb/w1280/feed_show_backdrop.jpg')
  assert.equal(row[1].poster_hd, '')
  assert.equal(row[1].backdrop_hd, '')
  // 旧缓存键已作废
  assert.match(read('worker/api/src/index.js'), /\/api\/home-feed\?v=6/)
})

test('API 用户进度查询带上 poster_hd / backdrop_hd 供继续观看使用', () => {
  const src = read('worker/api/src/index.js')
  const progressFn = src.slice(src.indexOf('async function listUserProgress'), src.indexOf('async function saveUserProgress'))
  assert.match(progressFn, /s\.poster,s\.poster_hd,s\.backdrop_hd,s\.content_kind/)
  assert.match(progressFn, /poster_hd: row\.poster_hd \|\| ''/)
  assert.match(progressFn, /backdrop_hd: row\.backdrop_hd \|\| ''/)
})

test('图片代理路径校验：只允许 w500 / w1280 与合法 TMDB 文件名', () => {
  assert.equal(hdImagePath('w500', '/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg'), '/api/img/tmdb/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg')
  assert.equal(hdImagePath('w1280', '/backdrop-1.jpg'), '/api/img/tmdb/w1280/backdrop-1.jpg')
  assert.equal(hdImagePath('original', '/a12345678.jpg'), '')
  assert.equal(hdImagePath('w500', '../etc/passwd'), '')
  assert.equal(hdImagePath('w500', 'short.jpg'), '')
  assert.equal(isHdImagePath('/api/img/tmdb/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg'), true)
  assert.equal(isHdImagePath('https://evil.example/x.jpg'), false)
  assert.deepEqual([...TMDB_IMAGE_SIZES].sort(), ['w1280', 'w500'])
  const parsed = parseTmdbImagePath('/api/img/tmdb/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg')
  assert.equal(parsed.upstream, 'https://image.tmdb.org/t/p/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg')
  assert.equal(parseTmdbImagePath('/api/img/tmdb/w999/abcdefgh.jpg'), null)
  assert.equal(parseTmdbImagePath('/api/img/tmdb/w500/..%2f..%2fetc'), null)
})

test('API 图片代理：经自有路径拉取 TMDB 并写入缓存，非法请求拒绝且不触发上游', async (t) => {
  const { request, cacheStore } = fixture(t)
  let fetches = 0
  t.mock.method(globalThis, 'fetch', async (input) => {
    fetches++
    assert.match(String(input), /^https:\/\/image\.tmdb\.org\/t\/p\/w500\/dng0wh3j1DgTc6YCdCnNd4oxnmu\.jpg$/)
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
  })
  const r1 = await request('/api/img/tmdb/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg')
  assert.equal(r1.status, 200)
  assert.equal(r1.headers.get('content-type'), 'image/jpeg')
  assert.match(r1.headers.get('cache-control'), /max-age=31536000/)
  assert.equal((await r1.arrayBuffer()).byteLength, 4)
  assert.equal(fetches, 1)
  assert.equal(cacheStore.size, 1)
  // 第二次命中缓存，不再请求上游
  const r2 = await request('/api/img/tmdb/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg')
  assert.equal(r2.status, 200)
  assert.equal(fetches, 1)
  // 非法尺寸 / 路径 / 方法
  const bad = await request('/api/img/tmdb/w999/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg')
  assert.equal(bad.status, 404)
  const post = await request('/api/img/tmdb/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg', { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(fetches, 1)
})

test('图片代理：上游返回图片才缓存，非图片响应返回 502 且不污染缓存', async (t) => {
  const { request, cacheStore } = fixture(t)
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>blocked</html>', { status: 200, headers: { 'content-type': 'text/html' } }))
  const res = await request('/api/img/tmdb/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg')
  assert.equal(res.status, 502)
  assert.equal(cacheStore.size, 0)
})

test('补图匹配：标题标准化后完全相等且年份完全相等才采用', () => {
  assert.equal(normalizeTitle('戴高乐之战：我写下你的名字'), normalizeTitle('戴高乐之战:我写下你的名字'))
  assert.equal(mediaTypeForKind('movie'), 'movie')
  assert.equal(mediaTypeForKind('series'), 'tv')
  const show = { title: '沙丘3', year: 2026, kind: 'movie' }
  const payload = {
    results: [
      { id: 1, title: '沙丘3：别的片', release_date: '2026-12-18', popularity: 99 },
      { id: 2, title: '沙丘3', release_date: '2025-01-01', popularity: 99 },
      { id: 3, title: '沙丘3', release_date: '2026-12-18', popularity: 20, poster_path: '/a12345678.jpg' },
      { id: 4, title: '沙丘3', release_date: '2026-11-01', popularity: 50, poster_path: '/b12345678.jpg' },
    ],
  }
  const hit = matchTmdbCandidate(show, payload, 'movie')
  assert.equal(hit.id, 4, '多条同名同年时取 popularity 最高')
  assert.equal(matchTmdbCandidate({ title: '沙丘3', year: 2024, kind: 'movie' }, payload, 'movie'), null, '年份不对不采用')
  assert.equal(matchTmdbCandidate({ title: '沙丘3', year: '', kind: 'movie' }, payload, 'movie'), null, '片库无年份不采用')
  assert.equal(matchTmdbCandidate({ title: '其他片', year: 2026, kind: 'movie' }, payload, 'movie'), null, '片名不同不采用')
  assert.equal(matchTmdbCandidate({ title: '拾荒者', year: 2026, kind: 'series' }, { results: [{ id: 9, name: '拾荒者', first_air_date: '2026-03-01', popularity: 1 }] }, 'tv').id, 9)
})

test('补图匹配：分季条目按「第N季」匹配 TMDB 同季且年份一致，特别篇按后缀匹配', () => {
  assert.equal(normalizeTitle('色‧戒'), normalizeTitle('色戒'))
  assert.deepEqual(parseSeasonInfo('风骚律师 第2季'), { baseTitle: '风骚律师', seasonNumber: 2 })
  assert.deepEqual(parseSeasonInfo('王牌对王牌 第九季'), { baseTitle: '王牌对王牌', seasonNumber: 9 })
  assert.deepEqual(parseSeasonInfo('现在就出发 第4季'), { baseTitle: '现在就出发', seasonNumber: 4 })
  assert.deepEqual(parseSpinOffInfo('奔跑吧·大湾区篇'), { baseTitle: '奔跑吧', suffix: '大湾区篇' })
  assert.equal(parseSeasonInfo('普通剧名'), null)

  const bcs = {
    seasons: [
      { season_number: 1, name: '第 1 季', air_date: '2015-02-08', poster_path: '/s1poster.jpg' },
      { season_number: 2, name: '第 2 季', air_date: '2016-02-15', poster_path: '/s2poster.jpg' },
    ],
  }
  assert.equal(matchSeasonByNumber(bcs, 2, 2016).poster_path, '/s2poster.jpg', '同季同年直接命中')
  assert.equal(matchSeasonByNumber(bcs, 2, 2020, { tolerance: 1 }), null, '年份差太多不采用')
  assert.equal(matchSeasonByNumber(bcs, 2, 2017, { tolerance: 1 }).poster_path, '/s2poster.jpg', '明确第N季允许相邻一年误差')

  const aces = { seasons: [{ season_number: 9, name: '第 9 季', air_date: '2025-08-29', poster_path: '/s9poster.jpg' }] }
  assert.equal(matchSeasonByNumber(aces, 9, 2026, { tolerance: 1 }).poster_path, '/s9poster.jpg')

  const spin = { seasons: [{ season_number: 7, name: '大湾区篇', air_date: '2026-11-21', poster_path: '/gbaposter.jpg' }] }
  assert.equal(matchSeasonByName(spin, '大湾区篇', 2026).poster_path, '/gbaposter.jpg')
  assert.equal(matchSeasonByName(spin, '大湾区篇', 2025), null)
  assert.equal(matchSeriesCandidates({ results: [{ id: 1, name: '奔跑吧', popularity: 10 }, { id: 2, name: '奔跑吧·特别篇', popularity: 5 }] }, '奔跑吧', { prefix: true }).length, 2)
})

test('补图匹配：缺年份重复条目仅在 TMDB 同名唯一时采用', () => {
  const payload = { results: [{ id: 345796, name: '请再好好活一次', first_air_date: '2026-12-16', popularity: 6 }] }
  assert.equal(matchUniqueTitleCandidate({ title: '请再好好活一次', year: null }, payload).id, 345796)
  assert.equal(matchUniqueTitleCandidate({ title: '请再好好活一次', year: 2026 }, payload), null, '已有年份走严格年份匹配')
  const dup = { results: [{ id: 1, name: '同名剧', first_air_date: '2020-01-01' }, { id: 2, name: '同名剧', first_air_date: '2024-01-01' }] }
  assert.equal(matchUniqueTitleCandidate({ title: '同名剧', year: null }, dup), null, '同名多部不猜')
})

test('补图选图：分季优先用该季海报，横图不足时用整部剧的合格横图', () => {
  const season = { poster_path: '/seasonposter.jpg' }
  const seasonImages = {
    posters: [{ file_path: '/seasonposter.jpg', width: 1000, height: 1500, iso_639_1: 'zh' }],
    backdrops: [],
  }
  const seriesImages = {
    backdrops: [{ file_path: '/seriesbackdrop.jpg', width: 1920, height: 1080, aspect_ratio: 1.78, iso_639_1: null }],
  }
  const picked = pickSeasonHdPaths(season, seasonImages, seriesImages)
  assert.equal(picked.poster_hd, '/api/img/tmdb/w500/seasonposter.jpg')
  assert.equal(picked.backdrop_hd, '/api/img/tmdb/w1280/seriesbackdrop.jpg')
  const none = pickSeasonHdPaths({ poster_path: null }, { posters: [], backdrops: [] }, null)
  assert.equal(none.poster_hd, null)
  assert.equal(none.backdrop_hd, null)
})

test('补图选图：poster 用 w500，backdrop 只取原宽 >=1280 且宽高比 >=1.2，没有就保持空', () => {
  const paths = pickHdPaths(
    { poster_path: '/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg' },
    {
      backdrops: [
        { file_path: '/small123456.jpg', width: 780, height: 439, aspect_ratio: 1.77, iso_639_1: null },
        { file_path: '/square12345.jpg', width: 1280, height: 1280, aspect_ratio: 1.0, iso_639_1: null },
        { file_path: '/wide123456.jpg', width: 1920, height: 1080, aspect_ratio: 1.78, iso_639_1: null, vote_average: 7.5 },
        { file_path: '/widezh12345.jpg', width: 2560, height: 1440, aspect_ratio: 1.78, iso_639_1: 'zh', vote_average: 9 },
      ],
    }
  )
  assert.equal(paths.poster_hd, '/api/img/tmdb/w500/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg')
  assert.equal(paths.backdrop_hd, '/api/img/tmdb/w1280/wide123456.jpg', '优先无文字图，且宽高比/宽度达标')
  const none = pickHdPaths({ poster_path: null }, {
    posters: [{ file_path: '/poster12345.jpg', width: 500, height: 750, iso_639_1: null }],
    backdrops: [{ file_path: '/small123456.jpg', width: 780, height: 439, aspect_ratio: 1.77 }],
  })
  assert.equal(none.poster_hd, '/api/img/tmdb/w500/poster12345.jpg', '搜索结果没海报时回退可用海报')
  assert.equal(none.backdrop_hd, null, '没有合格横图保持空')
  assert.equal(pickHdPaths(null, {}).poster_hd, null)
  assert.equal(pickHdPaths(null, {}).backdrop_hd, null)
})

test('补图 SQL：配不上置空、特殊字符转义', () => {
  assert.equal(buildUpdateSql({ id: "a'b" }, '/api/img/tmdb/w500/abcdefgh.jpg', null),
    "UPDATE shows SET poster_hd='/api/img/tmdb/w500/abcdefgh.jpg', backdrop_hd=NULL WHERE id='a''b';")
  assert.equal(buildUpdateSql({ id: 'x' }, null, null), "UPDATE shows SET poster_hd=NULL, backdrop_hd=NULL WHERE id='x';")
})

test('前端海报契约：有 poster_hd 用 poster_hd；卡片统一 2:3 cover；仅高宽比 < 1.2 的横图模糊补边', () => {
  const shell = read('src/shell.js')
  const css = read('src/styles-premium.css')
  assert.match(shell, /posterSrc\(show[^)]*\)\s*\{\s*return resolveImageUrl\(show\?\.poster_hd \|\| show\?\.poster\) \|\| posterSVG/)
  assert.match(shell, /naturalHeight\*5<this\.naturalWidth\*6\)this\.closest\('\.p-media'\)\?\.classList\.add\('is-wide'\)/)
  assert.match(css, /\.pcard \.poster, \.hbo-home \.pcard \.poster \{[\s\S]*?object-fit:\s*cover; object-position:\s*center top;/)
  assert.match(css, /\.pcard \.p-media\.is-wide \.poster[\s\S]*?object-fit:\s*contain/)
  assert.match(read('src/styles-premium.css'), /\.pw\.hbo-detail \.pw-related \.poster \{[\s\S]*?object-fit:\s*cover; object-position:\s*center top;/)
})

test('前端首页：轮播只用有合格横图（backdrop_hd）的片；hero/继续观看/feed 读取 hd 字段', () => {
  const home = read('src/pages/home.js')
  assert.match(home, /poster_hd:\s*r\.poster_hd \|\| ''/)
  assert.match(home, /backdrop_hd:\s*r\.backdrop_hd \|\| ''/)
  assert.match(home, /\.filter\(\(s\) => !!s\.backdrop_hd\)/)
  assert.match(home, /const backdrop = resolveImageUrl\(show\.backdrop_hd\)/)
  const hero = home.slice(home.indexOf('function heroSlideHTML'), home.indexOf('function renderHero'))
  assert.doesNotMatch(hero, /show\.backdrop(?!_hd)/, 'hero 不得用未验证宽度的旧 backdrop')
  assert.doesNotMatch(hero, /show\.backdrop \|\|/, 'hero 不得回退旧 backdrop')
  const enrich = home.slice(home.indexOf('async function enrichHero'), home.indexOf('function searchLayerHTML'))
  assert.match(enrich, /remote\.backdrop_hd && !show\.backdrop_hd/)
  assert.doesNotMatch(enrich, /remote\.backdrop(?!_hd)/)
  assert.match(home, /const hasBackdrop = !!backdrop/)
  assert.match(home, /poster_hd:\s*row\.poster_hd \|\| ''/)
})

test('前端详情：背景只用 backdrop_hd；没有合格横图时暗色渐变底 + 右侧正常尺寸海报；选集无海报小图', () => {
  const player = read('src/pages/player.js')
  const hbo = read('src/player-hbo.js')
  const css = read('src/styles-premium.css')
  assert.match(player, /const detailBackdrop = resolveImageUrl\(show\.backdrop_hd\)/)
  assert.match(player, /no-detail-backdrop/)
  assert.match(player, /poster_hd: s\.poster_hd \|\| ''/)
  assert.match(player, /backdrop_hd: s\.backdrop_hd \|\| ''/)
  assert.doesNotMatch(player, /setBackdrop\(document\.querySelector\('\.pw-detail-bg'\), posterSrc/)
  assert.match(hbo, /resolveImageUrl\(remote\.backdrop_hd\)/)
  assert.doesNotMatch(hbo, /remote\.backdrop(?!_hd)/)
  assert.match(hbo, /premium-detail-poster/)
  assert.match(css, /\.pw\.hbo-detail\.no-detail-backdrop \.pw-detail-bg \{[\s\S]*?radial-gradient[\s\S]*?linear-gradient/)
  assert.match(css, /\.premium-detail-poster \{[\s\S]*?aspect-ratio:\s*2 \/ 3/)
  assert.match(css, /\.premium-detail-poster img \{[\s\S]*?object-fit:\s*cover; object-position:\s*center top/)
  assert.match(css, /\.pw\.has-detail-backdrop \.premium-detail-poster \{ display:\s*none; \}/)
  assert.doesNotMatch(hbo, /ep-thumb|decorateEpisodes|\bstills\b/)
})
