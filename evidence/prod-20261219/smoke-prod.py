#!/usr/bin/env python3
"""Production smoke for 阿噗影视 TV MacCMS routes (2026-12-19).
Reads the TVBox key from the desktop file at runtime. Never prints or writes
the key or any raw response that may embed it; all evidence is sanitized.
"""
import json, os, re, sys, time
from pathlib import Path
import requests

BASE = "https://zhuiju.dpdns.org"
KEYFILE = Path(r"C:/Users/kenzh/Desktop/阿噗影视TV密钥.txt")
OUT = Path(__file__).resolve().parent / "prod-smoke-20261219.json"
text = KEYFILE.read_text(encoding="utf-8-sig")
m = re.search(r"https://zhuiju\.dpdns\.org/tv/([A-Za-z0-9]{32})/", text)
if not m:
    m = re.search(r"\b([A-Za-z0-9]{32})\b", text)
if not m:
    raise SystemExit("key file format not recognized")
key = m.group(1)
TV = f"{BASE}/tv/{key}"
S = requests.Session()
S.headers.update({"User-Agent": "apu-tv-prod-smoke/1.0"})

def clean(value):
    if isinstance(value, str):
        return value.replace(key, "<KEY>")
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items() if k.lower() not in ("set-cookie", "authorization")}
    return value

def hdrs(r):
    return {k.lower(): r.headers.get(k) for k in ("server", "cf-ray", "cf-cache-status", "content-type", "cache-control") if r.headers.get(k)}

def get(url, **kw):
    t0 = time.time()
    r = S.get(url, timeout=90, allow_redirects=False, **kw)
    return r, int((time.time() - t0) * 1000)

def rec(name, r, ms, extra=None):
    item = {"name": name, "status": r.status_code, "ms": ms, "headers": hdrs(r)}
    if extra:
        item.update(extra)
    results.append(item)
    print(json.dumps(clean(item), ensure_ascii=False), flush=True)
    return item

results = []
failures = []

def check(cond, label):
    if not cond:
        failures.append(label)
        print("FAIL:", label, flush=True)

# 0) Public homepage (logged-in website checks are done separately in browser)
r, ms = get(BASE + "/")
html = r.text if r.status_code == 200 else ""
title = re.search(r"<title[^>]*>([^<]*)</title>", html, re.I)
rec("homepage", r, ms, {"title": title.group(1).strip() if title else None, "bytes": len(r.content)})
check(r.status_code == 200, "homepage 200")
check(bool(title and "阿噗影视" in title.group(1)), "homepage title")

# 1) ac=list
r, ms = get(TV + "/api.php/provide/vod", params={"ac": "list"})
j = r.json() if r.status_code == 200 else {}
items = j.get("list") or []
rec("tv_list", r, ms, {"code": j.get("code"), "total": j.get("total"), "pagecount": j.get("pagecount"), "count": len(items), "first": [{"vod_id": x.get("vod_id"), "vod_name": x.get("vod_name")} for x in items[:3]]})
check(r.status_code == 200 and j.get("code") == 1 and len(items) > 0, "ac=list non-empty")
first_id = str(items[0].get("vod_id")) if items else ""
name = str(items[0].get("vod_name") or "") if items else ""

# 2) ac=detail&ids=...
r, ms = get(TV + "/api.php/provide/vod", params={"ac": "detail", "ids": first_id})
j = r.json() if r.status_code == 200 else {}
items = j.get("list") or []
d = items[0] if items else {}
play_urls = str(d.get("vod_play_url") or "")
sources = [x for x in play_urls.split("$$$") if x.strip()]
episodes = []
for sp in sources:
    eps = [e for e in sp.split("#") if e.strip()]
    if eps:
        episodes.append(eps[0])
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

# 3) wd search (use a known title substring from returned data)
kw = name if name else "折月亮"
r, ms = get(TV + "/api.php/provide/vod", params={"ac": "list", "wd": kw})
j = r.json() if r.status_code == 200 else {}
items = j.get("list") or []
rec("tv_search", r, ms, {"code": j.get("code"), "wd": kw, "total": j.get("total"), "count": len(items), "titles": [x.get("vod_name") for x in items[:5]]})
check(r.status_code == 200 and j.get("code") == 1 and len(items) > 0, "wd search non-empty")
check(any(str(x.get("vod_name") or "") == name or kw in str(x.get("vod_name") or "") for x in items), "wd search contains title")

# 4) tvbox.json
r, ms = get(TV + "/tvbox.json")
j = r.json() if r.status_code == 200 else {}
sites = j.get("sites") or []
rec("tvbox_json", r, ms, {"sites": len(sites), "site_keys": list(sites[0].keys()) if sites else [], "site_name": sites[0].get("name") if sites else None, "api_has_tv_prefix": bool(sites and "/tv/" in str(sites[0].get("api") or "")), "parses": bool(sites)})
check(r.status_code == 200 and len(sites) > 0, "tvbox.json has sites")
check(bool(sites and str(sites[0].get("api") or "").startswith(TV + "/api.php/provide/vod")), "tvbox api points to production tv prefix")

# 5) play -> 302
if play_url:
    r, ms = get(play_url)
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
for suffix, params in [
    ("/api.php/provide/vod", {"ac": "list"}),
    ("/api.php/provide/vod", {"ac": "detail", "ids": first_id or "1"}),
    ("/api.php/provide/vod", {"ac": "list", "wd": "test"}),
    ("/tvbox.json", {}),
    ("/play/x/0/default.m3u8", {}),
]:
    r, ms = get(f"{BASE}/tv/{wrong}{suffix}", params=params)
    rec("wrong_key:" + suffix, r, ms)
    check(r.status_code in (401, 404), "wrong key rejected " + suffix)
# API direct correct key as well as short wrong key
for path in ["/api.php/provide/vod?ac=list", "/tvbox.json"]:
    r, ms = get(BASE + "/tv/short" + path)
    rec("bad_key_len:" + path, r, ms)
    check(r.status_code in (401, 404), "bad key length rejected " + path)

out = {"checked_at": time.strftime("%Y-%m-%d %H:%M:%S %z"), "base": BASE, "results": clean(results), "failures": failures}
OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("SUMMARY", len(results), "checks; failures:", len(failures), "| evidence:", OUT.name, flush=True)
sys.exit(1 if failures else 0)
