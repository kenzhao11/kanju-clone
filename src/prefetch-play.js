import { resolvePlay } from './runtime.js'

// 预取请求与正式播放共用同一个 resolvePlay：URL 路径、查询参数与顺序、登录头/cookie、
// retryable 错误（如 502）自动重试全部走同一份代码，保证完全等价。
// 用纯数字计数（__hboDetailPrefetchCount）覆盖预取完整生命周期（含 await 后的 502 重试），
// 预取彻底 settle 才减计数恢复；计数只用数字不存 Promise。
export function resolvePrefetchPlay(showId, idx, { quality = 0, preferred = '' } = {}) {
  const g = typeof window !== 'undefined' ? window : globalThis
  const dec = () => { g.__hboDetailPrefetchCount = Math.max(0, Number(g.__hboDetailPrefetchCount || 1) - 1) }
  g.__hboDetailPrefetchCount = Number(g.__hboDetailPrefetchCount || 0) + 1
  let p
  try {
    p = Promise.resolve(resolvePlay(showId, idx, '', { quality, preferred, strict: false }))
  } catch (e) {
    dec()
    throw e
  }
  return p.finally(dec)
}
