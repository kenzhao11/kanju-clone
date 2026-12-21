// 阶段 1 复现测试：Chrome 113 WebView 缺 AbortSignal.any，网页代码必须自带兼容层，
// 构建目标固定到 Chrome 100 左右，避免再次在旧 WebView 上同步抛错。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installAbortSignalPolyfills } from '../src/compat.js'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')

class FakeSignal {
  constructor() {
    this.aborted = false
    this.reason = undefined
    this.listeners = []
  }
  addEventListener(type, fn) {
    if (type === 'abort') this.listeners.push(fn)
  }
  removeEventListener(type, fn) {
    if (type === 'abort') this.listeners = this.listeners.filter((f) => f !== fn)
  }
  emitAbort() {
    for (const fn of this.listeners.splice(0)) fn()
  }
}

class FakeController {
  constructor() {
    this.signal = new FakeSignal()
  }
  abort(reason) {
    if (this.signal.aborted) return
    this.signal.aborted = true
    this.signal.reason = reason
    this.signal.emitAbort()
  }
}

test('compat: AbortSignal.any 组合多个信号，任一先中止都传播原因', () => {
  installAbortSignalPolyfills(FakeSignal, FakeController)
  assert.equal(typeof FakeSignal.any, 'function')
  const a = new FakeController()
  const b = new FakeController()
  const mixed = FakeSignal.any([a.signal, b.signal])
  assert.equal(mixed.aborted, false)
  b.abort('second')
  assert.equal(mixed.aborted, true)
  assert.equal(mixed.reason, 'second')

  const already = new FakeController()
  already.abort('early')
  const immediate = FakeSignal.any([new FakeController().signal, already.signal])
  assert.equal(immediate.aborted, true, '已中止的输入信号必须同步反映到组合信号')
  assert.equal(immediate.reason, 'early')
})

test('compat: AbortSignal.timeout 到期按时中止', async () => {
  installAbortSignalPolyfills(FakeSignal, FakeController)
  const s = FakeSignal.timeout(20)
  assert.equal(s.aborted, false)
  await new Promise((r) => setTimeout(r, 45))
  assert.equal(s.aborted, true)
  assert.equal(s.reason?.name, 'TimeoutError')
})

test('compat: runtime 在入口先加载兼容层，构建目标为 Chrome 100 左右', () => {
  const runtime = read('../src/runtime.js')
  assert.match(runtime, /import ['"]\.\/compat\.js['"]/, 'runtime.js 必须在最前导入 compat.js')
  const vite = read('../vite.config.js')
  assert.match(vite, /chrome100/i, 'vite build.target 必须包含 chrome100（或更低）')
})

test('compat: src 不依赖 Chrome 113 之后才有的 API', () => {
  const newer = /\b(Promise\.withResolvers|Object\.groupBy|Map\.groupBy|Array\.fromAsync|URL\.canParse|toSorted|toReversed|toSpliced|AbortSignal\.any)\b/
  const files = fileURLToPath(new URL('../src/', import.meta.url))
  const hits = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.(js|css|html)$/.test(name)) {
        if (name === 'compat.js') continue
        const text = readFileSync(full, 'utf8')
        const m = text.match(newer)
        if (m && !(m[0] === 'AbortSignal.any')) hits.push(`${name}: ${m[0]}`)
      }
    }
  }
  walk(files)
  // AbortSignal.any 由 compat.js 在 runtime 入口补齐，业务代码可以继续使用。
  assert.deepEqual(hits, [])
})
