import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const css = read('src/styles-premium.css')
const playerJs = read('src/pages/player.js')

test('App 壳内单独放开 .pl-btns-m，浏览器端仍保持隐藏', () => {
  assert.match(css, /(?:^|\})\s*\.pl-btns-m\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/, '浏览器默认隐藏规则必须保留')
  assert.match(css, /body\.is-native-app\s+\.pl-btns\s+\.pl-btns-m\s*\{[^}]*display:\s*flex\s*!important/, '只在 body.is-native-app 下显示 .pl-btns-m')
})

test('App 壳内安卓与 iOS 注入的投屏按钮显式可见，弹幕开关和弹幕输入框不跟着露出', () => {
  assert.match(css, /body\.is-native-app\s+\.pl-btns-m\s+#androidCastBtn\s*\{[^}]*display:\s*inline-flex\s*!important/)
  assert.match(css, /body\.is-native-app\s+\.pl-btns-m\s+\[data-ios-cast\]\s*\{[^}]*display:\s*inline-flex\s*!important/)
  assert.match(css, /#btnDm[^}]*display:\s*none\s*!important/, '#btnDm 原有隐藏规则不能删')
  assert.doesNotMatch(css, /is-native-app[^}]*#btnDm\s*\{[^}]*display:\s*(?:block|inline-block|flex|inline-flex)/)
  assert.doesNotMatch(css, /is-native-app\s+\.pl-btns-m\s+\.dm-input\s*\{[^}]*display:\s*flex/)
})

test('全屏按钮仍在最右：DOM 顺序与 order 规则不变', () => {
  const mid = playerJs.indexOf('<div class="pl-btns-m">')
  const right = playerJs.indexOf('<div class="pl-btns-r">')
  const full = playerJs.indexOf('id="btnFull"')
  assert.ok(mid >= 0 && right > mid && full > right, '选集工具条容器顺序必须仍是 mid → right → btnFull')
  assert.match(css, /\.pl-btns-r\s+#btnFull\s*\{\s*order:\s*2\s*;?\s*\}/)
})

test('styles-premium.css 花括号成对闭合', () => {
  let depth = 0
  for (const ch of css) {
    if (ch === '{') depth++
    else if (ch === '}') depth--
    assert.ok(depth >= 0, '不能出现多余的右花括号')
  }
  assert.equal(depth, 0)
})
