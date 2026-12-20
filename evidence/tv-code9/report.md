# 阿噗影视 TV 0.1.8/code9：TV 图标与横幅

- 源图：`C:/Users/kenzh/Downloads/apu-tv-logo-v3.png`（1024×1024 PNG，SHA-256 `e1d629a21cbd75b74bc92575b211ae4cced81b76942ebf3f8921e4bd271837b8`，与本次附件同一文件）。
- 只改 `android/app/src/tv/res`，Phone 资源未动。
- 生成脚本：`scripts/generate-tv-icons.py`。
- 图标（TV flavor）：
  - legacy `mipmap-mdpi..xxxhdpi/ic_launcher.png`：48/72/96/144/192 px
  - legacy round `ic_launcher_round.png`：48/72/96/144/192 px
  - 自适应前景 `ic_launcher_foreground.png`：108/162/216/324/432 px；主体放在中心 66dp 安全圆内，不裁掉人物/文字
  - `mipmap-anydpi-v26/ic_launcher.xml`、`ic_launcher_round.xml`：背景 `@color/ic_launcher_background`（取自源图边缘 `#16084F`），前景 `@mipmap/ic_launcher_foreground`
- Manifest：`android:icon="@mipmap/ic_launcher"`、`android:roundIcon="@mipmap/ic_launcher_round"`、`android:banner="@drawable/tv_banner_art"`（TV manifest 覆盖 main，Phone 图标未改动）。
- Banner：`android/app/src/tv/res/drawable-nodpi/tv_banner_art.png` 320×180，左侧图标、右侧「阿噗影视 TV」；APK 内同尺寸已验证。
- 版本：`0.1.8` / versionCode `9`；包名 `org.dpdns.zhuiju.tv`；debug 签名证书 SHA-256 `ad739539e14fc0008ee4ab6075365ae36080fe2d9c50ff35595a02f9752aa386`。
- APK：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.8-code9-maccms-debug.apk`，SHA-256 `56b0b2cacb52adb3bcba5607b07187d796006689783a86d89776ee78136a6cb6`。
- 门禁：TV 单测 **122/122**、`lintTvDebug`、`assembleTvDebug` 通过；aapt 显示 versionCode 9/versionName 0.1.8，icon 资源指向 `mipmap-anydpi-v26/ic_launcher.xml`，banner 资源已打包。
- 未完成：Pinky adb 当前只有 S20（SM_G9810），无模拟器；按 Ken 要求未安装、未截图（桌面/应用列表图标、TV 横幅截图均无）、未做 code8 功能模拟器复核，未触碰 S20、未用浏览器替代。
