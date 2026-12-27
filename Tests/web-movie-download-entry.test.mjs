import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

// 复现（Ken 2026-12-27）：网页版电影没有可用下载入口，剧集同样有问题。
// 实测根因（本地构建 + Chrome 静音复现，1440 与 390）：
// 1) styles-premium.css 把 .pw.hbo-detail .pw-card 永久 display:none !important，侧栏卡片 .pw-acts 下载按钮从不显示；
// 2) 播放前只有 .premium-detail-view 里的「下载」可见，播放中它随 .hbo-watching 隐藏，
//    而实际齿轮菜单 #plGear 里也没有「下载本集」（player-ctrl.js 未挂载到播放页），播放中无任何可见下载入口；
// 3) kj-pw-collapsed=1 或侧栏收起时同样没有可用入口；
// 4) 可下载条目只有 1 个（电影正片）时旧逻辑仍弹选集面板。

const player = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
const cssPlayer = readFileSync(new URL('../src/styles-player.css', import.meta.url), 'utf8')
const cssPremium = readFileSync(new URL('../src/styles-premium.css', import.meta.url), 'utf8')
const allCss = cssPlayer + '\n' + cssPremium

const ctrlHtml = player.slice(player.indexOf('<div class="pl-btns-r">'), player.indexOf('</div>', player.indexOf('<div class="pl-btns-r">')))
const panelFn = player.slice(player.indexOf('function openEpisodeDownloadPanel'), player.indexOf('/* ---------------- 播放主流程'))
const dlKeyBlock = player.slice(player.indexOf("key === 'dl'"), player.indexOf("key === 'dl'") + 900)

test('播放中控制栏有唯一可见的下载按钮 #btnDownload，复用 data-pw-act="dl" 委托', () => {
  assert.match(ctrlHtml, /id="btnDownload"/, '控制栏右侧需有下载按钮')
  assert.match(ctrlHtml, /id="btnDownload"[^>]*data-pw-act="dl"/, '下载按钮复用 data-pw-act=dl 走既有分发与 App 原生桥')
  const tag = ctrlHtml.slice(ctrlHtml.indexOf('id="btnDownload"') - 200, ctrlHtml.indexOf('id="btnDownload"') + 200)
  const label = tag.match(/aria-label="([^"]+)"/)?.[1]
  const title = tag.match(/title="([^"]+)"/)?.[1]
  assert.ok(label && title === label, '下载按钮 title 与 aria-label 一致')
  assert.ok(ctrlHtml.indexOf('id="btnDownload"') < ctrlHtml.indexOf('id="btnGear"'), '下载按钮在齿轮前，位置稳定')
  // 控制栏在 #player 内：播放前 .pw-stage 隐藏它（只留详情主视觉下载），播放中只显示它（不重复）
  const stageIdx = player.indexOf('class="pw-stage"')
  assert.ok(stageIdx >= 0 && player.indexOf('id="btnDownload"') > stageIdx && player.indexOf('id="btnDownload"') < player.indexOf('id="pwSide"'))
  // 没有任何 CSS 把新按钮藏起来
  assert.doesNotMatch(allCss, /#btnDownload\s*\{[^}]*display\s*:\s*none/)
})

test('侧栏卡片旧隐藏规则不破坏（不靠重复恢复 .pw-card 产生第二个下载按钮）', () => {
  assert.match(cssPremium, /\.pw\.hbo-detail \.pw-card[\s\S]*?display:\s*none\s*!important/)
})

test('单可下载条目直接下载不弹面板；多条目（含多版本电影）保持选集面板', async () => {
  const mod = await import('../src/episode-download.js')
  assert.equal(typeof mod.planEpisodeDownload, 'function', '提供可单测的下载规划函数 planEpisodeDownload')
  const oneMovie = [{ idx: 0, label: '正片' }]
  const multiMovie = [{ idx: 0, label: '正片' }, { idx: 1, label: '抢先版' }]
  const withPeikan = [{ idx: 0, label: '正片' }, { idx: 1, label: '陪看' }]
  const tv = [{ idx: 0, label: '第1集' }, { idx: 1, label: '第2集' }]

  const p1 = mod.planEpisodeDownload(oneMovie, mod.isDownloadableEpisode)
  assert.equal(p1.mode, 'direct')
  assert.deepEqual(p1.episodes.map((e) => e.idx), [0])

  const pp = mod.planEpisodeDownload(withPeikan, mod.isDownloadableEpisode)
  assert.equal(pp.mode, 'direct', '排除陪看后只剩 1 个条目也应直接下')

  const p2 = mod.planEpisodeDownload(multiMovie, mod.isDownloadableEpisode)
  assert.equal(p2.mode, 'panel')
  assert.equal(p2.episodes.length, 2)

  const pt = mod.planEpisodeDownload(tv, mod.isDownloadableEpisode)
  assert.equal(pt.mode, 'panel')
  assert.equal(pt.episodes.length, 2)

  // 面板函数接线：direct 分支不展开 panel.hidden=false，panel 分支渲染过滤后的列表
  assert.match(panelFn, /planEpisodeDownload\(eps,\s*isDownloadableEpisode\)/)
  const directIdx = panelFn.indexOf("mode === 'direct'")
  assert.ok(directIdx >= 0, '存在单条直下分支')
  const directBlock = panelFn.slice(directIdx, panelFn.indexOf('panel.hidden = false'))
  assert.ok(directBlock.includes('startDownloadTasks('), '单条分支直接触发下载队列')
  assert.ok(!directBlock.includes('panel.hidden = false'), '单条分支不得展开选集面板')
  assert.match(panelFn, /downloadable\.map\(row\)/, '多条面板只列可下载条目')
})

test('未登录门控保持在入口最前；原生 App 下载分支与线路排序未改', () => {
  const loginIdx = panelFn.indexOf('登录后才能下载本集')
  const directIdx = panelFn.indexOf("mode === 'direct'")
  assert.ok(loginIdx >= 0 && directIdx > loginIdx, '未登录先弹登录提示与登录框，再谈直接下载')
  assert.match(panelFn, /localStorage\.getItem\('kj-auth-token'\)/)
  assert.match(panelFn, /document\.querySelector\('\[data-action="login"\]'\)\?\.click\(\)/)

  // App 原生与选线顺序沿用原实现
  assert.match(dlKeyBlock, /iosDownloadMessage/)
  assert.match(dlKeyBlock, /detectDownloadHost\(\) === 'android-app'/)
  assert.match(player, /rankDownloadLines\(lineOptions\(/)
})

test('单条直下与面板开始按钮共用同一段选目录→入队逻辑，且保持点击手势内先选目录再入队', () => {
  const startHandler = player.slice(player.indexOf("startBtn.addEventListener('click'"))
  const pickAt = startHandler.indexOf('pickDownloadDirectory(window)')
  const enqueueAt = startHandler.indexOf('queue.enqueue(')
  assert.ok(pickAt >= 0 && enqueueAt > pickAt, '先选目录拿到写权限再入队')
})
