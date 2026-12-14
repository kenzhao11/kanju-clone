# Android 对齐 iOS build30：D→F 收尾交付

日期：2026-12-05，北京时间。
工作树：C:/Users/kenzh/Documents/worktrees/kanju-android-b30
分支：feat/android-align-ios-b30
最终代码审核锚点：a042d7fea7ade1f995498ea5d1e6c66348394d6b；此后仅追加收尾文档。

## 结果与提交

| 批次 | 测试先行提交 | 修复/实现提交 | 最终证据/审核锚点 | 固定审核开发二结论 |
| --- | --- | --- | --- | --- |
| D-r2 封面竞态、删除链路、分享权限 | 56cd92a、771544b、e4e8db8 | 18b4e29、d5632f4、8ef6e44 | 3bb48dc | 8492533c-4b05-4270-9f73-4850625b3ac6：通过，仅D-r2 |
| E 原生离线播放器及返修 | aec8b4a、926def8、d231dda、1fe7048；返修04e5279 | 7b1d7d8、e78befa；返修1048beb | 335afdb62bd1e2d967e3c5390451cd434b449b0a | 初审cbb8a149不通过；返修e4c388f5-129c-4b53-9a0a-38ffa2fb94cf通过，关闭三项阻断 |
| F Phone图标与版本身份 | eff744e | 342a3a9 | 47e8206、0142e41、6de9ead、a042d7f | 85332cdf-e89a-49aa-83a5-f7042d77fde2：通过，无代码阻断 |

D：封面落盘重新核对SQLite引用并与清理互斥；Service→广播→Activity删除刷新集成回归；分享Intent/Chooser均传匹配ClipData且仅临时READ权限。
E：本地Media3播放单、九档倍速/三比例、进度/切集/生命周期与方向锁；返修关闭切集失败身份错配、异步准备覆盖续播、重建丢方向锁。播放器套件实数13/13（原10+新增3）。
F：Phone 0.1.19/versionCode30，iOS图标素材生成五档legacy与API26+adaptive前景/背景；仅Phone manifest覆盖图标。

## 保存的门禁与独立复核

| 批次 | Phone测试 | 失败/错误/跳过 | lint | TV Java编译 | XML及SHA摘要 |
| --- | --- | --- | --- | --- | --- |
| D-r2 | 114/114 | 0/0/0 | 0 errors，11 warnings | 成功 | evidence/D-r2-results/summary.json，10 XML |
| E-r2 | 127/127 | 0/0/0 | 0 errors，15 warnings | 成功 | evidence/E-r2-results/summary.json，11 XML |
| F | 128/128 | 0/0/0 | 0 errors，32 warnings | 成功 | evidence/F-results/summary.json，11 XML |

收尾时用本机Python重新解析32份保存XML并逐份计算SHA256，与摘要完全一致；读取保存lint XML、联合日志中的BUILD SUCCESSFUL与TV编译任务，均符合上表。本轮没有重跑测试/构建。各阶段验证沿用JDK17、指定SDK/Gradle8.11.1及memcap2048。

联合原始日志：
- evidence/D-r2-gates-final.log（phone-full/lint/tv-compile-final为同一运行副本）
- evidence/E-r2-gates-final.log
- evidence/F-gates-final.log

先红后绿：
- evidence/D-r2-cover-race-red.log、D-r2-cover-race-green.log
- evidence/D-r2-delete-flow-red.log、D-r2-delete-flow-green.log
- evidence/D-r2-share-intent-red.log、D-r2-share-intent-green.log
- evidence/E-player-red.log、E-player-green-final.log
- evidence/E-r2-player-red.log、E-r2-player-green.log、E-r2-red-results/
- evidence/F-icon-red.log、F-icon-green.log及对应results目录

收尾核到D封面/分享红日志包含AssertionError，删除红日志3项中1失败；E-r2原始XML三项均AssertionError、无错误/跳过；F原始XML红1项AssertionError、绿1项通过。iOS AppIcon-1024.png的SHA256与回归记录e84ddeaaefdcfc5d4d9746dd3a77e227981ad3856ac38b578d462b3afc9584fa一致。

静音验证：evidence/D-r2-playback-silent-final.log、E-r2-playback-silent-final.log；ffprobe与FFmpeg -an均exit0，仅H.264 1280×720本地夹具，不代表设备Media3播放。

## 范围及尚未执行项

三批全量证据均来自保留C遗留的当前工作树，不是隔离固定HEAD全量；审核报告也明确此边界。现存PhoneDownloadWorkerTest.java、C旧日志、offline-fmp4夹具与未跟踪patch等原样保留，未纳入本轮提交。ios/、TV与Android shared相对f234d1c无提交差异。

真实系统分享接收方、设备Media3解码/音频焦点/旋转手感、实际launcher裁切/遮罩均NOT RUN，已列android/REGRESSIONS.md。未运行云CI、手机或模拟器；没有CI run编号。未assemble、生成APK、签名或合并main，亦未验证新APK证书；这些步骤须Ken另行批准。

本次D→F的代码、本地验证和固定审核已完成，停止在APK与main批准门前。备用审核开发的33f6aec5派单因503零检查失败，不作为审核通过依据；最终F采用审核开发二结论。
