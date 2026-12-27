// 复现测试：阿噗影视网页起播慢（preferred 走全量探测）、点下一集等很久（不预取）、
// 不会自动落到 1080P 官方线（自动落到备用线后被记住、rankPlayableLines 在 4K 线上追 4K）。
// 对应 2026-12-27 实测：/api/play 无参 ~12s、带 preferred ~18s、/api/lines 的 quality 全是 0。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker, { signedFetch } from '../worker/api/src/index.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const seg1080 = readFileSync(new URL('./fixtures/avc-1080.ts', import.meta.url))

function fixture(t, { lineOptions, resolvePolicy = () => null, slowMedia = {} } = {}) {
  const fetchLog = []
  let resolveCalls = 0
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const env = { KJ_SECRET: 'test-only', DB: {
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
  } }
  t.after(() => sqlite.close())
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(input)
    fetchLog.push(`${options.method || 'GET'} ${url.pathname}`)
    if (url.pathname === '/v1/users/anonymous') {
      return new Response('{}', { status: 201, headers: { 'set-cookie': 'ai_movie_session=guest-xxxxxxxx; Path=/' } })
    }
    if (url.pathname === '/v1/playback/resolve-line') {
      resolveCalls++
      const ticket = JSON.parse(options.body || '{}').ticket || ''
      const override = resolvePolicy(ticket, resolveCalls)
      if (override) {
        if (typeof override.then === 'function') return override
        if (/^https:\/\//.test(override.url || '')) return Response.json({ line: { url: override.url } })
        return new Response(override.text || '', { status: override.status || 500 })
      }
      return Response.json({ line: { url: `https://media.example/${ticket}.m3u8` } })
    }
    if (url.pathname.match(/^\/v1\/playback\/resolve\//)) {
      return Response.json({ current_episode: { episode_number: 1 }, line_options: lineOptions })
    }
    if (url.hostname === 'media.example') {
      const name = url.pathname.split('/').pop()
      if (name.endsWith('.m3u8')) {
        if (slowMedia[name.replace('.m3u8', '')]) await new Promise((r) => setTimeout(r, slowMedia[name.replace('.m3u8', '')]))
        const r = new Response('#EXTM3U\n#EXTINF:4,\nseg.ts', { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' } })
        Object.defineProperty(r, 'url', { value: url.href })
        return r
      }
      if (name.endsWith('.ts')) {
        const r = new Response(seg1080, { headers: { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*' } })
        Object.defineProperty(r, 'url', { value: url.href })
        return r
      }
    }
    return new Response('{}', { status: 404 })
  })
  const request = (path) => worker.fetch(new Request(`https://worker.example${path}`), env)
  const seed = (id) => {
    sqlite.prepare('INSERT INTO shows(id,title) VALUES(?,?)').run(id, id)
    sqlite.prepare('INSERT INTO episodes(show_id,idx,number,token) VALUES(?,?,?,?)').run(id, 0, 1, `${id}-1`)
  }
  return { request, seed, sqlite, fetchLog, env, resolveCalls: () => resolveCalls }
}

// ---------- 三、服务端 1：preferred 走快路径 ----------
test('preferred 可用时只探这一条并立刻返回，不等其他线（点下一集 18 秒的复现）', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'bytevod-lv3', label: '1080P-官方Z', url: 'resolve://t-lv3' },
      { provider_id: 'other', label: '备用资源', url: 'https://media.example/other.m3u8' },
      { provider_id: 'slow', label: '慢线', url: 'resolve://t-slow' },
    ],
    resolvePolicy: (ticket) => (ticket === 't-lv3' ? { url: 'https://media.example/lv3.m3u8' } : null),
    slowMedia: { other: 4000 },
  })
  f.seed('pref-fast')
  const started = Date.now()
  const res = await f.request('/api/play?show=pref-fast&ep=0&preferred=bytevod-lv3')
  const elapsed = Date.now() - started
  const play = await res.json()
  assert.equal(res.status, 200, JSON.stringify(play))
  assert.equal(play.provider, 'bytevod-lv3', JSON.stringify(play))
  assert.ok(elapsed < 1500, `preferred 可用时应立刻返回，不等其他线：实测 ${elapsed}ms`)
  assert.ok(!f.fetchLog.some((e) => e.includes('/other.m3u8')), `不该探其他线：${f.fetchLog.join(',')}`)
  assert.equal(f.resolveCalls(), 1, '只解析 preferred 这一条')
})

test('preferred 失败就回提前返回块并行试别的线，不落全量探测', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'bytevod-lv3', label: '1080P-官方Z', url: 'resolve://t-lv3' },
      { provider_id: 'other', label: '备用资源', url: 'https://media.example/other.m3u8' },
      { provider_id: 'slow', label: '慢线', url: 'resolve://t-slow' },
    ],
    resolvePolicy: (ticket) => (ticket === 't-lv3' ? { status: 500, text: 'boom' } : null),
    slowMedia: { other: 400 },
  })
  f.seed('pref-fallback')
  const started = Date.now()
  const res = await f.request('/api/play?show=pref-fallback&ep=0&preferred=bytevod-lv3')
  const elapsed = Date.now() - started
  const play = await res.json()
  assert.equal(res.status, 200, JSON.stringify(play))
  assert.equal(play.provider, 'other', JSON.stringify(play))
  assert.ok(elapsed < 1500, `preferred 失败后应走提前返回块，不落全量：实测 ${elapsed}ms`)
  assert.ok(play.fastDefault === true || play.optionsPartial === true, `应走提前返回块：${JSON.stringify(play)}`)
})

// ---------- 三、服务端 3：并发降为 2，rate_limited 后串行、Retry-After>2 不等 ----------
test('提前返回块最多 2 个并行 worker', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'a', label: '1080P-官方A', url: 'https://media.example/a.m3u8' },
      { provider_id: 'b', label: '1080P-官方B', url: 'https://media.example/b.m3u8' },
      { provider_id: 'c', label: '1080P-官方C', url: 'https://media.example/c.m3u8' },
      { provider_id: 'd', label: '1080P-官方D', url: 'https://media.example/d.m3u8' },
    ],
    slowMedia: { a: 300, b: 300, c: 300, d: 300 },
  })
  f.seed('conc2')
  const src = readFileSync(new URL('../worker/api/src/index.js', import.meta.url), 'utf8')
  assert.match(src, /Math\.min\(earlyCandidates\.length,\s*2\)/, '提前返回块 workers 必须改成 2')
})

test('本次请求里出现 rate_limited 后不再启动新的并行 worker（并发在途数最多 2）', async (t) => {
  let inflight = 0
  let maxInflight = 0
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'rl', label: '1080P-官方A', url: 'resolve://t-rate' },
      { provider_id: 'a', label: '1080P-官方B', url: 'https://media.example/a.m3u8' },
      { provider_id: 'b', label: '1080P-官方C', url: 'https://media.example/b.m3u8' },
      { provider_id: 'c', label: '1080P-官方D', url: 'https://media.example/c.m3u8' },
      { provider_id: 'd', label: '1080P-官方E', url: 'https://media.example/d.m3u8' },
    ],
    resolvePolicy: (ticket) => {
      if (ticket !== 't-rate') return null
      inflight++
      maxInflight = Math.max(maxInflight, inflight)
      setTimeout(() => { inflight-- }, 50)
      return { status: 429, text: '{"code":"rate_limited"}' }
    },
    slowMedia: { a: 200, b: 200, c: 200, d: 200 },
  })
  f.seed('serial-after-429')
  const play = await (await f.request('/api/play?show=serial-after-429&ep=0')).json()
  assert.ok(play.url, JSON.stringify(play))
  assert.ok(maxInflight <= 2, `提前返回块并发必须 <=2：实测 ${maxInflight}`)
  const src = readFileSync(new URL('../worker/api/src/index.js', import.meta.url), 'utf8')
  assert.match(src, /rateLimitedSeen/, '提前返回块里必须有 rate_limited 后转串行的标记')
  assert.match(src, /WAIT_RETRY_AFTER_MAX_MS\s*=\s*2000|retryAfterMs\s*>\s*\d+/, 'Retry-After 大于 2 秒时不等，直接试下一条')
})

// ---------- 三、服务端 4：中转主失败 60 秒内优先走 URL2 ----------
test('主中转失败后 60 秒内新请求直接走 URL2，60 秒后恢复先主后客', async (t) => {
  const calls = []
  const env = { KJ_SECRET: 'test-only', CN_RELAY_KEY: 'k', CN_RELAY_URL: 'https://primary.example/fc', CN_RELAY_URL2: 'https://backup.example/fc' }
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input) => {
    const host = new URL(input).hostname
    calls.push(host)
    if (host === 'primary.example' && calls.filter((h) => h === 'primary.example').length <= 2) {
      return new Response('{"error":"timeout"}', { status: 502 })
    }
    return Response.json({ status: 200, text: '{}', cookies: [] })
  })
  // 直接调用 signedFetch 验证中转选择：第一个请求主失败 -> 转 URL2。
  const first = await signedFetch(env, '/v1/x')
  assert.equal(first.status, 200)
  assert.deepEqual(calls, ['primary.example', 'backup.example'])
  // 第二个请求应直接走 URL2（主中转最近 60 秒内失败过）。
  calls.length = 0
  await signedFetch(env, '/v1/x')
  assert.deepEqual(calls, ['backup.example'], `主中转失败后应直接用 URL2：${calls.join(',')}`)
  // 单个请求里不能同时发两个中转：上一次只有一次 URL2 调用。
  void realFetch
})

test('主中转失败记下 60 秒冷却，窗口过期后恢复先走主（逻辑在 signedFetch 里用模块级数字记录）', async (t) => {
  const src = readFileSync(new URL('../worker/api/src/index.js', import.meta.url), 'utf8')
  assert.match(src, /RELAY_PRIMARY_COOLDOWN_MS\s*=\s*60_000/, '主中转失败冷却必须是 60 秒')
  assert.match(src, /Date\.now\(\)\s*-\s*relayPrimaryFailsAt\s*<\s*RELAY_PRIMARY_COOLDOWN_MS/, '冷却窗口过期后恢复先主')
  assert.match(src, /relayPrimaryFailsAt\s*=\s*Date\.now\(\)/, '主中转失败时记下数字时间戳（不存 Promise）')
})

// ---------- 三、服务端 5：/api/lines 的 quality 用 qualityRank 兜底 ----------
test('/api/lines 返回的 1080P 线 quality = 1080（不再全是 0）', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'bytevod-lv3', label: '1080P-官方Z', url: 'resolve://t-lv3' },
      { provider_id: 'other', label: '高清-普通', url: 'https://media.example/other.m3u8' },
    ],
  })
  f.seed('lines-quality')
  const j = await (await f.request('/api/lines?show=lines-quality&ep=0')).json()
  const lv3 = j.options.find((o) => o.provider === 'bytevod-lv3')
  assert.ok(lv3, JSON.stringify(j.options))
  assert.equal(lv3.quality, 1080, `1080P 官方线的 quality 必须是 1080：${JSON.stringify(j.options)}`)
  const other = j.options.find((o) => o.provider === 'other')
  assert.equal(other.quality, 720, JSON.stringify(j.options))
})

test('/api/lines 的 quality 与 /api/play options 同序：标签 1080P 优先于历史实测 quality（历史 800 也返回 1080）', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'bytevod-lv3', label: '1080P-官方Z', url: 'resolve://t-lv3' },
    ],
  })
  f.seed('lines-quality-history')
  f.sqlite.prepare("INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,quality,status,checked_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))")
    .run('lines-quality-history', 0, 'bytevod-lv3', '1080P-官方Z', 'https://media.example/hist.mp4', 'mp4', 800, 'ok')
  f.sqlite.prepare("INSERT INTO provider_playback_stats(show_id,provider,successes,failures) VALUES(?,?,?,?)")
    .run('lines-quality-history', 'bytevod-lv3', 5, 1)
  const j = await (await f.request('/api/lines?show=lines-quality-history&ep=0')).json()
  const lv3 = j.options.find((o) => o.provider === 'bytevod-lv3')
  assert.ok(lv3, JSON.stringify(j.options))
  assert.equal(lv3.quality, 1080, `标签 1080P 应优先于历史 quality=800：${JSON.stringify(lv3)}`)
})

test('/api/play 的 options 里 1080P 官方线的 quality 也是 1080（与 /api/lines 一致）', async (t) => {
  const f = fixture(t, {
    lineOptions: [
      { provider_id: 'bytevod-lv3', label: '1080P-官方Z', url: 'resolve://t-lv3' },
      { provider_id: 'other', label: '高清-普通', url: 'https://media.example/other.m3u8' },
    ],
  })
  f.seed('play-quality')
  const play = await (await f.request('/api/play?show=play-quality&ep=0')).json()
  const opt = play.options?.find((o) => o.provider === 'bytevod-lv3')
  assert.equal(opt?.quality, 1080, JSON.stringify(play.options))
})
