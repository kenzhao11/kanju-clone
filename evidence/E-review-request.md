# E 批固定审查请求

worktree C:/Users/kenzh/Documents/worktrees/kanju-android-b30，分支feat/android-align-ios-b30；D-r2固定3bb48dc已由审核开发二8492533c通过。E基线3bb48dc，固定HEAD以派审完整SHA为准。

## 范围与验收
- Phone独立Media3离线播放器，从SQLite记录任务ID构建同剧done/安全存在文件的本地数字排序播放单；原生片库点击或长按播放进入，不用外部Chooser替代；HLS完整包内资源逐个校验。
- 九档0.5/0.75/1/1.25/1.5/1.75/2/2.5/3，kj-speed在线本地偏好同步、暂停改速仍暂停；默认/拉伸/平铺三比例；进度按剧集记忆、距尾声<=10秒从零；上一/下一/选集/结束续集仅本地可播单。
- Fullscreen横屏、返回先退出、物理回竖屏解锁防重入；后台保存暂停、销毁释放；ExoPlayer音频焦点/耳机拔出处理。生产源仅FileDataSource委托，无HTTP factory，读文件时再检验私有路径和允许集。

## 提交与证据
- aec8b4a 测试先行：E-player-red.log 2项业务断言失败，片库无Intent/无播放单；926def8 扩展回归（E-orientation-resume-red.log 缺待实现方法，明确不是业务红）。
- d231dda speed同步测试先行，E-speed-sync-red.log合法消息被拒业务红。
- 7b1d7d8 首版实现；1fe7048方向Configuration回调业务红测试，E-rotation-config-red.log。
- 最终修复/证据HEAD以派审SHA为准。E-player-green-final.log定向10/10为最后方向增量前；最终门禁E-gates-final.log覆盖全部当前源码：Phone124/124、fail/error/skip0，lint0 errors/15 warnings，TV Java编译通过。
- E-results固定11XML+SHA summary+lint。E-playback-silent-final.log ffprobe/FFmpeg -an本地H.264 fixture解码exit0。均memcap2048、JDK17、Gradle8.11.1。

## 边界
门禁按Ken要求在当前工作树，含原样未提交C遗留；不是隔离HEAD测试，不把C文件/夹具/patch纳入E。未改ios/、TV/shared源码、未套patch；未云CI/模拟器/手机/APK/main。真实硬解码、方向/安全区与音频焦点设备行为NOT RUN，REGRESSIONS已列。APK/main必须问Ken，F仅允许的图标/版本/证书/源码验证收尾。

请只读核需求、源码/测试与留存日志/XML，给通过/不通过及逐条阻断；不改源码，不运行手机/模拟器/云CI/APK，不要求重复构建，不能把调用适配器当真实播放通过。关注状态恢复/方向门、文件/HLS不出网及九档同步。通过后才能开始F。
