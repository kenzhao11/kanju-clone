import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateGuard, readRollbackVersion } from '../scripts/deploy-web-guard.mjs'
import { readFile } from 'node:fs/promises'

const MAIN = '1'.repeat(40)
const OTHER = '2'.repeat(40)

function fakeGit({ branch = 'main', dirty = '', head = MAIN, originMain = MAIN } = {}) {
  return (args) => {
    const key = args.join(' ')
    if (key === 'status --porcelain') return { status: 0, stdout: dirty, stderr: '' }
    if (key === 'symbolic-ref --short -q HEAD') return { status: branch ? 0 : 1, stdout: `${branch}\n`, stderr: '' }
    if (key === 'fetch origin main --quiet') return { status: 0, stdout: '', stderr: '' }
    if (key === 'rev-parse HEAD') return { status: 0, stdout: `${head}\n`, stderr: '' }
    if (key === 'rev-parse origin/main') return { status: 0, stdout: `${originMain}\n`, stderr: '' }
    throw new Error(`unexpected git args: ${key}`)
  }
}

const config = { name: 'zhuiju-web', main: 'src/index.js', assets: '../../dist' }

function check(overrides = {}) {
  return evaluateGuard({
    cwd: '/repo',
    git: fakeGit(overrides),
    configText: `name = "${overrides.targetName ?? 'zhuiju-web'}"\n`,
    configPath: '/repo/cloud/web/wrangler.toml',
  })
}

test('web deploy guard rejects non-main branches', () => {
  const result = check({ branch: 'chore/deploy-web-guard' })
  assert.equal(result.ok, false)
  assert.match(result.errors.join('\n'), /必须从 main/)
})

test('web deploy guard rejects dirty worktrees', () => {
  const result = check({ dirty: ' M cloud/web/src/index.js\n' })
  assert.equal(result.ok, false)
  assert.match(result.errors.join('\n'), /工作区不干净/)
})

test('web deploy guard rejects HEAD that differs from origin/main', () => {
  const result = check({ head: OTHER, originMain: MAIN })
  assert.equal(result.ok, false)
  assert.match(result.errors.join('\n'), /HEAD 必须等于 origin\/main/)
})

test('web deploy guard rejects any target other than zhuiju-web', () => {
  const result = check({ targetName: 'kanju-api' })
  assert.equal(result.ok, false)
  assert.match(result.errors.join('\n'), /部署目标必须是 zhuiju-web/)
})

test('web deploy guard selects the 100% deployment version as rollback point', () => {
  const calls = []
  const result = readRollbackVersion({
    cwd: '/repo', npx: 'npx',
    execFn: (cmd, args, cwd) => {
      calls.push({ cmd, args, cwd })
      return { status: 0, stdout: JSON.stringify({ versions: [
        { version_id: 'partial-version', percentage: 50 },
        { version_id: 'current-version', percentage: 100 },
      ] }), stderr: '' }
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.versionId, 'current-version')
  assert.deepEqual(calls[0].args, ['wrangler', 'deployments', 'status', '--name', 'zhuiju-web', '--json'])
  assert.equal(calls[0].cwd.replaceAll('\\', '/'), '/repo/cloud/web')
})

test('zhuiju-web deploy entrypoint uses the guard and does not call Wrangler directly', async () => {
  const script = await readFile(new URL('../cloud/web/deploy.sh', import.meta.url), 'utf8')
  assert.match(script, /deploy-web-guard\.mjs/)
  assert.doesNotMatch(script, /wrangler\s+deploy/)
})

test('web deploy guard refuses rollback capture without a 100% version', () => {
  const result = readRollbackVersion({
    cwd: '/repo', npx: 'npx',
    execFn: () => ({ status: 0, stdout: JSON.stringify({ versions: [{ version_id: 'partial-version', percentage: 50 }] }), stderr: '' }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /100% 版本/)
})
