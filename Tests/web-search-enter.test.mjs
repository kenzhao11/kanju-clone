import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const homeSrc = read('src/pages/home.js')

function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `找到 ${name}`)
  const open = src.indexOf('{', start)
  let depth = 0
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') {
      depth -= 1
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  throw new Error(`未找到 ${name} 结尾`)
}

function createHarness(initialState = {}) {
  const makeTarget = () => {
    const listeners = new Map()
    return {
      listeners,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, [])
        listeners.get(type).push(fn)
      },
      emit(type, event = {}) {
        for (const fn of listeners.get(type) || []) fn(event)
      },
    }
  }
  const ta = Object.assign(makeTarget(), { value: '' })
  const form = Object.assign(makeTarget(), {
    requestSubmit() {
      this.submitCount = (this.submitCount || 0) + 1
      const evt = {
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true },
      }
      this.emit('submit', evt)
    },
  })
  const document = {
    getElementById(id) {
      if (id === 'q') return ta
      if (id === 'searchForm') return form
      return null
    },
  }
  const state = { q: '', cat: null, ...initialState }
  const renders = []
  const toasts = []
  const timers = []
  const renderResultView = () => renders.push({ q: state.q, cat: state.cat })
  const showToast = (msg) => toasts.push(msg)
  const setTimeoutFake = (fn, ms) => { timers.push({ fn, ms }); return timers.length }
  const clearTimeoutFake = () => {}
  const bind = new Function(
    'document', 'state', 'renderResultView', 'showToast', 'setTimeout', 'clearTimeout',
    `${extractFunction(homeSrc, 'bindSearchInputs')}\nreturn bindSearchInputs`,
  )
  bind(document, state, renderResultView, showToast, setTimeoutFake, clearTimeoutFake)()

  const pressEnter = ({ isComposing = false, keyCode = 13, shiftKey = false } = {}) => {
    let prevented = false
    ta.emit('keydown', {
      key: 'Enter',
      isComposing,
      keyCode,
      shiftKey,
      preventDefault() { prevented = true },
    })
    return prevented
  }
  return { ta, form, state, renders, toasts, timers, pressEnter }
}

test('首页搜索框带 enterkeyhint="search"，搜索按钮为 submit', () => {
  assert.match(homeSrc, /<textarea[^>]*id="q"[^>]*enterkeyhint="search"/)
  assert.match(homeSrc, /<button class="send" type="submit" aria-label="搜索">/)
})

test('输入（input 事件）不触发搜索、不安排定时搜索、不改显示状态', () => {
  const h = createHarness({ q: '旧关键词', cat: 'tv' })
  h.ta.value = '庆'
  h.ta.emit('input')
  h.ta.value = '庆余'
  h.ta.emit('input')
  for (const t of h.timers) t.fn()
  assert.equal(h.state.q, '旧关键词', '打字不覆盖 state.q')
  assert.equal(h.state.cat, 'tv', '打字不清空 state.cat')
  assert.equal(h.renders.length, 0, '打字不刷新结果视图')
  assert.equal(h.timers.length, 0, '不再设置 260ms 自动搜索定时器')
  assert.equal(h.form.submitCount || 0, 0, '打字不提交表单/发搜索')
})

test('回车与手机键盘搜索键（非输入法选字）触发搜索', () => {
  const h = createHarness()
  h.ta.value = '庆余年'
  const prevented = h.pressEnter()
  assert.equal(prevented, true, '回车阻止 textarea 换行并提交')
  assert.equal(h.state.q, '庆余年')
  assert.equal(h.state.cat, null)
  assert.equal(h.renders.length, 1, '回车只搜索一次')
  assert.equal(h.toasts.at(-1), '正在为你找“庆余年”')
})

test('点搜索按钮（提交表单）触发搜索', () => {
  const h = createHarness()
  h.ta.value = '流浪地球'
  h.form.emit('submit', { preventDefault() {} })
  assert.equal(h.state.q, '流浪地球')
  assert.equal(h.renders.length, 1)
  assert.equal(h.toasts.at(-1), '正在为你找“流浪地球”')
})

test('中文输入法选字时按回车（isComposing 或 keyCode 229）不触发搜索', () => {
  for (const opts of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
    const h = createHarness({ q: '之前结果' })
    h.ta.value = 'qingyu'
    const prevented = h.pressEnter(opts)
    assert.equal(prevented, false, '选字回车交给输入法确认，不 preventDefault')
    assert.equal(h.form.submitCount || 0, 0, '选字回车不提交搜索')
    assert.equal(h.state.q, '之前结果')
    assert.equal(h.renders.length, 0)
  }
})

test('空框按回车保持提示「先输入片名、类型或地区」', () => {
  const h = createHarness()
  h.ta.value = ''
  assert.equal(h.pressEnter(), true)
  assert.equal(h.state.q, '')
  assert.equal(h.renders.length, 1)
  assert.equal(h.toasts.at(-1), '先输入片名、类型或地区')
})
