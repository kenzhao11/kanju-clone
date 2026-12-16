// 复现测试：热门默认放不了（访客额度耗尽共用一个身份 / 7 天直链缓存已过期）
// + 起播慢（全量探测、模块级 Promise 跨请求）+ 集数表过期。
// 对应 2026-12-14 Hark 实测：30 部热门仅 9 部拿到地址、18 部 503(1102)、3 部跨请求 Promise 500。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../worker/api/src/index.js'
import { parseSignedExpiry, isUsableCachedUrl } from '../worker/api/src/signed-url.js'
import { isGuestExhaustedText } from '../worker/api/src/guest-pool.js'
import { createThrottle } from '../worker/api/src/throttle.js'
import { isEpisodesStale, EPISODE_STALE_MS } from '../worker/api/src/episode-freshness.js'

const schema = readFileSync(new URL('../worker/api/schema.sql', import.meta.url), 'utf8')
const seg1 = readFileSync(new URL('./fixtures/avc-720.ts', import.meta.url))

// ---------- 直链过期时间（规格 5） ----------
test('signed-url: 从 x-expires/expires/verify/auth_key 读真实过期时间', () => {
  const now = 1_800_000_000_000
  assert.equal(parseSignedExpiry(`https://cdn.example/a.m3u8?x-expires=${now / 1000 + 3600}`), now + 3_600_000)
  assert.equal(parseSignedExpiry(`https://cdn.example/a.mp4?expires=${now + 3600_000}`), now + 3_600_000)
  assert.equal(parseSignedExpiry(`https://cdn.example/a.m3u8?verify=${now / 1000 + 7200}ab12cd`), now + 7_200_000)
  assert.equal(parseSignedExpiry(`https://cdn.example/a.m3u8?auth_key=${now / 1000 + 1800}-1-2-deadbeef`), now + 1_800_000)
  assert.equal(parseSignedExpiry('https://cdn.example/plain.m3u8'), null)
})

test('signed-url: 带签名过期时间提前 5 分钟作废；读不到最多缓存 10 分钟；不再用 7 天', () => {
  const now = Date.now()
  const expiredSigned = `https://sign.example/a.m3u8?x-expires=${Math.floor((now - 60_000) / 1000)}`
  assert.equal(isUsableCachedUrl(expiredSigned, now - 86_400_000, now), false, '昨天缓存、签名已过期必须作废（凡人修仙传 402 复现）')
  const aboutToExpire = `https://sign.example/a.m3u8?x-expires=${Math.floor((now + 240_000) / 1000)}`
  assert.equal(isUsableCachedUrl(aboutToExpire, now, now), false, '5 分钟内过期提前作废')
  const goodSigned = `https://sign.example/a.m3u8?x-expires=${Math.floor((now + 3_600_000) / 1000)}`
  assert.equal(isUsableCachedUrl(goodSigned, now - 86_400_000, now), true, '签名还有效时可以复用（哪怕缓存了一天）')
  assert.equal(isUsableCachedUrl('https://cdn.example/plain.m3u8', now - 11 * 60_000, now), false, '读不到过期时间最多 10 分钟')
  assert.equal(isUsableCachedUrl('https://cdn.example/plain.m3u8', now - 60_000, now), true)
})

// ---------- 访客额度耗尽识别（规格 2） ----------
test('guest-pool: playback_token_insufficient / level_required 视为访客额度耗尽', () => {
  assert.equal(isGuestExhaustedText('{"code":"resolve_http_402_playback_token_insufficient"}'), true)
  assert.equal(isGuestExhaustedText('resolve_http_402_playback_token_insufficient'), true)
  assert.equal(isGuestExhaustedText('{"code":"playback_line_level_required"}'), true)
  assert.equal(isGuestExhaustedText('level_required'), true)
  assert.equal(isGuestExhaustedText('HTTP 403 forbidden'), false)
})

// ---------- 跨请求 Promise（规格 6） ----------
test('throttle: 只存时间戳值不存 Promise，上一个请求结束后下一个请求仍能拿到节流槽', async () => {
  const throttle = createThrottle(60)
  const starts = []
  const first = throttle().then(() => starts.push(Date.now()))
  // 模拟第一个请求已经结束（不再 await 它的 Promise，类似 Worker 请求上下文回收）
  const t0 = Date.now()
  await throttle()
  starts.push(Date.now())
  await first
  assert.ok(starts[1] - t0 >= 55, `第二次调用应被节流到至少 60ms：${starts[1] - t0}ms`)
  assert.equal(starts.length, 2)
})

// ---------- 集数表过期（规格 3） ----------
test('episode-freshness: 集数同步超过 6 小时视为过期', () => {
  const now = Date.now()
  assert.equal(EPISODE_STALE_MS, 6 * 3600_000)
  assert.equal(isEpisodesStale(new Date(now - 1000).toISOString(), now), false)
  assert.equal(isEpisodesStale(new Date(now - 7 * 3600_000).toISOString(), now), true)
  assert.equal(isEpisodesStale(null, now), true)
  assert.equal(isEpisodesStale('not-a-date', now), true)
})

// ---------- 集成夹具 ----------
function fixture(t, { exhaustedFirstGuest = false, originDefault = null, dupDefault = false, slowOfficialMs = 0, relayDelayMs = 0 } = {}) {
  const fetchLog = []
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  const env = {
    KJ_SECRET: 'test-only',
    ...(relayDelayMs ? { CN_RELAY_URL: 'https://relay.example/fc-invoke', CN_RELAY_KEY: 'test-relay-key' } : {}),
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            const stmt = {
              _sql: sql, _args: args,
              first: async () => sqlite.prepare(sql).get(...args),
              all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
              run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
            }
            return stmt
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
  let resolveLineCalls = 0
  let officialResolveCalls = 0
  const exhaustedCookies = new Set()
  const upstreamFetch = async (input, options = {}) => {
    const url = new URL(input)
    fetchLog.push(`${options.method || 'GET'} ${url.pathname}`)
    if (url.pathname === '/v1/users/anonymous') {
      anonSeq++
      const cookie = `ai_movie_session=guest-${anonSeq}-xxxxxxxx`
      if (exhaustedFirstGuest && anonSeq === 1) exhaustedCookies.add(cookie)
      return {
        status: 201,
        text: async () => '{}',
        headers: { getSetCookie: () => [`${cookie}; Path=/`] },
      }
    }
    if (url.pathname === '/v1/playback/resolve-line') {
      resolveLineCalls++
      let ticket = ''
      try { ticket = JSON.parse(options.body || '{}').ticket || '' } catch {}
      if (ticket === 'ticket-official') officialResolveCalls++
      if (ticket === 'ticket-official' && slowOfficialMs) {
        // 慢上游：睡满才返回，且响应 AbortSignal（模拟真实 fetch 超时被取消）。
        await new Promise((resolveSleep, rejectSleep) => {
          const timer = setTimeout(resolveSleep, slowOfficialMs)
          options.signal?.addEventListener?.('abort', () => { clearTimeout(timer); rejectSleep(new Error('The operation was aborted')) })
        }).catch(() => { throw new Error('The operation was aborted') })
      }
      const cookie = String(options.headers?.cookie || '')
      if (exhaustedCookies.has(cookie.split(';')[0])) {
        return Response.json({ code: 'playback_token_insufficient' }, { status: 402 })
      }
      return Response.json({ line: { url: 'https://media.example/ep/1.m3u8' } })
    }
    const show = url.pathname.match(/resolve\/(.+)-1$/)
    if (show) {
      const id = show[1]
      return Response.json({
        current_episode: { episode_number: 1 },
        line_options: [
          { provider_id: 'official', label: '1080P-官方D', url: 'resolve://ticket-official' },
          { provider_id: 'other', label: '普通线', url: `https://media.example/${id}/other.m3u8` },
        ],
      })
    }
    if (url.pathname.endsWith('.m3u8')) {
      return new Response('#EXTM3U\n#EXTINF:4,\n1.ts', { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' } })
    }
    if (url.pathname.endsWith('.ts')) {
      const r = new Response(seg1, { headers: { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*' } })
      Object.defineProperty(r, 'url', { value: url.href })
      return r
    }
    if (url.pathname.includes('/episodes') && url.pathname.includes('stale-eps')) {
      return Response.json({ episodes: [{ number: 1, title: '20261211 第1期 上', token: 'fresh-token-1' }], episode_pagination: { has_more: false, offset: 0, limit: 48 } })
    }
    if (url.pathname.includes('/episodes')) return new Response('{}', { status: 404 })
    return new Response('{}', { status: 404 })
  }
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(String(input))
    if (url.hostname === 'relay.example') {
      // CN relay (Aliyun FC)：每趟往返固定 relayDelayMs，模拟美国 Worker <-> 深圳 FC 的额外网络时间。
      const packet = JSON.parse(options.body || '{}')
      await new Promise((resolveSleep, rejectSleep) => {
        const timer = setTimeout(resolveSleep, relayDelayMs)
        options.signal?.addEventListener?.('abort', () => { clearTimeout(timer); rejectSleep(new Error('The operation was aborted')) })
      })
      const up = await upstreamFetch(packet.url, { method: packet.method || 'GET', headers: packet.headers || {}, body: packet.body ?? undefined, signal: options.signal })
      const status = up.status
      const text = typeof up.text === 'function' ? await up.text() : String(up.body || '')
      const cookies = up.headers?.getSetCookie?.() || []
      return Response.json({ status, text, cookies })
    }
    return upstreamFetch(input, options)
  })
  const waits = []
  const ctx = { waitUntil(p) { waits.push(Promise.resolve(p).catch(() => {})) } }
  const request = (path, options) => worker.fetch(new Request(`https://worker.example${path}`, options), env, ctx)
  const seed = (id) => {
    sqlite.prepare('INSERT INTO shows(id,title,synced_at) VALUES(?,?,?)').run(id, id, new Date(Date.now() - 1000).toISOString().slice(0, 19).replace('T', ' '))
    sqlite.prepare('INSERT INTO episodes(show_id,idx,number,title,token) VALUES(?,?,?,?,?)').run(id, 0, 1, '旧集', `${id}-1`)
    if (originDefault) sqlite.prepare('INSERT INTO origin_defaults(show_id,provider,label) VALUES(?,?,?)').run(id, originDefault.provider, originDefault.label)
    if (dupDefault) sqlite.prepare("INSERT INTO provider_health(show_id,provider,verdict,detail) VALUES(?,?,'dup','fingerprint-v2:撞指纹')").run(id, 'official')
  }
  return { seed, request, sqlite, fetchLog, env, ctx, waits, counts: () => ({ anonSeq, resolveLineCalls, officialResolveCalls }) }
}

test('访客额度耗尽后用新 anonymous_id 重试一次并成功拿到官方线（喜人奇妙夜复现）', async (t) => {
  const { seed, request, counts } = fixture(t, { exhaustedFirstGuest: true, originDefault: { provider: 'official', label: '1080P-官方D' } })
  seed('xiren')
  const res = await request('/api/play?show=xiren&ep=0')
  const play = await res.json()
  assert.equal(res.status, 200, JSON.stringify(play))
  assert.equal(play.provider, 'official')
  assert.equal(play.line, '1080P-官方D')
  assert.ok(play.url?.includes('/ep/1.m3u8'), JSON.stringify(play))
  assert.ok(counts().anonSeq >= 2, `额度耗尽后必须新建访客：只建了 ${counts().anonSeq} 个`)
})

test('先回答后校验：原站默认 ticket 线路解析到就立即返回，不等其余线路全量探测', async (t) => {
  const { seed, request, fetchLog } = fixture(t, { originDefault: { provider: 'official', label: '1080P-官方D' } })
  seed('fast-default')
  const play = await (await request('/api/play?show=fast-default&ep=0')).json()
  assert.equal(play.provider, 'official', JSON.stringify(play))
  assert.equal(play.optionsPartial, true, '快速路径线路列表不完整必须标记，播放器再补拉')
  assert.ok(!fetchLog.some((entry) => entry.includes('/other.m3u8')), `不应在返回前探测备用线：${fetchLog.join(',')}`)
})

test('默认线被判 dup 时快速路径换下一条（最多 2 条）', async (t) => {
  const { seed, request } = fixture(t, { originDefault: { provider: 'official', label: '1080P-官方D' }, dupDefault: true })
  seed('dup-default')
  const play = await (await request('/api/play?show=dup-default&ep=0')).json()
  assert.equal(play.provider, 'other', JSON.stringify(play))
  assert.ok(play.url)
})

test('没有原站默认记录时并行探测但按排序取首个达标线即返回（对照表只有 87 部）', async (t) => {
  const { seed, request } = fixture(t, {})
  seed('no-origin-seq')
  const play = await (await request('/api/play?show=no-origin-seq&ep=0')).json()
  // 前面的官方 ticket 线即使比后面的直链慢一点完成，也按排序优先返回，不被竞速抢跑。
  assert.equal(play.provider, 'official', JSON.stringify(play))
  assert.equal(play.fastDefault, true)
})

test('慢默认线只探一次且总耗时不叠加（第二阶段不重探已超时的默认线）', async (t) => {
  // 复现 staging《挽救计划》冷探 8381ms：默认线 4s 有界探测超时后又在提前返回块里重探同一条线，
  // 4s + 前缀等待再叠一遍上游慢延迟 -> 8.4s 超 6s 验收上限。修复后默认线只探一次，
  // 超时即由其他线接力，总耗时应 <5s 且官方 ticket 只解析 1 次。
  const { seed, request, counts } = fixture(t, { originDefault: { provider: 'official', label: '1080P-官方D' }, slowOfficialMs: 4500 })
  seed('slow-default')
  const startedAt = Date.now()
  const res = await request('/api/play?show=slow-default&ep=0')
  const elapsed = Date.now() - startedAt
  const play = await res.json()
  assert.equal(res.status, 200, JSON.stringify(play))
  assert.ok(play.url, JSON.stringify(play))
  assert.ok(elapsed < 5000, `慢默认线总耗时必须 <5s（冷启动上限 6s 留余量）：实测 ${elapsed}ms`)
  assert.equal(counts().officialResolveCalls, 1, `已超时的默认线不得在下一阶段重探：实测 ${counts().officialResolveCalls} 次`)
})

test('CN relay 开启时快路径预算按 relay 往返放宽：默认官方线慢解析仍成功（正式 11/30 复现）', async (t) => {
  // 正式版经阿里云 FC 转发后每趟 signedFetch 多一趟美<->深往返（staging 冷测 resolveEpisode 约 1.3s、
  // 每条 resolveTicket 0.5~1.3s），而快路径总预算仍是直连时代的 4800ms 且默认线界按剩余预算收缩，
  // 结果默认线在拿到地址前就被界限 abort、提前返回块 deadline 也耗尽，回 502「线路探测超时」。
  // relayDelayMs=2600 模拟每趟 FC 往返：建访客(2.6s)+resolve(2.6s)+resolveTicket(2.6s) 已超旧总预算，
  // 旧逻辑必失败/换线；放宽后默认官方线应成功返回（总耗时 <12s），且不重探。
  const { seed, request, counts } = fixture(t, { originDefault: { provider: 'official', label: '1080P-官方D' }, relayDelayMs: 2600 })
  seed('relay-budget')
  const startedAt = Date.now()
  const res = await request('/api/play?show=relay-budget&ep=0')
  const elapsed = Date.now() - startedAt
  const play = await res.json()
  assert.equal(res.status, 200, JSON.stringify(play))
  assert.equal(play.provider, 'official', `relay 慢往返下默认官方线不应被 4.8s 旧预算误杀换线：${JSON.stringify(play)}`)
  assert.ok(play.url, JSON.stringify(play))
  assert.ok(elapsed < 12000, `relay 放宽后总耗时应 <12s：实测 ${elapsed}ms`)
  assert.equal(counts().officialResolveCalls, 1, `默认线只探一次：实测 ${counts().officialResolveCalls} 次`)
})

test('已验证直链已过签名过期时间时不复用，回到完整解析', async (t) => {
  const { seed, request, sqlite, fetchLog } = fixture(t, {})
  seed('expired-signed')
  const past = Math.floor((Date.now() - 3600_000) / 1000)
  sqlite.prepare(`INSERT INTO sources(show_id,ep_idx,provider,label,url,kind,status,checked_at) VALUES('expired-signed',0,'official','1080P-官方D',?, 'hls','ok',datetime('now'))`)
    .run(`https://sign.example/ep/1.m3u8?x-expires=${past}`)
  const play = await (await request('/api/play?show=expired-signed&ep=0')).json()
  assert.ok(fetchLog.some((e) => e.includes('/v1/playback/resolve/')), '签名过期直链必须重新解析')
  assert.notEqual(play.verifiedSourceCache, true)
})

test('集数表超过 6 小时未更新时 /api/show 在后台刷新并写回 D1', async (t) => {
  const { seed, request, sqlite, waits } = fixture(t, {})
  seed('stale-eps')
  sqlite.prepare("UPDATE shows SET synced_at=? WHERE id='stale-eps'").run(new Date(Date.now() - 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' '))
  await request('/api/show?id=stale-eps')
  await Promise.all(waits)
  const ep = sqlite.prepare("SELECT title,token FROM episodes WHERE show_id='stale-eps' AND idx=0").get()
  assert.equal(ep.title, '20261211 第1期 上', '后台刷新应把原站最新集列表写回 D1')
  assert.equal(ep.token, 'fresh-token-1')
})

test('出错也回 JSON：上游失败返回 {error,retryable} 而不是裸 500', async (t) => {
  const { seed, request, sqlite } = fixture(t, {})
  seed('errshow')
  sqlite.prepare("UPDATE episodes SET token='bad' WHERE show_id='errshow'").run()
  // 让 resolve 对这个 token 返回 503
  const orig = globalThis.fetch
  void orig
  // 通过替换该集 token 为无法匹配 resolve 正则的路径无法触发 503；因此直接请求不存在的剧集让上游 episodes 接口 404
  const res = await request('/api/play?show=missing-show-xyz&ep=0')
  const body = await res.json()
  assert.equal(typeof body.error, 'string', JSON.stringify(body))
  assert.equal(typeof body.retryable, 'boolean', `错误响应必须带 retryable：${JSON.stringify(body)}`)
})
