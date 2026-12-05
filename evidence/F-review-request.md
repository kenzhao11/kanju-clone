# F 批固定复审请求

只读审查 worktree `C:/Users/kenzh/Documents/worktrees/kanju-android-b30`，分支 `feat/android-align-ios-b30`，固定 HEAD `342a3a9c74c2b61a385010baee8a81afb68ac3fb`。范围只包含F增量：测试提交 `eff744e`、Phone启动器图标/Phone manifest提交 `342a3a9`，以及F最终验证/记录提交（见当前HEAD）。请给出明确通过/不通过与逐条阻断。

核查重点：
1. `PhoneDownloadIntegrationTest.phoneLauncherIdentityUsesAdaptiveIconAndBuild30Version` 对旧资源产生真实业务红；新资源下通过，确认版本0.1.19/code30及应用可解析到adaptive icon foreground/background。
2. launcher图像来源是否为iOS `AppIcon-1024.png`；Phone限定manifest覆盖及legacy密度图、Android 26+ adaptive资源；TV/iOS/shared范围无变更。
3. F最终门禁是否可信：`evidence/F-gates-final.log` 与 `evidence/F-results/summary.json`；11份当前JUnit XML合计128/128，fail/error/skip均0；lint报告无Error；TV Java编译成功。证据来自含未提交C遗留的当前工作树，不是隔离HEAD；不要把它表述为隔离固定HEAD全量。
4. 检查Phone图标在真实设备launcher的裁切/背景/外形尚未验证，作为NOT RUN边界；本轮不得据Robolectric声称真机launcher验收。

只读检查源码、测试、提交差异及保存的日志/报告。不改文件，不运行测试/构建/云CI，不操作设备/模拟器，不assemble/打包/签名，不合并main。