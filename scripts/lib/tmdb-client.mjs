import { spawn } from 'node:child_process'

export const TMDB_API_BASE = process.env.TMDB_API_BASE || 'https://api.themoviedb.org/3'

function curlText(url) {
  return new Promise((resolve, reject) => {
    const child = spawn('curl', ['-sS', '-L', '-m', '40', '--retry', '4', '--retry-delay', '1', '--retry-all-errors', '-w', '\n%{http_code}', url], { timeout: 180000 })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`curl_failed ${stderr.slice(0, 120)}`))
      else resolve(stdout)
    })
  })
}

// 统一 TMDB JSON 请求：默认经本机代理 curl（本机 Node fetch 在代理环境下易 SSL 失败），也可 KANJU_TMDB_USE_CURL=0 走 fetch。
export async function tmdbGet(pathname, query = {}, { apiKey = process.env.TMDB_API_KEY || '', token = process.env.TMDB_READ_TOKEN || '' } = {}) {
  const url = new URL(TMDB_API_BASE.replace(/\/+$/, '') + pathname)
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
  }
    if (!token) {
    if (!apiKey) throw new Error('缺少 TMDB_API_KEY')
    url.searchParams.set('api_key', apiKey)
  }
  const useCurl = (process.env.HTTPS_PROXY || process.env.https_proxy) && process.env.KANJU_TMDB_USE_CURL !== '0'
  if (useCurl || process.env.KANJU_TMDB_FORCE_CURL === '1') {
    const out = await curlText(url.href)
    const at = out.lastIndexOf('\n')
    const status = at >= 0 ? Number(out.slice(at + 1).trim()) : 0
    if (status < 200 || status >= 300) throw new Error(`TMDB ${pathname} HTTP ${status || 'unknown'}`)
    return JSON.parse(out.slice(0, at))
  }
  const headers = { accept: 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`TMDB ${pathname} HTTP ${res.status}`)
  return res.json()
}

export function curlDownloadToFile(url, dest, { timeoutSec = 180 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('curl', ['-sS', '-L', '-m', String(timeoutSec), '--retry', '3', '--retry-delay', '2', '--retry-all-errors', '-o', dest, '-w', '%{http_code}', url], { timeout: (timeoutSec + 20) * 1000 })
    let meta = ''
    let stderr = ''
    child.stdout.on('data', (d) => { meta += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', reject)
    child.on('close', (code) => {
      const status = Number(String(meta).trim())
      if (code !== 0 || status < 200 || status >= 300) reject(new Error(`下载失败 HTTP ${status || code}: ${stderr.slice(0, 120)}`))
      else resolve(dest)
    })
  })
}
