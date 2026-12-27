#!/usr/bin/env python3
"""Sanitized zhuiju-web deployment smoke checks. Never prints credentials or response bodies."""
import json
import os
import re
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

BASE = os.environ.get('ZHUJU_BASE', 'https://zhuiju.dpdns.org').rstrip('/')
KEY_FILE = Path(r'C:/Users/kenzh/Desktop/阿噗影视TV密钥.txt')
COOKIE = os.environ.get('ZHUJU_COOKIE', '')

try:
    text = KEY_FILE.read_text(encoding='utf-8-sig')
except OSError:
    print('BLOCKED: key file unavailable')
    sys.exit(2)
match = re.search(r'(?:^|\r?\n)\s*TVBOX_KEY\s*[:=：]\s*([A-Za-z0-9_-]+)\s*(?:\r?\n|$)', text, re.I)
if not match:
    print('BLOCKED: key file format unavailable')
    sys.exit(2)
TV_KEY = match.group(1)


# Cloudflare 边缘规则拦截 Python 默认 UA（Python-urllib/* 返回 403），烟测改用与 scripts/smoke_http.py 一致的固定 UA。
SMOKE_USER_AGENT = 'ApuVideo-DeployGuard/1.0'

def request(path, headers=None, method='GET', data=None):
    merged = {'User-Agent': SMOKE_USER_AGENT, **(headers or {})}
    req = Request(BASE + path, headers=merged, method=method, data=data)
    try:
        with urlopen(req, timeout=20) as response:
            return response.status, response.read()
    except HTTPError as error:
        return error.code, error.read()
    except (URLError, TimeoutError):
        return 0, b''


def record(name, status, expected, passed, extra=None):
    result = {'check': name, 'status': status, 'expected': expected, 'ok': bool(passed)}
    if extra is not None:
        result.update(extra)
    print(json.dumps(result, ensure_ascii=False))
    if not passed:
        raise SystemExit(1)


mode = os.environ.get('SMOKE_PHASE', 'post')
baseline_path = Path(os.environ.get('SMOKE_BASELINE') or (Path(__file__).resolve().parent / '.deploy-smoke-baseline.json'))
health, _ = request('/api/health')
record('anonymous-health', health, 401, health == 401)

me, me_body = request('/api/auth/me', {'X-Apu-Tv-Key': TV_KEY})
backend_401 = me == 401 and b'unauthorized' not in me_body.lower() and (b'\xe7\x99\xbb\xe5\xbd\x95' in me_body or b'login' in me_body.lower())
record('tv-key-auth-me', me, 'backend-unauthed-401', backend_401)

register, _ = request('/api/auth/register', {'X-Apu-Tv-Key': TV_KEY, 'Content-Type': 'application/json'}, method='POST', data=b'{}')
record('tv-key-register', register, 401, register == 401)

box_status, box_body = request('/tv/' + TV_KEY + '/tvbox.json')
try:
    box = json.loads(box_body)
    sites = box.get('sites') or []
except Exception:
    sites = []
record('tvbox', box_status, 200, box_status == 200 and bool(sites), {'site_count': len(sites)})

listing_status, listing_body = request('/tv/' + TV_KEY + '/api.php/provide/vod?' + urlencode({'ac': 'list', 'pg': 1}))
try:
    listing = json.loads(listing_body)
    total = int(listing.get('total') or 0)
    listed_id = str((listing.get('list') or [{}])[0].get('vod_id') or '')
except Exception:
    total, listed_id = 0, ''
record('tv-list', listing_status, '200 with non-empty list and vod_id', listing_status == 200 and total > 0 and bool(listed_id), {'total': total})
# Use a stable multi-episode title so /lines can verify an existing episode.
lines_show_id = 'av_qBF0SXorOOBUQyczQiSg7f6npu2l1eNp5hPQMKlm50Ux0Un8Xi1rQSalqPB-_JWygT2Rk4GbmjIaOU4'

lines_status = 0
line_count = 0
if lines_show_id:
    lines_status, lines_body = request('/tv/' + TV_KEY + '/lines?' + urlencode({'show': lines_show_id, 'ep': 0}))
    try:
        line_count = len(json.loads(lines_body).get('options') or [])
    except Exception:
        line_count = 0
if mode == 'pre':
    if lines_status != 200 or line_count <= 0:
        record('lines', lines_status, 'predeploy-200-nonempty', False, {'line_count': line_count})
    baseline_path.write_text(json.dumps({'line_count': line_count}), encoding='utf-8')
    record('lines', lines_status, 'predeploy-200-nonempty', True, {'line_count': line_count})
else:
    try:
        expected_line_count = int(json.loads(baseline_path.read_text(encoding='utf-8'))['line_count'])
    except Exception:
        print('BLOCKED: line-count baseline unavailable')
        sys.exit(2)
    record('lines', lines_status, 200, lines_status == 200 and line_count == expected_line_count, {'line_count': line_count, 'baseline_count': expected_line_count})

if mode == 'post':
    if not COOKIE:
        print('BLOCKED: ZHUJU_COOKIE unavailable')
        sys.exit(2)
    website_headers = dict([('Cookie', COOKIE)])
    homepage, home_body = request('/', website_headers)
    record('cookie-homepage', homepage, 200, homepage == 200 and b'__login' not in home_body[:2000])
    play, play_body = request('/player/?id=1', website_headers)
    # Authenticated /play/ may redirect or be a static app route; only the login page is a failure.
    record('cookie-playback-page', play, 'not-login-page', play in (200, 301, 302) and '需要密码'.encode('utf-8') not in play_body[:2000])

print('SMOKE_OK', mode)
