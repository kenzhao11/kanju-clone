import assert from 'node:assert/strict'
import test from 'node:test'
import { signedFetch, resetRelayHealth } from '../worker/api/src/index.js'

// 主中转降级记录是模块级数字（60 秒冷却），测试之间要清掉，避免上一条用例的失败影响下一条。
test.beforeEach(() => resetRelayHealth())

const env = (extra = {}) => ({
  KJ_SECRET: 'unit-test-secret',
  CN_RELAY_URL: 'https://primary.example/relay',
  CN_RELAY_KEY: 'relay-key',
  ...extra,
})

const relayResponse = (status = 200, text = '{"ok":true}') =>
  Response.json({ status, text, cookies: [] }, { status: 200 })

test('primary relay success does not call the backup', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    calls.push(String(input))
    return relayResponse()
  })
  const result = await signedFetch(env({ CN_RELAY_URL2: 'https://backup.example/relay' }), '/v1/test')
  assert.equal(result.status, 200)
  assert.deepEqual(calls, ['https://primary.example/relay'])
})

test('primary relay failure retries once through the backup with the same key', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    calls.push({ url: String(input), key: options.headers['x-relay-key'] })
    if (calls.length === 1) return new Response('unavailable', { status: 503 })
    return relayResponse(201, '{"from":"backup"}')
  })
  const result = await signedFetch(env({ CN_RELAY_URL2: 'https://backup.example/relay' }), '/v1/test')
  assert.equal(result.status, 201)
  assert.deepEqual(calls, [
    { url: 'https://primary.example/relay', key: 'relay-key' },
    { url: 'https://backup.example/relay', key: 'relay-key' },
  ])
})

test('primary relay timeout retries through the backup', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    calls.push(String(input))
    if (calls.length === 1) {
      assert.ok(options.signal instanceof AbortSignal)
      throw new DOMException('timed out', 'TimeoutError')
    }
    return relayResponse(200, '{"from":"backup"}')
  })
  const result = await signedFetch(env({ CN_RELAY_URL2: 'https://backup.example/relay' }), '/v1/test', { timeout: 100 })
  assert.equal(result.status, 200)
  assert.deepEqual(calls, ['https://primary.example/relay', 'https://backup.example/relay'])
})

test('both relay endpoints failing reports an error after one backup retry', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    calls.push(String(input))
    throw new Error('network unavailable')
  })
  await assert.rejects(
    signedFetch(env({ CN_RELAY_URL2: 'https://backup.example/relay' }), '/v1/test'),
    /cn_relay_failed primary=.*network unavailable.*backup=.*network unavailable/,
  )
  assert.deepEqual(calls, ['https://primary.example/relay', 'https://backup.example/relay'])
})

test('without a backup relay the primary failure keeps the existing error behavior', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('network unavailable') })
  await assert.rejects(
    signedFetch(env(), '/v1/test'),
    (error) => error instanceof Error && error.message === 'network unavailable',
  )
})
