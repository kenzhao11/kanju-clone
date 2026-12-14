// 直链真实过期时间：签名 URL 自带过期参数时按它判缓存有效期，
// 读不到时最多缓存 10 分钟。取代旧的 VERIFIED_SOURCE_MAX_AGE_MS 7 天一刀切
// （实测《凡人修仙传》1080P-官方R 缓存直链带签名，一天后打开就是 402）。
export const SIGNED_EXPIRY_SAFETY_MS = 5 * 60_000
export const UNKNOWN_EXPIRY_MAX_AGE_MS = 10 * 60_000
export const CLOCK_SKEW_MS = 3_600_000

function toEpochMs(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return null
  // 秒级时间戳 ~1e9–1e10，毫秒级 ~1e12–1e13
  return n > 1e11 ? n : n * 1000
}

export function parseSignedExpiry(url) {
  let u
  try { u = new URL(String(url || '')) } catch { return null }
  const p = u.searchParams
  for (const key of ['x-expires', 'expires', 'expiry', 'exp', 'expire']) {
    if (p.has(key)) {
      const v = toEpochMs(String(p.get(key)).match(/^\d+/)?.[0])
      if (v) return v
    }
  }
  // verify=<时间戳><签名>（腾讯/金山系常见）：取开头数字段，秒或毫秒都按量级判断
  if (p.has('verify')) {
    const v = toEpochMs(String(p.get('verify')).match(/^\d+/)?.[0])
    if (v) return v
  }
  // auth_key=<时间戳>-<随机>-<随机>-<签名>（AWS/CloudFront 风格）
  if (p.has('auth_key')) {
    const v = toEpochMs(String(p.get('auth_key')).split('-')[0])
    if (v) return v
  }
  return null
}

// checkedAtMs 为 D1 checked_at 解析出的毫秒时间戳（解析不出来传 NaN）。
export function isUsableCachedUrl(url, checkedAtMs, now = Date.now()) {
  if (!Number.isFinite(checkedAtMs)) return false
  if (checkedAtMs - now > CLOCK_SKEW_MS) return false
  const expiry = parseSignedExpiry(url)
  if (expiry != null) return now < expiry - SIGNED_EXPIRY_SAFETY_MS
  return now - checkedAtMs <= UNKNOWN_EXPIRY_MAX_AGE_MS
}

export function parseSqliteTimestamp(value) {
  if (value == null || value === '') return NaN
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN
  const s = String(value).trim()
  const ms = /^\d+$/.test(s) ? Number(s) : Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z')
  return Number.isFinite(ms) ? ms : NaN
}
