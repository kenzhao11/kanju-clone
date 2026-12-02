# Android Phone 对齐 iOS build30：阶段1执行计划

## 授权与边界
Ken 2026-12-01 15:15 北京时间确认阶段0提交56a07c6，批准A→F分批实施，每批本地红→绿、固定审核开发二通过才下一批。仅指定worktree/feat/android-align-ios-b30；不改原仓库现场、iOS、TV、网站、Worker、后端，不合main。禁云CI、模拟器与手机操作；真机Hark验收。

## 已裁定
- 在线倍速完全对齐iOS九档设置、kj-speed立即应用/播放恢复；移除Android额外五档全屏UI，旧九档内值保留；离线九档。
- HLS最高带宽、同带宽按面积，无画质选择/720P假控件。
- 首次开始下载才请求一次通知权限，拒绝继续，接受Android前台服务系统差异。
- 仅iOS仓库图标做桌面adaptive/mipmap，BRAND_LOGO应用内复用，不新增启动页。
- 在线不改视频节点/比例；离线fit/stretch/zoom。返回：弹层→全屏→网页→首页退后台。
- WebViewCompat.addWebMessageListener，来源/主frame/导航代次验证；不支持即禁原生能力，不回退JavascriptInterface。
- Phone 0.1.19/code30；既有debug.keystore证书AD:73:95:39:E1:4F:C0:00:8E:E4:AB:60:75:36:5A:E3:60:80:FE:2D:9C:50:FF:35:59:5A:02:F9:75:2A:A3:86，不匹配停。

## 最小架构
保留Java Activity/WebView和现有Media3依赖。Phone assets直接复制iOS AppBootstrap.js（记录原始哈希），Android薄shim只适配宿主桥/返回。Phone原生单独来源门、下载队列/存储/前台服务、片库和离线播放器，避免触及TV公共行为。测试沿既有JUnit/Robolectric，实际WebView来源/解码/后台限制留设备验收，不能冒称单测证明真机行为。

## 批次与验收门
- A 注入/桥接/访问安全与九档倍速：本地Robolectric来源拒绝矩阵、导航门/过期、unsupported关闭；复用iOS脚本；替换旧五档UI/首页finish测试（Ken明确变更行为使其过期，不跳过旧测试，迁移为反向断言）。版本/图标留F。固定审核通过才B。
- B 下载页面/持久任务：六格、单集校验/幂等、持久状态/命名、暂停重试删除；固定审核。
- C 直链/HLS引擎：本地HTTP夹具、Range/恢复、AES128/MAP/BYTERANGE/主清单/query/并发4/重试3、前台服务；固定审核。
- D 原生片库/封面/删除/分享：私有路径安全、真实空间、左滑/分组/FileProvider；固定审核。
- E Media3离线：本地可播单、九档速度、三种比例、进度/方向/切集；固定审核。
- F 图标/版本/签名/全量验证：Phone Gradle测试/lint/assemble及TV兼容编译，原目录/iOS/TV差异检查，证书核验，APK SHA256和真实通过数；固定审核后交Ken/Hark。不合main。

## B 批实施设计（2026-12-01）
- A 固定增量复审30e2b10a已通过，锚点cd0192d。B使用Phone独立SQLiteOpenHelper（事务+showId/epKey唯一键），不增加TV公共依赖；原生记录是唯一事实源。
- 分离任务持久层与C传输引擎。B先实现入队/快照/暂停/恢复/取消/重试/墓碑/代次校验；进程重启将旧running对账为paused，不假装仍在后台传输。
- 下载地址不信网页URL：只向固定本站/api/play重新解析，并核showId/idx/verified/kind、HTTPS和非网页扩展。重试必须重新解析；文件名从剧名/集名生成，不采信路径。
- 下载页面沿用iOS六格；Android取消乐观队列，解析失败回传明确failed。C真实引擎接入并验证前不对用户开放下载动作，防止阶段性假可用。
- B新增Phone Robolectric覆盖持久重开、幂等、事务、暂停/恢复、取消/删除墓碑、过时代次、失败重试与固定来源解析；先红后绿，不动A旧断言。

## B 固定审核首轮返修（2026-12-01）
- 审核75405ffa不通过：重试在主线程解析；API23–25删除使用API26 nio；Activity退出后解析/传输回调可能访问已关闭队列。已读实际源码确认路径，不进入C。
- 最小设计：解析器仅增加可替换的实例调用接缝（默认仍原静态解析，无行为变化），随后提交并运行行为复现测试；批量/重试统一后台执行，销毁门与持久化互斥；Worker停止门覆盖全部队列操作和已投递事件，避免队列关闭竞态。
- 删除改用API23可用的File规范路径与android.system.Os.lstat，拒绝链接/目录/目录外路径，不提高minSdk，不放松原删除断言。
- 本轮按已批准计划仅本地Robolectric、Phone lint和TV编译，原始日志/XML进入evidence/B-review-r1/；测试先提交、实现后提交，原固定审核开发二增量复审通过才C。禁云CI/模拟器/手机、main及iOS/TV源码改动。

## C 批设计（2026-12-02）
- 传输实现限定于 `src/phone`，通过可注入 URLConnection 工厂测试；生产只允许 HTTPS、禁止重定向，限制清单/响应大小、设置连接读取超时，失败最多重试3次。generation 校验贯穿暂停/取消/完成回调；Range 续传必须核实 206 与 Content-Range，服务器不支持时如实从零开始。
- HLS 以私有目录离线播放包保存（主/媒体清单、segment、init map、AES-128 key），不伪造单个 mp4。master 选择最高带宽、同带宽按分辨率面积；支持 URI query 继承、EXT-X-MAP、EXT-X-BYTERANGE、AES-128/IV；拒绝明文/越站资源、SAMPLE-AES及未知必需标签。manifest 本地化且相对路径可解析。
- HLS segment 并发上限4、每个资源最多重试3次。取消/暂停须使旧 generation 的晚到回调失效；重启时只对账完整segment，禁止将部分媒体标完成。完成后原子落manifest再提交队列 done。
- 测试先行，原始红绿日志/XML入 `evidence/C-review/`；覆盖直链200/206/416/无Range/错Range、重试、取消、清单解析/主清单选择、query继承、AES-128、MAP、BYTERANGE、并发与重试上限、路径隔离、重启一致性及本地manifest完整可解析。Phone全量、lint、TV Java编译及iOS/TV零差异通过后送固定审核开发二；过审才进入D。

## 状态
2026-12-01 A已获固定复审通过，复审回执30e2b10a；实现锚点cd0192d。B主要实现完成，已送审前最终验证，当前待固定审核：
- `e21f058` 先提交6项Phone下载队列契约测试；`3ff95b7` 删除私有文件测试，`a0df0d1` 来源门测试。`B-delete-red-3.log`/`B-origin-red-2.log` 是行为红测原始Gradle输出。
- `c4b7773` Phone专用SQLite队列核心；当前B最终全Phone XML合计56/56（含42 PhoneActivity + 6 Integration + 6 Queue + 2 PlaybackSpeeds，fail/error/skip均0），最终完整日志`evidence/B-full-green-reviewed.log`；TV Java编译最终日志`evidence/B-tv-compile-reviewed.log`。
- B实现包含SQLite持久队列、固定本站`/api/play`来源校验、逐消息来源门与无正文拒绝日志、六格下载页、我的下载/暂停继续取消重试删除及私有目录直链worker。HLS下载留在C批，当前明确失败提示，不冒称可下载。
- 当前HEAD `c4b7773`，工作区干净；TV与iOS对基线零diff，仓库根目录无`TEST-*.xml`。仅本地Gradle/Robolectric，未跑云CI/模拟器/手机、未合main、未出APK。
以下为A送审前历史：
2026-12-01：A批已提交366767a（测试）、3dd899e（实现）；下载能力门红测50a029b、修复5efe781/56a0bbe，本地40/40。固定审核f993bbcb仍不通过：来源可验证桥不支持时bridge.js不运行，但bootstrap仍注入且把缺Android标记视为非Android。当前只处理该降级路径：新增测试先行提交537692c；未修时按桥接不支持分支断言Android标记与空能力前置，红测失败；实现提交待落地。最终Phone本地Robolectric 40项全过，日志 evidence/A-fallback-red.log 与 evidence/A-fallback-green-1.log。独立于桥接能力注入Android平台标记，能力集按DocumentStart桥脚本是否安装取白名单/空集，bootstrap后加载；审核复审前不进入B。iOS/TV路径相对基线无差异，未触及TV、iOS、后端、main；根目录未留TEST-*.xml。禁云CI/模拟器/手机。不创建/改动自动化。
停止规则按Ken最新澄清：同一个错误连续两种修法均无进展才停止并附完整报错；修正编译错误后的正常重跑不算卡住。


## B 批复审第二轮返修（2026-12-02）
- 固定审核开发二已复审通过，回执`87d7e424-fa43-4073-b5dd-5888371297fe`。旧基线重试线程与销毁竞态均编译成功后因行为断言失败；API23基线 lint/字节码证据成立；iOS相对基线零差异，Android记录归位。
- 提交：测试`0d82678`、复核/证据`1fc6c9d`、文档/Android回归`c8da1e9`、最终验证`b69b5c2`、证据刷新`55a7232`；B前修复提交`d5d79e2`。Phone全量61/61、TV Java编译通过、Phone lint 0 errors/8 warnings。未合main/未打包。
- 已开始C。测试先行提交`41c80f1`；初版实现`c151ab5`。本轮增量尚未提交：Phone前台服务持有下载Worker与SQLite恢复责任；Activity负责工作入队/广播结果和控制转发；直链私有`.part`验证206/Content-Range再续写，暂停断开连接并保留partial；HLS用稳定partial目录、原子写segment及sidecar身份/SHA核验，活动连接受generation与暂停/取消控制，支持AES-128/MAP/BYTERANGE，离线文件按媒体扩展名输出。
- 测试先行：前台Service旧实现行为红`evidence/C-foreground-service-red.log`→绿`C-foreground-service-green.log`；Range辅助/实际Worker回归与暂停断网门闩用例先写后实施。离线 H.264 TS fixture `Tests/fixtures/avc-720.ts` 已生成Media3兼容的本地manifest，并由同一Media3 HlsPlaylistParser解析成功；不等于真实硬解码画面。
- Phone全量 **86/86**（fail/error/skip 0）、lint 0 errors、TV Java compile通过；本轮最新日志`evidence/C-phone-full-review-candidate.log`、`C-phone-lint-review-candidate.log`、`C-tv-compile-review-candidate.log`。所有Gradle与FFmpeg/ffprobe播放验证用`C:\\Users\\kenzh\\hark_tasks\\memcap.py 2048`，播放器测试`-an`静音。Media3 HlsPlaylistParser接受离线清单；独立FFmpeg完整解码退出0，证据`evidence/C-playback-package-final.log`、`C-playback-decode-final-2.log`。
- C首次固定审核不通过（2026-12-02）：报告指出 Service 删除信任网页路径、暂停后恢复跨代执行竞争、HLS 多 MAP/ discontinuity 未保留、短 IV 填充错误、缓存命中后完成大小为零、部分测试/解码证据不足。当前按原问题逐项返修；修复前不得进入D。现阶段真机/系统实际后台与强杀仍未验证；未动iOS/TV源码、未合main/云CI/模拟器/手机/打包。

## C 批返修现状清单（2026-12-03，续接只读核对后）
目标工作树 `C:/Users/kenzh/Documents/worktrees/kanju-android-b30`，分支 `feat/android-align-ios-b30`。续接时HEAD `940092e`；原有测试、实现和计划提交均保留，未重置/暂存丢弃。未跟踪 `evidence/B-review-r1/implementation.patch` 保持未查看、未应用、未提交。C复审新增问题：完成态HLS删除应移除完整包目录；测试先红后绿，见下文。

| 审核项 | 当前证据/状态 | 判定 |
| --- | --- | --- |
| Service 删除不信任网页传入路径，按任务记录删除且缺任务拒绝 | `C-rework-focused-green-1.log` 中初次行为测试失败（21 tests，删除断言行103）；`focused-green-2.log` 后 BUILD SUCCESSFUL。测试覆盖 traversal/missing task 和任务文件所有权隔离 | 基本已修；仍需最终全量确认 |
| 私有文件删除拒绝符号链接/路径穿越，不误删外部文件 | 先前 `C-rework-symlink-test.log`、`-2.log`、`focused-green-5.log` 失败；较新的 `focused-green-8.log` BUILD SUCCESSFUL，最新可读JUnit XML列出 `deletionRefusesSymlinkWithoutFollowingIt` 且 failures/errors 均为0。Windows Robolectric 不能创建真实symlink，故用checker注入覆盖链接拒绝分支 | 定向测试已转绿；最终全量再确认 |
| 暂停→恢复跨 generation 时旧响应/迟到字节不污染新任务 | 新门闩 `pauseResumeWaitsForOldHlsResponseAndRejectsItsLateBytes` 与 task lock/按代次连接记录已加入；`focused-green-6.log`、`-8.log` 命令成功 | 有整体通过迹象；需最终全量确认 |
| HLS 多个 `EXT-X-MAP` 与 `DISCONTINUITY` 不静默丢弃 | 当前拒绝不支持的 MAP 切换/discontinuity；最新可读JUnit XML中 `rejectsUnsupportedMapChangesAndDiscontinuitiesInsteadOfCorruptingOfflinePackage` 为通过，suite failures/errors 0 | 定向测试已转绿；最终全量再确认 |
| 短 AES IV 左补齐成16字节 | `hex()` 改为从低位填充；最新可读JUnit XML中 `shortHexIvIsLeftPaddedToAes128Width` 为通过，suite failures/errors 0 | 定向测试已转绿；最终全量再确认 |
| HLS 缓存命中恢复计数与完成包大小正确 | 增加缓存段进度累加、最终目录包大小统计，并有 `cachedHlsSegmentsAreCountedWhenRecoveringMissingManifest`；`focused-green-6.log`、`-8.log` 整体成功但未列用例级报告 | 有修复及通过迹象，最终全量确认 |
| HLS Range 生产HTTP路径严格验证206/Content-Range/响应体 | 新增 `hlsRangeUsesProductionHttpValidationAndReadsOnlyValidatedBody`；`focused-green-3.log`、`-7.log` 失败，`-4.log`、`-8.log` 成功；最新XML对应测试通过，suite failures/errors 0 | 定向测试已转绿；最终全量再确认 |
| 静音解码与播放包验证 | 旧 `C-playback-decode-final*.log` 有空文件/旧证据；审核指出证据不足，本轮目标日志尚不存在 | 未完成 |
| 最终 Phone 全量、Phone lint、TV 编译 | `C-phone-full-rework-baseline.log` 为89项且2失败（新增短IV及MAP/discontinuity）；本轮最终三项日志尚不存在 | 未完成 |

复审指出：删除完成态HLS任务后，仅删除 `index.m3u8` 会残留分片/元数据。新增 `PhoneDownloadIntegrationTest.deletingCompletedHlsTaskRemovesWholePackageDirectory`，旧实现红（断言包目录仍在），实现改为从已校验任务清单定位匹配 `hls-<id>` 包目录后递归清理，定向测试绿，日志 `evidence/C-rework-delete-hls-package-red.log`、`evidence/C-rework-delete-hls-package-green.log`。回归记录第二项：`android/REGRESSIONS.md` 原89/89数字是过期口径，首轮C返修最新全量XML已经94/94；加入该新用例后本轮六份JUnit XML为 **95/95**、fail/error/skip均0，`evidence/C-rework-phone-full-final-r2.log`。Phone lint 0 errors（9 warnings）`evidence/C-rework-lint-final-r2.log`；TV编译 `evidence/C-rework-tv-compile-final-r2.log`；此前有效静音HLS解码证据 `evidence/C-rework-decode-final.log`（包/解码输入未变化）。测试统一memcap 2048MB、JDK17、Gradle8.11.1；未操作手机/云CI/模拟器、未碰iOS。

最新复审（审核开发，2026-12-03）指出完整C仍阻断：含`EXT-X-MAP`的本地HLS清单错误声明`EXT-X-VERSION:3`，规范要求至少5；要求Media3解析覆盖。该实现问题已完成测试先行返修：
- 测试先行：扩展`PhoneDownloadWorkerTest.hlsPackageCanBeOpenedAsAnOfflineMediaPlaylist`，将Media3真实H.264离线包夹具增加`EXT-X-MAP`，断言解析出的版本≥5、MAP标签保留、媒体段可解析。旧实现下该测试编译成功并失败于版本断言，红日志`evidence/C-rework-map-version-red.log`；修复后同一测试通过，绿日志`evidence/C-rework-map-version-green.log`。
- 实现：根据清单是否含MAP声明版本5或3；逻辑仅在phone HLS包输出路径。回归记录已更新`android/REGRESSIONS.md`。
- 重要边界：此前95/95与lint、TV及静音解码日志是MAP修复前证据，不可作为本轮最终门禁。需要重新跑Phone全量、lint、TV编译、静音离线解码并更新指定最终日志，再送固定审核开发二；审核通过前不得进入D。

提交与复审门：测试先行提交`242efc0`（`test(phone): require HLS MAP manifest version 5`）；实现、回归记录、计划及本轮最终证据提交`02ede97`（`fix(phone): declare HLS MAP protocol version`）。实现后本地Phone全量95/95（六份XML，fail/error/skip=0）、Phone lint 0 errors、TV Java编译通过；测试/解码均经memcap 2048MB、JDK17、Gradle8.11.1。本轮证据：`C-rework-map-version-red.log`、`C-rework-map-version-green.log`、`C-rework-phone-full-final.log`、`C-rework-lint-final.log`、`C-rework-tv-compile-final.log`、`C-rework-decode-final.log`。
- 最新复审增量（审核开发，2026-12-03）：MAP版本问题已关闭；完整C仍阻断于HLS跨源HTTPS资源。原计划明确拒绝越站资源；现`resource()`仅限制HTTPS/userinfo/fragment，未拒绝另一origin的segment、KEY或MAP。
- 本轮清单：已修并有历史绿证据的包括可信任务路径/删除与HLS包递归删除、symlink拒绝分支、generation隔离、MAP/discontinuity保守拒绝、短IV左补齐、缓存恢复计数、Range生产校验、MAP协议版本≥5及Media3解析；相关历史定向日志为`C-rework-delete-hls-package-{red,green}.log`、`C-rework-symlink-test*.log`、`C-rework-focused-green-*.log`、`C-rework-map-version-{red,green}.log`。本轮尚未完成项：拒绝跨源HTTPS segment/key/MAP；已新增`HlsManifestTest.rejectsCrossOriginHttpsSegmentsKeysAndMaps`，红测日志目标为`C-rework-cross-origin-red.log`，修复绿测目标为`C-rework-cross-origin-green.log`。修后仍须重跑最终Phone全量、lint、TV编译、静音包解码四门禁并刷新指定final日志，再送固定审核开发二；未获有效C整体验收前不得进入D。
- 本轮进度（2026-12-03）：新增`HlsManifestTest.rejectsCrossOriginHttpsSegmentsKeysAndMaps`已通过编译并在旧实现上红；日志`evidence/C-rework-cross-origin-red.log`。测试要求跨源 segment/AES-128 KEY/MAP全拒绝，同时保留同源query继承。测试提交`4c9d449`。实现`resource()` scheme/host/effective-port同源校验后，定向测试转绿，日志`evidence/C-rework-cross-origin-green.log`；已补`android/REGRESSIONS.md`。返修全量门禁：Phone **96/96**、fail/error/skip 0（六份XML），`C-rework-phone-full-final.log`；Phone lint 0 errors/9 warnings，`C-rework-lint-final.log`；TV Java compile通过，`C-rework-tv-compile-final.log`；FFmpeg `-an`静音解码退出0及Media3 MAP包解析回归，`C-rework-decode-final.log`。均使用memcap 2048MB、JDK17/Gradle8.11.1。下一步提交实现及验证记录，送固定审核开发二复审。
- 当前待办：提交测试红测及计划检查点，再修复并转绿；完成最终门禁后送固定审核开发二复审（rework:true）。此前服务端503且零检查的请求不算结论。本批通过前不得进入D；通过后再按原计划D→E→F，每批先红后绿并固定审核通过。APK、合main仍受原计划授权门限制。
