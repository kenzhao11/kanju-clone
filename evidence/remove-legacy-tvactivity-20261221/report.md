# 阶段 3 · 删除旧 TvActivity 报告（2026-12-21）

分支：`chore/remove-legacy-tvactivity`（自 `origin/main` `ea4ba68`）

## 删除清单（合计 1023 行）

- `android/app/src/tv/java/org/dpdns/zhuiju/TvActivity.java`（663 行）
- `android/app/src/tv/java/org/dpdns/zhuiju/TvPlaybackValidation.java`（29 行）
- `android/app/src/testTv/java/org/dpdns/zhuiju/TvActivityTest.java`（295 行）
- `android/app/src/testTv/java/org/dpdns/zhuiju/TvPlaybackValidationTest.java`（36 行）
- `android/app/src/tv/AndroidManifest.xml`：移除 `.TvActivity` 声明（1 行）

清单与逐个资源 grep 结果见 `inventory.md`。`TvActivity.java` 无 `R.*` 引用，资源全保留；`tv_player_view.xml` 仍由 `TvPlayer.kt` 使用；`TvApiClient.java` 保留。`TvApiClient` 中仅旧界面使用的 `siteCookie` 构造参数/Cookie 请求头与 `unlockSite` 方法未改动，已在清单中报告。

## 文档

- `android/README.md` 第 14 行改为当前实际接口地址/密钥配置位置（TV「接口设置」+ SharedPreferences；默认地址和构建时 `TVBOX_KEY` 注入位置），未写密钥值。
- `android/REGRESSIONS.md` 新增阶段 3 条目与回滚 APK 路径、SHA-256。

## 门禁前后对比

| 项目 | 删除前（ea4ba68） | 删除后 |
| --- | --- | --- |
| TV JVM 全量测试 | 205/205 | 153/153（failures/errors/skipped 0） |
| 减少的测试 | — | 52 条，均为被删两旧类自身测试：`TvActivityTest` 42（21 方法 × SDK 28/35）、`TvPlaybackValidationTest` 10 |
| `lintTvDebug` | 0 errors / 33 warnings | 0 errors / 27 warnings；未新增 UnusedResources 警告（`tv_banner.xml` 为基线已有） |
| `assembleTvDebug` | 通过 | 通过 |
| Node 全量 | 256/256 | 256/256 |
| `git diff --check` | 通过 | 通过 |
| TV 方法预算 | max 6441（上限 18590，余 12149） | max 6441（上限 18590，余 12149） |
| debug APK（同密钥干净构建） | 13,892,970 字节 | 13,876,552 字节（-16,418 字节） |

删除前测试方法与删除理由明细见 `inventory.md`；基线/删除后日志、lint 报告、预算 JSON 均在当前目录。APK 大小对比采用同版本、同调试密钥的干净构建；增量打包中间态（13,911,733 字节）受 zip 条目顺序/对齐影响，未作为对比口径。

## 模拟器冒烟（AVD `apu-test`，静音）

- 包：`app-tv-debug.apk`（versionCode 13 / 0.1.12，`org.dpdns.zhuiju.tv`），冷启动 `LaunchState: COLD`，`TotalTime 13792ms`。
- 走查：冷启动到首页 → 新聊斋详情 → 开始播放（默认线首帧）→ 呼出控制条 → 选择线路 `1080P-官方V` 切线路首帧 → 返回详情（线路保持 `1080P-官方V`）→ 继续观看第 1 集，续播到 04:05（非 00:00）。
- 截图：`emulator/01-cold-home.png`、`02-detail.png`、`03-playing.png`、`04-controls.png`、`05-lines-dialog.png`、`06-line-switched.png`、`07-detail-after-play.png`、`08-resume-playback.png`；播放日志（无 URL/密钥）：`emulator/tv-playback-logcat.txt`。
- APK manifest 检查：`apk-manifest.txt` 仅保留 `TvComposeActivity`；dex 中已无 `TvActivity` / `TvPlaybackValidation` 类。
