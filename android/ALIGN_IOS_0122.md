# 安卓对齐 iOS 0.1.20 build31 差异表（0.1.22 code33）

对比对象：iOS `ios/ZhuijuAI`（fix/ios-play-tentative a54478c）vs 安卓 `android/app/src/phone`（fix/android-download-b33 d987db9）。
结论列：**必改** = 本任务范围内修；**记录** = 已知差异、本次不改（不影响下载主链路），留档跟踪。

| # | 维度 | iOS（标准） | 安卓（改前） | 结论 |
|---|---|---|---|---|
| 1 | 在线播放片源校验 | build31 起放行 `verified:false`，只核 showId/idx/集号/kind/https/无用户名密码 | bootstrap 拷贝还要求 `verified === true`（约 75 行），冷启动默认线直接拦截 | **必改1**：整份同步 iOS AppBootstrap.js |
| 2 | 批量下载解析 | JS 逐集解析；未校验先探针，402/403/404 或清单取不到带 `strict=1` 重试一次 | JS 把 epKey 交给原生解析器；解析器要求 verified 且 kind 必须是 hls，mp4 全被 `unsupported_kind` 拒（`PhoneDownloadResolver`） | **必改1+2** |
| 3 | 队列入队门槛 | 原生队列不看 verified（JS 已核身份字段） | `PhoneDownloadQueue.enqueue/retry` 要求 `verified:true`，未校验永远进不了队列 | **必改2**（连带） |
| 4 | URL 形态校验 | kind 只认 hls/mp4 + https + 无用户名密码，不要求扩展名（签名 CDN 的 mp4 路径常无 `.mp4` 后缀，多喜一家人实测） | `isValidUrl` 要求路径以 `.mp4/.m3u8` 等扩展名结尾，真实签名链接会被拒 | **必改2**（连带）：去掉扩展名要求；保留 `.html/.htm` 页面 URL 拒绝（iOS 的 isPageUrl 只认当前页，安卓收紧一格，真实媒体链接不受影响） |
| 5 | HLS 子资源域名 | 只要求 https 公网域名默认端口，允许跨域分片/密钥 | `DownloadAddressPolicy.child()` 要求同可注册域名，跨域即拒 | **必改3** |
| 6 | 媒体请求头 | 清单/分片/密钥/整文件统一 `mediaRequestHeaders`：浏览器 UA（优先页面交上来的 Mozilla UA，兜底浏览器 UA+App 令牌）、Referer 与播放一致、Accept */*、Accept-Language zh-CN | mp4 只带写死 Referer、无 UA（OkHttp/HttpURLConnection 默认 UA）；HLS 请求完全不带头 | **必改4**：取值规则照 iOS；UA 用 WebView 默认 UA（与播放一致），Referer 用站点源（安卓页面源恒为 zhuiju.dpdns.org） |
| 7 | HLS 产物 | `HLSDownloader.finalize`：init+分片按序合成单个文件「剧名 第X集.mp4」，删分片目录 | 留 `Downloads/hls-<id>/index.m3u8` + 分片文件（离线播放靠本地清单） | **必改5**：合成单文件；旧 m3u8 记录在播放/分享/删除上保持兼容 |
| 8 | 分片并发与重试 | 分片并发 4（`maxSegmentConcurrency`）、单片重试 3 次（`maxSegmentRetries`）、整集失败原因带重试次数 | 分片并发已是 4、单片请求已是 1+3 次尝试，整集失败原因走人话映射 | 已对齐；失败原因文案对齐 iOS 句式（**必改6** 顺带） |
| 9 | 整集并发 | 全队列最多 2 集（`maxConcurrent=2`） | `claim()` 最多认领 2 集 | 已对齐 |
| 10 | 倍速 | 0.5/0.75/1/1.25/1.5/1.75/2/2.5/3 九档（bootstrap + 离线播放器） | 在线/离线九档一致（共用 bootstrap；离线播放器自带九档表）；`PlaybackSpeeds` 五档只被 TV 用 | 已对齐（TV 不在本任务内） |
| 11 | 全屏/横屏（在线） | bootstrap 改道到原生视频全屏 + 状态汇报，原生锁横屏沉浸 | WebChromeClient 自定义视图全屏 + 横屏锁定；bootstrap 的 iOS shim 在安卓跳过（同步补丁保留此差异） | 机制不同但效果等价，**记录** |
| 12 | 全屏/横屏（离线） | 离线播放器横屏自动全屏、退出恢复竖屏（REG-035/036 修过） | `PhoneOfflinePlayerActivity` 方向监听自动全屏、退出回竖屏、rotationBlocked 防锁死 | 已对齐（真机自测验证） |
| 13 | 弹幕 | 站点播放器自带 + bootstrap 设置（kj-dm*），两端共用同一 bootstrap | 同左（同步后同一份文件） | 已对齐 |
| 14 | 「我的下载」库（页面内） | bootstrap 我的页：分组、封面、进度、左滑删除提示、整剧删除 | 同一份 bootstrap，另有安卓原生活动页 `PhoneDownloadLibraryActivity` | 已对齐（页面层同源） |
| 15 | 「我的下载」库（原生页） | `DownloadLibraryViewController`：封面（本地 DownloadCovers）、左滑删除（带确认）、长按播放/分享单文件、整剧删除部分成功保留失败集 | `PhoneDownloadLibraryActivity`：封面缓存（`PhoneDownloadCoverCache`，删除时清无用封面）、左滑删除（带确认）、长按播放/分享/删除、整剧逐集删 | 基本对齐；HLS 旧包不可单文件分享的提示文案随必改5更新 |
| 16 | 暂停/继续/重试 | 原生队列支持暂停/继续；失败重下走重新解析入队 | 页面内面板有暂停/继续/重试按钮（安卓补丁）；原生页长按只有暂停/继续，失败项在原生页无重试入口（页面内可重试） | **记录**（不影响下载主链路；页面内入口齐全） |
| 17 | 后台下载与通知 | 后台 URLSession（杀进程可续）；完成发本地通知（授权问一次） | 前台服务保活（杀进程不续）+ 通知栏常驻「下载任务」；首次下载问通知权限一次 | 机制不同，**记录**（安卓系统限制下前台服务为常规做法） |
| 18 | 离线播放器主链路 | 播合成单文件（AVPlayer 按文件类型自适应） | 播本地文件 + 允许清单校验；HLS 单文件改版后需按路径决定 MIME（.m3u8 旧包仍走 HLS 源） | **必改5** 连带 |
| 19 | 产物命名 | 「剧名 第X集.mp4」；MP4 下载按真实链接扩展名兜底 .mp4 | 队列 `safeName` 已是「剧名 第X集.mp4」（hls 与 mp4 同规则） | 已对齐 |
| 20 | bootstrap 维护方式 | 正本（`ios/ZhuijuAI/AppBootstrap.js`） | 旧拷贝 + 手工差异，无同步手段 | **必改1**：`scripts/sync-android-bootstrap.mjs` 生成（iOS 原文 + 21 处安卓补丁），`--check` 卡漂移 |

## 必改项落地映射

1. 网页脚本同步 → `scripts/sync-android-bootstrap.mjs`（21 处安卓补丁：桥接门控、原生解析器批量路径、暂停/重试按钮、HandleBack、标题清理、相对路径后缀、全屏 shim 跳过等，全部穷举在脚本 PATCHES 里）；一致性由 `--check` + Node 测试卡关。
2. 原生解析 → `PhoneDownloadResolver.validateResolution`（去 verified 硬门、kind 同时收 hls/mp4、mp4 的.m3u8 链接按 iOS 规则归一为 hls、`item.verified` 记真实值）；`resolve()` 未校验时探针 + strict=1 只重试一次（照 iOS `probeTentativeUrl` 语义：明确 402/403/404 或清单取不到才重试，探针不确定按原地址入队）；探针关闭自动重定向、手动逐跳校验（最多5跳：HTTPS/公网域名/默认端口/无用户信息 + DNS 公网地址校验），非法跳转不请求并走 strict 一次。`PhoneDownloadQueue.enqueue/retry` 去 verified 门槛；`isValidUrl` 去扩展名要求、保留 .html 页面拒绝。
3. HLS 跨域 → `DownloadAddressPolicy.child()` 只再验子资源自身（https/公网域名/默认端口/无用户信息）；`publicAddress` 内网拦截与 Clash fake-IP 放行不动。
4. 请求头 → mp4 整文件与 HLS 清单/分片/密钥统一加浏览器 UA（WebView 默认 UA，取不到用兜底浏览器 UA）、Referer（站点源）、Accept-Language。
5. HLS 产物 → `HlsDownloadEngine` 全部下完后 init+分片按序合成单文件（文件名用队列 `safeName` 的「剧名 第X集.mp4」），删除临时分片目录；`bundleSize` 对单文件返回文件大小。旧 `hls-<id>/index.m3u8` 记录：离线播放清单校验、MIME 选择（按扩展名）、删除整包、分享不可单文件，均保持兼容。
6. 并发/重试/失败原因 → 已对齐数值（分片并发 4、单片 1+3 尝试、整集并发 2）；HLS 整集失败原因补上「（原因），已重试 3 次」句式，与 iOS 一致。
7. 版本 → phone flavor `0.1.22` / code 33。
