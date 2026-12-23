import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

// REG-044：网页播放页「下载」必须是真下载——下当前这一集、真实源地址、
// APP 内仍走原生、浏览器内不再跳 /download/。

const playerSrc = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
const ctrlSrc = readFileSync(new URL('../src/player-ctrl.js', import.meta.url), 'utf8')

test('播放页下载按钮不再跳转到 /download/ 页面', () => {
  const dlBlock = playerSrc.slice(playerSrc.indexOf("key === 'dl'"), playerSrc.indexOf("key === 'dl'") + 900)
  assert.ok(dlBlock.length > 0)
  assert.doesNotMatch(dlBlock, /window\.location\.href\s*=\s*u\(['"]\/download\/['"]\)/)
  assert.match(dlBlock, /openEpisodeDownloadPanel|startWebEpisodeDownload|downloadEpisode|episode-download/)
})

test('mediaUrl 取真实解析源地址，不用 video.currentSrc 的 blob 地址', () => {
  assert.match(playerSrc, /currentSource/)
  const fn = playerSrc.slice(playerSrc.indexOf('function mediaUrl()'), playerSrc.indexOf('function mediaUrl()') + 500)
  assert.doesNotMatch(fn, /video\.currentSrc/)
  assert.match(fn, /currentSource/)
})

test('传给 iOS 桥的仍是真实源地址', () => {
  assert.match(playerSrc, /iosPlayer[\s\S]{0,300}url:\s*mediaUrl\(\)/)
})

test('安卓 App 内点下载不走网页下载、不报错（交给 App 下载面板）', async () => {
  const mod = await import('../src/episode-download.js')
  const dlBlock = playerSrc.slice(playerSrc.indexOf("key === 'dl'"), playerSrc.indexOf("key === 'dl'") + 900)
  assert.match(dlBlock, /android/)
  let fetched = false
  const result = await mod.downloadEpisode(
    { url: 'https://media.example/ep1.mp4' },
    {
      host: 'android-app',
      title: '某剧', episodeLabel: '第1集',
      fetchFn: async () => { fetched = true; throw new Error('不应在安卓 App 里走网页下载') },
      sinkFactory: async () => { throw new Error('不应在安卓 App 里建网页 sink') },
    },
  )
  assert.equal(fetched, false)
  assert.equal(result.delegated, 'android-app')
})

test('iOS App 内点下载交给原生，不走网页下载', async () => {
  const mod = await import('../src/episode-download.js')
  const result = await mod.downloadEpisode(
    { url: 'https://media.example/ep1.m3u8?x=1' },
    { host: 'ios-app', title: '某剧', episodeLabel: '第1集', fetchFn: async () => { throw new Error('不应走网页下载') } },
  )
  assert.equal(result.delegated, 'ios-app')
})

test('host 识别：注入标记优先，普通安卓 Chrome 不算 App', async () => {
  const mod = await import('../src/episode-download.js')
  assert.equal(mod.detectDownloadHost({ win: { webkit: { messageHandlers: { iosPlayer: {} } } }, userAgent: '' }), 'ios-app')
  assert.equal(mod.detectDownloadHost({ win: { __zhuijuAndroidHost: true }, userAgent: '' }), 'android-app')
  assert.equal(mod.detectDownloadHost({ win: { __zhuijuAndroidNativeActions: { downloadBatch: true } }, userAgent: '' }), 'android-app')
  assert.equal(mod.detectDownloadHost({ win: {}, userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36 wv' }), 'android-app')
  assert.equal(mod.detectDownloadHost({ win: {}, userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36' }), 'browser')
  assert.equal(mod.detectDownloadHost({ win: {}, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36' }), 'browser')
})

test('文件名统一且去掉非法字符', async () => {
  const mod = await import('../src/episode-download.js')
  assert.equal(
    mod.episodeDownloadName({ title: '百日/谎言:第二季?', episodeLabel: '第3集' }),
    '阿噗影视_百日谎言第二季_第3集.mp4',
  )
  assert.equal(
    mod.episodeDownloadName({ title: '  凡人修仙传  ', episodeNumber: 7, ext: '.ts' }),
    '阿噗影视_凡人修仙传_第7集.ts',
  )
})

test('master 选最高画质并解析相对地址', async () => {
  const mod = await import('../src/episode-download.js')
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720',
    '720/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
    '1080/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=854x480',
    '480.m3u8',
  ].join('\n')
  const parsed = mod.parseHlsPlaylist(master, 'https://media.example/show/master.m3u8')
  assert.equal(parsed.type, 'master')
  assert.equal(mod.pickHighestVariant(parsed.variants).url, 'https://media.example/show/1080/index.m3u8')
})

test('AES-128 解密向量正确，SAMPLE-AES 判为不支持', async () => {
  const mod = await import('../src/episode-download.js')
  const key = Uint8Array.from({ length: 16 }, (_, i) => i)
  const iv = '000102030405060708090a0b0c0d0e0f'
  const plain = new TextEncoder().encode('hello-segment-padded!')
  const encKey = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt'])
  const ivBytes = Uint8Array.from(iv.match(/../g), (h) => parseInt(h, 16))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, encKey, plain))
  const out = await mod.decryptAes128Segment(cipher, key, iv)
  assert.deepEqual([...out], [...plain])

  const media = '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key.bin"\n#EXTINF:4,\n1.ts\n'
  const parsed = mod.parseHlsPlaylist(media, 'https://media.example/s/index.m3u8')
  assert.equal(parsed.unsupported, 'SAMPLE-AES')
})

test('MP4 线路流式下载不整段进内存，进度与文件名正确', async () => {
  const mod = await import('../src/episode-download.js')
  const chunks = [new Uint8Array(100), new Uint8Array(50)]
  const writes = []
  const progress = []
  let seenUrl = ''
  const result = await mod.downloadEpisode(
    { url: 'https://media.example/ep1.mp4?token=abc' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (url) => {
        seenUrl = String(url)
        return new Response(new Blob(chunks).stream(), { headers: { 'content-length': '150' } })
      },
      sinkFactory: async (name) => ({
        name,
        write: async (c) => writes.push(c.length),
        finish: async () => {},
      }),
      onProgress: (p) => progress.push(p.percent),
    },
  )
  assert.equal(seenUrl, 'https://media.example/ep1.mp4?token=abc')
  assert.equal(result.fileName, '阿噗影视_某剧_第1集.mp4')
  assert.equal(result.size, 150)
  assert.deepEqual(writes, [100, 50])
  assert.equal(progress.at(-1), 100)
})

test('HLS：master→最高画质→分片并发下载→AES 解密→转封装 MP4', async () => {
  const mod = await import('../src/episode-download.js')
  const key = Uint8Array.from({ length: 16 }, (_, i) => 255 - i)
  const encKey = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt'])
  const ivHex = '101112131415161718191a1b1c1d1e1f'
  const ivBytes = Uint8Array.from(ivHex.match(/../g), (h) => parseInt(h, 16))
  const plainSegs = [new TextEncoder().encode('SEGMENT-ONE-0123'), new TextEncoder().encode('SEGMENT-TWO-0456')]
  const cipherSegs = []
  for (const p of plainSegs) cipherSegs.push(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, encKey, p)))
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=9999,RESOLUTION=1920x1080\nhi.m3u8\n'
  const media = `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x${ivHex}\n#EXTINF:4,\ns0.ts\n#EXTINF:4,\ns1.ts\n#EXT-X-ENDLIST\n`
  const fetchFn = async (input) => {
    const url = String(input.url ?? input)
    if (url.endsWith('master.m3u8')) return new Response(master)
    if (url.endsWith('hi.m3u8')) return new Response(media)
    if (url.endsWith('key.bin')) return new Response(key)
    if (url.endsWith('s0.ts')) return new Response(cipherSegs[0])
    if (url.endsWith('s1.ts')) return new Response(cipherSegs[1])
    return new Response('nf', { status: 404 })
  }
  const written = []
  const result = await mod.downloadEpisode(
    { url: 'https://media.example/show/master.m3u8' },
    {
      title: '某剧', episodeLabel: '第2集', host: 'browser', fetchFn,
      transmuxFactory: () => ({
        push: (seg) => Uint8Array.from([...new TextEncoder().encode('MP4:'), ...seg]),
        flush: () => new Uint8Array(0),
      }),
      sinkFactory: async (name) => ({ name, write: async (c) => written.push(new TextDecoder().decode(c)), finish: async () => {} }),
    },
  )
  assert.equal(result.format, 'mp4')
  assert.equal(result.fileName, '阿噗影视_某剧_第2集.mp4')
  assert.match(written.join('|'), /MP4:SEGMENT-ONE/)
})

test('HLS 转封装失败退回 .ts', async () => {
  const mod = await import('../src/episode-download.js')
  const media = '#EXTM3U\n#EXTINF:4,\ns0.ts\n#EXT-X-ENDLIST\n'
  const written = []
  const result = await mod.downloadEpisode(
    { url: 'https://media.example/show/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.endsWith('index.m3u8')) return new Response(media)
        if (url.endsWith('s0.ts')) return new Response(new Uint8Array([1, 2, 3]))
        return new Response('nf', { status: 404 })
      },
      transmuxFactory: () => ({ push: () => { throw new Error('mux boom') }, flush: () => new Uint8Array(0) }),
      sinkFactory: async (name) => ({ name, write: async (c) => written.push(c.length), finish: async () => {} }),
    },
  )
  assert.equal(result.format, 'ts')
  assert.match(result.fileName, /\.ts$/)
  assert.deepEqual(written, [3])
})

test('加密下不了的线路自动试同集其他线路', async () => {
  const mod = await import('../src/episode-download.js')
  const statuses = []
  const media = '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"\n#EXTINF:4,\ns0.ts\n'
  const result = await mod.downloadEpisode(
    { url: 'https://a.example/index.m3u8', label: '1080P-官方Z' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.includes('a.example')) return new Response(media)
        if (url.endsWith('ep.mp4')) return new Response(new Blob([new Uint8Array(10)]).stream(), { headers: { 'content-length': '10' } })
        return new Response('nf', { status: 404 })
      },
      nextSource: async () => ({ url: 'https://b.example/ep.mp4', label: '720P-普通' }),
      sinkFactory: async (name) => ({ name, write: async () => {}, finish: async () => {} }),
      onStatus: (s) => statuses.push(s),
    },
  )
  assert.equal(result.sourceLabel, '720P-普通')
  assert.ok(statuses.some((s) => /换/.test(s) && /720P-普通/.test(s)), statuses.join('/'))
})

test('下载签名：过期与篡改被拒，文件模式只认原地址，分片模式只认同源同目录', async () => {
  const proxy = await import('../worker/api/src/download-proxy.js')
  const secret = 'test-secret'
  const url = 'https://media.example/show/ep1.mp4'
  const token = await proxy.issueDownloadGrant(secret, url, Date.now())
  assert.deepEqual((await proxy.verifyDownloadGrant(secret, token, Date.now()))?.url, url)
  assert.equal(await proxy.verifyDownloadGrant(secret, token, Date.now() + proxy.DOWNLOAD_GRANT_TTL_MS + 1), null)
  assert.equal(await proxy.verifyDownloadGrant(secret, `${token}x`, Date.now()), null)
  assert.equal(proxy.authorizeDownloadUrl(url, url, 'file'), url)
  assert.equal(proxy.authorizeDownloadUrl(url, 'https://media.example/show/ep2.mp4', 'file'), null)
  assert.equal(proxy.authorizeDownloadUrl(url, 'https://evil.example/show/ep1.mp4', 'file'), null)

  const hls = 'https://media.example/show/1080/index.m3u8'
  assert.equal(proxy.authorizeDownloadUrl(hls, 'https://media.example/show/1080/s0.ts', 'segment'), 'https://media.example/show/1080/s0.ts')
  assert.equal(proxy.authorizeDownloadUrl(hls, 'https://media.example/other/s0.ts', 'segment'), null)
  assert.equal(proxy.authorizeDownloadUrl(hls, 'https://evil.example/show/1080/s0.ts', 'segment'), null)
})

test('控制栏「下载本集」不再拒绝 m3u8、不整段读进内存、文件名统一', () => {
  assert.doesNotMatch(ctrlSrc, /HLS 分片线路没法整集下载/)
  assert.doesNotMatch(ctrlSrc, /new Blob\(chunks/)
  assert.doesNotMatch(ctrlSrc, /追剧AI/)
  assert.match(ctrlSrc, /episode-download|onDownload/)
})

test('转发接口已下线：/api/download 回 410 且不再请求上游（REG-045 直连片源）', async () => {
  const worker = (await import('../worker/api/src/index.js')).default
  let upstreamCalled = false
  const prevFetch = globalThis.fetch
  globalThis.fetch = async () => { upstreamCalled = true; throw new Error('不应请求上游') }
  try {
    for (const mode of ['file', 'segment']) {
      const res = await worker.fetch(
        new Request(`https://api.example/api/download?token=nope&mode=${mode}`),
        { KJ_SECRET: 's' },
        { waitUntil: () => {} },
      )
      assert.equal(res.status, 410)
      assert.match(await res.text(), /网页下载不再经服务器转发/)
    }
    assert.equal(upstreamCalled, false)
  } finally {
    globalThis.fetch = prevFetch
  }
})


// ---- 批量下载（REG-044 补充）：队列 / 并发 / 去重 / 过期重解析 / 目录写盘 ----

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('批量队列同时运行不超过上限，完成后自动补位', async () => {
  const mod = await import('../src/episode-download.js')
  const gates = new Map()
  let running = 0
  let maxRunning = 0
  const queue = new mod.EpisodeDownloadQueue({
    concurrency: 3,
    downloadOne: async (task) => {
      running++
      maxRunning = Math.max(maxRunning, running)
      const gate = deferred()
      gates.set(task.epIdx, gate)
      await gate.promise
      running--
      return { fileName: `ep${task.epIdx}.mp4`, size: 1 }
    },
  })
  queue.enqueue([0, 1, 2, 3, 4].map((i) => ({ key: `s-${i}`, epIdx: i, label: `第${i + 1}集` })))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(queue.snapshot().filter((t) => t.status === 'running').length, 3)
  assert.equal(queue.snapshot().filter((t) => t.status === 'queued').length, 2)
  gates.get(0).resolve()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(queue.snapshot().find((t) => t.epIdx === 0).status, 'done')
  assert.equal(queue.snapshot().filter((t) => t.status === 'running').length, 3)
  for (const gate of gates.values()) gate.resolve()
  await new Promise((r) => setTimeout(r, 20))
  for (const gate of gates.values()) gate.resolve()
  await queue.whenIdle()
  assert.equal(maxRunning, 3)
  assert.ok(queue.snapshot().every((t) => t.status === 'done'))
})

test('批量队列：去重、取消、全部取消、失败重试', async () => {
  const mod = await import('../src/episode-download.js')
  const queue = new mod.EpisodeDownloadQueue({
    concurrency: 2,
    downloadOne: async (task, { signal }) => {
      if (task.epIdx === 1) throw new Error('boom')
      await new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'aborted' })))
        setTimeout(resolve, 30)
      })
      return { fileName: 'x.mp4', size: 1 }
    },
  })
  const added = queue.enqueue([
    { key: 's-0', epIdx: 0, label: '第1集' },
    { key: 's-0', epIdx: 0, label: '第1集' },
    { key: 's-1', epIdx: 1, label: '第2集' },
    { key: 's-2', epIdx: 2, label: '第3集' },
  ])
  assert.equal(added.length, 3)
  assert.equal(queue.enqueue([{ key: 's-0', epIdx: 0, label: '第1集' }]).length, 0)
  const t2 = queue.snapshot().find((t) => t.epIdx === 2)
  queue.cancel(t2.id)
  await queue.whenIdle()
  const byEp = Object.fromEntries(queue.snapshot().map((t) => [t.epIdx, t.status]))
  assert.equal(byEp[1], 'failed')
  assert.equal(byEp[2], 'cancelled')
  queue.retry(queue.snapshot().find((t) => t.epIdx === 1).id)
  await queue.whenIdle()
  assert.equal(queue.snapshot().find((t) => t.epIdx === 1).status, 'failed')
  queue.cancelAll()
  assert.ok(queue.snapshot().every((t) => ['done', 'cancelled', 'failed'].includes(t.status)))
})

test('批量解析请求最多 2 并发、且轮到该集才解析（不一次解析全部）', async () => {
  const mod = await import('../src/episode-download.js')
  let resolving = 0
  let maxResolving = 0
  const resolvedEps = []
  const queue = new mod.EpisodeDownloadQueue({
    concurrency: 3,
    resolveSource: async (task) => {
      resolving++
      maxResolving = Math.max(maxResolving, resolving)
      resolvedEps.push(task.epIdx)
      await new Promise((r) => setTimeout(r, 15))
      resolving--
      return { url: `https://x.example/${task.epIdx}.mp4`, label: '720P' }
    },
    downloadOne: async (task, { source }) => {
      assert.equal(source.url, `https://x.example/${task.epIdx}.mp4`)
      await new Promise((r) => setTimeout(r, 5))
      return { fileName: 'x.mp4', size: 1 }
    },
  })
  queue.enqueue([0, 1, 2, 3, 4].map((i) => ({ key: `s-${i}`, epIdx: i, label: `第${i + 1}集` })))
  await new Promise((r) => setTimeout(r, 5))
  assert.ok(resolvedEps.length <= 2, `未轮到的集不应先解析：${resolvedEps}`)
  await queue.whenIdle()
  assert.ok(maxResolving <= 2)
  assert.equal(resolvedEps.length, 5)
})

test('分片总并发（跨全部任务）不超过 8', async () => {
  const mod = await import('../src/episode-download.js')
  const limiter = mod.createSegmentLimiter(8)
  let inflight = 0
  let maxInflight = 0
  const media = `#EXTM3U\n${Array.from({ length: 12 }, (_, i) => `#EXTINF:4,\ns${i}.ts`).join('\n')}\n#EXT-X-ENDLIST\n`
  const fetchFn = async (input) => {
    const url = String(input.url ?? input)
    if (url.endsWith('.m3u8')) return new Response(media)
    inflight++
    maxInflight = Math.max(maxInflight, inflight)
    await new Promise((r) => setTimeout(r, 8))
    inflight--
    return new Response(new Uint8Array([1]))
  }
  const sinkFactory = async () => ({ write: async () => {}, finish: async () => {} })
  await Promise.all([0, 1, 2].map((n) => mod.downloadEpisode(
    { url: `https://x.example/${n}/index.m3u8` },
    { title: '某剧', episodeLabel: `第${n + 1}集`, host: 'browser', fetchFn, sinkFactory, segmentLimiter: limiter, concurrency: 6, transmuxFactory: () => ({ push: (b) => b, flush: () => new Uint8Array(0) }) },
  )))
  assert.ok(maxInflight <= 8, `分片峰值并发 ${maxInflight} 超过 8`)
})

test('下到一半链接过期（403）重新解析同线路再续下', async () => {
  const mod = await import('../src/episode-download.js')
  let resolveCount = 0
  const playlist = (suffix) => `#EXTM3U\n#EXTINF:4,\ns0${suffix}.ts\n#EXT-X-ENDLIST\n`
  const written = []
  const result = await mod.downloadEpisode(
    { url: 'https://old.example/index.m3u8', label: '1080P-官方Z' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.includes('old.example/index.m3u8')) return new Response(playlist(''))
        if (url.includes('new.example/index.m3u8')) return new Response(playlist('-new'))
        if (url.endsWith('s0.ts')) return new Response('expired', { status: 403 })
        if (url.endsWith('s0-new.ts')) return new Response(new Uint8Array([9, 9]))
        return new Response('nf', { status: 404 })
      },
      reResolve: async () => { resolveCount++; return { url: 'https://new.example/index.m3u8', label: '1080P-OfficialZ' } },
      sinkFactory: async () => ({ write: async (c) => written.push(...c), finish: async () => {} }),
      transmuxFactory: null,
    },
  )
  assert.equal(resolveCount, 1)
  assert.equal(result.format, 'ts')
  assert.deepEqual(written, [9, 9])
})

test('批量目录写盘：选一次文件夹，每集在该目录建文件', async () => {
  const mod = await import('../src/episode-download.js')
  const files = new Map()
  const dirHandle = {
    async getFileHandle(name) {
      const parts = []
      files.set(name, parts)
      return {
        async createWritable() {
          return {
            async write(c) { parts.push(...new Uint8Array(c)) },
            async close() {},
          }
        },
      }
    },
  }
  const sinkFactory = mod.createDirectorySinkFactory(dirHandle)
  const sink = await sinkFactory('阿噗影视_某剧_第1集.mp4', 'video/mp4')
  await sink.write(new Uint8Array([1, 2]))
  await sink.write(new Uint8Array([3]))
  await sink.finish()
  assert.deepEqual(files.get('阿噗影视_某剧_第1集.mp4'), [1, 2, 3])
})

test('播放页批量面板：选集默认勾当前集、上限设置、beforeunload、目录选择（源码）', () => {
  assert.match(playerSrc, /开始下载/)
  assert.match(playerSrc, /beforeunload/)
  assert.match(playerSrc, /showDirectoryPicker/)
  assert.match(playerSrc, /EpisodeDownloadQueue|episode-download/)
  assert.match(playerSrc, /kj-web-dl-concurrency|下载并发|同时下载/)
})

test('BYTERANGE 分片带 Range 头拉取并按序拼接', async () => {
  const mod = await import('../src/episode-download.js')
  const media = [
    '#EXTM3U',
    '#EXTINF:7.68,',
    '#EXT-X-BYTERANGE:4@2',
    'https://p.example/a.png',
    '#EXTINF:5,',
    '#EXT-X-BYTERANGE:3@10',
    'https://p.example/a.png',
    '#EXT-X-ENDLIST',
  ].join('\n')
  const seenRanges = []
  const written = []
  const result = await mod.downloadEpisode(
    { url: 'https://p.example/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input, init) => {
        const url = String(input.url ?? input)
        if (url.endsWith('index.m3u8')) return new Response(media)
        seenRanges.push(init?.headers?.Range || init?.headers?.range || '')
        const range = seenRanges.at(-1)
        const [s, e] = range.replace('bytes=', '').split('-').map(Number)
        const full = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
        return new Response(full.slice(s, e + 1), { status: 206, headers: { 'content-range': `bytes ${s}-${e}/13`, 'content-length': String(e - s + 1) } })
      },
      transmuxFactory: null,
      sinkFactory: async () => ({ write: async (c) => written.push(...c), finish: async () => {} }),
    },
  )
  assert.equal(result.format, 'ts')
  assert.deepEqual(seenRanges, ['bytes=2-5', 'bytes=10-12'])
  assert.deepEqual(written, [2, 3, 4, 5, 10, 11, 12])
})

test('无转封装器时 TS 分片原样落盘（字节不丢）', async () => {
  const mod = await import('../src/episode-download.js')
  const { readFileSync: rf } = await import('node:fs')
  const ts = rf(new URL('./fixtures/avc-720.ts', import.meta.url))
  const media = '#EXTM3U\n#EXTINF:4,\ns0.ts\n#EXT-X-ENDLIST\n'
  const written = []
  const result = await mod.downloadEpisode(
    { url: 'https://x.example/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.endsWith('index.m3u8')) return new Response(media)
        return new Response(ts)
      },
      transmuxFactory: null,
      sinkFactory: async () => ({ write: async (c) => written.push(...new Uint8Array(c)), finish: async () => {} }),
    },
  )
  assert.equal(result.format, 'ts')
  assert.deepEqual(written, [...ts])
})

// ---- 审核开发二复审不通过项回归（REG-044 续）----

test('复审1: 批量目录选择申请 readwrite 写权限', async () => {
  const mod = await import('../src/episode-download.js')
  let seenOpts = null
  const fakeWin = { showDirectoryPicker: async (opts) => { seenOpts = opts; return { fake: 'dir' } } }
  const dir = await mod.pickDownloadDirectory(fakeWin)
  assert.deepEqual(dir, { fake: 'dir' })
  assert.deepEqual(seenOpts, { mode: 'readwrite' })
})

test('复审2: 失败/取消释放 sink 写入器（MP4 与目录 sink）', async () => {
  const mod = await import('../src/episode-download.js')
  const aborted = []
  const mkSink = (name) => ({
    name,
    write: async () => {},
    finish: async () => {},
    abort: async () => aborted.push(name),
  })
  await assert.rejects(mod.downloadEpisode(
    { url: 'https://x.example/ep.mp4' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async () => new Response('boom', { status: 500 }),
      sinkFactory: async (name) => mkSink(name),
    },
  ))
  assert.equal(aborted.length, 1, `失败尝试的 sink 应 abort：${aborted}`)

  // HLS 第二批分片失败：已打开的 sink 也必须 abort
  aborted.length = 0
  const media = '#EXTM3U\n#EXTINF:4,\ns0.ts\n#EXTINF:4,\ns1.ts\n#EXT-X-ENDLIST\n'
  let segCalls = 0
  await assert.rejects(mod.downloadEpisode(
    { url: 'https://x.example/show/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.endsWith('.m3u8')) return new Response(media)
        segCalls++
        return segCalls === 1 ? new Response(new Uint8Array([1])) : new Response('boom', { status: 500 })
      },
      transmuxFactory: null,
      concurrency: 1,
      sinkFactory: async (name) => mkSink(name),
    },
  ))
  assert.equal(aborted.length, 1)
})

test('复审3: 转发放行同目录 key.bin 与 BYTERANGE 的 a.png，仍拒异源/异目录', async () => {
  const proxy = await import('../worker/api/src/download-proxy.js')
  const hls = 'https://p.example/show/index.m3u8'
  assert.equal(proxy.authorizeDownloadUrl(hls, 'https://p.example/show/key.bin', 'segment'), 'https://p.example/show/key.bin')
  assert.equal(proxy.authorizeDownloadUrl(hls, 'https://p.example/show/a.png', 'segment'), 'https://p.example/show/a.png')
  assert.equal(proxy.authorizeDownloadUrl(hls, 'https://evil.example/show/key.bin', 'segment'), null)
  assert.equal(proxy.authorizeDownloadUrl(hls, 'https://p.example/other/key.bin', 'segment'), null)
})

test('复审4: fMP4 先拉 EXT-X-MAP 初始化段再拼分片，缺初始化段不报成功', async () => {
  const mod = await import('../src/episode-download.js')
  const media = [
    '#EXTM3U',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:4,',
    's0.m4s',
    '#EXTINF:4,',
    's1.m4s',
    '#EXT-X-ENDLIST',
  ].join('\n')
  const fetched = []
  const written = []
  const result = await mod.downloadEpisode(
    { url: 'https://x.example/show/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        fetched.push(url)
        if (url.endsWith('index.m3u8')) return new Response(media)
        if (url.endsWith('init.mp4')) return new Response(new Uint8Array([73, 78, 73, 84]))
        if (url.endsWith('s0.m4s')) return new Response(new Uint8Array([48]))
        if (url.endsWith('s1.m4s')) return new Response(new Uint8Array([49]))
        return new Response('nf', { status: 404 })
      },
      sinkFactory: async () => ({ write: async (c) => written.push(...c), finish: async () => {} }),
    },
  )
  assert.equal(result.format, 'mp4')
  assert.deepEqual(written, [73, 78, 73, 84, 48, 49])
  assert.ok(fetched.some((u) => u.endsWith('init.mp4')))

  await assert.rejects(mod.downloadEpisode(
    { url: 'https://x.example/show/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.endsWith('index.m3u8')) return new Response(media)
        if (url.endsWith('init.mp4')) return new Response('nf', { status: 404 })
        return new Response(new Uint8Array([48]))
      },
      sinkFactory: async () => ({ write: async () => {}, finish: async () => {} }),
    },
  ))
})

test('复审5: BYTERANGE 上游忽略 Range 回 200 整文件时拒绝拼接', async () => {
  const mod = await import('../src/episode-download.js')
  const media = '#EXTM3U\n#EXTINF:4,\n#EXT-X-BYTERANGE:3@2\nhttps://p.example/a.png\n#EXT-X-ENDLIST\n'
  const written = []
  await assert.rejects(mod.downloadEpisode(
    { url: 'https://p.example/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.endsWith('index.m3u8')) return new Response(media)
        // 忽略 Range：200 + 整文件 6 字节（期望只拿 [2,3,4]）
        return new Response(new Uint8Array([0, 1, 2, 3, 4, 5]), { status: 200 })
      },
      transmuxFactory: null,
      sinkFactory: async () => ({ write: async (c) => written.push(...c), finish: async () => {} }),
    },
  ), /Range|长度|Content-Range/)
  assert.deepEqual(written, [])
})

test('复审6: 过期重解析过全页并发闸（最多 2 个在飞）', async () => {
  const mod = await import('../src/episode-download.js')
  const resolveLimiter = mod.createResolveLimiter(2)
  let inflight = 0
  let maxInflight = 0
  const playlist = (suffix) => `#EXTM3U\n#EXTINF:4,\ns0${suffix}.ts\n#EXTINF:4,\ns1${suffix}.ts\n#EXT-X-ENDLIST\n`
  const fetchFn = async (input) => {
    const url = String(input.url ?? input)
    if (url.includes('/old/index.m3u8')) return new Response(playlist(''))
    if (url.includes('/new/index.m3u8')) return new Response(playlist('-new'))
    if (url.endsWith('s0.ts') || url.endsWith('s1.ts')) return new Response('expired', { status: 403 })
    if (url.endsWith('-new.ts')) return new Response(new Uint8Array([7]))
    return new Response('nf', { status: 404 })
  }
  const runs = [0, 1, 2].map((n) => mod.downloadEpisode(
    { url: 'https://x.example/old/index.m3u8', label: `L${n}` },
    {
      title: '某剧', episodeLabel: `第${n + 1}集`, host: 'browser', fetchFn,
      resolveLimiter,
      reResolve: async () => {
        inflight++
        maxInflight = Math.max(maxInflight, inflight)
        await new Promise((r) => setTimeout(r, 25))
        inflight--
        return { url: 'https://x.example/new/index.m3u8', label: `L${n}` }
      },
      transmuxFactory: null,
      sinkFactory: async () => ({ write: async () => {}, finish: async () => {} }),
    },
  ))
  await Promise.all(runs)
  assert.ok(maxInflight <= 2, `重解析峰值并发 ${maxInflight} 超过 2`)
})

test('复审7: 批量 2 集在同一目录完整落盘（队列+目录 sink 集成）', async () => {
  const mod = await import('../src/episode-download.js')
  const files = new Map()
  const dirHandle = {
    async getFileHandle(name) {
      const parts = []
      files.set(name, parts)
      return {
        async createWritable() {
          return {
            async write(c) { parts.push(...new Uint8Array(c)) },
            async close() {},
            async abort() { files.delete(name) },
          }
        },
      }
    },
  }
  const mediaFor = (n) => `#EXTM3U\n#EXTINF:4,\ne${n}s0.ts\n#EXTINF:4,\ne${n}s1.ts\n#EXT-X-ENDLIST\n`
  const fetchFn = async (input) => {
    const url = String(input.url ?? input)
    const m = /\/ep(\d)\/index\.m3u8$/.exec(url)
    if (m) return new Response(mediaFor(m[1]))
    const s = /e(\d)s(\d)\.ts$/.exec(url)
    if (s) return new Response(new Uint8Array([Number(s[1]), Number(s[2])]))
    return new Response('nf', { status: 404 })
  }
  const queue = new mod.EpisodeDownloadQueue({
    concurrency: 2,
    downloadOne: (task, { signal, onProgress, source }) => mod.downloadEpisode(source, {
      title: '某剧', episodeLabel: task.label, host: 'browser', fetchFn, signal, onProgress,
      transmuxFactory: null,
      sinkFactory: mod.createDirectorySinkFactory(dirHandle),
    }),
    resolveSource: async (task) => ({ url: `https://x.example/ep${task.epIdx}/index.m3u8`, label: '720P' }),
  })
  queue.enqueue([
    { key: 's-0', epIdx: 0, label: '第1集' },
    { key: 's-1', epIdx: 1, label: '第2集' },
  ])
  await queue.whenIdle()
  assert.ok(queue.snapshot().every((t) => t.status === 'done'), JSON.stringify(queue.snapshot()))
  assert.equal(files.size, 2)
  assert.deepEqual(files.get('阿噗影视_某剧_第1集.ts'), [0, 0, 0, 1])
  assert.deepEqual(files.get('阿噗影视_某剧_第2集.ts'), [1, 0, 1, 1])
})

test('复审4续: EXT-X-MAP 不消耗媒体序号，AES 隐式 IV 按媒体序号(100)解密', async () => {
  const mod = await import('../src/episode-download.js')
  const key = Uint8Array.from({ length: 16 }, (_, i) => 200 - i)
  const encKey = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt'])
  // 无显式 IV 时 IV = 媒体序号大端 16 字节；首集序号就是 MEDIA-SEQUENCE=100，MAP 不占号。
  const iv100 = new Uint8Array(16); new DataView(iv100.buffer).setUint32(12, 100, false)
  const plain0 = new TextEncoder().encode('SEG-A-0123456789')
  const iv101 = new Uint8Array(16); new DataView(iv101.buffer).setUint32(12, 101, false)
  const plain1 = new TextEncoder().encode('SEG-B-0123456789')
  const cipher0 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv100 }, encKey, plain0))
  const cipher1 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv101 }, encKey, plain1))
  const media = [
    '#EXTM3U',
    '#EXT-X-MEDIA-SEQUENCE:100',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
    '#EXTINF:4,',
    's0.m4s',
    '#EXTINF:4,',
    's1.m4s',
    '#EXT-X-ENDLIST',
  ].join('\n')
  const parsed = mod.parseHlsPlaylist(media, 'https://x.example/show/index.m3u8')
  assert.deepEqual(parsed.segments.map((s) => s.sequence), [null, 100, 101])
  const written = []
  await mod.downloadEpisode(
    { url: 'https://x.example/show/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.endsWith('index.m3u8')) return new Response(media)
        if (url.endsWith('init.mp4')) return new Response(new Uint8Array([73, 78, 73, 84]))
        if (url.endsWith('key.bin')) return new Response(key)
        if (url.endsWith('s0.m4s')) return new Response(cipher0)
        if (url.endsWith('s1.m4s')) return new Response(cipher1)
        return new Response('nf', { status: 404 })
      },
      sinkFactory: async () => ({ write: async (c) => written.push(...new Uint8Array(c)), finish: async () => {} }),
    },
  )
  assert.deepEqual(written, [73, 78, 73, 84, ...plain0, ...plain1])
})

test('复审6续: 队列初次解析+重解析+换线共用同一解析闸，峰值并发 <=2', async () => {
  const mod = await import('../src/episode-download.js')
  let inflight = 0
  let maxInflight = 0
  const track = async (fn) => {
    inflight++; maxInflight = Math.max(maxInflight, inflight)
    try { return await fn() } finally { inflight-- }
  }
  const delay = (ms) => new Promise((r) => setTimeout(r, ms))
  // 每集：初次解析拿到旧列表 -> 分片 403 -> 重解析拿新列表 -> 下完；
  // 另有一集走换线（nextSource）。三路并发若各用各闸，峰值必 >2。
  const mediaFor = (tag) => `#EXTM3U\n#EXTINF:4,\n${tag}s0.ts\n#EXT-X-ENDLIST\n`
  const fetchFn = async (input) => {
    const url = String(input.url ?? input)
    const m = /\/ep(\d)\/(old|new)\/index\.m3u8$/.exec(url)
    if (m) return new Response(mediaFor(`${m[2]}${m[1]}`))
    if (/old\ds0\.ts$/.test(url)) return new Response('expired', { status: 403 })
    if (/new\ds0\.ts$/.test(url)) return new Response(new Uint8Array([9]))
    return new Response('nf', { status: 404 })
  }
  const queue = new mod.EpisodeDownloadQueue({
    concurrency: 3,
    resolveSource: (task) => track(async () => { await delay(30); return { url: `https://x.example/ep${task.epIdx}/old/index.m3u8`, label: 'L' } }),
    downloadOne: (task, { signal, onProgress, source, resolveLimiter }) => mod.downloadEpisode(source, {
      title: '某剧', episodeLabel: task.label, host: 'browser', fetchFn, signal, onProgress, resolveLimiter,
      transmuxFactory: null,
      reResolve: () => track(async () => { await delay(30); return { url: `https://x.example/ep${task.epIdx}/new/index.m3u8`, label: 'L' } }),
      nextSource: () => track(async () => { await delay(30); return null }),
      sinkFactory: async () => ({ write: async () => {}, finish: async () => {} }),
    }),
  })
  queue.enqueue([
    { key: 'g-0', epIdx: 0, label: '第1集' },
    { key: 'g-1', epIdx: 1, label: '第2集' },
    { key: 'g-2', epIdx: 2, label: '第3集' },
  ])
  await queue.whenIdle()
  assert.ok(queue.snapshot().every((t) => t.status === 'done'), JSON.stringify(queue.snapshot()))
  assert.ok(maxInflight <= 2, `解析峰值并发 ${maxInflight} 超过 2（初次/重解析/换线未共用一闸）`)
})

test('复审回归: 队列完成任务同步保留 fileName，供我的下载精确关联', async () => {
  const mod = await import('../src/episode-download.js')
  const queue = new mod.EpisodeDownloadQueue({
    concurrency: 1,
    resolveSource: async () => ({ url: 'https://x.example/ep.mp4', label: '1080P' }),
    downloadOne: async () => ({ fileName: '阿噗影视_某剧_第1集.mp4', size: 1 }),
  })
  queue.enqueue([{ key: 'show-0', showId: 'show', epIdx: 0, title: '某剧', label: '第1集' }])
  await queue.whenIdle()
  const [task] = queue.snapshot()
  assert.equal(task.status, 'done')
  assert.equal(task.fileName, '阿噗影视_某剧_第1集.mp4')
})

test('复审回归: 我的下载恢复后续下会申请 readwrite 权限，而不是只读', () => {
  assert.match(readFileSync(new URL('../src/pages/mine.js', import.meta.url), 'utf8'), /requestPermission\(\{ mode: 'readwrite' \}\)/)
  assert.match(readFileSync(new URL('../src/pages/mine.js', import.meta.url), 'utf8'), /queryPermission\?\.\(\{ mode: 'readwrite' \}\)/)
})

test('复审回归: 同剧多集只按精确文件名关联，不使用片名前缀猜测', () => {
  const mineSrc = readFileSync(new URL('../src/pages/mine.js', import.meta.url), 'utf8')
  const itemsFn = mineSrc.slice(mineSrc.indexOf('function downloadItems'), mineSrc.indexOf('function renderDownloads'))
  assert.match(itemsFn, /r\.fileName && r\.fileName === file\.name/)
  assert.doesNotMatch(itemsFn, /startsWith\(String\(r\.title/)
})

test('复审回归: 下载记录读改写必须串行，避免并发 onChange 互相覆盖', () => {
  const storeSrc = readFileSync(new URL('../src/download-store.js', import.meta.url), 'utf8')
  assert.match(storeSrc, /recordWriteQueue|serialize|串行/)
})
