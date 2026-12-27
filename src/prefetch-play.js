import { PROXY, proxyReady } from './runtime.js'

// 详情预取与 resolvePlay(showId, idx, '', { quality, preferred, strict: false }) 请求完全等价：
// URL 参数与顺序、headers、45s 超时、retryable（如 502）自动重试一次、返回结构一致。
// 守卫在 fetch 同步调用瞬间就决定是否挂起：因此每次 fetch 都单独包在同步标记 __hboDetailPrefetchActive
// 的 try/finally 里（拿到 Promise 立即恢复标记再 await），只放行预取自身的这一次请求（含重试）。
// 两次请求之间与 await 期间标记恒为 false，重叠窗口内任何普通请求都不会被搭车放行，也不会自动播放。
async function prefetchAttempt(params) {
  const timeout = AbortSignal.timeout(45_000)
  const token = localStorage.getItem('kj-auth-token') || ''
  const headers = token ? { authorization: `Bearer ${token}` } : undefined
  const g = typeof window !== 'undefined' ? window : globalThis
  let resPromise
  try {
    g.__hboDetailPrefetchActive = true
    resPromise = fetch(`${PROXY}/api/play?${params}`, { headers, signal: timeout })
  } finally {
    g.__hboDetailPrefetchActive = false
  }
  try {
    const r = await resPromise
    const j = await r.json().catch(() => null)
    if (!r.ok || !j || j.error) {
      const reason = j?.error || j?.detail || `HTTP ${r.status}`
      return { error: /login_required|登录/.test(String(reason)) ? 'login_required' : 'unavailable', detail: reason, retryable: !!j?.retryable }
    }
    return j
  } catch {
    return null
  }
}

export async function resolvePrefetchPlay(showId, idx, { quality = 0, preferred = '' } = {}) {
  try {
    await proxyReady
    if (!PROXY) return null
    const params = new URLSearchParams({ show: showId, ep: String(idx) })
    if (Number(quality) > 0) params.set('quality', String(Number(quality)))
    if (preferred) params.set('preferred', preferred)
    const first = await prefetchAttempt(params)
    let second = null
    if (first?.retryable) second = await prefetchAttempt(params)
    return (second?.url || !second?.error) ? (second || first) : first
  } catch {
    return null
  }
}
