# TV MacCMS 正式部署、重建包与设备状态（2026-12-19 17:15 +0800）

本记录更新并取代 `acceptance-preflight-20261219.md` 中“未部署”的状态；设备验收仍未完成。

## 代码与分支

- 仓库：`C:\Users\kenzh\Documents\worktrees\kanju-tv-redesign`
- 分支：`feat/tv-redesign-jetstream`
- HEAD：`072f65b`（含 PC 修复提交 `a03cabc`；其后仅预检/状态文档）。未合并 `main`，未发正式包。

## 正式环境（Cloudflare Worker，不是阿里云）

- 正式 `kanju-api`：`4ecaa810-6739-430b-b275-e300eda6166f`（部署内容 `6e73abc`：main `9c4e11d` + 保留 CN relay 预算修复 `5929cae`/`52b0ad9` + 统一鉴权拒绝 401，审核开发二通过）。
- 正式 `zhuiju-web`：`b5c54104-31da-455f-9087-af1cf776ac7b`（同提交）。
- 本次鉴权修正部署前回滚点：`kanju-api` `262921f4-73f5-498c-b9b4-df578f39c6de`；`zhuiju-web` `e883eb18-c909-4e3b-821c-71b364553f1e`。首次上线前版本分别为 `71ff1275-e62e-407c-8b5d-fa9471ad8112`、`ca2b5e33-a079-4cd9-b980-63d6c6074ce8`。
- D1 未改表、无迁移、未改动数据；`TVBOX_KEY` 已配置在两个 Worker，明文只存桌面文件，不进仓库。
- 数据入口：`https://zhuiju.dpdns.org/tv/<密钥>/`；`/tv/<密钥>/api.php/provide/vod`、`/tv/<密钥>/play/...`、`/tv/<密钥>/tvbox.json`。

## 生产烟测与网站回归

- 服务端 13 项烟测全过：list/detail/wd 搜索/tvbox.json 正常，play 302，错/短密钥全部 401；响应头 `server: cloudflare` + `cf-ray`，与部署版本相符。证据见部署 worktree `evidence/prod-20261219/`。
- 带站点 Cookie 的浏览器回归：首页、搜索《折月亮》、详情、真实播放成功；同源手机接口 `/api/health`、`/api/list`、`/api/play` 均 200。
- 未改 `/api/*` 手机版契约；Cloudflare Worker 版本为上述新 ID。浏览器不能代替 Android WebView 验收。

## 新 TV 调试包（旧 0.1.4 作废）

- 路径：`C:\Users\kenzh\.openmausbot\task-workspaces\abd6e1bd-2804-4a07-85c7-a442c6580055\8e0b3b6f-0a2b-42b6-bec8-4df1ad961d41\ApuVideo-TV-0.1.4-code5-maccms-a03cabc-debug.apk`
- SHA-256：`0193a0d742a99267ff8f44b83bcb09814e2d3b22ac7df79f607d74a9a123bf57`
- 大小：13,038,637 bytes；构建自 HEAD `072f65b`（代码含 `a03cabc` 最终修复），Gradle `:app:assembleTvDebug` BUILD SUCCESSFUL（JDK 17，约 2m46s）；构建日志：`C:\Users\kenzh\.openmausbot\task-workspaces\abd6e1bd-2804-4a07-85c7-a442c6580055\8e0b3b6f-0a2b-42b6-bec8-4df1ad961d41\evidence-tv-rebuild-20261219.log`。
- `aapt2 dump badging` 实测：包名 `org.dpdns.zhuiju.tv`，versionName `0.1.4`，versionCode `5`，应用标签 `阿噗影视 TV`，launcher `org.dpdns.zhuiju.TvComposeActivity`，图标资源 `res/drawable/ic_zhuiju.xml`。APK 含 `/tv/<key>/` 默认地址与独立密钥输入（`TvDataLayer`）。

## 设备验收阻塞

- 多次 `phone_status` 返回 `devices=[]`；`adb devices -l`（本机两个可用 SDK 的 adb）均无设备；没有模拟器进程或 555x 端口。Pinky 进程在，但未暴露在线模拟器。
- 未安装新 APK，未执行模拟器逐项验收（首页海报墙、分类、拼音首字母搜索、详情、切线路、选集、播放、倍速 2.5x/3x 切换与记忆、续播进度）。
- 截图路径：无（未取得设备）。待模拟器出现在 `adb devices`/Pinky 后静音完成全部步骤并保存截图，再评估完整验收。
