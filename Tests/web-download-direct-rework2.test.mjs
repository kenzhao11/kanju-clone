// REG-045 返工2（2026-12-16 Chrome 实测不通过）：
// 1) 单集没存成文件却报「已完成」——保存权限必须在用户手势当下拿（面板选目录）；
//    FS 保存选择器失败时不得静默落到 SW 流式再冒充成功，队列 0 字节不得置 done。
// 2) HLS 转封装缺位一律存 .ts——默认就该把 TS 转成 MP4（H.264/HEVC + AAC）。
// 3) 下载选集面板多出「陪看」假集数（上游目录尾项，不是集数）。
// 4) 非当前集自动换线可以，但下载列表必须显示实际用的线路。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const mod = await import('../src/episode-download.js')
const moduleSrc = readFileSync(new URL('../src/episode-download.js', import.meta.url), 'utf8')
const playerSrc = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url))

test('返工2-1a: showSaveFilePicker 被拒（无用户手势）时明确失败，不静默落兜底冒充成功', async () => {
  const prevWindow = globalThis.window
  globalThis.window = {
    showSaveFilePicker: async () => {
      const e = new Error('showSaveFilePicker must be called with a user activation')
      e.name = 'SecurityError'
      throw e
    },
  }
  try {
    await assert.rejects(mod.downloadEpisode(
      { url: 'https://media.example/ep1.mp4?token=x' },
      {
        title: '某剧', episodeLabel: '第1集', host: 'browser',
        fetchFn: async () => new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-length': '4' } }),
      },
    ), /保存|手势|权限/)
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }
})

test('返工2-1b: 下载模块不再有 SW 流式兜底（download-sw 流在 Chrome 里实测中断丢文件）', () => {
  assert.doesNotMatch(moduleSrc, /download-sw\.js|createServiceWorkerSink|episode-download-stream/)
})

test('返工2-1c: 队列拒绝把 0 字节结果置为 done（实际写入为准，写失败报失败）', async () => {
  const queue = new mod.EpisodeDownloadQueue({
    concurrency: 1,
    resolveSource: async () => ({ url: 'https://media.example/ep1.mp4', label: '1080P-官方V' }),
    downloadOne: async () => ({ fileName: '阿噗影视_某剧_第1集.mp4', size: 0, format: 'file' }),
  })
  queue.enqueue([{ key: 's:0', epIdx: 0, label: '第1集' }])
  await queue.whenIdle()
  const [task] = queue.snapshot()
  assert.equal(task.status, 'failed')
  assert.notEqual(task.percent, 100)
})

test('返工2-1d: 下载面板开始下载时先在点击当下选目录（单集也选），拿到写权限再入队', () => {
  // 面板源码约束：目录选择不再只对多集；且选目录发生在 enqueue 之前、在同一点击处理里。
  assert.match(playerSrc, /pickDownloadDirectory\(window\)/)
  const startHandler = playerSrc.slice(playerSrc.indexOf("startBtn.addEventListener('click'"))
  const pickAt = startHandler.indexOf('pickDownloadDirectory(window)')
  const enqueueAt = startHandler.indexOf('queue.enqueue(')
  assert.ok(pickAt >= 0 && enqueueAt > pickAt, '必须先选目录拿到写权限再入队')
  assert.doesNotMatch(startHandler.slice(0, enqueueAt), /selected\.length > 1 && typeof window\.showDirectoryPicker/)
})

test('返工2-3: 「陪看」不是集数，下载选集要把它排除（其余集数不受影响）', () => {
  assert.equal(typeof mod.isDownloadableEpisode, 'function')
  assert.equal(mod.isDownloadableEpisode({ idx: 12, label: '陪看' }), false)
  assert.equal(mod.isDownloadableEpisode({ idx: 12, label: ' 陪看 ' }), false)
  assert.equal(mod.isDownloadableEpisode({ idx: 0, label: '第1集' }), true)
  assert.equal(mod.isDownloadableEpisode({ idx: 1, label: '第2集' }), true)
  // 面板渲染走这个过滤
  assert.match(playerSrc, /isDownloadableEpisode/)
})

test('返工2-4: 队列在解析拿到线路后立刻记下实际线路（下载中/失败/完成列表都显示）', async () => {
  let labelDuringRun = null
  const queue = new mod.EpisodeDownloadQueue({
    concurrency: 1,
    resolveSource: async () => ({ url: 'https://media.example/ep2.m3u8', label: 'bytevod-cloudflare-4k' }),
    downloadOne: async (task) => {
      labelDuringRun = task.lineLabel
      throw new Error('boom')
    },
  })
  queue.enqueue([{ key: 's:1', epIdx: 1, label: '第2集', lineLabel: '' }])
  await queue.whenIdle()
  const [task] = queue.snapshot()
  assert.equal(labelDuringRun, 'bytevod-cloudflare-4k')
  assert.equal(task.lineLabel, 'bytevod-cloudflare-4k')
  assert.equal(task.status, 'failed')
})

async function hlsDownloadWithSegment(segmentBytes) {
  const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:8\n#EXTINF:8,\nseg.ts\n#EXT-X-ENDLIST\n'
  const written = []
  const result = await mod.downloadEpisode(
    { url: 'https://media.example/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.endsWith('index.m3u8')) return new Response(playlist)
        return new Response(new Uint8Array(segmentBytes))
      },
      sinkFactory: async (name) => ({
        name,
        write: async (c) => written.push(new Uint8Array(c)),
        finish: async () => {},
        abort: async () => {},
      }),
    },
  )
  return { result, out: Buffer.concat(written.map((c) => Buffer.from(c))) }
}

function boxTypes(buf) {
  const types = []
  let off = 0
  while (off + 8 <= buf.length) {
    const size = buf.readUInt32BE(off)
    const type = buf.toString('ascii', off + 4, off + 8)
    if (size < 8 || off + size > buf.length) break
    types.push(type)
    off += size
  }
  return types
}

test('返工2-2a: HLS TS 分片默认转封出 MP4（H.264 fixture，无注入工厂也转）', async () => {
  const { result, out } = await hlsDownloadWithSegment(fixture('avc-720.ts'))
  assert.equal(result.format, 'mp4')
  assert.match(result.fileName, /\.mp4$/)
  assert.ok(result.size > 0)
  const types = boxTypes(out)
  assert.equal(types[0], 'ftyp')
  assert.ok(types.includes('moov') && types.includes('moof') && types.includes('mdat'), `boxes=${types}`)
})

test('返工2-2b: HLS TS 分片默认转封出 MP4（HEVC+AAC 真实分片 fixture）', async () => {
  const { result, out } = await hlsDownloadWithSegment(fixture('hevc-sample.ts'))
  assert.equal(result.format, 'mp4')
  assert.match(result.fileName, /\.mp4$/)
  assert.ok(result.size > 0)
  const types = boxTypes(out)
  assert.equal(types[0], 'ftyp')
  assert.ok(types.includes('moov') && types.includes('moof') && types.includes('mdat'), `boxes=${types}`)
  assert.ok(out.includes(Buffer.from('hvcC')), 'HEVC 轨道要有 hvcC')
  assert.ok(out.includes(Buffer.from('mp4a')), 'AAC 轨道要有 mp4a')
})
