import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const css = read('src/styles-premium.css')
const playerHbo = read('src/player-hbo.js')
const playerJs = read('src/pages/player.js')

const mobileStart = css.indexOf('@media (max-width: 639px)')
const desktopCss = css.slice(0, mobileStart)

test('详情页选集不再用海报/剧照缩略图，改纯集数格子', () => {
  assert.doesNotMatch(playerHbo, /ep-thumb/)
  assert.doesNotMatch(playerHbo, /decorateEpisodes|watchEpisodeLists|episodeStills|episodePosterURL/)
  assert.doesNotMatch(css, /\.ep-thumb\b/)
  // 桌面详情：紧凑纯文字格子
  assert.match(desktopCss, /\.hbo-detail:not\(\.hbo-watching\) \.pw-eplist \{\s*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(112px,\s*1fr\)\)/)
  assert.match(desktopCss, /\.hbo-detail:not\(\.hbo-watching\) \.pw-eplist \.ep,[\s\S]*?justify-content:\s*center/)
})

test('手机详情选集为纯集数格子（不是带缩略图的一列列表）', () => {
  const mobile = css.slice(mobileStart)
  assert.match(mobile, /\.hbo-detail \.pw-eplist,[\s\S]*?grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(92px,\s*1fr\)\)\s*!important/)
  const epRule = mobile.match(/\.hbo-detail \.pw-eplist \.ep,[\s\S]*?\{([^}]*)\}/)
  assert.ok(epRule)
  assert.match(epRule[1], /min-height:\s*44px/)
  assert.match(epRule[1], /justify-content:\s*center/)
  assert.match(epRule[1], /text-align:\s*center/)
})

test('选集点击仍走 [data-ep] 委托切集，播放逻辑未改', () => {
  assert.match(playerJs, /closest\('\[data-ep\]'\)[\s\S]*?void play\(Number\(epBtn\.dataset\.ep\)\)/, '点击 [data-ep] 必须切集')
  assert.match(playerJs, /pwEpList[\s\S]*?data-ep="\$\{e\.idx\}"/, '侧栏选集按钮仍由 player.js 渲染 data-ep')
})
