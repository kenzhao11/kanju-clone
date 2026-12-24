import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

test('首页栏目的底部最多只到电影，不再自动追加更多推荐/继续探索/值得一看', () => {
  const home = read('src/pages/home.js')
  assert.doesNotMatch(home, /更多推荐|继续探索|值得一看/, '首页不再出现这三个追加栏目')
  assert.doesNotMatch(home, /homeSentinel|loadMoreRail|bindAutoLoad/, '不再自动加载底部追加栏目')
  assert.doesNotMatch(home, /feed-sentinel/, '移除底部自动加载哨兵')
  assert.match(home, /if \(movieItems\.length\) rails\.push\(\{ id: 'movie', title: '电影'/, '固定栏目仍保留电影')
  const applyFeed = home.slice(home.indexOf('function applyFeed'), home.indexOf('function quickRowsFromPools'))
  assert.ok(applyFeed.indexOf("id: 'movie', title: '电影'") > applyFeed.indexOf("id: 'variety', title: '综艺'"), '电影排在固定栏目最后')
  assert.doesNotMatch(applyFeed, /state\.extra|extra\.push/, '不再追加额外推荐栏')
})
