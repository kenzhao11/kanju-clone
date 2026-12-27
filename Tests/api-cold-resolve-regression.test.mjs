import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import worker from '../worker/api/src/index.js'
import { autoSwitchCandidates, sortSameLanguageOfficial1080First, rankPlayableLines, shouldApplyOfficialFiveTierSwitch } from '../src/player-policy.js'


function parseServerTiming(header = '') {
  const entries = []
  let buf = ''
  let inQuotes = false
  for (let i = 0; i < header.length; i++) {
    const ch = header[i]
    if (ch === '"' && header[i - 1] !== '\\') inQuotes = !inQuotes
    if (ch === ',' && !inQuotes) { entries.push(buf.trim()); buf = '' } else buf += ch
  }
  if (buf.trim()) entries.push(buf.trim())
  return entries.filter(Boolean).map((entry) => {
    const parts = entry.split(';')
    const params = {}
    for (const part of parts.slice(1)) {
      const eq = part.indexOf('=')
      if (eq < 0) continue
      const key = part.slice(0, eq).trim()
      let value = part.slice(eq + 1).trim()
      if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      params[key] = value
    }
    const desc = {}
    for (const token of (params.desc || '').split(' ').filter(Boolean)) {
      const eq = token.indexOf('=')
      if (eq <= 0) continue
      const rawVal = token.slice(eq + 1)
      try { desc[token.slice(0, eq)] = decodeURIComponent(rawVal) } catch { desc[token.slice(0, eq)] = rawVal }
    }
    return { name: parts[0].trim(), dur: Number(params.dur), desc }
  })
}

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const segment = readFileSync(new URL('./fixtures/avc-1080.ts', import.meta.url))
const segment720 = readFileSync(new URL('./fixtures/avc-720.ts', import.meta.url))
let fixtureId = 0

function fixture(t, { options, defaultLine, failures = [], ticketDelayMs = {}, mediaDelayMs = {}, mediaFailures = {}, media720 = [], episodeFailure = '', d1DelayMs = {}, relay = false }) {
  const showId = 'cold-regression-' + (++fixtureId)
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const metaDelay = Number(d1DelayMs.metaMs) || 0
  const healthDelay = Number(d1DelayMs.healthMs) || 0
  const healthMsActive = (sql) => healthDelay && sql.includes('FROM provider_health')
  const env = { KJ_SECRET: 'test-secret', DB: {
    prepare(sql) {
      return { bind(...args) {
        return {
          first: async () => { if (metaDelay && sql.includes('FROM meta')) await sleep(metaDelay); return sqlite.prepare(sql).get(...args) },
          all: async () => { if (healthMsActive(sql)) await sleep(healthDelay); return { results: sqlite.prepare(sql).all(...args) } },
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
    if (/^\/v1\/playback\/resolve\//.test(url.pathname)) {
      if (episodeFailure === 'throw') throw new Error('upstream socket reset')
      if (episodeFailure === 'bad-json') return new Response('{not-json', { status: 200, headers: { 'content-type': 'application/json' } })
      return Response.json({ current_episode: { episode_number: 1 }, line_options: options })
    }
    if (url.hostname === 'media.example') {
      const mediaPart = (map) => Object.entries(map).find(([part]) => url.pathname.includes(part))?.[1]
      const delay = Number(mediaPart(mediaDelayMs)) || 0
      if (delay) await new Promise((resolve) => { const t = setTimeout(resolve, delay); init?.signal?.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true }) })
      const failure = mediaPart(mediaFailures)
      if (failure && url.pathname.endsWith('.m3u8')) {
        const cors = failure === 'cors'
        const response = new Response(cors ? '#EXTM3U\n#EXTINF:4,\nsegment.ts' : 'forbidden', {
          status: cors ? 200 : Number(failure),
          headers: cors ? { 'content-type': 'application/vnd.apple.mpegurl' } : { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' },
        })
        Object.defineProperty(response, 'url', { value: url.href })
        return response
      }
      if (url.pathname.endsWith('.m3u8') || url.pathname.endsWith('/sniff-hls-stream')) {
        const stem = url.pathname.split('/').pop().replace(/\.m3u8$/, '')
        const response = new Response(`#EXTM3U\n#EXTINF:4,\n${stem}.ts`, { headers: { 'content-type': url.pathname.includes('sniff-hls') ? 'application/octet-stream' : 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' } })
        Object.defineProperty(response, 'url', { value: url.href })
        return response
      }
      if (url.pathname.endsWith('.ts')) {
        const body = media720.some((part) => url.pathname.includes(part)) ? segment720 : segment
        const response = new Response(body, { headers: { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*' } })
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
  return { sqlite, showId, env, resolveLog, request: (query = '', ctx) => worker.fetch(new Request('https://worker.example/api/play?show=' + showId + '&ep=0' + query), env, ctx) }
}

test('同层竞速返回后 waitUntil 覆盖另一条在途探测的失败落盘', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'official-fast', label: '1080P-官方F' },
    options: [
      { provider_id: 'official-fast', label: '1080P-官方F', url: 'https://media.example/winner-fast.m3u8' },
      { provider_id: 'official-slow', label: '1080P-官方S', url: 'https://media.example/late-failure.m3u8' },
    ],
    mediaDelayMs: { 'late-failure.m3u8': 500 },
    mediaFailures: { 'late-failure.m3u8': 403 },
  })
  const background = []
  const completed = new Set()
  const response = await f.request('', { waitUntil(task) { background.push(task); task.then(() => { completed.add(task) }) } })
  const body = await response.json()
  assert.equal(body.provider, 'official-fast')
  assert.ok(background.length >= 1)
  assert.ok(background.some((task) => !completed.has(task)), '返回获胜线路时慢探测仍在途')
  await Promise.all(background)
  const failure = f.sqlite.prepare('SELECT status FROM sources WHERE show_id=? AND provider=?').get(f.showId, 'official-slow')
  assert.ok(failure, 'waitUntil 完成前必须完成慢探测失败落盘')
  assert.notEqual(failure.status, 'ok')
})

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
  const parsed = parseServerTiming(timing)
  const re = parsed.find((span) => span.name === 'resolveEpisode')
  assert.ok(re && re.desc.retries === '0' && re.desc.cache === 'false' && /^\d+$/.test(re.desc.d1Ms || ''), timing)
  const m3u8 = parsed.find((span) => span.name === 'm3u8')
  assert.equal(m3u8?.desc.relay, 'false')
  const fuse = parsed.find((span) => span.name === 'softFuse')
  assert.equal(fuse?.dur, 0)
  assert.equal(fuse?.desc.triggered, 'false')
  assert.equal(fuse?.desc.reason, 'not_reached')
  assert.match(timing, /;desc="/, '含空格的 desc 必须按 Server-Timing 规范加引号')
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
  assert.match(header, /;desc="/)
  const ticketSpan = parseServerTiming(header).find((span) => span.name === 'resolveTicket')
  assert.ok(ticketSpan, header)
  assert.equal(ticketSpan.desc.provider, 'off-en')
  assert.equal(ticketSpan.desc.retries, '0')
  assert.equal(ticketSpan.desc.relayConfigured, 'false')
  assert.match(ticketSpan.desc.d1Ms || '', /^\d+$/)
})

test('五层首探成功：采集原站默认 ticket 不越过同桶 720 官方 ticket', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'collect-x', label: '采集专用线' },
    options: [
      { provider_id: 'collect-x', label: '采集专用线', url: 'resolve://t-collect' },
      { provider_id: 'official-h', label: '高清-官方H', url: 'resolve://t-off720' },
    ],
  })
  const response = await f.request()
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.equal(body.provider, 'official-h', JSON.stringify(body))
  assert.equal(f.resolveLog.includes('t-collect'), false, `采集默认线不该先被首探：${f.resolveLog.join(',')}`)
})

test('五层同层竞速混合直链与 ticket：同桶 1080 官方谁先成功就用谁', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'official-v', label: '1080P-官方V' },
    mediaDelayMs: { 'direct-v.m3u8': 250 },
    options: [
      { provider_id: 'official-r', label: '1080P-官方R', url: 'resolve://t-ticket-r' },
      { provider_id: 'official-v', label: '1080P-官方V', url: 'https://media.example/direct-v.m3u8' },
    ],
  })
  const started = Date.now()
  const response = await f.request()
  const body = await response.json()
  const elapsed = Date.now() - started
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.equal(body.provider, 'official-r', `同层较快成功的官方 ticket 应胜出：${JSON.stringify({ provider: body.provider })}`)
  assert.ok(elapsed < 1500, `同层竞速应及时返回成功线路：${elapsed}ms`)
})

test('慢速高层 1080P 官方成功后仍胜过快速低层采集线', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'collect-default', label: '采集资源' },
    mediaDelayMs: { 'official-slow.m3u8': 500 },
    options: [
      { provider_id: 'official-slow', label: '1080P-官方O', url: 'https://media.example/official-slow.m3u8' },
      { provider_id: 'collect-default', label: '采集资源', url: 'https://media.example/collect-fast.m3u8' },
    ],
  })
  const started = Date.now()
  const response = await f.request()
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.equal(body.provider, 'official-slow', JSON.stringify(body))
  assert.ok(Date.now() - started >= 450, '必须等高层 1080P 官方探测完成')
})

test('同层前两条失败后第三条成功不累加等待', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'same-a', label: '普通采集A' },
    mediaDelayMs: { 'same-a.m3u8': 900, 'same-b.m3u8': 900 },
    mediaFailures: { 'same-a.m3u8': 404, 'same-b.m3u8': 404 },
    options: [
      { provider_id: 'same-a', label: '普通采集A', url: 'https://media.example/same-a.m3u8' },
      { provider_id: 'same-b', label: '普通采集B', url: 'https://media.example/same-b.m3u8' },
      { provider_id: 'same-c', label: '普通采集C', url: 'https://media.example/same-c.m3u8' },
    ],
  })
  const started = Date.now()
  const response = await f.request()
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.equal(body.provider, 'same-c', JSON.stringify(body))
  assert.ok(Date.now() - started < 1300, `第三条同层成功不应累加前两条 900ms 超时：${Date.now() - started}ms`)
  assert.ok(Date.now() - started < 1300, '第三条应在本层同档超时累加前完成')
})

test('缓存命中与 options 带 group/originDefault：provider 前缀识别 1080 官方且传给网页后口径不变', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'bytedance', label: '高清-官方B' },
    options: [],
  })
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run(f.showId, 0, 'bytedance', '高清-官方B', 'https://media.example/cached-b.m3u8', 'hls', 720, 'ok')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run(f.showId, 0, 'official-x', '1080P A', 'https://media.example/cached-x.m3u8', 'hls', 0, 'ok')
  const response = await f.request()
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.equal(body.verifiedSourceCache, true, JSON.stringify(body))
  assert.equal(body.provider, 'official-x', `1080P A + official-x 应按前缀识别为 1080 官方排第一：${body.provider}`)
  const xOpt = body.options.find((o) => o.provider === 'official-x')
  assert.equal(xOpt.group, 'official')
  assert.equal(xOpt.quality, 1080)
  assert.equal(body.options.find((o) => o.provider === 'bytedance')?.originDefault, true)
  const ranked = rankPlayableLines(body.options)
  const switched = sortSameLanguageOfficial1080First(ranked, '高清-官方B')
  assert.equal(switched[0].provider, 'official-x', '网页拿到缓存 options 后同样把 official-x 认作同桶 1080 官方')
})

test('网页跨桶失败后按原站默认桶选线，补拉后重试保留五层标志且非手选自动换线开启五层', () => {
  const playerSource = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
  assert.ok(playerSource.includes('const defaultLabel = allOptions.find((o) => o.originDefault)?.label ||'), '应以原站默认桶为基准')
  assert.ok(playerSource.includes('sortSameLanguageOfficial1080First(ordered, defaultLabel || failedLabel)'))
  assert.ok(playerSource.includes('{ afterRefresh: true, preferSameLanguageOfficial1080 }'), '补拉后重试不得丢五层标志')
  const options = [
    { provider: 'official-en-e', label: '1080P-官方E · 英语', group: 'official', quality: 1080 },
    { provider: 'off-yue-hd', label: '高清-官方H · 粤语', group: 'official', quality: 720 },
    { provider: 'off-b', label: '高清-官方B · 粤语', group: 'official', quality: 720, originDefault: true },
  ]
  const ranked = rankPlayableLines(options)
  const ordered = sortSameLanguageOfficial1080First(ranked, '高清-官方B · 粤语')
  assert.deepEqual(ordered.map((o) => o.provider), ['off-yue-hd', 'off-b', 'official-en-e'], '原站默认粤语桶时同桶其他官方应先于跨桶英语 1080 官方')
})

test('计时 memory_cache 冷 miss 与热 hit 都输出，且 hit 的 memory_cache 不含 health D1 耗时、冷路径有独立 health d1', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'official-v', label: '1080P-官方V' },
    options: [{ provider_id: 'official-v', label: '1080P-官方V', url: 'https://media.example/mc-v.m3u8' }],
    d1DelayMs: { healthMs: 150 },
  })
  const r1 = await f.request('&debug_timing=1')
  assert.equal(r1.status, 200)
  const t1 = parseServerTiming(r1.headers.get('server-timing') || '')
  const mc1 = t1.find((s) => s.name === 'memory_cache')
  assert.ok(mc1, '冷 miss 也必须输出 memory_cache')
  assert.equal(mc1.desc.hit, 'false')
  assert.ok(t1.some((s) => s.name === 'd1' && s.desc.operation === 'health' && s.dur >= 120), '冷路径 health 应有独立 d1 operation')

  const r2 = await f.request('&debug_timing=1')
  const body2 = await r2.json()
  assert.equal(body2.cached, true, JSON.stringify(body2))
  const t2 = parseServerTiming(r2.headers.get('server-timing') || '')
  const mc2 = t2.find((s) => s.name === 'memory_cache')
  assert.ok(mc2, 'hit 也必须输出 memory_cache')
  assert.equal(mc2.desc.hit, 'true')
  assert.ok(mc2.dur < 80, `memory_cache 不应包含 health D1 的 150ms：${mc2.dur}`)
  assert.ok(t2.some((s) => s.name === 'd1' && s.desc.operation === 'health' && s.dur >= 120))
})

test('计时 playlist HTTP 与 CORS 失败都记录 m3u8 失败原因，随后由可用线兜底', async (t) => {
  for (const [key, mode, expectedReason] of [['bad-http.m3u8', 403, 'http_403'], ['bad-cors.m3u8', 'cors', 'playlist_cors_blocked']]) {
    const f = fixture(t, {
      defaultLine: { provider: 'official-bad', label: '1080P-官方B' },
      mediaFailures: { [key]: mode },
      options: [
        { provider_id: 'official-bad', label: '1080P-官方B', url: `https://media.example/${key}` },
        { provider_id: 'official-good', label: '1080P-官方G', url: `https://media.example/good-fallback-${mode}.m3u8` },
      ],
    })
    const response = await f.request('&debug_timing=1')
    assert.equal(response.status, 200)
    const spans = parseServerTiming(response.headers.get('server-timing') || '')
    assert.ok(spans.some((s) => s.name === 'm3u8' && s.desc.result === 'failed' && s.desc.reason === expectedReason), `缺少 ${expectedReason} 的 m3u8 失败计时`)
  }
})

test('计时 line_probe 串集指纹拒绝记 failed/episode_collision 而非 ok', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'official-dup', label: '1080P-官方V' },
    options: [
      { provider_id: 'official-dup', label: '1080P-官方V', url: 'resolve://t-dup' },
      { provider_id: 'official-r', label: '1080P-官方R', url: 'resolve://t-good-r' },
    ],
  })
  const fp = 'hls-bytes:' + createHash('sha256').update(segment.subarray(0, 65536)).digest('hex').slice(0, 16)
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,fingerprint,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run(f.showId, 1, 'official-dup', '1080P-官方V', 'https://media.example/other-ep.m3u8', 'hls', fp, 'ok')
  const response = await f.request('&debug_timing=1')
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  const probes = parseServerTiming(response.headers.get('server-timing') || '').filter((s) => s.name === 'line_probe' && s.desc.provider === 'official-dup')
  assert.ok(probes.length > 0, '应有该线的 line_probe 计时')
  assert.ok(probes.every((s) => s.desc.result === 'failed' && s.desc.reason === 'episode_collision'), JSON.stringify(probes))
})

test('计时 502 也返回 Server-Timing 与 memory_cache，且并发 resolveTicket 的 d1Ms 只算各自 guest_pool 查询不串账', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'not-in-options', label: '1080P-官方X' },
    options: [
      { provider_id: 'pa', label: '1080P-官方A · 英语', url: 'resolve://t-a' },
      { provider_id: 'pb', label: '1080P-官方B · 英语', url: 'resolve://t-b' },
    ],
    failures: ['t-a', 't-b'],
    d1DelayMs: { metaMs: 350 },
  })
  // 第一次普通请求：预热模块级 resolveCache（纯数据），不带 debug_timing 且无 Server-Timing。
  const warm = await f.request()
  assert.equal(warm.status, 502)
  assert.equal(warm.headers.has('server-timing'), false)
  assert.deepEqual(Object.keys(await warm.json()).sort(), ['error', 'retryable'])

  // 换新的 env 身份（WeakMap 游客池缓存未命中），resolveEpisode 走 resolveCache 命中不再提前暖游客池，
  // 让提前返回块的 2 个 worker 在 resolveTicket 里真正并发执行各自 350ms 的 guest_pool D1 查询。
  const env2 = { ...f.env }
  const response = await worker.fetch(new Request(`https://worker.example/api/play?show=${f.showId}&ep=0&debug_timing=1`), env2)
  assert.equal(response.status, 502, '全部线路失败应回 502')
  const header = response.headers.get('server-timing') || ''
  assert.ok(header, '502 也必须带 Server-Timing')
  const spans = parseServerTiming(header)
  assert.ok(spans.some((s) => s.name === 'memory_cache' && s.desc.hit === 'false'))
  assert.ok(spans.some((s) => s.name === 'total'))
  const tickets = spans.filter((s) => s.name === 'resolveTicket')
  assert.ok(tickets.some((s) => s.desc.provider === 'pa') && tickets.some((s) => s.desc.provider === 'pb'), `两个并行 worker 的 resolveTicket 都应记录：${JSON.stringify(tickets.map((x) => x.desc.provider))}`)
  for (const span of tickets) {
    assert.ok(Number(span.desc.d1Ms) < 500, `并发下 d1Ms=${span.desc.d1Ms} 混入了别的线的 guest_pool 查询（单次 meta 延迟 350ms）：${JSON.stringify(tickets.map((s) => s.desc.d1Ms))}`)
  }
  for (const provider of ['pa', 'pb']) {
    assert.ok(tickets.some((s) => s.desc.provider === provider && Number(s.desc.d1Ms) >= 300), `${provider} 应有自身包含 ~350ms meta D1 查询的 resolveTicket：${JSON.stringify(tickets.map((s) => [s.desc.provider, s.desc.d1Ms]))}`)
  }
})

test('quality=1080 下实测 720 的同桶官方不被低层 1080 采集挤掉：直链并行与 ticket 首探结果一致', async (t) => {
  for (const mode of ['direct', 'ticket']) {
    const offUrl = mode === 'direct' ? 'https://media.example/official-hd720.m3u8' : 'resolve://t-off720'
    const colUrl = mode === 'direct' ? 'https://media.example/collect-main.m3u8' : 'resolve://t-collect-1080'
    const f = fixture(t, {
      defaultLine: { provider: 'collect-1080', label: '1080P采集专线' },
      options: [
        { provider_id: 'collect-1080', label: '1080P采集专线', url: colUrl },
        { provider_id: 'official-hd720', label: '高清-官方H', url: offUrl },
      ],
      media720: ['official-hd720', 't-off720'],
    })
    const response = await f.request('&quality=1080&debug_timing=1')
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    assert.equal(body.provider, 'official-hd720', `${mode} 模式都应落高优先级 720 官方而非低层 1080 采集：${JSON.stringify({ provider: body.provider, quality: body.quality })}`)
    assert.equal(Number(body.quality), 720, `${mode} 模式样本实测清晰度确为 720：${body.quality}`)
  }
})

test('网页五层自动换线仅在非手选且本次 API preferred 为空时启用，全量 options 带 originDefault', () => {
  assert.equal(shouldApplyOfficialFiveTierSwitch({ manualKey: '', preferred: '' }), true)
  assert.equal(shouldApplyOfficialFiveTierSwitch({ manualKey: 'official|官方E', preferred: '' }), false)
  assert.equal(shouldApplyOfficialFiveTierSwitch({ manualKey: '', preferred: 'official-r' }), false)
  const playerSource = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
  assert.ok(playerSource.includes("activePlayPreferred = requestedLine ? '' : String(preferred || '')"), '起播时记录实际传给 API 的 preferred')
  assert.ok(playerSource.includes('shouldApplyOfficialFiveTierSwitch({ manualKey: manualLineKey, preferred: activePlayPreferred })'), '换线判定用 activePlayPreferred 而非换线时的 lastSuccessfulProvider')
  const indexSource = readFileSync(new URL('../worker/api/src/index.js', import.meta.url), 'utf8')
  assert.ok(indexSource.includes('originDefault: !!item.line.originDefault'), '完整探测 options 带 originDefault')
})

test('resolveEpisode 上游 fetch 抛错与 2xx 坏 JSON 时 502 仍带 resolveEpisode 失败计时', async (t) => {
  for (const episodeFailure of ['throw', 'bad-json']) {
    const f = fixture(t, {
      defaultLine: { provider: 'official-v', label: '1080P-官方V' },
      options: [{ provider_id: 'official-v', label: '1080P-官方V', url: 'https://media.example/ep-x.m3u8' }],
      episodeFailure,
    })
    const response = await f.request('&debug_timing=1')
    assert.equal(response.status, 502, `${episodeFailure} 应回 502`)
    const header = response.headers.get('server-timing') || ''
    const reSpans = parseServerTiming(header).filter((s) => s.name === 'resolveEpisode')
    assert.equal(reSpans.length, 1, `${episodeFailure} 应恰好一条 resolveEpisode 计时：${header}`)
    assert.equal(reSpans[0].desc.result, 'error')
    assert.equal(reSpans[0].desc.cache, 'false')
    assert.match(reSpans[0].desc.d1Ms || '', /^\d+$/)
  }
})

test('无 .m3u8 后缀嗅探为 HLS 的线路也输出该线的 m3u8 与 segment 计时', async (t) => {
  const f = fixture(t, {
    defaultLine: { provider: 'official-sniff', label: '1080P-官方S' },
    options: [{ provider_id: 'official-sniff', label: '1080P-官方S', url: 'https://media.example/sniff-hls-stream' }],
  })
  const response = await f.request('&debug_timing=1')
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  const spans = parseServerTiming(response.headers.get('server-timing') || '')
  const m3u8 = spans.filter((s) => s.name === 'm3u8' && s.desc.provider === 'official-sniff' && s.desc.result === 'ok')
  const seg = spans.filter((s) => s.name === 'segment' && s.desc.provider === 'official-sniff')
  assert.ok(m3u8.length >= 1, '嗅探 HLS 应有 m3u8 计时')
  assert.ok(seg.length >= 1, '嗅探 HLS 应有 segment 计时')
})

test('有界探测超时在业务返回前写入 line_probe probe_timeout 且不拖延到慢流结束', async (t) => {
  // 场景 1：单条快路径 probeOneBounded 超时（ticket 解析快、媒体 6s 才回，预算内 3.4s 左右超时）。
  const fastF = fixture(t, {
    defaultLine: { provider: 'official-slow', label: '1080P-官方S' },
    options: [
      { provider_id: 'official-slow', label: '1080P-官方S', url: 'resolve://t-slow-a' },
      { provider_id: 'official-r', label: '1080P-官方R', url: 'https://media.example/fast-r.m3u8' },
    ],
    mediaDelayMs: { 't-slow-a.m3u8': 6000 },
  })
  const started1 = Date.now()
  const r1 = await fastF.request('&debug_timing=1')
  const b1 = await r1.json()
  const elapsed1 = Date.now() - started1
  assert.equal(r1.status, 200, JSON.stringify(b1))
  const timeoutSpans1 = parseServerTiming(r1.headers.get('server-timing') || '').filter((s) => s.name === 'line_probe' && s.desc.provider === 'official-slow' && s.desc.reason === 'probe_timeout')
  assert.ok(timeoutSpans1.length >= 1, 'probeOneBounded 超时必须在响应头留下 line_probe probe_timeout')
  assert.ok(elapsed1 < 5600, `超时应按原预算及时接力，不等 6s 慢流（也不因计时拖延）：${elapsed1}ms`)

  // 场景 2：并行提前返回块 probeWithTimeout 超时（index0 快失败，index1 与后续候选都慢，块内必须等超时窗口才有结果）。
  const earlyF = fixture(t, {
    defaultLine: { provider: 'official-v', label: '1080P-官方V' },
    options: [
      { provider_id: 'official-v', label: '1080P-官方V', url: 'https://media.example/fast-fail-v.m3u8' },
      { provider_id: 'official-r', label: '1080P-官方R', url: 'https://media.example/slow-r.m3u8' },
      { provider_id: 'official-u', label: '1080P-官方U', url: 'https://media.example/slow-u.m3u8' },
    ],
    mediaFailures: { 'fast-fail-v.m3u8': 403 },
    mediaDelayMs: { 'slow-r.m3u8': 3500, 'slow-u.m3u8': 3500 },
  })
  const r2 = await earlyF.request('&debug_timing=1')
  assert.ok([200, 502].includes(r2.status), `状态可接受：${r2.status}`)
  const timeoutSpans2 = parseServerTiming(r2.headers.get('server-timing') || '').filter((s) => s.name === 'line_probe' && s.desc.reason === 'probe_timeout' && ['official-r', 'official-u'].includes(s.desc.provider))
  assert.ok(timeoutSpans2.length >= 1, 'probeWithTimeout 超时也必须留下该线的 line_probe probe_timeout')
})

