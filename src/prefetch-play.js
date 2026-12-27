import { resolvePlay } from './runtime.js'

// 预取请求与正式播放共用同一个 resolvePlay：URL 路径、查询参数与顺序、登录头/cookie、
// retryable 错误（如 502）自动重试全部走同一份代码，保证完全等价。
// 仅用同步布尔标记（同步设置、finally 恢复，不跨任务存 Promise）让详情守卫放行这一条预取。
export function resolvePrefetchPlay(showId, idx, { quality = 0, preferred = '' } = {}) {
  const g = typeof window !== 'undefined' ? window : globalThis
  const prev = g.__hboDetailPrefetchActive
  g.__hboDetailPrefetchActive = true
  try {
    return resolvePlay(showId, idx, '', { quality, preferred, strict: false })
  } finally {
    g.__hboDetailPrefetchActive = prev
  }
}
