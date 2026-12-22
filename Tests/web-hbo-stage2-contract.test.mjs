import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const home = read('src/pages/home.js')
const shell = read('src/shell.js')
const styles = read('src/styles.css')
const player = read('src/pages/player.js')
const playerHbo = read('src/player-hbo.js')
const playerCss = read('src/styles-player.css')
const playerHtml = read('player/index.html')

test('首页 hero 轮播的圆点在 hero 内部，且内容行不再用负 margin 压住标题', () => {
  const hero = home.slice(home.indexOf('<section class="hbo-hero"'), home.indexOf('</section>', home.indexOf('<section class="hbo-hero"')))
  assert.match(hero, /hero-dots/)
  assert.doesNotMatch(styles, /\.hbo-rows\s*\{[^}]*margin-top:\s*-/)
})

test('首页 hero 简介在手机上限制为 2 行', () => {
  assert.match(styles, /\.hero-desc\s*\{[^}]*-webkit-line-clamp:\s*2/)
  const mobile = styles.slice(styles.indexOf('@media (max-width: 639px)'))
  assert.match(mobile, /\.hero-desc\s*\{[^}]*max-height:\s*calc\(1\.65em \* 2\)/)
})

test('详情页保留 .pw-tabs 在 DOM，但未播放详情态视觉隐藏，避免和 hero 投屏按钮重复', () => {
  assert.match(player, /class="pw-tabs"/)
  assert.match(player, /data-pw-tab="cast"/)
  assert.match(playerCss, /\.hbo-detail:not\(\.hbo-watching\) \.pw-tabs\s*\{[^}]*display:\s*none\s*!important/)
  assert.match(playerHbo, /data-hbo-play/)
  assert.match(playerHbo, /hbo-cast-back/)
})

test('player.js 保持未改播放逻辑，player-hbo 只重排展示', () => {
  assert.match(player, /setBackdrop\(document\.querySelector\('\.pw-detail-bg'\), detailBackdrop\)/)
  assert.doesNotMatch(playerHbo, /resolvePlay\(|from '\.\/runtime\.js'.*resolvePlay/)
  assert.match(playerHtml, /__hboDetailGuard/)
  assert.match(playerHtml, /addEventListener\('touchstart', allowPlayFrom, true\)/)
  assert.match(playerHtml, /addEventListener\('click', allowPlayFrom, true\)/)
})

test('历史 / 下载 / 片单 / 会话记录统一使用 HBO 顶栏和页面样式', () => {
  for (const rel of ['src/pages/history.js', 'src/pages/download.js', 'src/pages/playlists.js', 'src/pages/sessions.js']) {
    const src = read(rel)
    assert.match(src, /hbo:\s*true/, rel + ' 使用 HBO 顶栏')
    assert.match(src, /hbo-subpage/, rel + ' 标记 HBO 子页面')
  }
  assert.match(shell, /export function hboTopbar/)
  assert.match(shell, /data-action="account-toggle"/)
  assert.match(shell, /data-action="search-open"/)
})
