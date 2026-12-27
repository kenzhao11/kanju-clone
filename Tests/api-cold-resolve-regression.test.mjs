import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { autoSwitchCandidates, sortSameLanguageOfficial1080First, rankPlayableLines } from '../src/player-policy.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const segment = readFileSync(new URL('./fixtures/avc-1080.ts', import.meta.url))
let fixtureId = 0

function fixture(t, { options, defaultLine, failures = [], ticketDelayMs = {}, relay = false }) {
  const showId = 'cold-regression-' + (++fixtureId)
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const env = { KJ_SECRET: 'test-secret', DB: {
    prepare(sql) {
      return { bind(...args) {
        return {
          first: async () => sqlite.prepare(sql).get(...args),
          all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
          run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
        }
      } }
    },
    async batch(stmts) { for (const stmt of stmts) sqlite.prepare(stmt._sql).run(...stmt._args); return stmts.map(() => ({ results: [] })) },
  } }
  const resolveLog = []
  if (relay) { env.CN_RELAY_URL = 'https://relay.example'; env.CN_RELAY_KEY = 'test-relay' }
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    let url = new URL(input)
    if (url.hostname === 'relay.example') {
      const packet = JSON.parse(init.body)
      const result = await fetch(packet.url, { method: packet.method, body: packet.body })
      return Response.json({ status: result.status, text: await result.text(), cookies: result.headers.getSetCookie() })
    }
    if (url.pathname === '/v1/users/anonymous') return Response.json({}, { status: 201, headers: { 'set-cookie': 'ai_movie_session=fixture-cookie; Path=/' } })
    if (url.pathname === '/v1/playback/resolve-line') {
      const ticket = JSON.parse(init.body || '{}').ticket
      resolveLog.push(ticket)
      if (ticketDelayMs[ticket]) await new Promise((resolve) => setTimeout(resolve, ticketDelayMs[ticket]))
      if (failures.includes(ticket)) return Response.json({ code: 'unavailable' }, { status: 503 })
      return Response.json({ line: { url: 'https://media.example/' + ticket + '.m3u8' } })
    }
    if (/^\/v1\/playback\/resolve\//.test(url.pathname)) return Response.json({ current_episode: { episode_number: 1 }, line_options: options })
    if (url.hostname === 'media.example') {
      if (url.pathname.endsWith('.m3u8')) {
        const response = new Response('#EXTM3U\n#EXTINF:4,\nsegment.ts', { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' } })
        Object.defineProperty(response, 'url', { value: url.href })
        return response
      }
      if (url.pathname.endsWith('.ts')) {
        const response = new Response(segment, { headers: { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*' } })
        Object.defineProperty(response, 'url', { value: url.href })
        return response
      }
    }
    return new Response('{}', { status: 404 })
  })
  sqlite.prepare('INSERT INTO shows(id,title) VALUES(?,?)').run(showId, showId)
  const episodeToken = showId + '-token'
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,token) VALUES(?,?,?,?)').run(showId, 0, 1, episodeToken)
  sqlite.prepare('INSERT INTO origin_defaults(show_id,provider,label) VALUES(?,?,?)').run(showId, defaultLine.provider, defaultLine.label)
  t.after(() => sqlite.close())
  return { resolveLog, request: (query = '') => worker.fetch(new Request('https://worker.example/api/play?show=' + showId + '&ep=0' + query), env) }
}

test('英语默认桶软熔断的并行备选来自英语桶', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'off-en', label: '1080P-官方E · 英语' },
    ticketDelayMs: { 'slow-default': 4500 },
    relay: true,
    options: [
      { provider_id: 'off-en', label: '1080P-官方E · 英语', url: 'resolve://slow-default' },
      { provider_id: 'official-r', label: '1080P-官方R · 英语', url: 'resolve://same-bucket' },
      { provider_id: 'normal-zh', label: '普通采集线', url: 'resolve://other-bucket' },
    ],
  })
  const response = await f.request()
  const body = await response.json()
  assert.equal(body.error, undefined, JSON.stringify(body))
  assert.equal(body.provider, 'official-r')
  assert.equal(f.resolveLog.includes('other-bucket'), false)
})

test('英语默认桶软熔断备选在同桶内优先 1080P 官方，再排其他官方和采集线', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'slow-en', label: '1080P-官方A · 英语' },
    ticketDelayMs: { 'slow-en': 4700 },
    relay: true,
    options: [
      { provider_id: 'slow-en', label: '1080P-官方A · 英语', url: 'resolve://slow-en' },
      { provider_id: 'off-hd', label: '高清-官方H · 英语', url: 'resolve://off-hd' },
      { provider_id: 'normal-en', label: '英语采集线 · 英语', url: 'resolve://normal-en' },
      { provider_id: 'off-1080', label: '1080P-官方E · 英语', url: 'resolve://off-1080' },
    ],
  })
  const response = await f.request()
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.equal(body.provider, 'off-1080')
  assert.equal(f.resolveLog.includes('off-hd'), false)
  assert.equal(f.resolveLog.includes('normal-en'), false)
})

test('英语桶候选先于默认桶候选，且同桶顺序为 1080 官方、其他官方、其余线路', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'off-en', label: '1080P-官方E · 英语' },
    options: [
      { provider_id: 'off-en', label: '1080P-官方E · 英语', url: 'resolve://en-default' },
      { provider_id: 'official-r', label: '1080P-官方R · 英语', url: 'resolve://en-1080' },
      { provider_id: 'official-hd', label: '高清-官方H · 英语', url: 'resolve://en-hd' },
      { provider_id: 'official-zh', label: '1080P-官方Z', url: 'resolve://zh-official' },
      { provider_id: 'normal-en', label: '英语采集线 · 英语', url: 'resolve://en-normal' },
      { provider_id: 'normal-zh', label: '普通采集线', url: 'resolve://zh-normal' },
    ],
    failures: ['en-default'],
  })
  const response = await f.request()
  const body = await response.json()
  assert.equal(body.error, undefined, JSON.stringify(body))
  assert.equal(body.provider, 'official-r')
  assert.deepEqual([...new Set(f.resolveLog)].slice(0, 2), ['en-default', 'en-1080'])
})

test('官方线全部失败后才落到非官方线', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'off-en', label: '1080P-官方E · 英语' },
    options: [
      { provider_id: 'off-en', label: '1080P-官方E · 英语', url: 'resolve://en-default' },
      { provider_id: 'official-r', label: '1080P-官方R · 英语', url: 'resolve://en-1080' },
      { provider_id: 'official-zh', label: '1080P-官方Z', url: 'resolve://zh-official' },
      { provider_id: 'normal-en', label: '英语采集线 · 英语', url: 'resolve://en-normal' },
      { provider_id: 'normal-zh', label: '普通采集线', url: 'resolve://zh-normal' },
    ],
    failures: ['en-default', 'en-1080', 'zh-official'],
  })
  const response = await f.request()
  const body = await response.json()
  assert.equal(body.error, undefined, JSON.stringify(body))
  assert.equal(body.provider, 'normal-en')
  assert.deepEqual([...new Set(f.resolveLog)].slice(0, 4), ['en-default', 'en-1080', 'zh-official', 'en-normal'])
})

test('默认桶 720 官方B 仍先选择同桶 1080P 官方', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'bytedance', label: '高清-官方B' },
    options: [
      { provider_id: 'bytedance', label: '高清-官方B', url: 'resolve://720-default' },
      { provider_id: 'official-v', label: '1080P-官方V', url: 'resolve://1080-v' },
      { provider_id: 'official-r', label: '1080P-官方R', url: 'resolve://1080-r' },
    ],
  })
  const response = await f.request('&quality=1080')
  const body = await response.json()
  assert.ok(['official-v', 'official-r'].includes(body.provider))
  assert.equal(f.resolveLog.includes('720-default'), false)
})

test('网页自动换线按五层官方和语言顺序，跨桶官方排在同桶采集之前', () => {
  const options = [
    { provider: 'normal-en', label: '普通英语线 · 英语', group: 'normal', quality: 0 },
    { provider: 'official-en-hd', label: '高清-官方E · 英语', group: 'official', quality: 720 },
    { provider: 'normal-zh', label: '普通采集线', group: 'normal', quality: 0 },
    { provider: 'official-zh', label: '1080P-官方Z', group: 'official', quality: 1080 },
    { provider: 'official-en', label: '1080P-官方E · 英语', group: 'official', quality: 1080 },
  ]
  const ranked = rankPlayableLines(options)
  const filtered = autoSwitchCandidates(ranked, { currentProvider: 'failed-en' })
  const ordered = sortSameLanguageOfficial1080First(filtered, '普通线路 · 英语')
  assert.deepEqual(ordered.map((option) => option.provider), ['official-en', 'official-en-hd', 'official-zh', 'normal-en', 'normal-zh'])
})

test('debug_timing 关闭时不新增响应头，有效时输出分段 Server-Timing', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'off-en', label: '1080P-官方E · 英语' },
    options: [{ provider_id: 'off-en', label: '1080P-官方E · 英语', url: 'https://media.example/default.m3u8' }],
  })
  const plain = await f.request()
  const plainBody = await plain.text()
  assert.equal(plain.status, 200)
  assert.equal(plain.headers.has('server-timing'), false)
  const headersBefore = [...plain.headers.entries()]
  const debugFixture = fixture(t, {
    defaultLine: { provider: 'off-en', label: '1080P-官方E · 英语' },
    options: [{ provider_id: 'off-en', label: '1080P-官方E · 英语', url: 'https://media.example/debug-default.m3u8' }],
  })
  const debug = await debugFixture.request('&debug_timing=1')
  const debugBody = await debug.text()
  assert.equal(debug.status, plain.status, debugBody)
  const bodyWithoutShowId = (text) => { const value = JSON.parse(text); delete value.showId; delete value.url; delete value.firstSegmentMs; return value }
  assert.deepEqual(bodyWithoutShowId(debugBody), bodyWithoutShowId(plainBody))
  assert.deepEqual([...debug.headers.entries()].filter(([key]) => key !== 'server-timing'), headersBefore)
  const timing = debug.headers.get('server-timing') || ''
  for (const phase of ['cache', 'd1_episode', 'resolveEpisode', 'm3u8', 'segment', 'line_probe', 'total']) {
    assert.ok(timing.includes(phase + ';dur='), `缺少 ${phase} 计时：${timing}`)
  }
  assert.match(timing, /resolveEpisode;dur=[^,]+;desc=d1Ms=\d+ retries=0 cache=false/)
  assert.match(timing, /m3u8;dur=[^,]+;desc=relay=false/)
  assert.match(timing, /softFuse;dur=0\.0;desc=triggered=false reason=not_reached/)
})

test('无 preferred 回退五层顺序：同桶标签官方先于跨桶 1080 官方，跨桶 1080 官方先于跨桶其他官方和非官方', async (t) => {
  const officialTickets = ['t-default', 't-same-1080', 't-same-label-off', 't-cross-1080', 't-cross-720']
  const f = fixture(t, {
    defaultLine: { provider: 'official-b', label: '高清-官方B' },
    options: [
      { provider_id: 'official-b', label: '高清-官方B', url: 'resolve://t-default' },
      { provider_id: 'official-v', label: '1080P-官方V', url: 'resolve://t-same-1080' },
      { provider_id: 'custom-hd', label: '高清-官方H', url: 'resolve://t-same-label-off' },
      { provider_id: 'official-r', label: '1080P-官方R · 英语', url: 'resolve://t-cross-1080' },
      { provider_id: 'official-u', label: '高清-官方U · 粤语', url: 'resolve://t-cross-720' },
      { provider_id: 'normal-zh', label: '1080zyk', url: 'resolve://t-normal' },
    ],
    failures: officialTickets,
  })
  const response = await f.request()
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.equal(body.provider, 'normal-zh', JSON.stringify(body))
  const order = [...new Set(f.resolveLog)]
  for (const ticket of officialTickets) {
    assert.ok(order.indexOf(ticket) >= 0 && order.indexOf(ticket) < order.indexOf('t-normal'), `${ticket} 应在非官方线之前被尝试：${order.join(',')}`)
  }
  assert.ok(order.indexOf('t-same-label-off') < order.indexOf('t-cross-1080'), `同桶其他官方应排在跨桶 1080 官方前：${order.join(',')}`)
  assert.ok(order.indexOf('t-cross-1080') < order.indexOf('t-cross-720'), `跨桶 1080 官方应排在跨桶非 1080 官方前：${order.join(',')}`)
})

test('网页自动换线五层顺序识别标签官方并保持同层 rankPlayableLines 相对顺序', () => {
  const options = [
    { provider: 'cross-720', label: '高清-官方U · 粤语', group: 'normal', quality: 0 },
    { provider: 'same-label-off', label: '高清-官方H', group: 'normal', quality: 0 },
    { provider: 'same-1080-a', label: '1080P-官方R', group: 'official', quality: 1080 },
    { provider: 'same-1080-b', label: '1080P-官方V', group: 'official', quality: 1080 },
    { provider: 'cross-1080', label: '1080P-官方Z · 英语', group: 'official', quality: 1080 },
    { provider: 'normal-4k', label: '4K海外-官方C', group: 'official', quality: 2160 },
    { provider: 'same-normal', label: '红牛资源', group: 'normal', quality: 0 },
  ]
  const ordered = sortSameLanguageOfficial1080First(rankPlayableLines(options), '普通线路')
  assert.deepEqual(ordered.map((option) => option.provider), [
    'same-1080-a', 'same-1080-b', 'same-label-off', 'cross-1080', 'cross-720', 'same-normal', 'normal-4k',
  ])
})

test('debug_timing=1 时 resolveTicket 输出真实 d1Ms 增量与 relayConfigured，且不加参数行为不变', async (t) => {
  const make = () => fixture(t, {
    defaultLine: { provider: 'off-en', label: '1080P-官方E · 英语' },
    options: [{ provider_id: 'off-en', label: '1080P-官方E · 英语', url: 'resolve://t-ticket' }],
  })
  const plain = await make().request()
  const plainJson = await plain.json()
  const debug = await make().request('&debug_timing=1')
  const debugJson = await debug.json()
  assert.equal(plain.headers.has('server-timing'), false)
  assert.equal(plainJson.line, debugJson.line)
  const header = debug.headers.get('server-timing') || ''
  assert.match(header, /resolveTicket;dur=[^,]+;desc=[^\n]*d1Ms=\d+ retries=0 provider=off-en/)
  assert.match(header, /relayConfigured=false/)
})
