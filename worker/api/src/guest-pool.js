// 上游匿名访客池：原站每个访客有播放词元额度（「剩余 87 万词元」），
// 固定用一个 anon_id 时额度耗光后所有官方线都 402（playback_token_insufficient）。
// 这里维护访客池（存 meta 表 guest_pool_v1，不改表结构）：
// - 匿名本站用户共用池子（owner=''）；登录用户各自绑一个上游访客（owner='user:<id>'）
// - 遇 token 不足 / 等级要求时把当前访客标记 exhausted，用新 anonymous_id 重试一次

export const GUEST_POOL_META_KEY = 'guest_pool_v1'

const EXHAUSTED_RE = /playback_token_insufficient|playback_line_level_required|level_required|token_insufficient/i
export function isGuestExhaustedText(text) {
  return EXHAUSTED_RE.test(String(text || ''))
}

export function parseGuestPool(raw) {
  try {
    const arr = JSON.parse(raw ?? 'null')
    if (!Array.isArray(arr)) return []
    return arr.filter((e) => e && typeof e.cookie === 'string' && e.cookie)
  } catch { return [] }
}

export function serializeGuestPool(pool) {
  // 只留未耗尽 + 最近的已耗尽标记，防池子在 meta 里无限膨胀
  const live = pool.filter((e) => !e.exhausted)
  const dead = pool.filter((e) => e.exhausted).slice(-20)
  return JSON.stringify([...dead, ...live])
}

// owner='' 匿名共用；登录用户绑自己那条，找不到不串用匿名池的额度（各自新建）。
export function pickUsableGuest(pool, owner = '') {
  const own = String(owner || '')
  const entry = pool.find((e) => !e.exhausted && String(e.owner || '') === own)
  return entry || null
}

export function markGuestExhausted(pool, cookie) {
  if (!cookie) return pool
  return pool.map((e) => (e.cookie === cookie ? { ...e, exhausted: true } : e))
}

// provider_health 里 verdict='member' 若是访客额度耗尽误标的，读取时视为无效。
export function effectiveHealthVerdict(row) {
  const v = String(row?.verdict || '')
  if (v === 'member' && /token_insufficient|level_required|额度/.test(String(row?.detail || ''))) return 'unknown'
  return v
}

export function isMemberHealth(row) {
  return effectiveHealthVerdict(row) === 'member'
}
