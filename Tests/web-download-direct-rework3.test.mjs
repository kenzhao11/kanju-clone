// REG-045 审核开发二复核不通过（HEAD c73e086）三项必改，先写复现：
// 1) AAC esds 长度写坏 + mp4a 声道写死 2：单声道 AAC 转 MP4 被认成双声道。
// 2) H.264 SPS 无条件按高档 profile 解析且不处理裁剪：Baseline 320x180 出 16x16，
//    High 320x180 出 320x192（容器元数据错，ffprobe 从码流恢复尺寸不算对）。
// 3) 自动换线后任务仍显示旧线路：旧 HLS 失败切新 MP4 再失败，下载中/失败仍标旧线。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const mod = await import('../src/episode-download.js')
const playerSrc = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url))

async function transmuxFixture(name) {
  const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:8\n#EXTINF:8,\nseg.ts\n#EXT-X-ENDLIST\n'
  const written = []
  const result = await mod.downloadEpisode(
    { url: 'https://media.example/index.m3u8' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async (input) => {
        const url = String(input.url ?? input)
        if (url.endsWith('index.m3u8')) return new Response(playlist)
        return new Response(new Uint8Array(fixture(name)))
      },
      sinkFactory: async (fileName) => ({
        name: fileName,
        write: async (c) => written.push(new Uint8Array(c)),
        finish: async () => {},
        abort: async () => {},
      }),
    },
  )
  assert.equal(result.format, 'mp4')
  return Buffer.concat(written.map((c) => Buffer.from(c)))
}

function boxStarts(buf, type) {
  const needle = Buffer.from(type)
  const out = []
  for (let i = 0; (i = buf.indexOf(needle, i)) >= 0; i += 4) out.push(i - 4)
  return out
}

function videoSize(buf) {
  const avc1 = boxStarts(buf, 'avc1')[0]
  assert.ok(avc1 >= 0, '要有 avc1')
  const entryW = buf.readUInt16BE(avc1 + 32)
  const entryH = buf.readUInt16BE(avc1 + 34)
  const tkhd = boxStarts(buf, 'tkhd')[0]
  const tkhdSize = buf.readUInt32BE(tkhd)
  const tkhdW = buf.readUInt32BE(tkhd + tkhdSize - 8) / 65536
  const tkhdH = buf.readUInt32BE(tkhd + tkhdSize - 4) / 65536
  return { entryW, entryH, tkhdW, tkhdH }
}

function parseLength(buf, off) {
  let len = 0
  let b
  do {
    b = buf[off++]
    len = (len << 7) | (b & 0x7f)
  } while (b & 0x80)
  return { len, next: off }
}

function audioInfo(buf) {
  const mp4a = boxStarts(buf, 'mp4a')[0]
  assert.ok(mp4a >= 0, '要有 mp4a')
  const channels = buf.readUInt16BE(mp4a + 24)
  const sampleSize = buf.readUInt16BE(mp4a + 26)
  const esds = boxStarts(buf, 'esds')[0]
  assert.ok(esds >= 0, '要有 esds')
  const esdsSize = buf.readUInt32BE(esds)
  let off = esds + 8 + 4 // box 头 + version/flags
  const esEnd = esds + esdsSize
  const readDesc = (at) => {
    const tag = buf[at]
    const { len, next } = parseLength(buf, at + 1)
    return { tag, len, payloadAt: next, end: next + len }
  }
  const es = readDesc(off)
  assert.equal(es.tag, 0x03, 'ES descriptor tag')
  assert.equal(es.end, esEnd, 'ES descriptor 长度必须正好覆盖 esds 内容')
  let p = es.payloadAt + 3 // ES_ID(2) + flags(1)
  const dec = readDesc(p)
  assert.equal(dec.tag, 0x04, 'DecoderConfig tag')
  p = dec.payloadAt + 13 // objectType/streamType/bufferSizeDB/maxBitrate/avgBitrate
  const specific = readDesc(p)
  assert.equal(specific.tag, 0x05, 'DecSpecific tag')
  assert.equal(specific.end, dec.end, 'DecSpecific 长度必须正好覆盖 DecoderConfig 内容')
  const asc = buf.subarray(specific.payloadAt, specific.end)
  const bits = (byteOff, shift, n) => {
    let v = 0
    for (let i = 0; i < n; i++) {
      const bitPos = byteOff * 8 + shift + i
      v = (v << 1) | ((asc[bitPos >> 3] >> (7 - (bitPos & 7))) & 1)
    }
    return v
  }
  const ascChannels = bits(9, 0, 4)
  const objectType = bits(0, 0, 5)
  const sfIndex = bits(5, 0, 4)
  return { channels, sampleSize, ascChannels, objectType, sfIndex }
}

test('返工3-2a: Baseline H.264 320x180（带裁剪）转 MP4 容器尺寸正确，不是 16x16', async () => {
  const out = await transmuxFixture('avc-baseline-320x180-mono.ts')
  assert.deepEqual(videoSize(out), { entryW: 320, entryH: 180, tkhdW: 320, tkhdH: 180 })
})

test('返工3-2b: High H.264 320x180（带裁剪）转 MP4 容器尺寸正确，不是 320x192', async () => {
  const out = await transmuxFixture('avc-high-320x180-stereo.ts')
  assert.deepEqual(videoSize(out), { entryW: 320, entryH: 180, tkhdW: 320, tkhdH: 180 })
})

test('返工3-1a: 单声道 AAC 转 MP4：声道数、采样大小与 AudioSpecificConfig 都是单声道', async () => {
  const out = await transmuxFixture('avc-baseline-320x180-mono.ts')
  const info = audioInfo(out)
  assert.equal(info.channels, 1)
  assert.equal(info.ascChannels, 1)
  assert.equal(info.sampleSize, 16)
  assert.equal(info.objectType, 2) // AAC LC
  assert.equal(info.sfIndex, 4) // 44100
})

test('返工3-1b: 双声道 AAC 转 MP4：声道数与 AudioSpecificConfig 都是双声道', async () => {
  const out = await transmuxFixture('avc-high-320x180-stereo.ts')
  const info = audioInfo(out)
  assert.equal(info.channels, 2)
  assert.equal(info.ascChannels, 2)
  assert.equal(info.sampleSize, 16)
})

test('返工3-3: 自动换线后任务立刻显示新线路，第二条线也失败时失败行仍是新线路', async () => {
  const labelsSeenDuringRun = []
  let queue
  const fetchFn = async (input) => {
    const url = String(input.url ?? input)
    const task = queue.snapshot()[0]
    labelsSeenDuringRun.push(task?.lineLabel || '')
    if (url.endsWith('old.m3u8')) {
      return new Response('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:8,\nseg.ts\n#EXT-X-ENDLIST\n')
    }
    // 新 MP4 线：HTTP 500 失败
    return new Response('nope', { status: 500 })
  }
  queue = new mod.EpisodeDownloadQueue({
    concurrency: 1,
    resolveSource: async () => ({ url: 'https://media.example/old.m3u8', label: '旧HLS线路' }),
    downloadOne: (task, { signal, source, onSourceLabel }) => mod.downloadEpisode(source, {
      title: '某剧', episodeLabel: '第2集', host: 'browser', signal, fetchFn,
      nextSource: async () => ({ url: 'https://media.example/new.mp4', kind: 'file', label: '新MP4线路' }),
      onSourceLabel,
      sinkFactory: async () => ({ write: async () => {}, finish: async () => {}, abort: async () => {} }),
    }),
  })
  queue.enqueue([{ key: 's:1', epIdx: 1, label: '第2集', lineLabel: '' }])
  await queue.whenIdle()
  const [task] = queue.snapshot()
  assert.equal(task.status, 'failed')
  assert.ok(labelsSeenDuringRun.includes('新MP4线路'), `第二条线下载时列表应已是新线路，实际看到=${labelsSeenDuringRun.join(',')}`)
  assert.equal(task.lineLabel, '新MP4线路')
  // 播放页接线：runQueuedEpisode 必须把队列的 onSourceLabel 透传给 downloadEpisode
  assert.match(playerSrc, /onSourceLabel/)
})
