import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const shell = read('src/shell.js')
const home = read('src/pages/home.js')
const playerHbo = read('src/player-hbo.js')
const playerJs = read('src/pages/player.js')
const mine = read('src/pages/mine.js')
const store = read('src/download-store.js')
const css = read('src/styles-premium.css')
const iosDoc = read('evidence/web-premium/阶段1_web-premium.md')
const iosBootstrap = read('ios/ZhuijuAI/AppBootstrap.js')
const androidBootstrap = read('android/app/src/phone/assets/app-bootstrap.js')

test('详情「更多 → 换源」实际触发原播放器的 [data-line] 选择逻辑', () => {
  assert.doesNotMatch(playerHbo, /class="premium-line-option"[^>]*data-line=/, '换源弹层按钮不能自带 data-line 造成重复触发')
  assert.match(playerHbo, /data-premium-line-key=/, '按钮应携带原始 lineKey')
  const fn = playerHbo.slice(playerHbo.indexOf('function selectPremiumLine'), playerHbo.indexOf('function wireDetailActions'))
  assert.match(fn, /guard\.allow\s*=\s*true/, '选线前需放行详情守卫')
  assert.match(fn, /#lineList \.pl-line/, '需定位原播放器线路按钮')
  assert.match(fn, /\.click\(\)/, '需点击原 [data-line] 按钮触发 play(currentEpIdx(), true, lineKey)')
  assert.match(playerJs, /event\.target\.closest\('\[data-line\]'\)[\s\S]*?play\(currentEpIdx\(\), true, line\.dataset\.line\)/, '原播放器 selection 委托仍在')
})

test('线路名称从原始标签生成，不再解析已被改写的显示文本', () => {
  const fn = playerHbo.slice(playerHbo.indexOf('function lineSheetHTML'), playerHbo.indexOf('function selectPremiumLine'))
  assert.match(fn, /dataset\.hboRaw \|\|/, '换源弹层需优先使用原始线路标签')
})

test('我的下载持久化目录句柄和下载记录，接入 EpisodeDownloadQueue，重进自动显示', () => {
  assert.match(store, /indexedDB\.open/, '需持久化到 IndexedDB')
  assert.match(mine, /getSaved\('directory'\)/, '需读取已保存的下载目录句柄')
  assert.match(mine, /setSaved\('directory', dir\)/, '需保存下载目录句柄')
  assert.match(store, /listDownloadRecords|upsertDownloadRecord/, '需读写已下载记录')
  assert.match(mine, /restoreDownloads\(\)/, '进入页面自动恢复下载列表')
  assert.match(mine, /EpisodeDownloadQueue/, '需接入下载队列')
  assert.match(mine, /openLocalPlayer\(picked\)/, '点已下载项进入全屏离线播放页')
  assert.match(mine, /local:\s*'1'/, '离线播放入口需标记本地源')
  assert.doesNotMatch(mine, /minePlayer|playLocalFile\(/, '不再在「我的」页底部开小窗')
  assert.doesNotMatch(mine, /点「打开本地目录」即可查看/, '不应再要求每次重新打开目录')
  assert.match(playerHbo, /noteDownloadIntent/, '详情下载入口需写入下载记录')
  assert.match(playerJs, /getSaved\('directory'\)/, '播放器下载页需复用已授权下载目录')
  assert.match(playerJs, /setSaved\('directory', downloadDirHandle\)/, '播放器选择目录后需持久化句柄')
  assert.match(playerJs, /upsertDownloadRecord\(/, '队列任务状态需持久化到我的下载')
  assert.match(playerJs, /showId:\s*show\.id/, '下载任务需存片名 ID 供我的页续下')
})

test('头像 SVG 单色无渐变，theme-color 使用规范背景色', () => {
  const svg = shell.slice(shell.indexOf('const AVATAR_SVG'), shell.indexOf('const esc'))
  assert.doesNotMatch(svg, /Gradient|stop-color/, '头像不得含渐变')
  assert.doesNotMatch(svg, /#f3e4c6|#8fb8ae|#33414d|#111820|#1a222a|#0d1216/, '头像不得含彩色/多色填充')
  assert.match(shell, /resolved === 'light' \? '#F5F5F7' : '#0B0B0F'/, 'theme-color 需与规范 token 一致')
})

test('网页字号仅使用 12/14/16/20/28/48', () => {
  const sizes = [...new Set([...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => m[1]))].sort((a, b) => Number(a) - Number(b))
  assert.deepEqual(sizes, ['12', '14', '16', '20', '28', '48'], `出现非规范字号: ${sizes.join(',')}`)
})

test('播放器设置菜单隐藏技术项（P2P/画质增强/更多设置/1.00）', () => {
  assert.match(css, /#plGear \.pg-row:has\(\[data-pg-switch='enhance'\]\)[\s\S]*?display:\s*none\s*!important/, '需隐藏画质增强')
  assert.match(css, /#plGear \.pg-row:has\(\[data-pg-switch='p2p'\]\)/, '需隐藏 P2P 共享加速')
  assert.match(css, /#plGear #pgRate\s*\{\s*display:\s*none\s*!important/, '需隐藏常驻 1.00')
})

test('动态文本与属性统一转义，避免目录数据注入 HTML', () => {
  assert.doesNotMatch(shell, /\$\{show\.title\}|\$\{show\.badge\}|\$\{title\}/, 'shell 动态文本需 esc()')
  assert.doesNotMatch(shell, /\?id=\$\{show\.id\}/, 'shell 链接参数需编码')
  assert.match(shell, /const src = esc\(show\?\.backdrop \|\| show\?\.poster \|\| fb\)/, '图片 src 需转义')
  assert.doesNotMatch(home, /\$\{day\.weekday_label\}|\$\{row\.title\}/, 'home 动态文本需 esc()')
})

test('桌面隐藏底栏，仅窄屏显示四等宽底栏', () => {
  assert.match(css, /\.tabbar\s*\{\s*display:\s*none\s*!important;\s*\}/, '桌面必须隐藏底栏')
  const mobile = css.slice(css.indexOf('@media (max-width: 1099px)'))
  assert.match(mobile, /\.tabbar\s*\{[\s\S]*?display:\s*grid\s*!important;/, '窄屏显示底栏')
  assert.match(mobile, /grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/, '手机底栏四等宽')
})

test('App 原生入口关系与代码一致，且网页事件不阻断原生监听', () => {
  assert.match(iosBootstrap, /data-ios-mine-tab[\s\S]*?postNative\(\{ action: 'myDownloads' \}\)/, 'iOS 底栏「我的」打开原生下载列表')
  assert.match(androidBootstrap, /data-android-mine-tab[\s\S]*?openMinePage\(\)/, 'Android 底栏「我的」打开原生「我的」页')
  assert.match(iosDoc, /myDownloads/, '自查表需如实描述 iOS 底栏入口')
  assert.match(iosDoc, /openMinePage\(\)/, '自查表需如实描述 Android 底栏入口')
  const nativeGuard = shell.slice(shell.indexOf("if (isNativeHost() && (a === 'open-downloads'"), shell.indexOf("if (a === 'drawer')"))
  assert.doesNotMatch(nativeGuard, /preventDefault|stopPropagation|stopImmediatePropagation/, 'App 内网页动作直接返回，不阻断原生监听')
})
