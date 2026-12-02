# Android 回归记录

## B 批复审返修（2026-12-02）

- `PhoneActivityTest.retryResolutionRunsOffMainThread`：重试解析必须在后台执行器中进行。
- `PhoneActivityTest.destroyWhileBatchResolutionIsInFlightSkipsClosedQueueCallback`：用 latch 控制 downloadBatch 解析期间销毁 Activity，确认无未处理队列访问，队列仅在后台结束后关闭。
- `PhoneActivityTest.privateFileDeletionWorksOnMinimumSupportedAndroid`：minSdk 23 删除私有文件，并确认实际加载的 worker 字节码没有 API 26 的 NIO 文件链接；Robolectric 的宿主 JVM本身具备 NIO，单靠运行删除不能证明 Android 23 兼容。
- 红绿日志与临时基线适配说明保存在 `evidence/B-review-r2/`。

## C 批 HLS/直链引擎（进行中，2026-12-02）

- 新增 `HlsManifestTest` 覆盖 master 最高带宽/同带宽分辨率、同源 query 继承、MEDIA-SEQUENCE、AES-128 key/IV、MAP、连续 BYTERANGE、时长保真及 SAMPLE-AES/非 HTTPS 拒绝。
- `PhoneDownloadWorkerTest.hlsQueueItemMustBeProcessedInsteadOfRejectedAsNotImplemented` 在旧实现上编译成功、因 Worker 发出失败态而非完成态产生行为红；实现后用注入资源夹具写入私有 HLS 离线包并验证本地 manifest 与 segment。
- 回归：`PhoneDownloadWorkerTest.hlsQueueItemMustBeProcessedInsteadOfRejectedAsNotImplemented`（旧实现 HLS 行为红，修复后离线目录+Media3 HLS parser接受）；`hlsWorkerDecryptsAes128SegmentsIntoLocallyPlayablePlaylist`（AES-128解密与时长保持）；`hlsPackageCanBeOpenedAsAnOfflineMediaPlaylist`（真实 H.264 TS fixture打包并用同一 Media3 HLS parser解析；fixture来源`Tests/fixtures/avc-720.ts`，无音频轨）；`hlsWorkerStopsAfterThreeTransientRetriesAndRecordsFailure`（四次总尝试即失败）；`workerSendsRangeAndCommitsOnlyValidatedPartialResponse`、`directTransferResumesFromExistingPartialOnlyAfterValid206Range`（Range）；`pausingDirectTransferDisconnectsActiveNetworkAndKeepsQueuePaused`、`cancellingDirectTransferDisconnectsActiveNetworkAndMarksCancelled`（门闩控制暂停/取消断网）；Queue `activityHandleDoesNotResetServiceOwnedRunningTaskButServiceStartupRecoversIt`（进程恢复责任隔离）；Integration `phoneManifestDeclaresForegroundDownloadService`、`foregroundDownloadServiceBuildsOngoingDownloadNotification`、`startedForegroundServiceCompletesQueuedHlsWithoutActivityWorker`（Service独立执行已落盘队列）。
- HLS 解析回归：master最高带宽/同带宽最大面积、query继承、MediaSequence、AES-128 IV、MAP、BYTERANGE、拒绝SAMPLE-AES、非identity KEYFORMAT、LL-HLS PART和明文子资源；新增`cancelledHlsFetchDoesNotRetryAfterGenerationBecomesInvalid`、`transientHlsResourceFailureIsRetriedAtMostThreeTimes`、`hlsRangeRequiresExact206ContentRangeAndBodyLength`。
- 最终本地验证（2026-12-02 16:07）：Phone JUnit/Robolectric **86/86**，fail/error/skip 0；Phone lint 0 errors；TV Java compile通过。所有Gradle与FFmpeg/ffprobe命令均通过`C:\Users\kenzh\hark_tasks\memcap.py 2048`限制内存。播放夹具为真实 H.264 1280×720 TS，单视频样本无音频轨；输出按`.ts`保存、本地清单由Media3 HlsPlaylistParser解析，静音FFmpeg `-an` 对本地manifest完整解码退出0。日志`evidence/C-phone-full-review-candidate.log`、`C-phone-lint-review-candidate.log`、`C-tv-compile-review-candidate.log`、`C-playback-package-final.log`、`C-playback-decode-final-2.log`。
- 仍需设备/系统层验收：真机通知授权弹窗与 Android FGS 实际后台持续、操作系统杀进程后的服务重启和真实片源Range兼容；本地测试覆盖数据库恢复/本地HTTP模拟，不是远端服务器/真实Android前后台实证。本轮未操作手机/云测/模拟器。
