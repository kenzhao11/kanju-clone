import test from 'node:test'
import assert from 'node:assert/strict'
import { nextDownloadLine, rankDownloadLines } from '../../src/download-line-policy.js'

const table = [
  { label: '1080P-普通', provider: 'normal-1080', quality: 1080 },
  { label: '高清-官方D', provider: 'official-hd', quality: 720 },
  { label: '1080P-官方R', provider: 'official-r', quality: 1080 },
  { label: '4K-其他', provider: 'other-4k', quality: 2160 },
  { label: '1080P-官方S', provider: 'official-s', quality: 1080 },
  { label: '720P-其他', provider: 'other-720', quality: 720 },
]

test('下载线路统一按官方1080P、其他1080P、官方其他画质、剩余线路排序', () => {
  assert.deepEqual(rankDownloadLines(table).map((line) => line.provider), [
    'official-r', 'official-s', 'normal-1080', 'official-hd', 'other-4k', 'other-720',
  ])
})

test('同一优先级保持接口返回原顺序', () => {
  const lines = [
    { label: '1080P-官方B', provider: 'b', quality: 1080 },
    { label: '1080P-官方A', provider: 'a', quality: 1080 },
    { label: '1080P-官方C', provider: 'c', quality: 1080 },
  ]
  assert.deepEqual(rankDownloadLines(lines).map((line) => line.provider), ['b', 'a', 'c'])
})

test('只有官方1080P全部失败后才降级到其他线路，并按 c-d-e 顺序继续', () => {
  const first = nextDownloadLine(table, { failed: new Set(['official-r']) })
  assert.equal(first.provider, 'official-s')
  const second = nextDownloadLine(table, { failed: new Set(['official-r', 'official-s']) })
  assert.equal(second.provider, 'normal-1080')
  const third = nextDownloadLine(table, { failed: new Set(['official-r', 'official-s', 'normal-1080']) })
  assert.equal(third.provider, 'official-hd')
})

test('线路名同时含官方和1080才算官方1080，不依赖 provider 名称', () => {
  const lines = [
    { label: '1080P-来源官方', provider: 'x', quality: 1080 },
    { label: '1080P', provider: 'official', quality: 1080 },
    { label: '官方4K', provider: 'official-4k', quality: 2160 },
  ]
  assert.deepEqual(rankDownloadLines(lines).map((line) => line.provider), ['x', 'official', 'official-4k'])
})

test('所有线路失败时返回 null，不伪造可下载线路', () => {
  assert.equal(nextDownloadLine(table, { failed: new Set(table.map((line) => line.provider)) }), null)
})
