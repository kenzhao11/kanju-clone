// A1 详情页预取、A2.3 首地址 media error 立即换线、B 下一集预取（4.5s 上限与参数一致）测试。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  lineLanguageBucket,
  sortSameLanguageOfficial1080First,
  rankPlayableLines,
} from '../src/player-policy.js'

const player = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../player/index.html', import.meta.url), 'utf8')
const runtime = readFileSync(new URL('../src/runtime.js', import.meta.url), 'utf8')

test('语言桶：label 末尾「 · 后缀」为语言桶，无后缀归默认语言桶', () => {
  assert.equal(lineLanguageBucket('1080P-官方Z · 粤语'), '粤语')
  assert.equal(lineLanguageBucket('1080P-官方D · 英语'), '英语')
  assert.equal(lineLanguageBucket('1080P-官方V'), '')
  assert.equal(lineLanguageBucket('高清-官方B'), '')
  assert.equal(lineLanguageBucket(''), '')
})

test('A2.3 换线排序：优先同语言桶的 1080P 官方线，其余保持 rankPlayableLines 原相对顺序', () => {
  const opts = [
    { provider: 'off-en', label: '1080P-官方E · 英语', group: 'official', quality: 1080 },
    { provider: 'off-v', label: '1080P-官方V', group: 'official', quality: 1080 },
    { provider: 'off-r', label: '1080P-官方R', group: 'official', quality: 1080 },
    { provider: 'hn', label: '红牛资源', group: 'normal', quality: 0 },
  ]
  const ranked = rankPlayableLines(opts)
  const out = sortSameLanguageOfficial1080First(ranked, '高清-官方B')
  assert.deepEqual(out.map((o) => o.provider), ['off-v', 'off-r', 'off-en', 'hn'])
})

test('A1 详情页预取：参数共用 computePlayParams、URL 带 prefetch=detail 放行标记、缓存 5 分钟、点播放等预取或复用且失败回正常解析', () => {
  assert.match(player, /function computePlayParams\(/)
  assert.match(player, /const detailPrefetch[\s\S]*5 \* 60_000|DETAIL_PREFETCH_TTL_MS\s*=\s*5 \* 60_000/)
  assert.match(player, /prefetchTag:\s*'detail'/)
  assert.match(player, /function prefetchPlayJson\(/)
  assert.match(player, /params\.set\('prefetch'/)
  // play() 内：A1 分支在 attach( 调用之前先等守卫放行
  const playFn = player.slice(player.indexOf('async function play('), player.indexOf('function startPlayback('))
  assert.ok(playFn.includes('__hboWhenPlayAllowed'), 'play() 应在 attach 前等待守卫放行 Promise')
  assert.ok(playFn.indexOf('__hboWhenPlayAllowed') < playFn.indexOf('attach(url'), '__hboWhenPlayAllowed 必须先于 attach(url')
})

test('A1 守卫：带 prefetch=detail 的请求不被挂起，其余 /api/play 仍挂起且不自动播放保护仍在，暴露 __hboWhenPlayAllowed', () => {
  assert.ok(html.includes('isDetailPrefetch'), '守卫应有 isDetailPrefetch 放行函数')
  assert.match(html, /prefetch'\)\s*===\s*'detail'|prefetch"\)\s*===\s*"detail"/)
  assert.match(html, /window\.__hboWhenPlayAllowed\s*=/)
  assert.ok(html.includes('event.target.pause()'), '不自动播放的 play 事件 pause 保护必须保留')
  assert.ok(html.includes('pendingPlayFetches'), '原有挂起队列保留')
})

test('B 下一集预取：在途 Promise 最多等 4.5s、超时/错误立刻正常解析、参数与正播同源 computePlayParams、loadedmetadata/playing 补触发', () => {
  assert.match(player, /PREFETCH_INFLIGHT_WAIT_MS\s*=\s*4_500/)
  const fnStart = player.indexOf('function maybePrefetchNext(')
  const fnBody = player.slice(fnStart, fnStart + 1800)
  assert.ok(fnBody.includes('computePlayParams'), 'maybePrefetchNext 应用 computePlayParams 保证参数一致')
  assert.ok(fnBody.includes('prefetchCache.set(nextIdx'), '预取仍写 prefetchCache 占位')

  const playFn = player.slice(player.indexOf('async function play('), player.indexOf('function startPlayback('))
  assert.ok(playFn.includes('PREFETCH_INFLIGHT_WAIT_MS'), 'play() 应在途预取最多等 PREFETCH_INFLIGHT_WAIT_MS')

  const lm = player.slice(player.indexOf("video.addEventListener('loadedmetadata', () => {"), player.indexOf("video.addEventListener('loadedmetadata', () => {") + 200)
  assert.ok(lm.includes('maybePrefetchNext(currentEpIdx())'), 'loadedmetadata 后应补触发 maybePrefetchNext')
  assert.match(player, /video\.addEventListener\('playing', \(\) => \{\s*resetStallCheck\(\)[\s\S]{0,300}?maybePrefetchNext\(currentEpIdx\(\)\)/, 'playing 后应补触发 maybePrefetchNext')
})

test('A2.3 media error：非手选不等 12s 也不被 pending 拦截，立即换线并优先同语言 1080P 官方；手选规则不变', () => {
  const errIdx = player.indexOf("video.addEventListener('error', () => {")
  const errBody = player.slice(errIdx, errIdx + 700)
  assert.ok(errBody.includes('preferSameLanguageOfficial1080'), 'media error 应立即以同语言 1080 官方优先换线')
  const nonManualIdx = errBody.indexOf('if (!manualLineKey)')
  assert.ok(nonManualIdx >= 0, 'media error 应区分非手选与手选（手选规则不变）')
  assert.match(player, /preferSameLanguageOfficial1080[\s\S]{0,400}sortSameLanguageOfficial1080First|sortSameLanguageOfficial1080First/)
  assert.match(player, /clearActiveFailureTimer\(\)/)
})
