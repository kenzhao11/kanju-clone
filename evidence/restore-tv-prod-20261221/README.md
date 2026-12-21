# 阶段 0：恢复线上 TV 接口（fix/restore-tv-prod，2026-12-21）

## 部署审计
- 对照表：`deployments-20261219-20261221.md`（12-19 至今 kanju-api 11 次部署；缺失的 relay 预算修复、错密钥 401、`/tv/<key>/lines` 已合入；12-19 22:30 的 TV 0.1.7 `6591355` 与 12-20 00:33 的 TV 0.1.9 `e53a7b9` 均已在 origin/main）。

## 代码与测试
- 分支 `fix/restore-tv-prod`：红测 `426eb2d`，修复 `cf3dbb7`，随后清理冒烟脚本 `0d6f757`。
- 合入缺失提交：`1a848b8`、`42acfec`、`d2c369f`、`fa5f622`、`ada2c97`、`28c80b9`。
- 门禁：`maccms-api` 18/18、`maccms-web-gate`、`web-play-fast`、`progress-auth` 全绿；Node 全量 `Tests/*.test.mjs` 242/242 通过（日志见本目录 `*-green.log`、`node-full-win.log`）。
- 独立审核：审核开发二对 `0d6f757` 复审通过（无问题清单）。

## 正式部署（Ken 已批准，审核通过后直接上线）
- 部署前 100% 回滚点：`kanju-api` `97e8a303-989e-4d3c-97d5-b3f5c6119dc9`。
- 新 100% 版本：`kanju-api` `c9375272-280c-477f-a535-59d0bf5ea6bc`（2026-12-21 19:34:41 +08，message 含 `0d6f757`）。
- `zhuiju-web` 无改动，未部署。
- 回滚命令：`cd worker/api && npx wrangler rollback 97e8a303-989e-4d3c-97d5-b3f5c6119dc9`。

## 线上复验（脱敏，2026-12-21 19:58 +08）
- `prod-smoke-20261221.json` + `smoke-final.log`：zhuiju.dpdns.org 上 19 项全过、0 失败——首页 200；tvbox.json 200；`ac=list`/`detail`/`wd` 搜索 200；`/lines` 200 且 31 个 options 非空、全部带 lineKey 与 playUrl；`/play` 302 到 https；错密钥与短密钥（list/detail/search/tvbox/play/lines）全部 401；未登录 `/api/progress` GET/POST 仍 401（站点登录门）。
- `prod-api-smoke-20261221.json`：在正式 `kanju-api` Worker 端点（`kanju-api.kenzhao123.workers.dev`，同一 `c9375272` 部署）11 项全过、0 失败——`/api/health`、`/api/list`、`/api/play` 200；匿名 `/api/progress` GET/POST/PUT 均 401 `{"error":"请先登录"}`；一次性测试账号注册/登录态 `/api/user/progress` PUT/GET/DELETE 均 200 且读回一致，logout 200；测试账号、会话与进度已清理。
- 边界：`zhuiju.dpdns.org` 的 `/api/*` 位于站点访问密码门后，本次未持有站点 cookie，因此 `/api/health`、`/api/list`、`/api/play`、`/api/user/progress` 读写验证在正式 kanju-api Worker 端点上完成；站点首页与 `/tv/*` 在 `zhuiju.dpdns.org` 验证。D1 无表结构变更，仅一次性测试账号数据已删除。
