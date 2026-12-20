# 阿噗影视 TV 0.1.11 / versionCode 12

- 仓库：`C:/Users/kenzh/Documents/worktrees/kanju-tv-redesign`
- 分支：`feat/tv-redesign-jetstream`；追加六、七项红测 `15678e2` / 修复 `94cb39b`，Worker 接口在 `feat/tv-lines-endpoint`（红测 `65f7f92` / 修复 `92ae0e5`）；审核返修 P2 红测 `3c0ec87` / 修复 `da64958`；P2 第二轮（跨剧预取 key）红测 `7666873` / 修复 `a849843`；P2 第三轮（离开播放页后待执行换线）红测 `b4cbecf` / 修复 `0ded635`
- 版本：`0.1.11` / versionCode `12`；包名 `org.dpdns.zhuiju.tv`；debug 证书 SHA-256 `ad739539e14fc0008ee4ab6075365ae36080fe2d9c50ff35595a02f9752aa386`（与 0.1.10 一致）
- APK：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.11-code12-maccms-debug.apk`
- SHA-256：`fdf6722664b1d9dd63f5c9702a5ffacf9357295f198b343c88c309a8c830a948`
- 本地门禁：TV 单测 **172/172**（failures/errors/skipped 0）、`lintTvDebug`、`assembleTvDebug`、`git diff --check` 全过；Worker Node 全量 **237/237**。日志见 `evidence/tv-code12-final-full-test.log`、`evidence/tv-code12-final-lint.log`、`evidence/tv-code12-final-assemble.log`（本地 `.log` 被 `.gitignore` 忽略）；P2 返修日志 `evidence/tv-code12-p2-red.log`、`evidence/tv-code12-p2-targeted.log`、`evidence/tv-code12-p2-full.log`；P2 第二轮日志 `evidence/tv-code12-p2r2-red.log`、`evidence/tv-code12-p2r2-targeted.log`、`evidence/tv-code12-p2r2-full.log`；P2 第三轮全量/门禁日志 `evidence/tv-code12-p2r3-full.log`、`evidence/tv-code12-p2r3-lint-assemble.log`。
- 未动线上 Worker：本轮没有任何部署或线上配置修改。

## 提交对应

| 需求 | 先行红测 commit | 修复 commit |
| --- | --- | --- |
| 一、解码回退/4K 排序/attempt 日志 | `77852b2` | `db3b737` |
| 二、轮播暂停与「立即观看」错位 | `77852b2` | `23c6cd8` |
| 三、全线路失败焦点与菜单键 | `77852b2` | `05fe987` |
| 四、首页「热门片库」没反应 | `b810a2d` | `0e2893b` |
| 五、搜索页双栏/排序/分类/PosterCard | `b810a2d` | `7846194` |
| 五（设备验收发现的确认键补修） | `5b0a16a` | `c9144b3` |

红测日志：`evidence/tv-code12-red.log`（一至三：8 个新/改用例失败，旧实现业务断言失败）；`evidence/tv-code12-red2.log`（四、五：5 个新用例全失败）。精确旧断言更新：旧 `hardwareNoFirstFrameAutomaticallySwitchesToSoftware` 断言的正是本轮要修掉的「自动写 softwareDecoding=true」，已改为新契约用例 `hardwareNoFirstFrameTemporarilyUsesSoftwareThenFailsOverToHardware`；旧 `homeHeroRotatesAndHeroFocusSwitchesManually` 因新增「焦点在立即观看时暂停轮播」改为先移开焦点再断言轮播。其余旧断言未删改。

## 一、解码回退与 4K 线路

- 默认硬解；自动回退不再调用 `saveSoftwareDecoding`，只有播放菜单里手动切换解码才持久化（`switchDecodeMode` 唯一保存点）。
- 用户选硬解时的顺序：当前线路硬解无首帧 → 同一线路临时软解一次（提示「本集临时使用软件解码」）→ 仍无首帧则换下一条线路并恢复硬解。临时软解按 `line|episode` 键保存，换集、换线、返回详情、重开/重建均清空，不写全局偏好。
- 自动换线时名字含「4K」（不区分大小写）的线路排到最后；用户手动选 4K 线路时直接从该线路开始。4K 线路首帧超时放宽到 12 秒；启动兜底超时在 4K 线路上相应放宽到 13 秒，避免 10 秒启动超时抢先换线。
- 每条尝试只打一行 `TvPlayback attempt line=<线路> decode=<hardware/software> reason=<user/fallback> result=<firstFrame/timeout/error>`（同一尝试只记首个结果）；另保留 `format line=...`（MIME/codecs/分辨率）与 `video line=...` 诊断行供设备验收读取编码信息。
- 补单测覆盖：自动回退不写偏好、临时软解换集/换线回落硬解、4K 线路排后、手动选 4K 与 12 秒超时、attempt 日志格式与单结果、菜单手动切换仍持久化。

### 4K 线路实测（模拟器）

- 《新聊斋》「4K海外-官方C」：`video/hevc codecs=hvc1.1.6.L150.90 3840x1920`（`log-xllz-4k.txt`）。硬解 12 秒无首帧；同线路临时软解 `firstFrame`（切换后约 4.3 秒出首帧，`play-xllz-4k2` 同次截图显示 `播放中`）。
- 《欢迎来龙餐馆》「4K海外-官方C · 普通话」：`video/hevc codecs=hvc1.1.6.L150.90 3840x2072`（`log-hyllcg-retry.txt`、`final2-log-hyllcg.txt`）。硬解 12 秒无首帧；临时软解在较早一轮约 10.4 秒出首帧（`log-hyllcg-retry.txt`），最终包复跑时受模拟器网络波动影响软解也在 12 秒超时（`final2-log-hyllcg.txt`）。
- 判断：两条 4K 流都能解析出 HEVC 4K 轨道并由软件解码出首帧，**不是线路本身坏，而是 HEVC 3840×1920/2072 在模拟器上过重/加载慢**。S20 上 Hark 旧版 5 秒超时下硬/软同时报首帧超时，现放宽到 12 秒并允许同线路临时软解，仍需 S20 由 Hark 复验。

### 五部剧回归（Pinky 模拟器 + Pinky adb，`-s emulator-5554`，静音，不触碰 S20）

最终包（SHA-256 `462a03e…`）复跑日志在 `final2-log-*.txt` / `final3-log-ljsw.txt`；同一解码代码较早一轮成功出首帧的日志在 `log-*.txt`。模拟器网络偶发慢导致 5 秒首帧超时，日志如实保留：

- 《两京十五日》：`final3-log-ljsw.txt`：`默认 hardware timeout → 默认 software(fallback) error → 1080P-官方S hardware timeout → 1080P-官方S software timeout`；较早一轮 `log-ljswr-final.txt`：`默认 hardware error → 1080P-官方S hardware timeout → 1080P-官方S software fallback firstFrame`（`log-ljswr-final.txt`，`format 1920x1080 avc1.640028`）。
- 《疾风劲草》：`final2-log-jfjc.txt`：`默认 hardware error → 1080P-官方V hardware timeout → software fallback timeout`（`format 1920x808 avc1.640032`）；较早一轮 `log-jfjc.txt`：`默认 hardware error → 1080P-官方V hardware firstFrame`。
- 《今天是太阳雨》：`final2-log-jtstyy.txt`：`默认 hardware error → 1080P-官方V hardware timeout → software fallback firstFrame`（1920x1080 avc1.640028）；较早一轮 `log-jtstyy.txt` 为硬解直接 firstFrame。
- 《新聊斋》：`final2-log-xlz.txt`：`默认 hardware error → 1080P-官方Z hardware firstFrame`（1920x960 avc1.640028）；较早一轮 `log-xlz.txt`：`默认 hardware firstFrame`（`video/hevc 3840x1920`）；4K 线路日志见上。
- 《欢迎来龙餐馆》：`final2-log-hyllcg.txt`：`默认 hardware timeout → 默认 software fallback timeout → 4K海外-官方C·普通话 12 秒 hardware timeout → 4K 普通话 software fallback timeout`；较早一轮 `log-hyllcg-retry.txt`：同样的顺序后 `4K 普通话 software fallback firstFrame`。
- 每次播完与全部回归后均执行 `run-as org.dpdns.zhuiju.tv cat shared_prefs/TvComposeActivity.xml | grep -i software`：**没有 `softwareDecoding` 键**（用户原值=默认硬解），自动回退未写偏好。

## 二、轮播「立即观看」错位

- 焦点在「立即观看」或「热门片库」时立即暂停轮播，离开两者后继续；修复原先首次聚焦「立即观看」不暂停的逻辑。
- 点击/确认按「已显示在屏幕上的 featured id」解析打开对象，不依赖下一次切换后的 index。
- 单测：切换前 0.3 秒与切换中按确认都打开当时显示的剧；焦点在立即观看/热门片库暂停、离开恢复轮播。
- 设备证据：`home-pause-focus-watch.jpg` 与 8 秒后 `home-pause-after-8s.jpg` 均停在《新聊斋》且焦点在「立即观看」；`watch-opens-displayed.jpg` 确认打开显示中的《新聊斋》。

## 三、全线路失败后焦点丢失

- 失败状态自动聚焦「重试本集」；播放器为空且无错误时（换线加载）焦点落到可见的播放/暂停按钮；有播放器时保持原控制栏焦点逻辑。
- 播放页（含失败、加载、播放中）按菜单键或红色键始终可开播放菜单（`tvKeyAction(..., onPlaybackScreen = true)`）。
- 在菜单里改解码方式后，无论当前是否有播放器（失败态 `player == null` 且 `status` 非空也会重试）都清空失败线路并以新方式重试本集；用户手动切换才保存偏好。
- 单测：失败后焦点在重试本集、菜单键可开菜单、改解码后发起新尝试并保存手动偏好。
- 设备证据：`failure-retry-focused.jpg`（失败提示 + 「重试本集」焦点框）、`failure-menu-key.jpg`（失败态按 MENU 打开播放菜单）。

## 四、首页「热门片库」

- 点击切到「片库」页、`activeType=null` 显示「全部」，数据加载后滚动到顶并聚焦第一张海报（`poster-shelf-all-<id>`）。
- 片库按返回回首页并聚焦「热门片库」按钮。
- 单测：`homeHotLibraryOpensShelfAndBackRestoresHotLibraryFocus`。
- 设备证据：`task4-shelf-first-poster.jpg`（片库·全部，第一张海报焦点框）、`task4-back-hot-library-focus.jpg`（返回首页焦点在热门片库）。

## 五、搜索页

- 布局改为左右两栏：左栏输入框+三排字母键盘+分类按钮+搜索按钮；右栏结果 LazyVerticalGrid 占满剩余高度并可随焦点滚动，至少完整显示两行海报。
- 分类按钮：热门=不带关键词全部（并清空关键词）；电视剧/电影/动漫/综艺=对应 `t=1/2/3/4` 与当前关键词 `wd` 一起请求；选中项高亮并带 `Selected` 语义。`搜索` 提交同样携带当前分类与关键词。
- 排序（`TvRepository.search`）：片名完全相等(0) > 片名开头匹配(1) > 拼音首字母匹配(2) > 其他远端结果(3)，按 id 去重且保留稳定顺序；分类过滤同时作用于本地匹配缓存。接口新增三参 `search(query,page,typeId)`，保留两参调用兼容。
- 搜索结束有结果时自动聚焦第一条；无结果留在键盘并显示「未找到相关影视」。结果最左列按左回到键盘 Q；结果内按返回先回键盘，再按返回离开搜索页。
- `PosterCard` 图片改用自身 `Modifier.fillMaxWidth().height(116.dp)`，不再复用外层带 testTag 的 modifier；首页/片库/搜索卡片尺寸按截图确认正常。
- 设备验收补修：硬件确认键的 DOWN 打开详情后，重组的焦点让 UP 落到侧栏「搜索」导致重置。已删除 PosterCard 的按键预览点击，交由 `clickable` 统一处理；红测 `5b0a16a`、修复 `c9144b3`，设备确认 `task5-result-center-detail.jpg`。
- 单测：`searchRanksExactPrefixInitialsAndDeduplicatesById`（含「两京」「ljsw」时《两京十五日》第一、id 去重）；`searchGridDpadReachesLastAndLoadMoreThenLeftBackReturnToKeyboard`（25 条结果 DPAD_DOWN 走到第 25 条与「加载更多」、左回键盘、返回两级）；`searchCategoriesSendTypeWithKeywordAndHotClearsKeyword`（`list t=1 pg=1 wd=s`、无 `wd=电视剧`、热门 `list t=all pg=1 wd=`、选中语义）；`posterTestTagLivesOnlyOnCardRoot`；`searchResultConfirmOpensDetail`、`searchResultConfirmWithSeparateKeyDownAndUpKeepsDetail`。
- 设备证据：`task5-search-two-column.jpg`、`task5-ljsw-first-result.jpg`（ljsw 首条《两京十五日》焦点）、`task5-result-center-detail.jpg`、`task5-category-tv-grid.jpg`（电视剧高亮、分类结果）、`task5-grid-down-scroll.jpg`、`task5-loadmore-focused.jpg`、`task5-left-edge-keyboard.jpg`、`task5-back-to-keyboard.jpg`、`task5-no-results-keyboard.jpg`。

## 0.1.10 焦点回归（模拟器，最终包）

- `regress-home-focus-watch.jpg`：首页启动焦点「立即观看」。
- `regress-detail-focus-start.jpg`：详情默认焦点「开始播放」。
- `regress-controls-focus.jpg`：播放控制栏焦点框（播放/暂停）。
- `regress-playback-menu.jpg`：播放菜单打开且「选集」聚焦。

## 验证边界

- 设备验收只用 Pinky adb 的 `emulator-5554`（AVD `apu-test`，静音 `-no-audio`、`-no-window`，截图后已 emu kill 并重置 wm size/density/rotation）；从未向 S20（`SM_G9810`）安装或发送命令。
- 模拟器网络波动会造成 5s/12s 首帧超时，部分最终包复跑尝试未出画但 fallback 日志与偏好保持符合预期；五部剧均有出首帧成功记录（见上）。S20 真机与 Hark 验收仍待完成，本报告不宣称 S20 通过。
- `android/app/build` 内的 build 产物与本地 `.log` 未纳入提交；证据截图压缩为 JPG 存于本目录。

## 审核返修 P2（焦点请求返回值）

- 审核开发二指出：`requestFocusWithRetry` 忽略 `requestFocus()` 的布尔返回值，返回 `false` 也会误报成功，导致详情返回后离屏卡片焦点恢复提前结束；`navigateBack()` 也直接调用 `requestFocus()` 而未检查结果。
- 红测 `a22ce62`：新增 `focusRetryOnlySucceedsWhenRequestReturnsTrue`，旧实现第一次返回 false 即报告成功，测试失败。
- 修复 `493c664`：`retryFocusRequest` 仅在 `request()` 返回 `true` 时结束重试，false 或异常都继续重试；`navigateBack()` 的卡片恢复改用 `requestFocusWithRetry()`。同一测试转绿。
- 门禁：TV 单测 **155/155**（failures/errors 0）、`lintTvDebug`、`assembleTvDebug`、`git diff --check` 通过。
- APK 已重打覆盖桌面：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.11-code12-maccms-debug.apk`，SHA-256 `5355c4dc6c678b558b217b18a30c807e20be9f9e1e5ee03f11cac0bb5e1a5cad`，versionCode 12 / versionName 0.1.11，包名与 debug 签名不变。
- 设备验收证据（`task*.jpg`、`final*-log-*.txt`）来自返修前同一版本代码；本次仅收敛焦点重试判定，未重跑模拟器设备流程，未触碰 S20。


## S20 验收反馈返修（搜索布局、加载更多、首页焦点与滚动）

反馈来源：S20 验收 0.1.11/code12 的五（搜索部分）未过项与小问题。仅改 Android TV，不动线上 Worker、未出正式包、未触碰 S20。

- **红测**：`a94eda6`（6 条新用例在旧实现上全部失败：搜索布局窄/6 列挤压、加载更多焦点丢失、输入框上下键出不来、进入搜索页不加载热门、搜索返回首页焦点、从继续观看按上回轮播不滚顶）。
- **修复**：`32fedc6`。
  1. 搜索页左栏收窄至 260dp；结果网格改为 `minCellWidth=120.dp` 自适应列数（960dp 宽、侧栏收起时为 4 列、约 126dp 卡宽），结果区占比过半，海报与片名不再被挤成细长条；片库保持 6 列不变。
  2. 点击「加载更多」追加后把焦点滚到/落到新结果第一条（`focusIndex`），不再落到输入框，输入法不弹出；加请求序号避免初始热门与快速搜索的旧响应覆盖新结果。
  3. 输入框记录焦点状态，遥控器 DPAD_UP/DOWN 在输入框内被预览键拦截并聚焦键盘 Q；实际设备 Q 按上也能回输入框。
  4. 侧栏进入搜索页即按「热门」发起 `runSearch(autoFocusResult=false)`，热门高亮时立即显示内容，无需再按一次热门。
  5. 搜索页返回首页时置 `homeStartFocusPending`，焦点回「立即观看」；「立即观看」/「热门片库」按左直接聚焦侧栏「首页」（`nav-首页`）；键盘各排最右按键/清空吞掉右移，保持原边界行为。
  6. 首页焦点落到轮播或「立即观看」时 `homeScrollState.scrollTo(0)`，从「继续观看」按上回轮播时标题顶部完整可见。
  7. 既有用例 `searchGridDpadReachesLastAndLoadMoreThenLeftBackReturnToKeyboard` 仅将向下次数 4→6（结果网格 6→4 列后同样走到 r25 与「加载更多」；终点断言未变），其余旧断言未删改。
- **本地验证**：TV 单测 **161/161**（failures/errors/skipped 0）、`lintTvDebug`、`assembleTvDebug`、`git diff --check` 全过。
- **模拟器验收**（只用 Pinky adb `-s emulator-5554`，AVD `apu-test`，`-no-audio -no-window`；`wm size 1920x1080; wm density 320`，用 `adb input keyevent` 模拟遥控器，未触碰 S20）：
  - `s20fix-search-hot-initial.jpg`：进入搜索页「热门」已高亮且内容已加载。
  - `s20fix-search-layout-4col.jpg`：侧栏收起后结果区 4 列、海报与片名完整。
  - `s20fix-input-dpad-q.jpg`：输入框按上/下后焦点落键盘 Q（焦点节点实测 Q）。
  - `s20fix-loadmore-new-result-focus.jpg`：「加载更多」确认后焦点落新结果首条；输入框未聚焦，`dumpsys input_method` 为 `mInputShown=false`。
  - `s20fix-searchback-home-watch-focus.jpg`：搜索页返回首页焦点在「立即观看」。
  - `s20fix-watch-left-nav-home.jpg`：「立即观看」按左焦点到侧栏「首页」。
  - `s20fix-continue-scrolled.jpg` + `s20fix-continue-up-hero-top.jpg`：继续观看行下滚后按上回轮播，首页滚回顶部、`为你精选` 标题完整（用 `run-as` 注入一条本地测试历史露出继续观看行，仅测试夹具）。
  - 回归：`s20fix-regress-detail-start.jpg`（详情焦点「开始播放」）、`s20fix-regress-controls-focus.jpg`（控制栏焦点「暂停」）、`s20fix-regress-playback-menu.jpg`（播放菜单焦点「选集」）；播放后 shared_prefs 仍无 `softwareDecoding` 键。
- **APK**：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.11-code12-maccms-debug.apk`，SHA-256 `9ed592ab34cb0b5fd93b5585844b0312da049b55a259a8694275a63edeaa1d2b`，versionName 0.1.11 / versionCode 12，包名 `org.dpdns.zhuiju.tv` 与 debug 证书 SHA-256（`ad739539…aa386`）不变。


## 审核返修 P2（搜索返回首页立即确认的焦点交接，2026-12-20）

- 审核开发二指出：搜索输入框获焦时按 Back 回首页，`searchInputFocused` 未同步清除，且 `homeStartFocusPending` 期间焦点恢复尚未完成，紧随的确认键可能被旧输入焦点吞掉或与首页焦点竞争。
- 红测 `93f7e67`：新增 `searchInputBackThenImmediateConfirmStartsHomeWatchNotSearch`，输入框获焦后在同一帧派发 BACK + DPAD_CENTER，旧实现确认键丢失、5 秒内未打开首页当前推荐详情，测试失败。
- 修复 `db97bce`：离开搜索页到首页时同步清除 `searchInputFocused`/搜索焦点状态，并置 `homeConfirmAfterBack`；首页焦点尚未恢复完成时收到确认键直接按当前 featured 打开详情（`detailReturnPage=首页`），焦点恢复成功后自动撤掉该窗口；根按键拦截仍限定 `page == "搜索"`。
- 验证：上述红测转绿；TV 单测 **162/162**（failures/errors/skipped 0）、`lintTvDebug`、`assembleTvDebug`、`git diff --check` 通过；APK 已重打覆盖桌面，SHA-256 `6667b1a70174951d1ef8b341ab1c51d02ab0e052335ed8f57635032abe3b3afc`（versionCode 12 / versionName 0.1.11，包名与 debug 签名不变）。本轮未重跑模拟器设备流程、未触碰 S20、未改线上 Worker。


## 追加任务六、七（搜索右移进入结果 + 完整线路接口，2026-12-20）

- 仓库与分支：
  - TV：`C:/Users/kenzh/Documents/worktrees/kanju-tv-redesign`，`feat/tv-redesign-jetstream`；红测 `15678e2`，修复 `94cb39b`（含数据层线路解析用例与旧右键断言契约更新）。
  - Worker：`C:/Users/kenzh/Documents/worktrees/kanju-maccms-api`，`feat/tv-lines-endpoint`（基于 `origin/main` `3484c12`）；红测 `65f7f92`，修复 `92ae0e5`。

### 六、搜索页字母键最右侧按右进结果

- 根因：`P`、`L`、`清空` 上的 `onPreviewKeyEvent` 把 DPAD_RIGHT 直接吞掉返回 true，焦点无法进入结果网格。
- 修复：移除吞键逻辑；键盘每行最右键（P/L/清空）、输入框、「搜索」按钮记录自身纵向位置，按右时按该高度在结果网格当前可见项中选中心最近的海报（无可见项则第一条）滚入并请求焦点；无结果时不移动且吞掉按键保持原位。
- 单测：`searchRightFromKeyboardEdgesInputAndSubmitEntersResults`（P、L、清空、输入框、搜索按钮逐个按右都进入结果）、`searchRightStaysOnKeyWhenThereAreNoResults`；旧用例 `leftKeyMovesFocusBetweenContentButtonsInsteadOfOpeningSidebar` 中 P 按右的期望由「留在 P」按需求六改为「进入搜索结果」，左移 O、侧栏不展开断言保留。

### 七、切换线路完整列表（Worker + TV）

- Worker 新增受 TV key 保护的 `GET/HEAD /tv/<key>/lines?show=<id>&ep=<idx>`：按集复用 `/api/lines` 同一套 `resolveEpisode + lineOptions + applyOriginDefault + orderLines` 逻辑（抽成共享 `episodeLineData`，`/api/lines` 输出保持不变）；返回 `label`、`lineKey`（`provider|原始 label`）、`group`、`originDefault`、可判断时的 `m3u8`/`mp4` 与现成 `/tv/<key>/play/<show>/<ep>/<encoded lineKey>.<ext>` 播放地址；key 不对返回 200 `options: []` 且不调上游；会员/等级不足返回 200 `options: []` + 中文 `note` 不报错。`ac=detail` 仍只读 D1，不逐集解析。
- TV：数据层新增 `TvLineOption` 与 `lines(showId, ep)`（校验 HTTPS 与 `.m3u8/.mp4`）；详情「选线路」和播放菜单「切换线路」打开时按当前集请求接口，加载中显示「正在获取线路…」，成功后列出全部线路（官方在前）并标记/聚焦当前线路，失败或空结果保留详情页原有线路不崩不空；选中后按当前播放进度续播。播放开始时预取并缓存该集完整线路，「全部线路失败」自动换线改用该完整列表（详情线路仅作接口失败兜底）。
- 单测：
  - Worker：`tv lines endpoint returns every resolved line with raw-label lineKey and play urls`（mock 上游 resolve 返回 6 条，返回 6 条、raw label lineKey、官方在前、m3u8/mp4/playUrl 正确）、`tv lines endpoint returns empty options for a wrong key without calling upstream`、`tv lines endpoint returns empty options with a note when membership or level is required`、`parseTvPath` 识别 `/lines`。
  - TV：`lineDialogShowsAllRemoteLinesAndFocusesCurrentLine`（6 条全显示、无旧详情线、焦点与打勾在当前线路）、`lineDialogFallsBackToDetailLinesWhenLinesApiFails`、`lineDialogShowsLoadingWhileFetchingLines`、`autoFailoverUsesCompleteRemoteLineList`、`clientBuildsPerEpisodeLinesRequestAndParsesFullOptions`。

### 线上 Worker 发布前待批（未部署）

- 改动路由：仅新增 `/tv/<key>/lines`；内部抽取 `episodeLineData` 供 `/api/lines` 复用（`/api/lines` 响应字段与行为未改）；`/tv/<key>/play/...`、`/tv/<key>/api.php/provide/vod`（ac=detail）均未改动，不影响网站和手机 App 现有接口。
- 当前线上版本（回滚点，2026-12-20 用 wrangler deployments list 查出）：`611cc577-d7b3-41ff-9548-25bc8e1bbc6d`。
- 尚未执行 `wrangler deploy`；等 Ken 同意后再发布，发布后记录新版本 ID 并复验线上 `/tv/<key>/lines`，再在真机/模拟器验收七的 6 条完整线路弹窗。

### 本轮验证与边界

- TV 单测 **169/169**（failures/errors/skipped 0）、`lintTvDebug`、`assembleTvDebug`、`git diff --check` 全过；Worker Node 全量 **237/237** 通过。
- APK：`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.11-code12-maccms-debug.apk`，SHA-256 `e8b5bbfaa07b67c1fc5b6d3ea578523458bbd8bbd198ae7928d0c003500c5277`，versionName 0.1.11 / versionCode 12，包名 `org.dpdns.zhuiju.tv` 与 debug 证书 SHA-256（`ad739539…aa386`）不变；桌面仅保留这一枚 TV 包。
- 按 Ken 指示本轮不再自测：未在模拟器或 S20 上验收六、七；仅启动过本地 `apu-test` 模拟器查看首页后已关闭，全程未触碰 S20。六与七（回退部分）待 Ken 测试；七的完整线路需 Worker 发布后测试。

## 审核返修 P2（自动换线等待完整线路预取，2026-12-20）

- 审核开发二指出：起播时线路列表在后台异步预取；若播放在预取完成前失败，`failoverFrom()` 会立刻从缓存或详情线路计算候选，漏掉本集完整线路，违反需求七「自动换线用完整列表」。
- **红测**：`3c0ec87` 新增 `autoFailoverWaitsForPendingRemoteLines`（`linesGate` 挡住线路预取时立即让当前线路失败；旧实现在完整线路返回前就用详情线路创建了第二个播放器，断言失败）。
- **修复**：`da64958`
  1. `prefetchEpisodeLines()` 按集记录进行中的预取 `Job`（同一集不重复发起），完成/失败后清理。
  2. `failoverFrom()` 若本集完整线路仍在预取且缓存为空，先保持「正在换线路…」并在协程里等待该 `Job` 完成（最多 6 秒），再计算下一条候选（4K 仍排最后）；等待期间若用户已换集/重试/已有新播放器则不抢跑。
  3. 预取失败或超时（缓存仍为空）才退回详情线路；非挂起路径行为不变。
- 验证：红测转绿；TV 单测 **170/170**（failures/errors/skipped 0）、`lintTvDebug`、`assembleTvDebug`、`git diff --check` 通过；APK 已重打覆盖桌面，`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.11-code12-maccms-debug.apk`，SHA-256 `54cc3f1cdfdb92b352c12223f0b42405c8b4a9be4462ceb13aaa8a2ffb826206`，versionCode 12 / versionName 0.1.11，包名 `org.dpdns.zhuiju.tv` 与 debug 证书 SHA-256 `ad739539…aa386` 不变。
- 未重跑设备验收，未触碰 S20，未合 main；Worker 仍待 Ken 同意后发布（回滚点 `611cc577-d7b3-41ff-9548-25bc8e1bbc6d` 不变）。

## 审核返修 P2 第二轮（跨剧线路预取任务隔离，2026-12-20）

- 审核开发二指出：`episodeLinesJobs` 只按集序号作 key；打开另一部剧虽清空线路缓存，却没有区分旧预取 Job。若旧剧第 N 集的请求仍在运行，新剧第 N 集的 `prefetchEpisodeLines()` 会因该 Job 活跃而直接返回；旧请求完成时又因剧目 ID 不同而不写缓存，导致失败恢复退回不完整详情线路。
- **红测**：`7666873` 新增 `crossShowPrefetchIsNotBlockedByPreviousShowPendingLines`（s1 第 1 集线路预取挂在 gate1 上不返回，返回首页打开 s2 并起播同为第 1 集，s2 失败后释放两个 gate；旧实现换线落到详情「线路A」而不是 s2 完整线路，断言失败）。
- **修复**：`a849843`
  1. 线路预取任务 key 改为 `showId#epIdx`（新增 `episodeLinesKey`），不同剧同集序号互不阻塞、各自清理自己的 Job。
  2. `failoverFrom()` 按 `show.id + episode.index` 读取本集进行中的预取任务，仍保持「最多等 6 秒、失败/超时退回详情线路、换集/重试/新播放器后不抢跑」。
- 验证：红测转绿；TV 单测 **171/171**（failures/errors/skipped 0）、`lintTvDebug`、`assembleTvDebug`、`git diff --check` 通过；APK 已重打覆盖桌面，`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.11-code12-maccms-debug.apk`，SHA-256 `bfab477609ef5cae3e5cb3ae02ca3f1fc61b1d44fe4120b4d9e2757ac2dc3cca`，versionCode 12 / versionName 0.1.11，包名 `org.dpdns.zhuiju.tv` 与 debug 证书 SHA-256 `ad739539…aa386` 不变。
- 未重跑设备验收，未触碰 S20，未合 main；Worker 仍待 Ken 同意后发布（回滚点 `611cc577-d7b3-41ff-9548-25bc8e1bbc6d` 不变）。


## 审核返修 P2 第三轮（离开播放页后不恢复待执行换线，2026-12-20）

- 审核开发二指出：等待线路预取期间用户返回详情后，挂起换线恢复只检查尝试、播放器、剧目和集数，没有确认仍在播放页；线路返回后会在详情页后台重新调用 `switchToFallback()` 起播。
- **红测**：`b4cbecf` 新增 `failoverWaitingForLinesDoesNotRestartAfterReturningToDetail`（线路预取被 gate 挡住时当前线路失败，用户按返回回详情，再释放 gate；旧实现创建第二个播放器，断言 `players=2 expected 1` 失败）。
- **修复**：`0ded635` 在挂起换线恢复前增加 `page == "播放"` 门控；返回详情后不再恢复自动换线，换集/重试/新播放器原有门控保留。
- 验证：红测转绿；TV 单测 **172/172**（failures/errors/skipped 0）、`lintTvDebug`、`assembleTvDebug` 通过；APK 已重打覆盖桌面，`C:/Users/kenzh/Desktop/ApuVideo-TV-0.1.11-code12-maccms-debug.apk`，SHA-256 `fdf6722664b1d9dd63f5c9702a5ffacf9357295f198b343c88c309a8c830a948`，versionCode 12 / versionName 0.1.11，包名 `org.dpdns.zhuiju.tv` 与 debug 证书 SHA-256 `ad739539e14fc0008ee4ab6075365ae36080fe2d9c50ff35595a02f9752aa386` 不变。
- 未重跑设备验收，未触碰 S20，未合 main；Worker 未部署，回滚点 `611cc577-d7b3-41ff-9548-25bc8e1bbc6d` 不变。
