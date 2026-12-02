# Android 回归记录

## B 批复审返修（2026-12-02）

- `PhoneActivityTest.retryResolutionRunsOffMainThread`：重试解析必须在后台执行器中进行。
- `PhoneActivityTest.destroyWhileBatchResolutionIsInFlightSkipsClosedQueueCallback`：用 latch 控制 downloadBatch 解析期间销毁 Activity，确认无未处理队列访问，队列仅在后台结束后关闭。
- `PhoneActivityTest.privateFileDeletionWorksOnMinimumSupportedAndroid`：minSdk 23 删除私有文件，并确认实际加载的 worker 字节码没有 API 26 的 NIO 文件链接；Robolectric 的宿主 JVM本身具备 NIO，单靠运行删除不能证明 Android 23 兼容。
- 红绿日志与临时基线适配说明保存在 `evidence/B-review-r2/`。
