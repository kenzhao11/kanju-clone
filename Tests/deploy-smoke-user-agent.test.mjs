import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const smokePath = new URL('../evidence/restore-tv-prod-20261221/smoke-prod.py', import.meta.url)
const helperPath = new URL('../scripts/smoke_http.py', import.meta.url)

test('all production smoke requests use the fixed deploy-guard User-Agent', async () => {
  const smoke = await readFile(smokePath, 'utf8')
  const helper = await readFile(helperPath, 'utf8')

  assert.match(helper, /SMOKE_USER_AGENT\s*=\s*["']ApuVideo-DeployGuard\/1\.0["']/)
  assert.match(smoke, /from scripts\.smoke_http import request_with_user_agent/)
  assert.match(smoke, /request_with_user_agent\(session or requests, method, url, \*\*kw\)/)
  assert.doesNotMatch(smoke, /(?:requests|session|S)\.request\(/)
  assert.doesNotMatch(smoke, /["']User-Agent["']\s*:/)
})
