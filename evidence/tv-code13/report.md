# TV 0.1.12 / versionCode 13 — HBO Max 风格改造

- 分支：`feat/tv-hbo-style`（基于 `feat/tv-redesign-jetstream` 当前最新，含第六、七项完整线路改动）
- commits：红测 `4ebb1ad`，主题红测 `836988c` / 主题修复 `c44e280`，共享组件 `3b5c854`，页面改版 `261bc13`，版本 `c465159`。
- 范围：只改外观与布局，不改数据契约、播放逻辑或线上 Worker；包名 `org.dpdns.zhuiju.tv`、debug 签名不变。
- 设计坐标：按 1920×1080 设计画布等比换算，避免不同 TV 密度下比例漂移。

## 全局

- 主题常量集中在 `TvHboTheme.kt`：近黑 `#08080C`、主文字纯白、次级 `#C8C8CD`、弱文字 `#96969E`、唯一暖金强调 `#FFD678`；字号/间距/圆角/边框/动效均用常量。
- 海报/卡片聚焦统一约 1.08 倍、白色细描边、柔和阴影、150ms 动画；按钮聚焦白底黑字、非聚焦半透明白底白字，移除绿色主题。
- 播放菜单、线路、设置、简介全文等弹窗统一深色半透明磨砂面板。

## 各页

- 左侧导航：96dp 线性图标栏；当前页图标白色实心并带小圆点；聚焦展开显示图标+文字并加暗色渐变层，离开收回；品牌字移到右上角一行。
- 首页：全屏铺底海报（优先 `vod_pic_slide`），左/底渐变；“为你精选”→超大标题（按长度自动缩小）→描边徽章+年份/类型→两行简介→白色胶囊“▶ 立即观看”+“热门片库”→长条指示点；轮播淡入淡出。续看改为 16:9 横卡，卡内底部白色进度条取真实播放进度，卡片下方片名+第几集，首屏完整露出。下方分类行竖海报，焦点下移时背景平滑上推并变暗，焦点行始终在可见区。
- 详情：整屏剧照背景+左侧渐变；片名、徽章/年份/类型/地区、主演导演一行、最多三行简介（聚焦/点击弹出全文面板）、“开始播放 / 继续观看第X集 / 选线路”。多集先显示 1–30、31–60 等分段再显示集数按钮，当前集高亮。
- 搜索：保留左右两栏与全部已验收焦点规则；键盘加大、白字、深色半透明底、聚焦白底黑字；结果区 4 列竖海报铺满右侧，片名一行在海报下方；分类胶囊选中白底黑字。
- 片库：顶部分类胶囊 + 竖海报网格，卡片规格与搜索结果一致。
- 播放器：底部渐变控制层、细进度条（聚焦变粗）、左下片名+第几集、线性图标按钮；错误只在深色面板显示一次且完整不截断。

## 验证

- TV 单测 **183/183**（failures/errors/skipped = 0），`lintTvDebug`、`assembleTvDebug`、`git diff --check` 通过。（含审核返修新增 4 条，见下）
- 新增 HBO 风格测试覆盖主题常量、导航展开/品牌位置、首页 16:9 续看卡与真实进度、主视觉/竖海报比例、详情演员/全文面板/分段选集、搜索 4 列与片库网格、播放控制层与磨砂弹窗、错误唯一显示。
- APK：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.12-code13-maccms-debug.apk`
  - SHA-256：`598848b068561fedbdb5beb293789252f761d6a300ba8639cbfd9b82851173c7`（审核返修后重打）
  - versionCode `13` / versionName `0.1.12`，debug 签名与包名不变。
- 截图（静音 `apu-test` 模拟器，1920×1080）：
  - 首页：`evidence/hbo-shots/home-final.png`
  - 首页与效果图并排：`evidence/hbo-shots/home-compare.png`
  - 导航展开：`evidence/hbo-shots/nav-expanded-final.png`
  - 详情：`evidence/hbo-shots/detail-final.png`
  - 详情/选集分段：`evidence/hbo-shots/detail-segments.png`
  - 搜索：`evidence/hbo-shots/search-final.png`
  - 片库：`evidence/hbo-shots/library-final.png`
  - 播放控制层：`evidence/hbo-shots/player-controls-final.png`
  - 播放菜单：`evidence/hbo-shots/playback-menu-final.png`
  - 选线路弹窗：`evidence/hbo-shots/line-dialog-final.png`
- 设备边界：仅在本地 `apu-test` 模拟器静音截图；未触碰 S20；未部署 Worker。


## 审核返修（P1/P2）

- 审核开发二指出两项回归：①播放进度条改造后只剩绘制与焦点修饰，丢失点击/拖动跳转（旧实现会 `seekTo` 并保存进度）；②详情页线路快捷行 `lines.take(8)` 截断，最多只显示 8 条。
- 红测 `d82c6bc`：`tappingPlayerProgressSeeksToTappedPosition`、`draggingPlayerProgressSeeksToTappedPosition` 断言点击/拖动进度条按位置 seek 并保存进度；`detailShowsEveryConfiguredLine` 断言 13 条线路全部可滚动显示。旧实现三条均失败。
- 修复 `e87fd04`：`HboSeekBar` 增加 `onValueChange` 与指针点击/水平拖动处理，按落点比例计算进度；控制层可见时父层不再抢走横向手势，避免双重跳转；播放器按新进度调用 `seekTo` 并保存续播位置。详情页线路行去掉 `take(8)`，弹窗打开时后台线路行从语义树隐藏，避免同名节点重复。
- 复跑：TV 单测 **182/182**（failures/errors/skipped = 0），`lintTvDebug`、`assembleTvDebug`、`git diff --check` 通过；APK 按修复后代码重打覆盖桌面（SHA-256 见上），版本、包名、debug 签名不变。
- 未重跑设备截图/验收，未触碰 S20，未合 main，未部署 Worker。


## 审核返修（拖动处理器不可达，第二轮 P1）

- 审核开发二复审指出：`HboSeekBar` 的 `detectTapGestures` 与 `detectHorizontalDragGestures` 写在同一个 `pointerInput` lambda 内；`detectTapGestures` 是挂起函数，会在 `awaitPointerEventScope` 中持续监听直到抬手，其后的 `detectHorizontalDragGestures` 永远不会执行。原拖动测试 `draggingPlayerProgressSeeksToTappedPosition` 假绿——它靠 swipe 抬手瞬间的 tap 落点命中目标进度，并未走 drag 路径。
- 红测 `3e5e50a`：`draggingPlayerProgressSeeksFollowsFingerBeforeRelease` 在手指按下并移动到 0.6 处、**尚未抬起时**断言已按落点 seek；旧实现在此刻 `seeks` 为空，`AssertionError` 失败。
- 修复 `c253d4f`：把 `detectTapGestures` 与 `detectHorizontalDragGestures` 拆成两个各自独立的 `pointerInput` 修饰符，二者各得一份事件流——点击走 tap、拖动走 drag，互不阻塞。点击路径 `tappingPlayerProgressSeeksToTappedPosition` 与遥控器左右快进快退 `controlBarLeftRightMovesFocusButProgressStillSeeks` 保持通过。
- 复跑：TV 单测 **183/183**（failures/errors/skipped = 0），`lintTvDebug`、`assembleTvDebug`、`git diff --check` 全过；APK 按修复后代码重打覆盖桌面（SHA-256 见上），versionCode 13 / 0.1.12、包名 `org.dpdns.zhuiju.tv`、debug 签名 `ad739539…aa386` 均不变。
- 未重跑设备截图/验收，未触碰 S20，未合 main，未部署 Worker。

## code13 真机焦点问题返修（2026-12-21）

- 需求：修复继续观看/热门行不上滚、搜索页误弹系统键盘、键盘按右落第4张且最右列裁切、首页侧栏展开焦点落电视剧四项问题。
- 红测：`5c192cd`，新增 `TvCode13FocusTest` 5 条契约测试：继续观看行完整可见、搜索进入 Q 键且输入框不获焦、A/P/L/清空按右统一到结果第1张、最右列边界、首页按左落 nav-首页。修复前问题2/3/4定向红；问题1在 Robolectric 默认焦点系统下会自动 bringIntoView，保留为回归契约并用 apu-test 模拟器实测补足设备证据。
- 修复：`9d75794`。
  - 首页继续观看、热门影视及分类行聚焦时，使用未裁剪 root 矩形 + 父级 ScrollState，在 Compose 默认焦点滚动后再次把整行（含片名/集数）滚入视口；卡片按左回当前页导航入口。
  - TV Activity 设置 `SOFT_INPUT_STATE_ALWAYS_HIDDEN`，进入搜索页主动把焦点请求到 Q 键，禁止系统输入法抢焦。
  - 屏幕键盘所有按键的 DPAD_RIGHT 都进入结果第1张；结果网格统一预留 `FocusClipPadding=18dp`，聚焦放大/阴影不撞右边界。
- 门禁：TV 单测 **188/188**（failures/errors/skipped=0）、`lintTvDebug`、`assembleTvDebug`、`git diff --check` 全过。
- 模拟器验收：仅本地静音 `apu-test`（1920×1080，设备序列 `emulator-5554`），未触碰 S20。`02-continue-focused.png` 显示继续观看行三张卡片的片名和第1集完整可见；`03-recent-focused.png` 显示热门影视行多列海报及标题/更新信息完整可见；`04-nav-expanded.png` 显示侧栏展开且首页入口获得当前页高亮焦点。证据目录：`evidence/tv-code13-focus-fix/`。
- APK：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.12-code13-focus-fix-maccms-debug.apk`，SHA-256 `2ea35da2cbd231d7b691c19a59cbf7907e0fc8b90b99e7e67f2b38ffd3219211`，versionCode 13 / 0.1.12，包名与 debug 签名不变。
- 边界：未合 main，未部署 Worker，未出正式发布包，未触碰 S20。

## 审核返修 P2（搜索键盘「⌫」按右导航，2026-12-21）

- 审核开发二指出：搜索键盘「⌫」按钮未接入统一的 DPAD_RIGHT 处理；相邻字母键按右会进入结果第 1 张，但「⌫」仍走默认焦点移动，和键盘任意按键按右的契约不一致。
- 红测 `d0efed4`：`rightFromKeyboardRowsFocusesFirstResult` 增加「⌫」按键覆盖；旧实现定向测试失败（`ComposeTimeoutException`，无法聚焦 `poster-search-r1`）。
- 修复 `8452d9e`：为「⌫」按钮增加 `onGloballyPositioned` 记录入口位置，并增加 DPAD_RIGHT 的 `onPreviewKeyEvent`，统一调用 `enterSearchResultsFrom("backspace")`；删除行为保持不变。
- 验证：定向测试通过；TV 单测 **188/188**（failures/errors/skipped=0），`lintTvDebug`、`assembleTvDebug`、`git diff --check` 全通过。
- APK：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.12-code13-focus-fix-maccms-debug.apk`，SHA-256 `0b0e80a2bf41c01cb237d663eea0bdb1ecc9f0e89a89041d87e419044c4d6342`，versionCode 13 / 0.1.12，包名与 debug 签名不变。
- 边界：未重跑模拟器截图/设备验收，未触碰 S20，未合 main，未部署 Worker。
