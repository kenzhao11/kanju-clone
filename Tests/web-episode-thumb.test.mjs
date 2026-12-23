import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const css = read('src/styles-premium.css')
const playerHbo = read('src/player-hbo.js')
const playerJs = read('src/pages/player.js')

const mobileStart = css.indexOf('@media (max-width: 639px)')
const desktopCss = css.slice(0, mobileStart)

test('选集缩略图在桌面与手机都固定 96×54，不再按原图尺寸撑开列表', () => {
  const rule = desktopCss.match(/\.pw-eplist \.ep-thumb[\s\S]*?\{([^}]*)\}/)
  assert.ok(rule, '桌面基础样式必须定义 .ep-thumb（不能只放在手机断点里）')
  const decl = rule[1]
  assert.match(decl, /width:\s*96px/, '缩略图宽度固定 96px')
  assert.match(decl, /height:\s*54px/, '缩略图高度固定 54px（16:9）')
  assert.match(decl, /aspect-ratio:\s*16 \/ 9/, '缩略图保持 16:9')
  assert.match(decl, /flex-shrink:\s*0/, '缩略图不能被压缩')
  assert.match(decl, /overflow:\s*hidden/, '缩略图容器裁切溢出')

  const imgRule = desktopCss.match(/\.pw-eplist \.ep-thumb img[\s\S]*?\{([^}]*)\}/)
  assert.ok(imgRule, '桌面基础样式必须约束 .ep-thumb img')
  assert.match(imgRule[1], /width:\s*100%/)
  assert.match(imgRule[1], /height:\s*100%/)
  assert.match(imgRule[1], /object-fit:\s*cover/, '图片裁切填满 96×54 容器')

  const mobile = css.slice(mobileStart)
  assert.match(mobile, /\.pw-eplist \.ep-thumb[\s\S]*?width:\s*96px/)
  assert.match(mobile, /\.pw-eplist \.ep-thumb img[\s\S]*?object-fit:\s*cover/)
})

test('桌面播放页右侧选集空间窄时隐藏缩略图，只显示集号格子', () => {
  assert.match(
    desktopCss,
    /@media \(min-width:\s*640px\)[\s\S]*?\.hbo-detail\.hbo-watching \.pw-eplist \.ep-thumb[\s\S]*?display:\s*none/,
    '桌面播放态右侧选集应隐藏 .ep-thumb'
  )
})

test('异步替换剧照只更新既有 .ep-thumb 里的 img，不改变固定尺寸结构', () => {
  const code = playerHbo.slice(playerHbo.indexOf('function safeImageUrl'), playerHbo.indexOf('function watchEpisodeLists'))
  const makeImg = (src) => ({
    src,
    getAttribute(k) { return k === 'src' ? this.src : null },
    setAttribute(k, v) { if (k === 'src') this.src = v },
  })
  let created = 0
  const thumb = {
    _img: makeImg('https://cdn/poster.jpg'),
    querySelector(sel) { return sel === 'img' ? this._img : null },
  }
  Object.defineProperty(thumb, 'innerHTML', {
    set(html) {
      const s = html.match(/<img src="([^"]*)"/)?.[1]
      this._img = s ? makeImg(s) : null
    },
  })
  const button = {
    dataset: { ep: '0' },
    textContent: '第1集',
    querySelector(sel) { return sel === '.ep-thumb' ? thumb : null },
  }
  const context = {
    esc: (s) => String(s),
    document: {
      getElementById: () => ({ getAttribute: (name) => (name === 'poster' ? 'https://cdn/poster.jpg' : '') }),
      querySelectorAll: () => [button],
    },
  }
  vm.runInNewContext(code, context)
  context.decorateEpisodes({ 0: 'https://cdn/still0.jpg' })
  assert.equal(button.querySelector('.ep-thumb'), thumb, '异步替换不能重建外层 .ep-thumb')
  assert.equal(thumb.querySelector('img').src, 'https://cdn/still0.jpg')
  assert.equal(created, 0)
})

test('选集点击仍走 [data-ep] 委托切到第 2 集', () => {
  assert.match(playerJs, /closest\('\[data-ep\]'\)[\s\S]*?void play\(Number\(epBtn\.dataset\.ep\)\)/, '点击 [data-ep] 必须切集')
  assert.match(playerHbo, /button\.innerHTML = `<span class="ep-thumb"[\s\S]*?<span class="ep-name">/, '装饰后保留按钮自身 data-ep 与集名')
})
