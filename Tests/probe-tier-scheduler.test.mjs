import assert from 'node:assert/strict'
import test from 'node:test'
import { probeTierGroups, probeTieredCandidates } from '../worker/api/src/probe-tier-scheduler.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('winner returns immediately with a settlement promise covering in-flight failure recording', async () => {
  let releaseSlow
  const slowGate = new Promise((resolve) => { releaseSlow = resolve })
  const calls = []
  let failureSaved = false
  const outcome = await probeTieredCandidates([
    { provider: 'winner', tier: 1 },
    { provider: 'slow', tier: 1 },
    { provider: 'deferred', tier: 1 },
    { provider: 'lower', tier: 4 },
  ], async (line) => {
    calls.push(line.provider)
    if (line.provider === 'slow') {
      await slowGate
      failureSaved = true
      throw new Error('late probe failure')
    }
    return { line, ok: true }
  }, { recentFailures: new Set(['deferred']) })

  assert.equal(outcome.winner.line.provider, 'winner')
  assert.equal(failureSaved, false)
  assert.ok(outcome.settled instanceof Promise)
  let settled = false
  outcome.settled.then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  releaseSlow()
  await outcome.settled
  assert.equal(failureSaved, true)
  assert.deepEqual(calls, ['winner', 'slow'])
})

test('same-tier second wave starts without waiting for both first probes', async () => {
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
  }, { concurrency: 2, tierOf: () => 1, acceptable: (item) => item.ok })

  assert.deepEqual(calls, ['slow-a', 'slow-b', 'fast-c'])
  assert.equal(result.winner.line.provider, 'fast-c')
  assert.ok(Date.now() - started < 150, `same-tier probes took ${Date.now() - started}ms`)
})

test('recently failed line stays in the last wave when every other line fails', async () => {
  const calls = []
  const result = await probeTieredCandidates([
    { provider: 'fast-bad', tier: 1 },
    { provider: 'recent-bad', tier: 1 },
    { provider: 'another-bad', tier: 1 },
  ], async (line) => {
    calls.push(line.provider)
    return { line, ok: false, error: 'unavailable' }
  }, { concurrency: 2, recentFailures: new Set(['recent-bad']) })

  assert.deepEqual(calls, ['fast-bad', 'another-bad', 'recent-bad'])
  assert.equal(result.winner, null)
  assert.equal(result.attempted, 3)
})

test('rate limited probe drains active work before trying remaining tiers serially', async () => {
  const calls = []
  let active = 0
  let limited = false
  const result = await probeTieredCandidates([
    { provider: 'limited', tier: 1 },
    { provider: 'already-started', tier: 1 },
    { provider: 'must-wait', tier: 1 },
    { provider: 'lower-a', tier: 4 },
    { provider: 'lower-b', tier: 4 },
  ], async (line) => {
    if (limited) assert.equal(active, 0)
    active++
    calls.push(line.provider)
    await wait(line.provider === 'already-started' ? 15 : 1)
    active--
    if (line.provider === 'limited') limited = true
    return { line, ok: false, error: line.provider === 'limited' ? 'rate_limited' : 'failed' }
  }, { concurrency: 2 })

  assert.deepEqual(calls.slice(0, 2).sort(), ['already-started', 'limited'])
  assert.deepEqual(calls.slice(2), ['must-wait', 'lower-a', 'lower-b'])
  assert.equal(result.attempted, 5)
  assert.equal(result.results.length, 5)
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
  }, { concurrency: 2 })

  assert.equal(result.winner.line.provider, 'official')
  assert.deepEqual(calls, ['official'])
})

test('a quick lower tier cannot start until both slow higher-tier probes finish', async () => {
  const started = Date.now()
  const calls = []
  const result = await probeTieredCandidates([
    { provider: 'official-a', tier: 1 },
    { provider: 'official-b', tier: 1 },
    { provider: 'collect', tier: 4 },
  ], async (line) => {
    calls.push(line.provider)
    await wait(line.provider === 'collect' ? 1 : 80)
    return { line, ok: true }
  }, { concurrency: 2 })

  assert.equal(result.winner.line.provider, 'official-a')
  assert.ok(Date.now() - started >= 70)
  assert.deepEqual(calls.slice(0, 2).sort(), ['official-a', 'official-b'])
  assert.equal(calls.includes('collect'), false)
})

test('total probe attempts never exceed the existing budget', async () => {
  const lines = Array.from({ length: 10 }, (_, index) => ({ provider: `line-${index}`, tier: 1 }))
  const budget = { remaining: 4, used: 0, canSpend() { return this.used < this.remaining }, spend() { this.used++ } }
  let calls = 0
  const result = await probeTieredCandidates(lines, async (line) => {
    calls++
    budget.spend()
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
