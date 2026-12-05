# build31 下载阻断返修计划

## 目标与授权
- Ken 2026-12-05：修S20谷雨下载失败，Phone 0.1.19/code31；本地Phone全量/lint/TV编译/静音解码，固定审核开发二（503才备用），通过后干净release worktree打同证书包。
- 不改ios/，不合main/云CI/手机/模拟器；真机Hark负责。本工作树fix/android-download-b31从e6fa45c独立检出，原build30 C遗留不动。

## 根因与设计
- HlsDownloadEngine.resource将scheme/host/port严格同源，拒绝lf1.wikjdd.cn到p3.wikjdd.cn真实子资源。
- PhoneDownloadResolver HTTP异常未统一区分线路不可用；Activity retry吞异常。验证失败与HTTP失败必须分开。
- Phone专用Guava Android公共后缀表支持完整eTLD+1（含私有后缀），拒绝不同注册域，不加跨域白名单。HTTPS、无userinfo/fragment、默认443、拒IP/localhost/内网名称；真实连接前核DNS全地址拒私网/保留范围，禁止重定向。相同host原query继承保留；跨子域只保留子资源自己的签名，不传播playlist query。
- BYTERANGE生产下载本来发送明确Range且强制206/Content-Range/body长度；新增真实结构的打包、缓存恢复、坏Range测试，确认偏移68而非整PNG。完成段恢复，未完成段重取指定range，不声称段内字节续传。
- logcat ApuDownload仅记阶段/host/status/异常类型，不写URL/query/Cookie/异常原文；UI错误保持安全可读。
- code31非debuggable；沿用旧Android Debug签名证书（只表示签名身份，与debuggable无关）。Phone专用release构建与签名；不修改TV/iOS源码。

## 阶段
1. [完成] 跨子域PNG BYTERANGE及API错误初始红测已提交b76cb85/97575d7；首审返修红测a434de2在旧实现下3项业务断言失败、边界拒绝1项通过，XML/log已保存。
2. [完成] 生产代码先修d6e29b8，首审返修6c169fe；精确CIDR判定和HLS 5xx先处理状态再校验Range。版本契约/记录单独提交7a2bd22：Phone 0.1.20/code31；仅将授权的版本断言30改31，其他旧断言保留。Phone release设debuggable=false并沿用先前debug-keystore签名以保覆盖安装。
3. [完成，待复审] Phone全量145/145、fail/error/skip0，13份XML+SHA；lint0errors/32warnings、TV编译成功，H.264离线Range包与基准TS均静音解码exit0。记录在evidence/G-*.log、G-results/。Gradle/FFmpeg经memcap 2048MB。当前固定HEAD打包证据已交固定审核开发二复审。
4. [待审核后] 审核通过后，从通过的commit在独立干净release worktree重跑Phone/lint/TV/静音门禁；一致后构建non-debuggable phoneRelease，核对同证书签名、aapt2身份、APK SHA。
5. [待做] 固定审核验包证据、交付各commit/回执/APK/SHA；设备项NOT RUN。不得合main。

---

## build30 历史计划（保留）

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

## D→F 最终收尾（2026-12-05）
- D-r2、E-r2、F均已获固定审核开发二通过：分别为8492533c（HEAD 3bb48dc）、e4c388f5（HEAD 335afdb，关闭E初审三项阻断）、85332cdf（HEAD a042d7f，无代码阻断）。本节覆盖下方各阶段历史“待审/下一步”状态。F备用审核503未执行，不计作审核结论。
- 收尾独立核对保存证据，未重跑测试/构建：D/E-r2/F共32份XML的SHA256均匹配，分别114/114、127/127、128/128，失败/错误/跳过全0；保存lint分别0 errors/11、15、32 warnings，三批联合门禁均BUILD SUCCESSFUL并包含TV Java编译。D/E静音H.264夹具解码exit0。F旧图标红测1项业务断言失败、新资源1项通过；E返修3项旧实现均AssertionError；iOS图标源SHA与记录一致。
- Phone版本0.1.19/code30。ios/、TV与Android shared相对f234d1c无提交差异；现存C遗留未改未提交。结果来自含C遗留的当前工作树，不是隔离固定HEAD全量。最终日志evidence/D-r2-gates-final.log、E-r2-gates-final.log、F-gates-final.log及各results目录；完整交付说明evidence/D-to-F-final-handoff.md。
- 本次D→F授权范围内代码、本地验证、固定审核已收尾。真实系统分享接收方、Media3设备解码/音频焦点/旋转手感、launcher裁切仍NOT RUN；未操作手机/模拟器/云CI，未assemble/生成APK/签名或合并main。后续APK和main必须Ken另行批准。

## D→F 本轮执行状态（2026-12-05）
- 唯一主交付：补齐D复审后依次E/F；本轮明确只本地JVM/Robolectric，不运行云CI/模拟器/手机，不改ios/，不套用patch；出APK或合main前另问Ken。
- 开工核对：指定worktree、分支feat/android-align-ios-b30、HEAD f234d1c8c45d0a9563aa87a02053c5a2dbb529a3相符。C遗留的Worker测试、旧日志、fMP4夹具及patch均原样保留。
- Step 1 已完成：理顺封面竞态草稿，沿现有boolean API运行真实SQLite删除/cleanup回调；编译成功、1项在业务assertNull处失败，确认最后一集消失后仍落盘。日志 evidence/D-r2-cover-race-red.log（exit 1，1 failed/0 skipped）。本提交仅新测试+计划/红测证据，不含实现。
- Step 2 已完成：cache提交前用独立只读恢复标志false的SQLite句柄重新确认showId仍被队列引用；落盘/末集清理使用同一短临界区，网络不持锁。唯一临时文件finally清理。旧测试断言保留，仅补真实队列引用fixture。封面4/4全过、0跳过，日志 evidence/D-r2-cover-race-green.log（exit 0）；红测提交56cd92a。
- Step 3 红测已完成：新增PhoneDownloadDeleteFlowTest，真实SQLite+Service发广播+已启动Activity接收，成功单集/末集删除及封面在广播前清理、失败保留/提示已覆盖。3项中2项过、1项业务断言失败：返回剧列表后晚到删除广播错误重开分集页。日志 evidence/D-r2-delete-flow-red.log（exit 1，3 tests/1 failed/0 skipped）；测试提交771544b。已仅修renderShows重置currentShowId，3/3转绿（0跳过），日志 evidence/D-r2-delete-flow-green.log。下一步分享Intent授权回归。
- Step 4 红测完成：新增PhoneDownloadShareIntentTest，捕获Activity真实ACTION_CHOOSER/ACTION_SEND，验证READ-only flags/ClipData/content URI/目录与Provider拒写及归属。2项中1项在chooser缺ClipData业务断言失败，日志 evidence/D-r2-share-intent-red.log。Robolectric FileProvider静态路径缓存和MimeTypeMap fixture已隔离，不改旧断言；前期setup探测日志留存但不算业务红证据。测试提交e4e8db8后，已显式给send/chooser设置ClipData与唯一临时READ授权，2/2绿、0跳过，日志 evidence/D-r2-share-intent-green.log；真接收方已在android/REGRESSIONS.md列设备待验。下一步D全量门禁。
- Step 5 已完成：D当前工作树Phone 114/114、fail/error/skip=0（10份XML）；Phone lint 0 errors/11 warnings；TV Java编译通过；ffprobe+FFmpeg -an静音H.264解码exit0，均经memcap 2048MB。最终联合原始日志 evidence/D-r2-gates-final.log；phone-full/lint/tv-compile-final.log是同一原始联合运行的副本，不冒称独立重跑；静音日志 D-r2-playback-silent-final.log，固定XML/摘要/lint报告 D-r2-results/。新测试最初lint缺receiver标注，ContextCompat在API28 fixture权限不完整；最终按原API28注册加范围限定lint注解，旧断言未改，最终全量重新通过。失败尝试日志保留为attempt，不作通过证据。
- Step 6 已完成：固定审核开发二8492533c-4b05-4270-9f73-4850625b3ac6对HEAD 3bb48dc通过（仅D-r2）。本轮核对固定10份XML摘要/源码及边界，114项仍属含原样C遗留的工作树，不冒称隔离HEAD。D两项缺口关闭，准入E。
- E 设计/测试计划：Phone独立原生Activity，Media3 PlayerView/ExoPlayer，本地数据源仅FileDataSource、无HTTP factory；播放单只从SQLite done记录中按集号筛选存在且安全的私有文件/HLS完整包。九档kj-speed、默认/拉伸/平铺、按剧集持久化进度（尾声从零）、上一/下一/选集/结束续集、全屏横屏/竖持退出/返回先退出全屏、后台保存暂停/销毁释放。采用可注入播放器接口对Activity真实控件/生命周期验证，生产适配器单独检验Media3接线。先新增测试，日志evidence/E-player-red.log；实现后定向绿、全量/lint/TV/静音门禁并固定审核。真实解码/旋转手感/系统音频焦点留设备NOT RUN。F先做图标/版本/证书与允许的验证，不运行assemble/APK或main。
- 证据归属：按Ken要求在当前工作树运行，含原样C遗留，不是隔离HEAD测试；C源/夹具内容SHA已固定以供对照，未提交它们。ios/、TV与main共享源码相对f234d1c零差异；git diff --check唯一既有报错来自未改的C旧日志尾空格。
- E测试先行已完成：PhoneOfflinePlayerTest两项编译成功，在片库点击无原生启动Intent、无本地播放单两处业务断言失败（2 tests/2 failed/0 skipped）；evidence/E-player-red.log。下一步只在Phone实现Media3离线单/Activity，并补控件/进度/生命周期回归后门禁审核。F尚未开始，APK/main等待Ken。
- E扩展回归：首版实现工作树定向7/7绿，日志E-player-green.log；增补方向锁/真实Media3接线/尾声续播契约后9项中2项缺少待实现入口（NoSuchMethodException，非业务红），日志E-orientation-resume-red.log。测试先提交，接下来增加设备角度门/尾声归零单一计算入口，再做全量；不将此日志冒称旧行为复现。
- E倍速同步先行：新增受信任主frame offlineSpeed消息/九档验证，当前1项在桥拒绝合法0.75倍消息的业务断言红；evidence/E-speed-sync-red.log。Phone桥适配器已扩展、不改复制的iOS bootstrap，在线localStorage与原生偏好双向同步。
- E实现完成待全量：PhoneOfflinePlaylist筛选持久done、文件存在/私有路径/链接拒绝，Media3解析完整HLS并逐项锁本地manifest/segment/MAP/KEY允许集；DataSource仅FileDataSource委托，拒绝HTTP/未列文件。PhoneOfflinePlayerActivity接入真实ExoPlayer+PlayerView（焦点/耳机拔出暂停）、九档速度/三比例/进度/切集/结束续集/前后台释放及方向门。片库点击完成集/长按播放启动内部Activity，仅传任务ID。在线桥offlineSpeed仅可信主frame九档数值，Android shim同步localStorage，不触碰iOS。定向最终10/10、fail/error/skip0，evidence/E-player-green-final.log。下一步提交实现、全量/lint/TV/静音门禁，然后固定审核；F尚未开始。
- E自查增量：已按Media3要求显式OptIn，首轮全量门禁通过；随后修正页面重载读取最新原生倍速，防旧document-start脚本覆盖（不改iOS bootstrap）。方向新增真实Configuration竖屏回调→仍横持场景，E-rotation-config-red.log在可见性业务断言失败（非缺方法）；已保留退出锁直到物理姿态回竖屏；最终全量门禁Phone124/124（11 XML、fail/error/skip0）、lint0 errors/15 warnings、TV编译通过，evidence/E-gates-final.log及E-results/summary.json；静音解码E-playback-silent-final.log exit0。全部memcap2048，本地不云CI/模拟器/手机/APK/main。下一步固定审核E，通过后F。

## E 固定复审返修（2026-12-05）
- 固定审核开发二cbb8a149对e78befa不通过：切集失败身份错配、准备期间零进度覆盖续播、重建丢方向退出锁。已核实三条源码路径，F仍未准入。
- 测试先行：新增三项真实Activity回归，包含生产Media3准备未READY时stop/destroy、文件删除后切集失败、横持退出后Activity recreate。旧实现编译成功，3/3均在业务断言失败（日志evidence/E-r2-player-red.log，原始XML evidence/E-r2-red-results/）。下一步：切集先验证/加载后提交身份；准备阶段持久化保留续播值直到READY落定；Bundle保存恢复物理方向锁。旧断言不改，C遗留不动，修复后定向绿与全量门禁，再送原固定审核。
- 修复已完成：loadAt在文件验证/engine.load成功后提交index；部分加载异常直接释放该engine并禁用，验证失败则保留旧身份暂停。MediaEngine准备期间position返回pendingResume，READY先seek后清标志。rotationBlocked随Bundle恢复。播放器全类13/13、fail/error/skip0，日志evidence/E-r2-player-green.log；全量门禁完成：Phone127/127、fail/error/skip0（11XML+SHA summary），lint0 errors/15 warnings，TV编译及memcap静音H.264解码exit0；evidence/E-r2-gates-final.log、E-r2-results/、E-r2-playback-silent-final.log。实现1048beb、测试04e5279；当前工作树含原样C遗留，不是隔离HEAD。下一步固定审核开发二返修复审，通过后才F；APK/main未授权。

## F 批（2026-12-05，E-r2通过）
- E固定审核开发二回执e4c388f5-129c-4b53-9a0a-38ffa2fb94cf通过，仅审E-r2固定HEAD 335afdb62bd1e2d967e3c5390451cd434b449b0a；旧E实现完整范围未在该增量中复审。D-r2回执为8492533c-4b05-4270-9f73-4850625b3ac6，不能混用。播放器类实数13/13（原10项+新增3），已统一更正。
- F红测提交 `eff744e`：`phoneLauncherIdentityUsesAdaptiveIconAndBuild30Version`在旧普通vector图标处业务断言失败，Phone版本0.1.19/code30断言通过；日志 `evidence/F-icon-red.log`、原始XML `evidence/F-icon-red-results/`。
- F实现提交 `342a3a9`：素材为iOS `AppIcon-1024.png`，Phone flavor新增五档legacy launcher PNG与Android 26+ adaptive foreground/background，phone manifest仅覆盖Phone图标；TV/iOS/main共享文件未改。定向回归通过，`evidence/F-icon-green.log`。
- F最终本地门禁：Phone **128/128**、fail/error/skip均0（11 XML，SHA摘要 `evidence/F-results/summary.json`）；lint无Errors（32 warnings）；TV Java编译BUILD SUCCESSFUL。联合原始日志 `evidence/F-gates-final.log`；XML及lint报告在`evidence/F-results/`。JDK17、指定SDK/Gradle、memcap2048。当前工作树含未动C遗留，非隔离HEAD；真实launcher显示仍待设备验收。
- 变更范围差异已核：Phone图标、Phone manifest、Phone回归测试及文档；TV/iOS/Android shared相对F前HEAD无变化。APK/签名/assemble、设备、云CI、模拟器、合main均未运行。
- 当前实现/验证锚点：`342a3a9`、`47e8206`、`0142e41`、`6de9ead`；F最终送审时由派单固定当时完整HEAD，审查入口 `evidence/F-review-request.md`。备用审核开发派单33f6aec5-a59d-4b28-89d6-894fba7b36df因HTTP503失败、零检查，无审核结论。Ken本轮明确改回固定审核开发二，本次仅向审核开发二送审，不再转备用。已核分支/现存C差异及128项保存XML摘要；纯文档更正不重跑门禁。下一步等待固定审核开发二结论，阻断则按清单返修，通过才收尾F；APK与合main仍需Ken另行批准。

## D 批续接与设计（2026-12-03）
- 来源审核开发二本轮续单：C 整批 HEAD `2e94f33` 已通过，固定 HEAD 隔离98/98证据归属门关闭；真实NTFS symlink无权限与TOCTOU残余边界仍如实保留，不声称真机文件系统验证。
- 开工实查分支 `feat/android-align-ios-b30` / HEAD `2e94f33`；保留既有未提交 `PhoneDownloadWorkerTest.java` fMP4夹具修改、`Tests/fixtures/offline-fmp4/`、旧final日志及未跟踪patch，不纳入D提交，不恢复/覆盖。
- D唯一交付：Phone原生两级片库。Activity从本地SQLite快照分组排序；原生入口与网络错误入口均离线可达。只左滑触发确认（单集/整剧），服务继续拥有取消及安全删除；失败保留记录并报告部分失败。
- 封面独立私有DownloadCovers，以showId摘要命名、记录仅相对名；HTTPS不重定向、大小/图片解码校验，网络错误可重试，仅404/410负缓存；落盘前核活动引用，末集删后清图。扫描真实普通文件占用、StatFs可用空间，不信记录字节。
- 分享用Phone专用只读FileProvider子类，固定Downloads范围且再次校验完成任务归属/普通文件/扩展名，拒绝write权限、路径穿越/链接、封面及HLS包；长按完成集菜单，ts/mkv系统打开，HLS多文件包明确不提供单文件分享。
- 实现前新测试提交；本地Robolectric先红后绿，Phone全量/lint/TV编译，证据 `evidence/D-*`。保持min23，不改iOS/TV/后端，不云CI/模拟器/手机/合main/出APK。D送固定审核后停，未通过不进E。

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

## 最新审核路由（2026-12-03）
- 根目录符号链接增量已提交：测试 `c13d729`、修复 `2e94f33`。固定审核开发二派单 `f46d597a-dbb2-43e0-80f0-76ab47f53edc` 因 HTTP503/model_not_found 失败，零检查，不算通过/不通过。依 Ken 本轮备用授权转送审核开发；请求与证据边界见 `evidence/C-review-request.md`。
- 本轮只读核对现存六份 XML 为98/98（零失败/错误/跳过），但包含未提交 fMP4 测试修改，不能把它归属已提交HEAD的全量结果；96/96为前序口径。保留所有既有未提交测试/日志/夹具，不擅改旧断言、不采纳到提交。iOS/TV对基线56a07c6零diff；未重跑测试、云CI、模拟器、手机、打包或main操作。
- C完整审核未返回，D/E/F未开始；APK与main须先问Ken，覆盖F旧计划可能暗含的打包动作。

## D 批当前检查点（2026-12-03）
- D变更提交按阶段留痕：`3cc48d0`/`a422a2a` D基础测试与记录；`b4a7e9b` 封面缓存契约红测；`40c196c` 私有封面缓存实现与绿测；`33da8ec` 左滑判定测试；`bc1dffa`/`00f293d`/`fa6eb76`/`847d0c5` 离线入口测试与修正；`1095f1f` 删除失败反馈测试；`094e129` 片库/分享/离线入口/删除监听实现；`c053a9b` 封面缓存拒绝/末集清理测试。实现及分项测试均及时提交，除最新回归记录与最终日志提交尚待。
- D实现：两层离线库列表，按剧/集排序，真实文件占用和StatFs空间；封面HTTPS限重定向/体积/图片尺寸，缓存进私有目录相对文件名，404/410负缓存但网络失败可再试；通知直达原生库，网页桥`myDownloads`改为原生打开，主文档网络错误/5xx展示离线入口；删除事件接收器重读队列快照刷新，失败提示记录保留；左滑确认、长按播放/分享/删除；限制已完成、私有Downloads范围的FileProvider，拒绝写模式并核队列中完成任务归属。真实recipient系统行为、真实触摸设备行为仍需Hark设备验收。
- 红绿证据：缓存 `D-cover-cache-red/green/final.log`；离线入口 `D-offline-entry-red/green.log`（最终测试是业务断言失败）；左滑 `D-swipe-red.log`仅因类缺失而编译失败，后置测试通过见`D-library-and-cover-green.log`；删除失败反馈业务红绿 `D-delete-feedback-red/green.log`；删除服务监听及其客户端快照刷新已在代码实现，但尚无端到端Robolectric服务-Activity广播测试。分享测试仅纯业务边界函数，不等于FileProvider系统行为验证。
- D最新本地门禁（分支HEAD `c053a9b`）：Phone 108/108、fail/error/skip 0（8份XML）；Phone lint 0 errors/11 warnings；TV Java compile BUILD SUCCESSFUL；静音H.264夹具ffprobe/FFmpeg `-an`均退出0。日志 `evidence/D-phone-full-final.log`、`evidence/D-playback-silent-final.log`。Gradle命令经`C:/Users/kenzh/hark_tasks/memcap.py 2048`；ffmpeg运行用`-an`。
- 已完成D源代码与测试提交范围但尚未固定审核：最终提交候选`c053a9b`（测试）之前实现锚点`094e129`；其他按序提交如本节所列。回归清单及计划更新本次提交。需要审核重点：独立 Activity 的受限 receiver 监听结果后重新读SQLite快照；通知意图直达原生库；封面末集清理由Service删除成功后执行；FileProvider依据queue task ownership判断访问；仍需审核系统跨进程分享URI的read-only语义及左滑真机UX，未做设备验证。
- 既有C遗留原样未提交/未跟踪保留：`android/app/src/testPhone/java/org/dpdns/zhuiju/PhoneDownloadWorkerTest.java` 的fMP4差异、`evidence/C-rework-phone-full-final.log`、`Tests/fixtures/offline-fmp4/`、`evidence/B-review-r1/implementation.patch`、`evidence/C-review-request.md`，不包含于D提交。C遗留仍与D全量共享工作树门禁，原因是新增fMP4覆盖对下载包的完整Media3清单验证有价值；本轮保留、未另提交，避免跨批改历史测试断言及夹具混入D。未清理任何材料。
- 下一步：送固定审核开发二审核D；审核通过后再开始E测试先行。若本次审核派单失败/不可用，按Ken授权另交审核开发；若无可用派单，写`evidence/D-review-request.md`并仅开始E测试先行（不写E实现），依据Ken本轮要求。F中的APK/合main须另问Ken。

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
- 2026-12-03 C完整复审：审核开发结论不通过，理由为Phone全量证据未能归属HEAD（98项XML含未提交fMP4测试差异，HEAD原全量口径96）及真实symlink无文件系统证明、仍有TOCTOU窗口。本轮未改旧测试或未提交现场；创建隔离detached worktree于 `C:/Users/kenzh/Documents/worktrees/kanju-c-head-verify`，固定HEAD `2e94f33`（含提交的HLS测试夹具依赖 `Tests/fixtures/avc-720.ts`），经memcap 2048/JDK17/Gradle 8.11.1重跑Phone全量，六份XML **98/98、fail/error/skip=0**，原始日志 `evidence/C-head-phone-full-verified.log`，XML在隔离worktree `android/app/build/test-results/testPhoneDebugUnitTest/`。同一隔离HEAD Phone lint成功、0 errors/9 warnings，TV Java编译成功，原始日志 `evidence/C-head-lint-tv-verified.log`；FFprobe及FFmpeg `-an`静音解码退出0，`evidence/C-rework-decode-head-verified.log`。真实NTFS symlink能力探测失败（Windows错误1314，当前进程无创建符号链接权限）；故symlink仅注入判定器测试证明，不能宣称真实链接验证。实现重复检查仍有TOCTOU边界，文档已如实说明，未在本轮改用原子目录句柄删除方案。
- 当前待办：C仍未获通过；需将此HEAD证据和真实symlink/TOCTOU边界交审核开发二增量复审（rework:true）。审核开发二当前因503不可用时才转审核开发。过审前不得进入D；后续D→E→F每批先红后绿并固定审核通过。APK、合main仍须先问Ken。
