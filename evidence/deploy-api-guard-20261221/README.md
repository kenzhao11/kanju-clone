# 阶段 1：部署门禁脚本（feat/deploy-api-guard，2026-12-21）

- 脚本：`scripts/deploy-api-guard.mjs`（提交 `2f9237b`，门禁提示修正 `c4f50ad`）。
- 门禁检查：工作区干净；HEAD 等于 `origin/main`，或为 `origin/main` 的后代且已推送到 origin；拒绝 `deploy/*` / `fix/*` 分支；先 `git fetch origin main` 再判断。
- 部署：自动生成包含 commit 号的 message（`deploy kanju-api @ <short-sha> — <note>`），部署前记录当前 100% 版本作为回滚点。
- 部署后自动运行 `evidence/restore-tv-prod-20261221/smoke-prod.py`（`SMOKE_OUT` 指向临时证据文件，不覆盖仓库内已登记证据）；烟测失败时打印 `cd worker/api && npx wrangler rollback <部署前版本ID>` 并返回非零。
- `--check` 只做检查不部署。

## 验证
- 红测：脚本不存在时 `Tests/deploy-api-guard.test.mjs` 失败（`guard-red.log`）。
- 绿测：`Tests/deploy-api-guard.test.mjs` 9/9 通过（`guard-green.log`）；Node 全量 `Tests/*.test.mjs` 251/251 通过（`node-full-win.log`）。
- CLI 拒绝脏工作区（`cli-dirty-check.log`，退出码 1）；提交后在干净的已推送提交上 `--check` 通过（`cli-clean-check.log`，退出码 0）。
- 说明：`docker/*`、`deploy/*`、`fix/*` 被拒绝；README 已写明后端只从 main 部署，禁止从 `deploy/*` 或 `fix/*` 分支直接部署。
