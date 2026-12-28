#!/usr/bin/env python3
"""Production smoke for 阿噗影视 TV MacCMS routes + API/progress gates (2026-12-21).
Reads the TVBox key from the desktop file at runtime. Never prints or writes
the key or any raw response that may embed it; all evidence is sanitized.

Optional environment for logged-in checks (values are never written to evidence):
  ZHUJU_COOKIE    website login cookie header for /api/* (e.g. zj_auth=...)
  ZHUJU_BEARER    mobile/web Bearer token for /api/user/progress
"""
import json, os, re, sys, time
from pathlib import Path
import requests

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))
from scripts.smoke_http import request_with_user_agent

BASE = "https://zhuiju.dpdns.org"
KEYFILE = Path(r"C:/Users/kenzh/Desktop/阿噗影视TV密钥.txt")
OUT = Path(os.environ.get("SMOKE_OUT") or (Path(__file__).resolve().parent / "prod-smoke-20261221.json"))
text = KEYFILE.read_text(encoding="utf-8-sig")
m = re.search(r"https://zhuiju\.dpdns\.org/tv/([A-Za-z0-9]{8,64})/", text)
if not m:
    m = re.search(r"\b([A-Za-z0-9]{8,64})\b", text)
if not m:
    raise SystemExit("key file format not recognized")
key = m.group(1)
TV = f"{BASE}/tv/{key}"
S = requests.Session()

COOKIE = os.environ.get("ZHUJU_COOKIE", "")
BEARER = os.environ.get("ZHUJU_BEARER", "")
if COOKIE:
    S.headers["Cookie"] = COOKIE

def clean(value):
    if isinstance(value, str):
        value = value.replace(key, "<KEY>")
        if COOKIE:
            value = value.replace(COOKIE, "<COOKIE>")
        if BEARER:
            value = value.replace(BEARER, "<BEARER>")
        return value
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items() if k.lower() not in ("set-cookie", "authorization")}
    return value

def hdrs(r):
    return {k.lower(): r.headers.get(k) for k in ("server", "cf-ray", "cf-cache-status", "content-type", "cache-control") if r.headers.get(k)}

results = []
failures = []
skipped = []

def finish():
    out = {"checked_at": time.strftime("%Y-%m-%d %H:%M:%S %z"), "base": BASE, "results": clean(results), "failures": failures, "skipped": skipped}
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("SUMMARY", len(results), "checks; failures:", len(failures), "| evidence:", OUT.name, flush=True)
    sys.exit(1 if failures else 0)

def abort(label):
    """Stop on transport errors without printing URL, credentials or exception text."""
    failures.append(label)
    print("FAIL:", label, flush=True)
    finish()

def request(method, url, label, session=None, **kw):
    t0 = time.time()
    kw.setdefault("timeout", 90)
    kw.setdefault("allow_redirects", False)
    try:
        r = request_with_user_agent(session or requests, method, url, **kw)
    except requests.RequestException:
        abort("network error: " + label)
    return r, int((time.time() - t0) * 1000)

def get(url, label="request", **kw):
    return request("GET", url, label, session=S, **kw)

def jbody(r, label):
    try:
        return r.json()
    except Exception:
        failures.append("invalid JSON response: " + label)
        print("FAIL: invalid JSON response: " + label, flush=True)
        return {}

def rec(name, r, ms, extra=None):
    item = {"name": name, "status": r.status_code, "ms": ms, "headers": hdrs(r)}
    if extra:
        item.update(extra)
    results.append(item)
    print(json.dumps(clean(item), ensure_ascii=False), flush=True)
    return item

def check(cond, label):
    if not cond:
        failures.append(label)
        print("FAIL:", label, flush=True)

# 0) Public homepage (logged-in website checks are done separately in browser)
r, ms = get(BASE + "/")
html = r.content.decode('utf-8', errors='replace') if r.status_code == 200 else ""
title = re.search(r"<title[^>]*>([^<]*)</title>", html, re.I)
rec("homepage", r, ms, {"title": title.group(1).strip() if title else None, "bytes": len(r.content)})
check(r.status_code == 200, "homepage 200")
check(bool(title and "阿噗影视" in title.group(1)), "homepage title")

# 1) ac=list
r, ms = get(TV + "/api.php/provide/vod", "tv_list", params={"ac": "list"})
j = jbody(r, "tv_list") if r.status_code == 200 else {}
items = j.get("list") or []
rec("tv_list", r, ms, {"code": j.get("code"), "total": j.get("total"), "pagecount": j.get("pagecount"), "count": len(items), "first": [{"vod_id": x.get("vod_id"), "vod_name": x.get("vod_name")} for x in items[:3]]})
check(r.status_code == 200 and j.get("code") == 1 and len(items) > 0, "ac=list non-empty")
first_id = str(items[0].get("vod_id") or "").strip() if items else ""
check(bool(first_id), "ac=list sample has valid vod_id")
name = str(items[0].get("vod_name") or "") if items else ""

# 2) ac=detail&ids=...
r, ms = get(TV + "/api.php/provide/vod", "tv_detail", params={"ac": "detail", "ids": first_id})
j = jbody(r, "tv_detail") if r.status_code == 200 else {}
items = j.get("list") or []
d = items[0] if items else {}
play_urls = str(d.get("vod_play_url") or "")
sources = [x for x in play_urls.split("$$$") if x.strip()]
rec("tv_detail", r, ms, {"code": j.get("code"), "count": len(items), "vod_id": d.get("vod_id"), "vod_name": d.get("vod_name"), "vod_play_from": d.get("vod_play_from"), "sources": len(sources), "episodes_in_first_source": len(sources[0].split("#")) if sources else 0, "has_key_in_urls": key in play_urls})
check(r.status_code == 200 and j.get("code") == 1 and len(items) == 1 and d.get("vod_id") == first_id, "ac=detail returns requested id")
check(d.get("vod_name") == name, "detail name matches list")
# choose first play link from detail
play_url = None
for sp in sources:
    for e in sp.split("#"):
        if "$" in e:
            u = e.split("$", 1)[1]
            if u.startswith(TV + "/play/"):
                play_url = u
                break
    if play_url:
        break

# 2b) /tv/<key>/lines per-episode lines list
r, ms = get(TV + "/lines", "tv_lines", params={"show": first_id, "ep": 0})
j = jbody(r, "tv_lines") if r.status_code == 200 else {}
opts = j.get("options") or []
rec("tv_lines", r, ms, {"object": j.get("object"), "episodeNumber": j.get("episodeNumber"), "count": len(opts), "first": {k: opts[0].get(k) for k in ("provider", "label", "lineKey", "playUrl")} if opts else None, "all_have_lineKey": bool(opts) and all(x.get("lineKey") for x in opts), "all_have_playUrl": bool(opts) and all(str(x.get("playUrl") or "").startswith(TV + "/play/") for x in opts)})
check(r.status_code == 200 and j.get("object") == "lines" and len(opts) > 0, "/lines options non-empty")
check(bool(opts) and all(x.get("lineKey") and str(x.get("playUrl") or "").startswith(TV + "/play/") for x in opts), "/lines options carry lineKey and playUrl")

# 3) wd search (use a known title substring from returned data)
kw = name if name else "折月亮"
r, ms = get(TV + "/api.php/provide/vod", "tv_search", params={"ac": "list", "wd": kw})
j = jbody(r, "tv_search") if r.status_code == 200 else {}
items = j.get("list") or []
rec("tv_search", r, ms, {"code": j.get("code"), "wd": kw, "total": j.get("total"), "count": len(items), "titles": [x.get("vod_name") for x in items[:5]]})
check(r.status_code == 200 and j.get("code") == 1 and len(items) > 0, "wd search non-empty")
check(any(str(x.get("vod_name") or "") == name or kw in str(x.get("vod_name") or "") for x in items), "wd search contains title")

# 4) tvbox.json
r, ms = get(TV + "/tvbox.json", "tvbox_json")
j = jbody(r, "tvbox_json") if r.status_code == 200 else {}
sites = j.get("sites") or []
rec("tvbox_json", r, ms, {"sites": len(sites), "site_keys": list(sites[0].keys()) if sites else [], "site_name": sites[0].get("name") if sites else None, "api_has_tv_prefix": bool(sites and "/tv/" in str(sites[0].get("api") or "")), "parses": bool(sites)})
check(r.status_code == 200 and len(sites) > 0, "tvbox.json has sites")
check(bool(sites and str(sites[0].get("api") or "").startswith(TV + "/api.php/provide/vod")), "tvbox api points to production tv prefix")

# 5) play -> 302
if play_url:
    r, ms = get(play_url, "tv_play")
    loc = r.headers.get("location", "")
    host = ""
    try:
        host = requests.utils.urlparse(loc).hostname or ""
    except Exception:
        pass
    rec("tv_play", r, ms, {"has_location": bool(loc), "location_host": host, "is_https": loc.startswith("https://")})
    check(r.status_code == 302, "play 302")
    check(bool(loc) and loc.startswith("https://"), "play location is https")
else:
    failures.append("no play url from detail")
    print("FAIL: no play url from detail", flush=True)

# 6) wrong/missing key rejection
wrong = "A1" * 16
while wrong == key:
    wrong = wrong[:-1] + "Z"
for label, suffix, params in [
    ("/api.php/provide/vod?ac=list", "/api.php/provide/vod", {"ac": "list"}),
    ("/api.php/provide/vod?ac=detail", "/api.php/provide/vod", {"ac": "detail", "ids": first_id or "1"}),
    ("/api.php/provide/vod?wd=test", "/api.php/provide/vod", {"ac": "list", "wd": "test"}),
    ("/tvbox.json", "/tvbox.json", {}),
    ("/play/x/0/default.m3u8", "/play/x/0/default.m3u8", {}),
    ("/lines", "/lines", {"show": first_id or "1", "ep": 0}),
]:
    r, ms = get(f"{BASE}/tv/{wrong}{suffix}", "wrong_key:" + label, params=params)
    rec("wrong_key:" + label, r, ms)
    check(r.status_code == 401, "wrong key rejected " + label)
for path in ["/api.php/provide/vod?ac=list", "/tvbox.json", "/lines?show=1&ep=0"]:
    r, ms = get(BASE + "/tv/short" + path, "bad_key_len:" + path)
    rec("bad_key_len:" + path, r, ms)
    check(r.status_code == 401, "bad key length rejected " + path)

# 7) anonymous /api/progress still 401
for label, method, path, body in [
    ("anon_progress_get", "GET", "/api/progress?device=web", None),
    ("anon_progress_get_default", "GET", "/api/progress", None),
    ("anon_progress_post", "POST", "/api/progress", {"showId": first_id or "1", "idx": 1, "position": 1, "duration": 100}),
]:
    url = BASE + path
    # /api/* is behind the site cookie gate; without a site cookie it returns 401 unauthorized (still rejection).
    hdr = {}
    if COOKIE:
        hdr["Cookie"] = COOKIE
    r, ms = request(method, url, label, json=body, timeout=60, headers=hdr)
    rec(label, r, ms)
    check(r.status_code == 401, label + " 401")

# 8) website API gate + logged-in progress checks when cookie/bearer supplied
if COOKIE:
    for name, path in [
        ("api_health", "/api/health"),
        ("api_list", "/api/list?cat=tv&page=1&limit=3"),
        ("api_play", "/api/play?show=" + requests.utils.quote(first_id) + "&ep=0"),

    ]:
        r, ms = get(BASE + path, name)
        rec(name, r, ms, {"bytes": len(r.content)})
        check(r.status_code == 200, name + " 200")
else:
    print("SKIP: ZHUJU_COOKIE not set; /api/health,/api/list,/api/play and logged-in progress checks not run", flush=True)
    skipped.append("ZHUJU_COOKIE not set")
if BEARER:
    headers = {"Authorization": f"Bearer {BEARER}", "content-type": "application/json"}
    if COOKIE:
        headers["Cookie"] = COOKIE
    payload = {"showId": "smoke-progress-" + time.strftime("%Y%m%d%H%M%S"), "idx": 1, "position": 12.5, "duration": 60}
    r, ms = request("PUT", BASE + "/api/user/progress", "user_progress_put", json=payload, headers=headers, timeout=60)
    rec("user_progress_put", r, ms, {"showId": payload["showId"]})
    check(r.status_code == 200, "user progress PUT 200")
    r, ms = request("GET", BASE + "/api/user/progress", "user_progress_get", session=S, params={"show": payload["showId"]}, headers={"Authorization": f"Bearer {BEARER}"}, timeout=60)
    j = jbody(r, "user_progress_get") if r.status_code == 200 else {}
    items = j.get("items") or []
    rec("user_progress_get", r, ms, {"count": len(items), "readback": bool(items and abs(float(items[0].get("position", -1)) - payload["position"]) < 0.01)})
    check(r.status_code == 200 and any(abs(float(x.get("position", -1)) - payload["position"]) < 0.01 for x in items), "user progress GET 200 readback")
else:
    print("SKIP: ZHUJU_BEARER not set; logged-in /api/user/progress checks not run", flush=True)
    skipped.append("ZHUJU_BEARER not set")

finish()
