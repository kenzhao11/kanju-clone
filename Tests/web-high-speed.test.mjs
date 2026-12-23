import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as settings from '../src/settings.js'
import * as policy from '../src/player-policy.js'

const player = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')

test('speed menu exposes 2.5x and 3x with compact labels', () => {
  assert.equal(typeof settings.speedLabel, 'function')
  assert.equal(settings.speedLabel(2.5), '2.5x')
  assert.equal(settings.speedLabel(3), '3x')
  assert.equal(settings.speedLabel(1), '1x')
  assert.ok(settings.SPEED_OPTIONS.includes(2.5))
  assert.ok(settings.SPEED_OPTIONS.includes(3))
  const fn = player.split('function renderSpeedList() {')[1].split('/* ---------------- 线路 / 清晰度')[0]
  assert.match(fn, /SPEED_OPTIONS/)
  assert.match(fn, /speedLabel/)
  assert.doesNotMatch(fn, /toFixed\(2\)/)
})

test('speed selection persists and reapplies after load, episode/source switch and auto-next', () => {
  const setRate = player.split('function setRate(')[1].split('/* ---------------- 画质增强')[0]
  assert.match(setRate, /setSetting\('speed', rate\)/)
  assert.match(player, /let rate = clampRate\(getSetting\('speed'\)\)/)
  assert.match(player, /video\.defaultPlaybackRate\s*=\s*rate/)
  assert.match(player, /video\.preservesPitch\s*=\s*true/)
  const attachFn = player.split('function attach(')[1].split('/* ---------------- 线路数据')[0]
  assert.match(attachFn, /hlsBufferConfig\(rate\)/)
  assert.match(attachFn, /MEDIA_ATTACHED[\s\S]*?applyRate\(\)/)
  assert.match(attachFn, /video\.preload\s*=\s*'auto'/)
  assert.match(player, /loadedmetadata[\s\S]*?applyRate\(\)/)
  assert.match(player, /addEventListener\('ended'[\s\S]*?play\(next\.idx/)
})

test('HLS buffer target scales above 1.5x and restores at 1x', () => {
  assert.equal(typeof policy.hlsBufferConfig, 'function')
  assert.deepEqual(policy.hlsBufferConfig(1), { maxBufferLength: 30, maxMaxBufferLength: 600 })
  assert.deepEqual(policy.hlsBufferConfig(1.5), { maxBufferLength: 30, maxMaxBufferLength: 600 })
  assert.deepEqual(policy.hlsBufferConfig(2.5), { maxBufferLength: 75, maxMaxBufferLength: 1500 })
  assert.deepEqual(policy.hlsBufferConfig(3), { maxBufferLength: 90, maxMaxBufferLength: 1800 })
  assert.match(player, /new Hls\(\{\s*\.\.\.hlsBufferConfig\(rate\)/)
  assert.match(player, /hls\.config\.maxBufferLength\s*=\s*cfg\.maxBufferLength/)
  assert.match(player, /hls\.config\.maxMaxBufferLength\s*=\s*cfg\.maxMaxBufferLength/)
  assert.match(player, /autoLevelCapping\s*=\s*-1/)
})

test('HLS quality steps down one level on low buffer and back up when buffer is healthy', () => {
  assert.equal(typeof policy.nextBufferQualityCap, 'function')
  let step = policy.nextBufferQualityCap({ cap: -1, levelCount: 3, currentLevel: 2, bufferAhead: 4, rate: 2.5, now: 10000, lastActionAt: 0 })
  assert.deepEqual(step, { cap: 1, action: 'down' })
  step = policy.nextBufferQualityCap({ cap: 1, levelCount: 3, currentLevel: 1, bufferAhead: 40, rate: 2.5, now: 12000, lastActionAt: 10000 })
  assert.deepEqual(step, { cap: 2, action: 'up' })
  step = policy.nextBufferQualityCap({ cap: 1, levelCount: 3, currentLevel: 1, bufferAhead: 4, rate: 2.5, now: 10500, lastActionAt: 10000 })
  assert.deepEqual(step, { cap: 1, action: 'none' })
  step = policy.nextBufferQualityCap({ cap: 1, levelCount: 3, currentLevel: 1, bufferAhead: 40, rate: 1, now: 20000, lastActionAt: 0 })
  assert.equal(step.cap, -1)
  assert.match(player, /nextBufferQualityCap\(/)
  assert.match(player, /hls\.autoLevelCapping\s*=\s*step\.cap/)
  assert.match(player, /maybeAdaptHlsQuality\(\)/)
})

test('video template opts into preload auto and preserves pitch', () => {
  assert.match(player, /id="video"[^>]*preload="auto"/)
})
