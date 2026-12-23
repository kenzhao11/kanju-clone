import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const css = read('src/styles-premium.css')
const playerJs = read('src/pages/player.js')
const playerHbo = read('src/player-hbo.js')
const home = read('src/pages/home.js')
const shell = read('src/shell.js')

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '')
}

function depthAt(text, marker) {
  const clean = stripComments(text)
  const pos = clean.indexOf(marker)
  assert.ok(pos >= 0, `未找到 ${marker}`)
  let depth = 0
  for (const ch of clean.slice(0, pos)) {
    if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
  }
  return depth
}

test('styles-premium 括号闭合，桌面高级版详情/片库样式在 1440 生效', () => {
  const clean = stripComments(css)
  let depth = 0
  for (const ch of clean) {
    if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
    assert.ok(depth >= 0, '出现多余的 }')
  }
  assert.equal(depth, 0, 'styles-premium.css 花括号必须成对闭合')
  assert.equal(depthAt(css, '.premium-detail-copy {'), 0, '桌面详情头样式不能落在 max-width 媒体查询内')
  assert.equal(depthAt(css, '.library-filters {'), 0, '桌面片库筛选样式不能落在 max-width 媒体查询内')
})

test('桌面详情头有正式样式，旧信息卡去掉导演/主演/热度且按钮收口', () => {
  assert.match(css, /\.premium-detail-copy\s*\{[^}]*padding:\s*128px var\(--pad-x\) 56px/)
  assert.match(css, /\.premium-title-text\s*\{[^}]*font-size:\s*48px/)
  assert.match(css, /\.pw\.hbo-detail \.pw-card[\s\S]*?display:\s*none\s*!important/)
  assert.doesNotMatch(playerJs, /ACT_BTN\('line', 'swap', '换源'\)/, '旧信息卡不再出现换源按钮')
  assert.doesNotMatch(playerJs, /ACT_BTN\('cast', 'tv', '投屏'\)/, '旧信息卡不再出现投屏按钮')
  assert.doesNotMatch(playerJs, /ACT_BTN\('share', 'share', '分享'\)/, '旧信息卡不再出现分享按钮')
  assert.doesNotMatch(playerJs, /\$\{esc\(heatText\)\}<i>·<\/i>/, '旧信息卡不再显示热度')
  assert.doesNotMatch(playerJs, /<span>导演<\/span>/, '旧信息卡不再显示导演表')
  assert.doesNotMatch(playerJs, /<span>主演<\/span>/, '旧信息卡不再显示主演表')
  assert.match(playerHbo, /<span>换个播放源<\/span>/, '更多菜单使用「换个播放源」')
  assert.doesNotMatch(playerHbo, /<span>换源<\/span>/, '更多菜单不出现「换源」字样')
  assert.doesNotMatch(playerHbo, /openPremiumSheet\(root, '换源'/, '线路弹层标题不出现「换源」字样')
})

test('前端对 /api/play 502 自动重试一次，失败提示「暂时播不了，点此重试」', () => {
  assert.match(playerHbo, /function installPlayFetchRetry|installPlayFetchRetry/, '需安装 /api/play 502 重试包装')
  assert.match(playerHbo, /status\s*!==\s*502|status\s*===\s*502/, '需判断 502')
  assert.match(playerHbo, /clone\(\)\.json\(\)/, '需读取 502 JSON 的 retryable 避免与 runtime 重复重试')
  assert.match(playerHbo, /暂时播不了，点此重试/, '二次失败显示明确重试文案')
  assert.match(playerHbo, /data-hbo-retry-play|hboRetryPlay/, '重试文案需可点击')
})

test('详情点播放立即显示播放器并滚动到视口，不等 video playing', () => {
  const fn = playerHbo.slice(playerHbo.indexOf('function wireDetailActions'), playerHbo.indexOf('function paintDetailInfo'))
  assert.match(fn, /classList\.add\('hbo-watching'\)/, '点播放需先进入播放态显示播放器')
  assert.match(fn, /scrollIntoView/, '点播放需把播放器滚到视口内')
  assert.match(css, /\.hbo-detail\.hbo-watching \.pw-grid\s*\{[^}]*scroll-margin-top/, '滚动需避让固定顶栏')
})

test('桌面片库筛选为胶囊按钮并有选中态，标题留出顶栏间距，片库去掉返回首页', () => {
  assert.match(css, /\.lib-filter\s*\{[^}]*border-radius:\s*999px/, '筛选按钮为胶囊')
  assert.match(css, /\.lib-filter\.on\s*\{[^}]*background:\s*var\(--accent-soft\)[^}]*border-color:\s*var\(--accent\)/, '筛选有选中态')
  assert.match(css, /\.hbo-home \.browse\s*\{[^}]*padding:\s*96px var\(--pad-x\) 72px/, '片库标题与固定顶栏留出间距')
  const shellFn = home.slice(home.indexOf('function browseShellHTML'), home.indexOf('function browseGridFill'))
  assert.match(shellFn, /library\s*\?\s*''\s*:\s*`<button[^`]*返回首页/, '片库视图不渲染返回首页按钮')
})

test('片库对 placeholder-poster 视为无海报，同名有真实海报时丢弃占位重复项', () => {
  assert.match(home, /placeholder-poster\\.svg/i, '识别占位海报 URL')
  assert.match(home, /function isPlaceholderPoster|const isPlaceholderPoster/, '需定义占位海报判断')
  assert.match(home, /function dropPlaceholderDuplicates|const dropPlaceholderDuplicates/, '需定义同名占位重复项过滤')
  const feed = home.slice(home.indexOf('function feedShow'), home.indexOf('function normalizeItem'))
  assert.match(feed, /isPlaceholderPoster\(r\.poster\)/, 'feedShow 不把占位图当真实海报')
  const load = home.slice(home.indexOf('async function loadBrowseItems'), home.indexOf('async function loadBrowsePage'))
  assert.match(load, /dropPlaceholderDuplicates\(/, '片库加载需过滤占位重复项')
})

test('顶栏历史与搜索入口存在且不指向 404', () => {
  assert.match(shell, /\{\s*label:\s*'历史',\s*href:\s*u\('\/library\/history\/'\)\s*\}/, '顶栏历史指向 /library/history/')
  assert.match(shell, /data-action="search-open"/, '顶栏搜索按钮存在')
  assert.match(shell, /location\.href\s*=\s*u\('\/'\)\s*\+\s*'\?search=1'/, '无搜索层时跳首页搜索层')
})
