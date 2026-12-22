#!/usr/bin/env python3
"""Recompute accepted profile metrics from preserved raw round JSON."""
import json, pathlib, statistics
root=pathlib.Path(__file__).resolve().parent
for r in (2,3):
    for side in ("main","s1"):
        rows=json.loads((root/f"accepted-r{r}-{side}-web.json").read_text(encoding="utf-8"))
        ok=[x for x in rows if x.get("success") is True]
        latency=[x["firstFrame"]["t"] for x in ok if isinstance(x.get("firstFrame"),dict) and isinstance(x["firstFrame"].get("t"),(int,float))]
        print(f"R{r} {side}: success={len(ok)}/{len(rows)} noSwitch={sum(x.get('neededSwitch') is False for x in ok)}/{len(rows)} firstFrameMedianMs={statistics.median(latency):g}")
