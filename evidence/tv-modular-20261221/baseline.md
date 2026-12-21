# TV 模块化单体拆分 · 阶段 2 基线（2026-12-21）

分支：`refactor/tv-modular`（自 `origin/main` `c246c31`）

## 代码规模

- `TvComposeActivity.kt`：**1923 行**
- TV 源码合计（`app/src/tv/java/org/dpdns/zhuiju/*.kt`）：**3615 行**
  - TvComposeActivity.kt 1923、TvDataLayer.kt 565、TvHboComponents.kt 726、TvHboTheme.kt 133、TvPlayer.kt 121、TvProgress.kt 74、TvPosterImage.kt 37、TvSearch.kt 36
- `TvComposeActivity.kt` 最大的几个函数（行数）：
  - `TvApp`：1370 行（L252–L1621，含全部状态、播放协调、焦点与页面内容）
  - `HomeScreen`：161 行
  - `HboShelfGrid`：70 行
  - `rememberRowFocus`：38 行
  - `HomeShelfRow`：28 行

## 编译器指令数（Compose compiler metrics + javap 字节码）

Compose compiler metrics（`metricsDestination` + `reportsDestination`，`:app:compileTvDebugKotlin --rerun-tasks`）：

- totalComposables 99 / restartableComposables 98 / skippableComposables 35
- totalGroups 160 / restartGroups 98
- totalArguments 1878 / knownStableArguments 1805 / knownUnstableArguments 69
- totalLambdas 187 / totalClasses 19

字节码指令数（`node scripts/check-tv-method-budget.mjs`，按 `javap -c -p` 每条指令计数）：

- 最大方法：`TvComposeActivityKt$TvApp$1.invoke` = **17204 条指令**（方法 code_length 41535 字节）
- 上限：**18590 条**；剩余 **1386 条**（约 7.5%）
- 第 2 大：`TvComposeActivityKt.HomeScreen` = 4935 条
- 第 3：`TvHboComponentsKt.HboLineIcon...` = 1574 条；`HboControlGlyph...` = 1571 条；`HboNavRail` = 1531 条

## 门禁基线

- TV JVM 全量：`testTvDebugUnitTest` **196/196**（failures/errors/skipped 0）
- `lintTvDebug`：通过
- `assembleTvDebug`：通过
- Node 全量：254/254（加入 2 条预算脚本测试后 256/256）
- `git diff --check`：通过

## 指令预算锁

- `scripts/check-tv-method-budget.mjs`：扫描 TV 编译产出的全部 class，任一方法 > 18590 条指令失败；达到 18000 条（接近上限）即报错并给出剩余条数。
- `Tests/tv-method-budget.test.mjs`：先红（脚本缺失）后绿，覆盖 18590 上限与接近上限报错逻辑、`javap` 解析。
- 证据：`baseline-testTvDebug.log`、`baseline-lintTvDebug.log`、`baseline-assembleTvDebug.log`、`baseline-compile-metrics.log`、`baseline-budget.json`、`step1-budget-red.log`、`step1-budget-green.log`、`step1-budget-check.log`。
