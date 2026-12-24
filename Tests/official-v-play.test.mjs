import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { selectPlayable } from '../worker/api/src/source-selection.js'
import { handleMp4Proxy, issueMp4ProxyToken, validByteRangeHeader } from '../worker/api/src/mp4-proxy.js'

const player = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')

test('play API never marks image/jpeg MP4 bytes verified when a video/mp4 line is healthy', async (t) => {
  const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  t.after(() => sqlite.close())
  sqlite.prepare('INSERT INTO shows(id,title) VALUES(?,?)').run('ov-show', 'ov-show')
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,token) VALUES(?,?,?,?)').run('ov-show', 0, 1, 'ov-token')
  sqlite.prepare('INSERT INTO origin_defaults(show_id,provider,label) VALUES(?,?,?)').run('ov-show', 'official-v', '1080P-官方V')
  const env = { KJ_SECRET: 'test-secret', DB: { prepare(sql) { return { bind(...args) { return {
    first: async () => sqlite.prepare(sql).get(...args),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
  } } } } } }
  const mp4 = new Uint8Array(2048); mp4.set(new TextEncoder().encode('ftyp'), 4)
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async (input) => {
    const url = new URL(input)
    if (url.pathname === '/v1/users/anonymous') return new Response('{}', { status: 201, headers: { 'set-cookie': 'ai_movie_session=guest123; Path=/' } })
    if (url.pathname === '/v1/playback/resolve/ov-token') return Response.json({ current_episode: { episode_number: 1 }, line_options: [
      { provider_id: 'official-v', label: '1080P-官方V', url: 'https://p3-volc-community-sign.byteimg.com/a.jpg~tplv-image.image' },
      { provider_id: 'official-s', label: '1080P-官方S', url: 'https://lf6-csp-sign.bytetos.com/ov-real' },
    ] })
    if (url.pathname === '/v1/playback/resolve-line') return Response.json({ line: { url: 'https://p3-volc-community-sign.byteimg.com/a.jpg~tplv-image.image' } })
    if (url.hostname === 'p3-volc-community-sign.byteimg.com') return new Response(mp4, { status: 206, headers: { 'content-type': 'image/jpeg', 'content-range': 'bytes 0-2047/900000' } })
    if (url.hostname === 'lf6-csp-sign.bytetos.com') return new Response(mp4, { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-2047/900000' } })
    return new Response(null, { status: 404 })
  }
  const res = await worker.fetch(new Request('https://api.example/api/play?show=ov-show&ep=0&strict=1'), env, {})
  const body = await res.json()
  assert.equal(body.provider, 'official-s', JSON.stringify(body))
  assert.equal(body.verified, true)
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sources WHERE provider='official-v' AND status='ok'").get().n, 0)
  const explicit = await worker.fetch(new Request('https://api.example/api/play?show=ov-show&ep=0&strict=1&line=official-v%7C1080P-%E5%AE%98%E6%96%B9V'), env, {})
  const explicitBody = await explicit.json()
  assert.equal(explicitBody.provider, 'official-v')
  assert.equal(explicitBody.verified, false)
  assert.match(explicitBody.url, /^https:\/\/api\.example\/api\/mp4-proxy\//)
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sources WHERE provider='official-v' AND status='ok'").get().n, 0)
})

test('non-video content-type MP4 candidates rank last even when they are origin defaults', () => {
  const chosen = selectPlayable([
    { provider: 'official-v', quality: 1080, originDefault: true, untrustedContentType: true, ok: false },
    { provider: 'official-s', quality: 720, ok: true },
  ])
  assert.equal(chosen.provider, 'official-s')
})

test('automatic playback never proxies an untrusted official-v MP4 when it is the only line', async (t) => {
  const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  t.after(() => sqlite.close())
  sqlite.prepare('INSERT INTO shows(id,title) VALUES(?,?)').run('ov-auto', 'ov-auto')
  sqlite.prepare('INSERT INTO episodes(show_id,idx,number,token) VALUES(?,?,?,?)').run('ov-auto', 0, 1, 'ov-auto-token')
  sqlite.prepare('INSERT INTO origin_defaults(show_id,provider,label) VALUES(?,?,?)').run('ov-auto', 'official-v', '1080P-官方V')
  const env = { KJ_SECRET: 'test-secret', DB: { prepare(sql) { return { bind(...args) { return {
    first: async () => sqlite.prepare(sql).get(...args),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
  } } } } } }
  const mp4 = new Uint8Array(2048); mp4.set(new TextEncoder().encode('ftyp'), 4)
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async (input) => {
    const url = new URL(input)
    if (url.pathname === '/v1/users/anonymous') return new Response('{}', { status: 201, headers: { 'set-cookie': 'ai_movie_session=guest123; Path=/' } })
    if (url.pathname === '/v1/playback/resolve/ov-auto-token') return Response.json({ current_episode: { episode_number: 1 }, line_options: [
      { provider_id: 'official-v', label: '1080P-官方V', url: 'https://p3-volc-community-sign.byteimg.com/auto.jpg~tplv-image.image' },
    ] })
    if (url.pathname === '/v1/playback/resolve-line') return Response.json({ line: { url: 'https://p3-volc-community-sign.byteimg.com/auto.jpg~tplv-image.image' } })
    if (url.hostname === 'p3-volc-community-sign.byteimg.com') return new Response(mp4, { status: 206, headers: { 'content-type': 'image/jpeg', 'content-range': 'bytes 0-2047/900000' } })
    return new Response(null, { status: 404 })
  }
  const response = await worker.fetch(new Request('https://api.example/api/play?show=ov-auto&ep=0'), env, {})
  const body = await response.json()
  assert.equal(body.provider, 'official-v')
  assert.equal(body.verified, false)
  assert.equal(body.url, 'https://p3-volc-community-sign.byteimg.com/auto.jpg~tplv-image.image')
  assert.doesNotMatch(body.url, /\/api\/mp4-proxy\//)
})

test('MP4 proxy requires a signed URL and preserves bounded Range response with video MIME', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const mp4 = new Uint8Array(1024)
  mp4.set(new TextEncoder().encode('ftyp'), 4)
  let receivedRange = ''
  globalThis.fetch = async (_url, init) => {
    receivedRange = init.headers.range
    return new Response(mp4, { status: 206, headers: { 'content-type': 'image/jpeg', 'content-range': 'bytes 0-1023/4096', 'accept-ranges': 'bytes' } })
  }
  const token = await issueMp4ProxyToken('secret', 'https://p3-volc-community-sign.byteimg.com/test.mp4')
  const response = await handleMp4Proxy(new Request('https://api.example/api/mp4-proxy/' + token, { headers: { range: 'bytes=0-1023' } }), { KJ_SECRET: 'secret' }, token)
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-type'), 'video/mp4')
  assert.equal(response.headers.get('content-range'), 'bytes 0-1023/4096')
  assert.equal(receivedRange, 'bytes=0-1023')
  assert.equal(validByteRangeHeader('bytes=0-1023'), true)
  assert.equal(validByteRangeHeader('bytes=0-999999999'), false)
  assert.equal(validByteRangeHeader('bytes=0-1,4-5'), false)
})

test('MP4 proxy is exposed only by a valid HMAC route and does not allow unsigned fetches', async () => {
  const response = await worker.fetch(new Request('https://api.example/api/mp4-proxy/not-a-token'), { KJ_SECRET: 'secret' })
  assert.equal(response.status, 401)
  assert.equal(await issueMp4ProxyToken('secret', 'https://attacker.example/image.jpg'), null)
})

test('initial playback switches after eight seconds without loadedmetadata and tries every remaining alternative', async () => {
  const { createPlaybackStartWatchdog } = await import('../src/playback-start-watchdog.js')
  let onTimeout
  let cleared = false
  let delay
  const watchdog = createPlaybackStartWatchdog({ setTimer(callback, ms) { onTimeout = callback; delay = ms; return 1 }, clearTimer() { cleared = true } })
  watchdog.start()
  assert.equal(delay, 8000)
  assert.equal(typeof onTimeout, 'function')
  watchdog.loadedMetadata()
  assert.equal(cleared, true)
  watchdog.start()
  onTimeout()
  assert.match(player, /startWatchdog\.loadedMetadata\(\)/)
  assert.match(player, /void switchToNextLine\(generation\)/)
  assert.match(player, /for \(const candidate of ordered\) \{/)
  assert.doesNotMatch(player, /MAX_AUTO_ALTERNATIVES/)
})
