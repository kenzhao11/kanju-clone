import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'

const smokePath = new URL('../evidence/restore-tv-prod-20261221/smoke-prod.py', import.meta.url)
const apiSmokePath = new URL('../evidence/restore-tv-prod-20261221/prod-api-smoke.py', import.meta.url)
const helperPath = new URL('../scripts/smoke_http.py', import.meta.url)

test('all production smoke requests use the fixed deploy-guard User-Agent', async () => {
  const smoke = await readFile(smokePath, 'utf8')
  const apiSmoke = await readFile(apiSmokePath, 'utf8')
  const helper = await readFile(helperPath, 'utf8')

  assert.match(helper, /SMOKE_USER_AGENT\s*=\s*["']ApuVideo-DeployGuard\/1\.0["']/)
  assert.match(smoke, /from scripts\.smoke_http import request_with_user_agent/)
  assert.match(smoke, /request_with_user_agent\(session or requests, method, url, \*\*kw\)/)
  assert.doesNotMatch(smoke, /(?:requests|session|S)\.request\(/)
  assert.doesNotMatch(smoke, /["']User-Agent["']\s*:/)
  assert.match(apiSmoke, /from scripts\.smoke_http import request_with_user_agent/)
  assert.match(apiSmoke, /request_with_user_agent\(S, method, BASE \+ path, \*\*kw\)/)
  assert.doesNotMatch(apiSmoke, /S\.request\(/)
  assert.doesNotMatch(apiSmoke, /["']User-Agent["']\s*:/)

  const helperFile = await import('node:url').then(({ fileURLToPath }) => fileURLToPath(helperPath))
  const python = spawnSync('python', ['-c', `
import importlib.util
spec = importlib.util.spec_from_file_location("smoke_http", ${JSON.stringify(helperFile)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
class Client:
    def __init__(self): self.calls = []
    def request(self, method, url, **kwargs): self.calls.append(kwargs); return object()
client = Client()
module.request_with_user_agent(client, "GET", "https://example.test/one")
module.request_with_user_agent(client, "POST", "https://example.test/two", headers={"Authorization": "Bearer test", "User-Agent": "wrong"})
assert len(client.calls) == 2
assert all(call["headers"].get("User-Agent") == "ApuVideo-DeployGuard/1.0" for call in client.calls)
assert client.calls[1]["headers"]["Authorization"] == "Bearer test"
`], { encoding: 'utf8' })
  assert.equal(python.status, 0, python.stderr || python.stdout)
})
