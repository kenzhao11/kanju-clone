import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { episodeLabel, listRow, maccmsTvbox, parseTvPath, secretEqual } from '../worker/api/src/maccms.js'
import { matchesLineKey } from '../worker/api/src/line-key.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')

function fixture(t, handleFetch = null) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const fetchLog = []
  const pending = []
  const env = {
    TVBOX_KEY: 'tv-secret',
    KJ_SECRET: 'test-secret',
    CN_RELAY_URL: 'https://relay.example',
    CN_RELAY_KEY: 'relay-secret',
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
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    fetchLog.push(String(input))
    if (handleFetch) return handleFetch(input, init)
    throw new Error('unexpected upstream fetch')
  })
  const ctx = { waitUntil(promise) { pending.push(promise) } }
  const request = (path, options) => worker.fetch(new Request(`https://zhuiju.dpdns.org${path}`, options), env, ctx)
  return { sqlite, env, request, fetchLog, pending }
}

const now = () => new Date().toISOString()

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
    actors: '["演员甲","演员乙"]',
    directors: '["导演甲"]',
    description: `简介-${id}`,
    genres: '["剧情"]',
    episode_count: 2,
    heat_value: 100,
    updated_at: now(),
    synced_at: now(),
    fetched_at: now(),
    ...overrides,
  }
  sqlite.prepare(`INSERT INTO shows(id,title,year,content_kind,poster,remarks,area,language,actors,directors,description,genres,episode_count,heat_value,updated_at,synced_at,fetched_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    row.id, row.title, row.year, row.content_kind, row.poster, row.remarks, row.area, row.language,
    row.actors, row.directors, row.description, row.genres, row.episode_count, row.heat_value,
    row.updated_at, row.synced_at, row.fetched_at
  )
  for (let i = 0; i < row.episode_count; i++) seedEpisode(sqlite, id, i, i + 1)
  sqlite.prepare("INSERT OR REPLACE INTO meta(key,value,updated_at) VALUES(?,?,datetime('now'))").run(`episodes_synced_at:${id}`, now())
}

function seedEpisode(sqlite, showId, idx, number, title = `第${number}集`) {
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run(showId, idx, number, title, `token-${showId}-${idx}`)
}

function seedSource(sqlite, { show, ep, provider, label, kind = 'hls', url, status = 'ok', quality = null }) {
  sqlite.prepare(`INSERT OR REPLACE INTO sources(show_id,ep_idx,provider,label,url,kind,segments,duration,quality,status,checked_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(show, ep, provider, label, url, kind, null, null, quality, status, now())
}

test('maccms path parser decodes show, episode and line key', () => {
  const line = 'bytevod-lv3|1080P-官方S'
  const parsed = parseTvPath(`/tv/tv-secret/play/av_show%2F1/3/${encodeURIComponent(line)}.mp4`)
  assert.equal(parsed.kind, 'play')
  assert.equal(parsed.show, 'av_show/1')
  assert.equal(parsed.ep, 3)
  assert.equal(parsed.line, line)
  assert.equal(parsed.ext, 'mp4')
  assert.equal(parseTvPath('/tv/tv-secret/api.php/provide/vod').kind, 'vod')
  assert.equal(parseTvPath('/tv/tv-secret/tvbox.json').kind, 'tvbox')
  assert.equal(parseTvPath('/not-tv/x'), null)
  // 缺密钥也要识别出路由类型，供调用方返回空数据 / 403 而不是 404。
  assert.equal(parseTvPath('/tv//api.php/provide/vod').kind, 'vod')
  assert.equal(parseTvPath('/tv//tvbox.json').kind, 'tvbox')
  assert.equal(parseTvPath('/tv//play/show-1/0/default.m3u8').kind, 'play')
  assert.equal(parseTvPath('/tv/tv-secret/lines').kind, 'lines')
  assert.equal(parseTvPath('/tv//lines').kind, 'lines')
})

test('episode labels keep existing titles and fall back to numbered episodes', () => {
  assert.equal(episodeLabel({ idx: 0, number: 1, title: '第1集' }), '第1集')
  assert.equal(episodeLabel({ idx: 2, number: 3, title: '3' }), '第3集')
  assert.equal(episodeLabel({ idx: 4, number: 5 }), '第5集')
  assert.equal(episodeLabel({ idx: 6, number: 7, title: '2026-11-21 第7期 上' }), '2026-11-21 第7期 上')
})

test('tvbox config echoes the request key and points at the vod route', () => {
  const config = maccmsTvbox('https://zhuiju.dpdns.org', 'a b')
  assert.deepEqual(config.sites[0], {
    key: 'apu',
    name: '阿噗影视',
    type: 1,
    searchable: 1,
    quickSearch: 1,
    api: 'https://zhuiju.dpdns.org/tv/a%20b/api.php/provide/vod',
  })
})

test('secret comparison is true only for the exact key', async () => {
  assert.equal(await secretEqual('tv-secret', 'tv-secret'), true)
  assert.equal(await secretEqual('tv-secret', 'tv-secret2'), false)
  assert.equal(await secretEqual('', 'tv-secret'), false)
  assert.equal(await secretEqual('tv-secret', undefined), false)
})

test('ac=list returns four Chinese classes, paging and search from D1 only', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  for (let i = 0; i < 61; i++) seedShow(sqlite, `tv-${i}`, { title: i === 0 ? '目标剧' : `剧集${i}`, content_kind: i % 2 ? 'short_drama' : 'series' })
  seedShow(sqlite, 'movie-1', { title: '目标电影', content_kind: 'movie', episode_count: 1 })
  seedShow(sqlite, 'anime-1', { title: '动画', content_kind: 'anime', episode_count: 1 })
  seedShow(sqlite, 'variety-1', { title: '综艺', content_kind: 'variety', episode_count: 1 })

  const all = await (await request('/tv/tv-secret/api.php/provide/vod?ac=list')).json()
  assert.equal(all.code, 1)
  assert.equal(all.page, 1)
  assert.equal(all.limit, 60)
  assert.equal(all.total, 64)
  assert.equal(all.pagecount, 2)
  assert.deepEqual(all.class.map((item) => [item.type_id, item.type_name]), [[1, '电视剧'], [2, '电影'], [3, '动漫'], [4, '综艺']])
  assert.equal(all.list.length, 60)
  assert.equal(all.list.every((item) => typeof item.vod_id === 'string' && item.vod_id.length > 0), true)
  assert.equal(all.list.some((item) => item.vod_id.startsWith('tv-')), true)

  const page2 = await (await request('/tv/tv-secret/api.php/provide/vod?ac=list&pg=2')).json()
  assert.equal(page2.page, 2)
  assert.equal(page2.list.length, 4)

  const tvPage2 = await (await request('/tv/tv-secret/api.php/provide/vod?ac=list&t=1&pg=2')).json()
  assert.equal(tvPage2.total, 61)
  assert.equal(tvPage2.pagecount, 2)
  assert.equal(tvPage2.list.length, 1)

  const search = await (await request('/tv/tv-secret/api.php/provide/vod?ac=list&wd=' + encodeURIComponent('目标'))).json()
  assert.equal(search.total, 2)
  assert.deepEqual(new Set(search.list.map((item) => item.vod_name)), new Set(['目标剧', '目标电影']))

  const filtered = await (await request('/tv/tv-secret/api.php/provide/vod?ac=list&t=2&wd=' + encodeURIComponent('目标'))).json()
  assert.equal(filtered.total, 1)
  assert.equal(filtered.list[0].vod_name, '目标电影')
  assert.equal(filtered.list[0].type_id, 2)
  assert.equal(filtered.list[0].type_name, '电影')

  const badType = await (await request('/tv/tv-secret/api.php/provide/vod?ac=list&t=999')).json()
  assert.equal(badType.list.length, 0)
  assert.equal(badType.total, 0)
  assert.equal(fetchLog.length, 0)
})

test('FongMi type=1 category query ac=detail without ids works as a paged list', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  for (let i = 0; i < 61; i++) seedShow(sqlite, `tv-${i}`, { title: i === 0 ? '分类目标' : `剧集${i}` })
  seedShow(sqlite, 'movie-1', { title: '电影', content_kind: 'movie', episode_count: 1 })

  // FongMi 在 site.type=1 时，分类请求发的是 ac=detail&t=&pg=，没有 ids。
  const page1 = await (await request('/tv/tv-secret/api.php/provide/vod?ac=detail&t=1&pg=1')).json()
  assert.equal(page1.code, 1)
  assert.equal(page1.page, 1)
  assert.equal(page1.total, 61)
  assert.equal(page1.list.length, 60)
  assert.equal(page1.list.every((item) => item.type_id === 1), true)

  const page2 = await (await request('/tv/tv-secret/api.php/provide/vod?ac=detail&t=1&pg=2')).json()
  assert.equal(page2.page, 2)
  assert.equal(page2.list.length, 1)

  const search = await (await request('/tv/tv-secret/api.php/provide/vod?ac=videolist&t=1&wd=' + encodeURIComponent('分类目标'))).json()
  assert.equal(search.total, 1)
  assert.equal(search.list[0].vod_name, '分类目标')
  assert.equal(fetchLog.length, 0)
})

test('ac=detail returns D1 metadata and 默认 + source lines without resolving media', async (t) => {
  const { sqlite, request, fetchLog, pending } = fixture(t)
  seedShow(sqlite, 'show-1', { title: '仙逆', episode_count: 2, description: '剧情简介' })
  seedSource(sqlite, { show: 'show-1', ep: 0, provider: 'bytevod-lv3', label: '1080P-官方S', kind: 'mp4', url: 'https://media.example/1.mp4', quality: 1080 })
  seedSource(sqlite, { show: 'show-1', ep: 1, provider: 'bytevod-lv3', label: '1080P-官方S', kind: 'mp4', url: 'https://media.example/2.mp4', quality: 1080 })
  seedSource(sqlite, { show: 'show-1', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/hongniu-1.m3u8' })
  seedSource(sqlite, { show: 'show-1', ep: 0, provider: 'dead', label: '坏线路', kind: 'hls', url: 'https://media.example/dead.m3u8', status: 'http_403' })
  seedSource(sqlite, { show: 'show-1', ep: 1, provider: 'dup-provider', label: '串集线路', kind: 'hls', url: 'https://media.example/dup.m3u8' })
  sqlite.prepare("INSERT INTO provider_health(show_id,provider,verdict,detail) VALUES('show-1','dup-provider','dup','串集')").run()

  const body = await (await request('/tv/tv-secret/api.php/provide/vod?ac=detail&ids=show-1')).json()
  assert.equal(body.code, 1)
  assert.equal(body.list.length, 1)
  const item = body.list[0]
  assert.equal(item.vod_id, 'show-1')
  assert.equal(item.vod_name, '仙逆')
  assert.equal(item.vod_year, '2024')
  assert.equal(item.vod_area, '中国大陆')
  assert.equal(item.vod_actor, '演员甲,演员乙')
  assert.equal(item.vod_director, '导演甲')
  assert.equal(item.vod_content, '剧情简介')
  assert.equal(item.type_id, 1)
  assert.equal(item.type_name, '电视剧')

  const from = item.vod_play_from.split('$$$')
  assert.deepEqual(from, ['默认', '1080P-官方S', '红牛资源'])
  const groups = item.vod_play_url.split('$$$')
  assert.equal(groups.length, 3)
  const defaultEpisodes = groups[0].split('#')
  assert.equal(defaultEpisodes.length, 2)
  assert.equal(defaultEpisodes[0], '第1集$https://zhuiju.dpdns.org/tv/tv-secret/play/show-1/0/default.m3u8')
  assert.equal(defaultEpisodes[1], '第2集$https://zhuiju.dpdns.org/tv/tv-secret/play/show-1/1/default.m3u8')

  const encodedLine = encodeURIComponent('bytevod-lv3|1080P-官方S')
  const sourceEpisodes = groups[1].split('#')
  assert.equal(sourceEpisodes.length, 2)
  assert.equal(sourceEpisodes[0], `第1集$https://zhuiju.dpdns.org/tv/tv-secret/play/show-1/0/${encodedLine}.mp4`)
  assert.equal(sourceEpisodes[1], `第2集$https://zhuiju.dpdns.org/tv/tv-secret/play/show-1/1/${encodedLine}.mp4`)

  const redEpisodes = groups[2].split('#')
  assert.equal(redEpisodes.length, 1)
  assert.match(redEpisodes[0], /^第1集\$https:\/\/zhuiju\.dpdns\.org\/tv\/tv-secret\/play\/show-1\/0\/.+\.m3u8$/)
  assert.equal(fetchLog.length, 0)
  // 新鲜集数表也会挂一个后台检查任务，但该任务不应发起任何上游/中转请求。
  await Promise.all(pending)
  assert.equal(fetchLog.length, 0)
})

test('play returns 302 to the existing playUrl result without a proxy', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  seedShow(sqlite, 'show-1', { episode_count: 2 })
  seedSource(sqlite, { show: 'show-1', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/show-1-ep0.m3u8' })
  sqlite.prepare("INSERT INTO origin_defaults(show_id,provider,label,ep_idx,ep_label) VALUES('show-1','hongniu','红牛资源',0,'第1集')").run()

  const response = await request('/tv/tv-secret/play/show-1/0/default.m3u8')
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), 'https://media.example/show-1-ep0.m3u8')
  assert.equal(fetchLog.length, 0)
})

test('wrong or missing key returns empty maccms data and never calls upstream', async (t) => {
  const { request, fetchLog } = fixture(t)
  for (const prefix of ['/tv/wrong', '/tv/']) {
    const list = await request(`${prefix}/api.php/provide/vod?ac=list`)
    assert.equal(list.status, 200)
    const listBody = await list.json()
    assert.equal(listBody.code, 1)
    assert.deepEqual(listBody.list, [])
    assert.equal(listBody.total, 0)

    const config = await (await request(`${prefix}/tvbox.json`)).json()
    assert.deepEqual(config, { sites: [] })

    const play = await request(`${prefix}/play/show-1/0/default.m3u8`)
    assert.equal(play.status, 403)
    assert.equal((await play.json()).error, 'forbidden')
  }
  assert.equal(fetchLog.length, 0)
})

test('explicit lineKey is strict and never falls back to another line; default may fall back', async (t) => {
  const lines = [
    { provider_id: 'mandarin', label: '1080P-官方Z', url: 'https://media.example/mandarin.mp4' },
    { provider_id: 'cantonese', label: '1080P-官方Z · 粤语', url: 'https://media.example/cantonese.mp4' },
  ]
  const { sqlite, request, env } = fixture(t, async (input) => {
    const url = new URL(input)
    if (url.hostname === 'kanju32.com' && url.pathname.startsWith('/v1/playback/resolve/')) {
      return Response.json({ current_episode: { episode_number: 1 }, line_options: lines })
    }
    if (url.hostname === 'media.example') {
      if (url.pathname.includes('cantonese')) return new Response(null, { status: 404 })
      const mp4 = new Uint8Array(2048)
      mp4.set(new TextEncoder().encode('ftyp'), 4)
      const response = new Response(mp4, { headers: { 'access-control-allow-origin': '*', 'content-type': 'video/mp4' } })
      Object.defineProperty(response, 'url', { value: url.href })
      return response
    }
    return new Response(null, { status: 404 })
  })
  delete env.CN_RELAY_URL
  seedShow(sqlite, 'strict-show-1', { episode_count: 1 })
  const cantoneseKey = encodeURIComponent('cantonese|1080P-官方Z · 粤语')
  const strict = await request(`/tv/tv-secret/play/strict-show-1/0/${cantoneseKey}.mp4`)
  assert.equal(strict.status, 502)
  assert.equal((await strict.json()).error, 'play unavailable')

  const fallback = await request('/tv/tv-secret/play/strict-show-1/0/default.m3u8')
  assert.equal(fallback.status, 302)
  assert.equal(fallback.headers.get('location'), 'https://media.example/mandarin.mp4')
})

test('tv lines endpoint returns every resolved line with raw-label lineKey and play urls', async (t) => {
  const rawLines = [
    { provider_id: 'official-a', label: '1080P-官方S', url: 'https://media.example/a.m3u8' },
    { provider_id: 'official-b', label: '4K海外-官方C', url: 'https://media.example/b.mp4' },
    { provider_id: 'official-c', label: '1080P#粤语$线路', url: 'https://media.example/c.m3u8' },
    { provider_id: 'official-d', label: '高清-官方D', url: 'resolve://ticket-4' },
    { provider_id: 'hongniu', label: '红牛资源', url: 'https://media.example/e.m3u8' },
    { provider_id: 'xinlang', label: '新浪资源', url: 'https://media.example/f.mp4' },
  ]
  const { sqlite, request, env, fetchLog } = fixture(t, async (input) => {
    const url = new URL(input)
    if (url.hostname === 'kanju32.com' && url.pathname.startsWith('/v1/playback/resolve/')) {
      return Response.json({ current_episode: { episode_number: 2 }, line_options: rawLines })
    }
    return new Response(null, { status: 404 })
  })
  delete env.CN_RELAY_URL
  seedShow(sqlite, 'tv-lines-show', { episode_count: 2 })
  const response = await request('/tv/tv-secret/lines?show=tv-lines-show&ep=1')
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.object, 'lines')
  assert.equal(body.episodeNumber, 2)
  assert.equal(body.options.length, 6, JSON.stringify(body))
  const byKey = new Map(body.options.map((option) => [option.lineKey, option]))
  const cantoneseRaw = 'official-c|1080P#粤语$线路'
  const cantonese = byKey.get(cantoneseRaw)
  assert.ok(cantonese, 'lineKey must keep the raw label: ' + JSON.stringify(body.options.map((o) => o.lineKey)))
  assert.equal(cantonese.label, '1080P 粤语 线路')
  assert.equal(cantonese.group, 'official')
  assert.equal(cantonese.provider, 'official-c')
  assert.ok(cantonese.m3u8 === 'https://media.example/c.m3u8')
  assert.equal(cantonese.mp4, undefined)
  assert.ok(cantonese.playUrl.includes(`/tv/tv-secret/play/tv-lines-show/1/${encodeURIComponent(cantoneseRaw)}.m3u8`), cantonese.playUrl)
  const parsed = parseTvPath(new URL(cantonese.playUrl).pathname)
  assert.equal(parsed.kind, 'play')
  assert.equal(parsed.line, cantoneseRaw)
  const mp4 = byKey.get('official-b|4K海外-官方C')
  assert.equal(mp4.mp4, 'https://media.example/b.mp4')
  assert.equal(mp4.m3u8, undefined)
  assert.ok(mp4.playUrl.endsWith('.mp4'))
  const ticket = byKey.get('official-d|高清-官方D')
  assert.equal(ticket.m3u8, undefined)
  assert.equal(ticket.mp4, undefined)
  assert.ok(ticket.playUrl.includes(encodeURIComponent('official-d|高清-官方D')))
  const groups = body.options.map((option) => option.group)
  const lastOfficial = groups.lastIndexOf('official')
  const firstNormal = groups.indexOf('normal')
  assert.ok(lastOfficial >= 0 && firstNormal > lastOfficial, 'official lines must come first: ' + groups.join(','))
  assert.ok(fetchLog.some((url) => url.includes('/v1/playback/resolve/')))
})

test('tv lines endpoint returns empty options for a wrong key without calling upstream', async (t) => {
  const { request, fetchLog } = fixture(t)
  for (const prefix of ['/tv/wrong', '/tv/']) {
    const response = await request(`${prefix}/lines?show=tv-lines-show&ep=0`)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.deepEqual(body.options, [])
  }
  assert.equal(fetchLog.length, 0)
})

test('tv lines endpoint returns empty options with a note when membership or level is required', async (t) => {
  const { sqlite, request, env } = fixture(t, async (input) => {
    const url = new URL(input)
    if (url.hostname === 'kanju32.com' && url.pathname.startsWith('/v1/playback/resolve/')) {
      return Response.json({ code: 'level_required', msg: '该线路需要更高等级或会员' }, { status: 403 })
    }
    return new Response(null, { status: 404 })
  })
  delete env.CN_RELAY_URL
  seedShow(sqlite, 'tv-lines-vip', { episode_count: 1 })
  const response = await request('/tv/tv-secret/lines?show=tv-lines-vip&ep=0')
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body.options, [])
  assert.match(String(body.note || ''), /会员|等级/)
})

test('line keys keep the raw label while display names are cleaned and URLs encode the raw key', async (t) => {
  const { sqlite, request, fetchLog } = fixture(t)
  seedShow(sqlite, 'show-1', { episode_count: 1 })
  const rawLabel = '1080P#粤语$线路'
  seedSource(sqlite, { show: 'show-1', ep: 0, provider: 'p1', label: rawLabel, kind: 'hls', url: 'https://media.example/1.m3u8' })
  const body = await (await request('/tv/tv-secret/api.php/provide/vod?ac=detail&ids=show-1')).json()
  const item = body.list[0]
  assert.equal(item.vod_play_from, '默认$$$1080P 粤语 线路')
  const group = item.vod_play_url.split('$$$')[1]
  const playUrl = group.slice(group.indexOf('$') + 1)
  assert.ok(playUrl.includes(encodeURIComponent(`p1|${rawLabel}`)), playUrl)
  const parsed = parseTvPath(new URL(playUrl).pathname)
  assert.equal(parsed.kind, 'play')
  assert.equal(parsed.line, `p1|${rawLabel}`)
  assert.equal(matchesLineKey({ provider: 'p1', label: rawLabel }, parsed.line), true)
  assert.equal(fetchLog.length, 0)
})
test('TV explicit line hits fresh verified D1 source and skips invalidate/parse', async (t) => {
  const { sqlite, request, env, fetchLog } = fixture(t)
  seedShow(sqlite, 'cache-line-show', { episode_count: 1 })
  seedSource(sqlite, { show: 'cache-line-show', ep: 0, provider: 'hongniu', label: '红牛资源', kind: 'hls', url: 'https://media.example/cache-line.m3u8' })
  sqlite.prepare("INSERT OR REPLACE INTO sources(show_id,ep_idx,provider,label,url,kind,status,checked_at) VALUES('cache-line-show',0,'old-provider','旧线路','https://media.example/old.m3u8','hls','ok','2020-01-01 00:00:00')").run()
  const key = encodeURIComponent(env.TVBOX_KEY)
  const line = encodeURIComponent('hongniu|红牛资源')
  const res = await request(`/tv/${key}/play/cache-line-show/0/${line}.m3u8`)
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), 'https://media.example/cache-line.m3u8')
  assert.equal(fetchLog.length, 0)
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM sources WHERE show_id='cache-line-show' AND provider='old-provider'").get().n, 1)
})

test('TV explicit line full resolve caches success per line in memory', async (t) => {
  let resolveCalls = 0
  const { sqlite, request, env } = fixture(t, async (input) => {
    const url = new URL(input)
    if (url.hostname === 'kanju32.com' && url.pathname.startsWith('/v1/playback/resolve/')) {
      resolveCalls += 1
      return Response.json({ current_episode: { episode_number: 1 }, line_options: [{ provider_id: 'mandarin', label: '1080P-官方Z', url: 'https://media.example/mandarin.mp4' }] })
    }
    if (url.hostname === 'media.example') {
      const mp4 = new Uint8Array(2048)
      mp4.set(new TextEncoder().encode('ftyp'), 4)
      const response = new Response(mp4, { headers: { 'access-control-allow-origin': '*', 'content-type': 'video/mp4' } })
      Object.defineProperty(response, 'url', { value: url.href })
      return response
    }
    return new Response(null, { status: 404 })
  })
  delete env.CN_RELAY_URL
  seedShow(sqlite, 'memory-line-show', { episode_count: 1 })
  const key = encodeURIComponent(env.TVBOX_KEY)
  const line = encodeURIComponent('mandarin|1080P-官方Z')
  const first = await request(`/tv/${key}/play/memory-line-show/0/${line}.mp4`)
  assert.equal(first.status, 302)
  assert.equal(resolveCalls, 1)
  const second = await request(`/tv/${key}/play/memory-line-show/0/${line}.mp4`)
  assert.equal(second.status, 302)
  assert.equal(second.headers.get('location'), 'https://media.example/mandarin.mp4')
  assert.equal(resolveCalls, 1)
})

test('TV play reports insecure_upstream reason for non-https resolved line instead of redirecting', async (t) => {
  const { sqlite, request, env } = fixture(t, async (input) => {
    const url = new URL(input)
    if (url.hostname === 'kanju32.com' && url.pathname.startsWith('/v1/playback/resolve/')) {
      return Response.json({ current_episode: { episode_number: 1 }, line_options: [{ provider_id: 'http-provider', label: 'HTTP线路', url: 'http://media.example/plain.mp4' }] })
    }
    if (url.hostname === 'media.example') {
      const mp4 = new Uint8Array(2048)
      mp4.set(new TextEncoder().encode('ftyp'), 4)
      const response = new Response(mp4, { headers: { 'access-control-allow-origin': '*', 'content-type': 'video/mp4' } })
      Object.defineProperty(response, 'url', { value: url.href })
      return response
    }
    return new Response(null, { status: 404 })
  })
  delete env.CN_RELAY_URL
  seedShow(sqlite, 'http-line-show', { episode_count: 1 })
  const key = encodeURIComponent(env.TVBOX_KEY)
  const line = encodeURIComponent('http-provider|HTTP线路')
  const res = await request(`/tv/${key}/play/http-line-show/0/${line}.mp4`)
  assert.equal(res.status, 502)
  const body = await res.json()
  assert.equal(body.error, 'play unavailable')
  assert.equal(body.reason, 'insecure_upstream')
})


test('maccms list row exposes backdrop as vod_pic_slide', () => {
  const row = listRow({ id: 'show-x', title: '横版测试', poster: 'https://img/poster.jpg', backdrop: 'https://img/backdrop.jpg' })
  assert.equal(row.vod_pic_slide, 'https://img/backdrop.jpg')
  assert.equal(listRow({ id: 'show-y', title: '无横版', poster: 'https://img/p.jpg' }).vod_pic_slide, '')
})
