import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const css = read('src/styles-premium.css')
const home = read('src/pages/home.js')
const playerHbo = read('src/player-hbo.js')

const mobile = css.slice(css.indexOf('@media (max-width: 639px)'))

test('手机底栏选中态只用紫色图标+文字，去掉金/棕底框', () => {
  const block = css.slice(css.indexOf('选中态只保留'), css.indexOf('键盘聚焦才显示'))
  assert.match(block, /html\[data-theme\] body \.tabbar \.tab\.on[\s\S]*?background:\s*transparent\s*!important/)
  assert.match(block, /html\[data-theme\] body \.tabbar \.tab\.on[\s\S]*?box-shadow:\s*none\s*!important/)
  assert.match(block, /html\[data-theme\] body \.tabbar \.tab\.on[\s\S]*?color:\s*var\(--accent\)\s*!important/)
  assert.match(block, /\.tabbar \.tab\.on \.tb-ico[\s\S]*?color:\s*var\(--accent\)\s*!important/)
  assert.match(block, /\.tabbar \.tab\.on \.tb-label[\s\S]*?color:\s*var\(--accent\)\s*!important/)
})

test('手机底栏 focus-visible 为紫色细描边，点击后不显示', () => {
  assert.match(css, /\.tabbar \.tab:focus:not\(:focus-visible\)\s*\{[^}]*outline:\s*none\s*!important/)
  assert.match(css, /\.tabbar \.tab:focus-visible\s*\{[^}]*outline:\s*1px solid var\(--accent\)\s*!important/)
  assert.match(css, /\.tabbar \.tab:focus-visible\s*\{[^}]*background:\s*transparent\s*!important/)
})

test('手机详情按钮：播放单独一行满宽，下载/加入片单/更多三等分且下载完整可见', () => {
  const block = mobile.slice(mobile.indexOf('/* 播放单独一行满宽'), mobile.indexOf('/* 手机选集'))
  assert.match(block, /\.premium-detail-actions\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/)
  assert.match(block, /\.btn-premium-primary\s*\{[^}]*grid-column:\s*1 \/ -1;[^}]*width:\s*100%/)
  assert.match(block, /data-pw-act='dl'\]\s*\{\s*order:\s*2/)
  assert.match(block, /data-pw-act='fav'\]\s*\{\s*order:\s*3/)
  assert.match(block, /\.btn-premium-more\s*\{\s*order:\s*4/)
  assert.match(block, /\.btn-premium-more span\s*\{\s*display:\s*inline/)
  assert.doesNotMatch(block, /\.btn-premium-more span\s*\{\s*display:\s*none/)
})

test('手机选集：一列列表，左缩略图右集名完整显示，当前集字号不小于 13px', () => {
  const block = mobile.slice(mobile.indexOf('/* 手机选集'))
  assert.match(block, /\.pw-eplist,[\s\S]*?\.pw-epgrid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*!important/)
  assert.match(block, /\.ep-thumb[\s\S]*?width:\s*96px;[^}]*aspect-ratio:\s*16 \/ 9/)
  assert.match(block, /\.ep-thumb img[\s\S]*?object-fit:\s*cover/)
  assert.match(block, /\.ep-name[\s\S]*?white-space:\s*normal/)
  assert.match(css, /\.hbo-detail:not\(\.hbo-watching\) \.pw-ephead\s*\{\s*font-size:\s*14px\s*!important/)
  // 缩略图由 player-hbo 装饰：有剧照用剧照，没有回退到海报裁切，点击仍走原 [data-ep]
  assert.match(playerHbo, /function decorateEpisodes/)
  assert.match(playerHbo, /safeImageUrl\(stills\[idx\] \|\| ''\) \|\| poster/)
  assert.match(playerHbo, /class=\"ep-thumb\"/)
  assert.match(playerHbo, /class=\"ep-name\"/)
  assert.match(playerHbo, /watchEpisodeLists/)
})

test('详情页点下载会放行详情守卫挂起的取源请求', () => {
  const fn = playerHbo.slice(playerHbo.indexOf('function wireDetailActions'), playerHbo.indexOf('function paintDetailInfo'))
  const dl = fn.slice(fn.indexOf("data-pw-act=\"dl\""), fn.indexOf('data-premium-more'))
  assert.match(dl, /guard\.allow\s*=\s*true/, '下载点击需放行详情守卫')
  assert.match(dl, /__hboReleasePlay\?\.\(\)/, '下载点击需释放已挂起的 /api/play 请求')
})

test('手机首页本周更新：日期横滑+当天海报，无数据时整块隐藏不留空标题', () => {
  assert.match(home, /<section class=\"rail week-rail\" id=\"weekRail\" hidden>/)
  const fn = home.slice(home.indexOf('function renderCalendarDay'), home.indexOf('function railHTML'))
  assert.match(fn, /rail\.hidden\s*=\s*items\.length === 0/)
  assert.match(css, /\.week-rail\[hidden\]\s*\{\s*display:\s*none\s*!important/)
  assert.match(css, /\.week-rail \.days\s*\{[^}]*overflow-x:\s*auto/)
  assert.match(css, /\.week-rail \.days\s*\{[^}]*display:\s*flex/)
})


test('选集先按海报装饰，异步剧照返回后仍会替换缩略图', () => {
  const code = playerHbo.slice(playerHbo.indexOf('function safeImageUrl'), playerHbo.indexOf('function watchEpisodeLists'))
  const makeImg = (src) => ({
    src,
    getAttribute(k) { return k === 'src' ? this.src : null },
    setAttribute(k, v) { if (k === 'src') this.src = v },
  })
  const makeButton = (idx, label) => {
    const button = { dataset: { ep: String(idx) }, textContent: label, _thumb: null, _name: '' }
    button.querySelector = (sel) => {
      if (sel === '.ep-thumb') return button._thumb
      if (sel === 'img') return button._thumb?.querySelector('img') ?? null
      return null
    }
    Object.defineProperty(button, 'innerHTML', {
      get() { return '' },
      set(html) {
        const src = html.match(/<img src="([^"]*)"/)?.[1]
        button._name = html.match(/class="ep-name">([^<]*)</)?.[1] ?? ''
        const thumb = { _img: src ? makeImg(src) : null }
        thumb.querySelector = (sel) => (sel === 'img' ? thumb._img : null)
        Object.defineProperty(thumb, 'innerHTML', {
          get() { return '' },
          set(html) {
            const s = html.match(/<img src="([^"]*)"/)?.[1]
            thumb._img = s ? makeImg(s) : null
          },
        })
        button._thumb = thumb
      },
    })
    return button
  }
  const buttons = [makeButton(0, '第1集'), makeButton(1, '第2集')]
  const context = {
    esc: (s) => String(s),
    document: {
      getElementById: () => ({ getAttribute: (name) => (name === 'poster' ? 'https://cdn/poster.jpg' : '') }),
      querySelectorAll: () => buttons,
    },
  }
  vm.runInNewContext(code, context)
  context.decorateEpisodes()
  assert.equal(buttons[0].querySelector('.ep-thumb').querySelector('img').src, 'https://cdn/poster.jpg')
  // 先装饰、后异步拿到剧照：既有缩略图必须被替换
  context.decorateEpisodes({ 0: 'https://cdn/still0.jpg' })
  assert.equal(buttons[0].querySelector('.ep-thumb').querySelector('img').src, 'https://cdn/still0.jpg')
  assert.equal(buttons[1].querySelector('.ep-thumb').querySelector('img').src, 'https://cdn/poster.jpg')
  // 列表重渲染触发无参装饰时，已返回的剧照不能丢
  context.decorateEpisodes()
  assert.equal(buttons[0].querySelector('.ep-thumb').querySelector('img').src, 'https://cdn/still0.jpg')
})
