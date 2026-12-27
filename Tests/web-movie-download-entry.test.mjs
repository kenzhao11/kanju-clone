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

test('浏览器播放中只隐藏侧栏卡片下载按钮，App 壳侧栏保持原样且不加控制栏新按钮', async () => {
  const mod = await import('../src/episode-download.js')
  assert.equal(typeof mod.shouldHideSideCardDownload, 'function')
  assert.equal(typeof mod.shouldShowControlBarDownload, 'function')
  // 侧栏卡片下载按钮只在 browser + 播放中隐藏
  assert.equal(mod.shouldHideSideCardDownload('browser', true), true)
  assert.equal(mod.shouldHideSideCardDownload('browser', false), false, '播放前保持现状')
  assert.equal(mod.shouldHideSideCardDownload('ios-app', true), false)
  assert.equal(mod.shouldHideSideCardDownload('android-app', true), false)
  assert.equal(mod.shouldHideSideCardDownload('ios-app', false), false)
  assert.equal(mod.shouldHideSideCardDownload('android-app', false), false)
  // 控制栏新按钮只在 browser 显示
  assert.equal(mod.shouldShowControlBarDownload('browser'), true)
  assert.equal(mod.shouldShowControlBarDownload('ios-app'), false)
  assert.equal(mod.shouldShowControlBarDownload('android-app'), false)

  assert.match(player, /shouldShowControlBarDownload\(downloadHostKind\)/, '控制栏按钮按宿主类型显示')
  assert.match(player, /classList\.toggle\('web-dl-browser-host'/, '仅 browser 宿主给 body 加 web-dl-browser-host 类')
  assert.match(allCss, /body\.web-dl-browser-host\s+\.pw\.hbo-watching\s+\.pw-card\s+\.pw-acts\s+\[data-pw-act="dl"\]\s*\{[^}]*display:\s*none\s*!important/, '浏览器播放中侧栏卡片下载按钮 display:none !important')
  // 未隐藏加入片单按钮（只针对 dl）
  assert.doesNotMatch(allCss, /web-dl-browser-host[^{]*pw-card[^{]*data-pw-act="fav"/)
})

test('单条目直下防重复：排队/正在下提示并开列表，已下过只提示，直链待下载可重排', async () => {
  const mod = await import('../src/episode-download.js')
  assert.equal(typeof mod.directDownloadAction, 'function')
  assert.equal(mod.directDownloadAction('running'), 'busy')
  assert.equal(mod.directDownloadAction('queued'), 'busy')
  assert.equal(mod.directDownloadAction('done'), 'done')
  assert.equal(mod.directDownloadAction('handed-off'), 'start', '直链待下载允许重新排队')
  assert.equal(mod.directDownloadAction(''), 'start')

  assert.match(panelFn, /directDownloadAction\(dlTaskState\(/, 'direct 分支先查任务状态再决定动作')
  assert.match(directBranchText(panelFn), /'正在下载'/, '正在下/排队提示「正在下载」')
  assert.match(directBranchText(panelFn), /renderDownloadList\(/, '正在下/排队打开下载列表')
  assert.match(directBranchText(panelFn), /'已下载过'/, '已下过提示「已下载过」')
  assert.match(panelFn, /directStartingKeys/, '选目录在途期间防连点重入')
})

function directBranchText(src) {
  const start = src.indexOf("mode === 'direct'")
  return src.slice(start, src.indexOf('if (!downloadPanelEl)', start))
}

test('行为测试：连点两次直下只有一个任务，第二次走「正在下载」动作；直链待下载可重排', async () => {
  const { EpisodeDownloadQueue, directDownloadAction } = await import('../src/episode-download.js')
  let releaseFirst
  const gate = new Promise((resolve) => { releaseFirst = resolve })
  let runs = 0
  const queue = new EpisodeDownloadQueue({
    concurrency: 1,
    resolveSource: async () => ({ url: 'https://media.example/p.mp4', kind: 'file' }),
    downloadOne: async () => { runs += 1; await gate; return { size: 10 } },
  })
  // 与 player.js 相同的 dlTaskState + 在途锁语义：
  const inFlight = new Set()
  const clickDirect = () => {
    const epIdx = 0
    const task = queue.snapshot().find((t) => t.epIdx === epIdx)
    const taskState = task && ['queued', 'running', 'done', 'handed-off'].includes(task.status) ? task.status : ''
    const action = inFlight.has(epIdx) ? 'busy' : directDownloadAction(taskState)
    if (action !== 'start') return action
    inFlight.add(epIdx)
    queue.enqueue([{ key: 'showA:0', epIdx: 0, label: '正片' }])
    setTimeout(() => inFlight.delete(epIdx), 0)
    return 'start'
  }
  const first = clickDirect()
  const second = clickDirect()
  assert.equal(first, 'start')
  assert.equal(second, 'busy', '第二次连点识别为正在下载')
  assert.equal(queue.snapshot().length, 1, '队列里只有一个任务')
  releaseFirst()
  await queue.whenIdle()
  assert.equal(runs, 1, '实际只执行了一次下载')
  // handed-off 状态在队列层允许重排，重排后仍只占同 key 一条
  const t = queue.snapshot()[0]
  t.status = 'handed-off'
  assert.equal(directDownloadAction(t.status), 'start')
  queue.enqueue([{ key: 'showA:0', epIdx: 0, label: '正片' }])
  assert.equal(queue.snapshot().filter((x) => x.key === 'showA:0').length, 1)
})

test('控制栏布局契约：右组 margin-left:auto 推到最右，下载→设置→全屏依次排列，全屏永远最右', () => {
  // 非全屏/网页全屏/全屏共用同一组 flex 规则（只靠 CSS 布局，不改显示隐藏或事件）
  assert.match(cssPlayer, /\.pl\s+\.pl-btns\s*>\s*\.pl-btns-r\s*\{[^}]*margin-left:\s*auto\s*!important/)
  assert.match(cssPlayer, /\.pl\s+#plCtrl\s+\.pl-btns-r\s+#btnDownload\s*\{[^}]*order:\s*1\s*;/)
  assert.match(cssPlayer, /\.pl\s+#plCtrl\s+\.pl-btns-r\s+#btnGear\s*\{[^}]*order:\s*2\s*;[^}]*margin-left:\s*0\s*;/)
  assert.match(cssPlayer, /\.pl\s+#plCtrl\s+\.pl-btns-r\s+#btnFull\s*\{[^}]*order:\s*3\s*;[^}]*margin-right:\s*0\s*;/)
  // 不改原有点击/全屏逻辑与按钮显示隐藏规则
  assert.match(player, /btnFull\?\.addEventListener\('click'/)
})
