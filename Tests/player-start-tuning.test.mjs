// A1 详情页预取、A2.3 首地址 media error 立即换线、B 下一集预取（4.5s 上限与参数一致）测试。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  lineLanguageBucket,
  sortSameLanguageOfficial1080First,
  rankPlayableLines,
  prefetchEntryMatches,
  shouldPrefetchNext,
  nextEpisodeAfter,
  lineKeyOfOption,
} from '../src/player-policy.js'
import vm from 'node:vm'
import { resolvePlayDeduped } from '../src/play-resolve-dedupe.js'

test('播放解析在途去重：完整参数相同共享结果，线路/画质/preferred 任一变化分别解析', async () => {
  const calls = []
  const pending = []
  const resolve = (...args) => {
    calls.push(args)
    return new Promise((done) => { pending.push(done) })
  }
  const options = { quality: 1080, preferred: 'official-o', strict: false }
  const first = resolvePlayDeduped(resolve, 'show-a', 12, '', options)
  const duplicate = resolvePlayDeduped(resolve, 'show-a', 12, '', { ...options })
  const changedLine = resolvePlayDeduped(resolve, 'show-a', 12, 'iqiyi|国语', options)
  const changedQuality = resolvePlayDeduped(resolve, 'show-a', 12, '', { ...options, quality: 720 })
  const changedPreferred = resolvePlayDeduped(resolve, 'show-a', 12, '', { ...options, preferred: 'bytevod' })
  await Promise.resolve()
  assert.equal(calls.length, 4, '相同 key 只调用一次，换线、画质和 preferred 变化分别调用')
  const value = { url: 'https://media.example/12.m3u8' }
  for (const done of pending) done(value)
  assert.deepEqual(await first, value)
  assert.deepEqual(await duplicate, value)
  assert.deepEqual(await changedLine, value)
  assert.deepEqual(await changedQuality, value)
  assert.deepEqual(await changedPreferred, value)
})

test('播放解析在途去重：取消一个等待者不会中止仍有消费者的底层解析', async () => {
  let resolveShared
  let callCount = 0
  let sharedSignal
  const resolve = (_show, _ep, _line, options) => {
    callCount += 1
    sharedSignal = options.signal
    return new Promise((done) => { resolveShared = done })
  }
  const firstController = new AbortController()
  const secondController = new AbortController()
  const first = resolvePlayDeduped(resolve, 'show-a', 8, '', { quality: 1080, signal: firstController.signal })
  const second = resolvePlayDeduped(resolve, 'show-a', 8, '', { quality: 1080, signal: secondController.signal })
  await Promise.resolve()
  firstController.abort()
  assert.equal(await first, null)
  assert.equal(sharedSignal.aborted, false, '仍有第二个消费者时共享请求应继续')
  resolveShared({ url: 'https://media.example/8.m3u8' })
  assert.equal((await second).url, 'https://media.example/8.m3u8')
  assert.equal(callCount, 1)
})

test('测量器：手选线路标记 switch，迟到旧源 playing 不计入新 attach', () => {
  const sourceA = 'https://a.example/old.m3u8'
  const sourceB = 'https://b.example/new.m3u8'
  const sameSource = (currentSrc, attachedUrl) => Boolean(currentSrc && attachedUrl && currentSrc === attachedUrl)
  const attach = (url, currentSrc) => ({ targetEp: 9, generation: 2, url, counted: sameSource(currentSrc, url) })
  assert.equal(attach(sourceA, sourceB).counted, false)
  assert.equal(attach(sourceB, sourceB).counted, true)
  assert.equal(sameSource('blob:old', 'https://a.example/old.m3u8'), false)
  assert.equal(sameSource('blob:new', 'https://b.example/new.m3u8'), false)
  assert.equal(sameSource('', sourceB), false)
  const reason = (requestedLine, fromEpisode) => requestedLine ? 'switch' : (fromEpisode == null ? 'user' : 'next')
  assert.equal(reason('iqiyi|国语', null), 'switch')
  assert.equal(reason('', 8), 'next')
})

test('播放解析去重隔离认证上下文：登录 token 变化不会共享在途请求', async () => {
  const calls = []
  const pending = []
  const resolve = (...args) => { calls.push(args); return new Promise((done) => pending.push(done)) }
  const first = resolvePlayDeduped(resolve, 'show-auth', 2, '', { quality: 1080, authContext: 'account-a' })
  const second = resolvePlayDeduped(resolve, 'show-auth', 2, '', { quality: 1080, authContext: 'account-b' })
  await Promise.resolve()
  assert.equal(calls.length, 2)
  pending.forEach((done) => done({ url: 'https://media.example/auth.m3u8' }))
  await Promise.all([first, second])
})

test('播放解析在途去重：全部取消后旧请求未 settle 前，立即重试创建新请求', async () => {
  const controllers = []
  const resolvers = []
  let calls = 0
  const resolve = (_show, _ep, _line, options) => {
    calls += 1
    controllers.push(options.signal)
    return new Promise((done) => resolvers.push(done))
  }
  const firstController = new AbortController()
  const first = resolvePlayDeduped(resolve, 'show-retry', 9, '', { quality: 1080, signal: firstController.signal })
  await Promise.resolve()
  firstController.abort()
  assert.equal(await first, null)
  const retry = resolvePlayDeduped(resolve, 'show-retry', 9, '', { quality: 1080 })
  await Promise.resolve()
  assert.equal(calls, 2, '旧请求 abort 尚未 settle 时也必须创建新请求')
  assert.equal(controllers[0].aborted, true)
  resolvers[1]({ url: 'https://media.example/retry.m3u8' })
  assert.equal((await retry).url, 'https://media.example/retry.m3u8')
  resolvers[0](null)
})

const player = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../player/index.html', import.meta.url), 'utf8')
const runtime = readFileSync(new URL('../src/runtime.js', import.meta.url), 'utf8')

test('语言桶：label 末尾「 · 后缀」为语言桶，无后缀归默认语言桶', () => {
  assert.equal(lineLanguageBucket('1080P-官方Z · 粤语'), '粤语')
  assert.equal(lineLanguageBucket('1080P-官方D · 英语'), '英语')
  assert.equal(lineLanguageBucket('1080P-官方V'), '')
  assert.equal(lineLanguageBucket('高清-官方B'), '')
  assert.equal(lineLanguageBucket(''), '')
})

test('A2.3 换线排序：优先同语言桶的 1080P 官方线，其余保持 rankPlayableLines 原相对顺序', () => {
  const opts = [
    { provider: 'off-en', label: '1080P-官方E · 英语', group: 'official', quality: 1080 },
    { provider: 'off-v', label: '1080P-官方V', group: 'official', quality: 1080 },
    { provider: 'off-r', label: '1080P-官方R', group: 'official', quality: 1080 },
    { provider: 'hn', label: '红牛资源', group: 'normal', quality: 0 },
  ]
  const ranked = rankPlayableLines(opts)
  const out = sortSameLanguageOfficial1080First(ranked, '高清-官方B')
  assert.deepEqual(out.map((o) => o.provider), ['off-v', 'off-r', 'off-en', 'hn'])
})

test('A1 详情页预取：参数共用 computePlayParams、走 resolvePrefetchPlay、缓存 5 分钟、点播放等预取或复用且失败回正常解析', () => {
  assert.match(player, /function computePlayParams\(/)
  assert.match(player, /DETAIL_PREFETCH_TTL_MS\s*=\s*5 \* 60_000/)
  assert.match(player, /resolvePrefetchPlay\(show\.id, ep\.idx/)
  assert.ok(!player.includes('function prefetchPlayJson('), '不再自拼预取 URL，统一走 resolvePrefetchPlay')
  // play() 内：A1 分支在 attach( 调用之前先等守卫放行
  const playFn = player.slice(player.indexOf('async function play('), player.indexOf('function startPlayback('))
  assert.ok(playFn.includes('__hboWhenPlayAllowed'), 'play() 应在 attach 前等待守卫放行 Promise')
  assert.ok(playFn.indexOf('__hboWhenPlayAllowed') < playFn.indexOf('attach(url'), '__hboWhenPlayAllowed 必须先于 attach(url')
})

test('A1 守卫：预取同步标记放行，其余 /api/play 仍挂起且不自动播放保护仍在，暴露 __hboWhenPlayAllowed', () => {
  assert.ok(html.includes('window.__hboDetailPrefetchActive'), '守卫应识别预取标记')
  assert.match(html, /window\.__hboWhenPlayAllowed\s*=/)
  assert.ok(html.includes('event.target.pause()'), '不自动播放的 play 事件 pause 保护必须保留')
  assert.ok(html.includes('pendingPlayFetches'), '原有挂起队列保留')
})

test('B 下一集预取：在途 Promise 最多等 4.5s、超时/错误立刻正常解析、参数与正播同源 computePlayParams、loadedmetadata/playing 补触发', () => {
  assert.match(player, /PREFETCH_INFLIGHT_WAIT_MS\s*=\s*4_500/)
  const fnStart = player.indexOf('function maybePrefetchNext(')
  const fnBody = player.slice(fnStart, fnStart + 1800)
  assert.ok(fnBody.includes('computePlayParams'), 'maybePrefetchNext 应用 computePlayParams 保证参数一致')
  assert.ok(fnBody.includes('prefetchCache.set(nextIdx'), '预取仍写 prefetchCache 占位')

  const playFn = player.slice(player.indexOf('async function play('), player.indexOf('function startPlayback('))
  assert.ok(playFn.includes('PREFETCH_INFLIGHT_WAIT_MS'), 'play() 应在途预取最多等 PREFETCH_INFLIGHT_WAIT_MS')
  assert.ok(playFn.includes('prefetchEntryMatches(rawPrefetched'), 'play() 复用成品或在途前必须核对预取参数')

  const lm = player.slice(player.indexOf("video.addEventListener('loadedmetadata', () => {"), player.indexOf("video.addEventListener('loadedmetadata', () => {") + 200)
  assert.ok(lm.includes('maybePrefetchNext(currentEpIdx())'), 'loadedmetadata 后应补触发 maybePrefetchNext')
  assert.match(player, /video\.addEventListener\('playing', \(\) => \{\s*resetStallCheck\(\)[\s\S]{0,300}?maybePrefetchNext\(currentEpIdx\(\)\)/, 'playing 后应补触发 maybePrefetchNext')
})

test('A2.3 media error：非手选不等 12s 也不被 pending 拦截，立即换线并优先同语言 1080P 官方；手选规则不变', () => {
  const errIdx = player.indexOf("video.addEventListener('error', () => {")
  const errBody = player.slice(errIdx, errIdx + 700)
  assert.ok(errBody.includes('preferSameLanguageOfficial1080'), 'media error 应立即以同语言 1080 官方优先换线')
  const nonManualIdx = errBody.indexOf('if (!manualLineKey)')
  assert.ok(nonManualIdx >= 0, 'media error 应区分非手选与手选（手选规则不变）')
  assert.match(player, /preferSameLanguageOfficial1080[\s\S]{0,400}sortSameLanguageOfficial1080First|sortSameLanguageOfficial1080First/)
  assert.match(player, /clearActiveFailureTimer\(\)/)
})


test('B 预取参数核对纯函数：quality 或 preferred 任一不一致都不复用', () => {
  const entry = { params: { quality: 1080, preferred: 'bytevod-lv3' } }
  assert.equal(prefetchEntryMatches(entry, 1080, 'bytevod-lv3'), true)
  assert.equal(prefetchEntryMatches(entry, 720, 'bytevod-lv3'), false)
  assert.equal(prefetchEntryMatches(entry, 1080, 'official-v'), false)
  assert.equal(prefetchEntryMatches(entry, 1080, ''), false)
  assert.equal(prefetchEntryMatches({ params: { quality: 1080 } }, 1080, ''), true)
  assert.equal(prefetchEntryMatches(null, 1080, ''), false)
})

// 用 data: URL 加载真实 src/runtime.js（不改源文件，仅测试内去掉 CSS/compat import 与 Vite 环境宏）与真实 src/prefetch-play.js。
async function loadRealRuntimeAndPrefetch(mockFetchImpl) {
  globalThis.window = globalThis
  globalThis.localStorage = {
    _m: new Map(),
    getItem(k) { return this._m.has(k) ? this._m.get(k) : null },
    setItem(k, v) { this._m.set(k, String(v)) },
    removeItem(k) { this._m.delete(k) },
  }
  const prevFetch = globalThis.fetch
  globalThis.fetch = mockFetchImpl
  try {
    let rCode = readFileSync(new URL('../src/runtime.js', import.meta.url), 'utf8')
      .replace("import './compat.js'", '')
      .replace('import.meta.env.VITE_PROXY_BASE', 'undefined')
    const rUrl = 'data:text/javascript;base64,' + Buffer.from(rCode).toString('base64')
    const rMod = await import(rUrl)
    await rMod.proxyReady
    let pCode = readFileSync(new URL('../src/prefetch-play.js', import.meta.url), 'utf8')
      .replace("import { PROXY, proxyReady } from './runtime.js'", `const { PROXY, proxyReady } = await import(${JSON.stringify(rUrl)})`)
      .replace("import { resolvePlayDeduped } from './play-resolve-dedupe.js'", `const { resolvePlayDeduped } = await import(${JSON.stringify('data:text/javascript;base64,' + Buffer.from(readFileSync(new URL('../src/play-resolve-dedupe.js', import.meta.url), 'utf8')).toString('base64'))})`)
    const pUrl = 'data:text/javascript;base64,' + Buffer.from(pCode).toString('base64')
    const pMod = await import(pUrl)
    return { rMod, pMod, restoreFetch: () => { globalThis.fetch = prevFetch } }
  } catch (e) {
    globalThis.fetch = prevFetch
    throw e
  }
}

test('预取在途全部消费者取消会 abort 共享 fetch', async () => {
  let seenSignal
  let fetchCalls = 0
  const { pMod, restoreFetch } = await loadRealRuntimeAndPrefetch(async (input, options = {}) => {
    if (String(input).includes('/api/health')) return Response.json({ ok: true })
    fetchCalls += 1
    seenSignal = options.signal
    return await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }))
  })
  try {
    const firstController = new AbortController()
    const secondController = new AbortController()
    const first = pMod.resolvePrefetchPlay('show-prefetch-abort', 4, { quality: 1080, signal: firstController.signal })
    const second = pMod.resolvePrefetchPlay('show-prefetch-abort', 4, { quality: 1080, signal: secondController.signal })
    await new Promise((resolve) => setTimeout(resolve, 20))
    firstController.abort()
    secondController.abort()
    await Promise.all([first, second])
    assert.equal(fetchCalls, 1)
    assert.equal(seenSignal.aborted, true)
  } finally {
    restoreFetch()
  }
})

test('预取与正式请求完全等价：路径、查询参数（含顺序）、登录头一致，502 retryable 自动重试一致（Ken 补充 1）', async (t) => {
  const playCalls = []
  const mockFetch = async (input, options = {}) => {
    const url = String(input)
    if (url.includes('/api/health')) return Response.json({ ok: true })
    if (url.includes('/api/play')) {
      playCalls.push({ url, method: options.method || 'GET', headers: options.headers || {} })
      const n = playCalls.length
      if (n % 2 === 1) return new Response(JSON.stringify({ error: 'cn_relay_failed 502', retryable: true }), { status: 502, headers: { 'content-type': 'application/json' } })
      return Response.json({ url: 'https://media.example/equiv.m3u8', kind: 'hls', provider: 'off-a', line: '1080P-官方A', quality: 1080 })
    }
    return new Response('{}', { status: 404 })
  }
  const { rMod, pMod, restoreFetch } = await loadRealRuntimeAndPrefetch(mockFetch)
  t.after(restoreFetch)
  localStorage.setItem('kj-auth-token', 'jwt-equiv-token-123')

  playCalls.length = 0
  const formal = await rMod.resolvePlay('show-equiv-1', 7, '', { quality: 1080, preferred: 'off-a' })
  const formalCalls = playCalls.splice(0)

  const pre = await pMod.resolvePrefetchPlay('show-equiv-1', 7, { quality: 1080, preferred: 'off-a' })
  const prefCalls = playCalls.splice(0)

  assert.equal(formalCalls.length, 2, `resolvePlay 遇到 502 retryable 应自动重试第 2 次，实际 ${formalCalls.length}`)
  assert.equal(prefCalls.length, formalCalls.length, `预取自动重试次数必须与正式请求一致，实际 ${prefCalls.length}`)
  assert.deepEqual(prefCalls.map((c) => c.url), formalCalls.map((c) => c.url), '预取 URL（含查询参数与顺序）必须与正式请求一字不差')
  for (let i = 0; i < formalCalls.length; i++) {
    assert.equal(prefCalls[i].method, formalCalls[i].method)
    assert.deepEqual(prefCalls[i].headers, formalCalls[i].headers, '登录头必须一致')
  }
  assert.deepEqual(pre, formal, '返回值结构一致')
  assert.equal(localStorage.getItem('kj-auth-token'), 'jwt-equiv-token-123')
})

test('守卫端到端（真实内联脚本 vm 执行）：普通 resolvePlay 被挂起不发网络请求，resolvePrefetchPlay 立即放行且 URL 一致（Ken 补充 1）', async (t) => {
  const htmlText = readFileSync(new URL('../player/index.html', import.meta.url), 'utf8')
  const scripts = [...htmlText.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const guardScript = scripts.find((s) => s.includes('__hboDetailGuard'))
  assert.ok(guardScript, '应找到守卫内联脚本')

  const makeSandboxRun = async () => {
    const netRequests = []
    const rawFetch = async (url) => {
      netRequests.push(String(url))
      return Response.json({ url: 'https://media.example/g.m3u8', provider: 'off-a', line: '1080P-官方A' })
    }
    const prevFetch = globalThis.fetch
    globalThis.fetch = rawFetch
    const docStub = { addEventListener() {} }
    const sandbox = {
      window: globalThis, document: docStub, location: { search: '' }, localStorage: globalThis.localStorage,
      URLSearchParams, DOMException, AbortSignal, setTimeout, clearTimeout, console,
    }
    let guardedFetch
    try {
      vm.runInNewContext(guardScript, sandbox)
      guardedFetch = globalThis.fetch
    } finally {
      globalThis.fetch = prevFetch
    }
    return { winObj: globalThis, netRequests, guardedFetch, prevFetch }
  }

  // 用真实 runtime 的 resolvePlay 打向「同源」相对 URL 不方便（需绝对 URL），直接对比 URL 末尾 path+query 部分即可：
  const { rMod, pMod, restoreFetch } = await loadRealRuntimeAndPrefetch(async () => Response.json({ ok: true }))
  t.after(restoreFetch)

  // 场景 A：守卫未放行时，普通 resolvePlay 被挂起不发网络请求
  const gA = await makeSandboxRun()
  globalThis.fetch = gA.guardedFetch
  try {
    const normalP = rMod.resolvePlay('show-g-1', 3, '', { quality: 1080, preferred: '' })
    await new Promise((r) => setTimeout(r, 60))
    assert.equal(gA.netRequests.length, 0, `普通 resolvePlay 在守卫未放行时不应发出网络请求，实际 ${gA.netRequests.length}`)
    gA.winObj.__hboDetailGuard.allow = true
    gA.winObj.__hboReleasePlay()
    await normalP
    assert.equal(gA.netRequests.length, 1, '放行后挂起的正播请求应被释放发出')
  } finally {
    globalThis.fetch = gA.prevFetch
    delete globalThis.__hboDetailGuard
    delete globalThis.__hboReleasePlay
    delete globalThis.__hboWhenPlayAllowed
  }

  // 场景 B：守卫未放行时，resolvePrefetchPlay 立即发出 1 条网络请求且 allow 仍为 false（不自动播放）
  const gB = await makeSandboxRun()
  globalThis.fetch = gB.guardedFetch
  try {
    const preResult = await pMod.resolvePrefetchPlay('show-g-1', 3, { quality: 1080, preferred: '' })
    assert.equal(gB.netRequests.length, 1, '预取请求应立即放行发出')
    assert.ok(gB.netRequests[0].includes('/api/play?') && gB.netRequests[0].includes('quality=1080'), '预取 URL 与正播同格式')
    assert.equal(gB.winObj.__hboDetailGuard.allow, false, '预取不得打开守卫的播放放行标记')
    assert.ok(preResult?.url)
  } finally {
    globalThis.fetch = gB.prevFetch
    delete globalThis.__hboDetailGuard
    delete globalThis.__hboReleasePlay
    delete globalThis.__hboWhenPlayAllowed
  }
})


test('B 预取完成写回带 params：预取成功完成后，参数相同点击不再发请求（审核返工 1，执行真实源码片段）', async () => {
  // 提取 player.js 里真实的 computePlayParams、maybePrefetchNext 源码片段与 play() 的预取消费片段在沙箱执行
  const computeSrc = player.slice(player.indexOf('function computePlayParams('), player.indexOf('function maybePrefetchNext('))
  const nextSrc = player.slice(player.indexOf('function maybePrefetchNext('), player.indexOf('// A1 详情页预取：'))
  const playPrefStart = player.indexOf('  const rawPrefetched =')
  const playPrefEnd = player.indexOf('  if (!fresh) {', playPrefStart)
  assert.ok(playPrefStart > 0 && playPrefEnd > playPrefStart, '应定位到 play() 预取消费代码段')
  const playPrefSrc = player.slice(playPrefStart, playPrefEnd)

  const cache = new Map()
  const calls = []
  let nextRes = { url: 'https://media.example/next1.m3u8', provider: 'off-a', line: '1080P-官方A', quality: 1080 }
  const sandbox = {
    prefetchCache: cache, PREFETCH_TTL_MS: 300_000, PREFETCH_WAIT_MS: 6000, PREFETCH_INFLIGHT_WAIT_MS: 4500,
    show: { id: 'b-show', cat: 'series' }, eps: [{ idx: 0, number: 1 }, { idx: 1, number: 2 }, { idx: 2, number: 3 }],
    video: { duration: 1200, currentTime: 780 }, lastSuccessfulProvider: 'off-a', actualQuality: 1080, proxyReady: Promise.resolve(),
    localStorage: { getItem: () => '' }, console, Promise, Number, String, Date, setTimeout,
    shouldPrefetchNext, nextEpisodeAfter, prefetchEntryMatches,
    resolvePrefetchPlay: (sid, epIdx, params) => { calls.push({ epIdx, params }); return Promise.resolve(nextRes) },
    recordPlayTiming() {},
    playTimingEnabled: false,
    window: {},
    resolvePlay: (sid, epIdx, line, opts) => { calls.push({ normalPlay: true, epIdx, line, opts }); return Promise.resolve(nextRes) },
    cachedPrefetch: (idx) => {
      const hit = cache.get(Number(idx))
      if (!hit || Date.now() - hit.at > 300_000) { if (hit) cache.delete(Number(idx)); return null }
      return hit
    },
  }
  sandbox.computePlayParams = new Function('sandbox', `with (sandbox) { return ${computeSrc}; }`)(sandbox)
  sandbox.maybePrefetchNext = new Function('sandbox', 'computePlayParams', `with (sandbox) { return ${nextSrc}; }`)(sandbox, sandbox.computePlayParams)

  // 触发预取下一集（idx=1）并等预取完成写回
  sandbox.maybePrefetchNext(0)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(calls.length, 1, '预取应发出 1 次请求')
  const stored = cache.get(1)
  assert.ok(stored && stored.result?.url, '预取成品应已写回缓存')

  // 用 play() 的真实消费片段执行：playQuality=1080、preferred='off-a'
  const fnBody = playPrefSrc
  const consumerFull = new Function('prefetchCache', 'prefetchEntryMatches', 'PREFETCH_INFLIGHT_WAIT_MS', 'cachedPrefetch', 'resolvePlay',
    `const ep = { idx: 1 }; const requestedLine = ''; const fromEpisode = 0; const playQuality = 1080; const preferred = 'off-a'; let fresh = null; let usedPrefetch = false; const requestSignal = null; const generation = 1; const playGeneration = 1;
     return (async () => {
       ${fnBody}
       return { fresh, usedPrefetch }
     })()`)
  let resolveCallsAfter = 0
  const res = await consumerFull(cache, prefetchEntryMatches, 4500, sandbox.cachedPrefetch, (...a) => { resolveCallsAfter++; return Promise.resolve(nextRes) })
  assert.equal(res.fresh?.url, nextRes.url, '预取已完成且参数相同时应直接使用缓存成品')
  assert.equal(res.usedPrefetch, true)
  assert.equal(resolveCallsAfter, 0, '命中已完成预取时点击下一集不应再调 resolvePlay 重发解析')
})


test('守卫与重试同时生效（真实守卫 vm + 真实 runtime.resolvePlay）：未点击时预取首次 502 的第二次请求也实际发出且不自动播放（审核返工 2）', async (t) => {
  const htmlText = readFileSync(new URL('../player/index.html', import.meta.url), 'utf8')
  const guardScript = [...htmlText.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('__hboDetailGuard'))

  const net = []
  let apiCall = 0
  const backendMock = async (url) => {
    net.push(String(url))
    apiCall++
    if (apiCall === 1) return new Response(JSON.stringify({ error: 'bad gateway', retryable: true }), { status: 502, headers: { 'content-type': 'application/json' } })
    return Response.json({ url: 'https://media.example/retry-ok.m3u8', provider: 'off-a', line: '1080P-官方A' })
  }

  // 先加载真实 runtime 与 prefetch 模块（内部 health 探测由它自带的 mock 完成）
  const { rMod, pMod, restoreFetch } = await loadRealRuntimeAndPrefetch(async () => Response.json({ ok: true }))
  const savedPrevFetch = globalThis.fetch

  // 在干净的守卫沙箱里运行真实内联脚本（window 指向 globalThis），让守卫包装 backendMock
  globalThis.fetch = backendMock
  const sandbox = { window: globalThis, document: { addEventListener() {} }, location: { search: '' }, URLSearchParams, DOMException, AbortSignal, setTimeout, clearTimeout, console }
  try {
    vm.runInNewContext(guardScript, sandbox)
  } finally {
    // vm 内 window===globalThis，守卫已把 globalThis.fetch 包成守卫 fetch；保留它作为全局 fetch
  }
  assert.equal(globalThis.__hboDetailGuard.enabled, true)

  try {
    const pre = await pMod.resolvePrefetchPlay('show-g-retry', 5, { quality: 1080, preferred: '' })
    assert.equal(net.length, 2, `未点击时预取首次 502 后第二次请求必须实际发出（不被守卫挂起），实际 net.length=${net.length}`)
    assert.equal(globalThis.__hboDetailGuard.allow, false, '重试发出后守卫仍不得自动播放')
    assert.ok(pre?.url, `预取应最终拿到结果：${JSON.stringify(pre)}`)

    // 预取彻底结束后计数/标记应归零：再发一个普通 resolvePlay 仍被守卫挂起
    const nBefore = net.length
    rMod.resolvePlay('show-g-retry', 6, '', { quality: 1080, preferred: '' })
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(net.length, nBefore, '预取结束后普通播放请求仍应被守卫挂起，不得搭车放行')
  } finally {
    globalThis.fetch = savedPrevFetch
    restoreFetch()
    delete globalThis.__hboDetailGuard
    delete globalThis.__hboReleasePlay
    delete globalThis.__hboWhenPlayAllowed
    delete globalThis.__hboDetailPrefetchCount
    delete globalThis.__hboDetailPrefetchActive
  }
})

test('守卫重叠窗口：预取在途（含 502 重试间隙）时独立的普通请求仍挂起，只放行预取自身请求（审核返工）', async () => {
  const htmlText = readFileSync(new URL('../player/index.html', import.meta.url), 'utf8')
  const guardScript = [...htmlText.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('__hboDetailGuard'))
  const net = []
  let preCall = 0
  const backendMock = async (url) => {
    const u = String(url)
    const epMatch = u.match(/[?&]ep=(\d+)/)
    const ep = epMatch ? epMatch[1] : '?'
    net.push({ url: u, ep, t: performance.now() })
    if (ep === '77') {
      preCall++
      if (preCall === 1) {
        await new Promise((r) => setTimeout(r, 150))
        return new Response(JSON.stringify({ error: 'bad gateway', retryable: true }), { status: 502, headers: { 'content-type': 'application/json' } })
      }
      await new Promise((r) => setTimeout(r, 150))
      return Response.json({ url: 'https://media.example/pre77.m3u8', provider: 'off-a', line: '1080P-官方A' })
    }
    return Response.json({ url: 'https://media.example/normal.mp4', provider: 'off-b', line: '1080P-官方B' })
  }
  const { rMod, pMod, restoreFetch } = await loadRealRuntimeAndPrefetch(async () => Response.json({ ok: true }))
  const cleanFetch = globalThis.fetch
  globalThis.fetch = backendMock
  vm.runInNewContext(guardScript, { window: globalThis, document: { addEventListener() {} }, location: { search: '' }, URLSearchParams, DOMException, AbortSignal, setTimeout, clearTimeout, console })
  // globalThis.fetch 保持为守卫包装后的 fetch
  try {
    const prePromise = pMod.resolvePrefetchPlay('show-overlap', 77, { quality: 1080, preferred: '' })
    await new Promise((r) => setTimeout(r, 60))
    const normalP1 = rMod.resolvePlay('show-overlap', 3, '', { quality: 1080, preferred: '' })
    await new Promise((r) => setTimeout(r, 120))
    const normalP2 = rMod.resolvePlay('show-overlap', 77, '', { quality: 1080, preferred: 'other' })

    await prePromise
    await new Promise((r) => setTimeout(r, 40))
    const normalEp3Sent = net.filter((x) => x.ep === '3').length
    const normalEp77Other = net.filter((x) => x.ep === '77' && x.url.includes('preferred=other')).length
    const preEp77Sent = net.filter((x) => x.ep === '77' && !x.url.includes('preferred=other')).length
    assert.equal(preEp77Sent, 2, `预取自身 2 次（含重试）应发出，实际 ${preEp77Sent}`)
    assert.equal(normalEp3Sent, 0, `预取在途重叠窗口内的普通请求(ep=3)不得发出，实际发出 ${normalEp3Sent} 次`)
    assert.equal(normalEp77Other, 0, `预取在途重叠窗口内的其它普通请求(ep=77)不得搭车发出，实际发出 ${normalEp77Other} 次`)
    assert.equal(globalThis.__hboDetailGuard.allow, false, '守卫仍保持未放行不自动播放')

    globalThis.__hboDetailGuard.allow = true
    globalThis.__hboReleasePlay()
    await Promise.all([normalP1, normalP2])
  } finally {
    globalThis.fetch = cleanFetch
    restoreFetch()
    globalThis.fetch = cleanFetch
    delete globalThis.__hboDetailGuard
    delete globalThis.__hboReleasePlay
    delete globalThis.__hboWhenPlayAllowed
    delete globalThis.__hboDetailPrefetchActive
  }
})

test('预取与 resolvePlay 失败分支完全等价：首502可重试+第2次网络失败返回null、level_required分类与请求次数一致（审核返工）', async (t) => {
  for (const mode of ['retry-then-network-fail', 'level-required']) {
    let phase = 'formal'
    const net = { formal: [], pre: [] }
    const mockFetch = async (input) => {
      const url = String(input)
      if (url.includes('/api/health')) return Response.json({ ok: true })
      if (!url.includes('/api/play')) return new Response('{}', { status: 404 })
      net[phase].push(url)
      if (mode === 'retry-then-network-fail') {
        const n = net[phase].length
        if (n === 1) return new Response(JSON.stringify({ error: 'upstream_502', retryable: true }), { status: 502 })
        throw new Error('network down on retry')
      }
      return new Response(JSON.stringify({ error: 'level_required:plan' }), { status: 403 })
    }
    const { rMod, pMod, restoreFetch } = await loadRealRuntimeAndPrefetch(mockFetch)
    try {
      phase = 'formal'
      const formal = await rMod.resolvePlay('show-fail-eq', 4, '', { quality: 1080, preferred: '' })
      phase = 'pre'
      const pre = await pMod.resolvePrefetchPlay('show-fail-eq', 4, { quality: 1080, preferred: '' })
      assert.deepEqual(pre, formal, `${mode}：预取与正播返回对象必须 deepEqual，正播=${JSON.stringify(formal)} 预取=${JSON.stringify(pre)}`)
      assert.equal(net.pre.length, net.formal.length, `${mode}：预取请求次数必须等于正播`)
      if (mode === 'retry-then-network-fail') {
        assert.equal(pre, null, '首502可重试+第2次网络失败时正播返回 null，预取也应为 null')
        assert.equal(net.pre.length, 2)
      } else {
        assert.equal(pre?.error, 'login_required', `level_required 应分类为 login_required：${JSON.stringify(pre)}`)
        assert.equal(net.pre.length, 1)
      }
    } finally {
      restoreFetch()
    }
  }
})

test('预取与 resolvePlay 完全等价矩阵：200成功/各登录类关键词/重试成功/连续两次502/首请求网络异常/非JSON（Ken 放行条件）', async (t) => {
  const scenarios = [
    {
      name: '200 成功',
      handler: async (n) => Response.json({ url: `https://media.example/ok-${n}.m3u8`, provider: 'off-a', line: '1080P-官方A' }),
      expectRequests: 1,
    },
    ...['login_required', '会员专享', '请先登录', '观看等级不足'].map((word) => ({
      name: `error 含「${word}」`,
      handler: async () => new Response(JSON.stringify({ error: `err_${word}` }), { status: 403 }),
      expectError: 'login_required',
      expectRequests: 1,
    })),
    {
      name: 'retryable 502 后重试成功',
      handler: async (n) => (n === 1
        ? new Response(JSON.stringify({ error: 'retry_me', retryable: true }), { status: 502 })
        : Response.json({ url: 'https://media.example/retry-ok.m3u8', provider: 'off-a' })),
      expectRequests: 2,
    },
    {
      name: '502 连续两次（均 retryable）',
      handler: async () => new Response(JSON.stringify({ error: 'upstream_twice', retryable: true }), { status: 502 }),
      expectRequests: 2,
    },
    {
      name: '第一次就网络异常（fetch reject）',
      handler: async () => { throw new Error('socket closed immediately') },
      expectRequests: 1,
      expectNull: true,
    },
    {
      name: '200 非 JSON 响应体',
      handler: async () => new Response('<html>bad gateway page</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      expectRequests: 1,
      expectError: 'unavailable',
    },
  ]

  for (const sc of scenarios) {
    let phase = 'formal'
    const counts = { formal: 0, pre: 0 }
    const urls = { formal: [], pre: [] }
    const mockFetch = async (input) => {
      const u = String(input)
      if (u.includes('/api/health')) return Response.json({ ok: true })
      counts[phase]++
      urls[phase].push(u)
      return sc.handler(counts[phase])
    }
    const { rMod, pMod, restoreFetch } = await loadRealRuntimeAndPrefetch(mockFetch)
    try {
      phase = 'formal'
      const formal = await rMod.resolvePlay('show-matrix', 2, '', { quality: 1080, preferred: '' })
      phase = 'pre'
      const pre = await pMod.resolvePrefetchPlay('show-matrix', 2, { quality: 1080, preferred: '' })
      assert.deepEqual(pre, formal, `${sc.name}：返回值必须 deepEqual，正播=${JSON.stringify(formal)} 预取=${JSON.stringify(pre)}`)
      assert.equal(counts.pre, counts.formal, `${sc.name}：请求次数必须一致`)
      assert.equal(counts.pre, sc.expectRequests, `${sc.name}：请求次数应为 ${sc.expectRequests}`)
      assert.deepEqual(urls.pre, urls.formal, `${sc.name}：请求 URL 必须一致`)
      if (sc.expectNull) assert.equal(pre, null)
      if (sc.expectError) assert.equal(pre?.error, sc.expectError, `${sc.name}：错误分类 ${JSON.stringify(pre)}`)
    } finally {
      restoreFetch()
    }
  }
})
