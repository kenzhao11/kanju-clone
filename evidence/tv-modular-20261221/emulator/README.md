# 阶段 2 模拟器遥控器走查（2026-12-21）

- 设备：AVD `apu-test`（Android 14 / API 34 x86_64，Pinky 自带 adb 识别）
- 包：`:app:assembleTvDebug` 产物 `android/app/build/outputs/apk/tv/debug/app-tv-debug.apk`（debug，versionCode 13 / 0.1.12）
- 密钥：仅在构建时由桌面密钥文件读取到进程环境变量；未写入代码、日志或报告；未提交 APK。
- 静音：`adb shell cmd media_session volume --set 0`。
- 启动：`adb shell am start -W -n org.dpdns.zhuiju.tv/org.dpdns.zhuiju.TvComposeActivity`（COLD，TotalTime 4463ms，无崩溃）。
- 输入：`adb shell input keyevent`（DPAD 21/22/19/20/23、BACK 4）。

## 走查步骤与截图

| 步骤 | 操作 | 结果 | 截图 |
| --- | --- | --- | --- |
| 首页 | 冷启动等待数据加载 | 轮播/继续观看/片库数据加载正常 | `01-home.png` |
| 片库 | 侧栏进入「电视剧」片库，加载片库分类与海报网格 | `片库 · 电视剧`，分类与多行海报正常 | `02-catalog.png` |
| 搜索 | 进入搜索页 | 屏幕软键盘 Q 键聚焦、输入框未抢焦，热门分类与结果网格已加载 | `03-search.png` |
| 详情 | 打开剧集详情 | 背景剧照、主演/简介、线路与选集列表显示正常 | `04-detail.png`（疾风劲草）、`04b-detail-playable.png`（嫁金钗） |
| 播放 | 详情「开始播放」 | ExoPlayer 首帧到达，右上显示「播放中」；logcat `attempt line=默认 ... result=firstFrame` | `05-player-playing.png` |
| 播放控制 | DPAD_UP 呼出控制条 | 标题/集数/线路/进度/时间/倍速可见（00:37 / 48:10） | `06-player-controls.png` |
| 切换线路 | 进入「选择线路」弹窗，选择 `1080P-官方V` | 线路列表加载 15+ 项；切到 `1080P-官方V` 后首帧到达，进度延续（01:23 / 48:10） | `07-lines-dialog.png`、`08-line-switched.png` |
| 续播 | 退出回详情再「继续观看第1集」 | 保持 `1080P-官方V` 线路并从已保存进度续播（02:06 / 48:10，非 00:00） | `09-resume-playback.png` |

## 播放日志（无 URL / 无密钥）

见 `tv-playback-logcat.txt`：`默认` 首帧 → `1080P-官方V` 首帧 → 续播 `1080P-官方V` 首帧。
