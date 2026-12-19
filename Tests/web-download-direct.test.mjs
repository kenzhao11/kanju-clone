import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

// 网页下载直连片源（Ken 规矩）：浏览器直接拉 /api/play 返回的片源地址，
// 不经 kanju-api /api/download 转发下载视频流量；端点下线回 410；
// MP4 跨域拉不到时用浏览器原生下载，HLS 拉不到时明确提示并自动换线路。
// 批量规矩不变：同时最多 3 集、分片总并发不超过 8。

const workerSrc = readFileSync(new URL('../worker/api/src/index.js', import.meta.url), 'utf8')
const downloadSrc = readFileSync(new URL('../src/episode-download.js', import.meta.url), 'utf8')
const playerSrc = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')

function memorySinkFactory(sinks) {
  return async (name) => {
    const chunks = []
    const sink = {
      name,
      chunks,
      write: async (c) => { chunks.push(new Uint8Array(c)) },
      finish: async () => ({ name }),
      abort: async () => {},
    }
    sinks.push(sink)
    return sink
  }
}

const corsError = () => new TypeError('Failed to fetch')

test('MP4 下载只直连片源地址，绝不请求 /api/download（即使还传着旧参数）', async () => {
  const mod = await import('../src/episode-download.js')
  const requested = []
  const sinks = []
  const fetchFn = async (url) => {
    requested.push(String(url))
    return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-length': '4' } })
  }
  const result = await mod.downloadEpisode(
    { url: 'https://cdn.example/show/ep1.mp4', kind: 'file', label: '线路A', downloadToken: 'tok' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser', fetchFn,
      proxyBase: 'https://api.example', downloadToken: 'tok',
      sinkFactory: memorySinkFactory(sinks),
    },
  )
  assert.equal(result.size, 4)
  assert.deepEqual(requested, ['https://cdn.example/show/ep1.mp4'])
  assert.ok(!requested.some((u) => u.includes('/api/download')))
})

test('MP4 片源不允许跨域时改用浏览器原生下载直链，不走转发', async () => {
  const mod = await import('../src/episode-download.js')
  const requested = []
  const nativeCalls = []
  const fetchFn = async (url) => {
    requested.push(String(url))
    throw corsError()
  }
  const result = await mod.downloadEpisode(
    { url: 'https://cdn.example/show/ep1.mp4', kind: 'file', label: '线路A', downloadToken: 'tok' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser', fetchFn,
      proxyBase: 'https://api.example', downloadToken: 'tok',
      nativeDownload: async (url, fileName) => { nativeCalls.push([url, fileName]) },
      sinkFactory: memorySinkFactory([]),
    },
  )
  assert.equal(nativeCalls.length, 1)
  assert.equal(nativeCalls[0][0], 'https://cdn.example/show/ep1.mp4')
  assert.match(nativeCalls[0][1], /某剧.*第1集.*\.mp4/)
  assert.equal(result.nativeDownload, true)
  assert.ok(!requested.some((u) => u.includes('/api/download')))
})

test('HLS 片源不允许跨域时报明确提示错误码，且不请求 /api/download', async () => {
  const mod = await import('../src/episode-download.js')
  const requested = []
  const fetchFn = async (url) => {
    requested.push(String(url))
    throw corsError()
  }
  await assert.rejects(
    mod.downloadEpisode(
      { url: 'https://cdn.example/show/ep1.m3u8', kind: 'hls', label: '线路A', downloadToken: 'tok' },
      {
        title: '某剧', episodeLabel: '第1集', host: 'browser', fetchFn,
        proxyBase: 'https://api.example', downloadToken: 'tok',
        sinkFactory: memorySinkFactory([]),
      },
    ),
    (error) => {
      assert.equal(error.code, 'direct-download-unsupported')
      assert.equal(error.message, '这条线路不支持网页下载，请换线路或用 App 下载')
      return true
    },
  )
  assert.ok(requested.length > 0)
  assert.ok(!requested.some((u) => u.includes('/api/download')))
})

test('HLS 跨域失败后自动换下一条线路下载', async () => {
  const mod = await import('../src/episode-download.js')
  const requested = []
  const statuses = []
  const fetchFn = async (url) => {
    const u = String(url)
    requested.push(u)
    if (u.includes('bad.example')) throw corsError()
    return new Response(new Uint8Array([9, 8, 7]), { status: 200, headers: { 'content-length': '3' } })
  }
  const result = await mod.downloadEpisode(
    { url: 'https://bad.example/show/ep1.m3u8', kind: 'hls', label: '线路A', downloadToken: 'tok' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser', fetchFn,
      proxyBase: 'https://api.example', downloadToken: 'tok',
      sinkFactory: memorySinkFactory([]),
      onStatus: (t) => statuses.push(t),
      nextSource: async () => ({ url: 'https://cdn.example/show/ep1.mp4', kind: 'file', label: '线路B' }),
    },
  )
  assert.equal(result.sourceLabel, '线路B')
  assert.equal(result.size, 3)
  assert.equal(result.attempts[0].code, 'direct-download-unsupported')
  assert.ok(statuses.some((t) => t.includes('线路B')))
  assert.ok(!requested.some((u) => u.includes('/api/download')))
})

test('kanju-api /api/download 已下线回 410 中文说明且不触碰上游', async () => {
  const worker = (await import('../worker/api/src/index.js')).default
  let upstreamCalled = false
  const prevFetch = globalThis.fetch
  globalThis.fetch = async () => { upstreamCalled = true; throw new Error('不应请求上游') }
  try {
    const res = await worker.fetch(
      new Request('https://api.example/api/download?token=nope&mode=file'),
      { KJ_SECRET: 's' },
      { waitUntil: () => {} },
    )
    assert.equal(res.status, 410)
    const body = await res.text()
    assert.match(body, /网页下载|直接|App/)
    assert.equal(upstreamCalled, false)
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('前端与 Worker 不再签发/使用 download grant 与转发地址', () => {
  assert.doesNotMatch(downloadSrc, /api\/download/)
  assert.doesNotMatch(downloadSrc, /buildDownloadProxyUrl|downloadToken/)
  assert.doesNotMatch(playerSrc, /downloadToken/)
  assert.doesNotMatch(workerSrc, /downloadToken|issueDownloadGrant/)
})

test('批量规矩不变：同时最多 3 集、分片总并发闸默认 8', async () => {
  const mod = await import('../src/episode-download.js')
  assert.equal(mod.createSegmentLimiter().max, 8)
  const queue = new mod.EpisodeDownloadQueue({ downloadOne: async () => {} })
  queue.setConcurrency(99)
  assert.equal(queue.concurrency, 3)
})
