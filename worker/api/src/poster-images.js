// TMDB 高清海报/横图：路径校验与自有 Worker 图片代理地址。
// D1 中存相对路径（/api/img/tmdb/<size>/<file>），由本 Worker 代理 image.tmdb.org 并缓存。

export const TMDB_IMAGE_ORIGIN = 'https://image.tmdb.org/t/p'
export const TMDB_IMAGE_SIZES = new Set(['w500', 'w1280'])
export const TMDB_FILE_RE = /^[A-Za-z0-9_-]{8,80}\.(?:jpg|jpeg|png|webp)$/
const IMAGE_CACHE_ORIGIN = 'https://kanju-img.internal'

// 把 D1 里的 TMDB 文件路径（/xxxx.jpg）生成自有代理路径；不合法返回空串。
export function hdImagePath(size, file) {
  const raw = String(file || '').trim().replace(/^\/+/, '')
  if (!TMDB_IMAGE_SIZES.has(size)) return ''
  if (!TMDB_FILE_RE.test(raw)) return ''
  return `/api/img/tmdb/${size}/${raw}`
}

export function parseTmdbImagePath(pathname) {
  const m = /^\/api\/img\/tmdb\/([^/]+)\/([^/]+)$/.exec(String(pathname || ''))
  if (!m) return null
  const size = m[1]
  let file = ''
  try {
    file = decodeURIComponent(m[2])
  } catch {
    return null
  }
  if (!TMDB_IMAGE_SIZES.has(size) || !TMDB_FILE_RE.test(file)) return null
  return { size, file, upstream: `${TMDB_IMAGE_ORIGIN}/${size}/${file}`, cacheKey: `${IMAGE_CACHE_ORIGIN}/tmdb/${size}/${file}` }
}

export function isHdImagePath(value) {
  const raw = String(value ?? '').trim()
  return /^\/api\/img\/tmdb\/(?:w500|w1280)\/[A-Za-z0-9_-]{8,80}\.(?:jpg|jpeg|png|webp)$/.test(raw)
}

export async function handleTmdbImage(request, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' } })
  }
  const parsed = parseTmdbImagePath(url.pathname)
  if (!parsed) return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } })
  const cache = typeof caches !== 'undefined' && caches?.default ? caches.default : null
  const cacheKey = new Request(parsed.cacheKey, { method: 'GET' })
  if (cache) {
    const hit = await cache.match(cacheKey)
    if (hit) {
      const headers = new Headers(hit.headers)
      headers.set('cache-control', 'public, max-age=31536000, immutable')
      headers.set('x-content-type-options', 'nosniff')
      headers.set('access-control-allow-origin', '*')
      return new Response(request.method === 'HEAD' ? null : hit.body, { status: 200, headers })
    }
  }
  let upstream
  try {
    upstream = await fetch(parsed.upstream, {
      headers: { accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8', 'user-agent': 'Mozilla/5.0 (compatible; kanju-api/1.0)' },
      signal: AbortSignal.timeout(20000),
      cf: { cacheEverything: true, cacheTtl: 86400 },
    })
  } catch {
    return new Response('Bad Gateway', { status: 502, headers: { 'cache-control': 'no-store' } })
  }
  const type = String(upstream.headers.get('content-type') || '').toLowerCase()
  if (!upstream.ok || !type.startsWith('image/')) {
    return new Response('Not Found', { status: upstream.status === 404 ? 404 : 502, headers: { 'cache-control': 'no-store' } })
  }
  const headers = new Headers()
  headers.set('content-type', type)
  headers.set('cache-control', 'public, max-age=31536000, immutable')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('access-control-allow-origin', '*')
  const body = await upstream.arrayBuffer()
  const response = new Response(body, { status: 200, headers })
  if (cache) await cache.put(cacheKey, response.clone()).catch(() => {})
  return new Response(request.method === 'HEAD' ? null : response.body, { status: 200, headers })
}
