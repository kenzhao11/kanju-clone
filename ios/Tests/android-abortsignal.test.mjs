import assert from 'node:assert/strict'
import test from 'node:test'
import { installAbortSignalAny } from '../../src/compat.js'

class FakeSignal {
  constructor() { this.aborted = false; this.reason = undefined; this.listeners = [] }
  addEventListener(name, fn) { if (name === 'abort') this.listeners.push(fn) }
  removeEventListener(name, fn) { if (name === 'abort') this.listeners = this.listeners.filter((item) => item !== fn) }
  dispatch() { for (const fn of this.listeners.splice(0)) fn() }
}
class FakeController {
  constructor() { this.signal = new FakeSignal() }
  abort(reason) { if (this.signal.aborted) return; this.signal.aborted = true; this.signal.reason = reason; this.signal.dispatch() }
}

test('AbortSignal.any polyfill relays the first abort and reason', () => {
  installAbortSignalAny(FakeSignal, FakeController)
  const first = new FakeController()
  const second = new FakeController()
  const combined = FakeSignal.any([first.signal, second.signal])
  assert.equal(combined.aborted, false)
  second.abort('timeout')
  assert.equal(combined.aborted, true)
  assert.equal(combined.reason, 'timeout')
  first.abort('user-cancel')
  assert.equal(combined.reason, 'timeout', 'only the first abort wins')
})

test('AbortSignal.any polyfill immediately mirrors an already-aborted signal', () => {
  installAbortSignalAny(FakeSignal, FakeController)
  const first = new FakeController()
  const already = new FakeController()
  already.abort('already')
  const combined = FakeSignal.any([first.signal, already.signal])
  assert.equal(combined.aborted, true)
  assert.equal(combined.reason, 'already')
})

test('runtime loads the compatibility shim before using AbortSignal.any', async () => {
  const fs = await import('node:fs')
  const runtime = fs.readFileSync(new URL('../../src/runtime.js', import.meta.url), 'utf8')
  assert.match(runtime, /import ['"]\.\/compat\.js['"]/, 'runtime must import its shim before playback calls')
  assert.match(runtime, /AbortSignal\.any\(\[signal, timeout\]\)/)
})
