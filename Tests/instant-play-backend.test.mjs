// 阶段 1 复现测试：/api/play?fast=1 需要 ≤2s 返回可播地址、避开 4K/HEVC、并发解析。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const seg1 = readFileSync(new URL('./fixtures/avc-720.ts', import.meta.url))

function fixture(t, { lines, resolvePolicy, mediaPolicy, originDefault = null } = {}) {
  const fetchLog = []
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const env = {
    KJ_SECRET: 'test-secret-for-instant-play',
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              _sql: sql, _args: args,
              first: async () => sqlite.prepare(sql).get(...args),
              all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
              run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
            }
          },
        }
      },
      async batch(stmts) {
        for (const s of stmts) sqlite.prepare(s._sql).run(...s._args)
        return stmts.map(() => ({ results: [] }))
      },
    },
  }
  t.after(() => sqlite.close())
  let anonSeq = 0
  const resolveCalls = []
  const defaultLines = lines || [
    { provider_id: 'official', label: '1080P-官方D', url: 'resolve://ticket-official' },
    { provider_id: 'other', label: '普通线', url: 'https://media.example/other.m3u8' },
  ]
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(String(input))
    fetchLog.push(`${options.method || 'GET'} ${url.pathname}`)
    if (url.pathname === '/v1/users/anonymous') {
      anonSeq++
      return { status: 201, text: async () => '{}', headers: { getSetCookie: () => [`ai_movie_session=guest-${anonSeq}-xxxxxxxx; Path=/`] } }
    }
    if (url.pathname === '/v1/playback/resolve-line') {
      let ticket = ''
      try { ticket = JSON.parse(options.body || '{}').ticket || '' } catch {}
      resolveCalls.push(ticket)
      const handled = resolvePolicy ? await resolvePolicy(ticket, options) : null
      if (handled) return handled
      return Response.json({ line: { url: ticket === 'ticket-4k' ? 'https://media.example/4k.m3u8' : `https://media.example/${ticket || 'line'}.m3u8` } })
    }
    if (url.pathname.includes('/v1/playback/resolve/')) {
      return Response.json({ current_episode: { episode_number: 1 }, line_options: defaultLines })
    }
    const media = mediaPolicy ? await mediaPolicy(url.pathname, url) : null
    if (media) return media
    if (url.pathname.endsWith('.m3u8')) {
      const headers = { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' }
      const r = new Response('#EXTM3U\n#EXTINF:4,\n1.ts\n', { status: 200, headers })
      Object.defineProperty(r, 'url', { value: url.href })
      return r
    }
    if (url.pathname.endsWith('.ts')) {
      const r = new Response(seg1, { status: 200, headers: { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*' } })
      Object.defineProperty(r, 'url', { value: url.href })
      return r
    }
    return new Response('{}', { status: 404 })
  })
  return {
    env,
    resolveCalls,
    fetchLog,
    seed(id) {
      sqlite.prepare('INSERT INTO shows(id,title,synced_at) VALUES(?,?,?)').run(id, id, new Date().toISOString().slice(0, 19).replace('T', ' '))
      sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run(id, 0, 1, '第1集', `${id}-1`)
      if (originDefault) sqlite.prepare('INSERT INTO origin_defaults(show_id,provider,label) VALUES(?,?,?)').run(id, originDefault.provider, originDefault.label)
    },
    request: (path) => worker.fetch(new Request(`https://worker.example${path}`), env, { waitUntil() {} }),
  }
}

test('fast=1：采集/探测卡住时不等待首片探测，尽快返回已解析地址', async (t) => {
  const f = fixture(t, {
    mediaPolicy: () => new Promise(() => {}), // 永远不完成的媒体探测（生产首片探测 3~7s）
    originDefault: { provider: 'official', label: '1080P-官方D' },
  })
  f.seed('fast-hang')
  const started = Date.now()
  const res = await f.request('/api/play?show=fast-hang&ep=0&fast=1')
  const elapsed = Date.now() - started
  const play = await res.json()
  assert.equal(res.status, 200, JSON.stringify(play))
  assert.equal(play.provider, 'official', JSON.stringify(play))
  assert.ok(play.url, JSON.stringify(play))
  assert.ok(elapsed < 1500, `fast=1 必须在首片探测未完成时先回答（实测 ${elapsed}ms）`)
  assert.equal(play.verified, false, '未等待首片验证时不能声称 verified=true')
  assert.equal(play.probeDegraded, true)
})

test('fast=1 + hevc=0：默认 4K/HEVC 线路排后，优先返回 H.264 1080P 线路', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'bytevod-cloudflare-4k', label: '4K海外-官方C' },
    lines: [
      { provider_id: 'bytevod-cloudflare-4k', label: '4K海外-官方C', url: 'resolve://ticket-4k' },
      { provider_id: 'bytevod-lv3', label: '1080P-官方S', url: 'resolve://ticket-1080' },
    ],
  })
  f.seed('fast-hevc')
  const res = await f.request('/api/play?show=fast-hevc&ep=0&fast=1&hevc=0')
  const play = await res.json()
  assert.equal(res.status, 200, JSON.stringify(play))
  assert.equal(play.line, '1080P-官方S', JSON.stringify(play))
  assert.equal(play.provider, 'bytevod-lv3', JSON.stringify(play))
})

test('fast=1：默认线路慢解析时并发尝试后续线路，先拿到可用地址就返回', async (t) => {
  const f = fixture(t, {
    originDefault: { provider: 'official', label: '1080P-官方D' },
    lines: [
      { provider_id: 'official', label: '1080P-官方D', url: 'resolve://ticket-official' },
      { provider_id: 'other', label: '普通线', url: 'https://media.example/other.m3u8' },
    ],
    resolvePolicy: async (ticket) => {
      if (ticket === 'ticket-official') {
        await new Promise((resolve) => setTimeout(resolve, 4000))
        return Response.json({ line: { url: 'https://media.example/official.m3u8' } })
      }
      return null
    },
  })
  f.seed('fast-race')
  const started = Date.now()
  const play = await (await f.request('/api/play?show=fast-race&ep=0&fast=1')).json()
  const elapsed = Date.now() - started
  assert.equal(play.provider, 'other', JSON.stringify(play))
  assert.ok(play.url)
  assert.ok(elapsed < 2500, `默认线慢解析时必须由并发备用线先返回（实测 ${elapsed}ms）`)
})

test('fast=1 响应带分段 timings，供部署前后对比', async (t) => {
  const f = fixture(t, { originDefault: { provider: 'official', label: '1080P-官方D' } })
  f.seed('fast-timing')
  const play = await (await f.request('/api/play?show=fast-timing&ep=0&fast=1')).json()
  assert.ok(play.timings, JSON.stringify(play))
  assert.equal(typeof play.timings.totalMs, 'number')
  assert.equal(typeof play.timings.resolveEpisodeMs, 'number')
})
