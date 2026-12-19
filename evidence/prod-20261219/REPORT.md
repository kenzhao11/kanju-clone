# 阿噗影视 TV MacCMS 正式部署与服务端回归（2026-12-19）

## 仓库与提交

- 部署 worktree：`C:\Users\kenzh\.openmausbot\task-workspaces\abd6e1bd-2804-4a07-85c7-a442c6580055\deploy-maccms-prod-20261219`
- 分支：`deploy/maccms-prod-20261219`（未合并 `main`）
- 代码提交：`6e73abc`（`fix(tv): reject invalid TVBox keys consistently`，审核开发二通过：定向测试 15/15）
- 内含：`main 9c4e11d` 的 MacCMS 接口 + `5929cae`/`52b0ad9` 的 CN relay 快路径预算修复 + `6e73abc` 鉴权拒绝修正；未覆盖线上已有的中转修复。
- 生产操作入口：Cloudflare Worker `kanju-api` + D1 `kanju-db`；`zhuiju-web`（zhuiju.dpdns.org 站点与 `/tv/` 门）；阿里云中转函数未触碰。`server/` 未使用。

## 版本与回滚点

| Worker | 部署前回滚点（今日首次上线后、鉴权修正前） | 当前 100% 版本（wrangler deployments status 实测） | 首次上线前正式回滚点 |
| --- | --- | --- | --- |
| `kanju-api` | `262921f4-73f5-498c-b9b4-df578f39c6de` | `4ecaa810-6739-430b-b275-e300eda6166f`（09:02:54Z，deploy 6e73abc auth rejection (reviewed)） | `71ff1275-e62e-407c-8b5d-fa9471ad8112` |
| `zhuiju-web` | `e883eb18-c909-4e3b-821c-71b364553f1e` | `b5c54104-31da-455f-9087-af1cf776ac7b`（09:03:21Z，deploy 6e73abc auth rejection (reviewed)） | `ca2b5e33-a079-4cd9-b980-63d6c6074ce8` |

- 回滚本次鉴权修正：分别在 `worker/api/`、`cloud/web/` 运行 `npx wrangler rollback 262921f4-73f5-498c-b9b4-df578f39c6de` 和 `npx wrangler rollback e883eb18-c909-4e3b-821c-71b364553f1e`；若要撤回今天全部 MacCMS 上线，使用首次上线前版本 ID。回滚后以 `wrangler deployments status` 核对 100% 版本。
- D1：本次无迁移、无表结构变更，未改动 D1 数据；按 Ken 更正口径无需 export 备份。
- 密钥：`TVBOX_KEY` 已在 `kanju-api` 与 `zhuiju-web` secret 列表中（仅核对名称），明文只在 Ken 指定的桌面文件 `C:\Users\kenzh\Desktop\阿噗影视TV密钥.txt`，未写入代码、提交、日志、报告或聊天。

## 正式烟测（13 项，全过）

证据：`evidence/prod-20261219/prod-smoke-20261219.json`（已检查不含密钥）。时间 2026-12-19 17:04:57 +0800。全部响应头含 `server: cloudflare` 与 `cf-ray`，对应上述 Worker 100% 部署版本。

- `/tv/<key>/api.php/provide/vod?ac=list` → 200 `code=1`，60 条，库总数 5750，示例片名《现在就出发 第4季》《云初令》《新聊斋》。
- `ac=detail&ids=<首部>` → 200 `code=1`，返回同一 `vod_id` 与片名，11 条线路，第一线路 134 集。
- `wd=现在就出发 第4季` 搜索 → 200 `code=1`，2 条命中。
- `/tv/<key>/tvbox.json` → 200，`sites` 1 个，名称「阿噗影视」，api 指向正式 `/tv/<key>/api.php/provide/vod`。
- `/tv/<key>/play/...` → **302**，`Location` 为 https 上游（host `v3-xg-p.ixigua.com`）。
- 错密钥（list/detail/search/tvbox/play）与短密钥 → 全部 **401** `{"error":"unauthorized"}`，不回显密钥。

## 网站与手机版接口回归（带站点 Cookie 的浏览器）

证据：`evidence/prod-20261219/prod-website-regression-20261219.json`。

- 首页「阿噗影视」加载成功，内容可见；搜索「折月亮」命中 2026 国产剧《折月亮》；进入详情页 `player/?id=...&v=live`，显示 20 集与线路 `1080P-官方R`。
- 播放器 `<video>`：`readyState=4`、`paused=false`、`currentTime≈3.64s`、`duration≈2727.16s`、`videoWidth=1920`、`error=null`，媒体 host `lf9-csp-sign.bytetos.com`。曾观察到实际起播。
- 同源手机版接口：`/api/health` 200 `ok=true`；`/api/list?cat=tv&page=1&limit=3` 200 返回 3 条（首条《云初令》）；`/api/play?show=<折月亮>&ep=1` 200，返回 https 直链（provider `bytevod-lv3`，line `1080P-官方S`）。未改 `/api/*` 契约。
- 浏览器播放验证首次状态探测时尚未先设静音，随后立即静音并关闭浏览器页面；Android/模拟器验收仍需全程静音并单独进行。
- 浏览器移动视口/桌面网页不等同 Android WebView 真机验收；本轮没有 Android 设备可用，不能声称已做手机 WebView 回归。

## 设备验收状态（阻塞）

- Pinky `phone_status` 多次返回 `{"available":true,"devices":[]}`。
- `adb devices -l` 实测为空（`C:\Users\kenzh\Documents\Codex\2026-11-13\https-kenzhao11-github-io-kanju-clone\android-sdk\platform-tools\adb.exe` 与 `D:\Tools\apu-android\sdk\platform-tools\adb.exe` 均无设备），本机只监听 adb 5037，无模拟器进程/555x 监听。
- 因此新 APK 尚未安装，未在模拟器验证首页海报墙、分类、搜索（含拼音首字母）、详情、切线路、选集、播放、倍速 2.5x/3x 切换与记忆、续播进度，**截图路径为空**。设备连通后按此前验收项补齐并保存截图；未用旧 APK 或 PC 检查冒充。
