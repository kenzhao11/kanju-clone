// 仅转发 /api/play 已核实字节头为 MP4（ftyp）、但上游 Content-Type 非 video/* 的直链。
// 修正 Content-Type 为 video/mp4 并透传 Range；HMAC 签名防开放代理，不在内存缓存整文件。
const DOMAIN = 'official-mp4-proxy:v1'
export const MP4_PROXY_TTL_MS = 30 * 60_000
const encoder = new TextEncoder()

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function sign(secret, msg) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(msg)))
}

export async function issueMp4ProxyToken(secret, url, now = Date.now()) {
  if (!secret || !url) return null
  try {
    const u = new URL(String(url))
    if (u.protocol !== 'https:' || u.username || u.password) return null
    if (!/(?:^|\.)byteimg\.com$/i.test(u.hostname)) return null
  } catch {
    return null
  }
  const payload = b64url(encoder.encode(JSON.stringify({ url: String(url), exp: now + MP4_PROXY_TTL_MS })))
  return `${payload}.${await sign(secret, `${DOMAIN}.${payload}`)}`
}

export async function verifyMp4ProxyToken(secret, token, now = Date.now()) {
  if (!secret || typeof token !== 'string' || token.length > 8192) return null
  const match = /^([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/.exec(token)
  if (!match) return null
  const [, payload, mac] = match
  const expected = await sign(secret, `${DOMAIN}.${payload}`)
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ mac.charCodeAt(i)
  if (diff !== 0) return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), (c) => c.charCodeAt(0))))
    if (!claims.url || !(claims.exp > now)) return null
    const u = new URL(claims.url)
    if (u.protocol !== 'https:' || u.username || u.password) return null
    if (!/(?:^|\.)byteimg\.com$/i.test(u.hostname)) return null
    return { url: claims.url }
  } catch {
    return null
  }
}

export function validByteRangeHeader(value) {
  if (!value) return true
  const match = /^bytes=(\d+)-(\d*)$/.exec(String(value).trim())
  if (!match) return false
  const start = Number(match[1])
  const end = match[2] === '' ? null : Number(match[2])
  if (!Number.isSafeInteger(start) || (end !== null && (!Number.isSafeInteger(end) || end < start))) return false
  return end === null || end - start < 64 * 1024 * 1024
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export async function handleMp4Proxy(request, env, token) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 })
  const verified = await verifyMp4ProxyToken(env.KJ_SECRET, token)
  if (!verified) return Response.json({ error: 'unauthorized' }, { status: 401 })
  const range = request.headers.get('range')
  if (!validByteRangeHeader(range)) return new Response('Requested Range Not Satisfiable', { status: 416 })
  const headers = { 'user-agent': UA }
  if (range) headers.range = range
  let upstream
  try {
    upstream = await fetch(verified.url, { method: request.method, headers, redirect: 'error', signal: AbortSignal.timeout(15000) })
  } catch {
    return Response.json({ error: 'upstream_unreachable' }, { status: 502 })
  }
  const out = new Headers({
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'content-type': 'video/mp4',
  })
  for (const name of ['content-range', 'content-length', 'accept-ranges']) {
    const value = upstream.headers.get(name)
    if (value) out.set(name, value)
  }
  if (!out.has('accept-ranges')) out.set('accept-ranges', 'bytes')
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: out })
}
