import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { selectDownloadLines, resolveAppDownloadSource } from '../src/download-source.js'

// App 下载统一解析入口（window.__zhuijuDownloadSource）：当前集复用正在播的地址不再解析，
// 其它集走网页同一套线路过滤/排序/缓存；bootstrap 优先调它，旧网页没有入口时退回旧逻辑。
const playerSrc = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')

test('selectDownloadLines ranks official 1080P first and drops dead, dup and member lines', () => {
  const options = [
    { key: 'a|标清A', label: '标清-A', provider: 'a', status: 'ok' },
    { key: 'b|1080P-官方Z', label: '1080P-官方Z', provider: 'b', status: 'ok' },
    { key: 'c|1080P-官方V', label: '1080P-官方V', provider: 'c', status: 'dead' },
    { key: 'd|1080P-官方S', label: '1080P-官方S', provider: 'd', status: 'dup' },
    { key: 'e|1080P-官方M', label: '1080P-官方M', provider: 'e', status: 'member' },
    { key: 'f|1080P-专享U', label: '1080P-专享U', provider: 'f', status: 'ok' },
    { key: 'g|1080P-官方R', label: '1080P-官方R', provider: 'g', status: 'unknown' },
  ]
  const picked = selectDownloadLines(options).map((o) => o.label)
  assert.deepEqual(picked, ['1080P-官方Z', '1080P-官方R', '1080P-专享U', '标清-A'], '死线/串集线/会员线一条都不留，顺序按下载策略')
  assert.deepEqual(selectDownloadLines(null), [])
})

test('the app entry returns the playing source for the current episode without resolving again', async () => {
  let resolved = 0
  const result = await resolveAppDownloadSource(3, {
    currentIdx: 3,
    activeEpisode: 3,
    mediaStarted: true,
    currentSource: { url: 'https://media.example/live-3.m3u8?token=x', kind: '', label: '1080P-官方V' },
    currentLine: 'official-v|1080P-官方V',
    showId: 'show-1',
    resolveSource: async () => { resolved += 1; return { url: 'https://media.example/other.mp4', kind: 'mp4' } },
  })
  assert.equal(resolved, 0, '当前集不能再发 /api/play 解析')
  assert.equal(result.via, 'current')
  assert.equal(result.url, 'https://media.example/live-3.m3u8?token=x')
  assert.equal(result.kind, 'hls', 'kind 为空时按 .m3u8 归一成 hls')
  assert.equal(result.showId, 'show-1')
  assert.equal(result.idx, 3)
  assert.equal(result.line, 'official-v|1080P-官方V')
  assert.equal(result.label, '1080P-官方V')
  assert.equal(result.verified, true)
})

test('other episodes go through the web resolver and keep its line key and label', async () => {
  const asked = []
  const result = await resolveAppDownloadSource(4, {
    currentIdx: 3,
    activeEpisode: 3,
    mediaStarted: false,
    currentSource: { url: 'https://media.example/live-3.mp4', kind: 'mp4', label: '1080P-官方V' },
    showId: 'show-1',
    resolveSource: async (task) => { asked.push(task.epIdx); return { url: 'https://media.example/4.mp4', kind: 'mp4', label: '1080P-官方S', lineKey: 'bytevod-lv3|1080P-官方S' } },
  })
  assert.deepEqual(asked, [4], '其它集按 epIdx 交给网页下载同一套解析')
  assert.equal(result.via, 'lines')
  assert.equal(result.kind, 'mp4')
  assert.equal(result.line, 'bytevod-lv3|1080P-官方S')
  assert.equal(result.label, '1080P-官方S')
  assert.equal(result.idx, 4)
})

test('an unusable current source falls back to the web resolver, and resolver failures come back as a reason', async () => {
  let called = 0
  const fallback = await resolveAppDownloadSource(3, {
    currentIdx: 3,
    activeEpisode: 3,
    mediaStarted: true,
    currentSource: { url: 'blob:https://zhuiju.dpdns.org/abc', kind: 'mp4', label: 'x' },
    showId: 'show-1',
    isUsableMediaUrl: (url) => /^https?:\/\//.test(String(url || '')),
    resolveSource: async () => { called += 1; return { url: 'https://media.example/fresh.mp4', kind: 'mp4', label: '1080P-官方Z', lineKey: 'z|1080P-官方Z' } },
  })
  assert.equal(called, 1, '当前集地址不可用（blob:）时仍走网页解析')
  assert.equal(fallback.via, 'lines')
  const failed = await resolveAppDownloadSource(5, {
    currentIdx: 3,
    showId: 'show-1',
    resolveSource: async () => { throw new Error('本集暂无可下载线路') },
  })
  assert.equal(failed.url, undefined)
  assert.equal(failed.reason, '本集暂无可下载线路')
  assert.equal(await resolveAppDownloadSource('x', {}), null, '集号不是数字时返回 null')
})

test('player.js exposes window.__zhuijuDownloadSource wired to currentSource and resolveEpisodeSource', () => {
  assert.match(playerSrc, /window\.__zhuijuDownloadSource = function \(epIdx\) \{/)
  assert.match(playerSrc, /resolveAppDownloadSource\(epIdx, \{[\s\S]{0,200}currentIdx: currentEpIdx\(\)/)
  assert.match(playerSrc, /currentSource,\n\s*currentLine: currentLineKey/)
  assert.match(playerSrc, /resolveSource: resolveEpisodeSource/)
  assert.match(playerSrc, /selectDownloadLines\(rankDownloadLines\(lineOptions\(task\.epIdx\)\)\)/, '网页下载解析用共享的线路过滤（死线/重复/会员线不试）')
  assert.match(playerSrc, /import \{ selectDownloadLines, resolveAppDownloadSource \} from '\.\.\/download-source\.js'/)
})

test('loading, switching and errored current source never bypass normal resolve', async () => {
  for (const state of [
    { mediaStarted: false, activeEpisode: 3 },
    { mediaStarted: true, activeEpisode: 2 },
  ]) {
    let calls = 0
    const result = await resolveAppDownloadSource(3, {
      currentIdx: 3, ...state,
      currentSource: { url: 'https://media.example/tentative.mp4', kind: 'mp4' },
      showId: 'show-1',
      resolveSource: async () => { calls += 1; return { url: 'https://media.example/fresh.mp4', kind: 'mp4', verified: false } },
    })
    assert.equal(calls, 1)
    assert.equal(result.via, 'lines')
    assert.equal(result.verified, false)
  }
})

test('verified from resolveSource is passed through instead of forced true', async () => {
  const result = await resolveAppDownloadSource(4, {
    currentIdx: 3, activeEpisode: 3, mediaStarted: true,
    currentSource: { url: 'https://media.example/live.mp4', kind: 'mp4' }, showId: 'show-1',
    resolveSource: async () => ({ url: 'https://media.example/fresh.mp4', kind: 'mp4', verified: false, lineKey: 'l', label: 'L' }),
  })
  assert.equal(result.verified, false)
})
