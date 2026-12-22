// 阶段 1 复现测试：默认线路避开设备解不了的 HEVC/4K，10 秒首帧窗口、60 秒总兜底及并行竞速。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { lineNeedsHevc, detectCodecSupport, capabilityParams, rankPlayableLines, FIRST_FRAME_WAIT_MS, MAX_CONCURRENT_ATTEMPTS } from '../src/player-policy.js'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')

test('capability: 识别 4K/HEVC 线路标签；1080P 普通线不误判', () => {
  assert.equal(lineNeedsHevc({ label: '4K海外-官方C', provider: 'bytevod-cloudflare-4k' }), true)
  assert.equal(lineNeedsHevc({ label: 'AI4K-专享J', provider: 'official-mj-hls' }), true)
  assert.equal(lineNeedsHevc({ label: '2160P-官方' }), true)
  assert.equal(lineNeedsHevc({ label: 'HEVC-官方' }), true)
  assert.equal(lineNeedsHevc({ label: '1080P-官方S', provider: 'bytevod-lv3' }), false)
  assert.equal(lineNeedsHevc({ label: '高清-官方B' }), false)
})

test('capability: 设备不能解 HEVC 时 capabilityParams 带上 hevc=0，且默认线路排后', () => {
  const cap = detectCodecSupport({ isTypeSupported: (type) => /avc1/.test(type) })
  assert.equal(cap.hevc, false)
  assert.deepEqual(capabilityParams(cap), { hevc: '0', maxHeight: '1080' })
  assert.equal(Object.keys(capabilityParams({ hevc: true })).length, 0)

  const options = [
    { provider: 'a', label: '4K海外-官方C', quality: 2160, status: 'ok' },
    { provider: 'b', label: '1080P-官方S', quality: 1080, status: 'ok' },
    { provider: 'c', label: 'AI4K-专享J', quality: 2160, status: 'ok' },
  ]
  const canHevc = rankPlayableLines(options, { targetQuality: 0, canHevc: true })
  assert.equal(canHevc[0].label, '4K海外-官方C')
  const h264Only = rankPlayableLines(options, { targetQuality: 0, canHevc: false })
  assert.equal(h264Only[0].label, '1080P-官方S')
  assert.ok(h264Only.slice(-2).every((o) => lineNeedsHevc(o)), '不能解码时 4K/HEVC 线排到最后')
})

test('race constants: 拿到地址后 10 秒无首帧开始并发试下一条，最多同时 2 条', () => {
  assert.equal(FIRST_FRAME_WAIT_MS, 10000)
  assert.equal(MAX_CONCURRENT_ATTEMPTS, 2)
})

test('player 接入：带能力参数请求 /api/play；真视频报错立刻换线；只提示正在切换线路', () => {
  const runtime = read('../src/runtime.js')
  const player = read('../src/pages/player.js')
  assert.match(runtime, /capabilityParams|hevc/, 'runtime.js 必须把设备解码能力带给 /api/play')
  assert.match(player, /正在切换线路/)
  assert.match(player, /probeVideo|probe-video/, '必须用独立探测视频承载并发备用线路，不打断当前线')
  assert.match(player, /__playLog|console\.info/, '自动探测选中与实际播成的线路都要记日志')
  assert.match(player, /FIRST_FRAME_WAIT_MS/, '拿到播放地址后必须按首帧窗口启动备用线路')
  assert.match(player, /playbackDiagnosis === 'hevc-off'/, '诊断开关需能隔离 HEVC 过滤影响')
  assert.match(player, /playbackDiagnosis !== 'race-off'/, '默认启用并行竞速；诊断时可显式关闭')
  assert.match(player, /playbackDiagnosis === 'timeout-short'/, '诊断参数可切回 3 秒/12 秒基线')
  assert.match(player, /playbackDiagnosis === 'timeout-short' \? 12000 : 60000/, '默认总兜底为 60 秒')
  assert.match(player, /FIRST_FRAME_WAIT_MS/, '当前线路窗口必须由策略常量控制')
  assert.match(player, /primaryFrameListener[\s\S]{0,100}loadeddata/, '主线路 loadeddata 已到首帧时必须终止备用线路竞速')
})
