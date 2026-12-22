#!/usr/bin/env python3
"""Production API smoke against the deployed kanju-api Worker (2026-12-21).
Creates a throwaway account, exercises anonymous rejection and logged-in progress
read/write, then removes its progress/session; the caller deletes the user row.
Never writes tokens or credentials to evidence.
"""
import json, secrets, sys, time
from pathlib import Path
import requests

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))
from scripts.smoke_http import request_with_user_agent

BASE = "https://kanju-api.kenzhao123.workers.dev"
OUT = Path(__file__).resolve().parent / "prod-api-smoke-20261221.json"
S = requests.Session()
results, failures = [], []
secret_values = []

def clean(v):
    if isinstance(v, str):
        for s in secret_values:
            if s:
                v = v.replace(s, "<REDACTED>")
        return v
    if isinstance(v, list):
        return [clean(x) for x in v]
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items() if k.lower() not in ("authorization", "token", "set-cookie")}
    return v

def finish():
    out = {"checked_at": time.strftime("%Y-%m-%d %H:%M:%S %z"), "base": BASE,
           "results": clean(results), "failures": failures}
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("SUMMARY", len(results), "checks; failures:", len(failures), "| evidence:", OUT.name, flush=True)
    sys.exit(1 if failures else 0)

def call(method, path, label, **kw):
    t0 = time.time()
    kw.setdefault("timeout", 90)
    kw.setdefault("allow_redirects", False)
    try:
        r = request_with_user_agent(S, method, BASE + path, **kw)
    except requests.RequestException:
        failures.append("network error: " + label)
        print("FAIL: network error:", label, flush=True)
        finish()
    ms = int((time.time() - t0) * 1000)
    item = {"name": label, "status": r.status_code, "ms": ms}
    results.append(item)
    print(json.dumps(clean(item), ensure_ascii=False), flush=True)
    return r

def check(cond, label):
    if not cond:
        failures.append(label)
        print("FAIL:", label, flush=True)

# 1) public/api endpoints
r = call("GET", "/api/health", "api_health")
j = r.json() if r.status_code == 200 else {}
check(r.status_code == 200 and j.get("ok") is True, "api/health 200 ok")
r = call("GET", "/api/list?cat=tv&page=1&limit=3", "api_list")
j = r.json() if r.status_code == 200 else {}
items = j.get("items") or []
check(r.status_code == 200 and j.get("object") == "list" and len(items) > 0, "api/list 200")
first_show_id = items[0].get("id") if items else ""
r = call("GET", "/api/play", "api_play", params={"show": first_show_id, "ep": 1})
j = r.json() if r.status_code == 200 else {}
check(r.status_code == 200 and bool(j.get("url")), "api/play 200")

# 2) anonymous progress endpoints rejected by worker logic
for label, method, body in [
    ("anon_progress_get", "GET", None),
    ("anon_progress_post", "POST", {"showId": "smoke-anon", "idx": 1, "position": 1, "duration": 10}),
    ("anon_progress_put", "PUT", {"showId": "smoke-anon", "idx": 1, "position": 1, "duration": 10}),
]:
    r = call(method, "/api/progress?device=smoke-anon", label, json=body)
    check(r.status_code == 401, label + " 401")

# 3) throwaway account + logged-in progress read/write
username = "smoke_" + secrets.token_hex(4)
password = secrets.token_urlsafe(18)
secret_values.extend([password])
r = call("POST", "/api/auth/register", "register", json={"username": username, "password": password})
j = r.json() if r.status_code == 201 else {}
token = j.get("token") or ""
user_id = (j.get("user") or {}).get("id") or ""
secret_values.append(token)
check(r.status_code == 201 and bool(token) and bool(user_id), "register 201")
Path(OUT.parent / ".smoke-user-id").write_text(user_id, encoding="utf-8")
auth = {"Authorization": "Bearer " + token, "content-type": "application/json"}

payload = {"showId": "smoke-progress-20261221", "idx": 2, "position": 12.5, "duration": 60}
r = call("PUT", "/api/user/progress", "user_progress_put", json=payload, headers=auth)
check(r.status_code == 200, "user progress PUT 200")
r = call("GET", "/api/user/progress", "user_progress_get", params={"show": payload["showId"]}, headers=auth)
j = r.json() if r.status_code == 200 else {}
items = j.get("items") or []
ok_read = any(abs(float(x.get("position", -1)) - payload["position"]) < 0.01 for x in items)
check(r.status_code == 200 and ok_read, "user progress GET 200 readback")
r = call("DELETE", "/api/user/progress", "user_progress_delete", params={"show": payload["showId"]}, headers=auth)
check(r.status_code == 200, "user progress DELETE 200")
r = call("POST", "/api/auth/logout", "logout", headers=auth)
check(r.status_code == 200, "logout 200")

finish()
