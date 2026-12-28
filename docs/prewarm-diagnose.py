"""Read-only cold-episode diagnostic. Run through memcap 2048."""
import json
import statistics
import subprocess
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parent
DB_CWD = 'C:/Users/kenzh/AppData/Local/Temp/kanju-web-hbo-main/worker/api'
BASE = 'https://kanju-api.kenzhao123.workers.dev'

def d1(sql):
    result = subprocess.run(
        ['npx.cmd', 'wrangler', 'd1', 'execute', 'kanju-db', '--remote', '--json', '--command', sql],
        cwd=DB_CWD, capture_output=True, text=True, encoding='utf-8', errors='replace', check=True)
    return json.loads(result.stdout)[0]['results']

def measure(sample, preferred):
    params = {'show': sample['id'], 'ep': sample['idx'], 'quality': 1080, 'debug_timing': 1}
    if preferred:
        params['preferred'] = sample['provider']
    result = subprocess.run(
        ['curl.exe', '-sS', '-i', '--max-time', '65', '-w', '\n__META__%{http_code} %{time_total}', BASE + '/api/play?' + urlencode(params)],
        capture_output=True, text=True, encoding='utf-8', errors='replace')
    raw, _, meta = result.stdout.rpartition('\n__META__')
    header, _, body = raw.rpartition('\n\n')
    try:
        data = json.loads(body)
    except ValueError:
        data = {'error': body[:150] or result.stderr[:150]}
    parts = meta.split()
    return {**sample, 'preferred': params.get('preferred', ''),
            'http': int(parts[0]) if parts else 0,
            'seconds': float(parts[1]) if len(parts) > 1 else None,
            'serverTiming': next((x for x in header.splitlines() if x.lower().startswith('server-timing:')), ''),
            'result': {k: data.get(k) for k in ['provider', 'label', 'quality', 'error', 'cached', 'sourceFromCache']}}

def main():
    # Each candidate has a cached previous episode and an uncached immediate next episode.
    candidates = d1(
        "SELECT e.show_id AS id,s.title,e.idx,"
        "(SELECT p.provider FROM sources p WHERE p.show_id=e.show_id AND p.ep_idx=e.idx-1 LIMIT 1) AS provider "
        "FROM episodes e JOIN shows s ON s.id=e.show_id "
        "WHERE e.idx BETWEEN 8 AND 35 "
        "AND EXISTS(SELECT 1 FROM sources p WHERE p.show_id=e.show_id AND p.ep_idx=e.idx-1) "
        "AND NOT EXISTS(SELECT 1 FROM sources c WHERE c.show_id=e.show_id AND c.ep_idx=e.idx) "
        "ORDER BY e.show_id,e.idx LIMIT 160")
    selected = []
    counts = {}
    for item in candidates:
        if counts.get(item['id'], 0) >= 2 or not item['provider']:
            continue
        selected.append(item)
        counts[item['id']] = counts.get(item['id'], 0) + 1
        if len(selected) == 20:
            break
    if len(selected) < 20:
        raise RuntimeError(f'Only {len(selected)} cold candidates found')
    rows = []
    for index, sample in enumerate(selected):
        sid = sample['id'].replace("'", "''")
        cold = d1(f"SELECT COUNT(*) AS n FROM sources WHERE show_id='{sid}' AND ep_idx={int(sample['idx'])}")[0]['n']
        if cold:
            raise RuntimeError('Sample became warm before request')
        row = measure(sample, index % 2 == 0)
        row['sourceRowsBefore'] = cold
        rows.append(row)
        (ROOT / 'prewarm-diagnostic-measurements.json').write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding='utf-8')
        print(index + 1, sample['title'], sample['idx'], bool(row['preferred']), row['http'], row['seconds'], flush=True)
    for preferred in [True, False]:
        values = [r['seconds'] for r in rows if bool(r['preferred']) == preferred]
        print('preferred', preferred, 'median', statistics.median(values), 'max', max(values), flush=True)

if __name__ == '__main__':
    main()
