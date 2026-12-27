// A2.1：resolveEpisode 复用模块级「纯数据」短时缓存（现有 resolveCache，TTL=60s，key=ep.token）。
// 不跨请求共享 Promise、不存 I/O 对象；预取与随后的正式请求能复用同一份线路列表数据。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const seg1080 = readFileSync(new URL('./fixtures/avc-1080.ts', import.meta.url))

test('resolveEpisode 已有 60s 纯数据缓存复用：不同 preferred 的两次请求只拉 1 次上游线路列表，不共享 Promise', async (t) => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const env = { KJ_SECRET: '{{SECRET_wl4m2hg5}}', DB: {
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
  let episodeResolveCalls = 0
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input)
    if (url.pathname === '/v1/users/anonymous') {
      return new Response('{}', { status: 201, headers: { 'set-cookie': 'anonymous_id=anon-rc; Path=/' } })
    }
    if (url.pathname === '/v1/playback/resolve-line') {
      return Response.json({ line: { url: 'https://media.example/a.m3u8' } })
    }
    if (url.pathname.startsWith('/v1/playback/resolve/')) {
      episodeResolveCalls++
      return Response.json({
        current_episode: { episode_number: 1 },
        line_options: [
          { provider_id: 'bytevod-lv3', label: '1080P-官方S', url: 'resolve://t-lv3' },
          { provider_id: 'official-v', label: '1080P-官方V', url: 'resolve://t-v' },
        ],
      })
    }
    if (url.hostname === 'media.example') {
      if (url.pathname.endsWith('.m3u8')) {
        const r = new Response('#EXTM3U\n#EXTINF:4,\nseg.ts', { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' } })
        Object.defineProperty(r, 'url', { value: url.href })
        return r
      }
      if (url.pathname.endsWith('.ts')) {
        const r = new Response(seg1080, { headers: { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*' } })
        Object.defineProperty(r, 'url', { value: url.href })
        return r
      }
    }
    return new Response('{}', { status: 404 })
  })
  sqlite.prepare('INSERT INTO shows(id,title) VALUES(?,?)').run('rc-show', '缓存复用')
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,token) VALUES(?,?,?,?)').run('rc-show', 0, 1, 'rc-token-1')
  const request = (path) => worker.fetch(new Request(`https://worker.example${path}`), env)

  const r1 = await (await request('/api/play?show=rc-show&ep=0&preferred=bytevod-lv3')).json()
  assert.equal(r1.error, undefined, JSON.stringify(r1))
  assert.equal(episodeResolveCalls, 1)

  // 换一个 preferred（playCache key 不同）模拟预取后的正式请求：resolveEpisode 应吃 60s 纯数据缓存，不再打上游列表
  const r2 = await (await request('/api/play?show=rc-show&ep=0&preferred=official-v')).json()
  assert.equal(r2.error, undefined, JSON.stringify(r2))
  assert.equal(episodeResolveCalls, 1, `60 秒内同 ep.token 应复用 resolveCache，上游 resolve 次数=${episodeResolveCalls}`)
})
