import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { icon } from '../src/icons.js'

const player = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
const styles = readFileSync(new URL('../src/styles-player.css', import.meta.url), 'utf8')

function buttonTag(id) {
  const m = player.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`))
  assert.ok(m, `button #${id} exists`)
  return m[0]
}

test('web-full icon is a framed box with inward arrows, distinct from the outward fullscreen corners', () => {
  const webfull = icon('webfull', 20)
  const fullscreen = icon('fullscreen', 20)
  assert.match(webfull, /<rect /, 'webfull icon draws the frame rectangle')
  assert.notEqual(webfull, fullscreen)
  // enter/retreat pairs exist and differ from their enter icons
  assert.notEqual(icon('webfullExit', 20), webfull)
  assert.notEqual(icon('exitfull', 20), fullscreen)
  assert.notEqual(icon('webfullExit', 20), icon('exitfull', 20))
})

test('danmaku toggle carries a status badge and state-swapping label/title', () => {
  const tag = buttonTag('btnDm')
  assert.match(player, /id="btnDm"[^>]*>弹<i class="dm-badge"/, 'btnDm markup keeps the badge element')
  assert.match(tag, /aria-pressed="true"/)
  // applyDm syncs badge glyph, aria-label and title with the on/off state
  const apply = player.split('function applyDm() {')[1].split('function applyDmStyle()')[0]
  assert.match(apply, /关闭弹幕/)
  assert.match(apply, /打开弹幕/)
  assert.match(apply, /✓/)
  assert.match(apply, /⊘/)
  assert.match(apply, /\.title\s*=/, 'applyDm syncs the hover title too')
  assert.doesNotMatch(apply, /btnDm\.textContent\s*=/, 'applyDm must not wipe the badge element')
})

test('danmaku settings button keeps its gear badge at every width', () => {
  assert.match(buttonTag('btnDmSet'), /title="弹幕设置"/)
  assert.match(player, /id="btnDmSet"[^>]*>弹<i class="dm-badge">⚙<\/i>/)
  assert.doesNotMatch(styles, /\.dm-icon i \{[^}]*display:\s*none/)
})

test('off state turns the whole danmaku icon green', () => {
  assert.match(styles, /\.dm-icon\.off \{[^}]*color:\s*#16e09d/)
  assert.match(styles, /\.dm-badge \{[^}]*color:\s*#16e09d/)
})

test('fullscreen buttons swap to exit icons and labels while active', () => {
  const web = player.split('function setWebFull(on) {')[1].split('btnWebFull?.addEventListener')[0]
  assert.match(web, /退出网页全屏/)
  assert.match(web, /'webfullExit'/)
  assert.match(web, /'webfull'/)
  assert.match(web, /\.title\s*=/)

  const sync = player.split('function syncFullscreen() {')[1].split('document.addEventListener(\'fullscreenchange\'')[0]
  assert.match(sync, /退出全屏/)
  assert.match(sync, /'exitfull'/)
  assert.match(sync, /'fullscreen'/)
  assert.match(sync, /\.title\s*=/)
})

test('every control-bar button has a title matching its aria-label', () => {
  for (const id of ['btnPlay', 'btnNext', 'btnVol', 'btnDmSet', 'btnGear', 'btnPip', 'btnWebFull', 'btnFull', 'qualityInline']) {
    const tag = buttonTag(id)
    const label = tag.match(/aria-label="([^"]+)"/)?.[1]
    const title = tag.match(/title="([^"]+)"/)?.[1]
    assert.equal(title, label, `#${id} title matches aria-label`)
  }
  // dynamic label changes keep the title in sync
  assert.match(player, /btnPlay\.title\s*=/)
  assert.match(player, /btnVol\.title\s*=/)
})
