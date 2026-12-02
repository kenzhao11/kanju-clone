# Android 回归记录

## B 批复审返修（2026-12-02）

- `PhoneActivityTest.retryResolutionRunsOffMainThread`：重试解析必须在后台执行器中进行。
- `PhoneActivityTest.destroyWhileBatchResolutionIsInFlightSkipsClosedQueueCallback`：用 latch 控制 downloadBatch 解析期间销毁 Activity，确认无未处理队列访问，队列仅在后台结束后关闭。
- `PhoneActivityTest.privateFileDeletionWorksOnMinimumSupportedAndroid`：minSdk 23 删除私有文件，并确认实际加载的 worker 字节码没有 API 26 的 NIO 文件链接；Robolectric 的宿主 JVM本身具备 NIO，单靠运行删除不能证明 Android 23 兼容。
- 红绿日志与临时基线适配说明保存在 `evidence/B-review-r2/`。

## C 批 HLS/直链引擎（进行中，2026-12-02）

- 新增 `HlsManifestTest` 覆盖 master 最高带宽/同带宽分辨率、同源 query 继承、MEDIA-SEQUENCE、AES-128 key/IV、MAP、连续 BYTERANGE、时长保真及 SAMPLE-AES/非 HTTPS 拒绝。
- `PhoneDownloadWorkerTest.hlsQueueItemMustBeProcessedInsteadOfRejectedAsNotImplemented` 在旧实现上编译成功、因 Worker 发出失败态而非完成态产生行为红；实现后用注入资源夹具写入私有 HLS 离线包并验证本地 manifest 与 segment。
- 当前仅为 C 部分实现和部分验证：Phone 定向 5/5、全量 66/66、lint 0 errors、TV Java compile通过。未声称真实 Range/恢复/Service/设备端媒体解码已验收。
- 当前日志 `evidence/C-hls-red.log`、`evidence/C-hls-manifest-red.log`、`evidence/C-hls-targeted-green.log`、`evidence/C-phone-full.log`、`evidence/C-phone-lint.log`、`evidence/C-tv-compile.log`；原始 `.log` 被仓库全局忽略，需提交证据时强制 add。
