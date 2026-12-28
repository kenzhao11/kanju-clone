"""Measure browser prewarm stages without changing app code."""
import json
import sys
import statistics
import subprocess
import threading
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, 'C:/Users/kenzh/AppData/Local/Temp')
import acc_lib

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
API_DIR = ROOT / 'worker' / 'api'
OUT = ROOT / 'docs' / 'prewarm-stage-measurements.json'
API = 'https://kanju-api.kenzhao123.workers.dev'
PORT = 18763
TIMEOUT_MS = 60_000

INIT = r"""(() => {
  const events = window.__stage = [];
  const stamp = (kind, detail = {}) => events.push({ kind, t: performance.timeOrigin + performance.now(), ...detail });
  let uiReady = false;
  new MutationObserver(() => {
    if (!uiReady && document.querySelector('[data-hbo-play]') && document.querySelector('.ep')) {
      uiReady = true; stamp('ui_ready');
    }
  }).observe(document, { subtree: true, childList: true });
  document.addEventListener('click', event => {
    if (event.target.closest?.('[data-hbo-play]')) stamp('click_play');
    if (event.target.closest?.('#nextPlayNow')) stamp('click_next');
  }, true);
  const originalFetch = window.fetch;
  const requestEpisodes = new Map();
  window.__lastResolvedSource = null;
  window.fetch = function (...args) {
    const raw = String(args[0]?.url || args[0]);
    const parsed = new URL(raw, location.href);
    const isPlay = parsed.pathname.endsWith('/api/play');
    const requestId = events.length;
    if (isPlay) {
      const ep = parsed.searchParams.get('ep');
      const marks = window.__playTimingEvents || [];
      const explicitMark = window.__activePlayTimingRequest;
      const mark = explicitMark && String(explicitMark.targetEp) === String(ep) ? explicitMark : [...marks].reverse().find(item => String(item.targetEp) === String(ep) && item.kind === 'play_intent');
      const reason = mark?.kind === 'prewarm_start' ? 'prewarm' : mark?.reason || 'unmarked';
      requestEpisodes.set(requestId, ep);
      stamp('play_request', { requestId, ep, targetEp: Number(ep), reason, preferred: parsed.searchParams.get('preferred') || '', line: parsed.searchParams.get('line') || '' });
    }
    const promise = originalFetch.apply(this, args);
    if (isPlay) promise.then(response => {
      stamp('play_headers', { requestId, ep: requestEpisodes.get(requestId), status: response.status });
      response.clone().json().then(body => {
        if (body?.url && !body?.error) window.__lastResolvedSource = { url: body.url, provider: body.provider || '', label: body.line || '', at: performance.timeOrigin + performance.now(), ep: requestEpisodes.get(requestId) };
        stamp('play_result', { requestId, ep: requestEpisodes.get(requestId), status: response.status, ok: !!body?.url && !body?.error, provider: body?.provider || '', label: body?.line || '', quality: body?.quality || 0, error: body?.error || '', retryable: !!body?.retryable });
      }).catch(() => {});
    }, error => stamp('play_fetch_error', { requestId, ep: requestEpisodes.get(requestId), error: String(error) }));
    return promise;
  };
  const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
  if (descriptor?.set && descriptor.configurable) Object.defineProperty(HTMLMediaElement.prototype, 'src', {
    ...descriptor, set(value) { if (this.id === 'video') stamp('attach', { hasSource: !!value }); return descriptor.set.call(this, value); }
  });
  window.__failedMediaSources = [];
  for (const kind of ['loadstart', 'error', 'waiting', 'stalled', 'loadedmetadata', 'canplay', 'playing']) {
    document.addEventListener(kind, event => {
      if (event.target?.tagName === 'VIDEO') stamp(kind, { readyState: event.target.readyState, currentTime: event.target.currentTime, errorCode: event.target.error?.code || 0, errorMessage: event.target.error?.message || '', targetEp: Number(document.querySelector('.ep.on')?.dataset.ep || 0), source: window.__lastResolvedSource ? { provider: window.__lastResolvedSource.provider, label: window.__lastResolvedSource.label, hostname: (() => { try { return new URL(window.__lastResolvedSource.url).hostname } catch { return '' } })(), expires: (() => { try { const u = new URL(window.__lastResolvedSource.url); return Object.fromEntries([...u.searchParams].filter(([k]) => /exp|expire|expires|deadline|timestamp|token/i.test(k)).map(([k,v]) => [k, /token|sign|auth/i.test(k) ? '[redacted]' : v])) } catch { return {} } })(), ageMs: performance.timeOrigin + performance.now() - window.__lastResolvedSource.at } : null });
      if (event.target?.tagName === 'VIDEO' && kind === 'error' && event.target.currentSrc) window.__failedMediaSources.push({ at: performance.timeOrigin + performance.now(), url: event.target.currentSrc, provider: window.__lastResolvedSource?.provider || '', label: window.__lastResolvedSource?.label || '' });
    }, true);
  }
  const NativeXHR = window.XMLHttpRequest;
  window.XMLHttpRequest = class extends NativeXHR {
    open(method, url, ...rest) { this.__stageUrl = String(url); return super.open(method, url, ...rest); }
    send(...args) {
      const url = this.__stageUrl || '';
      const isManifest = /\.m3u8(?:[?#]|$)/i.test(url);
      const isSegment = /\.(?:ts|m4s|aac)(?:[?#]|$)/i.test(url);
      if (isManifest || isSegment) {
        const kind = isManifest ? 'manifest' : 'segment';
        stamp(kind + '_request', { url: new URL(url, location.href).pathname });
        this.addEventListener('loadend', () => stamp(kind + '_response', { status: this.status, url: new URL(url, location.href).pathname, source: window.__lastResolvedSource ? { provider: window.__lastResolvedSource.provider, label: window.__lastResolvedSource.label } : null }));
      }
      return super.send(...args);
    }
  };
})();"""

def d1(sql):
    result = subprocess.run(
        ['npx.cmd', 'wrangler', 'd1', 'execute', 'kanju-db', '--remote', '--json', '--command', sql],
        cwd=API_DIR, capture_output=True, text=True, encoding='utf-8', errors='replace', check=True)
    return json.loads(result.stdout)[0]['results']

def cold_pairs():
    items = []
    for page in [45, 46, 47, 48, 49, 50]:
        code, _, _, data = acc_lib.get('/api/list', {'cat': '电视剧', 'limit': 30, 'page': page})
        if code == 200:
            items.extend(data.get('items', []))
    show_by_id = {item['id']: item['title'] for item in items}
    candidates = []
    show_ids = list(show_by_id)
    for start in range(0, len(show_ids), 20):
        batch = show_ids[start:start + 20]
        ids = ','.join("'" + show_id.replace("'", "''") + "'" for show_id in batch)
        candidates.extend(d1(
            "SELECT a.show_id AS id,a.idx AS current,e.idx AS next FROM episodes a "
            "JOIN episodes e ON e.show_id=a.show_id AND e.idx=a.idx+1 "
            f"WHERE a.show_id IN ({ids}) AND a.idx BETWEEN 4 AND 36 "
            "AND EXISTS(SELECT 1 FROM sources s WHERE s.show_id=a.show_id AND s.ep_idx BETWEEN a.idx-1 AND a.idx+1 AND s.status='ok') "
            "AND NOT EXISTS(SELECT 1 FROM sources x WHERE x.show_id=a.show_id AND x.ep_idx=a.idx) "
            "AND NOT EXISTS(SELECT 1 FROM sources x WHERE x.show_id=e.show_id AND x.ep_idx=e.idx) ORDER BY a.show_id,a.idx"))
    for item in candidates:
        item['title'] = show_by_id[item['id']]
    samples = []
    used = set()
    for item in candidates:
        if item['id'] in used:
            continue
        used.add(item['id'])
        samples.append(item)
        if len(samples) == 20:
            return samples

def page_next_episode(browser, server_url, sample):
    context = browser.new_context(viewport={'width': 1280, 'height': 720}, service_workers='block')
    context.add_init_script(INIT)
    page = context.new_page()
    try:
        page.goto(f"{server_url}/player/?id={sample['id']}&ep={sample['current']}", wait_until='domcontentloaded', timeout=60_000)
        page.wait_for_function("document.querySelectorAll('[data-ep]').length > 1", timeout=45_000)
        return page.evaluate("() => { const current=Number(document.querySelector('.ep.on')?.dataset.ep); const rows=[...document.querySelectorAll('[data-ep]')]; const at=rows.findIndex((row)=>Number(row.dataset.ep)===current); return at>=0&&rows[at+1]?Number(rows[at+1].dataset.ep):null; }")
    finally:
        context.close()
    raise RuntimeError(f'Only {len(samples)} unique adjacent cold pairs found')

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

def percentile90(values):
    ordered = sorted(values)
    if not ordered:
        return None
    return ordered[max(0, (9 * len(ordered) + 9) // 10 - 1)]

def measure_one(browser, server_url, sample, mode):
    for idx in [sample['current'], sample['next']]:
        escaped = sample['id'].replace("'", "''")
        count = d1(f"SELECT COUNT(*) AS n FROM sources WHERE show_id='{escaped}' AND ep_idx={int(idx)}")[0]['n']
        if count != 0:
            return {**sample, 'mode': mode, 'error': f'ep {idx} not cold before case ({count} source rows)'}
    result = {**sample, 'mode': mode, 'events': [], 'pageErrors': [], 'network': []}
    context = browser.new_context(viewport={'width': 1280, 'height': 720}, service_workers='block')
    context.add_init_script(INIT)
    page = context.new_page()
    page.on('pageerror', lambda error: result['pageErrors'].append(str(error)))
    session = context.new_cdp_session(page)
    session.send('Network.enable')
    session.send('Network.setCacheDisabled', {'cacheDisabled': True})
    requests = {}
    offset = [None]
    def requested(event):
        if 'wallTime' in event:
            offset[0] = event['wallTime'] * 1000 - event['timestamp'] * 1000
        requests[event['requestId']] = {'url': event['request']['url'], 'requestMs': event['timestamp'] * 1000 + (offset[0] or 0), 'type': event.get('type', '')}
    def responded(event):
        row = requests.get(event['requestId'])
        if row:
            row.update(status=event['response']['status'], mime=event['response'].get('mimeType', ''), responseMs=event['timestamp'] * 1000 + (offset[0] or 0))
    def finished(event):
        row = requests.get(event['requestId'])
        if not row:
            return
        url = row['url']
        kind = 'manifest' if '.m3u8' in url.lower() or 'mpegurl' in row.get('mime', '') else 'segment' if any(x in url.lower() for x in ['.ts?', '.ts/', '.m4s?', '.aac?']) else ''
        if kind:
            result['network'].append({'kind': kind, 'status': row.get('status'), 'requestMs': row['requestMs'], 'responseMs': row.get('responseMs'), 'finishedMs': event['timestamp'] * 1000 + (offset[0] or 0)})
    def failed(event):
        row = requests.get(event['requestId'])
        if row:
            result['network'].append({'kind': row['type'], 'status': row.get('status'), 'requestMs': row['requestMs'], 'failedMs': event['timestamp'] * 1000 + (offset[0] or 0), 'error': event.get('errorText', '')})
    session.on('Network.requestWillBeSent', requested)
    session.on('Network.responseReceived', responded)
    session.on('Network.loadingFinished', finished)
    session.on('Network.loadingFailed', failed)
    try:
        page.goto(f"{server_url}/player/?id={sample['id']}&ep={sample['current']}&debug_play_timing=1", wait_until='domcontentloaded', timeout=60_000)
        page.wait_for_function("window.__stage?.some(e => e.kind === 'ui_ready')", timeout=45_000)
        if mode == 'detail':
            initial = page.evaluate("() => ({ current: Number(document.querySelector('.ep.on')?.dataset.ep || 0), start: Number(window.__playTimingEvents?.find((event) => event.kind === 'prewarm_start' && event.mode === 'detail')?.targetEp || 0) })")
            result['selectedStartEpisode'] = initial['start']
            if initial['start'] != int(sample['current']):
                sample = {**sample, 'current': initial['start']}
                escaped = sample['id'].replace("'", "''")
                cold_count = d1(f"SELECT COUNT(*) AS n FROM sources WHERE show_id='{escaped}' AND ep_idx={int(sample['current'])}")[0]['n']
                if cold_count:
                    raise RuntimeError(f"selected start ep {sample['current']} not cold ({cold_count} rows)")
            ready_at = page.evaluate("window.__stage.find(e => e.kind === 'ui_ready').t")
            page.wait_for_timeout(max(0, ready_at + 5000 - page.evaluate('performance.timeOrigin + performance.now()')))
            page.locator('[data-hbo-play]:visible').first.click(timeout=20_000)
            click_at = page.evaluate("performance.timeOrigin + performance.now()")
            page.wait_for_function(f"window.__stage?.some(e => e.kind === 'playing' && e.t >= {click_at})", timeout=TIMEOUT_MS)
        else:
            page.locator('[data-hbo-play]:visible').first.click(timeout=20_000)
            page.wait_for_function("window.__stage?.some(e => e.kind === 'playing')", timeout=TIMEOUT_MS)
            page.wait_for_function("Number.isFinite(document.querySelector('video')?.duration) && document.querySelector('video').duration > 0", timeout=20_000)
            page.evaluate("() => { const v=document.querySelector('video'); v.currentTime=Math.max(0,v.duration*0.8); v.dispatchEvent(new Event('timeupdate')); }")
            target_ep = int(sample['next'])
            page.wait_for_function(f"window.__stage?.some(e => e.kind === 'play_result' && e.ep === '{target_ep}')", timeout=20_000)
            page.evaluate("() => { const v=document.querySelector('video'); v.currentTime=Math.max(0,v.duration-8); v.dispatchEvent(new Event('timeupdate')); }")
            page.wait_for_function("!document.querySelector('#nextCue')?.hidden && !!document.querySelector('#nextPlayNow')", timeout=10_000)
            page.locator('#nextPlayNow').click()
            click_at = page.evaluate("performance.timeOrigin + performance.now()")
            page.wait_for_function(f"window.__playTimingEvents?.some(e => e.kind === 'playing' && e.targetEp === {target_ep})", timeout=TIMEOUT_MS)
        result['clickAt'] = click_at
        failed_sources = page.evaluate('window.__failedMediaSources || []')
        result['curlChecks'] = []
        user_agent = page.evaluate('navigator.userAgent')
        referer = page.url
        for source in failed_sources:
            check = subprocess.run(
                ['curl.exe', '-sS', '-o', 'NUL', '-w', '%{http_code} %{size_download}', '-H', 'Range: bytes=0-1023', '-e', referer, '-A', user_agent, source['url']],
                capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=20)
            result['curlChecks'].append({
                'provider': source.get('provider', ''), 'label': source.get('label', ''),
                'statusAndBytes': check.stdout.strip(), 'curlExit': check.returncode,
                'stderr': check.stderr.strip()[:200],
            })
    except Exception as error:
        result['error'] = str(error)[:600]
    finally:
        try:
            result['events'] = page.evaluate('window.__stage || []')
            result['playTimingEvents'] = page.evaluate('window.__playTimingEvents || []')
            result['activeEpisodeAtEnd'] = page.evaluate("Number(document.querySelector('.ep.on')?.dataset.ep || 0)")
        except Exception:
            pass
        context.close()
    return result

def summarize(result):
    events = result.get('events', [])
    mode = result['mode']
    click_kind = 'click_play' if mode == 'detail' else 'click_next'
    click = next((x['t'] for x in events if x['kind'] == click_kind), None)
    play_ep = str(result['current'] if mode == 'detail' else result['next'])
    matching_requests = [x for x in events if x['kind'] == 'play_request' and x.get('ep') == play_ep]
    request = next((x for x in matching_requests if x['t'] <= (click or 0)), None) or next((x for x in matching_requests if x['t'] >= (click or 0)), None)
    play_results = [x for x in events if x['kind'] == 'play_result' and x.get('ep') is None]
    plays = [x for x in events if x['kind'] == 'playing' and x['t'] >= (click or 0)]
    playing = plays[0] if mode == 'detail' and plays else (plays[1] if mode == 'next' and len(plays) > 1 else None)
    relevant_request_id = request.get('requestId') if request else None
    address_event = next((x for x in events if x['kind'] == 'play_result' and x.get('requestId') == relevant_request_id and x.get('ok')), None)
    attach = next((x for x in events if x['kind'] == 'attach' and x['t'] >= (address_event or {}).get('t', click or 0)), None)
    network = [x for x in result.get('network', []) if x.get('responseMs') and x['responseMs'] >= (attach or {}).get('t', click or 0) and 200 <= (x.get('status') or 0) < 400]
    manifest = next((x for x in network if x['kind'] == 'manifest'), None)
    segment = next((x for x in network if x['kind'] == 'segment'), None)
    return {
        'mode': mode, 'title': result.get('title'), 'current': result.get('current'), 'next': result.get('next'),
        'playRequestCountBeforeClick': sum(1 for x in events if x['kind'] == 'play_request' and x['t'] < (click or 0)),
        'playRequestCountForTargetAfterClick': sum(1 for x in matching_requests if x['t'] >= (click or 0)),
        'playRequestCountForTargetBeforeClick': sum(1 for x in matching_requests if x['t'] < (click or 0)),
        'prewarmResultAvailableAtClick': any(x['kind'] == 'play_result' and x.get('ok') and x.get('requestId') == relevant_request_id and x['t'] <= (click or 0) for x in events),
        'clickToPlayApiResultMs': address_event['t'] - click if address_event and click else None,
        'clickToAttachMs': attach['t'] - click if attach and click else None,
        'clickToManifestResponseMs': manifest['responseMs'] - click if manifest and click else None,
        'clickToFirstSegmentResponseMs': segment['responseMs'] - click if segment and click else None,
        'clickToPlayingMs': playing['t'] - click if playing and click else None,
        'chosen': {'provider': address_event.get('provider'), 'label': address_event.get('label'), 'quality': address_event.get('quality')} if address_event else None,
        'errors': [x for x in events if x['kind'] in ['play_fetch_error', 'error', 'stalled']],
        'pageErrors': result.get('pageErrors', []), 'failure': result.get('error', ''),
    }

def main():
    (ROOT / 'dist' / 'player').mkdir(parents=True, exist_ok=True)
    samples = cold_pairs()
    payload = {'startedAt': datetime.now(timezone.utc).isoformat(), 'method': {'localBuild': 'fix/play-prewarm working tree', 'api': API, 'headless': True, 'muteAudio': True, 'freshBrowserContext': True, 'cacheDisabled': True, 'coldPairCount': len(samples), 'timeoutAfterClickMs': TIMEOUT_MS}, 'results': []}
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True, proxy={'server': 'http://127.0.0.1:8202', 'bypass': '127.0.0.1,localhost'}, args=['--mute-audio'])
        try:
            for mode, group in [('detail', samples[:10]), ('next', samples[10:])]:
                for index, sample in enumerate(group, 1):
                    if mode == 'next':
                        actual_next = page_next_episode(browser, 'http://127.0.0.1:18764', sample)
                        if not actual_next:
                            row = {**sample, 'mode': mode, 'events': [], 'playTimingEvents': [], 'pageErrors': [], 'network': [], 'error': 'page has no next episode'}
                        else:
                            sample = {**sample, 'next': actual_next}
                            escaped = sample['id'].replace("'", "''")
                            cold_count = d1(f"SELECT COUNT(*) AS n FROM sources WHERE show_id='{escaped}' AND ep_idx={int(actual_next)}")[0]['n']
                            row = measure_one(browser, 'http://127.0.0.1:18764', sample, mode) if cold_count == 0 else {**sample, 'mode': mode, 'events': [], 'playTimingEvents': [], 'pageErrors': [], 'network': [], 'error': f'page next ep {actual_next} not cold ({cold_count} rows)'}
                    else:
                        row = measure_one(browser, 'http://127.0.0.1:18764', sample, mode)
                    payload['results'].append(row)
                    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
                    metric = summarize(row)
                    print(mode, index, sample['title'], sample['current'], metric['clickToPlayingMs'], metric['failure'], flush=True)
        finally:
            browser.close()
    payload['summary'] = {}
    for mode in ['detail', 'next']:
        rows = [summarize(row) for row in payload['results'] if row['mode'] == mode]
        values = [row['clickToPlayingMs'] for row in rows if row['clickToPlayingMs'] is not None]
        payload['summary'][mode] = {'cases': len(rows), 'playingWithin60s': len(values), 'noPlayingWithin60s': len(rows) - len(values), 'clickToPlayingMedianMs': statistics.median(values) if values else None, 'clickToPlayingMaxMs': max(values) if values else None, 'medians': {key: statistics.median(x[key] for x in rows if x.get(key) is not None) if any(x.get(key) is not None for x in rows) else None for key in ['clickToPlayApiResultMs', 'clickToAttachMs', 'clickToManifestResponseMs', 'clickToFirstSegmentResponseMs']}}
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(payload['summary'], ensure_ascii=False), flush=True)

if __name__ == '__main__':
    main()
