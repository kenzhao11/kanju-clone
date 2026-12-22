// 阶段0基线：在网页(桌面 Chrome) / 安卓手机版 WebView 上用同一片单逐部真实播放并计时。
// 用法: node measure_surface.cjs --surface web [--only 1,2] [--force] [--timeout 40000] [--ws <url>]
const http = require('http'), fs = require('fs'), path = require('path');
const WebSocket = require('C:/Users/kenzh/node_modules/ws');
const puppeteer = require('C:/Users/kenzh/node_modules/puppeteer');
const args = process.argv.slice(2);
const arg = (name, d) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : d;
};
const surface = arg('surface', 'web');
const base = String(arg('base', 'https://zhuiju.dpdns.org')).replace(/\/$/, '');
const only = arg('only', '');
const force = !!arg('force', false);
const diag = String(arg('diag', '') || '');
const outArg = String(arg('out', '') || '');
const TIMEOUT_MS = Number(arg('timeout', 60000));
const DIR = __dirname;
const playlist = JSON.parse(fs.readFileSync(path.join(DIR, 'playlist.json'), 'utf8'));
const cookieLine = fs.readFileSync('C:/Users/kenzh/hark_tasks/cj.txt', 'utf8').split(/\r?\n/).find((l) => l && l.includes('\tzj_auth\t'));
const cookieVal = cookieLine ? cookieLine.split('\t').pop().trim() : '';
const headful = !!arg('headful', false);
const verbose = !!arg('verbose', false);
const outFile = path.join(DIR, outArg || `measure_${surface}_s1.json`);
let rows = [];
try { rows = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch {}
const doneSet = new Set(rows.map(r => r.n));

const INIT_SCRIPT = `
(() => {
  const host = location.hostname;
  if (host !== '127.0.0.1' && host !== 'zhuiju.dpdns.org') return;
  const M = window.__perf = { api: [], media: [], events: [], firstFrame: null, playing: null, startedAt: performance.timeOrigin };
  const realFetch = window.fetch.bind(window);
  let appFetch = realFetch;
  let reentry = false;
  const recorder = function (input, opts) {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input.url);
    const isApi = /\\/api\\/(play|lines|show)\\b/.test(url);
    const isMedia = /\\.m3u8|\\.ts(\\?|$)|\\.m4s|\\.mp4/i.test(url);
    const rec = (!reentry && (isApi || isMedia)) ? { url, start: performance.now(), absStart: performance.timeOrigin + performance.now(), kind: isApi ? 'api' : 'media' } : null;
    if (rec) {
      try {
        const u = new URL(url, location.href);
        rec.host = u.host; rec.path = u.pathname.slice(0, 120);
        if (isApi) { rec.path = u.pathname; rec.params = u.search.slice(0, 300); }
      } catch {}
    }
    if (reentry) return realFetch.apply(this, arguments);
    reentry = true;
    let p;
    try { p = appFetch.apply(this, arguments); }
    catch (e) {
      if (rec) { rec.error = 'sync:' + String((e && e.name) || e) + ':' + String((e && e.message) || '').slice(0, 80); rec.end = performance.now(); rec.dur = rec.end - rec.start; rec.absEnd = performance.timeOrigin + rec.end; if (isApi) M.api.push(rec); else M.media.push(rec); }
      throw e;
    }
    finally { reentry = false; }
    if (!rec) return p;
    return p.then((res) => {
      rec.status = res.status;
      rec.end = performance.now(); rec.dur = rec.end - rec.start; rec.absEnd = performance.timeOrigin + rec.end;
      if (isApi && /\\/api\\/(play|lines)\\b/.test(url)) {
        try { res.clone().json().then((j) => { rec.body = j; }).catch(() => {}); } catch {}
      }
      if (isApi) M.api.push(rec); else M.media.push(rec);
      return res;
    }, (err) => {
      rec.error = String((err && err.name) || err); rec.end = performance.now(); rec.absEnd = performance.timeOrigin + rec.end; rec.dur = rec.end - rec.start;
      if (isApi) M.api.push(rec); else M.media.push(rec);
      throw err;
    });
  };
  Object.defineProperty(window, 'fetch', { configurable: true, get() { return recorder; }, set(fn) { if (fn !== recorder) appFetch = fn; } });
  const OX = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      const s = String(url);
      if (/\\.m3u8|\\.ts(\\?|$)|\\.m4s|\\.mp4/i.test(s)) {
        const rec = { url: s, method, start: performance.now(), absStart: performance.timeOrigin + performance.now(), kind: 'media' };
        try { const u = new URL(s, location.href); rec.host = u.host; rec.path = u.pathname.slice(0, 120); } catch {}
        this.addEventListener('loadend', () => { rec.end = performance.now(); rec.dur = rec.end - rec.start; rec.absEnd = performance.timeOrigin + rec.end; rec.status = this.status; M.media.push(rec); });
      }
    } catch {}
    return OX.apply(this, arguments);
  };
  function hookVideo() {
    const v = document.getElementById('video');
    if (!v || v.__perfHooked) return;
    v.__perfHooked = true;
    ['loadstart','loadedmetadata','loadeddata','canplay','playing','waiting','stalled','error','emptied','seeked'].forEach((ev) => {
      v.addEventListener(ev, () => {
        const statusEl = document.getElementById('playStatus');
        M.events.push({ ev, t: Math.round(performance.now()), abs: Math.round(performance.timeOrigin + performance.now()), rs: v.readyState, ct: Math.round((v.currentTime || 0) * 100) / 100, err: v.error ? { code: v.error.code, message: String(v.error.message || '').slice(0, 120) } : null, status: statusEl ? statusEl.textContent : '' });
        if (ev === 'loadeddata' || ev === 'playing') {
          const mark = (meta) => {
            if (M.firstFrame) return;
            M.firstFrame = { t: Math.round(performance.now()), abs: Math.round(performance.timeOrigin + performance.now()), ct: Math.round((v.currentTime || 0) * 100) / 100, rs: v.readyState, via: ev, mediaTime: meta ? meta.mediaTime : null };
          };
          if (v.requestVideoFrameCallback) v.requestVideoFrameCallback((now, meta) => mark(meta));
          else if (ev === 'playing') mark(null);
        }
        if (ev === 'playing' && !M.playing) M.playing = { t: Math.round(performance.now()), abs: Math.round(performance.timeOrigin + performance.now()) };
      });
    });
  }
  setInterval(hookVideo, 60);
  document.addEventListener('DOMContentLoaded', hookVideo);
})();
`;

function summarizePerf(perf) {
  if (!perf) return null;
  return {
    startedAt: perf.startedAt, firstFrame: perf.firstFrame, playing: perf.playing,
    events: (perf.events || []).slice(-30),
    api: (perf.api || []).map((r) => {
      const b = r.body || {};
      return {
        path: r.path, params: r.params, status: r.status, dur: Math.round(r.dur || 0), absStart: Math.round(r.absStart || 0), absEnd: Math.round(r.absEnd || 0), error: r.error || null,
        provider: b.provider || null, line: b.line || null, kindResp: b.kind || null, quality: b.quality || null, verified: b.verified ?? null, probeDegraded: b.probeDegraded ?? null, optionsPartial: b.optionsPartial ?? null, fastDefault: b.fastDefault ?? null, sourceFromCache: b.sourceFromCache ?? null, originDefaultStatus: b.originDefaultStatus ?? null, firstSegmentMs: b.firstSegmentMs ?? null, respError: b.error || null, retryable: b.retryable ?? null, note: b.note || null, optionCount: Array.isArray(b.options) ? b.options.length : undefined, hasAttemptId: b.attemptId ? true : false,
        originDefaultStatus: b.originDefaultStatus || null,
        options: Array.isArray(b.options) ? b.options.map((o, index) => ({ provider: o.provider || '', label: o.label || '', status: o.status || '', quality: Number(o.quality) || 0, selected: !!o.selected, originDefault: !!o.originDefault, rank: Number(o.rank) || index + 1 })) : [],
      };
    }),
    media: (perf.media || []).map((r) => ({ host: r.host || '', path: r.path || '', status: r.status || 0, dur: Math.round(r.dur || 0), absStart: Math.round(r.absStart || 0), absEnd: Math.round(r.absEnd || 0), error: r.error || null })).sort((a, b) => a.absStart - b.absStart),
  };
}

(async () => {
  let server, browser, page, cdp, context, ws;
  if (surface === 'web') {
    browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: !headful, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--proxy-server=http://127.0.0.1:8202', '--proxy-bypass-list=127.0.0.1;localhost', '--no-sandbox', '--window-size=1280,800', ...(headful ? ['--window-position=-3200,-3200'] : [])] });
  } else {
    const wsUrl = arg('ws', '') || (() => {
      const txt = fs.readFileSync(path.join(DIR, 'avd_ws.txt'), 'utf8').trim();
      return txt;
    })();
    ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 });
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    let seq = 0; const pending = new Map();
    ws.on('message', (data) => {
      const m = JSON.parse(data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    const cookieLine = fs.readFileSync('C:/Users/kenzh/hark_tasks/cj.txt', 'utf8').split(/\r?\n/).find((l) => l && l.includes('\tzj_auth\t'));
    const cookieVal = cookieLine ? cookieLine.split('\t').pop().trim() : '';
    if (!cookieVal) throw new Error('missing zj_auth cookie');
    const ck = await send('Network.setCookie', { name: 'zj_auth', value: cookieVal, url: 'https://zhuiju.dpdns.org/', path: '/', secure: true, httpOnly: true });
    console.log('cookie set', JSON.stringify(ck));
    cdp = { send };
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT_SCRIPT });
  }

  const evalIn = async (expression) => {
    if (surface === 'web') return await page.evaluate(expression);
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 200));
    return r.result.value;
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  for (const item of playlist) {
    if (only && !only.split(',').map(Number).includes(item.n)) continue;
    if (doneSet.has(item.n) && !force) { console.log('skip done', item.n, item.title); continue; }
    console.log(`\n=== [${surface}] ${item.n}/20 ${item.title} ep=${item.ep} ===`);
    let clickAt = 0;
    let url = '';
    let navErr = null;
    try {
      if (surface === 'web') {
        if (context) await context.close().catch(() => {});
        context = await browser.createBrowserContext();
        page = await context.newPage();
        if (new URL(base).hostname === 'zhuiju.dpdns.org') {
          await page.setCookie({ name: 'zj_auth', value: cookieVal, domain: 'zhuiju.dpdns.org', path: '/', secure: true, httpOnly: true });
        }
        await page.evaluateOnNewDocument(INIT_SCRIPT);
        page.on('pageerror', (e) => console.log('  pageerror', String(e).slice(0, 160)));
        clickAt = Date.now();
        url = `${base}/player/?id=${encodeURIComponent(item.id)}&ep=${item.ep}&measure=1${diag ? `&measureDiag=${encodeURIComponent(diag)}` : ''}&click=${clickAt}`;
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      } else {
        const requestedAt = Date.now()
        url = `${base}/player/?id=${encodeURIComponent(item.id)}&ep=${item.ep}&measure=1${diag ? `&measureDiag=${encodeURIComponent(diag)}` : ''}&click=${requestedAt}`
        await cdp.send('Page.navigate', { url })
        await wait(1500)
        // Sample epoch time from the target page itself so CDP/host clock domains cannot drift.
        clickAt = await evalIn('Date.now()')
      }
    } catch (e) { navErr = String(e); console.log('navErr', navErr); }
    let last = null, lastActivity = Date.now(), prevApiCount = 0, prevMediaCount = 0;
    const deadline = Date.now() + TIMEOUT_MS;
    while (Date.now() < deadline) {
      await wait(400);
      let state;
      try {
        state = await evalIn(`(() => { const p = window.__perf; const v = document.getElementById('video'); const s = document.getElementById('playStatus'); const q = document.querySelector('.pl-quality [data-quality-text]'); return p ? { firstFrame: p.firstFrame, playing: p.playing, apiCount: p.api.length, mediaCount: p.media.length, rs: v ? v.readyState : -1, ct: v ? Math.round(v.currentTime*10)/10 : 0, err: v && v.error ? v.error.code + ':' + v.error.message : null, status: s ? s.textContent : '', line: q ? q.textContent : '' } : null; })()`);
      } catch (e) { state = null; }
      if (state) {
        if (verbose) console.log('  poll', Math.round((Date.now()-clickAt)/1000)+'s', JSON.stringify(state));
        if (state.apiCount !== prevApiCount || state.mediaCount !== prevMediaCount) { prevApiCount = state.apiCount; prevMediaCount = state.mediaCount; lastActivity = Date.now(); }
        last = state;
        if (state.firstFrame && state.ct > 0.1) break;
        const explicitFail = /没有通过|均播放失败|请手动选择线路|不可用，请手动|片源暂时取不到|没有可用线路|这一集暂时取不到|登录已失效/.test(state.status || ''); if (Date.now() - clickAt > 8000 && Date.now() - lastActivity > 6000 && explicitFail) break; if (Date.now() - clickAt > 45000 && Date.now() - lastActivity > 15000) break;
      }
    }
    let result;
    try {
      result = await evalIn(`(() => { const p = window.__perf || {}; const v = document.getElementById('video'); const s = document.getElementById('playStatus'); const q = document.querySelector('.pl-quality [data-quality-text]'); const eps = [...document.querySelectorAll('.ep.on')].map(e => e.dataset.ep); return { playLog: window.__playLog ? window.__playLog.slice(-30) : [], playbackMeasure: window.__playbackMeasureEvents ? window.__playbackMeasureEvents.slice(-100) : [], perf: p, video: v ? { readyState: v.readyState, currentTime: v.currentTime, paused: v.paused, duration: v.duration || 0, videoWidth: v.videoWidth || 0, videoHeight: v.videoHeight || 0, error: v.error ? { code: v.error.code, message: v.error.message || '' } : null, srcHost: (() => { try { return new URL(v.currentSrc || v.src || '').host; } catch { return ''; } })() } : null, status: s ? s.textContent : '', lineLabel: q ? q.textContent : '', eps, res: performance.getEntriesByType('resource').filter(e => /\\.m3u8|\\.ts(\\?|$)|\\.m4s|\\.mp4/i.test(e.name)).map(e => { let h='',p=''; try { const u=new URL(e.name); h=u.host; p=u.pathname.slice(0,120); } catch {} return { host:h, path:p, status:0, dur:Math.round(e.duration||0), absStart:Math.round(performance.timeOrigin+e.startTime), absEnd:Math.round(performance.timeOrigin+e.startTime+e.duration), error:null }; }) }; })()`);
    } catch (e) { result = { error: String(e) }; }
    if (result && result.error) console.log('  resultEvalError', String(result.error).slice(0, 200));
    const perf = summarizePerf(result.perf);
    if (result.res && result.res.length) { const merged = [...(perf ? perf.media : []), ...result.res]; const seen = new Set(); perf.media = merged.filter(m => { const k = (m.host||'')+'|'+(m.path||'')+'|'+Math.round((m.absStart||0)/50); if (seen.has(k)) return false; seen.add(k); return true; }).sort((a,b)=>(a.absStart||0)-(b.absStart||0)); }
    const row = {
      n: item.n, cat: item.cat, group: item.group, title: item.title, showId: item.id, ep: item.ep, year: item.year,
      surface, clickAt, clickIso: new Date(clickAt).toISOString(), timeout: TIMEOUT_MS, navErr,
      success: !!(perf && perf.firstFrame && result.video && (result.video.readyState >= 2)),
      firstFrame: perf ? perf.firstFrame : null, playing: perf ? perf.playing : null,
      totalMs: perf && perf.firstFrame ? Math.round(perf.firstFrame.abs - clickAt) : null,
      video: result.video, statusText: result.status || '', lineLabel: result.lineLabel || '', activeEps: result.eps || [],
      events: perf ? perf.events : [], api: perf ? perf.api : [], media: perf ? perf.media.slice(0, 25) : [], playLog: result.playLog || [], playbackMeasure: result.playbackMeasure || [],
    };
    const plays = row.api.filter(a => /\/api\/play$/.test(a.path || ''));
    const lines = row.api.filter(a => /\/api\/lines$/.test(a.path || ''));
    const firstPlay = plays[0] || null;
    row.apiLinesCount = lines.length; row.apiLinesMs = lines.map(a => Math.round(a.dur || 0));
    row.apiPlayCount = plays.length;
    row.playCalls = plays.map(a => ({ dur: Math.round(a.dur || 0), status: a.status, params: a.params, provider: a.provider, line: a.line, kind: a.kindResp, quality: a.quality, verified: a.verified, probeDegraded: a.probeDegraded, firstSegmentMs: a.firstSegmentMs, respError: a.respError, retryable: a.retryable }));
    row.firstResolveMs = firstPlay ? Math.round(firstPlay.dur || 0) : null;
    const firstOptions = firstPlay?.options || [];
    const upstreamSelectedIndex = firstOptions.findIndex((option) => option.selected);
    const chosenLineIndex = firstOptions.findIndex((option) => option.provider === firstPlay?.provider && option.label === firstPlay?.line);
    row.lineOrder = {
      optionsCount: firstOptions.length,
      selectedDefault: upstreamSelectedIndex >= 0 ? firstOptions[upstreamSelectedIndex] : null,
      selectedDefaultIndex: upstreamSelectedIndex >= 0 ? upstreamSelectedIndex + 1 : null,
      chosen: chosenLineIndex >= 0 ? firstOptions[chosenLineIndex] : null,
      chosenIndex: chosenLineIndex >= 0 ? chosenLineIndex + 1 : null,
      originDefault: firstOptions.find((option) => option.originDefault) || null,
      originDefaultIndex: firstOptions.findIndex((option) => option.originDefault) >= 0 ? firstOptions.findIndex((option) => option.originDefault) + 1 : null,
      defaultChangedBySelection: upstreamSelectedIndex >= 0 && chosenLineIndex >= 0 && upstreamSelectedIndex !== chosenLineIndex,
      hevcFilteredOrReordered: firstOptions.some((option) => /4k|ai4k|uhd|2160p?|hevc|h\\.?265|hdr/i.test(`${option.label} ${option.provider}`)) && chosenLineIndex > 0,
      heuristicOnly: true,
    };
    const m3u8s = row.media.filter(m => /\.m3u8/.test(m.path || ''));
    const segs = row.media.filter(m => /\.(ts|m4s|mp4)$/.test(m.path || ''));
    row.timeline = {
      apiPlayStartMs: firstPlay ? Math.round(firstPlay.absStart - clickAt) : null,
      apiPlayEndMs: firstPlay ? Math.round(firstPlay.absEnd - clickAt) : null,
      resolveMs: row.firstResolveMs,
      firstManifestEndMs: m3u8s.length ? Math.round(m3u8s[0].absEnd - clickAt) : null,
      firstSegmentEndMs: segs.length ? Math.round(segs[0].absEnd - clickAt) : null,
      firstSegmentDurMs: segs.length ? Math.round(segs[0].dur || 0) : null,
      firstFrameMs: row.totalMs,
      manifests: m3u8s.slice(0, 6).map(m => ({ host: m.host, path: m.path, status: m.status, dur: m.dur, absEnd: Math.round(m.absEnd - clickAt) })),
      segments: segs.slice(0, 6).map(m => ({ host: m.host, path: m.path, status: m.status, dur: m.dur, absEnd: Math.round(m.absEnd - clickAt) })),
    };
    row.neededSwitch = plays.length > 1 && plays.slice(1).some(a => a.params && /line=/.test(a.params));
    row.firstPlayFailed = !!(firstPlay && (firstPlay.respError || firstPlay.status >= 400 || row.neededSwitch));
    row.failReason = null;
    if (!row.success) {
      if (navErr) row.failReason = 'navigation_error';
      else if (firstPlay && firstPlay.respError) row.failReason = /超时|timeout/i.test(firstPlay.respError) ? 'api_timeout_or_budget' : 'api_error:' + firstPlay.respError;
      else if (firstPlay && firstPlay.status >= 400) row.failReason = 'api_http_' + firstPlay.status;
      else if (result.video && result.video.error) row.failReason = 'video_error_' + result.video.error.code;
      else if (!plays.length) row.failReason = 'no_play_request';
      else if (!m3u8s.length && !segs.length) row.failReason = 'no_media_request';
      else if (m3u8s.some(m => m.status >= 400)) row.failReason = 'm3u8_http_error';
      else row.failReason = 'stuck_loading';
    }
    row.firstErrorOrSwitch = firstPlay ? (firstPlay.respError || (row.neededSwitch ? 'first_line_failed_media_or_timeout' : null)) : null;
    const nativeFirstFrame = row.playbackMeasure.find((e) => e.kind === 'first-frame' && Number(e.currentTime) > 0) || null;
    const nativeClick = row.playbackMeasure.find((e) => e.kind === 'play-click') || null;
    row.nativeFirstFrame = nativeFirstFrame;
    row.nativeTotalMs = nativeFirstFrame && nativeClick ? Math.round(nativeFirstFrame.t - nativeClick.t) : null;
    if (!row.success && Date.now() >= deadline) row.failReason = row.failReason || 'timeout_60s';
    rows = rows.filter(r => r.n !== item.n);
    rows.push(row); rows.sort((a, b) => a.n - b.n);
    fs.writeFileSync(outFile, JSON.stringify(rows, null, 2));
    console.log(JSON.stringify({ n: item.n, title: item.title, success: row.success, totalMs: row.totalMs, neededSwitch: row.neededSwitch, playCount: row.apiPlayCount, firstLine: row.playCalls[0] ? row.playCalls[0].line : null, firstProvider: row.playCalls[0] ? row.playCalls[0].provider : null, firstError: row.firstErrorOrSwitch, finalLine: row.playCalls.length ? row.playCalls[row.playCalls.length - 1].line : null, status: row.statusText.slice(0, 60), failReason: row.failReason, timeline: { apiEnd: row.timeline.apiPlayEndMs, m3u8End: row.timeline.firstManifestEndMs, segEnd: row.timeline.firstSegmentEndMs, frame: row.timeline.firstFrameMs } }));
  }
  if (surface === 'web') { if (context) await context.close().catch(() => {}); await browser.close().catch(() => {}); if (server) server.close(); }
  else if (ws) ws.close();
  console.log('DONE', surface, rows.length);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
