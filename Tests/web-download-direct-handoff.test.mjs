import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

// 审核开发二复核不通过（REG-045 第 1 轮）：
 // 1) MP4 跨域后触发原生接管就被队列/播放页当成「下载完成 100%」、标「已下过」禁止重下——
//    实际写入 0 字节。必须区分「直链已备好、等用户点」与「文件下载完成」，且允许重新操作。
// 2) 跨域 <a download target=_blank> 异步自动点击可能被拦、跨域也未必遵循 download——
//    不能自动点击了事，必须给用户可点的直链入口，点了之前不算完成。

const playerSrc = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
const ctrlSrc = readFileSync(new URL('../src/player-ctrl.js', import.meta.url), 'utf8')

function memorySinkFactory(sinks) {
  return async (name) => {
    const sink = {
      name,
      chunks: [],
      write: async (c) => { sink.chunks.push(new Uint8Array(c)) },
      finish: async () => ({ name }),
      abort: async () => {},
    }
    sinks.push(sink)
    return sink
  }
}

test('MP4 跨域拉不到时返回 needsUserClick+直链，不冒充下载完成', async () => {
  const mod = await import('../src/episode-download.js')
  const sinks = []
  const result = await mod.downloadEpisode(
    { url: 'https://cdn.example/show/ep1.mp4', kind: 'file', label: '线路A' },
    {
      title: '某剧', episodeLabel: '第1集', host: 'browser',
      fetchFn: async () => { throw new TypeError('Failed to fetch') },
      sinkFactory: memorySinkFactory(sinks),
    },
  )
  assert.equal(result.needsUserClick, true)
  assert.equal(result.directUrl, 'https://cdn.example/show/ep1.mp4')
  assert.equal(result.size, 0)
  assert.notEqual(result.completed, true)
  // 已建 sink 必须先释放（跨域拒绝在拉流前，0 字节不能留句柄挡重试）
  assert.equal(sinks.length, 1)
})

test('队列拿到 needsUserClick 结果时落 handed-off 而不是 done/100%，且能重新排队', async () => {
  const mod = await import('../src/episode-download.js')
  const queue = new mod.EpisodeDownloadQueue({
    downloadOne: async () => ({
      fileName: '阿噗影视_某剧_第1集.mp4', size: 0, format: 'file',
      nativeDownload: true, needsUserClick: true,
      directUrl: 'https://cdn.example/show/ep1.mp4', sourceLabel: '线路A',
    }),
  })
  const [task] = queue.enqueue([{ key: 'show1:0', label: '第1集' }])
  await queue.whenIdle()
  assert.equal(task.status, 'handed-off')
  assert.notEqual(task.percent, 100)
  assert.equal(task.nativeUrl, 'https://cdn.example/show/ep1.mp4')
  assert.equal(queue.busy, false)
  // 待点直链不是「已下过」：同一集可以重新排队操作
  const [again] = queue.enqueue([{ key: 'show1:0', label: '第1集' }])
  assert.ok(again, 'handed-off 后应允许重新排队')
  await queue.whenIdle()
  // retry 同样应能从 handed-off 拉起（不是死状态）
  queue.retry(again.id)
  assert.notEqual(again.status, 'handed-off')
  await queue.whenIdle()
})

test('createNativeDownloadLink 只造可点的直链、绝不自动 click', async () => {
  const mod = await import('../src/episode-download.js')
  assert.equal(typeof mod.createNativeDownloadLink, 'function')
  const clicks = []
  const appended = []
  const fakeDoc = {
    createElement: () => ({
      href: '', download: '', target: '', rel: '', textContent: '', className: '',
      click() { clicks.push(this.href) },
    }),
    body: { appendChild: (el) => appended.push(el) },
  }
  const link = mod.createNativeDownloadLink('https://cdn.example/show/ep1.mp4', '阿噗影视_某剧_第1集.mp4', fakeDoc)
  assert.equal(link.href, 'https://cdn.example/show/ep1.mp4')
  assert.equal(link.download, '阿噗影视_某剧_第1集.mp4')
  assert.match(link.textContent, /点击.*下载|直链/)
  assert.equal(clicks.length, 0, '异步自动点击会被浏览器拦截，不能自动点')
  assert.equal(appended.length, 0, '只造链接不擅自挂 DOM，挂哪由上层 UI 决定')
})

test('播放页与控制栏都按 handed-off/needsUserClick 渲染直链入口，不报已完成/已下载', () => {
  assert.match(playerSrc, /handed-off/)
  assert.match(playerSrc, /点击直链下载/)
  assert.doesNotMatch(playerSrc, /handed-off[^}]*已完成/)
  assert.match(ctrlSrc, /needsUserClick/)
  assert.match(ctrlSrc, /createNativeDownloadLink/)
})
