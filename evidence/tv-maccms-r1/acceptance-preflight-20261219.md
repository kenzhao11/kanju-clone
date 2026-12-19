# TV 苹果CMS 正式部署 / 设备验收预检（未完成）

日期：2026-12-19，Asia/Shanghai。
仓库：`C:\Users\kenzh\Documents\worktrees\kanju-tv-redesign`
分支：`feat/tv-redesign-jetstream`
代码 HEAD：`a03cabc`（预检时工作树干净）。
指定后端基线：`9c4e11dc1fa0bfc43d51ea69b891b02aa65639d7`（本地 origin/main；本轮未 fetch，不代表最新远端）。

## 1. 正式部署前检查

- git show 确认 9c4e11d 为 MacCMS 合并提交；实现位于 `worker/api/` 和 `cloud/web/`，使用 D1 查询和 Worker service binding。
- `server/api.mjs` 是旧本地 SQLite API；未找到 MacCMS 路由，不能直接作为当前正式后端部署。
- 仓库中未找到阿里云 MacCMS 服务的部署清单、服务器管理入口、数据位置或启动/回滚命令。不能据此声称阿里云服务器不存在，只能确定当前没有足够的部署资料。
- 历史资料中的阿里云 kenzhao-relay 是深圳函数计算的解析中转，并非这次待部署的片库后端；不能擅自覆盖。
- 内置浏览器实际请求 `https://zhuiju.dpdns.org/api.php/provide/vod?ac=list`：HTTP 404。
- 内置浏览器实际请求 `https://zhuiju.dpdns.org/tvbox.json`：HTTP 404。
- 当前源码实现的是 `/tv/<key>/api.php/provide/vod` 和 `/tv/<key>/tvbox.json`，与本次要求的根路径入口不同。本轮没有移除鉴权、暴露密钥或更改路由。

生产操作：未登录阿里云、未备份远端、未修改服务/数据/DNS、未部署。
备份路径：尚无（未取得目标服务及数据目录，不能编造）。
回滚方法：尚不能给出可执行版本；需先核实目标服务、数据备份及入口切换方式，禁止在无备份/回滚方案时切生产。
部署证据：无；两条 404 只证明指定公开路径当前不可用，不证明响应源属于阿里云或 Cloudflare。
网站/手机版登录态回归：未进行；没有部署后成功证据。

## 2. Pinky 设备检查

正式设备入口返回：`{"available":true,"devices":[]}`。
未使用 raw adb、其他连接或模拟器替代路径；未唤醒、安装、启动、播放或修改任何设备。
截图路径：无新增（没有可访问的设备）。
须先使目标模拟器出现在 Pinky 可访问列表，再进行安装及静音验收。

## 3. APK 一致性

指定文件：
`C:\Users\kenzh\.openmausbot\task-workspaces\abd6e1bd-2804-4a07-85c7-a442c6580055\8e0b3b6f-0a2b-42b6-bec8-4df1ad961d41\ApuVideo-TV-0.1.4-code5-maccms-debug.apk`

实际 SHA256：`a4f006dd3de0d87986baaaac2c3b6e12175bcef1bbd40043809a8770347f9e0a`，与指定值一致。
文件时间 14:33，早于最终修复提交 a03cabc（15:31:58）；不能用此包声称验证了最终修复。

现有另一构建：`android/app/build/outputs/apk/tv/debug/app-tv-debug.apk`，时间 15:20，SHA256 `cb5ca03362a8b9652c1245941f3c1e5e2428fce583f2d31279cfe5caf58f3131`；同样不能仅凭时间或已有日志证明包含最终修复。本轮不替换用户指定 APK，也未新构建或发布。

## 4. 后续所需条件

1. 阿里云目标的服务器/函数名、管理入口、现有服务和数据位置及已授权登录方式；凭据只通过安全保存方式提供。
2. 明确独立运行当前 Worker/D1 后端的适配和数据迁移方式；不得把部署中转或 Cloudflare 再部署当成完成。
3. Pinky 可访问的目标模拟器连接。
4. 设备验收时区分指定旧 APK 与最终修复构建；任何新增测试包仍不等于正式发包。

未合 main、未推正式包；本记录只是阻塞证据，不是验收通过。iOS 项目生成失败与 TV 验收无关；不因此忽略此前已知的两项 Node 回归失败。
