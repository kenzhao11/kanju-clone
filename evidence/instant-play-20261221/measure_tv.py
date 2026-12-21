#!/usr/bin/env python3
# 阶段0基线：TV 端用 TV 客户端实际使用的 /tv/<key>/lines、/tv/<key>/play 与首帧超时/换线策略逐部测量。
# 不改 TV 代码；不打印密钥。输出 evidence/instant-play-20261221/measure_tv.json
import json, os, re, sys, time, urllib.parse
from pathlib import Path
import requests

HERE = Path(__file__).resolve().parent
PLAYLIST = json.loads((HERE / 'playlist.json').read_text(encoding='utf-8'))
OUT = HERE / 'measure_tv.json'
KEY_TEXT = Path(r'C:/Users/kenzh/Desktop/阿噗影视TV密钥.txt').read_text(encoding='utf-8-sig')
KEY = re.search(r'/tv/([A-Za-z0-9_-]+)/', KEY_TEXT).group(1)
BASE = 'https://zhuiju.dpdns.org/tv/' + KEY
S = requests.Session()
S.headers.update({'User-Agent': 'ZhuijuTV/0.2.0'})

def sanitize(s):
    return str(s or '').replace(KEY, '<KEY>')[:200]

def is_official(label):
    return '官方' in label

def is_4k(label):
    return '4K' in label.upper()

def tv_timeout_ms(label):
    return 12000 if is_4k(label) else 5000

def fallback_order(labels, failed):
    rest = [l for l in labels if l not in failed]
    buckets = [
        [l for l in rest if is_official(l) and not is_4k(l)],
        [l for l in rest if is_official(l) and is_4k(l)],
        [l for l in rest if not is_official(l) and not is_4k(l)],
        [l for l in rest if not is_official(l) and is_4k(l)],
    ]
    out = []
    for b in buckets:
        for l in b:
            if l not in out: out.append(l)
    return out

def get_json(path, params=None, timeout=30):
    for attempt in range(3):
        try:
            t0 = time.time()
            r = S.get(BASE + path, params=params, timeout=timeout)
            ms = round((time.time() - t0) * 1000)
            try: j = r.json()
            except Exception: j = None
            return {'status': r.status_code, 'ms': ms, 'json': j, 'text': None if j is not None else sanitize(r.text)}
        except Exception as e:
            if attempt == 2: return {'status': 0, 'ms': None, 'json': None, 'error': sanitize(type(e).__name__ + ':' + str(e))}
            time.sleep(1)

def fetch_media_once(media_url, timeout_s):
    """Follow TV play endpoint once; verify manifest/first segment (no decoder)."""
    started = time.time()
    rec = {'status': 0, 'locationHost': '', 'resolveMs': None, 'manifestHttpMs': None, 'firstSegmentMs': None, 'kind': '', 'reason': ''}
    try:
        r = S.get(media_url, allow_redirects=False, timeout=timeout_s)
        rec['resolveMs'] = round((time.time() - started) * 1000)
        rec['status'] = r.status_code
        if r.status_code in (301, 302, 303, 307, 308):
            loc = r.headers.get('location', '')
            try: rec['locationHost'] = urllib.parse.urlparse(loc).netloc
            except Exception: pass
            t1 = time.time()
            m = S.get(loc, stream=True, timeout=timeout_s, headers={'User-Agent': 'ZhuijuTV/0.2.0'})
            rec['manifestHttpMs'] = round((time.time() - t1) * 1000)
            ctype = (m.headers.get('content-type') or '').lower()
            if m.status_code >= 400:
                rec['reason'] = f'media_http_{m.status_code}'
                m.close(); return rec
            if 'image' in ctype:
                rec['reason'] = 'placeholder_image'; m.close(); return rec
            raw = b''
            for chunk in m.iter_content(32768):
                raw += chunk
                if len(raw) >= 131072: break
            m.close()
            if not raw:
                rec['reason'] = 'empty_media'; return rec
            text = raw[:20000].decode('utf-8', 'ignore')
            if text.lstrip().startswith('#EXTM3U'):
                rec['kind'] = 'hls'
                # master playlist -> fetch first variant
                if '#EXT-X-STREAM-INF' in text:
                    lines = [l.strip() for l in text.splitlines() if l.strip() and not l.startswith('#')]
                    if not lines: rec['reason'] = 'no_variant'; return rec
                    vurl = urllib.parse.urljoin(loc, lines[0])
                    t2 = time.time()
                    v = S.get(vurl, timeout=timeout_s, headers={'User-Agent': 'ZhuijuTV/0.2.0'})
                    rec['manifestHttpMs'] = (rec['manifestHttpMs'] or 0) + round((time.time() - t2) * 1000)
                    if v.status_code >= 400: rec['reason'] = f'variant_http_{v.status_code}'; return rec
                    vtext = v.text[:50000]
                    if not vtext.lstrip().startswith('#EXTM3U'): rec['reason'] = 'variant_not_m3u8'; return rec
                    base_for_seg, vtext = vurl, vtext
                else:
                    base_for_seg = loc
                    vtext = text
                seglines = [l.strip() for l in vtext.splitlines() if l.strip() and not l.startswith('#')]
                if not seglines: rec['reason'] = 'no_segment'; return rec
                seg_url = urllib.parse.urljoin(base_for_seg, seglines[0])
                # first segment: request only first 64KB
                t3 = time.time()
                seg = S.get(seg_url, stream=True, timeout=timeout_s, headers={'User-Agent': 'ZhuijuTV/0.2.0', 'Range': 'bytes=0-65535'})
                data = b''
                for chunk in seg.iter_content(16384):
                    data += chunk
                    if len(data) >= 65536: break
                seg.close()
                rec['firstSegmentMs'] = round((time.time() - t3) * 1000)
                if seg.status_code >= 400: rec['reason'] = f'segment_http_{seg.status_code}'; return rec
                if not data: rec['reason'] = 'segment_empty'; return rec
                rec['segmentBytes'] = len(data)
                if data[:8] == b'\x89PNG\r\n\x1a\n' or data[:3] == b'\xff\xd8\xff':
                    rec['reason'] = 'placeholder_image'; return rec
            elif 'mp4' in ctype or raw[4:8] == b'ftyp' or 'video' in ctype:
                rec['kind'] = 'mp4'; rec['segmentBytes'] = len(raw)
            else:
                # maybe HLS served as octet-stream; check magic
                rec['kind'] = 'unknown'; rec['reason'] = 'unrecognized_media'; return rec
            rec['totalMs'] = round((time.time() - started) * 1000)
            return rec
        else:
            try:
                body = r.json()
                rec['reason'] = body.get('error') or body.get('reason') or ''
            except Exception:
                rec['reason'] = sanitize(r.text)[:120]
            return rec
    except requests.exceptions.Timeout:
        rec['resolveMs'] = round((time.time() - started) * 1000)
        rec['reason'] = 'timeout'
        return rec
    except Exception as e:
        rec['reason'] = sanitize(type(e).__name__)
        return rec

def measure_item(item):
    show_id = item['id']; ep = item['ep']
    out = {'n': item['n'], 'cat': item['cat'], 'group': item['group'], 'title': item['title'], 'showId': show_id, 'ep': ep, 'year': item['year'], 'surface': 'tv'}
    t0 = time.time()
    lines = get_json('/lines', {'show': show_id, 'ep': ep}, timeout=35)
    out['linesStatus'] = lines['status']; out['linesMs'] = lines['ms']
    if lines.get('error'): out['linesError'] = lines['error']
    opts = (lines.get('json') or {}).get('options') or []
    if lines.get('json') and lines['json'].get('note'): out['linesNote'] = lines['json']['note']
    out['lineLabels'] = [o.get('label') for o in opts]
    out['originDefaultLabel'] = next((o.get('label') for o in opts if o.get('originDefault')), None)
    # Default line: TV detail exposes '默认' -> /play/.../<lineKey>.m3u8; default uses worker automatic selection
    default_url = f'{BASE}/play/{urllib.parse.quote(show_id, safe="")}/{ep}/default.m3u8'
    first = fetch_media_once(default_url, 18)
    out['firstLine'] = {'name': '默认', 'key': 'default', **first}
    timeout0 = 5000
    ok0 = (not first.get('reason')) and (first.get('totalMs') is not None) and first['totalMs'] <= timeout0
    out['attempts'] = [{'line': '默认', 'stage': 'auto', 'timeoutMs': timeout0, 'ok': ok0, **first}]
    if ok0:
        out['success'] = True; out['neededSwitch'] = False; out['finalLine'] = '默认'; out['totalMs'] = first.get('totalMs')
        out['failReason'] = None
        out['over5s'] = out['totalMs'] > 5000
        return out
    # TV timeout/error -> failover. TV would retry same line once with software decode on timeout (not on immediate error);
    # effective wait adds the same timeout when the failure was timeout (first frame timeout), not when player error.
    failed = {'默认'}
    wait_ms = 0
    timed_out = first.get('reason') in ('timeout',) or (first.get('totalMs') is not None and first.get('totalMs') > timeout0)
    if timed_out:
        wait_ms += timeout0 * 2  # first timeout + software-decoding retry timeout on the same line
    else:
        wait_ms += first.get('totalMs') or first.get('resolveMs') or 0
    labels = [o.get('label') for o in opts if o.get('label')]
    line_by_label = {o.get('label'): o for o in opts}
    tried = {'默认'}
    final = None
    for name in fallback_order(labels, tried)[:4]:  # max 5 including failed current -> up to 4 more
        if name in tried: continue
        tried.add(name)
        o = line_by_label.get(name) or {}
        play_url = o.get('playUrl')
        if not play_url:
            out['attempts'].append({'line': name, 'stage': 'no_play_url', 'ok': False, 'reason': 'missing_play_url'})
            continue
        to = tv_timeout_ms(name)
        rec = fetch_media_once(play_url, max(8, to / 1000 + 8))
        ok = (not rec.get('reason')) and rec.get('totalMs') is not None and rec['totalMs'] <= to
        out['attempts'].append({'line': name, 'stage': 'fallback', 'timeoutMs': to, 'ok': ok, **rec})
        if ok:
            final = name
            out['success'] = True; out['neededSwitch'] = True; out['finalLine'] = name
            out['totalMs'] = wait_ms + rec['totalMs']
            out['over5s'] = out['totalMs'] > 5000
            out['failReason'] = None
            return out
        # advance wait: timeout retries twice (software retry another timeout); immediate error only actual elapsed
        if rec.get('reason') == 'timeout' or (rec.get('totalMs') is not None and rec['totalMs'] > to):
            wait_ms += to * 2
        else:
            wait_ms += rec.get('totalMs') or rec.get('resolveMs') or 0
    out['success'] = False; out['neededSwitch'] = True; out['finalLine'] = None
    out['totalMs'] = wait_ms; out['over5s'] = True
    out['failReason'] = 'all_lines_failed'
    return out

def main():
    rows = []
    if OUT.exists():
        try: rows = json.loads(OUT.read_text(encoding='utf-8'))
        except Exception: rows = []
    done = {r['n'] for r in rows}
    only = None
    if len(sys.argv) > 1 and sys.argv[1].startswith('--only='):
        only = {int(x) for x in sys.argv[1].split('=', 1)[1].split(',')}
    for item in PLAYLIST:
        if only and item['n'] not in only: continue
        if item['n'] in done and not (only and item['n'] in only): continue
        print(f"=== [tv] {item['n']}/20 {item['title']} ep={item['ep']} ===", flush=True)
        try:
            row = measure_item(item)
        except Exception as e:
            row = {'n': item['n'], 'title': item['title'], 'surface': 'tv', 'success': False, 'failReason': 'measure_exception:' + type(e).__name__}
        rows = [r for r in rows if r['n'] != item['n']] + [row]
        rows.sort(key=lambda r: r['n'])
        OUT.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({k: row.get(k) for k in ['n', 'title', 'success', 'totalMs', 'neededSwitch', 'finalLine', 'failReason', 'linesMs']}, ensure_ascii=False), flush=True)
    print('DONE tv', len(rows), flush=True)

if __name__ == '__main__':
    main()
