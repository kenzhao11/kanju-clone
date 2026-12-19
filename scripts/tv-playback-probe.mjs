// TV 播放接口基准脚本：不跟随 /tv/.../play 的 302，分别记录解析耗时、状态码、
// 上游首字节耗时与 http 上游导致的 502。密钥只从 --key-file 或 TVBOX_KEY 读取，不打印。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const args = Object.fromEntries(process.argv.slice(2).map((a, i, arr) => a.startsWith('--') ? [a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true] : null).filter(Boolean))
const outFile = args.out || 'evidence/tv-code8/probe.json'
const concurrency = Math.max(1, Number(args.concurrency || 4))
const playTimeout = Math.max(1000, Number(args.timeout || 12000))
let key = process.env.TVBOX_KEY || ''
if (!key && args['key-file']) {
  const text = readFileSync(args['key-file'], 'utf8')
  key = (text.match(/TVBOX_KEY[：:]\s*([^\s]+)/) || text.match(/\/tv\/([a-zA-Z0-9_-]+)\//) || [])[1] || ''
}
if (!key) { console.error('missing TVBOX_KEY / --key-file'); process.exit(2) }
const base = 'https://zhuiju.dpdns.org'
const safe = (s) => String(s ?? '').split(key).join('<KEY>')
const fetchTimed = async (url, options = {}, timeoutMs = 15000) => {
  const started = performance.now()
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { ...options, signal: ctl.signal })
    return { res, ms: Math.round(performance.now() - started) }
  } finally { clearTimeout(timer) }
}
const getJson = async (path) => {
  const { res, ms } = await fetchTimed(base + path, { headers: { 'user-agent': 'tv-probe' } }, 20000)
  const text = await res.text()
  let body = null
  try { body = JSON.parse(text) } catch { body = null }
  return { status: res.status, ms, body }
}
const parseLines = (from, urls) => {
  const names = String(from || '').split('$$$')
  const blocks = String(urls || '').split('$$$')
  return blocks.map((block, i) => {
    const entries = block.split('#').map((e) => {
      const at = e.indexOf('$')
      return at > 0 ? { label: e.slice(0, at), url: e.slice(at + 1) } : null
    }).filter(Boolean)
    return { label: names[i] || `线路${i + 1}`, entries }
  }).filter((l) => l.entries.length)
}
const probePlay = async (show, line, ep) => {
  const started = performance.now()
  let status = 0, location = '', reason = '', error = '', mediaStatus = 0, mediaMs = null, mediaType = ''
  try {
    const { res, ms } = await fetchTimed(ep.url, { redirect: 'manual', headers: { 'user-agent': 'tv-probe' } }, playTimeout)
    status = res.status
    location = res.headers.get('location') || ''
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      try { reason = JSON.parse(text).reason || '' } catch { reason = '' }
      if (!reason) reason = safe(text).slice(0, 120)
    }
    resolveMs = ms
  } catch (e) {
    error = e?.name === 'AbortError' ? 'timeout' : safe(e?.message || e)
  }
  if (status >= 300 && status < 400 && location) {
    try {
      const { res: m, ms } = await fetchTimed(location, { redirect: 'follow', headers: { 'user-agent': 'tv-probe', range: 'bytes=0-131071' } }, 8000)
      mediaStatus = m.status
      mediaMs = ms
      mediaType = m.headers.get('content-type') || ''
      await m.body?.cancel?.().catch(() => {})
    } catch (e) {
      mediaStatus = 0
      mediaMs = null
      error = error || (e?.name === 'AbortError' ? 'media_timeout' : safe(e?.message || e))
    }
  }
  let upstreamScheme = ''
  try { upstreamScheme = new URL(location).protocol.replace(':', '') } catch {}
  return {
    line: line.label,
    ep: ep.label,
    statusCode: status,
    resolveMs: Math.round(performance.now() - started) - (mediaMs || 0),
    mediaFirstByteMs: mediaMs,
    mediaStatus,
    mediaType,
    upstreamScheme,
    reason,
    error,
  }
}

const list = await getJson(`/tv/${encodeURIComponent(key)}/api.php/provide/vod?ac=list&pg=1`)
if (list.status !== 200 || !list.body?.list) { console.error('list failed', list.status); process.exit(1) }
const hot = list.body.list.slice(0, Math.max(10, Number(args.minShows || 10)))
const search = await getJson(`/tv/${encodeURIComponent(key)}/api.php/provide/vod?ac=list&wd=${encodeURIComponent('今天是太阳雨')}`)
const target = (search.body?.list || []).find((x) => x.vod_name === '今天是太阳雨') || (search.body?.list || [])[0]
const shows = []
const seen = new Set()
for (const s of [...(target ? [target] : []), ...hot]) {
  if (!s?.vod_id || seen.has(s.vod_id)) continue
  seen.add(s.vod_id)
  shows.push({ id: s.vod_id, title: s.vod_name })
}
if (!shows.some((s) => s.title === '今天是太阳雨')) console.error('warning: target show not found in search')

const detailResults = await Promise.all(shows.map(async (s) => {
  const d = await getJson(`/tv/${encodeURIComponent(key)}/api.php/provide/vod?ac=detail&ids=${encodeURIComponent(s.id)}`)
  const item = d.body?.list?.[0]
  if (!item) return { ...s, lines: [], error: `detail_${d.status}` }
  const lines = parseLines(item.vod_play_from, item.vod_play_url)
  return { ...s, lines }
}))

const jobs = []
for (const s of detailResults) for (const line of s.lines) {
  const ep = line.entries[0]
  if (ep) jobs.push({ show: s, line, ep })
}
const results = new Array(jobs.length)
let next = 0
let resolveMs = 0
const workers = Array.from({ length: concurrency }, async () => {
  while (true) {
    const i = next++
    if (i >= jobs.length) return
    const job = jobs[i]
    const r = await probePlay(job.show, job.line, job.ep)
    results[i] = { showId: job.show.id, showTitle: job.show.title, ...r }
  }
})
await Promise.all(workers)
const flat = results.filter(Boolean)
const summary = { shows: detailResults.length, lines: flat.length, status302: flat.filter((r) => r.statusCode === 302).length, status502: flat.filter((r) => r.statusCode === 502).length, httpUpstream502: flat.filter((r) => r.statusCode === 502 && r.reason === 'insecure_upstream').length, other: flat.filter((r) => ![302, 502].includes(r.statusCode)).length }
const output = { measuredAt: new Date().toISOString(), base, showCount: detailResults.length, summary, results: flat, shows: detailResults.map((s) => ({ id: s.id, title: s.title, lines: s.lines.map((l) => l.label) })) }
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify(output, null, 2))
console.log(JSON.stringify({ outFile, showCount: output.showCount, summary }, null, 2))
