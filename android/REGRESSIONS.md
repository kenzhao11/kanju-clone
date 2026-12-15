# Android 回归记录

## build32 S20下载故障修复（2026-12-05，0.1.21/code32）
- 真机反馈：Clash fake-ip下，合法HTTPS域名DNS解析到198.18.0.0/15被误判内网；`validateResolution`拒绝分支无原因码；Web预解析失败未进入SQLite，失败集仍显示未下载且无法点格重试；“我的下载”标题取入年份/地区的字幕。
- 先行红测提交`785b3de`：fake-ip范围、拒绝边界、六种解析校验原因、0基idx、过大响应、502文案及真实bootstrap函数UI子测。审核开发二确认仅迁移`PhoneCdnDownloadTest.reservedDnsCidrsRejectTheirFirstAndLastAddresses`中的`198.18.0.0`与`198.19.255.255`两项旧拒绝断言与新需求冲突；其余8项保留，直接fake-ip URL及其他危险地址拒绝仍保留。审核认可记录：`evidence/build32-assertion-review.md`；红测日志`evidence/build31-G32-red-valid.log`及`evidence/G32-red-results/`。
- 修复范围：仅对先通过HTTPS域名校验的DNS结果放行198.18/15；直接IP URL和其他保留/内网范围继续拒绝。解析拒绝用固定原因码写入ApuDownload，不记录URL签名/Cookie；响应上限按UTF-8字节并对流式超限记录。Android下载请求直接交Native解析以持久化失败，失败格重试原任务；片名标题克隆并移除`.ph-subtitle`/箭头，不删除真实标题年份。HTTP500仍显示“线路暂时不可用（HTTP 500）”。
- 定向回归日志`evidence/build31-G32-targeted-green.log`：PhoneBuild32Test、PhoneCdnDownloadTest及PhoneDownloadIntegrationTest共40项，exit0。全量Phone、lint、TV编译、静音解码均已通过；固定代码复审待完成；未真机/模拟器/云CI验证。
- Phone版本断言从0.1.20/code31更新为0.1.21/code32，仅版本数值迁移，原测试方法名和其余行为断言保留。最终干净release重跑全门禁并签同证书非debug包。


## build31 S20 谷雨 HLS 下载阻断（2026-12-05，0.1.20/code31 返修复审中）
- 首审76853ecc不通过：CIDR误封公网相邻网段、HLS 502先检查Range导致错误分类。新增红测a434de2（4项中3项业务红；原拒绝仍绿），修复6c169fe按精确第三字节网络段检查并保留192.0.0.9/.10公网例外；HTTP错误先分类再检查成功Range。清单/分片502经过真实Worker写SQLite原因均须为「线路暂时不可用（HTTP 502）」。
- Ken 12:52明确升级0.1.20/code31；版本测试仅迁移版本值和方法名，其余图标及业务断言全部保留；首审亦认可code30→31版本契约迁移。phoneRelease明确debuggable=false，Phone沿用既有debug签名身份以兼容code30覆盖安装，不在仓库写证书或密码。code30当时为调试沿用phoneDebug，code31交付改phoneRelease。
- 新增真实形状夹具：lf1.wikjdd.cn清单到p3.wikjdd.cn，544个.png分片、每段独立verify及BYTERANGE @68。旧严格同源规则在3项业务断言红，测试提交b76cb85；不同域名、HTTP、KEY/MAP等所有旧拒绝断言保持不变。
- PhoneDownloadFailureTest：502线路不可用、拒绝host及HLS HTTP日志3项旧实现红，测试/连接注入提交97575d7；新增Activity重试保持502文案的用例在隔离97575d7基线上业务红（build31-retry-red.log/XML）。生产修复区与原b30 C遗留隔离。
- 使用Guava Android PSL比较可注册域（含私有后缀）；同域子域可用，不同域不白名单。只HTTPS/默认443/无userinfo或fragment；域名预检拒IP/localhost/内网后缀，实际OkHttp DNS核用于建连的所有地址拒私网，禁重定向与代理绕过。跨子域不继承playlist query，子资源自带签名保留；同host旧query规则不变。
- BYTERANGE生产HTTP夹具验证Range=bytes=68-71、206/精确Content-Range/正文长度，拒200/错偏移/短体/全PNG/溢出/总量越界；失败后恢复复用完整已校验分片，未完成分片重新取准确range（不是段内字节级续传）。本地包写.ts，无远端地址、verify或BYTERANGE；真实H264 TS范围包经Media3解析并FFmpeg -an静音解码通过。
- logcat ApuDownload只输出phase/host/status/异常类，不输出完整URL/query/响应体/Cookie/Throwable。HTTP502显示线路暂时不可用，重试不丢原安全文案。日志失败不可影响下载，原纯JVM测试不改断言。
- 当前版本仍0.1.19/code30：Phone全量141/141，fail/error/skip0，13XML/SHA见evidence/build31-results；lint0 errors/32 warnings、TV编译exit0，静音新CDN范围包与原H264 TS exit0。旧test-hls-playback带合成8字节MAP仅为解析fixture，不能解码：保留失败日志build31-legacy-synthetic-map-not-decodable.log，未改旧断言、不冒称其通过解码。
- 下一门：本轮G门禁（Phone全量/lint/TV/静音解码，经memcap2048）与固定复审通过后，固定HEAD新干净release worktree重新门禁、不可调试同证书APK。无main/云CI/手机/模拟器，真机Hark待验。

## F Phone 图标与 build30 身份（2026-12-05）
- `PhoneDownloadIntegrationTest.phoneLauncherIdentityUsesAdaptiveIconAndBuild30Version`：Phone package版本须为0.1.19/code30，且launcher mipmap解析成Android AdaptiveIconDrawable并具foreground/background层。旧普通vector图标使adaptive断言失败、版本断言通过，红证据 `evidence/F-icon-red.log` 与 `F-icon-red-results/`；Phone flavor图标资源/manifest覆盖后定向绿，`evidence/F-icon-green.log`。素材来自iOS `AppIcon-1024.png`（SHA256 `e84ddeaaefdcfc5d4d9746dd3a77e227981ad3856ac38b578d462b3afc9584fa`），生成五档legacy PNG及Android 26+ adaptive layers；本次不改TV/iOS。未生成APK、未签名、未合main；实机桌面图标/各launcher mask需设备验收。

## E 固定复审返修（2026-12-05）
- `failedEpisodeSwitchKeepsEngineIdentityAndDoesNotWriteTargetProgress`：第一集42秒，第二集文件在切集前删除，失败后engine/Bundle身份仍为第一集；后台保存不得覆盖第二集既有19秒。目标验证/加载成功才提交index；若引擎部分load抛异常，释放并禁用该引擎以免恢复旧媒体。
- `stoppingDuringRealMedia3PreparationPreservesSavedResumePosition`：生产ExoPlayer尚未READY且position=0时立即stop/destroy，仍保留42秒续播。准备期间position接口返回待恢复值；READY时先应用seek再清待恢复值，避免定时保存/生命周期覆盖。
- `physicalRotationExitLockSurvivesActivityRecreation`：横持退出全屏后recreate，90度回调仍保留页内，物理回竖后才允许再横屏；rotationBlocked随Bundle保存恢复。
- 三项旧实现业务断言红：`evidence/E-r2-player-red.log`、`E-r2-red-results/`；修后播放器13/13通过（原10项+新增3），`E-r2-player-green.log`。最终全量127/127、fail/error/skip0（11 XML），lint0 errors/15 warnings、TV Java编译成功，evidence/E-r2-gates-final.log和E-r2-results/summary.json；memcap2048静音ffprobe/FFmpeg -an成功，E-r2-playback-silent-final.log。当前工作树含原样C遗留，不是隔离HEAD。真实解码/旋转手感/系统焦点仍NOT RUN。

- **审核返修（渲染进程退出后重建 WebView，0.1.24/code35，2026-12-15）**：审核开发指出 `onRenderProcessGone` 里对已退出渲染进程的原 WebView 直接 `loadUrl(HOME)`——实例已作废，恢复不了黑屏。修复：`replaceWebViewAfterRenderProcessGone` 先关桥接/摘旧消息监听、从容器移除旧实例并 `destroy()`，再用抽出的 `createConfiguredWebView()`（同一套设置与 WebView/Chrome 客户端）新建实例装回原位、退出残留全屏、重装 origin-aware 桥接后加载首页；对已替换旧实例的迟到回调直接忽略。先红测 `ba6065b`：`PhoneActivityTest.renderProcessGoneReplacesWebViewInsteadOfReusingDeadInstance` 在旧码上断言红（仍是同一实例），修复后绿并断言新实例已装回容器、加载首页、设置与双客户端齐备。版本断言仅数值迁移 0.1.23/code34 → 0.1.24/code35。全量 Phone **185/185**、lintPhoneDebug、TV 编译通过；桌面包 `zhuiju-phone-0.1.24-code35.apk` 与 code34 同签名可覆盖安装。真机渲染进程退出场景仍待 S20 触发复验（Robolectric 只能钉住实例替换契约）。

## E 批 Media3 离线播放器（2026-12-05）
- `PhoneOfflinePlayerTest.libraryCompletedEpisodeTapOpensNativePlayerWithoutExternalChooser`：片库完成集点击/长按播放启动内部原生播放器，仅传任务ID。旧实现无Intent业务红，`evidence/E-player-red.log`；本地播放单同轮缺类以明确断言红，不是编译失败。
- 本地单仅SQLite done/同剧/存在/私有非链接文件；按数字集号排序，HLS经Media3解析并要求完整、所有segment/MAP/KEY均为包内有效文件。FileDataSource委托仅允许播放单列出的file URI；HTTP、其他私有文件、不完整/远程HLS均拒绝。单测不下载真实网络文件。
- 真实控件与可注入引擎回归覆盖：九档速度且暂停改速不自动播放、PlayerView FIT/FILL/ZOOM三比例、逐集保存/恢复、结束续集/末集归零、后台暂停/销毁释放、返回先退全屏。另独立启动真实Media3适配器核local MediaItem、PlayerView连接和媒体音频属性，不代表硬解码成功。
- `orientationExitDoesNotImmediatelyReenterUntilDeviceReturnsPortrait`：强制竖屏Configuration回调不能解锁物理横持退出门；`E-rotation-config-red.log`业务断言红，修后全量通过。尾声续播仅saved>5s且距结束>10s恢复，其他从0；页面就绪通过可信主frame同步最新kj-speed，拒跨源/子frame/非九档。
- 本轮最终：Phone **124/124、fail/error/skip0**（11 XML），lint **0 errors/15 warnings**、TV Java编译通过；`evidence/E-gates-final.log`与`E-results/summary.json`。同一联合门禁，含未改未提交C遗留，不冒称隔离HEAD。静音ffprobe/FFmpeg -an夹具解码exit0，`E-playback-silent-final.log`，非设备Media3播放验收。
- **设备待验 NOT RUN**：真实MP4/HLS/MKV/TS解码、旋转/安全区/触摸、音频焦点/耳机与后台、系统进程回收及接收方分享。本轮未运行手机/模拟器/云CI/APK/main。

## D 批复审第二轮（2026-12-05）
- 封面竞态：`PhoneDownloadCoverCacheTest.doesNotCommitCoverWhenLastEpisodeDisappearsDuringFetch` 在fetch期间真实SQLite删除末集并清图；旧实现编译成功但在assertNull失败（`evidence/D-r2-cover-race-red.log`）。落盘前重新读SQLite引用、commit/cleanup互斥、临时文件finally清理，封面4/4通过（`D-r2-cover-race-green.log`）。
- 删除链路：`PhoneDownloadDeleteFlowTest` 运行真实Service→包限定广播→Activity接收刷新；验证删除成功移除记录和文件、剩余集保留封面、末集在结果广播前清图、删除失败保留记录/文件并提示。返回剧列表后广播错误重开分集页的新增行为红测，重置currentShowId后3/3绿；证据 `D-r2-delete-flow-red.log` / `D-r2-delete-flow-green.log`。
- 分享临时只读权限：`PhoneDownloadShareIntentTest` 捕获真实share/chooser Intent，验证仅FLAG_GRANT_READ_URI_PERMISSION、单项匹配ClipData、content URI不含私有绝对路径；拒绝非Downloads、未完成/HLS；Provider拒写、记录删除后拒读。旧chooser缺ClipData行为红，显式传递后2/2绿；`D-r2-share-intent-red.log` / `D-r2-share-intent-green.log`。
- **真机待验（NOT RUN）**：真实系统应用作为接收方跨进程读取/生命周期后撤销授权、第三方播放器兼容/音频焦点及手势触感。Robolectric只证明本地Intent/Provider契约，不证明系统接收方验收；本轮未操作手机或模拟器。

## D 批片库与封面缓存（2026-12-03）
- `PhoneDownloadLibraryTest.groupsEpisodesAndPinsShowsWithActiveTasks`：分组/排序业务契约。
- `PhoneDownloadLibraryTest.completedShareFileMustBelongToPrivateDownloadsAndSupportedType`：分享范围/状态/类型门禁。
- `PhoneDownloadLibraryTest.diskUsageUsesFilesRatherThanTaskRecordedSize`：以文件系统占用为准。
- `PhoneDownloadCoverCacheTest.savesValidatedHttpsImageAsPrivateRelativeCover`：有效图片应进入私有缓存、调用方只拿相对文件名；`removesPosterOnlyAfterLastEpisodeForShowIsDeleted`：末集删除后清缓存，仍有剧记录时保留缓存；`coverCacheRejectsNonHttpsAndUnreferencedRowsBeforeNetwork`：拒绝HTTP/未引用记录且不发请求。先红后绿的主缓存行为见 `evidence/D-cover-cache-red.log` / `D-cover-cache-green.log`，最终封面套件见 `evidence/D-cover-cache-final.log`。
- `PhoneActivityTest.mainFrameLoadFailureShowsOfflineLibraryEntry`：主文档错误显示离线片库入口。旧实现业务断言红 `evidence/D-offline-entry-red.log`，修复绿 `evidence/D-offline-entry-green.log`。
- `PhoneDownloadLibraryTest.onlyLeftwardHorizontalSwipeTriggersDelete`：左向水平手势判定，右向与纵向不能触发。旧实现红 `evidence/D-swipe-red.log`，包含新类缺失造成编译失败，并非纯业务断言证据。
- `PhoneDownloadLibraryTest.failedDeleteKeepsAnExplicitRetryMessage`：删除失败提示记录仍保留。业务断言红 `evidence/D-delete-feedback-red.log`，修复绿 `evidence/D-delete-feedback-green.log`。

## D 批先行测试（2026-12-03）

- `PhoneDownloadLibraryTest.groupsEpisodesAndPinsShowsWithActiveTasks`：片库按剧归并，含活动任务的剧置顶，集内按状态/集号排序。
- `PhoneDownloadLibraryTest.completedShareFileMustBelongToPrivateDownloadsAndSupportedType`：分享仅允许下载目录内已完成的支持格式，拒绝运行态、外部路径及HLS manifest。
- `PhoneDownloadLibraryTest.diskUsageUsesFilesRatherThanTaskRecordedSize`：占用统计读磁盘文件长度而非任务字段。
- 新测试先在旧实现上因逻辑类不存在编译失败（另首次运行曾因测试未启用Robolectric导致Android JSON方法不可用；加入Robolectric runner后重跑）。提交 `3cc48d0`。

## B 批复审返修（2026-12-02）

- `PhoneActivityTest.retryResolutionRunsOffMainThread`：重试解析必须在后台执行器中进行。
- `PhoneActivityTest.destroyWhileBatchResolutionIsInFlightSkipsClosedQueueCallback`：用 latch 控制 downloadBatch 解析期间销毁 Activity，确认无未处理队列访问，队列仅在后台结束后关闭。
- `PhoneActivityTest.privateFileDeletionWorksOnMinimumSupportedAndroid`：minSdk 23 删除私有文件，并确认实际加载的 worker 字节码没有 API 26 的 NIO 文件链接；Robolectric 的宿主 JVM本身具备 NIO，单靠运行删除不能证明 Android 23 兼容。
- 红绿日志与临时基线适配说明保存在 `evidence/B-review-r2/`。

## C 批 HLS/直链引擎（进行中，2026-12-03 返修验证）

- 新增 `HlsManifestTest` 覆盖 master 最高带宽/同带宽分辨率、同源 query 继承、MEDIA-SEQUENCE、AES-128 key/IV、MAP、连续 BYTERANGE、时长保真及 SAMPLE-AES/非 HTTPS 拒绝。
- `PhoneDownloadWorkerTest.hlsQueueItemMustBeProcessedInsteadOfRejectedAsNotImplemented` 在旧实现上编译成功、因 Worker 发出失败态而非完成态产生行为红；实现后用注入资源夹具写入私有 HLS 离线包并验证本地 manifest 与 segment。
- 回归：`PhoneDownloadWorkerTest.hlsQueueItemMustBeProcessedInsteadOfRejectedAsNotImplemented`（旧实现 HLS 行为红，修复后离线目录+Media3 HLS parser接受）；`hlsWorkerDecryptsAes128SegmentsIntoLocallyPlayablePlaylist`（AES-128解密与时长保持）；`hlsPackageCanBeOpenedAsAnOfflineMediaPlaylist`（真实 H.264 TS fixture打包并用同一 Media3 HLS parser解析；fixture来源`Tests/fixtures/avc-720.ts`，无音频轨）；`hlsWorkerStopsAfterThreeTransientRetriesAndRecordsFailure`（四次总尝试即失败）；`workerSendsRangeAndCommitsOnlyValidatedPartialResponse`、`directTransferResumesFromExistingPartialOnlyAfterValid206Range`（Range）；`pausingDirectTransferDisconnectsActiveNetworkAndKeepsQueuePaused`、`cancellingDirectTransferDisconnectsActiveNetworkAndMarksCancelled`（门闩控制暂停/取消断网）；Queue `activityHandleDoesNotResetServiceOwnedRunningTaskButServiceStartupRecoversIt`（进程恢复责任隔离）；Integration `phoneManifestDeclaresForegroundDownloadService`、`foregroundDownloadServiceBuildsOngoingDownloadNotification`、`startedForegroundServiceCompletesQueuedHlsWithoutActivityWorker`（Service独立执行已落盘队列）。
- HLS 解析回归：master最高带宽/同带宽最大面积、query继承、MediaSequence、AES-128 IV、MAP、BYTERANGE、拒绝SAMPLE-AES、非identity KEYFORMAT、LL-HLS PART和明文子资源；新增`cancelledHlsFetchDoesNotRetryAfterGenerationBecomesInvalid`、`transientHlsResourceFailureIsRetriedAtMostThreeTimes`、`hlsRangeRequiresExact206ContentRangeAndBodyLength`。
- 最终本地验证（2026-12-02 16:07）：Phone JUnit/Robolectric **86/86**，fail/error/skip 0；Phone lint 0 errors；TV Java compile通过。所有Gradle与FFmpeg/ffprobe命令均通过`C:\Users\kenzh\hark_tasks\memcap.py 2048`限制内存。播放夹具为真实 H.264 1280×720 TS，单视频样本无音频轨；输出按`.ts`保存、本地清单由Media3 HlsPlaylistParser解析，静音FFmpeg `-an` 对本地manifest完整解码退出0。日志`evidence/C-phone-full-review-candidate.log`、`C-phone-lint-review-candidate.log`、`C-tv-compile-review-candidate.log`、`C-playback-package-final.log`、`C-playback-decode-final-2.log`。
- C 首审返修新增回归：`PhoneDownloadIntegrationTest.deleteServiceRejectsTraversalAndMissingTaskWithoutTouchingVictim`、`serviceDeleteUsesStoredTaskPathAndPreservesAnotherTasksFile`、`deletionRefusesSymlinkWithoutFollowingIt`、`deletingCompletedHlsTaskRemovesWholePackageDirectory`（删除只按已存任务路径、越界/缺任务/符号链接拒绝、已完成HLS包目录完整清理）；`PhoneDownloadWorkerTest.pauseResumeWaitsForOldHlsResponseAndRejectsItsLateBytes`（暂停/恢复generation串行与迟到响应隔离）；`cachedHlsSegmentsAreCountedWhenRecoveringMissingManifest`（缓存段恢复计数与最终包大小）；`HlsManifestTest.shortHexIvIsLeftPaddedToAes128Width`、`rejectsUnsupportedMapChangesAndDiscontinuitiesInsteadOfCorruptingOfflinePackage`、`hlsRangeUsesProductionHttpValidationAndReadsOnlyValidatedBody`。修复前新增IV与MAP/discontinuity用例在89项基线中失败，返修后上述用例通过。Windows Robolectric 不允许创建真实symlink，本条通过注入symlink判定器覆盖拒绝路径；Android生产仍用`Os.lstat`。
- C 首审返修本地最终门禁（2026-12-03，MAP版本返修前）：Phone Robolectric **95/95**，fail/error/skip 0，`evidence/C-rework-phone-full-final-r2.log`；Phone lint **0 errors**（9 warnings），`evidence/C-rework-lint-final-r2.log`；TV Java 编译通过，`evidence/C-rework-tv-compile-final-r2.log`。此前使用 `Tests/fixtures/avc-720.ts` 的H.264 1280×720样本做FFmpeg `-an`静音完整视频解码，`evidence/C-rework-decode-final-r2.log`。这些是MAP协议版本返修前证据。
- C MAP版本返修后重新门禁（2026-12-03）：Phone Robolectric **95/95**、fail/error/skip 0；Phone lint通过（0 errors）；TV Java编译通过。重新输出`evidence/C-rework-phone-full-final.log`、`C-rework-lint-final.log`、`C-rework-tv-compile-final.log`、`C-rework-decode-final.log`。Media3 HLS parser 回归现在使用含 `EXT-X-MAP` 的离线包，断言protocol version≥5与MAP保留；另对同一H.264 1280×720 TS输入执行ffprobe及FFmpeg `-an`静音完整解码退出0。测试/解码经`C:\Users\kenzh\hark_tasks\memcap.py 2048`执行。此为本地JVM/Robolectric与媒体解码验证，不是Android真机播放或前后台实证。
- 仍需设备/系统层验收：真机通知授权弹窗与 Android FGS 实际后台持续、操作系统杀进程后的服务重启和真实片源Range兼容；本地测试覆盖数据库恢复/本地HTTP模拟，不是远端服务器/真实Android前后台实证。本轮未操作手机/云测/模拟器。


- C复审增量（2026-12-03）：完成态 HLS 下载的存储路径为包内 `index.m3u8`。删除任务现按可信任务记录识别其 `hls-<id>` 包目录并递归删除，拒绝不安全路径；新增 `PhoneDownloadIntegrationTest.deletingCompletedHlsTaskRemovesWholePackageDirectory`。旧实现红、修复后绿分别见 `evidence/C-rework-delete-hls-package-red.log`、`evidence/C-rework-delete-hls-package-green.log`。
- C复审第二增量（2026-12-03）：生成包含 `EXT-X-MAP` 的离线媒体清单时声明 `EXT-X-VERSION:5`，无 MAP 时仍声明版本3；扩展 `PhoneDownloadWorkerTest.hlsPackageCanBeOpenedAsAnOfflineMediaPlaylist` 让真实 H.264 TS 离线包带 MAP，并断言 Media3 解析后的协议版本至少为5、MAP 标签保留且媒体段可解析。旧实现测试红、修复绿见 `evidence/C-rework-map-version-red.log`、`evidence/C-rework-map-version-green.log`。
- C复审第三增量（2026-12-03）：`HlsDownloadEngine.resource()`现对segment、AES-128 KEY、MAP统一限制为播放清单同源（scheme/host/effective port一致），仍允许同源相对资源继承playlist query。`HlsManifestTest.rejectsCrossOriginHttpsSegmentsKeysAndMaps`覆盖三个跨源类型及同源query行为；旧实现红、修复绿见`evidence/C-rework-cross-origin-red.log`、`evidence/C-rework-cross-origin-green.log`。返修后Phone Robolectric共6份JUnit XML **96/96**，fail/error/skip均0；Phone lint 0 errors/9 warnings；TV Java编译通过；静音H.264解码/Media3 MAP解析证据见`evidence/C-rework-decode-final.log`，最终门禁日志为`C-rework-phone-full-final.log`、`C-rework-lint-final.log`、`C-rework-tv-compile-final.log`、`C-rework-decode-final.log`。所有Gradle/ffprobe/ffmpeg均使用memcap 2048MB、指定JDK17和Gradle8.11.1；尚未完成固定审核开发二复审。
- C复审第四增量（2026-12-03）：`PhoneDownloadWorker.privateTarget()`先检查 Downloads 根自身不是符号链接，再基于canonical path做目标边界校验；递归删除每次进入/离开子目录及删除前重新验证根路径不变且根/祖先仍非符号链接，降低根目录替换竞态风险。新增 `PhoneDownloadIntegrationTest.deletionRefusesDownloadsRootSymlinkWithoutTouchingItsContents` 与 `deletionRechecksDownloadsRootDuringTraversal`。旧实现红（同一测试类16项中这两项失败），修复后该类16项全绿，日志`evidence/root-symlink-red.log`、`evidence/root-symlink-green.log`。Windows Robolectric 未创建真实符号链接；由注入判定器模拟根本身为symlink及遍历中途变为symlink，验证拒绝/不删目标文件。真实Android `Os.lstat` 行为和并发文件系统竞态仍未在设备实证；多次路径检查是best-effort，Java File API没有原子openat式防竞态保证。本轮未跑云CI、模拟器或手机。

## 0.1.22 code33 对齐 iOS build31：下载全部失败（2026-12-14）

- **现象**：后端改「先回答、后校验」后安卓下载全挂：bootstrap 拷贝要求 verified===true；原生解析器要求 kind 必须是 hls，官方 mp4 线（今天是太阳雨 1080P-官方V 等）全被 unsupported_kind 拒；HLS 跨域分片被同域策略拦；媒体请求无浏览器 UA/Referer 容易被 CDN 403；HLS 产物留 index.m3u8 包而非单文件。
- **修复**：差异表见 `android/ALIGN_IOS_0122.md`。
  - bootstrap：`scripts/sync-android-bootstrap.mjs` 以 iOS AppBootstrap.js 为正本生成安卓副本（21 处安卓补丁全在脚本里），`--check` 卡漂移；禁止手改安卓副本。
  - 解析器：去 verified 硬门（记真实值）、kind 同时收 hls/mp4、.m3u8 链接归一为 hls、站点自身页面 URL 拒绝；未校验时探针（Range GET / 清单 #EXTM3U），402/403/404 或清单取不到才带 strict=1 重解析一次，探针不确定按原地址入队。队列 enqueue/retry 同步去掉 verified 门槛；isValidUrl 去扩展名要求、保留 .html 页面拒绝。
  - HLS 跨域：`DownloadAddressPolicy.child()` 只再验子资源自身（https/公网域名/默认端口/无用户信息）；内网拦截与 Clash fake-IP 放行不变。
  - 请求头：mp4 与 HLS 清单/分片/密钥统一浏览器 UA（WebView 默认 UA，取不到用兜底浏览器 UA）+ Referer 站点源 + Accept-Language，规则照 iOS mediaRequestHeaders。
  - HLS 产物：init+分片按序合成单文件「剧名 第X集.mp4」并删临时目录（照 iOS finalize）；旧 hls-<id>/index.m3u8 记录在离线播放（按扩展名选 MIME）、删除整包、分享不可单文件上保持兼容。
  - 版本 0.1.22 code33。
- **测试**（先红后绿，红测提交在修复之前）：新增 `PhoneAlign0122Test`（未校验放行/探针 strict/跨域/请求头/单文件合成）与 `bootstrap-sync.test.mjs`；行为变更同步更新的旧断言：`PhoneBuild32Test` 两条日志用例改接受断言、`PhoneDownloadIntegrationTest` 拒绝清单去掉 verified/mp4 两项（其余串集断言保留）、`PhoneDownloadQueueTest` 非法入队清单去掉 verified 项、`PhoneDownloadFailureTest` 跨域用例改允许+http 拒绝、分片 502 原因改 iOS 句式（清单 502 仍原句）、`PhoneCdnDownloadTest` 跨域用例与单文件产物断言、`HlsManifestTest` 跨源用例改接受断言、`PhoneDownloadWorkerTest` 四处包结构断言改单文件。最终本地全量：Phone Robolectric **171/171**、lint 通过、TV Java 编译通过；Node bootstrap 同步测试 2/2。
- **验证边界**：本地 JVM/Robolectric + Node 夹具 + 本地签名打包；真机自测（S20：太阳雨 mp4 批量 3 集、火旺 HLS 2 集、未校验剧 2 集、飞行模式离线全屏、热门在线 5 部）见交付记录，截图存 evidence。

- **审核返修（探针重定向校验，2026-12-14）**：审核开发指出 `PhoneDownloadResolver.probeTentativeUrl` 对未校验来源开启自动重定向、重定向目标未重新校验的 SSRF 隐患。修复：关闭自动重定向改为手动逐跳跟随（最多5跳），每跳先过 `DownloadAddressPolicy.host`（HTTPS/公网域名/默认端口/无用户信息），真实连接再校验每个 DNS 地址的公网性（内网/回环拦截、Clash fake-IP 放行照旧）；非法目标判明确不可用走 strict 重解析一次且不发出该跳请求，合法跨域 HTTPS 跳转正常跟随判定。新增红测5条（修复前全红，提交 `1b47efe`）：`tentativeProbeDoesNotFollowRedirectToLoopbackAndReResolvesStrict`、`tentativeProbeRejectsPrivateNonDefaultPortAndUserinfoRedirects`、`tentativeProbeFollowsValidatedHttpsRedirect`、`tentativeHlsProbeFollowsValidatedRedirectToPlaylist`、`tentativeProbeStopsRedirectLoopAndReResolvesStrict`。全量 Phone **176/176**（原171+新增5），lint 与 TV 编译通过，Node bootstrap 同步 2/2；phone 源码已无 `setInstanceFollowRedirects(true)`。

- **审核二轮返修（DNS 校验与连接绑定，2026-12-14）**：审核开发指出探针先 `InetAddress.getAllByName()` 预查、再由 `HttpURLConnection` 独立二次解析连接，存在 rebinding TOCTOU（首次答公网、连接时改答回环/内网即可绕过预查）。修复：探针生产路径改 OkHttp 且关闭自动重定向，`validatingDns` 只解析一次、逐个校验公网性后把同一批地址原样交给连接器，连接不再二次解析；不设置自定义 hostnameVerifier，TLS 证书仍按原域名校验。DNS 答案含非公网地址（含混答）抛 `DeniedAddressException`，探针判明确拒绝走 strict 一次且不发出连接。新增红测 3 条（修复前测试提交 `6218d41` 编译红，缺 `validatingDns`/`setTestProbeFallbackDns` 接缝）：`validatingDnsReturnsExactlyTheValidatedAddressesAndResolvesOnce`、`validatingDnsRejectsPrivateAnswersBeforeAnyConnection`、`tentativeProbeReboundToLoopbackDnsNeverConnectsAndReResolvesStrict`。全量 Phone **179/179**（fail/error/skip 0，原 176+3）、lintPhoneDebug 与 TV 编译通过、Node bootstrap 同步 2/2。

- **S20 真机验收返修（0.1.23/code34，2026-12-15）**：code33 在 S20 上四项不通过。先红测提交 `d92f1f9`（4 条新 Java 用例在旧码上失败：两条节流断言 + 两条 ConcurrentModificationException 精准复现）。
  - **下载极慢**：`PhoneDownloadWorker` 直链循环每块都 writePartialMetadata（含 fsync）+ queue.progress（SQLite）+ new JSONObject + emit 主线程，且每块调 isRunning() 全表 snapshot。改为：partial 元数据只在响应头后写一次；进度写库/emit 节流到 ≥500ms 或 ≥1MB；传输中只查便宜的本地状态，isRunning 全表查只在节流点；`BufferedOutputStream`，只在完成时 flush+sync；暂停/失败/中断时强制刷一次进度。HLS 分片缓存去掉逐片 fsync（最终合成文件仍统一 sync）+ 缓冲写；Worker 侧 HLS 进度回调同样节流。
  - **暂停闪退**：`disconnectActive` 在同步集合上无锁迭代，disconnect 触发 closed() 并发 remove → ConcurrentModificationException（`PhoneDownloadWorker.java:178`）。改为锁内快照、锁外逐个 disconnect；`close()` 同样处理。
  - **闪退后黑屏**：进程崩溃后系统用旧 Bundle 拉起时 `restoreState` 可能恢复到永不 commit-visible 的页面。加 restore 看护：8 秒没见到页面可见就回首页；另加 `onRenderProcessGone` 回首页重载。无真机复现，未验证项如实保留。
  - **在线 HLS 全挂**（`src/pages/player.js`，网页端共用、未部署）：旧逻辑只看 canPlayType，S20 WebView 158 回 'maybe' 走了 Chromium 原生 HLS 并报跨域 Range 错误。改为有 MediaSource 且非 Apple 平台优先 hls.js（`shouldPreferHlsJs` 纯函数在 `src/player-policy.js`），hls.js 不支持时回落原生；iOS/Safari 保持原生老行为。
  - **下载页**：已下载行 `.ip-epbody` 无不透明背景，红色删除键一直透出（任务行早修过同款）——补背景（含浅色主题）；左滑行触摸新行时复位其他行、竖滑中止时复位当前行；「已使用」只算了网页存储（navigator.storage.estimate），改为网页用量 + 片库已下载字节之和；连点第三集没反应——安卓路径原本没有乐观行且原生快照整表替换，刚点的集在快照轮到它之前消失。安卓批量路径补 pending 乐观行，新增 `mergeSnapshotTasks`：快照未包含同集时保留 5 分钟内 pending 行，包含后不重复，过时行丢弃，墓碑集不复活。以上 bootstrap 改动在 iOS 正本、安卓经同步脚本生成（快照补丁锚点随之更新）。
  - **验证**：全量 Phone **183/183**（179+4）、lint、TV 编译通过；Node 根目录 157/157、bootstrap 同步 2/2、安卓 download-ui 12/12（含新增 6 条）、iOS bootstrap 80/80。版本断言仅数值迁移 0.1.22/code33 → 0.1.23/code34。未跑云端 CI；S20 真机速度（≥5MB/s、CPU<40%）、HLS 起播、暂停不崩的真机复验待 Hark 执行，top 截图同待。

- **code36 S20 验收返修（离线播放 / 删除键常驻 / 已使用不刷新，0.1.25/code36，2026-12-15）**：code35 在 S20 上下载提速、暂停、黑屏恢复通过，剩三项。先红测提交 `f18da37`（Java 3 条在旧码上断言红：playLocal/外部播放无启动、桥接拒绝；JS 3 条红：轻点 8px 漂移被吸开、编辑开关不存在、渲染不重算容量）。
  - **离线播放**：根因是安卓桥从未声明 `playLocal`/`openInOtherPlayer`，同步补丁的动作门把两条路都拦掉（行点击被吞、外部播放拦下），已下载行点了没反应。修法照 iOS 的 `playLocal` 契约：桥（bridge.js、PhoneActivity 动作表与校验、注入声明）新增两个动作；`PhoneActivity.findDoneDownloadByPath` 只认已完成任务的真实路径/文件名（相对路径 Downloads/文件名拆出文件名对原生任务核对，两边分隔符归一），对上后用任务 id 拉起既有原生离线播放器 `PhoneOfflinePlayerActivity`（即 E 批那台：横屏全屏、拖进度、按剧+集记住位置、上一集/下一集、九档倍速，mp4 与旧 HLS 包 .m3u8 都走它的本地校验清单）；找不到就提示「这一集的文件已经不在了，请重新下载」（与 iOS 文案一致）。外部播放按任务真实路径走 FileProvider + ACTION_VIEW 并带只读授权，老 HLS 清单包不可单文件分享时提示「这个文件无法用其他播放器打开」。网页端 player.js 的在线 HLS 修复仍未部署，未碰。
  - **删除键常驻**：「编辑」按钮此前只弹提示。改为真编辑模式：`setMineEditing` 给我的下载页加 `mine-editing` 标记（按钮变「完成」），CSS 让该页所有行滑开露出删除键（内层 position:relative/z-index 盖住删除键，平时绝不透出）；左滑吸开加 40px 门槛——没滑够就是轻点，复位关上，不再把红键留在那里；滑完的同一次点击用 600ms 时间戳吞掉，编辑时点行不播放，杜绝误触。安卓任务行的暂停/继续/重试按钮此前没样式且挂在行外（内层之下露出删除条），改为挂进内层并补 `.ip-dl-control` 样式，随内层一起滑。
  - **已使用不刷新**：`renderMinePage` 末尾补 `storageText()`——进入页面、下载完成、删除后每次渲染都重算「网页用量+片库已下载字节」，不再停在打开页面那一刻的 2447.3 MB。
  - **未碰**：code34/35 已验收的下载节流（500ms/1MB、BufferedOutputStream、完成时一次 fsync）与暂停锁内快照原样保留；不合 main、网页未部署。版本断言仅数值迁移 0.1.24/code35 → 0.1.25/code36（方法名与其它断言保留）。
  - **验证**：JS 新增 3 条转绿、既有 download-ui/bootstrap-sync 全绿；iOS bootstrap+downloadQueue **94/94**；Node 其余套件 151/156 通过，5 条 coverPathGuard 因本机 Windows 无符号链接权限 EPERM 未执行（套件在环境检查处自停，与本次改动无关，该文件未触碰）。Phone 全量首跑 188 例中新增外部播放 1 例 launch 为空失败，同代码重跑 **188/188** 全过（未定位到确定性复现，如实记此条）；lintPhoneDebug、TV 编译通过。桌面包 `zhuiju-phone-0.1.25-code36.apk` 与往版同一调试签名证书（signingConfigs.debug，code31/35 同源），可覆盖安装；S20 真机离线播放（mp4 + HLS 离线包、横屏/拖进度/续播位置）、删除键平时不露、编辑全露、「已使用」随下载完成刷新待 Hark 验收。

- **code36 审核返修（旧 HLS 包行播不了 + 清单名串集，0.1.25/code36，2026-12-15）**：审核开发指出两条阻断——① 旧 HLS 包路径 `…/files/Downloads/hls-<任务id>/index.m3u8` 被 `relativeDownloadPath()` 转空串（只取最后文件名 index.m3u8 拼不出包路径），行被禁用；② `PhoneActivity.findDoneDownloadByPath` 按末尾文件名匹配，多个包都叫 index.m3u8 会串到第一集。先红测提交 `2fe1f5a`：JS 两侧（安卓 files 形 + iOS Documents/相对形，均断言红转空串）、Java 新增两集旧 HLS 包点第二集须开第二集且裸 index.m3u8 不猜集。修复：bootstrap 正本 `relativeDownloadPath` 只认下载根下 `hls-<id>/index.m3u8` 整段包路径（id 段 `[A-Za-z0-9][A-Za-z0-9._-]*`，根外同形路仍空串、普通子目录仍不认），安卓经同步脚本补丁认 `/files/Downloads/…` 同形（现 22 处补丁，`--check` 过）；Java 改精确匹配——任务绝对路径与入参相等、或截到 `/Downloads/` 的相对尾巴与入参整段相等、或包文件夹名 `hls-<id>` 与任务 id 对上且任务尾名是 index.m3u8 才认，裸文件名兜底只剩唯一匹配且共享清单名永不兜底。iOS 原生未动：iOS 自 build32 起只写合成单文件 mp4，没有 hls-<id> 包记录，JS 正本的包路径识别只为共享契约与安卓旧记录。版本仍 0.1.25/code36（未交付版本号不变），桌面包已用修复版重打覆盖。验证：Phone 全量首跑 189 例中 `webViewExternalPlayMessageOpensSystemPlayerForDoneFile` 一例 launch 为空失败（与 code36 首跑同一间歇用例、定向类跑全过），同代码重跑 **189/189**（fail/error/skip 0）；lintPhoneDebug、TV 编译通过；iOS bootstrap+downloadQueue **95/95**（94+新1），安卓 JS 16/16、bootstrap 同步 `--check` 过。S20 真机旧 HLS 包点播待 Hark 复验。

- **code37 S20 真机返修（离线播放全部行被拒 + 播放器界面对齐 iOS，0.1.26/code37，2026-12-15）**：code36 在 S20 上删除键、已使用容量两项通过，离线播放 5 行（mp4 与旧 HLS 包）全报「无法离线播放：本集文件缺失或尚未完成」，同一行外部播放正常。先红测提交 `2a46d5b`（6 条新 JVM 用例在旧码上全红）。
  - **根因（排除法钉死）**：能进播放器说明行点已匹配到已完成任务；外部播放正常证明文件存在、`isShareableCompletedFile` 的规范路径包含与扩展名门全过；`allowedFiles` 里只剩第一道 `requirePrivateFile`。其前四项（根存在、文件存在、非空、规范路径在 Downloads 内，与外部播放共用或同源）都过，唯一剩下的是它末尾的符号链接检查：从文件绝对路径一路 `getParentFile()` 走到根目录，Downloads 之上的每一级（`/data/user/0`、`/data/data`、`/data` 等系统拼写）都参与判定。JVM 单测用假 SymlinkChecker 只答文件本身、临时目录上级无链接，所以测不出来。修复：链接检查只管到 Downloads 根（含根本身）为止——根停在 `root.getParentFile()` 不再往上；根内文件/中间目录是链接仍拒，根本身是链接仍拒，规范路径包含检查与「只读清单内文件、拒绝 http/清单外文件」的本地数据源不变。错误文案拆开真因：缺失/为空/不在下载目录内/符号链接/不支持格式/清单不完整各自一句中文，不再统一报「缺失」；`load()` 剔行时 `Log.w("ZhuijuOffline", id+kind+path+异常)`（Release 同样输出，无 DEBUG 门），拒绝原因按任务 id 留存给播放器打开失败时原样显示。
  - **播放器界面对齐 iOS `OfflinePlayerViewController`**：原来是标题一行 + 视频 + 一列系统灰色 Button（「播放/暂停」还换行）。改为视频区上叠加控制层：顶栏半透明黑底（返回 ‹、标题「剧名 · 集名」、画面模式默认/拉伸/平铺三档、全屏图标），底部半透明黑底（倍速、上一集/下一集、选集一行；播放/暂停图标 ❚❚/▶、已播时间、绿色进度条、总时长一行），控件全是透明底白字 TextView 字形而非系统 Button；点视频区显示/隐藏控制层，播放中 4 秒自动收起，暂停或拖进度时保持显示，拖动进度即 seek 并存位；横屏全屏、按「剧+集」记住位置、九档倍速 0.5–3x、选集/上下集、竖屏下方已下载集列表保持原有行为（原有 tag 与测试契约保留）。外部播放、删除键、已使用未动；已验收下载提速与暂停锁内快照未动。
  - **仪器测试**：新增 `androidTestPhone/PhoneOfflineRealFilesTest`（真机/模拟器真实 filesDir，`connectedPhoneDebugAndroidTest`）：真 mp4 行、旧 HLS 包行各从「我的下载」点行能开始播放（假引擎接住 load、错误栏为空）、Downloads 内真符号链接（指向 filesDir 下包外文件）仍被拒。模拟器 apu-test（API 34）实跑 **3/3**；首跑 1 红是断言文案过严（实际被「不在下载目录内」先拦下，属预期拒绝），放宽断言后全过。S20 真机飞行模式点播、横屏观感仍待 Hark 验收（本轮手机通道无在线设备，未在真机上跑）。
  - **验证**：Phone JVM 全量首跑 195 例中 `webViewExternalPlayMessageOpensSystemPlayerForDoneFile` 一例 launch 为空（与 code36 两轮记录同一间歇用例，定向跑全过），同代码第三次全量 **195/195**（fail/error/skip 0）；lintPhoneDebug、TV 编译、PhoneDebugAndroidTest 组装通过。版本断言仅数值迁移 0.1.25/code36 → 0.1.26/code37（方法名与其它断言保留）。未合 main、网页未部署。

- **code38 S20 真机返修（底部控制条不可见 + 手动全屏被竖直角度退出，0.1.27/code38，2026-12-15）**：code37 离线播放本体已通，但底部控制条在 S20 上只剩一条灰色空条（竖屏横屏皆然，不能暂停/拖进度/看时长），竖着拿手机点「全屏」约 3 秒后自动退回竖屏。先红测提交 `85a2f1e`（JVM 2 条 + 仪器 2 条在旧码上全红；仪器测试在 apu-test 模拟器实测的 bounds 链：stage 1080x608、controls 子层依次为顶栏 124px、spacer 0px、错误条 69px、bottom 1080x608@193，其内 rowTop 1080x608、rowMain 1080x0@608（绝对位置 801px，已溢出 608px 的舞台被裁剪），播放键 116x0）。
  - **底部条根因**：`bottom` 与 `rowTop` 用 WRAP 高、控件事后用 removeView/addView 重排（重加时权重参数丢失），真机 LinearLayout 测量把 bottom/rowTop 量成整层高（608px），rowMain 被挤成 0 高并顶到舞台之外；JVM/Robolectric 此前没量 bounds 所以测不出来。修复：bottom 固定 dp(96)、rowTop/rowMain 各固定 dp(48)、SeekBar 高 dp(44)，播放键/进度/时钟/总时长从一开始就按最终顺序入行（不再 removeView 重排）；空错误条平时 GONE（出错才显示），不再常驻占高。
  - **手动全屏根因**：`onDeviceAngle` 见竖直角度就无条件退全屏；点「全屏」后传感器仍报竖直（旋转锁生效需要时间），约几秒内被自己退出。改为分手动/自动：新增 `manualFullscreen` 标志——点全屏按钮进入的手动全屏只在用户再点退出全屏或返回时退出，竖直角度与配置变化都不再退出；只有物理竖转横的自动全屏才随设备转回竖屏退出。退出锁（manual 退出后须先回竖直才允许下次自动进）与自动进逻辑保持原样，标志随 savedState 存活重建。
  - **测试**：JVM 新增 `bottomRowControlsAreLaidOutWithNonZeroHeightInPortraitAndFullscreen`（手动 measure/layout 后断言播放键/进度条/时钟及底部行在 1080x1920 与 1920x1080 下均可见且高>0、进度宽>0，拖到中点引擎 seek 到 60000）与 `manualFullscreenStaysFullscreenWhileDeviceAngleStaysPortrait`（点全屏后连报 0/10/350 度仍保持全屏且方向锁不变，返回退出后退出锁仍防立即重进、回竖直后转横仍能自动进）；仪器测试新增 `bottomControlsVisibleWithHeightInPortraitAndLandscapeAndSeekWorks`（真机/模拟器真实布局下 isShown 且高>0，竖屏+横屏全屏各断言一遍，暂停后拖进度到 60% 引擎 seek 到 72000 再续播）与 `manualFullscreenStaysFullscreenWhileDeviceAngleStaysPortrait`。修复前 4 条全红（播放键 116x0、手动全屏被竖直角度退出），修复后 JVM 播放器类与仪器测试全绿。seek 回调在测试中经 AbsSeekBar 字段反射取回（无公开 getter），断言的是引擎真实 seek 值。
  - **未碰**：离线校验修复（Downloads 根内符号链接范围与 ZhuijuOffline 日志）、删除键、已使用、下载提速（500ms/1MB 节流、BufferedOutputStream、完成时一次 fsync）、暂停锁内快照、外部播放均未动；版本断言仅数值迁移 0.1.26/code37 → 0.1.27/code38。
  - **验证边界**：本机 JVM/Robolectric 全量 197/197（新增 2 条；中间两跑各有 1 例 `webViewExternalPlayMessageOpensSystemPlayerForDoneFile` launch 为空，与 code36/code37 记录的同一间歇用例，定向单跑与整类跑均过，第三跑全量全过）+ apu-test 模拟器仪器测试 5/5 + lint/TV 编译；S20 真机（竖屏小窗与横屏全屏的播放/暂停、拖进度、手动全屏保持、退出再进续播、飞行模式 mp4+HLS 各一集）仍待 Hark 验收，本轮手机通道无在线设备、未操作真机。未合 main、网页未部署。

- **code39 S20 真机返修（离线播放时间无分隔且竖屏被裁，0.1.28/code39，2026-12-15）**：code38 的底栏/拖进度/全屏保持/续播/已使用在 S20 上全过，只剩时间文字：已播与总时长是两个相邻 TextView、没有分隔也没有固定宽度，真机显示成「26:0752:43」「30:3146:22」，竖屏右边还被裁。先红测提交 `2495420`（JVM 2 条断言红：无 `timeLabel`、clock 文案无「 / 」；仪器 1 条新增，同样断言红）。
  - **修复**：合并成一个 `offline-clock` 文本；新增 `timeLabel(positionMs,durationMs)`——格式「26:07 / 52:43」，总时长 ≥1 小时时两边都带小时位「1:02:03 / 1:10:00」，总时长未知（≤0，含 Media3 TIME_UNSET）显示 `--:--`；单边组件 `timeComponent` 统一处理负数。clock 按最长格式「0:00:00 / 0:00:00」的实测字宽固定宽、单行不换行、右侧留 dp(10) 安全边距，SeekBar 用剩余宽度。`MediaEngine.duration()` 不再把 TIME_UNSET 抹成 0（拖进度仍以 >0 为门，未知时长不 seek）。
  - **测试**：JVM 新增 `timeLabelFormatsPositionAndDurationWithSeparatorHoursAndUnknownTotal`（0、<1 分钟、26:07/52:43、>1 小时、未知总时长 -1/0）与 `clockShowsCombinedTimeWithSeparatorAndFitsLongestFormatInPortraitAndLandscape`（竖/横屏下 clock 固定宽 ≥ 最长格式字宽、单行、左右在屏内、右内边距>0，并回放未知时长与小时格式）；仪器测试新增 `clockShowsCombinedTimeWithSeparatorAndIsFullyOnScreenInPortraitAndLandscape`（apu-test 模拟器真实布局：竖屏与横屏全屏各断言文案「26:07 / 52:43」、isShown、宽≥最长格式、右界在窗口内、不换行，旋转后等布局稳定再断；测试内截 `clock-portrait.png`/`clock-landscape.png` 存 evidence/code39）。
  - **未碰**：code38 已过的底栏固定高、拖进度 seek、手动全屏保持、续播、离线校验（符号链接范围与 ZhuijuOffline 日志）、删除键、已使用、下载提速、暂停锁内快照均未动；版本断言仅数值迁移 0.1.27/code38 → 0.1.28/code39。
  - **验证**：Phone JVM 全量首两跑各 1 例 `webViewExternalPlayMessageOpensSystemPlayerForDoneFile` launch 为空（与 code36–38 同一间歇用例，定向跑过），同代码第三跑全量 **199/199**；lintPhoneDebug、TV 编译通过；apu-test 模拟器仪器测试 **6/6**，截图（竖/横）时间完整可读。手机通道无在线设备、未操作 S20 真机，竖横屏时间完整显示仍待 Hark 真机复验。未合 main、网页未部署。
