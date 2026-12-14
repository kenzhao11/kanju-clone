import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { shouldPreferHlsJs } from '../src/player-policy.js'

const ANDROID_WEBVIEW_UA = 'Mozilla/5.0 (Linux; Android 16; SM-S9280) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const IPADOS_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const DESKTOP_CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

test('Android WebView with a maybe native HLS verdict still prefers hls.js when MediaSource exists', () => {
  assert.equal(shouldPreferHlsJs({ hasMediaSource: true, hasManagedMediaSource: false, userAgent: ANDROID_WEBVIEW_UA }), true)
})

test('desktop Chrome without native HLS prefers hls.js when MediaSource exists', () => {
  assert.equal(shouldPreferHlsJs({ hasMediaSource: true, hasManagedMediaSource: false, userAgent: DESKTOP_CHROME_UA }), true)
})

test('iPhone Safari keeps native HLS even though ManagedMediaSource exists', () => {
  assert.equal(shouldPreferHlsJs({ hasMediaSource: false, hasManagedMediaSource: true, userAgent: IPHONE_UA }), false)
})

test('iPadOS desktop-class Safari keeps native HLS', () => {
  assert.equal(shouldPreferHlsJs({ hasMediaSource: true, hasManagedMediaSource: true, userAgent: IPADOS_DESKTOP_UA }), false)
})

test('without any MediaSource implementation there is no hls.js preference', () => {
  assert.equal(shouldPreferHlsJs({ hasMediaSource: false, hasManagedMediaSource: false, userAgent: ANDROID_WEBVIEW_UA }), false)
})

test('player attach routes through shouldPreferHlsJs instead of trusting canPlayType alone', () => {
  const source = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
  assert.match(source, /shouldPreferHlsJs/)
  assert.doesNotMatch(source, /if \(!useNativeHls &&/)
})
