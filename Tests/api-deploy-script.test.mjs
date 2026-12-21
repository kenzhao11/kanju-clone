import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const packagePath = new URL('../worker/api/package.json', import.meta.url)
const readmePath = new URL('../worker/api/README.md', import.meta.url)

test('kanju-api deploy script runs the deploy guard before Wrangler', async () => {
  const pkg = JSON.parse(await readFile(packagePath, 'utf8'))
  const deploy = pkg.scripts?.deploy
  assert.equal(typeof deploy, 'string', 'worker/api must define a deploy script')
  assert.match(deploy, /^node\s+\.\.\/\.\.\/scripts\/deploy-api-guard\.mjs(?:\s|$)/)
  const guard = await readFile(new URL('../scripts/deploy-api-guard.mjs', import.meta.url), 'utf8')
  assert.match(guard, /deployWithGuard\(/, 'guard must be the script that controls deployment')
})

test('kanju-api deployment instructions forbid direct Wrangler deploy', async () => {
  const readme = await readFile(readmePath, 'utf8')
  assert.match(readme, /禁止直接.*npx\s+wrangler\s+deploy|npx\s+wrangler\s+deploy.*禁止直接/i)
})
