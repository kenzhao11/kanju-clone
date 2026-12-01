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

## 状态
2026-12-01：开始A，已读ios/REGRESSIONS及基线测试。实现前先提交本计划、复现测试；保存真实Gradle日志及JUnit XML。每批最多两轮修复失败，超过停止报告。不创建/改动自动化。
