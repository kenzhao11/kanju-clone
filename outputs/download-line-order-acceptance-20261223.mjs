import { writeFileSync } from 'node:fs'
const API = 'https://kanju-api.kenzhao123.workers.dev'
const OUT = new URL('./download-line-order-acceptance-20261223.json', import.meta.url)
const headers = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36' }
const quality = (label = '') => {
  if (/4K|UHD/i.test(label)) return 2160
  const m = String(label).match(/(\d{3,4})\s*[pP]?/)
  if (m) return Number(m[1])
  return /高清|HD/i.test(label) ? 720 : 0
}
const rank = (line) => {
  const q = Number(line.quality) || quality(line.label)
  if (/官方/i.test(line.label) && q === 1080) return 0
  if (q === 1080) return 1
  if (/官方/i.test(line.label)) return 2
  return 3
}
const ordered = (lines) => lines.map((line, index) => ({ line, index })).sort((a, b) => rank(a.line) - rank(b.line) || a.index - b.index).map((x) => x.line)
const rankPlaybackBefore = (lines) => [...lines].sort((a, b) => {
  const aq = Number(a.quality) || quality(a.label), bq = Number(b.quality) || quality(b.label)
  if ((aq === 1080) !== (bq === 1080)) return aq === 1080 ? -1 : 1
  return bq - aq
})
const json = async (url, options = {}) => {
  const started = Date.now()
  try {
    const r = await fetch(url, { ...options, headers: { ...headers, ...(options.headers || {}) }, signal: AbortSignal.timeout(45000) })
    const body = await r.json().catch(() => null)
    return { status: r.status, body, ms: Date.now() - started }
  } catch (e) { return { status: 0, error: String(e), ms: Date.now() - started } }
}
async function pickTitles() {
  const target = await json(`${API}/api/list?q=${encodeURIComponent('请再好好活一次')}&limit=5`)
  const picked = []
  const add = (item, group) => { if (item && !picked.some((x) => x.id === item.id)) picked.push({ ...item, group }) }
  add((target.body?.items || []).find((x) => x.title === '请再好好活一次') || target.body?.items?.[0], 'target')
  for (const [cat, group] of [['tv', '剧'], ['movie', '电影'], ['anime', '动漫']]) {
    const r = await json(`${API}/api/list?cat=${cat}&sort=heat&limit=8`)
    for (const item of (r.body?.items || []).slice(0, 3)) add(item, group)
  }
  return picked.slice(0, 10)
}
async function probeMedia(source) {
  if (!source?.url) return { ok: false, reason: source?.error || 'no url' }
  try {
    const headers = { ...headers, range: 'bytes=0-65535' }
    if (source.kind === 'hls' || /\.m3u8(?:[?#]|$)/i.test(source.url)) headers.range = 'bytes=0-65535'
    const r = await fetch(source.url, { headers, signal: AbortSignal.timeout(30000), redirect: 'follow' })
    const bytes = new Uint8Array(await r.arrayBuffer()).slice(0, 65536)
    const isHls = /#EXTM3U/.test(new TextDecoder().decode(bytes))
    const isMp4 = /video|octet-stream/i.test(r.headers.get('content-type') || '') || (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70)
    return { ok: r.ok && (isHls || isMp4), status: r.status, kind: isHls ? 'hls' : (isMp4 ? 'mp4' : 'unknown'), bytes: bytes.length, contentType: r.headers.get('content-type') || '' }
  } catch (e) { return { ok: false, reason: String(e) } }
}
async function tryResolve(showId, ep, lines, excluded = new Set()) {
  const attempts = []
  const started = Date.now()
  for (const line of lines) {
    if (excluded.has(line.key || `${line.provider}|${line.label}`)) continue
    const key = line.key || line.lineKey || `${line.provider}|${line.label}`
    const r = await json(`${API}/api/play?show=${encodeURIComponent(showId)}&ep=${ep}&line=${encodeURIComponent(key)}&strict=1`)
    const src = r.body || {}
    const media = r.status === 200 && src.url ? await probeMedia({ ...src, kind: src.kind || (/\.m3u8/i.test(src.url) ? 'hls' : 'mp4') }) : { ok: false, reason: src.error || `HTTP ${r.status}` }
    attempts.push({ line: line.label, key, status: r.status, ms: r.ms, media, url: src.url || '', error: src.error || media.reason || '' })
    if (media.ok) return { ok: true, line: line.label, attempts, ms: Date.now() - started, url: src.url, kind: media.kind }
  }
  return { ok: false, attempts, ms: Date.now() - started, reason: '本集暂无可下载线路' }
}
const titles = await pickTitles()
const rows = []
for (const item of titles) {
  const linesRes = await json(`${API}/api/lines?show=${encodeURIComponent(item.id)}&ep=0`)
  const lines = linesRes.body?.options || []
  const beforeLines = rankPlaybackBefore(lines)
  const afterLines = ordered(lines)
  const before = await tryResolve(item.id, 0, beforeLines)
  const after = await tryResolve(item.id, 0, afterLines)
  const official1080 = afterLines.filter((l) => /官方/i.test(l.label) && (Number(l.quality) || quality(l.label)) === 1080)
  const fallback = official1080.length ? await tryResolve(item.id, 0, afterLines, new Set(official1080.map((l) => l.key || l.lineKey || `${l.provider}|${l.label}`))) : null
  rows.push({
    title: item.title, id: item.id, group: item.group, lineCount: lines.length,
    lines: lines.map((l) => l.label),
    beforeLine: before.line || '', beforeOk: before.ok, beforeMs: before.ms, beforeSwitchCount: Math.max(0, before.attempts?.length - 1 || 0), beforeAttempts: before.attempts || [],
    afterLine: after.line || '', afterOk: after.ok, afterMs: after.ms, afterSwitchCount: Math.max(0, after.attempts?.length - 1 || 0), afterAttempts: after.attempts || [],
    official1080Fallback: fallback ? { line: fallback.line || '', ok: fallback.ok, switchCount: Math.max(0, (fallback.attempts?.length || 0) - 1), attempts: fallback.attempts } : null,
  })
  console.log(JSON.stringify({ title: item.title, before: before.line || before.reason, beforeOk: before.ok, after: after.line || after.reason, afterOk: after.ok, fallback: fallback ? (fallback.line || fallback.reason) : 'n/a' }))
}
const report = { checkedAt: new Date().toISOString(), api: API, method: 'live /api/lines + strict /api/play + 64KB media probe', titles: rows }
writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n')
console.log('wrote', OUT.pathname, 'titles', rows.length)
