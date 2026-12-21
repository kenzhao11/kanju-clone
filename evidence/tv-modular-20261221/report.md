# 阶段 2 · TV 客户端模块化单体拆分报告（2026-12-21）

分支：`refactor/tv-modular`（自 `origin/main` `c246c31`）

## 拆分前后

| 指标 | 拆分前 | 拆分后 |
| --- | --- | --- |
| `TvComposeActivity.kt` 行数 | 1923 | 918（Activity 类 + TvApp 入口/组装） |
| TV 主源码 `.kt` 总行数 | 3615 | 4702（拆出 Coordinator/页面文件） |
| `TvApp$1.invoke` 字节码指令数 | 17204（上限 18590，余 1386） | 6463（余 12127） |
| 最大方法指令数 | 17204 `TvApp$1.invoke` | 6463 `TvApp$1.invoke`（`HomeScreen` 5040、`PlayerPage` 3454、`SearchPage` 3379、`DetailPage` 2889） |
| TV JVM 全量测试 | 196/196 | 205/205（含审核返修新增 1 条） |

基线 Compose compiler metrics：totalComposables 99、totalGroups 160、totalArguments 1878、totalLambdas 187。

## 新文件清单（TV 源码）

- `TvPlaybackRules.kt`：纯 Kotlin 播放规则（候选线路排序、attempt 身份/单次日志、首帧超时、硬解切软解、失败回退、进度/续播边界、按键动作），不依赖 Android。
- `TvCatalogPage.kt`：片库页 + `CatalogUiState`（不可变）+ `CatalogAction`。
- `TvSearchPage.kt`：搜索页 + `SearchUiState`（不可变）+ `SearchAction`。
- `TvDetailPage.kt`：详情页 + `DetailUiState`（不可变）+ `DetailAction`。
- `TvHomePage.kt`、`TvShelfGrid.kt`：首页与共享海报网格从 Activity 文件迁出。
- `TvPlayerPage.kt`：播放页 UI + `PlayerUiState`（不可变）+ `PlayerAction`，不含播放器对象。
- `TvPlaybackCoordinator.kt`：私有持有 TvPlayer、监听器、prefetch/sync/timeout/failover/notice Job、重试与释放；对外仅暴露 `PlaybackUiState`（阶段、剧/集/线路、首帧、位置、时长、错误、提示、解码模式）与命令方法。
- `TvFocusCoordinator.kt`：焦点请求器注册表、滚动露出注册表、焦点重试、详情返回焦点恢复（含原 FocusReveal/rememberRowFocus 辅助）。
- `TvDialogHost.kt`：简介、播放菜单、线路选择、接口设置四个弹窗 + `DialogHostState`（不可变）+ `DialogHostAction`。
- 测试：`TvPlaybackRulesTest.kt`（原 `TvProgressTest` 纯规则断言迁入并新增 attempt/解码/超时/回退/进度边界用例）、`TvPageStateTest.kt`、`TvFocusCoordinatorTest.kt`、`TvDialogHostTest.kt`。
- 工具：`scripts/check-tv-method-budget.mjs`、`Tests/tv-method-budget.test.mjs`。

## 提交（分支 `refactor/tv-modular`）

1. `6bb5a98` test(tv): lock Compose bytecode budget with baseline metrics（基线 + 预算脚本锁；先红后绿）
2. `48ad976` refactor(tv): extract pure playback rules into TvPlaybackRules（先红后绿）
3. `161abd2` refactor(tv): split catalog, search and detail pages behind immutable UiState（先红后绿）
4. `438d531` refactor(tv): extract playback, focus and dialog coordinators with dedicated pages（先红后绿）
5. `8844c05` docs(evidence): record TV debug emulator remote-control walkthrough
6. `4697ef1` test(tv): reproduce dpad seek while playback is paused（审核返修红测）
7. `c05fa37` fix(tv): gate seek keys on actual playback state（审核返修修复）

## 门禁与证据

- TV JVM 全量：`testTvDebugUnitTest` **205/205**（failures/errors/skipped 0，含审核返修新增暂停态左右键回归），日志 `step4-review-gated.log`（返修前 204/204 见 `step4-final-test.log`）
- `lintTvDebug`、`assembleTvDebug`：通过，日志 `step4-lintTvDebug.log`、`step4-assembleTvDebug.log`
- Node 全量：**256/256**，日志 `step4-review-node-full.log`（返修前 `step4-node-full.log`）
- `git diff --check`：通过
- 审核返修：红测 `step4-review-paused-seek-red.log` → 修复 `TvComposeActivity.kt` 改用 `playbackUi.isPlaying` → 门禁全绿（`step4-review-gated.log`、`step4-review-node-full.log`、`step4-review-budget.log`）
- 指令预算：`node scripts/check-tv-method-budget.mjs` 通过，`step4-budget.json` / `step4-budget.log`（上限 18590；达到 18000 即报错）
- 行为回归覆盖：首页/搜索/详情/播放/设置返回、遥控器焦点进入/返回/边界、首帧超时与硬解切软解、线路失败不重复起播、离开播放页后旧任务不恢复播放，均由既有及新增 TV 测试覆盖。
- 阶段 0 烟测脚本仍使用 `evidence/restore-tv-prod-20261221/smoke-prod.py`，未被破坏。

证据目录：`evidence/tv-modular-20261221/`
