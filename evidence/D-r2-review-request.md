# D 批第二轮固定复审请求

## 需求、范围及验收
仅阿噗影视 Android build30 D，worktree `C:/Users/kenzh/Documents/worktrees/kanju-android-b30`，分支 `feat/android-align-ios-b30`；基线 f234d1c8c45d0a9563aa87a02053c5a2dbb529a3。
1. 封面下载期间删除末集：必须在业务断言处红、提交测试、再修SQLite实时引用确认/临时文件清理/落盘清理互斥后绿。
2. 删除Service→广播→Activity集成：成功删除任务/文件后刷新，末集清图必须先于结果广播；失败保留记录/文件/封面并提示；返回剧列表后晚到广播不能重开分集。
3. 分享Intent仅临时READ、ClipData正确、无私有目录泄露，Provider拒写/拒非归属。真实跨进程系统接收方由Ken明确留真机NOT RUN，不作为本地阻断。
4. 全量Phone 0跳过/lint 0 errors/TV compile/静音验证，通过后才E实现。

## 本轮提交
- 56cd92a：封面竞态业务红测，1/1失败，旧实现仍返回已删除剧的缓存。
- 18b4e29：SQLite实时引用重查+落盘/清理互斥+唯一临时文件finally删除；封面4/4绿。旧3项断言不改，仅补真实SQLite引用fixture。
- 771544b：删除链路集成测试3项，返回剧列表后广播重开分集业务红（另2项已过）。
- d5632f4：renderShows重置currentShowId，3/3绿。
- e4e8db8：Intent/Provider授权测试2项，chooser缺ClipData业务红。
- 8ef6e44：send/chooser显式ClipData和READ grant，2/2绿；Android回归记录。
- 最终证据提交：包含删除失败封面保留断言与API28测试receiver限定注解、最终门禁XML和本文件；以派审消息完整HEAD为锚点。

## 原始证据（均在evidence/）
- D-r2-cover-race-red.log / D-r2-cover-race-green.log
- D-r2-delete-flow-red.log / D-r2-delete-flow-green.log
- D-r2-share-intent-red.log / D-r2-share-intent-green.log
- D-r2-gates-final.log：本轮最后联合门禁，Phone114/114、fail/error/skip0；lint0 errors/11 warnings；TV Java编译通过。
- D-r2-phone-full-final.log / D-r2-lint-final.log / D-r2-tv-compile-final.log：同一联合门禁的原样副本，不是三次独立执行。
- D-r2-results/：该联合门禁固定10份JUnit XML+SHA摘要和lint XML。
- D-r2-playback-silent-final.log：memcap2048/ffprobe与FFmpeg -an H.264 fixture解码exit0，非设备播放。

## 工作树及边界
按Ken明确要求，门禁在当前工作树执行，不是隔离HEAD。未提交C遗留PhoneDownloadWorkerTest.java、C-rework-phone-full-final.log、Tests/fixtures/offline-fmp4/、implementation.patch、C-review-request.md全部原样保留，未纳入D。源码ios/、TV、main共享路径相对基线零diff。旧C日志有既有尾空格，未清理。
真实系统接收方、通知/后台限制、真机触摸和硬解均NOT RUN；见android/REGRESSIONS.md。未运行云CI/模拟器/手机/出APK/合main，E实现未开始。

请只读审本轮增量并确认前轮两项缺口关闭与新测试真实性，给出通过/不通过和逐条阻断。不要修改代码，不操作手机、云CI、模拟器或APK。验证可核留存原始日志/XML；不要求重跑测试。若provider不可用、未检查，请明确标不可用而非审不通过。
