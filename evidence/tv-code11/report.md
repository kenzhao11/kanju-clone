# 阿噗影视 TV 0.1.10/code11：焦点修复

- 仓库：`C:/Users/kenzh/Documents/worktrees/kanju-tv-redesign`
- 分支：`feat/tv-redesign-jetstream`（未合 main，未出正式包）
- 红测提交：`4e82aa9`
- 修复提交：`886ce49`
- 版本：`0.1.10` / versionCode `11`；包名 `org.dpdns.zhuiju.tv`；debug 签名不变（证书 SHA-256 `ad739539e14fc0008ee4ab6075365ae36080fe2d9c50ff35595a02f9752aa386`）
- APK：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.10-code11-maccms-debug.apk`
- SHA-256：`f323f58eb1cad5a2f30e7c8f0b89ba8e88712bf575921d0fb50c70dff6b2336c`
- 未改线上 Worker；Worker 仍为 code10 的 `kanju-api` 版本 `611cc577-d7b3-41ff-9548-25bc8e1bbc6d`。

## 详情页 / 首页焦点

- 详情加载完成后统一聚焦「开始播放」（有历史时也选「开始播放」，不选「继续观看」）；`FocusRequester` 延迟 40ms 后重试请求，避免数据加载/布局前请求失败。
- 首页启动（数据加载后）聚焦轮播「立即观看」；`FocusRequester` 重试请求。
- 从详情返回上一来源页时按打开详情时点击的卡片 key 恢复焦点；首页 `home-recent/continue/shelf` 与搜索/片库卡片都有独立 FocusRequester 与 `poster-*` 测试 tag。大图点击也用 `home-hero-watch` key。
- 为避免启动自动焦点暂停轮播：启动落在「立即观看」的那一次焦点不设置暂停；用户离开按钮后再重新聚焦按钮时仍按原规则暂停轮播。
- 「开始播放」改为 `selected=false`，默认非聚焦为普通按钮样式，聚焦才显示亮绿色边框/背景与放大；`FocusButton` 聚焦样式统一为 `#1F6B54` 背景 + `GreenAccent` 亮边框 + 1.06 放大。

## 控制栏焦点 / 播放菜单

- 控制栏出现时 FocusRequester 指向「暂停/播放」；控制栏隐藏时焦点回到播放器根区域，DPAD_UP/DOWN 可唤出；进度条焦点由 `onFocusChanged` 跟踪，聚焦时左右快退/快进。
- `FocusButton` 统一明显聚焦态：亮色边框、深绿高亮背景、轻微放大。
- 「播放菜单」按钮绑定 FocusRequester，点击和 DPAD_CENTER/Enter 均可打开菜单；菜单打开后 FocusRequester 聚焦第一项「选集」；关闭/返回后恢复焦点到「播放菜单」按钮；菜单键（KEYCODE_MENU）保留。
- 控制栏操作交互 tick：控制栏可见时每次按键重置自动隐藏计时；打开菜单/线路弹窗时不自动隐藏；关闭后从最后操作起 5 秒再隐藏（`controlsAutoHideMs`）。
- 附带保持进度契约：`progressSnapshot` 跳过位置 0 以避免启动覆盖历史；ENDED 仍记录后清理以保持完成集清除行为。

## 验证

- 红测 `4e82aa9` 6 条新增测试在旧实现全部失败：
  `homeStartsFocusedOnHeroWatch`、`returningFromDetailRestoresClickedPosterFocus`、`detailFocusIsOnStartPlaybackNotSidebar`、`controlsAppearFocusedOnPauseAndPlaybackMenuOpensFromConfirm`、`playbackMenuButtonOpensByClickAndReturnsFocus`、`controlsAutoHideResetsAfterInteraction`。
- 修复后全量 TV 单测 **135/135**（failures/errors/skipped=0）、`lintTvDebug`、`assembleTvDebug` 通过。
- aapt：`org.dpdns.zhuiju.tv`，versionCode 11 / versionName 0.1.10；签名证书不变。
- code10 的硬解/软解首帧自动切软解、后台门控、软解 READY 无首帧换线、预解析、播放超时等测试仍在 135 条全量中通过。

## 未完成验收（Pinky 模拟器阻塞）

- Pinky adb 当前仅列出 `SM_G9810`（S20，Hark 验收），没有模拟器；按要求未安装到 S20、未用浏览器替代。
- 未执行 adb input keyevent 遥控全流程实测，未取得详情页刚进入/控制栏刚唤出/焦点在播放菜单/菜单打开截图，也未做硬解软解各播一部的 onRenderedFirstFrame 实机日志/回归。
- 需要 Ken 启动 Pinky 模拟器后补：截图、adb keyevent 流程、硬/软解各一部首帧日志；S20 真机由 Hark 验收。
