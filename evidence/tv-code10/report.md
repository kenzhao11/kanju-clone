# 阿噗影视 TV 0.1.9/code10：有声无画、背景图、控制栏/焦点修复

- 仓库：`C:/Users/kenzh/Documents/worktrees/kanju-tv-redesign`
- 分支：`feat/tv-redesign-jetstream`（未合 main，未出正式包）
- 红测提交：`ef8da66`
- 修复提交：`e53a7b9`
- 版本：`0.1.9` / versionCode `10`；包名 `org.dpdns.zhuiju.tv`；debug 签名不变（证书 SHA-256 `ad739539e14fc0008ee4ab6075365ae36080fe2d9c50ff35595a02f9752aa386`）
- APK：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.9-code10-maccms-debug.apk`
- SHA-256：`60056c20a5dfbc694f9c94d26e9f9cddb700720375de9727fff6a6da729b3420`

## 一、有声无画（播放画面层）

- 复核结论：旧实现用 `AndroidView(factory = { player?.createView(p) })` 包装 `PlayerView`，默认是 SurfaceView；`AndroidView` 无 `key(player)`/update 绑定，换线或换集后仍可能绑定首次创建的旧 View，且父级 Box 有 `background(Color.Black)` 与半透明控制层。针对“AudioTrack 在播、解码器启动但无画面”的高概率原因是 SurfaceView/Compose 旧视图绑定与画面层遮挡。
- 修复：
  - 新增 `tv/res/layout/tv_player_view.xml`，`PlayerView` 使用 `app:surface_type="texture_view"`、`app:use_controller="false"`、透明背景；`ExoPlayback.createView` inflate 该布局并重新 `view.player = exoPlayer`。
  - Compose 播放区使用 `key(player) { AndroidView(...) }`，换线/换集/切前后台后重建并绑定当前播放器的 TextureView；播放器根节点可聚焦且 `PlayerView` 不再抢焦点。
  - `onRenderedFirstFrame()` 到达后才显示「播放中」；未首帧时显示「正在加载画面…」；可查看 logcat `TvPlayback` 的 `onRenderedFirstFrame` 日志（未打印播放 URL/密钥）。
- 解码切换：播放菜单新增「解码：硬解 / 软解」；硬解为默认 `MediaCodecSelector.DEFAULT`，软解仅选择 `c2.android.*` / `OMX.google.*`；选择写入 SharedPreferences（`softwareDecoding`）。硬解 5 秒内未收到首帧会自动切软解重试同一线路同进度，Toast「已切换软件解码」。

## 二、首页轮播大图与详情背景模糊

- 调研来源：正式 D1 已有 `shows.backdrop`，由 `worker/api/src/feed-sync.js` 从片源/目录 `backdrop_url` 写入，并非新增外部 TMDB/豆瓣依赖。苹果CMS 的 list/detail 行新增 `vod_pic_slide` 返回 `backdrop`；客户端 `TvShow.backdrop` 优先使用它。
- 覆盖率（生产接口实测）：首页热门前 10 部中 **9 部**有非空 `vod_pic_slide`；前 60 部 **47 部**有值；《今天是太阳雨》有横版 1920×1080。抽查前 10 部+目标剧的 10 张横版图：9 张宽 ≥1280（另 1 张 860×484）。
- 无横版图时：背景用同一张竖版海报做 `blur(22.dp)` + 暗色渐变铺底，右侧按原比例 `ContentScale.Fit` 展示清晰竖版海报（不拉伸）。详情页和首页轮播均按此规则；`tvPosterRequest` 改为 `Precision.EXACT`，按显示尺寸请求。
- Worker：部署前 `kanju-api` 回滚版本 `9dc8d944-7669-4465-b59c-0173181dafe0`；本次部署新版本 `611cc577-d7b3-41ff-9548-25bc8e1bbc6d`（加 `vod_pic_slide`，未放开 http，未动密钥）。

## 三、小问题

- 控制栏隐藏时强制聚焦播放器根区域，DPAD_UP/DOWN/CENTER/Enter 可稳定唤出控制栏；控制栏显示时左右交还焦点，进度条焦点才快退快进。
- 详情页默认 `FocusRequester` 聚焦「开始播放」。
- 删除旧未使用的 `android/app/src/tv/res/drawable-nodpi/tv_banner.png`（APK 内已无此资源）。

## 四、验证与门禁

- TV 单测 **129/129**（failures/errors/skipped=0），包含：硬解无首帧自动切软解、解码选项记忆、播放菜单解码切换、隐藏控制栏上下键唤出、详情页默认焦点、后台/首帧/切线路等。
- `lintTvDebug`、`assembleTvDebug` 通过；APK aapt：versionCode `10`/versionName `0.1.9`，icon 指向 `mipmap-anydpi-v26/ic_launcher.xml`。
- `Tests/maccms-api.test.mjs` 15/15；全量 Node 测试 **234/234** 通过。
- APK 检查：`tv_banner.png` 不在包内；`tv_banner_art.png` 320×180；`res/layout/tv_player_view.xml` 的 `surface_type` 为 `0x2`（texture_view），`use_controller=0x0`。

## 五、阻塞/未完成验收

- Pinky adb 当前仅列出 S20 真机（`SM_G9810`，Hark 验收），**没有模拟器**；按 Ken 要求未安装到 S20、未用浏览器/其他模拟器替代。
- 因此未取得：桌面/应用列表截图、轮播两张截图、播放有画面截图、解码菜单截图、硬解/软解各测 4 部的 onRenderedFirstFrame 日志/截图；S20 真实画面层问题需 Ken/Hark 在真机复验，code8 功能模拟器复核也未完成。未合 main、未出正式包。

## 六、审核返修 P1（2026-12-20）

- 红测提交：`bc6ee98`；返修提交：`a75cab1`。
- P1a：首帧/起播超时协程改为以 `inForeground` 为键，ON_STOP 立即置前台为 false 并取消定时器（恢复 ON_START 后才重新计时），不会在后台触发软解重建/持久化；新增 `firstFrameTimeoutDoesNotFireWhileAppStopped`（前进后台后推进 5 秒，players 仍为 1、savedSoftwareDecoding 为 false、播放器已暂停）。
- P1b：起播超时只在 `STATE_READY && firstFrameRendered` 时算成功；软解 5 秒内无首帧也进入同一 `failoverFrom` 换线/全部失败报错，`softwareDecoding` 允许换线后有界重试，并在 `TvPlayback` 写 `software first frame timeout; failover` 日志；新增 `softwareReadyWithoutFirstFrameFailsOverAfterTimeout`（软解 READY 无首帧 5 秒后切到线路A）。
- 复跑门禁：TV 单测 **129/129**、lintTvDebug、assembleTvDebug 通过；新 APK SHA-256 `60056c20a5dfbc694f9c94d26e9f9cddb700720375de9727fff6a6da729b3420`，签名不变。
