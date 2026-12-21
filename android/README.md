# 追剧 AI Android 客户端

TV 已更新至 0.1.2（versionCode=3），以下旧版说明由本条覆盖。网络和播放故障恢复、遥控器布局与审查结果见 `TV_REVIEW_0.1.2.md`。workers.dev 无法访问时可打开 TV「网络设置」，使用网站域名并输入网站访问密码。

手机版最新测试版为 0.1.3（versionCode=4），TV 最新测试版为 0.1.1（versionCode=2），覆盖升级保留数据。两端倍速均为 1、1.5、2、2.5、3 倍。手机普通页面通过显示设置调速，原生视频全屏新增倍速按钮；TV 播放工具栏新增倍速按钮，记忆选择并在换集/换线后恢复。倍速为设备本地设置，不做跨设备覆盖。

线上账号后端已通过独立测试账号验证：网页、手机、TV 三份会话同时有效，进度共享，退出一个会话不影响其它会话。现有后端已经支持该行为，本次无需迁移数据库或修改登录限制。横屏、全屏与返回键修复和自动检查结果见 `PHONE_REVIEW_0.1.2.md`。

该目录是独立于网站的 Android 工程，包含两个构建变体：

- `phone`：`org.dpdns.zhuiju`，使用全屏 WebView 承载 `https://zhuiju.dpdns.org/`，支持站点登录、播放器全屏和返回键。
- `tv`：`org.dpdns.zhuiju.tv`，独立横屏原生界面，使用 Media3/ExoPlayer 播放，支持账号密码登录、搜索、分类、选集、线路切换、下一集和云端续播。

TV 端只接受本站接口返回的 HTTPS 片源。播放前由 `TvMaccmsParser.validatePlayUrl` 校验播放地址：必须是 HTTPS、不含账号信息，且路径以 `.m3u8` 或 `.mp4` 结尾；校验失败会提示并切换线路。接口地址与密钥在 TV 端「接口设置」中配置并保存到设备 SharedPreferences（默认接口地址为 `https://zhuiju.dpdns.org/tv/{key}/api.php/provide/vod`；构建内置密钥通过构建环境变量 `TVBOX_KEY` 或 `android/local.properties` 的 `TVBOX_KEY` 注入，不在代码中写死密钥值）。

## 构建

需要 JDK 17、Android SDK 35 和 Gradle 8.9。示例：

```powershell
$env:JAVA_HOME='C:\Users\kenzh\.tools\jdk-17.0.21+9'
$env:ANDROID_HOME='C:\Users\kenzh\Documents\Codex\2026-11-13\https-kenzhao11-github-io-kanju-clone\android-sdk'
& 'C:\Users\kenzh\Documents\Codex\2026-11-13\https-kenzhao11-github-io-kanju-clone\android-build-tools\gradle\gradle-8.9\bin\gradle.bat' -p 'C:\Users\kenzh\Documents\deepseek-harness\default-workspace\kanju-clone\android' :app:assemblePhoneDebug :app:assembleTvDebug
```

构建产物位于：

- `android/app/build/outputs/apk/phone/debug/app-phone-debug.apk`
- `android/app/build/outputs/apk/tv/debug/app-tv-debug.apk`

整理后的可安装文件位于 `android/dist/`：

- `zhuiju-phone-0.1.0-debug.apk`
- `zhuiju-tv-0.1.0-debug.apk`
- `SHA256SUMS.txt`

安装命令：

```powershell
adb install -r android/dist/zhuiju-phone-0.1.0-debug.apk
adb install -r android/dist/zhuiju-tv-0.1.0-debug.apk
```

当前 APK 使用 Android 调试签名，只适合本机安装验证，不应直接作为商店发布包。

## 手机版 0.1.1

针对登录、播放与线路切换无响应补充 WebView 兼容层：站内 API 改走网站同域并携带访问 Cookie；为缺少 `AbortSignal.timeout` 的内核提供兼容；HLS 1.5.17 及其许可证随 APK 打包；允许用户选集后异步换源启动视频。HTML 兼容脚本在页面模块执行前加载，不清空现有账号与观看记录。

修复版本为 `dist/zhuiju-phone-0.1.1-debug.apk`，沿用原手机版包名和签名，可直接覆盖安装。构建与 Android lint 通过（0 错误、3 条提示）；兼容脚本已验证登录 POST、进度 PUT 授权头、播放集数及线路参数与媒体地址不改写。尚未连接用户手机进行实际登录、解码和切线验证。
