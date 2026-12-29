// 下载解析策略实测（只读线上接口）：按「App 现在的策略」和「网页的策略」各跑 10 个冷集。
// 用法：node docs/dl-resolve-measure.mjs --out docs/dl-resolve-measure-before.json [--per 10] [--proxy http://127.0.0.1:8202]
// 说明：
// - 「冷集」= D1 sources 表里该集没有任何行（用 wrangler d1 execute 只读 SELECT 核对）。
// - /api/play 解析成功会写 D1 sources，一集被任一策略跑过就不再是冷集，所以两种策略各用一组冷集
//   （从同一批候选里交替分配），跑前再核对一次 sources 行数为 0。
// - 网页策略镜像 src/pages/player.js 的 resolveEpisodeSource：
//   ensureLines(/api/lines) → rankDownloadLines → 过滤 dead/dup/member → 逐条 resolvePlay(strict:true)，不重试。
// - App 策略镜像 ios/ZhuijuAI/AppBootstrap.js 的 resolveDownloadEpisode + resolveEpisodeUrlUnlimited：
//   线路取 /api/lines options 只按标签排序（不过滤状态）→ 每条先非 strict /api/play（402/429/5xx/网络错误
//   退避 5s、15s 重试 2 次）→ verified!==true 时探一次（MP4 Range 0-0 / HLS 取清单看 #EXTM3U）→ 探到死链再 strict。
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { rankDownloadLines, downloadLineKey } from '../src/download-line-policy.js';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const OUT = arg('--out', 'docs/dl-resolve-measure.json');
const PER = Number(arg('--per', '10'));
const PROXY = arg('--proxy', process.env.HTTPS_PROXY || 'http://127.0.0.1:8202');
const STRATEGIES = arg('--strategies', 'app,web').split(',').map((x) => x.trim()).filter(Boolean);
const ONLY = arg('--only', '');
const API = arg('--api', 'https://kanju-api.kenzhao123.workers.dev');
const API_DIR = new URL('../worker/api', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const RETRY_DELAYS = [5000, 15000];

function curl(argsList, timeoutMs) {
  const started = Date.now();
  const r = spawnSync('curl.exe', argsList, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs + 5000 });
  return { status: r.status === 0 ? 0 : (r.status === null ? 28 : r.status), stdout: r.stdout || '', stderr: r.stderr || '', ms: Date.now() - started };
}

function httpGet(url, { headers = {}, timeoutMs = 60000 } = {}) {
  const a = ['-sS', '-x', PROXY, '--max-time', String(Math.ceil(timeoutMs / 1000)), '-w', '\n%{http_code}'];
  for (const [k, v] of Object.entries(headers)) a.push('-H', `${k}: ${v}`);
  a.push(url);
  const r = curl(a, timeoutMs);
  if (r.status !== 0) return { status: 0, body: '', error: (r.stderr || `curl exit ${r.status}`).slice(0, 160), ms: r.ms };
  const text = r.stdout;
  const at = text.lastIndexOf('\n');
  const code = Number(text.slice(at + 1).trim()) || 0;
  return { status: code, body: text.slice(0, at), ms: r.ms };
}

function probe(url, kind) {
  // 与 App 的 probeTentativeUrl 语义一致：明确被拒→false；能取到→true；不确定→null。
  const hls = kind === 'hls';
  const a = ['-sS', '-x', PROXY, '--max-time', '15', '-L', '--max-redirs', '5', '-A', 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36', '-e', 'https://zhuiju.dpdns.org/', '-w', '\n%{http_code}'];
  if (!hls) a.push('-r', '0-0', '-o', 'NUL');
  a.push(url);
  const r = curl(a, 15000);
  if (r.status !== 0) return null;
  const text = r.stdout;
  const at = text.lastIndexOf('\n');
  const status = Number(text.slice(at + 1).trim()) || 0;
  const body = text.slice(0, at);
  if (status === 402 || status === 403 || status === 404) return false;
  if (hls) {
    if (status < 200 || status >= 300) return false;
    return body.includes('#EXTM3U') ? true : false;
  }
  return (status === 200 || status === 206) ? true : null;
}

function validatePlay(data, showId, ep) {
  if (!data || data.error) return { reason: String((data && data.error) || 'no-source') };
  if (String(data.showId) !== String(showId) || Number(data.idx) !== Number(ep)) return { reason: 'mismatch' };
  if (data.kind !== 'mp4' && data.kind !== 'hls') return { reason: 'unsupported-kind' };
  let media;
  try { media = new URL(data.url); } catch { return { reason: 'bad-url' }; }
  if (!/^https?:$/.test(media.protocol) || media.username || media.password) return { reason: 'bad-url' };
  if (media.hostname === 'zhuiju.dpdns.org') return { reason: 'page-url' };
  const isHls = data.kind === 'hls' || /\.m3u8(?:[?#]|$)/i.test(media.href);
  return { url: media.href, kind: isHls ? 'hls' : 'mp4', verified: data.verified === true, reason: '' };
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function playRequest(showId, ep, line, strict, stat) {
  const query = `${API}/api/play?show=${encodeURIComponent(showId)}&ep=${encodeURIComponent(ep)}`
    + (line ? `&line=${encodeURIComponent(line)}` : '') + (strict ? '&strict=1' : '');
  stat.playRequests += 1;
  const r = httpGet(query, { timeoutMs: 60000 });
  stat.http = r.status;
  stat.requests.push({ strict, http: r.status, ms: r.ms });
  if (r.status === 0) return { netError: true, ms: r.ms };
  if (r.status < 200 || r.status >= 300) return { http: r.status, ms: r.ms };
  let data = null;
  try { data = JSON.parse(r.body); } catch { return { badJson: true, ms: r.ms }; }
  return { data, http: r.status, ms: r.ms };
}

// 网页策略：strict 一次，不重试、不探针。
async function resolveWeb(showId, ep) {
  const stat = { playRequests: 0, retries: 0, probes: 0, http: 0, requests: [], lines: [] };
  const started = Date.now();
  const linesRes = httpGet(`${API}/api/lines?show=${encodeURIComponent(showId)}&ep=${encodeURIComponent(ep)}`, { timeoutMs: 30000 });
  stat.linesHttp = linesRes.status;
  let options = [];
  try { options = JSON.parse(linesRes.body).options || []; } catch { options = []; }
  stat.linesOptions = options.length;
  const candidates = rankDownloadLines(options).filter((o) => o.status !== 'dead' && o.status !== 'dup' && o.status !== 'member');
  stat.lines = candidates.map((o) => String(o.label || o.lineKey || o.key || ''));
  for (const candidate of candidates) {
    const line = downloadLineKey(candidate);
    const label = String(candidate.label || line);
    const r = await playRequest(showId, ep, line, true, stat);
    const entry = { line, label, ok: false, ms: r.ms || 0, http: r.http || 0 };
    if (r.data) {
      const checked = validatePlay(r.data, showId, ep);
      if (checked.url) { entry.ok = true; entry.kind = checked.kind; entry.verified = checked.verified; }
      else entry.reason = checked.reason || String(r.data.error || '');
    } else entry.reason = r.netError ? 'network' : (r.badJson ? 'bad-json' : `http-${r.http}`);
    stat.lines[stat.lines.indexOf(label)] = `${label}${entry.ok ? ' ✓' : ' ✗'}`;
    if (entry.ok) {
      return { ok: true, ms: Date.now() - started, line, label, kind: entry.kind, verified: entry.verified, ...stat };
    }
  }
  return { ok: false, ms: Date.now() - started, reason: 'no-downloadable-line', ...stat };
}

// App 策略：非 strict 可重试（5s/15s）→ verified=false 探一次 → 死链再 strict。
async function resolveApp(showId, ep) {
  const stat = { playRequests: 0, retries: 0, probes: 0, http: 0, requests: [], lines: [] };
  const started = Date.now();
  const linesRes = httpGet(`${API}/api/lines?show=${encodeURIComponent(showId)}&ep=${encodeURIComponent(ep)}`, { timeoutMs: 30000 });
  stat.linesHttp = linesRes.status;
  let options = [];
  try { options = JSON.parse(linesRes.body).options || []; } catch { options = []; }
  stat.linesOptions = options.length;
  // App 的线路来自页面 .pl-line 按钮：按标签四档排序，不过滤 dead/dup/member。
  const ordered = options.map((line, index) => ({ line, index })).sort((a, b) => appLineRank(a.line) - appLineRank(b.line) || a.index - b.index).map((x) => x.line);
  stat.lines = ordered.map((o) => String(o.label || o.lineKey || o.key || ''));
  async function attemptLine(line, strict, retriesLeft) {
    const r = await playRequest(showId, ep, line, strict, stat);
    if (r.netError || (r.http === 402 || r.http === 429 || r.http === 500 || r.http === 502 || r.http === 503)) {
      if (retriesLeft > 0) {
        stat.retries += 1;
        await sleep(RETRY_DELAYS[Math.min(RETRY_DELAYS.length - 1, 2 - retriesLeft)]);
        return attemptLine(line, strict, retriesLeft - 1);
      }
      return { reason: r.netError ? 'network' : `http-${r.http}` };
    }
    if (r.http && (r.http < 200 || r.http >= 300)) return { reason: `http-${r.http}` };
    if (!r.data) return { reason: 'bad-json' };
    const checked = validatePlay(r.data, showId, ep);
    if (!checked.url) return { reason: checked.reason || String(r.data.error || '') };
    return checked;
  }
  for (const option of ordered) {
    const line = downloadLineKey(option);
    const label = String(option.label || line);
    const first = await attemptLine(line, false, 2);
    if (!first.url) {
      stat.lines[stat.lines.indexOf(label)] = `${label} ✗`;
      continue;
    }
    let final = first;
    if (!first.verified) {
      stat.probes += 1;
      const alive = probe(first.url, first.kind);
      if (alive === false) {
        const strictResult = await attemptLine(line, true, 2);
        if (strictResult.url) final = strictResult;
        else final = { reason: strictResult.reason || first.reason || 'strict-failed' };
      }
    }
    if (final.url) {
      stat.lines[stat.lines.indexOf(label)] = `${label} ✓`;
      return { ok: true, ms: Date.now() - started, line, label, kind: final.kind, verified: final.verified, ...stat };
    }
    stat.lines[stat.lines.indexOf(label)] = `${label} ✗`;
  }
  return { ok: false, ms: Date.now() - started, reason: 'no-downloadable-line', ...stat };
}

function appLineRank(line) {
  const label = String((line && line.label) || '');
  const q = downloadQuality(line);
  if (/官方/i.test(label) && q === 1080) return 0;
  if (q === 1080) return 1;
  if (/官方/i.test(label)) return 2;
  return 3;
}
function downloadQuality(line) {
  const explicit = Number(line && line.quality);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const label = String((line && line.label) || '');
  if (/4K|UHD/i.test(label)) return 2160;
  const m = label.match(/(\d{3,4})\s*[pP]?/);
  if (m) return Number(m[1]);
  if (/高清|HD/i.test(label)) return 720;
  return 0;
}

const WRANGLER_JS = process.env.WRANGLER_JS || 'C:/Users/kenzh/AppData/Roaming/npm/node_modules/wrangler/bin/wrangler.js';
function d1(sql) {
  const r = spawnSync(process.execPath, [WRANGLER_JS, 'd1', 'execute', 'kanju-db', '--remote', '--json', '--command', sql], { cwd: API_DIR, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`d1 failed: ${(r.stderr || r.stdout || '').slice(0, 400)}`);
  const text = r.stdout;
  const start = text.indexOf('[');
  const parsed = JSON.parse(text.slice(start));
  return parsed[0].results;
}

function sourceCount(showId, ep) {
  const escaped = String(showId).replace(/'/g, "''");
  return d1(`SELECT COUNT(*) AS n FROM sources WHERE show_id='${escaped}' AND ep_idx=${Number(ep)}`)[0].n;
}

async function pickCold(need) {
  const shows = [];
  for (const page of [1, 2, 3]) {
    const r = httpGet(`${API}/api/list?cat=${encodeURIComponent('电视剧')}&limit=30&page=${page}`, { timeoutMs: 30000 });
    try { for (const item of (JSON.parse(r.body).items || [])) shows.push({ id: item.id, title: item.title }); } catch { /* skip */ }
  }
  const titleById = new Map(shows.map((s) => [s.id, s.title]));
  const ids = [...titleById.keys()];
  const candidates = [];
  for (let start = 0; start < ids.length; start += 20) {
    const batch = ids.slice(start, start + 20);
    const list = batch.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const rows = d1(
      `SELECT a.show_id AS id, a.idx AS ep FROM episodes a WHERE a.show_id IN (${list}) AND a.idx BETWEEN 2 AND 24 `
      + `AND EXISTS(SELECT 1 FROM sources s WHERE s.show_id=a.show_id AND s.status='ok') `
      + `AND NOT EXISTS(SELECT 1 FROM sources x WHERE x.show_id=a.show_id AND x.ep_idx=a.idx) ORDER BY a.show_id, a.idx`
    );
    for (const row of rows) candidates.push({ id: row.id, title: titleById.get(row.id) || '', ep: Number(row.ep) });
  }
  const picked = [];
  const usedShows = new Set();
  for (const candidate of candidates) {
    if (usedShows.has(candidate.id)) continue;
    usedShows.add(candidate.id);
    picked.push(candidate);
    if (picked.length >= need) break;
  }
  return picked;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function summarize(rows) {
  const ok = rows.filter((r) => r.ok);
  const ms = ok.map((r) => r.ms);
  return {
    cases: rows.length,
    ok: ok.length,
    failed: rows.length - ok.length,
    medianMs: median(ms),
    maxMs: ms.length ? Math.max(...ms) : null,
    minMs: ms.length ? Math.min(...ms) : null,
    playRequestsTotal: rows.reduce((sum, r) => sum + (r.playRequests || 0), 0),
    playRequestsAvg: rows.length ? Number((rows.reduce((sum, r) => sum + (r.playRequests || 0), 0) / rows.length).toFixed(2)) : 0,
    retriesTotal: rows.reduce((sum, r) => sum + (r.retries || 0), 0),
    probesTotal: rows.reduce((sum, r) => sum + (r.probes || 0), 0),
  };
}

async function main() {
  const perStrategy = PER;
  let candidates = await pickCold(perStrategy * 2);
  if (ONLY) candidates = ONLY.split(',').map((pair) => { const [id, ep] = pair.split(':'); return { id, ep: Number(ep), title: '' }; });
  if (candidates.length < perStrategy * 2 && !ONLY) console.error(`only ${candidates.length} cold candidates found`);
  const casesByStrategy = {};
  STRATEGIES.forEach((name, index) => { casesByStrategy[name] = candidates.filter((_, i) => i % STRATEGIES.length === index).slice(0, perStrategy); });
  const payload = {
    startedAt: new Date().toISOString(),
    api: API,
    proxy: PROXY,
    method: {
      perStrategy,
      coldDefinition: 'D1 sources rows for that (show, ep) = 0 before the run',
      note: 'each strategy gets its own 10 cold episodes from the same candidate pool because /api/play writes sources rows; alternating assignment',
      web: 'player.js resolveEpisodeSource: /api/lines -> rankDownloadLines -> filter dead/dup/member -> /api/play strict=1 per line, no retry',
      app: 'AppBootstrap resolveDownloadEpisode (legacy, no web entry): /api/lines options ordered by label rank (no status filter) -> /api/play non-strict with 5s/15s retries on 402/429/5xx/network -> probe when verified=false -> strict when probe dead',
      appNew: 'bootstrap with window.__zhuijuDownloadSource entry (non-current cold episode): player.js resolveEpisodeSource = web strategy (strict=1, dead/dup/member filtered). Current playing episode returns currentSource directly with 0 /api/play calls (covered by unit tests, not a cold-resolve case).',
    },
    results: [],
  };
  const runOne = async (strategy, sample) => {
    const before = sourceCount(sample.id, sample.ep);
    const base = { strategy, showId: sample.id, title: sample.title, ep: sample.ep, coldBefore: before };
    if (before !== 0) {
      const skipped = { ...base, ok: false, skipped: `not cold (${before} sources rows)`, ms: 0, playRequests: 0, retries: 0, probes: 0 };
      payload.results.push(skipped);
      writeFileSync(OUT, JSON.stringify(payload, null, 2));
      console.log(JSON.stringify({ strategy, title: sample.title, ep: sample.ep, skipped: skipped.skipped }));
      return;
    }
    const started = Date.now();
    const result = strategy === 'app' ? await resolveApp(sample.id, sample.ep) : await resolveWeb(sample.id, sample.ep);
    const row = { ...base, ...result, wallMs: Date.now() - started };
    delete row.requests;
    payload.results.push(row);
    writeFileSync(OUT, JSON.stringify(payload, null, 2));
    console.log(JSON.stringify({ strategy, title: sample.title, ep: sample.ep, ok: row.ok, ms: row.ms, playRequests: row.playRequests, retries: row.retries, probes: row.probes, line: row.label || '', reason: row.reason || '' }));
  };
  for (const name of STRATEGIES) {
    for (const sample of casesByStrategy[name] || []) await runOne(name, sample);
  }
  payload.summary = {};
  for (const name of STRATEGIES) payload.summary[name] = summarize(payload.results.filter((r) => r.strategy === name && !r.skipped));
  payload.finishedAt = new Date().toISOString();
  writeFileSync(OUT, JSON.stringify(payload, null, 2));
  console.log(JSON.stringify(payload.summary, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
