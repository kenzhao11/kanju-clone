#!/usr/bin/env node
// Deploy guard for kanju-api.
// Checks: clean worktree, HEAD == origin/main (or pushed descendant), not fix/* or deploy/* branch.
// Always puts the commit id in the wrangler deploy message, then runs the online smoke test.
// On smoke failure prints the exact rollback command for the pre-deploy 100% version.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'

const DEFAULT_NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx'

function quoteWin(arg) {
  if (/[\r\n"]/.test(arg)) throw new Error('wire argument contains unsupported characters')
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) return arg
  return `"${arg}"`
}

export function defaultExec(cmd, args, { cwd, env = process.env } = {}) {
  let result
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)) {
    const line = [cmd, ...args].map(quoteWin).join(' ')
    result = spawnSync(line, { cwd, env, encoding: 'utf8', shell: true })
  } else {
    result = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' })
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout || '',
    stderr: result.stderr || (result.error ? String(result.error.message || result.error) : ''),
  }
}

export function runGit(args, cwd) {
  return defaultExec('git', args, { cwd })
}

function shortSha(sha) {
  return String(sha || '').slice(0, 7)
}

// Returns { ok, errors, head, shortHead, originMain, branch } without mutating anything.
export function evaluateGuard({ cwd, git = runGit }) {
  const errors = []
  const status = git(['status', '--porcelain'], cwd)
  if (status.status !== 0) {
    errors.push('无法读取 git 工作区状态: ' + (status.stderr || '').trim())
  } else if (String(status.stdout || '').trim()) {
    errors.push('工作区不干净：请先提交或清理所有改动后再部署')
  }

  const branchRes = git(['symbolic-ref', '--short', '-q', 'HEAD'], cwd)
  const branch = branchRes.status === 0 ? String(branchRes.stdout || '').trim() : ''
  if (/^(deploy|fix)\//.test(branch)) {
    errors.push(`禁止从 ${branch} 分支直接部署；请合并到 main 并从 main 部署`)
  }

  const fetch = git(['fetch', 'origin', 'main', '--quiet'], cwd)
  if (fetch.status !== 0) {
    errors.push('git fetch origin main 失败，无法确认 origin/main')
  }

  const head = String(git(['rev-parse', 'HEAD'], cwd).stdout || '').trim()
  const originMain = String(git(['rev-parse', 'origin/main'], cwd).stdout || '').trim()
  if (!head || !originMain) {
    errors.push('无法解析 HEAD 或 origin/main')
  } else {
    const ancestor = git(['merge-base', '--is-ancestor', 'origin/main', 'HEAD'], cwd)
    if (ancestor.status !== 0) {
      errors.push(`HEAD (${shortSha(head)}) 不是 origin/main (${shortSha(originMain)}) 的后代`)
    } else if (head !== originMain) {
      const remote = git(['ls-remote', '--heads', 'origin'], cwd)
      const pushed = remote.status === 0 && String(remote.stdout || '')
        .split(/\r?\n/)
        .some((line) => line.trim().split(/\s+/)[0] === head)
      if (!pushed) {
        errors.push(`HEAD (${shortSha(head)}) 是 origin/main 的后代但未推送到 origin 远端分支`)
      }
    }
  }

  return { ok: errors.length === 0, errors, head, shortHead: shortSha(head), originMain, branch }
}

export function buildMessage(commit, note = '') {
  const cleanNote = String(note || '').trim()
  if (/[\r\n"]/.test(cleanNote)) throw new Error('note 不能包含换行或双引号')
  return `deploy kanju-api @ ${shortSha(commit)}${cleanNote ? ' — ' + cleanNote : ''}`
}

function readCurrentVersion(cwd, exec, npx) {
  const r = exec(npx, ['wrangler', 'deployments', 'status', '--name', 'kanju-api', '--json'], {
    cwd: path.join(cwd, 'worker/api'),
  })
  if (r.status !== 0) return { ok: false, error: (r.stderr || r.stdout || '').trim() }
  try {
    const data = JSON.parse(r.stdout)
    const versions = Array.isArray(data.versions) ? data.versions : []
    const current = versions.find((v) => Number(v.percentage) === 100) || versions[0]
    if (!current || !current.version_id) return { ok: false, error: '未找到 100% 版本' }
    return { ok: true, versionId: current.version_id }
  } catch {
    return { ok: false, error: '无法解析 wrangler deployments status JSON' }
  }
}

export function deployWithGuard({
  cwd,
  note = '',
  git = runGit,
  exec = defaultExec,
  smokeScript = path.join(cwd, 'evidence/restore-tv-prod-20261221/smoke-prod.py'),
  npx = DEFAULT_NPX,
  python = process.env.PYTHON_BIN || 'python',
  env = process.env,
} = {}) {
  const guard = evaluateGuard({ cwd, git })
  if (!guard.ok) return { ok: false, stage: 'guard', errors: guard.errors, guard }

  let message
  try {
    message = buildMessage(guard.head, note)
  } catch (e) {
    return { ok: false, stage: 'guard', errors: [String(e.message || e)], guard }
  }

  const prev = readCurrentVersion(cwd, exec, npx)
  if (!prev.ok) {
    return { ok: false, stage: 'status', errors: ['无法记录部署前 100% 版本作为回滚点，已拒绝部署: ' + prev.error], guard }
  }

  const deploy = exec(npx, ['wrangler', 'deploy', '--message', message], {
    cwd: path.join(cwd, 'worker/api'),
    env,
  })
  if (deploy.status !== 0) {
    return {
      ok: false, stage: 'deploy', message, prevVersion: prev.versionId, guard,
      errors: ['wrangler deploy 失败'], detail: (deploy.stderr || deploy.stdout || '').trim(),
    }
  }

  const smokeOut = env.SMOKE_OUT || path.join(os.tmpdir(), `kanju-api-smoke-${Date.now()}.json`)
  const smoke = exec(python, [smokeScript], {
    cwd,
    env: { ...env, SMOKE_OUT: smokeOut, PYTHONIOENCODING: 'utf-8' },
  })
  if (smoke.status !== 0) {
    return {
      ok: false, stage: 'smoke', message, prevVersion: prev.versionId, guard,
      smokeOutputPath: smokeOut,
      rollbackCommand: `cd worker/api && npx wrangler rollback ${prev.versionId}`,
      errors: ['部署后线上烟测失败'], detail: (smoke.stdout || smoke.stderr || '').trim(),
    }
  }

  return {
    ok: true, message, prevVersion: prev.versionId, guard,
    smokeOutputPath: smokeOut, detail: (smoke.stdout || '').trim(),
  }
}

function main() {
  const argv = process.argv.slice(2)
  let note = ''
  let checkOnly = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--check') checkOnly = true
    else if (a === '--note' || a === '--message') {
      note = argv[++i] || ''
      if (!note) { console.error('缺少 --note 的值'); process.exit(2) }
    } else if (a === '--help' || a === '-h') {
      console.log('用法: node scripts/deploy-api-guard.mjs [--note "说明"] [--check]')
      console.log('  --check  只检查门禁，不部署、不跑烟测')
      process.exit(0)
    } else {
      console.error('未知参数:', a)
      process.exit(2)
    }
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  if (checkOnly) {
    const guard = evaluateGuard({ cwd: repoRoot })
    if (!guard.ok) {
      console.error('[deploy-api-guard] 拒绝部署：')
      for (const e of guard.errors) console.error(' - ' + e)
      process.exit(1)
    }
    const relation = guard.head === guard.originMain
      ? `== origin/main ${shortSha(guard.originMain)}`
      : `是 origin/main ${shortSha(guard.originMain)} 的后代且已推送`
    console.log(`[deploy-api-guard] 门禁通过：HEAD ${guard.shortHead} (${guard.branch || 'detached'}) ${relation}`)
    process.exit(0)
  }

  console.log('[deploy-api-guard] 检查门禁并部署 kanju-api ...')
  const result = deployWithGuard({ cwd: repoRoot, note })
  if (!result.ok) {
    console.error('[deploy-api-guard] 失败阶段:', result.stage)
    for (const e of result.errors || []) console.error(' - ' + e)
    if (result.message) console.error('部署 message:', result.message)
    if (result.prevVersion) console.error('部署前回滚点:', result.prevVersion)
    if (result.rollbackCommand) {
      console.error('烟测失败，请立即回滚：')
      console.error('  ' + result.rollbackCommand)
    }
    if (result.detail) console.error(result.detail)
    process.exit(1)
  }
  console.log('[deploy-api-guard] 部署成功:', result.message)
  console.log('[deploy-api-guard] 部署前回滚点:', result.prevVersion)
  console.log('[deploy-api-guard] 线上烟测通过；证据:', result.smokeOutputPath)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
