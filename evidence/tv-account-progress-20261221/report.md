# TV 账号登录与跨端进度同步 · 阶段实现报告（2026-12-21）

分支：`feat/tv-account-progress`（基于 `origin/main` `bb0428a`）

## 一、前置核实结论：showId 与 idx 是否同一个东西

- **showId：是同一个值，无需改后端。** 网页片库 id 来自 D1 `shows.id`（形如 `av_xxx`，见 `src/catalog.gen.js`、`src/data.js`）；Worker 的 MacCMS 兼容层在 `worker/api/src/maccms.js` 的 `listRow()` 中把 `vod_id` 直接写成 `String(row.id)`，详情接口 `ac=detail&ids=` 也按同一 `shows.id` 查询；TV 端 `TvMaccmsParser.parseShow()` 把 `vod_id` 作为 `TvShow.id`，详情、线路、进度都沿用该 id。因此 TV 的 `vod_id` 就是网页进度接口的 `showId`，客户端直接复用即可。
- **idx：是同一套编号，不要求从 0 或 1 连续开始。** Worker `detailRow()` 从 D1 `episodes.idx` 生成播放地址 `playUrlFor(showId, idx, ...)`；TV `parseLines()` 从 `/play/<showId>/<idx>/...` 反解为 `TvEpisode.index`；网页播放器同样使用 `ep.idx` 作为进度接口 `idx`，展示用的“第 N 集”只是 label。真实数据存在 0、18、655 等非连续 idx。因此不需要把“第几集”转换成 idx，也不存在 0/1 基准差异需要客户端换算。
- 结论已落实在客户端：详情页比较本地记录（含 `updatedAt`）与账号 `GET /api/user/progress?show=` 的 `updatedAt`，取更新的一条；线路仍按现有本地规则选择，账号记录只决定集数 idx 与播放位置。未改后端、未动 D1。

## 二、改动文件

新增：
- `android/app/src/tv/java/org/dpdns/zhuiju/TvAccount.kt`：账号会话、登录错误映射、进度解析/取新规则、Keystore 加密 token 存储。
- `android/app/src/tv/java/org/dpdns/zhuiju/TvAccountPage.kt`：独立登录页与不可变 `AccountUiState`/`AccountAction`，遥控器屏幕键盘，密码遮罩。
- `android/app/src/testTv/java/org/dpdns/zhuiju/TvAccountTest.kt`：12 条纯规则/会话/存储红绿测试。
- `android/app/src/testTv/java/org/dpdns/zhuiju/TvAccountUiTest.kt`：15 条登录、上传时机、续播取新、脱敏与日志测试。

修改：
- `TvComposeActivity.kt`：账号入口、启动 `/api/auth/me` 校验、登录/退出、详情页账号进度合并与续播。
- `TvPlaybackCoordinator.kt`：每 30 秒（可注入测试间隔）上传；暂停、换集、退出播放页、切后台补报；上传失败不影响播放且最多提示一次。
- `TvDetailPage.kt`：继续观看按钮显示“第几集 + 时间”，UiState 携带不可变进度快照。
- `TvHboComponents.kt`：侧栏新增“登录账号”入口（追加在设置之后，不改变既有焦点顺序）。
- `TvProgress.kt`：`launchProgressSave` 的错误回调携带异常，便于识别 401 自动登出。

## 三、红绿步骤与日志

- `step-auth-red.log` / `step-auth-green.log`：账号规则、会话、存储（12 条新增）。
- `step-login-ui-red.log` / `step-login-ui-green.log`：遥控器登录页、401/429/断网提示、启动 token 失效静默登出、未登录零请求（8 条）。
- `step-upload-red.log` / `step-upload-green.log`：上传时机、失败降级、日志脱敏（3 条）。
- `step-resume-red.log` / `step-resume-green.log`：账号进度与本地进度取新、继续按钮显示集数时间、线路仍按本地规则（4 条）。
- `gates-tv.log` / `gates-budget.log` / `gates-node.log`：最终门禁。

## 四、门禁

| 项目 | 结果 |
| --- | --- |
| TV JVM 全量 | **180/180**（原 153，新增 27；failures/errors/skipped 全 0） |
| `lintTvDebug` | 通过（未新增资源） |
| `assembleTvDebug` | 通过 |
| Node 全量 | **256/256** |
| `git diff --check` | 通过 |
| `TvApp$1.invoke` 指令数 | 6441 → **7215**（上限 18590，剩余 11375） |

## 五、安全与边界

- token 优先用 Android Keystore AES-GCM 加密后存入 App 私有 SharedPreferences；Keystore 不可用时退回私有存储并标记 `plain:`。账号密码只保存在本次 Composable 内存中，从不写盘、日志、报告或截图。
- 401/429/断网分别提示；启动 `/api/auth/me` 401 静默清 token；上传失败只提示一次且不打断播放。
- 未登录时不做任何账号请求（登录、me、progress GET/PUT、logout 均不发）。
- 未改后端、未动 D1、未部署、未出正式包；TV 密钥规则未变。

## 六、待完成

Ken 提供的专用测试账号尚未给出，因此真机/模拟器跨端走查（TV 登录 → 网页核对进度 → 网页改进度 → TV 续播 → 退出登录后本地进度）与截图证据待账号到位后执行；此报告不声称已完成该项。未使用 Ken 主账号。
