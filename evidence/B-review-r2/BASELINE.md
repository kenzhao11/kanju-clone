# B 批复审返修：旧实现红测证据

临时 worktree 基线：`7630bdf70528aabfdafd5dbf1ec2dea4c5fd630b`。未改该分支的生产行为。为使测试可编译，仅在临时副本增加与当前实现同签名的 `EpisodeResolver` 接口字段，并将旧 `retryDownload` 中原同步调用接至该字段；同步调用/线程与销毁关闭顺序保持返修前行为。

- `retry-and-destroy-red.log`：两测试均编译成功并因行为断言失败。XML 显示重试解析确实在主线程（期望后台、实际主线程）；销毁竞态释放在途解析后，重试调用抛 `InvocationTargetException`，不再是缺接口编译失败。门闩控制解析进入/释放，未用 sleep 建立竞态。
- `api23-baseline-lint.log`：对同一基线执行 `lintPhoneDebug`，发现 `File.toPath`、`Path`、`Files.isSymbolicLink` 等多个 NewApi 错误（minSdk 23、调用要求 API 26），同时也显示另一处已有 `getContentLengthLong` API 24 错误。
- `api23-baseline-runtime.log` / XML：Robolectric API23 测试能执行删除，但对“实际 Phone 变体 javac 输出的 PhoneDownloadWorker.class”检查发现仍链接 `java/nio/file/Path`，所以断言红。宿主 JVM 的 NIO 可用性并不作为 Android API23 运行时验证。

修复实现对应绿测与 Phone 全量/TV 编译证据见同目录的 `retry-and-destroy-green.log`、`api23-green.log`、`three-regressions-green.log`、`phone-full-green.log`、`tv-and-phone-lint.log` 及 XML。测试和 lint/字节码证据验证兼容性，不替代 API23 真实设备测试。
