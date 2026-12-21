# 阶段 3 删除前清单（2026-12-21）

- `android/app/src/tv/java/org/dpdns/zhuiju/TvActivity.java`：663 行
- `android/app/src/tv/java/org/dpdns/zhuiju/TvPlaybackValidation.java`：29 行
- `android/app/src/testTv/java/org/dpdns/zhuiju/TvActivityTest.java`：295 行
- `android/app/src/testTv/java/org/dpdns/zhuiju/TvPlaybackValidationTest.java`：36 行
- 合计：1023 行
- `android/app/src/tv/AndroidManifest.xml`：删除 `.TvActivity` activity 声明

## 引用检查（全仓库，排除 .git/build/node_modules）
- `TvActivity`：仅 `TvActivity.java`、`TvActivityTest.java`、`tv/AndroidManifest.xml` 及历史文档/旧证据；生产代码无其它引用。
- `TvPlaybackValidation`：仅 `TvPlaybackValidation.java`、`TvPlaybackValidationTest.java`、`TvActivity.java:498`。

## 资源逐个检查
- `layout/tv_player_view.xml`：`TvPlayer.kt:97` 仍在使用 → 保留
- `drawable/tv_banner_art.png`：`tv/AndroidManifest.xml` application banner 使用 → 保留
- `drawable/tv_banner.xml`：未被 `TvActivity` 引用；lint 基线已报 unused（历史遗留），不在本次删除清单内 → 保留
- `mipmap*/ic_launcher*.png/xml`：`tv/AndroidManifest.xml` icon/roundIcon 与 adaptive icon 互相引用 → 保留
- `values/ic_launcher_background.xml`：`mipmap-anydpi-v26/ic_launcher*.xml` 使用 → 保留
- `strings/layout/colors/dimens/styles`：`TvActivity.java` 无 `R.*` 引用，全仓无仅供它的 strings 等资源 → 无资源可删

`grep -n "R\." TvActivity.java` 结果为空；`tv_player_view.xml` 仅被 `TvPlayer.kt` inflate。

## TvApiClient 仅旧界面使用的方法（只报告，本次不改）
- `TvApiClient(String base, String siteCookie)` 的 `siteCookie` 参数与 `connect()` 中 `Cookie` 请求头：仅旧 `TvActivity` 构造并传递。
- `unlockSite(String)`：仅旧 `TvActivity` 网络设置调用（及 `TvApiClientTest` 覆盖）；新 Compose 界面走「接口设置」的苹果CMS地址/密钥。
- `TvProgress.save` / `launchProgressSave` 使用 `TvApiClient.request`，因此 `TvApiClient.java` 整体保留。

## 将被删除的测试方法

### TvActivityTest.java（@Config sdk={28,35}，21 个方法各跑 2 次 = 测试报告 42 条）

- `categoryNamesMatchWorkerKinds`
- `homeHasReachableNetworkAndRetryButtons`
- `homeBackFinishes`
- `loadFailureLeavesPersistentTextAndRecovery`
- `failedPlaybackCanRetrySameEpisodeAndOpenLines`
- `invalidEpisodeStopsBeforePlayerCreation`
- `backFromLoadingReturnsToEpisodes`
- `expiredAccountClearsOnlyLocalToken`
- `sitePasswordFailureDoesNotClearAccountToken`
- `sparseShowListDoesNotCrashRows`
- `longEpisodeTitlesHaveBoundedWidth`
- `backgroundUpdatesForegroundFlag`
- `invalidEpisodeSelectionIsHandled`
- `latePlaybackResponseCannotReplaceNewPage`
- `nonSequentialEpisodeIndicesRemainUnchanged`
- `validOpaqueHlsCreatesCorrectMediaItemAndKeepsSpeed`
- `backgroundResponseNeverStartsAutoplay`
- `retryButtonRetainsOriginalEpisodeLineAndResumePosition`
- `linesCanLoadEvenWhenPlayResolutionFails`
- `networkSettingsDialogIsReachableByFocusableButton`
- `mediaErrorKeepsRetryAndLineControlsVisible`

### TvPlaybackValidationTest.java（@Config sdk=28，10 个方法 = 10 条）

- `acceptsVerifiedEpisode19AndOpaqueHlsAddress`
- `rejectsWrongShow`
- `rejectsWrongIndex`
- `rejectsWrongEpisodeNumber`
- `rejectsMissingEpisodeNumber`
- `rejectsUnverifiedSource`
- `rejectsPlainHttpAndMalformedUrls`
- `rejectsWebPagesAndUnknownFormats`
- `varietyLabelsNeedNotMatchIndexPlusOne`
- `hugeEpisodeLabelsDoNotCrashIntegerParser`
