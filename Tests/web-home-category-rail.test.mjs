import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

test('首页栏目「全部」按栏目分类跳转，不再展示全部分类', () => {
  const home = read('src/pages/home.js')
  const start = home.indexOf('function handleRailClick')
  const end = home.indexOf('function handleSearchClick')
  assert.ok(start > 0 && end > start, 'handleRailClick 存在')
  const fn = home.slice(start, end)
  const moreBlock = fn.slice(fn.indexOf("e.target.closest('[data-more]')"), fn.indexOf("e.target.closest('#browseMore')"))
  assert.ok(moreBlock.length > 0, '存在 data-more 点击处理')
  assert.match(moreBlock, /LIBRARY_CAT_KEYS\.has\(row\.id\)/, '按 row.id 映射片库分类')
  assert.match(moreBlock, /state\.cat = key/, '把栏目分类写入 state.cat')
  assert.match(moreBlock, /renderResultView\(\)/, '走片库分类渲染')
  assert.match(moreBlock, /\?cat=/, '同步 URL 的 cat 参数')
  assert.doesNotMatch(moreBlock, /openBrowse\(\{\s*title:\s*row\.title\s*\}\)/, '不再无分类打开全部影视')
})

test('首页栏目 id 与片库分类键一一对应', () => {
  const home = read('src/pages/home.js')
  for (const id of ['tv', 'anime', 'variety', 'movie']) {
    assert.match(home, new RegExp(`id: '${id}'[^\\n]*browse: true`), `${id} 栏目带「全部」按钮`)
  }
  assert.match(home, /const LIBRARY_CATS = \[[\s\S]*?\['tv', '电视剧'\][\s\S]*?\['anime', '动漫'\][\s\S]*?\['variety', '综艺'\][\s\S]*?\['movie', '电影'\]/, '片库分类键与栏目 id 一致')
})
