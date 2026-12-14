# 0.1.21 build32 下载队列测量与修复说明（REG-039）

分支 `fix/ios-offline-remux`（基线 `fix/ios-play-tentative` a54478c，0.1.20 build31）。
只改 `ios/`（含出包工作流的版本号门槛）。

## 先行复现结论（代码核查，2026-12-14）

Hark 指认的三条全部在代码里成立，且与真机现象对得上：

1. **解析无并发上限、整批等齐才入队**：旧 `AppBootstrap.js startBatch`
   对选中集逐集 `resolveEpisodeUrl` 后 `Promise.all(jobs)` 等全部解析完才发一次
   `downloadBatch`。逐集点格子（0.1.16 起交互）也一样：每次点击单独起一次解析，
   快速连点 N 集就是 N 个 `/api/play` 同时在飞。冷启动一集 6–15 秒时，
   这会把后端打到 CPU 超限（1102）/上游额度（402），而界面在native入队前
   只显示乐观行「排队中」——用户以为在排队，其实在解析、且可能已被限流。
2. **链接点下即解析、开下时不换链**：`MediaDownloader.launch` 直接用入队时的 URL；
   同时只跑 2 集（maxConcurrent 不变），后面排队几十分钟的集拿到的是点下那刻的
   直链，过期后 401/403/404/410 直接失败，全程没有重新解析。在线播每次拿新链，所以能播。
3. **HLS 分片后台调度**：分片已在 0.1.19（REG-032）改成一次性全部投递后台会话、
   由系统按 httpMaximumConnectionsPerHost=4 排队（见 HLSDownloader.backgroundSession），
   「App 在后台被压慢」的推断不成立——分片任务归系统所有。**本版不改分片调度，不动 REG-032。**

### 本环境无法做的测量（如实标注）

- 按任务书要求「网站热门前 10 部 × 10 集」的真实接口测量：站点接口需要登录态
  （`/api/home-feed`、`/api/list` 未登录均 401），本机没有可用的站点登录凭据，
  也不应把用户凭据写进脚本。**未做真实站点批量实测**，数字留待 Ken 装包后在真机做；
  代码侧用 Node 夹具（fake fetch 的状态码/时序）复现了限流、重试耗尽、换链去重、
  后台延迟四条路径（见下「测试」）。
- 后台/前台各测一次：同上，留真机验收清单（见文末）。

## 归类结论

| 类别 | 结论 |
| --- | --- |
| 前端解析打爆后端（无上限并发 + 整批等齐） | **主因之一，已修**（见下 1、2） |
| 直链过期不换链 | **主因之二，已修**（见下 3） |
| HLS 分片后台被系统压慢 | 代码核查不成立（REG-032），本版不动 |
| 后端本身（CPU 超限 1102 / 上游 402） | 触发条件是客户端并发；后端在客户端限流后是否还超限需真实接口复测，**不在本版范围，只报告**：若限流 3 并发后仍大面积 1102/402，主因在后端额度/冷启动路径，应转后端任务。 |

## 修复

1. **解析并发最多 3，成功即入队**：`AppBootstrap.js` 新增 `runResolvesLimited`
   （同一时刻最多 3 个 `/api/play` 在飞，其余在网页内排队）；`startBatch` 改为
   每集解析成功就单独发 `downloadBatch` 入原生队列，不再 `Promise.all` 等整批。
   乐观行状态从 `queued` 改为 `resolving`，界面词：解析中 ≠ 排队中（原生入队后才是排队中）。
2. **/api/play 重试**：402/429/500/502/503 或网络错误退避重试最多 2 次（5 秒、15 秒，
   `window.__zhuijuResolveRetryDelaysMs` 可被夹具覆盖），耗尽才标失败（失败原因写进队列行，
   人话：如「第N集解析失败（503）」）。
3. **开下前换新链（只一次）**：
   - 原生入队时记录 `resolvedAt`（网页解析时刻）；`launch` 前若距解析 >10 分钟，
     不启动，先发 `needsRefresh` 事件请网页处理（记录标失败待替换，原因「下载链接已过期，正在重新获取」）。
   - 下载中拿到 401/403/404/410（含 HLS 清单/分片失败原因里透传的 HTTP 码）同样发 `needsRefresh`。
   - 网页收到后走现有 `resolveEpisodeUrl`（同线路 `line`、照旧核 showId/集号、
     strict 规则不变）重新解析一次，新 item 带 `refreshAttempted=1`、`resolvedAt`、`line`；
     原生第二次失败不再触发换链。App 在后台时网页先攒 `refreshDeferred`，回前台（visibilitychange）
     再做；事件丢失时回前台的 `pageEvents` 会补发一次 `needsRefresh`，网页按集去重。
4. 同时下载 2 集不变；分片调度不变（REG-032 不回退）。

## 测试（Node 夹具，先于修复提交 e702f09 确认红，修复后绿）

`ios/Tests/downloadQueue.test.mjs` 新增：
- `batch resolving is capped at three concurrent /api/play calls and each episode shows resolving`
- `a 503 from /api/play is retried with backoff and then queues`
- `retryable resolve failures stop after two retries instead of looping`
- `a needsRefresh event re-resolves the episode once on the same line and marks the new item`
- `a needsRefresh arriving while hidden waits for the foreground`

XCTest（`ios/Tests/RemuxAndRefreshTests.swift`，本机无 Xcode 未跑，待 CI/真机）：
过期判定（>600s）、状态码白名单、HLS 失败原因透传、构建号 0.1.21/32。

## 真机验收清单（装 build32 后）

1. 热门剧连点 10 集：格子先显示「解析中」，每集解析完进排队/下载；不再整批卡住。
2. 排队 20 分钟以上的集（先下 2 集大文件把后面顶住）：轮到时自动换链下完，不用手动重下。
3. 断网/限流时失败原因可读；恢复网络后点失败格子能重试。
4. 后台下载切回来进度不倒退（REG-007/032 不回退）。
