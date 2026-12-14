# E 批返修固定复审

worktree C:/Users/kenzh/Documents/worktrees/kanju-android-b30；分支 feat/android-align-ios-b30。完整固定HEAD以本次派审SHA为准。原不通过cbb8a149固定e78befa的三项，本轮一并关闭，F未开始。

## 修复及验收
1. 切集验证/engine.load成功才提交index，文件已删失败保留旧身份并暂停；engine部分加载抛异常则释放禁用，防误恢复。新增真实Activity回归第二集删除后失败切集，不得把第一集42秒覆盖第二集19秒，Bundle身份仍匹配引擎。
2. 真实MediaEngine准备期间position返回pendingResume，READY先seek再清待恢复值。新增生产ExoPlayer position0/非READY时stop/destroy仍保留42秒测试，不用Fake掩盖异步准备。
3. rotationBlocked随Bundle保存恢复。新增Activity recreate后横持角度仍不重进、物理回竖才解锁测试。

测试04e5279：evidence/E-r2-player-red.log与E-r2-red-results/原始XML，旧实现编译成功3/3业务断言失败；实现1048beb：E-r2-player-green.log整个播放器13/13绿。旧测试断言未改。

## 门禁与边界
- E-r2-gates-final.log：Phone127/127、fail/error/skip0，lint0 errors/15 warnings，TV Java编译通过。E-r2-results/固定11XML、SHA摘要及lint XML；可独立重算。
- E-r2-playback-silent-final.log：memcap2048 ffprobe H264 1280x720及FFmpeg -an解码exit0；仅本地夹具，不等于设备Media3解码。
- 全部门禁在当前工作树，含原样未提交C遗留，明确不是隔离HEAD；C Worker测试/旧日志/fMP4夹具/patch不改不提交；ios/TV/shared相对e78befa无diff。无云CI/模拟器/手机/APK/main。
- 本轮唯一审查增量E-r2，亦请留意不引入新状态不一致。原E规格见E-review-request.md；设备解码/方向/系统焦点仍NOT RUN。F须E通过才开始；出APK/合main须Ken另批。

请只读审查源码、测试与留存原始证据，给通过/不通过及阻断。不改源码、不运行构建/测试/云CI/模拟器/手机，不打APK不合main。
