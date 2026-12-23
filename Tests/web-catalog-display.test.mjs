import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { mergeEpisodes, officialEpisodeCount } from '../worker/api/src/episode-merge.js'
import { cardMeta, statusLabel, shortKind } from '../src/catalog-display.js'
import { mergeEpisodeList } from '../src/episode-list.js'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const schema = read('worker/api/schema.sql')
const hotSql = existsSync(new URL('../worker/api/migrate-v5.sql', import.meta.url)) ? read('worker/api/migrate-v5.sql') : ''

const now = () => new Date().toISOString()

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  if (hotSql) sqlite.exec(hotSql)
  globalThis.caches = { default: { match: async () => null, put: async () => {} } }
  const env = {
    TVBOX_KEY: 'tv-secret',
    KJ_SECRET: 'test-secret',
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
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected upstream fetch') })
  const ctx = { waitUntil() {} }
  const request = (path, options) => worker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, options), env, ctx)
  return { sqlite, request }
}

function seedShow(sqlite, id, overrides = {}) {
  const row = {
    id,
    title: id,
    year: 2026,
    content_kind: 'series',
    poster: `https://img.example/${id}.jpg`,
    backdrop: `https://img.example/${id}-bd.jpg`,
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
  sqlite.prepare(`INSERT INTO shows(id,title,year,content_kind,poster,backdrop,remarks,area,language,actors,directors,description,genres,episode_count,available_episode_count,heat_value,updated_at,synced_at,fetched_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    row.id, row.title, row.year, row.content_kind, row.poster, row.backdrop, row.remarks, row.area, row.language,
    row.actors, row.directors, row.description, row.genres, row.episode_count, row.available_episode_count,
    row.heat_value, row.updated_at, row.synced_at, row.fetched_at
  )
}

function seedEpisode(sqlite, showId, idx, number, title = `第${number}集`) {
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run(showId, idx, number, title, `token-${showId}-${idx}`)
}

test('卡片小字：类型 + 更新状态/年份，不编造', () => {
  assert.equal(shortKind({ kind: 'series' }), '剧')
  assert.equal(shortKind({ kind: 'movie' }), '电影')
  assert.equal(shortKind({ kind: 'variety' }), '综艺')
  assert.equal(shortKind({ kind: 'anime' }), '动漫')
  assert.equal(statusLabel({ remarks: '更新至19集', year: 2026 }), '更新至第19集')
  assert.equal(statusLabel({ remarks: '全36集', year: 2022 }), '全 36 集')
  assert.equal(statusLabel({ remarks: '高清', year: 2025 }), '2025')
  assert.equal(statusLabel({ remarks: '第6期', year: 2026 }), '第6期')
  assert.equal(cardMeta({ kind: 'series', remarks: '更新至12集', year: 2026 }), '剧 · 更新至第12集')
  assert.equal(cardMeta({ kind: 'movie', remarks: '高清', year: 2025 }), '电影 · 2025')
  assert.equal(cardMeta({ kind: 'series', year: '' }), '剧')
})

test('mergeEpisodes 按集号去重并裁到官方集数：《交锋》88 → 40', () => {
  const episodes = []
  for (let n = 1; n <= 48; n++) episodes.push({ idx: n - 1, label: `第${n}集`, token: `t${n}` })
  for (let n = 1; n <= 40; n++) episodes.push({ idx: 48 + n - 1, label: `第${n}集`, token: `dup${n}` })
  const merged = mergeEpisodes(episodes, { remarks: '更新至40集' })
  assert.equal(merged.episodes.length, 40)
  assert.deepEqual(merged.episodes.map((e) => e.label), Array.from({ length: 40 }, (_, i) => `第${i + 1}集`))
  assert.equal(new Set(merged.episodes.map((e) => e.label)).size, 40)
  assert.equal(merged.episodes[0].idx, 0)
  assert.equal(merged.episodes[39].idx, 39)
  assert.equal(officialEpisodeCount('更新至40集'), 40)
  assert.equal(officialEpisodeCount('全 36 集'), 36)
  assert.equal(officialEpisodeCount('', 12, 8), 12)
})

test('mergeEpisodes 非正片进花絮；综艺上下期/加更版保留并保持播出顺序', () => {
  const variety = [
    { idx: 0, label: '第1期上', token: 'a' },
    { idx: 1, label: '第1期下', token: 'b' },
    { idx: 2, label: '第1期加更版', token: 'c' },
    { idx: 3, label: '第2期', token: 'd' },
    { idx: 4, label: '花絮：幕后', token: 'e' },
    { idx: 5, label: '预告片', token: 'f' },
  ]
  const merged = mergeEpisodes(variety, { remarks: '第2期' })
  assert.deepEqual(merged.episodes.map((e) => e.label), ['第1期上', '第1期下', '第1期加更版', '第2期'])
  assert.deepEqual(merged.extras.map((e) => e.label), ['花絮：幕后', '预告片'])
})

test('前端 episode-list 同集去重、裁官方集数、过滤非正片', () => {
  const eps = [
    { idx: 0, label: '第1集' }, { idx: 1, label: '第2集' }, { idx: 2, label: '第3集' },
    { idx: 3, label: '第1集' }, { idx: 4, label: '第2集' }, { idx: 5, label: '花絮' },
  ]
  const out = mergeEpisodeList(eps, { remarks: '更新至2集' })
  assert.deepEqual(out.episodes.map((e) => e.label), ['第1集', '第2集'])
  assert.deepEqual(out.extras.map((e) => e.label), ['花絮'])
})

test('API /api/show 返回去重后的正片集数与选集，不再出现 88 集', async (t) => {
  const { sqlite, request } = fixture(t)
  seedShow(sqlite, 'jiaofeng', { title: '交锋', remarks: '更新至40集', episode_count: null, available_episode_count: null })
  for (let n = 1; n <= 48; n++) seedEpisode(sqlite, 'jiaofeng', n - 1, n, `第${n}集`)
  for (let n = 1; n <= 40; n++) seedEpisode(sqlite, 'jiaofeng', 48 + n - 1, n, `第${n}集`)
  sqlite.prepare("INSERT INTO episodes(show_id,idx,number,title,token) VALUES('jiaofeng',88,99,'花絮：幕后','extra')").run()
  const body = await (await request('/api/show?id=jiaofeng')).json()
  assert.equal(body.episodes.length, 40)
  assert.equal(body.episodeCount, 40)
  assert.equal(body.availableEpisodeCount, 40)
  assert.deepEqual(body.episodes.map((e) => e.label), Array.from({ length: 40 }, (_, i) => `第${i + 1}集`))
  assert.equal(body.extras.length, 1)
  assert.equal(body.episodes.some((e) => /花絮/.test(e.label)), false)
})

test('API /api/list 分页 total 真实、跨页顺序稳定无重复，并支持地区分组筛选', async (t) => {
  const { sqlite, request } = fixture(t)
  const areas = ['中国大陆', '韩国', '日本', '美国', '英国', '加拿大', '澳大利亚', '欧美', '法国', '中国香港', '泰国', '']
  for (let i = 0; i < 150; i++) {
    const area = areas[i % areas.length]
    seedShow(sqlite, `tv-${String(i).padStart(3, '0')}`, { title: `剧${i}`, area, heat_value: 1000 - i })
  }
  seedShow(sqlite, 'movie-1', { title: '电影', content_kind: 'movie', area: '美国', heat_value: 999 })
  // 模拟 hot_rank 仅覆盖前 100
  for (let i = 0; i < 100; i++) {
    sqlite.prepare('INSERT OR REPLACE INTO hot_rank(kind,rank,show_id,heat_value,synced_at) VALUES(?,?,?,?,?)')
      .run('series', i + 1, `tv-${String(i).padStart(3, '0')}`, 1000 - i, now())
  }
  const p1 = await (await request('/api/list?cat=tv&sort=heat&limit=60&page=1')).json()
  const p2 = await (await request('/api/list?cat=tv&sort=heat&limit=60&page=2')).json()
  const p3 = await (await request('/api/list?cat=tv&sort=heat&limit=60&page=3')).json()
  assert.equal(p1.total, 150)
  assert.equal(p2.total, 150)
  assert.equal(p3.total, 150)
  const all = [...p1.items, ...p2.items, ...p3.items]
  assert.equal(all.length, 150)
  assert.equal(new Set(all.map((it) => it.id)).size, 150, '跨页不能重复/跳条')
  assert.equal(all[0].id, 'tv-000')
  assert.equal(all[99].id, 'tv-099')

  for (const [group, expected] of [['cn', ['中国大陆']], ['kr', ['韩国']], ['jp', ['日本']], ['west', ['美国', '英国', '加拿大', '澳大利亚', '欧美', '法国']]]) {
    const res = await (await request(`/api/list?cat=tv&sort=heat&limit=60&page=1&areaGroup=${group}`)).json()
    assert.ok(res.total >= 1)
    assert.equal(res.items.every((it) => expected.includes(it.area)), true, `${group} 不能混入其他地区`)
  }
  const allRegions = await (await request('/api/list?cat=tv&sort=heat&limit=60&page=1')).json()
  assert.equal(allRegions.items.some((it) => it.area === '中国香港' || it.area === '泰国'), true, '其他地区只在全部')
})

test('前端卡片：片名与小字常显、竖版海报完整不裁、继续观看显示看到第N集', () => {
  const shell = read('src/shell.js')
  const home = read('src/pages/home.js')
  const css = read('src/styles-premium.css')
  assert.match(shell, /cardMeta\(show\)/)
  assert.match(shell, /class="p-title"[^>]*title=/, '片名带 title 全名')
  assert.match(shell, /class="p-meta"/)
  assert.match(css, /\.pcard-link \.p-title[\s\S]*?opacity:\s*1/, '片名常显')
  assert.match(css, /\.pcard-link \.p-meta[\s\S]*?opacity:\s*1/, '小字常显')
  assert.doesNotMatch(css, /\.hbo-home \.pcard \.poster\s*\{[^}]*aspect-ratio:\s*16 \/ 9/, '竖版卡片不再塞进 16:9 裁剪')
  assert.match(css, /\.pcard \.poster[\s\S]*?object-fit:\s*contain/)
  assert.match(css, /\.p-media[\s\S]*?aspect-ratio:\s*2 \/ 3/)
  assert.match(home, /看到\$\{episodeLabel\}/, '继续观看显示看到第N集')
  assert.match(home, /continue-blur/, '无横图时竖图 contain + 模糊背景')
})

test('分类页：首屏 ≥100、滚动自动分页、到底提示、电视剧地区子分类与记忆', () => {
  const home = read('src/pages/home.js')
  assert.match(home, /BROWSE_PAGE\s*=\s*60/)
  assert.match(home, /已经到底了/)
  assert.match(home, /browseSentinel/)
  assert.match(home, /IntersectionObserver/)
  assert.match(home, /areaGroup/)
  assert.match(home, /LIBRARY_REGIONS\s*=\s*\[/)
  for (const label of ['全部', '国产', '韩国', '日本', '欧美']) assert.match(home, new RegExp(label))
  assert.match(home, /kj-lib-tv-area/)
  assert.match(home, /scrollTop|scrollY|scrollTo/, '返回时恢复滚动位置')
  assert.match(home, /params\.set\('areaGroup', b\.areaGroup\)/, '列表请求携带 areaGroup')
  const css = read('src/styles-premium.css')
  assert.match(css, /\.browse-end/)
})

test('播放页与数据层使用去重后的同一份集列表', () => {
  const player = read('src/pages/player.js')
  const data = read('src/data.js')
  assert.match(player, /mergeEpisodeList/)
  assert.match(data, /mergeEpisodeList/)
})

test('常驻门禁脚本存在并写入送审清单', () => {
  assert.equal(existsSync(new URL('../scripts/check-web-catalog-display.mjs', import.meta.url)), true)
  const script = read('scripts/check-web-catalog-display.mjs')
  for (const key of ['card-title', 'poster', 'episode', 'category']) assert.match(script, new RegExp(key))
  const checklist = read('README.md') + (existsSync(new URL('../docs/review-checklist.md', import.meta.url)) ? read('docs/review-checklist.md') : '')
  assert.match(checklist, /check-web-catalog-display\.mjs/)
})
