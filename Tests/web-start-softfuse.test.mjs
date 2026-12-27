// A2.2 复现测试：单条快路径软熔断。
// - 首选探测超过 4s 未返回：并行启动 1 条备选（同语言桶、优先 1080P 官方），首选不取消，谁先成功用谁。
// - 同一请求同时跑的探测不超过 2 条；出现 rate_limited 不启动备选。
// - relay 档 defaultMaxMs 保持 7500 不变。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { fastPlayBudgets } from '../worker/api/src/probe-budget.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const seg1080 = readFileSync(new URL('./fixtures/avc-1080.ts', import.meta.url))

function fixture(t, { lineOptions, ticketDelayMs = {}, rateLimitedTickets = [], slowRateLimitedTicket = '', retry429Ticket = '' } = {}) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const env = {
    KJ_SECRET: 'kenzhao11/',
    CN_RELAY_URL: 'https://relay.example/fc-invoke',
    CN_RELAY_KEY: 'test-relay-key',
    DB: {
      prepare(sql) {
        return { bind(...args) {
          return {
            first: async () => sqlite.prepare(sql).get(...args),
            all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
            run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
          }
        } }
      },
      async batch(stmts) { for (const s of stmts) sqlite.prepare(s._sql).run(...s._args); return stmts.map(() => ({ results: [] })) },
    },
  }
  t.after(() => sqlite.close())
  const resolveLog = []
  const resolveSpans = []
  let activeResolve = 0
  let maxActiveResolve = 0
  const upstream = async (url, options = {}) => {
    const u = new URL(url)
    if (u.pathname === '/v1/users/anonymous') {
      return Response.json({}, { status: 201, headers: { 'set-cookie': 'anonymous_id=a-slowfuse; Path=/' } })
    }
    if (u.pathname === '/v1/playback/resolve-line') {
      activeResolve++
      maxActiveResolve = Math.max(maxActiveResolve, activeResolve)
      try {
        const ticket = JSON.parse(options.body || '{}').ticket || ''
        const span = { ticket, start: performance.now(), end: null }
        resolveSpans.push(span)
        resolveLog.push(ticket)
        const isRetry429 = ticket === retry429Ticket
        if (isRetry429) {
          const n = resolveLog.filter((x) => x === ticket).length
          span.ticket = ticket
          if (n === 1) {
            await new Promise((r) => setTimeout(r, 1200))
            span.end = performance.now()
            return Response.json({ code: 'rate_limited' }, { status: 429, headers: { 'retry-after': '0' } })
          }
          await new Promise((r) => setTimeout(r, 4500))
          span.end = performance.now()
          return Response.json({ line: { url: `https://media.example/${ticket}-retry2.m3u8` } })
        }
        const isSlow429 = ticket === slowRateLimitedTicket
        if (rateLimitedTickets.includes(ticket) || isSlow429) {
          if (isSlow429) await new Promise((r) => setTimeout(r, 4500))
          span.end = performance.now()
          return Response.json({ code: 'rate_limited' }, { status: 429, headers: { 'retry-after': '30' } })
        }
        const delay = ticketDelayMs[ticket] || 0
        if (delay) await new Promise((r) => setTimeout(r, delay))
        span.end = performance.now()
        return Response.json({ line: { url: `https://media.example/${ticket}.m3u8` } })
      } finally {
        activeResolve--
      }
    }
    if (u.pathname.match(/^\/v1\/playback\/resolve\//)) {
      return Response.json({ current_episode: { episode_number: 1 }, line_options: lineOptions })
    }
    if (u.hostname === 'media.example') {
      if (u.pathname.endsWith('.m3u8')) {
        const r = new Response('#EXTM3U\n#EXTINF:4,\nseg.ts', { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' } })
        Object.defineProperty(r, 'url', { value: u.href })
        return r
      }
      if (u.pathname.endsWith('.ts')) {
        const r = new Response(seg1080, { headers: { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*' } })
        Object.defineProperty(r, 'url', { value: u.href })
        return r
      }
    }
    return new Response('{}', { status: 404 })
  }
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(String(input))
    if (url.hostname === 'relay.example') {
      const packet = JSON.parse(options.body || '{}')
      const r = await upstream(packet.url, { method: packet.method || 'GET', headers: packet.headers || {}, body: packet.body ?? undefined })
      const text = await r.text()
      return Response.json({ status: r.status, text, cookies: [] })
    }
    return upstream(url, options)
  })
  const request = (path) => worker.fetch(new Request(`https://worker.example${path}`), env)
  const seed = (id) => {
    sqlite.prepare('INSERT INTO shows(id,title) VALUES(?,?)').run(id, id)
    sqlite.prepare('INSERT INTO episodes(show_id,idx,number,token) VALUES(?,?,?,?)').run(id, 0, 1, `${id}-1`)
  }
  return { request, seed, resolveLog, resolveSpans, maxConcurrent: () => maxActiveResolve }
}

test('C-budget 守护：relay 档 defaultMaxMs 保持 7500ms 不变', () => {
  assert.equal(fastPlayBudgets(true).defaultMaxMs, 7500)
  assert.equal(fastPlayBudgets(false).defaultMaxMs, 3400)
})

test('软熔断：首选超过 4s 未回时并行启动 1 条同语言 1080P 官方备选，谁先成功用谁', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'off-slow', label: '1080P-官方A', url: 'resolve://t-slow' },
      { provider_id: 'off-alt', label: '1080P-官方B', url: 'resolve://t-alt' },
      { provider_id: 'off-en', label: '1080P-官方E · 英语', url: 'resolve://t-en' },
    ],
    ticketDelayMs: { 't-slow': 4700 },
  })
  f.seed('fuse-1')
  const t0 = Date.now()
  const res = await f.request('/api/play?show=fuse-1&ep=0&preferred=off-slow')
  const elapsed = Date.now() - t0
  const j = await res.json()
  assert.equal(res.status, 200, JSON.stringify(j))
  assert.equal(j.provider, 'off-alt', `备选应先成功返回（同语言桶，排除英语线 off-en）：${JSON.stringify({ line: j.line, provider: j.provider, elapsed })}`)
  assert.ok(f.resolveLog.includes('t-alt'), `应启动备选探测：${f.resolveLog.join(',')}`)
  assert.equal(f.resolveLog.filter((x) => x === 't-slow').length, 1, `首选只探一次不重探：${f.resolveLog.join(',')}`)
  assert.ok(elapsed < 6500, `备选先成功不应等首选跑完 4.7s+：${elapsed}ms`)
  assert.ok(f.maxConcurrent() <= 2, `同时 resolve 探测不得超过 2 条：max=${f.maxConcurrent()}`)
})

test('软熔断：首选在 4s 内成功时不启动备选', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'off-a', label: '1080P-官方A', url: 'resolve://t-a' },
      { provider_id: 'off-b', label: '1080P-官方B', url: 'resolve://t-b' },
    ],
    ticketDelayMs: { 't-a': 300 },
  })
  f.seed('fuse-fast')
  const j = await (await f.request('/api/play?show=fuse-fast&ep=0&preferred=off-a')).json()
  assert.equal(j.provider, 'off-a', JSON.stringify(j))
  assert.equal(f.resolveLog.includes('t-b'), false, `首选 4s 内成功不该启动备选：${f.resolveLog.join(',')}`)
})

test('软熔断：首选慢探测最终 rate_limited 时，不与首选并发启动备选', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'off-a', label: '1080P-官方A', url: 'resolve://t-a' },
      { provider_id: 'off-b', label: '1080P-官方B', url: 'resolve://t-b' },
    ],
    slowRateLimitedTicket: 't-a',
  })
  f.seed('fuse-429')
  await f.request('/api/play?show=fuse-429&ep=0&preferred=off-a')
  const a = f.resolveSpans.find((x) => x.ticket === 't-a')
  const b = f.resolveSpans.find((x) => x.ticket === 't-b')
  assert.ok(a, '首选应已探测')
  assert.ok(!b || b.start >= a.end, `首选未完成（未确定非 rate_limited）前不得并发启动备选：a=${JSON.stringify(a)} b=${JSON.stringify(b)}`)
})


test('软熔断：首选 429 已返回但内部重试仍在途超过 4s 时，不启动并发备选（审核返工 2）', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'off-a', label: '1080P-官方A', url: 'resolve://t-retry429-a' },
      { provider_id: 'off-b', label: '1080P-官方B', url: 'resolve://t-b' },
    ],
    retry429Ticket: 't-retry429-a',
  })
  f.seed('fuse-429-inflight')
  await f.request('/api/play?show=fuse-429-inflight&ep=0&preferred=off-a')
  // 后台在途探测可能仍在收尾：等所有已发起的 resolve 请求都拿到 end，并再观察 200ms 无新增请求。
  const t0 = Date.now()
  while (Date.now() - t0 < 10_000) {
    const allDone = f.resolveSpans.every((x) => x.end !== null)
    const nSpans = f.resolveSpans.length
    await new Promise((r) => setTimeout(r, 200))
    if (allDone && f.resolveSpans.length === nSpans) break
  }
  const aSpans = f.resolveSpans.filter((x) => x.ticket === 't-retry429-a').sort((x, y) => x.start - y.start)
  const b = f.resolveSpans.find((x) => x.ticket === 't-b')
  assert.ok(aSpans.length >= 2, `应发生内部重试：${JSON.stringify(f.resolveSpans)}`)
  const a1 = aSpans[0]
  const lastA = aSpans[aSpans.length - 1]
  const base = a1.start
  assert.ok(aSpans[0].end - base < 2500, `首次 429 应在 2.5s 内返回：${a1.end - base}ms`)
  // 场景有效性：第 4 秒时点必须处于「首次 429 已返回、后续重试仍在途」窗口内
  assert.ok(lastA.start < base + 4000 && lastA.end > base + 4000,
    `4s 时点应处于重试在途窗口：a1End=+${Math.round(a1.end - base)}ms lastStart=+${Math.round(lastA.start - base)}ms lastEnd=+${Math.round(lastA.end - base)}ms`)
  assert.ok(!b || b.start >= lastA.end,
    `429 已返回且重试在途期间不得并发启动备选：b.start=+${b ? Math.round(b.start - base) : null}ms lastA.end=+${Math.round(lastA.end - base)}ms`)
})
