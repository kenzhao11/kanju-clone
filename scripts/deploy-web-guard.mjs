#!/usr/bin/env node
// Deployment guard for the zhuiju-web Worker only. Requires a clean main at origin/main.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

const DEFAULT_NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx'

function quoteWin(arg) {
  if (/[\r\n"]/.test(arg)) throw new Error('wire argument contains unsupported characters')
  return /^[A-Za-z0-9_./:=+-]+$/.test(arg) ? arg : `"${arg}"`
}

function exec(cmd, args, cwd, env = process.env) {
  let result
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)) {
    result = spawnSync([cmd, ...args].map(quoteWin).join(' '), { cwd, env, encoding: 'utf8', shell: true })
  } else {
    result = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' })
  }
  return { status: result.status ?? 1, stdout: result.stdout || '', stderr: result.stderr || (result.error?.message || '') }
}

export function evaluateGuard({ cwd, git, configText, configPath = 'cloud/web/wrangler.toml' }) {
  const errors = []
  const status = git(['status', '--porcelain'], cwd)
  if (status.status !== 0) errors.push('无法读取 git 工作区状态')
  else if (String(status.stdout || '').trim()) errors.push('工作区不干净：拒绝部署')

  const branch = git(['symbolic-ref', '--short', '-q', 'HEAD'], cwd)
  const branchName = branch.status === 0 ? String(branch.stdout || '').trim() : ''
  if (branchName !== 'main') errors.push(`必须从 main 分支部署，当前为 ${branchName || 'detached HEAD'}`)

  const fetch = git(['fetch', 'origin', 'main', '--quiet'], cwd)
  if (fetch.status !== 0) errors.push('git fetch origin main 失败，拒绝部署')
  const head = String(git(['rev-parse', 'HEAD'], cwd).stdout || '').trim()
  const originMain = String(git(['rev-parse', 'origin/main'], cwd).stdout || '').trim()
  if (!head || !originMain || head !== originMain) errors.push('HEAD 必须等于 origin/main')

  const match = String(configText || '').match(/^\s*name\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/m)
  const workerName = match?.[1] || ''
  if (workerName !== 'zhuiju-web') errors.push(`部署目标必须是 zhuiju-web（${configPath} 当前为 ${workerName || '未定义'}）`)
  return { ok: errors.length === 0, errors, head, originMain, branch: branchName, workerName }
}

export function readRollbackVersion({ cwd, execFn = exec, npx = DEFAULT_NPX } = {}) {
  const result = execFn(npx, ['wrangler', 'deployments', 'status', '--name', 'zhuiju-web', '--json'], path.join(cwd, 'cloud/web'))
  if (result.status !== 0) return { ok: false, error: (result.stderr || result.stdout || '').trim() }
  try {
    const versions = JSON.parse(result.stdout).versions || []
    const current = versions.find((version) => Number(version.percentage) === 100)
    if (!current?.version_id) return { ok: false, error: '未找到 zhuiju-web 100% 版本' }
    return { ok: true, versionId: current.version_id }
  } catch {
    return { ok: false, error: '无法解析 zhuiju-web deployments status JSON' }
  }
}

export function runGuard({ cwd, git, readFile = (file) => fs.readFileSync(file, 'utf8'), configPath = 'cloud/web/wrangler.toml' } = {}) {
  let configText = ''
  try {
    configText = readFile(path.join(cwd, configPath))
  } catch (error) {
    return { ok: false, errors: [`无法读取部署配置 ${configPath}: ${String(error.message || error)}`] }
  }
  return evaluateGuard({ cwd, git, configPath, configText })
}

function main() {
  const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const guard = runGuard({ cwd, git: (args) => {
    const result = exec('git', args, cwd)
    return result
  } })
  if (!guard.ok) {
    console.error('[deploy-web-guard] 拒绝部署：')
    for (const error of guard.errors) console.error(` - ${error}`)
    process.exit(1)
  }
  if (!process.env.ZHUJU_COOKIE) {
    console.error('[deploy-web-guard] 缺少 ZHUJU_COOKIE；部署前拒绝继续，以免无法验证登录态首页和播放页。')
    process.exit(1)
  }
  const baseline = path.join(os.tmpdir(), `zhuiju-web-smoke-${Date.now()}.json`)
  const smokeScript = path.join(cwd, 'cloud/web/smoke.py')
  const python = process.env.PYTHON_BIN || 'python'
  const preSmoke = exec(python, [smokeScript], path.join(cwd, 'cloud/web'), { ...process.env, SMOKE_PHASE: 'pre', SMOKE_BASELINE: baseline })
  if (preSmoke.status !== 0) {
    console.error('[deploy-web-guard] 部署前烟测失败，拒绝部署。')
    process.exit(preSmoke.status || 1)
  }
  const build = exec(DEFAULT_NPX, ['vite', 'build'], cwd)
  if (build.status !== 0) {
    console.error('[deploy-web-guard] zhuiju-web 构建失败：', (build.stderr || build.stdout || '').trim())
    process.exit(build.status || 1)
  }
  const rollback = readRollbackVersion({ cwd })
  if (!rollback.ok) {
    console.error('[deploy-web-guard] 无法记录回滚点，拒绝部署：', rollback.error)
    process.exit(1)
  }
  const rollbackRecord = path.join(os.tmpdir(), `zhuiju-web-rollback-${Date.now()}.json`)
  fs.writeFileSync(rollbackRecord, JSON.stringify({ worker: 'zhuiju-web', versionId: rollback.versionId, commit: guard.head }, null, 2), { encoding: 'utf8', mode: 0o600 })
  console.log(`[deploy-web-guard] 部署前 100% 回滚点：${rollback.versionId}`)
  console.log(`[deploy-web-guard] 回滚点记录：${rollbackRecord}`)
  const message = `deploy zhuiju-web @ ${guard.head.slice(0, 7)} — guarded release`
  const deploy = exec(DEFAULT_NPX, ['wrangler', 'deploy', '--message', message], path.join(cwd, 'cloud/web'))
  if (deploy.status !== 0) {
    console.error('[deploy-web-guard] wrangler deploy 失败：', (deploy.stderr || deploy.stdout || '').trim())
    console.error(`[deploy-web-guard] 回滚命令：cd cloud/web && npx wrangler rollback ${rollback.versionId}`)
    process.exit(deploy.status || 1)
  }
  const postSmoke = exec(python, [smokeScript], path.join(cwd, 'cloud/web'), { ...process.env, SMOKE_PHASE: 'post', SMOKE_BASELINE: baseline })
  if (postSmoke.status !== 0) {
    console.error('[deploy-web-guard] 部署后烟测失败，立即回滚。')
    const rollbackResult = exec(DEFAULT_NPX, ['wrangler', 'rollback', rollback.versionId], path.join(cwd, 'cloud/web'))
    if (rollbackResult.status !== 0) console.error('[deploy-web-guard] 自动回滚失败；需人工立即回滚至记录的回滚点。')
    else console.error('[deploy-web-guard] 已回滚至部署前 100% 版本。')
    process.exit(1)
  }
  console.log('[deploy-web-guard] zhuiju-web 部署与线上烟测通过。')
  process.exit(0)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
