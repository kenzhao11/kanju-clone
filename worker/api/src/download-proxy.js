// 下载转发签名：只放行 /api/play 刚发出的地址，绝不做开放代理。
// token 里带 HMAC 签名 + 过期时间；文件模式只认原地址整文件（含 Range），
// 分片模式只认同源同目录下的分片/播放列表，避免拿去转发任意 URL。
const encoder = new TextEncoder()
export const DOWNLOAD_GRANT_TTL_MS = 6 * 60 * 60_000
const DOMAIN = 'episode-download:v1'

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const b64urlEncode = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function macHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(msg)))
}

function bytesToB64url(bytes) {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function issueDownloadGrant(secret, url, now = Date.now()) {
  if (!secret || !url) return null
  try {
    new URL(url)
  } catch {
    return null
  }
  const claims = { url: String(url), expiresAt: now + DOWNLOAD_GRANT_TTL_MS, nonce: crypto.randomUUID() }
  const payload = bytesToB64url(encoder.encode(JSON.stringify(claims)))
  const mac = await macHex(secret, `${DOMAIN}.${payload}`)
  return `v1.${payload}.${mac}`
}

export async function verifyDownloadGrant(secret, token, now = Date.now()) {
  if (!secret || typeof token !== 'string' || token.length > 8192) return null
  const match = /^v1\.([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/.exec(token)
  if (!match) return null
  const [, payload, mac] = match
  const expected = await macHex(secret, `${DOMAIN}.${payload}`)
  if (expected.length !== mac.length) return null
  let diff = 0
  for (let i = 0; i < mac.length; i++) diff |= mac.charCodeAt(i) ^ expected.charCodeAt(i)
  if (diff !== 0) return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), (c) => c.charCodeAt(0))
    const claims = JSON.parse(new TextDecoder().decode(bytes))
    if (!claims.url || !Number.isFinite(claims.expiresAt) || claims.expiresAt <= now) return null
    new URL(claims.url)
    return { url: claims.url, expiresAt: claims.expiresAt }
  } catch {
    return null
  }
}

const SEGMENT_EXT = /\.(ts|m4s|aac|mp3|mp4|m4v|mov|webm|mkv|m3u8|vtt|bin|key|dat|pem|png|jpe?g|webp|gif)$/i

// 返回可转发的完整 URL；不合规返回 null。
export function authorizeDownloadUrl(grantUrl, requestedUrl, mode) {
  let grant
  let req
  try {
    grant = new URL(String(grantUrl || ''))
    req = new URL(String(requestedUrl || grantUrl))
  } catch {
    return null
  }
  if (!/^https?:$/.test(grant.protocol)) return null
  if (mode === 'file') {
    return req.href === grant.href ? req.href : null
  }
  // segment：同源 + 播放列表同目录（含子目录）+ 分片类扩展名
  if (req.origin !== grant.origin) return null
  const dir = grant.pathname.slice(0, grant.pathname.lastIndexOf('/') + 1)
  if (!req.pathname.startsWith(dir)) return null
  if (!SEGMENT_EXT.test(req.pathname)) return null
  return req.href
}

export function contentDispositionAttachment(name) {
  const clean = String(name || 'episode.mp4').replace(/[\u0000-\u001f"\\]/g, '').trim() || 'episode.mp4'
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`
}
