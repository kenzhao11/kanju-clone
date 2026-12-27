import assert from 'node:assert/strict'
import test from 'node:test'
import { probeTierGroups, probeTieredCandidates } from '../worker/api/src/probe-tier-scheduler.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('three lines in one tier overlap when two earlier probes time out', async () => {
  const started = Date.now()
  const calls = []
  const result = await probeTieredCandidates([
    { provider: 'slow-a', tier: 1 },
    { provider: 'slow-b', tier: 1 },
    { provider: 'fast-c', tier: 1 },
  ], async (line) => {
    calls.push(line.provider)
    await wait(line.provider === 'fast-c' ? 12 : 90)
    return { line, ok: line.provider === 'fast-c' }
  }, { concurrency: 3 })

  assert.deepEqual(calls, ['slow-a', 'slow-b', 'fast-c'])
  assert.equal(result.winner.line.provider, 'fast-c')
  assert.ok(Date.now() - started < 65, `same-tier probes took ${Date.now() - started}ms`)
})

test('a successful higher tier returns before any lower tier starts', async () => {
  const calls = []
  const result = await probeTieredCandidates([
    { provider: 'official', tier: 1 },
    { provider: 'acquisition', tier: 4 },
  ], async (line) => {
    calls.push(line.provider)
    await wait(line.provider === 'official' ? 15 : 1)
    return { line, ok: true }
  }, { concurrency: 3 })

  assert.equal(result.winner.line.provider, 'official')
  assert.deepEqual(calls, ['official'])
})

test('total probe attempts never exceed the existing budget', async () => {
  const lines = Array.from({ length: 10 }, (_, index) => ({ provider: `line-${index}`, tier: 1 }))
  const budget = { remaining: 4, used: 0, canSpend() { return this.used < this.remaining }, spend() { this.used++ } }
  let calls = 0
  const result = await probeTieredCandidates(lines, async (line) => {
    calls++
    return { line, ok: false, error: 'failed' }
  }, { concurrency: 3, budget })

  assert.equal(calls, 4)
  assert.equal(budget.used, 4)
  assert.equal(result.attempted, 4)
})

test('recently failed lines are deferred within their tier and still tried last', async () => {
  const lines = [
    { provider: 'failed-before', tier: 1 },
    { provider: 'healthy-a', tier: 1 },
    { provider: 'healthy-b', tier: 1 },
  ]
  const groups = probeTierGroups(lines, new Set(['failed-before']))
  assert.deepEqual(groups[0].primary.map((line) => line.provider), ['healthy-a', 'healthy-b'])
  assert.deepEqual(groups[0].deferred.map((line) => line.provider), ['failed-before'])

  const calls = []
  const result = await probeTieredCandidates(lines, async (line) => {
    calls.push(line.provider)
    return { line, ok: false, error: 'failed' }
  }, { concurrency: 2, recentFailures: new Set(['failed-before']) })

  assert.ok(calls.indexOf('failed-before') > calls.indexOf('healthy-b'))
  assert.equal(result.winner, null)
  assert.equal(result.attempted, 3)
})
