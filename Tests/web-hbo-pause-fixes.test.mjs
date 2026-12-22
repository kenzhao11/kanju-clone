import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const home = read('src/pages/home.js')
const shell = read('src/shell.js')
const runtime = read('src/runtime.js')
const player = read('src/pages/player.js')
const playerHbo = read('src/player-hbo.js')
const playerHtml = read('player/index.html')
const playerCss = read('src/styles-player.css')

test('暂停后详情页继续显示播放器：使用独立 hbo-watching 标记而非 is-playing', () => {
  assert.match(playerHbo, /hbo-watching/, 'player-hbo 必须在首次 playing 后置上独立标记')
  assert.match(playerHbo, /addEventListener\('playing'/, 'player-hbo 必须监听 video playing')
  assert.doesNotMatch(playerCss, /\.hbo-detail(?:\.is-playing|:not\(\.is-playing\))/, '详情页显隐不能依赖会随暂停消失的 is-playing')
  assert.match(playerCss, /\.hbo-detail:not\(\.hbo-watching\) \.pw-stage\s*\{[^}]*display:\s*none\s*!important/, '未观看时才隐藏舞台')
  assert.match(playerCss, /\.hbo-detail\.hbo-watching \.pw-stage\s*\{[^}]*display:\s*block/, '已观看后暂停/缓冲仍显示舞台')
})

test('桌面首页不直接请求 workers.dev home-feed，且先渲染可用内容再补全', () => {
  assert.doesNotMatch(home, /proxyHomeFeed\(/, 'home.js 不应继续使用直连 workers.dev 的 proxyHomeFeed')
  assert.match(home, /\/api\/home-feed\?v=5/, '家页应走同源 /api/home-feed')
  assert.match(home, /loadQuickRails|quickRails/, '首页应并行加载快速 rails，不等慢 home-feed 才出内容')
  // runtime.js 为红线文件，必须与 main 基线 c0d79ed 字节一致（换行归一后 sha256）
  const runtimeSha = createHash('sha256').update(runtime.replace(/\r\n/g, '\n')).digest('hex')
  assert.equal(runtimeSha, '6cb8314525351dbbe3c62368f7faf2bf70887e6f85c7927f6d4930c75068c099', 'runtime.js 保持不改')
})

test('详情页在用户放行前不提前发 /api/play，点击播放不重复请求', () => {
  assert.match(playerHtml, /guardPlayFetch|pendingPlayFetches|__hboReleasePlay/, '详情守卫需拦截首次 /api/play 直到用户放行')
  assert.match(playerHbo, /hbo-watching/, '播放按钮首次点击由独立标记识别')
  assert.match(playerHtml, /\/api\/play/, '拦截目标需为 /api/play')
})

test('手机端自动切线路提示只保留播放器内一份，底部导航不遮选集', () => {
  assert.match(playerHbo, /playStatus/, 'player-hbo 需比对 playStatus')
  assert.match(playerHbo, /toast/, 'player-hbo 需处理重复 toast')
  assert.match(playerCss, /@media \(max-width: 1099px\)[\s\S]*hbo-detail\.hbo-watching \.pw-grid[\s\S]*padding-bottom:\s*calc\([^)]*safe-area-inset-bottom/, '手机播放态需为底部导航留间距')
})

test('已跳过片头提示位于播放器画面内', () => {
  assert.match(playerHbo, /pl-picture/, 'player-hbo 需把 toast 移入播放器画面')
  assert.match(playerCss, /\.pl-picture \.toast\s*\{[^}]*position:\s*absolute/, '播放器内 toast 需绝对定位在画面内')
})

test('首页图片失败一律回退到占位 SVG，hero 不二次加载失败海报', () => {
  const hero = home.slice(home.indexOf('function heroSlideHTML'), home.indexOf('function renderHero'))
  assert.match(hero, /onerror="[^"]*dataset\.fallback/, 'hero onerror 应直接退回 SVG 占位')
  assert.doesNotMatch(hero, /this\.src=this\.dataset\.poster\|\|this\.dataset\.fallback/, 'hero 不能先重试可能同样失败的海报 URL')
  assert.match(shell, /posterArt[\s\S]*onerror=/, '海报卡需保留 onerror 回退')
  assert.match(shell, /posterArt[\s\S]*referrerpolicy="no-referrer"/, '海报图片需 no-referrer 避免图源防盗链失败')
})

test('详情页剧集卡片不截断长集名，桌面和手机允许完整换行', () => {
  assert.match(playerCss, /\.hbo-detail:not\(\.hbo-watching\) \.pw-eplist\s*\{[^}]*minmax\((2[0-9]{2}|1[89][0-9])px/, '桌面详情剧集卡片需加宽')
  assert.match(playerCss, /\.hbo-detail:not\(\.hbo-watching\) \.pw-eplist \.ep[\s\S]*?white-space:\s*normal/, '详情卡允许换行')
  const detailEpRule = playerCss.slice(playerCss.indexOf('.hbo-detail:not(.hbo-watching) .pw-eplist .ep,') || playerCss.indexOf('.hbo-detail:not(.hbo-watching) .pw-eplist .ep'))
  assert.doesNotMatch(detailEpRule.slice(0, 500), /text-overflow:\s*ellipsis|line-clamp/, '长集名不能省略截断')
  assert.match(playerCss, /\.hbo-detail\.hbo-watching \.pw-eplist \.ep[\s\S]*?white-space:\s*normal/, '播放侧栏长集名也需完整换行')
})

test('换源列表不在默认视口截断，手机和桌面都能看到/滚动到全部线路', () => {
  assert.match(playerCss, /\.pl-line-list\s*\{[^}]*overflow:\s*auto/, '换源弹层需可滚动查看全部线路')
  assert.match(playerCss, /\.pl-line-list\s*\{[^}]*max-height:\s*(?!280px)/, '换源弹层不能固定 280px 遮住后面线路')
  assert.match(playerCss, /\.pl-lines\s*\{[^}]*max-height:\s*calc\(100% - 56px\)/, '换源弹层高度需限制在播放器内')
  assert.match(playerCss, /\.pl-lines \.pl-line-list\s*\{[^}]*max-height:\s*none[^}]*overflow:\s*auto/, '弹层内列表需在剩余高度内滚动到全部线路')
})
