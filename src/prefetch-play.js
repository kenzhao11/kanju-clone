import { PROXY, proxyReady } from './runtime.js'
import { resolvePlayDeduped } from './play-resolve-dedupe.js'

// 【同步修改提醒】本文件的请求拼装、超时、错误分类与 retryable 重试/返回规则是对 src/runtime.js
// 里 resolvePlay(showId, idx, '', { quality, preferred, strict: false }) 的等价实现（runtime.js 受 SHA256
// 测试锁定，且其 fetch 前的守卫放行窗口要求逐次同步调用，故此处不直接改 runtime.js）。
// 后续凡调整其中任何一边的参数顺序、headers、超时、错误分类正则、detail/retryable 字段或重试返回规则，
// 都必须同步检查另一边，并保证 Tests/player-start-tuning.test.mjs 的「完全等价」系列测试全部通过。

// 详情预取与 resolvePlay(showId, idx, '', { quality, preferred, strict: false }) 完全等价：
// URL 参数与顺序、headers、45s 超时、错误分类与 detail/retryable 字段、retryable 重试一次后的返回值选择均一致。
// 守卫在 fetch 同步调用瞬间就决定是否挂起：每次 fetch 都单独包在同步标记 __hboDetailPrefetchActive
// 的 try/finally 里（拿到 Promise 立即恢复标记再 await），只放行预取自身的这一次请求（含重试）；
// 两次请求之间与 await 期间标记恒为 false，重叠窗口内普通请求仍被守卫挂起。
async function prefetchAttempt(params, signal) {
  // Official line tickets may need a second upstream request.
  const timeout = AbortSignal.timeout(45_000)
  const token = localStorage.getItem('kj-auth-token') || ''
  const headers = token ? { authorization: `Bearer ${token}` } : undefined
  const g = typeof window !== 'undefined' ? window : globalThis
  let resPromise
  try {
    g.__hboDetailPrefetchActive = true
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    resPromise = fetch(`${PROXY}/api/play?${params}`, { headers, signal: requestSignal })
  } finally {
    g.__hboDetailPrefetchActive = false
  }
  const r = await resPromise
  const j = await r.json().catch(() => null)
  if (!r.ok || !j || j.error) {
    // 把原因带给播放页：会员片 / 线路异常要分开提示；retryable 时上层自动重试一次（见下）
    const reason = String(j?.error || '')
    return { error: /login_required|level_required|会员|登录|等级不足/.test(reason) ? 'login_required' : 'unavailable', detail: reason, retryable: !!j?.retryable }
  }
  return j
}

async function resolvePrefetchPlayOnce(showId, idx, { quality = 0, preferred = '', signal } = {}) {
  try {
    await proxyReady
    if (!PROXY) return null
    const params = new URLSearchParams({ show: showId, ep: String(idx) })
    if (Number(quality) > 0) params.set('quality', String(Number(quality)))
    if (preferred) params.set('preferred', preferred)
    const first = await prefetchAttempt(params, signal)
    // 非 strict（详情预取不传 strict），retryable 时与 resolvePlay 一样自动再试一次
    if (first?.retryable) {
      const second = await prefetchAttempt(params, signal)
      return second?.url || !second?.error ? second : first
    }
    return first
  } catch { return null }
}

export function resolvePrefetchPlay(showId, idx, options = {}) {
  return resolvePlayDeduped(
    (id, ep, _line, params) => resolvePrefetchPlayOnce(id, ep, params),
    showId,
    idx,
    '',
    { ...options, measureReason: 'prewarm' },
  )
}
