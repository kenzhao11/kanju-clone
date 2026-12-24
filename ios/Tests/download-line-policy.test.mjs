import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rankDownloadLines, nextDownloadLine, iosDownloadMessage } from '../../src/download-line-policy.js'

const fixture = JSON.parse(readFileSync(new URL('./Fixtures/download-line-policy-cases.json', import.meta.url), 'utf8'))

test('下载线路统一按官方1080P、其他1080P、官方其他画质、剩余线路排序', () => {
  assert.deepEqual(rankDownloadLines(fixture.cases).map((line) => line.provider), fixture.orderedProviders)
})

test('同一优先级保持接口返回原顺序', () => {
  const lines = [
    { label: '1080P-官方B', provider: 'b', quality: 1080 },
    { label: '1080P-官方A', provider: 'a', quality: 1080 },
    { label: '1080P-官方C', provider: 'c', quality: 1080 },
  ]
  assert.deepEqual(rankDownloadLines(lines).map((line) => line.provider), ['b', 'a', 'c'])
})

test('只有官方1080P全部失败后才按其他1080P、官方其他画质、剩余线路降级', () => {
  const failed = new Set(['official-r', 'official-s'])
  const order = []
  while (true) {
    const next = nextDownloadLine(fixture.cases, { failed })
    if (!next) break
    order.push(next.provider)
    failed.add(next.provider)
  }
  assert.deepEqual(order, fixture.degradeAfterOfficial1080Failures)
})

test('线路名同时含官方和1080才算官方1080，不依赖 provider 名称', () => {
  const lines = [
    { label: '1080P-来源官方', provider: 'x', quality: 1080 },
    { label: '1080P', provider: 'official', quality: 1080 },
    { label: '官方4K', provider: 'official-4k', quality: 2160 },
  ]
  assert.deepEqual(rankDownloadLines(lines).map((line) => line.provider), ['x', 'official', 'official-4k'])
})

test('所有线路失败时返回 null，不伪造可下载线路', () => {
  assert.equal(nextDownloadLine(fixture.cases, { failed: new Set(fixture.cases.map((line) => line.provider)) }), null)
})

test('换线重下时不把上一条线路的分片拼进成品，并记录实际线路名', async () => {
  const { downloadEpisode } = await import('../../src/episode-download.js')
  const written = []
  let committed = []
  const first = '#EXTM3U\n#EXTINF:4,\na0.ts\n#EXTINF:4,\na1.ts\n#EXT-X-ENDLIST\n'
  const second = '#EXTM3U\n#EXTINF:4,\nb0.ts\n#EXT-X-ENDLIST\n'
  let aborted = 0
  const result = await downloadEpisode(
    { url: 'https://a.example/index.m3u8', label: '1080P-官方R', lineKey: 'official|1080P-官方R' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.includes('a.example/index.m3u8')) return new Response(first)
        if (url.endsWith('a0.ts')) return new Response(new Uint8Array([1]))
        if (url.endsWith('a1.ts')) return new Response('gone', { status: 404 })
        if (url.includes('b.example/index.m3u8')) return new Response(second)
        if (url.endsWith('b0.ts')) return new Response(new Uint8Array([2, 3]))
        return new Response('nf', { status: 404 })
      },
      nextSource: async () => ({ url: 'https://b.example/index.m3u8', label: '1080P-官方S', lineKey: 'official|1080P-官方S' }),
      transmuxFactory: null,
      concurrency: 1,
      sinkFactory: async (name) => ({
        name,
        write: async (chunk) => written.push(...chunk),
        finish: async () => { committed = [...written] },
        abort: async () => { aborted++; written.length = 0 },
      }),
    },
  )
  assert.equal(result.sourceLabel, '1080P-官方S')
  assert.equal(aborted, 1)
  assert.deepEqual(committed, [2, 3])
  assert.deepEqual(result.attempts.map((item) => item.label), ['1080P-官方R'])
})

test('所有线路都失败时列出试过的线路和各自原因', async () => {
  const { downloadEpisode } = await import('../../src/episode-download.js')
  let call = 0
  await assert.rejects(
    downloadEpisode(
      { url: 'https://a.example/ep.mp4', label: '1080P-官方R' },
      {
        title: '某剧', episodeLabel: '第1集', host: 'browser',
        fetchFn: async () => new Response('nf', { status: call++ === 0 ? 403 : 404 }),
        nextSource: async () => call === 1 ? { url: 'https://b.example/ep.mp4', label: '1080P-普通' } : null,
        sinkFactory: async (name) => ({ name, write: async () => {}, finish: async () => {}, abort: async () => {} }),
      },
    ),
    (error) => {
      assert.equal(error.code, 'all-lines-failed')
      assert.match(error.message, /本集暂无可下载线路/)
      assert.match(error.message, /1080P-官方R.*403/)
      assert.match(error.message, /1080P-普通.*404/)
      return true
    },
  )
})

test('iOS 播放页单集下载消息带上剧集标识和当前线路，原生入口可据此统一重选线路', () => {
  const message = iosDownloadMessage({
    url: 'https://cdn.example/ep2.mp4',
    name: '某剧 第2集.mp4',
    showId: 'show-1',
    epKey: 0,
    epLabel: '第2集',
    title: '某剧',
    line: 'official|1080P-官方R',
    lineLabel: '1080P-官方R',
  })
  assert.deepEqual(message, {
    action: 'download',
    url: 'https://cdn.example/ep2.mp4',
    name: '某剧 第2集.mp4',
    showId: 'show-1',
    epKey: '0',
    epLabel: '第2集',
    title: '某剧',
    line: 'official|1080P-官方R',
    lineLabel: '1080P-官方R',
  })
})
