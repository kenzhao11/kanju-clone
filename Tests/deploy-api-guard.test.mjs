import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateGuard, buildMessage, deployWithGuard } from '../scripts/deploy-api-guard.mjs'

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12'
const MAIN = '1111111111111111111111111111111111111111'
const OTHER = '2222222222222222222222222222222222222222'

function fakeGit({ dirty = '', branch = 'main', head = HEAD, originMain = MAIN, ancestor = true, pushed = true, fetchOk = true } = {}) {
  const calls = []
  const git = (args, cwd) => {
    calls.push([args.join(' '), cwd])
    const key = args.join(' ')
    if (key === 'status --porcelain') return { status: 0, stdout: dirty, stderr: '' }
    if (key === 'symbolic-ref --short -q HEAD') return { status: branch ? 0 : 1, stdout: branch + '\n', stderr: '' }
    if (key === 'fetch origin main --quiet') return { status: fetchOk ? 0 : 1, stdout: '', stderr: fetchOk ? '' : 'fetch failed' }
    if (key === 'rev-parse HEAD') return { status: 0, stdout: head + '\n', stderr: '' }
    if (key === 'rev-parse origin/main') return { status: 0, stdout: originMain + '\n', stderr: '' }
    if (key === 'merge-base --is-ancestor origin/main HEAD') return { status: ancestor ? 0 : 1, stdout: '', stderr: '' }
    if (key === 'ls-remote --heads origin') return { status: 0, stdout: pushed ? `${HEAD}\trefs/heads/main\n` : `${OTHER}\trefs/heads/other\n`, stderr: '' }
    throw new Error('unexpected git args: ' + key)
  }
  return { git, calls }
}

test('deploy guard accepts a clean main worktree at origin/main', () => {
  const { git } = fakeGit()
  const r = evaluateGuard({ cwd: '/repo', git })
  assert.equal(r.ok, true)
  assert.deepEqual(r.errors, [])
  assert.equal(r.head, HEAD)
})

test('deploy guard rejects a dirty worktree', () => {
  const { git } = fakeGit({ dirty: ' M worker/api/src/index.js\n' })
  const r = evaluateGuard({ cwd: '/repo', git })
  assert.equal(r.ok, false)
  assert.match(r.errors.join('\n'), /工作区不干净/)
})

test('deploy guard rejects direct deploy from fix/* and deploy/* branches', () => {
  for (const branch of ['fix/progress-auth', 'deploy/maccms-prod-20261219']) {
    const { git } = fakeGit({ branch })
    const r = evaluateGuard({ cwd: '/repo', git })
    assert.equal(r.ok, false)
    assert.match(r.errors.join('\n'), /禁止从/)
  }
})

test('deploy guard rejects HEAD that is not a descendant of origin/main', () => {
  const { git } = fakeGit({ ancestor: false, head: OTHER })
  const r = evaluateGuard({ cwd: '/repo', git })
  assert.equal(r.ok, false)
  assert.match(r.errors.join('\n'), /不是 origin\/main.*的后代/)
})

test('deploy guard requires a descendant commit to be pushed to origin', () => {
  const unpushed = fakeGit({ pushed: false })
  const r1 = evaluateGuard({ cwd: '/repo', git: unpushed.git })
  assert.equal(r1.ok, false)
  assert.match(r1.errors.join('\n'), /未推送/)
  const pushed = fakeGit({ pushed: true })
  const r2 = evaluateGuard({ cwd: '/repo', git: pushed.git })
  assert.equal(r2.ok, true)
})

test('deploy message always includes the commit id', () => {
  const msg = buildMessage(HEAD, 'restore TV routes')
  assert.match(msg, /abcdef1/)
  assert.match(msg, /restore TV routes/)
  assert.match(buildMessage(HEAD, ''), /abcdef1/)
})

function fakeExec({ deployStatus = 0, smokeStatus = 0, statusVersions = [{ version_id: 'prev-version-id', percentage: 100 }] } = {}) {
  const calls = []
  const exec = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, opts })
    const joined = args.join(' ')
    if (joined.includes('deployments status')) {
      return { status: 0, stdout: JSON.stringify({ versions: statusVersions }), stderr: '' }
    }
    if (args.includes('deploy')) return { status: deployStatus, stdout: 'deployed', stderr: deployStatus ? 'deploy failed' : '' }
    if (args[0] && args[0].endsWith('smoke-prod.py')) return { status: smokeStatus, stdout: smokeStatus ? 'FAIL: tv_lines' : 'SUMMARY 19 checks; failures: 0', stderr: '' }
    return { status: 0, stdout: '', stderr: '' }
  }
  return { exec, calls }
}

test('deploy guard writes commit into wrangler message and runs smoke after deploy', () => {
  const { git } = fakeGit()
  const { exec, calls } = fakeExec()
  const r = deployWithGuard({ cwd: '/repo', note: 'restore TV routes', git, exec, smokeScript: '/repo/evidence/restore-tv-prod-20261221/smoke-prod.py', npx: 'npx', python: 'python' })
  assert.equal(r.ok, true)
  const deployCall = calls.find((c) => c.args.includes('deploy'))
  assert.ok(deployCall)
  const messageIdx = deployCall.args.indexOf('--message')
  assert.ok(messageIdx >= 0)
  assert.match(deployCall.args[messageIdx + 1], /abcdef1/)
  const smokeCall = calls.find((c) => c.args[0] && c.args[0].endsWith('smoke-prod.py'))
  assert.ok(smokeCall)
  assert.ok(smokeCall.opts.env.SMOKE_OUT)
  assert.equal(r.prevVersion, 'prev-version-id')
})

test('deploy guard refuses to deploy when no 100% version exists for rollback', () => {
  const { git } = fakeGit()
  const { exec, calls } = fakeExec({
    statusVersions: [
      { version_id: 'wrong-first-version', percentage: 50 },
      { version_id: 'other-version', percentage: 50 },
    ],
  })
  const r = deployWithGuard({ cwd: '/repo', git, exec, smokeScript: '/repo/evidence/restore-tv-prod-20261221/smoke-prod.py', npx: 'npx', python: 'python' })
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'status')
  assert.match(r.errors.join('\n'), /100% 版本/)
  assert.equal(r.prevVersion, undefined)
  assert.equal(r.message, undefined)
  assert.equal(calls.some((c) => c.args.includes('deploy')), false)
  assert.equal(calls.some((c) => c.args[0] && c.args[0].endsWith('smoke-prod.py')), false)
})

test('deploy guard skips smoke when deploy fails', () => {
  const { git } = fakeGit()
  const { exec, calls } = fakeExec({ deployStatus: 1 })
  const r = deployWithGuard({ cwd: '/repo', git, exec, smokeScript: '/repo/evidence/restore-tv-prod-20261221/smoke-prod.py', npx: 'npx', python: 'python' })
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'deploy')
  assert.equal(calls.some((c) => c.args[0] && c.args[0].endsWith('smoke-prod.py')), false)
})

test('smoke failure prints the rollback command with the previous version', () => {
  const { git } = fakeGit()
  const { exec } = fakeExec({ smokeStatus: 1 })
  const r = deployWithGuard({ cwd: '/repo', git, exec, smokeScript: '/repo/evidence/restore-tv-prod-20261221/smoke-prod.py', npx: 'npx', python: 'python' })
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'smoke')
  assert.match(r.rollbackCommand, /cd worker\/api && npx wrangler rollback prev-version-id/)
})
