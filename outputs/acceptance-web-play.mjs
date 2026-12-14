// 验收脚本：30 部热门第 1 集 + 喜人/凡人专项 + 直链 Range 逐条验证（走 curl 以用本机代理）
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const NL = String.fromCharCode(10)
const SEP = '__HTTP__'
function curl(url, extra = []) {
  const out = execFileSync('curl', ['-sS', '-m', '60', '-w', NL + SEP + '%{http_code}', ...extra, url], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  const idx = out.lastIndexOf(NL + SEP)
  return { body: out.slice(0, idx), http: Number(out.slice(idx + NL.length + SEP.length)) }
}
async function jget(url) { return JSON.parse(curl(url).body) }
const BASE = 'https://kanju-api-staging.kenzhao123.workers.dev'
const out = { warm: null, hot: [], xiren: null, fanren: null }
const t0 = Date.now()
out.warm = await jget(`${BASE}/api/health`)
console.log('warm', JSON.stringify(out.warm), Date.now() - t0, 'ms')

async function play(show, ep = 0) {
  const s = Date.now()
  try {
    const r = curl(`${BASE}/api/play?show=${encodeURIComponent(show)}&ep=${ep}`)
    const j = JSON.parse(r.body || '{}')
    return { show, ep, ms: Date.now() - s, http: r.http, provider: j.provider || '', line: j.line || '', hasUrl: !!j.url, url: j.url || '', error: j.error || '', retryable: j.retryable, verified: j.verified, fastDefault: !!j.fastDefault, verifiedSourceCache: !!j.verifiedSourceCache }
  } catch (e) {
    return { show, ep, ms: Date.now() - s, http: 0, error: String(e?.stdout || e).slice(0, 120), hasUrl: false }
  }
}
async function rangeCheck(url) {
  if (!url) return null
  try {
    return curl(url, ['-H', 'Range: bytes=0-65535', '-I']).http
  } catch (e) { return `ERR:${String(e?.stderr || e).slice(0, 80)}` }
}

const hot = []
for (const cat of ['tv', 'movie', 'anime']) {
  const j = await jget(`${BASE}/api/list?cat=${cat}&sort=heat&page=1&limit=10`)
  for (const it of (j.items || [])) hot.push({ cat, id: it.id, title: it.title })
}
console.log('hot count', hot.length)
for (const h of hot) {
  const p = await play(h.id, 0)
  const range = p.hasUrl ? await rangeCheck(p.url) : null
  out.hot.push({ ...h, ...p, range })
  console.log(`${h.cat} ${h.title} http=${p.http} ${p.ms}ms provider=${p.provider}/${p.line} url=${p.hasUrl} range=${range} err=${p.error}`)
}

const XIREN = 'av_RklngymeRF439tkSuuLlLRUuwX7FdaRGiPmwOrsoT3Ee_Jjx6UOYlSkKKkQ-1tjo2XqNO5QR9krdX2o'
try {
  const s = await jget(`${BASE}/api/show?id=${encodeURIComponent(XIREN)}`)
  const eps = s.episodes || []
  const target = eps.find((e) => String(e.label).includes('20261211'))
  const p = target ? await play(XIREN, target.idx) : null
  const range = p?.hasUrl ? await rangeCheck(p.url) : null
  out.xiren = { episodeCount: eps.length, labels: eps.map((e) => e.label), target, play: p, range }
  console.log('XIREN eps', eps.length, 'target', JSON.stringify(target), 'play', JSON.stringify(p), 'range', range)
} catch (e) { out.xiren = { error: String(e) } }

try {
  const j = await jget(`${BASE}/api/list?q=${encodeURIComponent('凡人修仙传')}&limit=5`)
  const hit = (j.items || []).find((i) => String(i.title).includes('凡人修仙传'))
  const p = hit ? await play(hit.id, 0) : null
  const range = p?.hasUrl ? await rangeCheck(p.url) : null
  out.fanren = { hit, play: p, range }
  console.log('FANREN', JSON.stringify(out.fanren))
} catch (e) { out.fanren = { error: String(e) } }

const ok = out.hot.filter((h) => h.hasUrl)
out.summary = {
  total: out.hot.length,
  gotUrl: ok.length,
  rangeOk: ok.filter((h) => h.range === 200 || h.range === 206).length,
  rangeBad: ok.filter((h) => !(h.range === 200 || h.range === 206)).map((h) => ({ title: h.title, range: h.range, provider: h.provider })),
  errors1102: out.hot.filter((h) => /1102/.test(h.error || '')).length,
  bare500: out.hot.filter((h) => h.http === 500).length,
  tokenInsufficient: out.hot.filter((h) => /playback_token_insufficient/.test(h.error || '')).length,
  officialShare: ok.filter((h) => /官方|official/.test(h.line)).length,
  timesMs: out.hot.map((h) => h.ms).sort((a, b) => a - b),
}
const times = out.summary.timesMs
out.summary.medianMs = times[Math.floor(times.length / 2)]
out.summary.maxMs = times[times.length - 1]
console.log('SUMMARY', JSON.stringify(out.summary, null, 1))
writeFileSync(new URL('./acceptance-web-play-result.json', import.meta.url), JSON.stringify(out, null, 1))
