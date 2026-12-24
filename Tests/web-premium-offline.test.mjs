import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const mine = read('src/pages/mine.js')
const player = read('src/pages/player.js')
const playerHbo = read('src/player-hbo.js')
const playerLocal = read('src/player-local.js')
const playerHtml = read('player/index.html')
const css = read('src/styles-premium.css')

test('我的下载点击条目进入全屏播放页，不再在「我的」页底部开小窗', () => {
  assert.match(mine, /function localPlayerUrl\(item\)/)
  assert.match(mine, /params = new URLSearchParams\(\{[\s\S]*?local: '1'/)
  assert.match(mine, /file: item\.fileName/)
  assert.match(mine, /title: item\.title/)
  assert.match(mine, /label: item\.episode/)
  assert.match(mine, /location\.href = localPlayerUrl\(item\)/)
  assert.match(mine, /openLocalPlayer\(picked\)/)
  assert.doesNotMatch(mine, /minePlayer|playLocalFile\(/)
  assert.match(playerHtml, /src="\/src\/player-local\.js"[\s\S]*?src="\/src\/pages\/player\.js"/, '本地源桥需在 player.js 之前加载')
})

test('下载记录保存海报 URL 与文件大小', () => {
  assert.match(player, /poster: show\.poster_hd \|\| show\.poster \|\| ''/, '播放页下载完成记录需保存海报（优先高清）')
  assert.match(player, /size: task\.result\?\.size \|\| 0/, '播放页下载记录需保存大小')
  assert.match(mine, /poster: task\.poster \|\| existing\?\.poster \|\| ''/, '我的页续下完成需保留海报')
  assert.match(playerHbo, /poster: safeImageUrl\(document\.getElementById\('video'\)\?\.getAttribute\('poster'\) \|\| ''\)/, '下载意图记录需保存海报')
})

test('我的下载条目显示海报缩略图/首字占位、片名、集数和文件大小', () => {
  assert.match(mine, /class="mine-dl-thumb"/)
  assert.match(mine, /class="mine-dl-ph">\$\{esc\(initial\)\}/, '无海报/断网时显示片名首字占位')
  assert.match(mine, /<img src="\$\{esc\(item\.poster\)\}"/)
  assert.match(mine, /function formatSize\(bytes\)/)
  assert.match(mine, /const detail = \[item\.episode, sizeText, stateText\]\.filter\(Boolean\)\.join\(' · '\)/)
  assert.match(mine, /event\.target\.closest\('\.mine-dl-thumb'\)\) event\.target\.remove\(\)/, '海报断网加载失败时移除图片露出首字占位')
  assert.match(css, /\.mine-download-item \.mine-dl-thumb[\s\S]*?width:\s*48px;[^}]*height:\s*64px/)
  assert.match(css, /\.mine-download-item \.mine-dl-thumb img[\s\S]*?object-fit:\s*cover/)
})

test('离线播放页只拦截片源接口：按本地文件生成 blob，且遵守详情守卫', async () => {
  const code = playerLocal.replace(/^import .*$/m, '')
  const listeners = new Map()
  const signal = new AbortController()
  const guard = { enabled: true, allow: false }
  const dir = {
    async *entries() {
      yield ['movie.mp4', { kind: 'file', async getFile() { return { name: 'movie.mp4', size: 123 } } }]
    },
  }
  function FakeURL(raw, base) { return new URL(raw, base) }
  FakeURL.createObjectURL = (file) => `blob:test-${file.name}`
  const context = {
    location: { search: '?local=1&id=show-1&ep=2&file=movie.mp4&title=%E6%B5%8B%E8%AF%95%E7%89%87&label=%E7%AC%AC3%E9%9B%86&poster=https%3A%2F%2Fcdn%2Fp.jpg', href: 'http://local.test/player/' },
    window: { __hboDetailGuard: guard, fetch: async () => { throw new Error('should not hit network') } },
    getSaved: async () => dir,
    document: { addEventListener() {} },
    URL: FakeURL,
    URLSearchParams,
    Response,
    DOMException,
    AbortController,
    setInterval,
    clearInterval,
  }
  context.window.window = context.window
  vm.runInNewContext(code, context)
  const fetchLocal = context.window.fetch
  const health = await (await fetchLocal('https://kanju-api.test/api/health')).json()
  assert.equal(health.ok, true)
  const show = await (await fetchLocal('https://kanju-api.test/api/show?id=show-1&v=live')).json()
  assert.equal(show.title, '测试片')
  assert.equal(show.poster, 'https://cdn/p.jpg')
  assert.equal(show.episodes[0].label, '第3集')
  let settled = false
  const playPromise = fetchLocal('https://kanju-api.test/api/play?show=show-1&ep=2', { signal: signal.signal })
    .then((r) => r.json())
    .then((j) => { settled = true; return j })
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(settled, false, '未点播放前本地 /api/play 也应保持挂起')
  guard.allow = true
  const play = await playPromise
  assert.equal(play.url, 'blob:test-movie.mp4')
  assert.equal(play.kind, 'mp4')
  assert.equal(play.provider, 'local')
})

test('离线播放页非本地模式不接管 fetch', () => {
  const code = playerLocal.replace(/^import .*$/m, '')
  const native = async () => 'native'
  const context = {
    location: { search: '', href: 'http://local.test/player/' },
    window: { fetch: native },
    getSaved: async () => null,
    document: { addEventListener() {} },
    URL,
    URLSearchParams,
    Response,
    DOMException,
    AbortController,
    setInterval,
    clearInterval,
  }
  context.window.window = context.window
  vm.runInNewContext(code, context)
  assert.equal(context.window.fetch, native)
})
