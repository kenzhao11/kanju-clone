import assert from 'node:assert/strict'
import test from 'node:test'
import { createPlaybackMeasurement } from '../src/playback-measurement.js'

function fakeEnv({ enabled = true } = {}) {
  const logs = []
  return {
    logs,
    env: {
      location: { search: enabled ? '?measure=1' : '' },
      console: { info: (...args) => logs.push(args) },
      performance: { now: (() => { let n = 100; return () => (n += 25) })() },
    },
  }
}

test('应用内计时只在测量开关打开时输出，并统一使用 performance.now', () => {
  const on = fakeEnv()
  const m = createPlaybackMeasurement({ env: on.env, title: '测试片', line: '线路A' })
  m.log('play-click', { episode: '第1集' })
  assert.equal(on.logs.length, 1)
  assert.equal(on.logs[0][0], '[playback-measure]')
  assert.equal(on.logs[0][1].kind, 'play-click')
  assert.equal(on.logs[0][1].title, '测试片')
  assert.equal(typeof on.logs[0][1].t, 'number')

  const off = fakeEnv({ enabled: false })
  const disabled = createPlaybackMeasurement({ env: off.env, title: '测试片', line: '线路A' })
  disabled.log('play-click')
  assert.equal(off.logs.length, 0)
})

test('测量日志覆盖点击、API 返回、m3u8 返回、换线和首帧事件', () => {
  const { env, logs } = fakeEnv()
  const m = createPlaybackMeasurement({ env, title: '测试片', line: '线路A' })
  m.log('play-click')
  m.log('api-play-return', { status: 200 })
  m.log('m3u8-return', { status: 200, url: 'https://cdn.example/index.m3u8' })
  m.setLine('线路B')
  m.log('first-frame', { currentTime: 0.2 })
  assert.deepEqual(logs.map((entry) => entry[1].kind), [
    'play-click', 'api-play-return', 'm3u8-return', 'line-switch', 'first-frame',
  ])
  assert.ok(logs.every((entry) => entry[1].title === '测试片'))
  assert.ok(logs.every((entry) => typeof entry[1].t === 'number'))
  assert.equal(logs[3][1].line, '线路B')
})

test('first-frame 只接受 playing 且 currentTime 大于 0', () => {
  const { env, logs } = fakeEnv()
  const m = createPlaybackMeasurement({ env, title: '测试片', line: '线路A' })
  assert.equal(m.firstFrame({ event: 'loadeddata', currentTime: 1 }), false)
  assert.equal(m.firstFrame({ event: 'playing', currentTime: 0 }), false)
  assert.equal(m.firstFrame({ event: 'playing', currentTime: 0.01 }), true)
  assert.equal(m.firstFrame({ event: 'playing', currentTime: 2 }), false)
  assert.equal(logs.filter((entry) => entry[1].kind === 'first-frame').length, 1)
})

test('playing 先于 currentTime 前进时，首次正进度发出一次首帧日志', () => {
  const { env, logs } = fakeEnv()
  const m = createPlaybackMeasurement({ env, title: '测试片', line: '线路A' })
  m.start({ episode: '第1集' })
  assert.equal(m.observePlaying(0), false)
  assert.equal(m.observeTime(0), false)
  assert.equal(m.observeTime(0.1), true)
  assert.equal(m.observeTime(0.2), false)
  assert.equal(logs.filter((entry) => entry[1].kind === 'first-frame').length, 1)
})

test('首次选择线路不是换线事件', () => {
  const { env, logs } = fakeEnv()
  const m = createPlaybackMeasurement({ env, title: '测试片' })
  m.setLine('线路A')
  m.setLine('线路B')
  assert.deepEqual(logs.filter((entry) => entry[1].kind === 'line-switch').map((entry) => entry[1].line), ['线路B'])
})
