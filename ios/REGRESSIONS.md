# iOS 回归清单

每次修完真机问题都往这里加一条。**先写复现测试并确认它在修复前失败，再改代码**，然后更新本表。
「修复版本」写这次修复随包的版本号；`测试名` 是 `node --test ios/Tests/*.test.mjs` 里的用例名，
能直接用 `--test-name-pattern` 单独跑。

跑法：

```bash
node --test ios/Tests/bootstrap.test.mjs
# 只跑一条
node --test --test-name-pattern='landscape playback goes immersive again' ios/Tests/bootstrap.test.mjs
```

两层验证：

| 层 | 位置 | 能证明什么 |
| --- | --- | --- |
| Node 夹具 | `ios/Tests/bootstrap.test.mjs` | 逻辑分支、状态机、消息内容（假 DOM，跑得最快） |
| 模拟器 WKWebView | `ios/Tests/InjectedUITests.swift`，CI `ios-unsigned.yml` | 真 DOM、真 CSS 计算值、真点击链路、真原生消息通道（不联网、不需签名、不需站点密码） |
| 真机 | 见每条条目的「验证边界」 | 真实片源解码、后台音频、画中画、系统播放器列表、音频焦点 |

## REG-001 横屏全屏里影视标题不消失

- **现象**：横屏全屏播放时，画面上方仍压着「片名 · 第N集」和整条页眉工具条；必须反复点两次全屏才偶尔消失。
  真机复核（0.1.10）又发现更显眼的一处：站点播放页的**顶栏**（返回箭头 + 片名「百日谎言」 + 主题 + 菜单，
  即 `pageHead()` 渲染的 `.page-head`）也一直挂在画面最上面——它不在播放器里，所以第一条修法管不到。
- **复现步骤**：
  1. 打开任意剧集的播放页，开始播放。
  2. 点底部控制栏「全屏」，进入横屏全屏。
  3. 点「退出全屏」，等回到竖屏页内布局。
  4. 把手机转成横屏继续播放（或再点一次播放/换一集）。
  5. 观察：标题和上方工具条留在画面上，只能再点两次全屏才收起。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js`）：
  1. `setUserFullscreen(false)` 把 `explicitInline = true` 记住「用户要留在页内」，但只有再次点全屏
     或转回竖屏才会清掉它。之后横屏播放时 `applyImmersive()` 里
     `activePlayback && landscape() && !explicitInline` 永远为假，沉浸态再也进不来 —— 标题就挂在画面上。
  3. 站点头栏 `.page-head` 和播放器不在同一个层叠上下文里（播放器是 `position:fixed;z-index:10000`，
     但头栏照样画在上面），光靠 z-index 压不住；注入层的隐藏清单里当时只有播放器内部的 `.p-label`。
  2. 站点自带的「全屏」按钮优先走标准全屏 API（`player.requestFullscreen`），这条路不触发
     `data-ios-immersive`，注入层也没有 `fullscreenchange` 监听和 `:fullscreen` 样式，所以标题同样不被隐藏。
- **修复**：
  - 新的 `play` 事件（换集/重新播放）清掉 `explicitInline`；`orientationchange` 转回横屏时也清掉。
  - 沉浸态同时收起站点头栏：`.page-head` / `.topbar` / `.ph-back` / `.ph-title` 各一条 `display:none !important`，
    并加进 `HIDE_IN_IMMERSIVE`，退出全屏原样恢复（否则回不到上一页）。
  - 新增 `fullscreenchange` / `webkitfullscreenchange` 监听，标准全屏期间按沉浸态处理（`applyImmersive()` 把
    `document.fullscreenElement` 计入沉浸判断）。
  - 追加 `#player:fullscreen .p-label` / `:-webkit-full-screen` 与工具条、底栏、弹幕输入的兜底样式
    （两条分开写，不认识 `-webkit-` 别名内核不会整条丢弃）。
- **测试名**（Node 夹具）：
  - `landscape playback goes immersive again after a fullscreen round trip`
  - `rotating back to landscape during playback restores immersive mode`
  - `the standard fullscreen api hides the title and keeps immersion in sync`
  - `immersive hides the site page header that carries the film title`（0.1.10 漏掉的那条：头栏必收必还）
- **测试名**（模拟器，真 WKWebView）：
  - `InjectedUITests.testLandscapePlaybackHidesTheTitleAndSurvivesAFullscreenRoundTrip`（横屏帧尺寸下真点两次全屏、再播一次，读 `getComputedStyle` 确认 `.p-label`、工具条和 `.page-head` 头栏都是 `display:none`）
  - `InjectedUITests.testStandardFullscreenRulesHideTheTitle`（`:fullscreen` 规则真的进了样式表：写错字符会被整条丢掉）
- **修复版本**：0.1.10（头栏那部分 0.1.11）
- **验证边界**：三条都是注入层行为，可在 Node 夹具里完整验证；真机上仍需确认 1) iOS 16+ 的
  `requestGeometryUpdate` 之后 `resize/orientationchange` 的触发顺序，2) 刘海屏安全区下控制栏不被裁。

## REG-002 首页设置面板看不到下载进度

- **现象**：下载在跑，但只有播放页的「显示设置」里能看到进度；回到首页点顶栏设置图标只弹「设置面板即将上线」，
  下载状态、完成后的「用其他播放器播放」都找不到。中途换页后进度条重置成「尚未下载」。
- **复现步骤**：
  1. 登录，播放一集 MP4 线路，点「外放 → 下载本集」。
  2. 下载进行中返回首页。
  3. 点顶栏设置图标。
  4. 观察：只有一句「设置面板即将上线」，没有任何下载进度；重新进播放页也是「尚未下载」。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js`）：
  1. `mountDownloadPanel()` 只往站点的 `#settingsPanel`（播放页才有的节点）里塞进度块，
     首页没有这个节点就直接 `return false`，注入层也没有自己的设置面板。
  2. 下载状态只存在内存里的 `downloadState`，而原生 `URLSession` 在网页外面跑：换页后
     新页面无从得知已有任务，`window.__zhuijuDownload` 的进度事件也对不上 id。
- **修复**：
  - 新增注入层设置面板 `#iosSettingsSheet`（底部弹层，带关闭按钮、点深色底可关），
    拦截站点的 `[data-action="settings"]` 点击，不再落到「即将上线」的 toast。
  - 进度块 `#iosDownloadStatus` 只有一个实例，跟着当前打开的面板走：面板开着就在面板里，
    收起后回到播放器的「显示设置」，避免两份状态对不上。
  - 下载状态落 `localStorage['kj-ios-download']`（id / name / path / busy / percent / error），
    页面加载时恢复，原生回传的 `progress` / `done` / `failed` 事件按 id 继续接到新页面。
- **测试名**（Node 夹具）：
  - `the home page settings panel shows the download progress`
  - `a running download keeps reporting progress after going back home`
  - `the download block follows whichever settings panel is open`
  - `tapping the dimmed backdrop closes the settings panel`
  - `a burst of progress events never loses the finished state on disk`（写盘限流不能吞掉最后一次状态转变）
- **测试名**（模拟器，真 WKWebView）：
  - `InjectedUITests.testSettingsSheetShowsTheRunningDownload`（点击顶栏设置 → 面板可见、进度块在面板里、42% → 55% → 完成，且完成状态已落盘）
  - `InjectedUITests.testSettingsSheetCanBeClosedAndReopened`
- **修复版本**：0.1.10
- **验证边界**：进度事件的端到端链路仍要求真机/模拟器里真跑 `MediaDownloader`（Node 夹具只能模拟回传）。

## REG-003 默认卡在「外放」菜单，不能直接用第三方播放器

- **现象**：想看别的播放器必须点「外放」→ 再点一行菜单，等于每次两步；播放器 App 里打开了，
  手机这边还在外放出声，用户以为没交接出去。
- **复现步骤**：
  1. 播放一集，点底部控制栏「外放」。
  2. 观察：只弹出菜单（分享/复制/下载/进度），没有「直接交给播放器」的路径。
  3. 即使选了分享把地址交给播放器，App 内视频仍在继续播放、继续出声。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js`）：
  1. 「外放」按钮没有任何默认行为，永远只 `toggleCastMenu()`，第三方播放器藏在菜单第二层，
     而且菜单里只有「分享播放地址」这种间接说法。
  2. `shareLink()` 交接前不停 `video`，原生播放器接管后本机仍在外放。
- **修复**：
  - 菜单顶部新增第一行「用第三方播放器播放」(`#ppPlayExternal`)，当前 https 直链直接交给系统播放器列表；
    HLS 线路也能交（播放器认得 m3u8），只是不能整集下载。
  - 默认值 `kj-ios-ext-player`（未设置时视为开启）：点「外放」= 直接交接，一步到位；
    长按「外放」仍可打开完整菜单（复制/下载/分享），设置面板里的 `#iosExtToggle` 可切回「先开菜单」。
  - `playExternal()` / `shareLink()` / `openLocal()` 交接前先 `video.pause()`，避免交接后手机自己还在放。
- **测试名**（Node 夹具）：
  - `the cast button hands the episode to a third-party player in one tap by default`
  - `a long press on the cast button still opens the full menu`
  - `the cast menu always starts with the third-party player row`
  - `HLS lines can still be played by an external player even though they cannot be downloaded`
  - `the settings panel can switch the default player back to the app`
- **测试名**（模拟器，真 WKWebView）：
  - `InjectedUITests.testCastButtonHandsTheLinkToTheSystemPlayerInOneTap`（点一下就发出 `share` 消息、且先调了 `pause`）
  - `InjectedUITests.testCastMenuLeadsWithTheExternalPlayerRow`（长按才开菜单，第一行是第三方播放器）
  - `InjectedUITests.testSettingsSheetCanTurnTheOneTapHandoffOff`
- **修复版本**：0.1.10
- **验证边界**：**必须真机验收**。模拟器和 Node 夹具只能证明「直链按 `share` 动作交给了原生层」，
  证明不了系统分享面板里到底列出哪些播放器 App（取决于安装了哪些 App 及其声明的 UTI），
  也证明不了本机音频焦点确实交出去了。验收清单：装了 VLC/Infuse 的机器上点一次「外放」，
  应在系统播放器列表里看到它们；选中后手机不再外放出声；返回 App 后播放器控制栏仍可用。

## REG-004 下载入口找不到（「弹幕」按钮换成「下载」）

- **现象**：工具条那排是「显示设置 / 线路 / 弹幕 / 画中画 / 下一集」，看不到下载；而「外放」在 0.1.10 起
  默认直接交给第三方播放器，下载只剩「长按外放 → 菜单里那一行」，用户找不到入口（原话：我都找不到在哪里下载了）。
- **复现步骤**：进任意剧集播放页，扫一眼视频下方那排工具按钮；想下载时点「外放」——它直接弹系统播放器列表。
- **根因**：0.1.10 为了「点一下就换播放器」把菜单收进了长按，下载作为菜单第三行被一起藏了；
  工具条那排是站点模板渲染的，注入层只挂了控制栏，没有往工具条里加下载入口。
- **修复**：按用户要求把「弹幕」那一格换成下载 —— 隐藏站点 `#dmBtn`（不删除节点），在同位置插入
  `#ppToolDownload`：`下载本集` → `下载 43%` → （0.1.11/0.1.12 曾在这里变成「用播放器打开」，
  把下载入口弄丢了 —— 见 REG-008；0.1.13 起这一格只做下载/取消）。
  未登录点它仍然只弹站点登录提示；下载中再点是取消（和菜单行为一致）。
- **测试名**（Node 夹具）：
  - `the toolbar download button takes the danmaku slot and drives the transfer`
  - `the toolbar download button asks for login instead of transferring`
- **测试名**（模拟器）：`InjectedUITests.testToolbarDownloadButtonReplacesTheDanmakuSlot`
- **修复版本**：0.1.11
- **验证边界**：按钮位置与状态文案已在模拟器真读 `getComputedStyle` 确认；真实传输进度仍依赖原生
  `MediaDownloader`，靠真机看百分比是否跟着走。

## REG-005 横屏全屏上方那条 60px 深灰遮罩；控制栏一直挂着

- **现象**：横屏全屏播放时画面上方压着一条约 60px 高的深灰色渐变带，把画面顶部整段挡住
  （真机截图 11:12 里就是它）。底部控制栏一直显示并带着黑色渐变底，即使正在播放也不收起。
- **复现步骤**：
  1. 进任意剧集播放页，点播放。
  2. 点底部「全屏」进横屏全屏。
  3. 观察：画面上方有一条深灰带；底部控制栏常显。
  4. 点一下画面：没有任何反应（既不会收起也不会再出现）。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js` + 站点 `src/styles.css`）：
  1. 站点移动端把滚动容器写成 `.main{margin-top:60px;height:calc(100vh - 60px)}`，注入层又给
     `.main` 加了 `-webkit-overflow-scrolling:touch`。WebKit 会把容器里的 `position:fixed`
     收编成相对这个滚动容器定位，于是 `#player` 的 `inset:0` 只铺满了 `.main` 那一块
     （高度正好是 `100vh - 60px`），顶部 60px 漏出 `html` 的渐变背景 —— 就是那条遮罩。
  2. `#ppCtrl` 只有「始终显示」一种状态：点画面不会切换，也没有自动收起，底部渐变一直在。
- **修复**：
  - 沉浸态把 `.main` 本身铺满整屏（`position:fixed;inset:0;height:100%;margin:0;overflow:hidden;
    -webkit-overflow-scrolling:auto`）：不管 fixed 以视口还是以它为参照，`#player` 都正好盖住屏幕。
  - 控制栏新增 `pc-hidden`（整条 `opacity:0;visibility:hidden;pointer-events:none`，不留渐变/遮罩）：
    进全屏且正在播放直接收起；点一下画面叫出来；3 秒不动自动收起；再点一下立即收起；暂停时留着；
    退出全屏恢复常显。
- **测试名**（模拟器，真 WKWebView）：
  - `InjectedUITests.testFullscreenCoversTheWholeScreenAndHidesItsControls`
    （读 `getBoundingClientRect` 确认 `#player` 和 `.main` 都是 0,0,844,390；`elementFromPoint` 确认
    屏幕最上面一行已经是视频、底部没有残留底栏；再验点一下出现 / 再点收起 / 3 秒自动收起 / 退出恢复）
- **修复版本**：0.1.12
- **验证边界**：模拟器里 `position:fixed` **不会**被 `.main` 收编（`#player` 一直是 0,0,844,390），所以真机那条
  60px 遮罩在模拟器上复现成「容器仍是 0,60,844,330 + 控制栏不收」。也就是说这条用例钉住的是修复本身
  （滚动容器必须铺满 + 控制栏收起），不是真机 WebKit 的具体行为了；真机仍需确认顶部没有残留。

## REG-006 设置里的下载只有一条进度，看不到下了哪些剧

- **现象**：设置面板里只有「下载进度：63%」一根条；下过哪些剧、每部下了哪几集、共几集都看不到。
- **复现步骤**：
  1. 下载某一集的 MP4 直链，完成后再换一集、甚至可以换一部剧。
  2. 回首页点顶栏设置图标（或播放页的「显示设置」）。
  3. 观察：只有最近一条进度，没有任何片库信息。
- **根因**：下载状态只有 `kj-ios-download` 这一条「当前任务」；完成事件只更新它，不记录剧名 / 封面 /
  集号 / 总集数；设置面板也只渲染这一个进度块。原生下载一次一集，网页侧没有别的地方能知道下过什么。
- **修复**：新增 `kj-ios-downloads` 片库（按站点媒体 id 分组，拿不到 id 时退回剧名，同一部剧不会碎成两条）。
  下载开始时用 `showMeta()` 记下剧名 / 封面 / 总集数（总集数来自 `#epGrid .ep` 数量或「显示全部 N 集」，
  电影/单集记 1，取不到就记 0），完成时把集号 / 集名 / 路径 / 大小写进去。设置面板按剧渲染：
  封面 + 片名 + 「已下载 N/M 集」+ 每集小签，最上面还有正在下载那一集的剧名 / 集号 / 百分比。
  **总集数未知时只写「已下载 N 集」，不编分母**；没有封面的片子不摆假图。
- **测试名**（Node 夹具）：
  - `the settings sheet lists downloaded shows with covers, episodes and totals`
  - `the download library stays out of the way when nothing was downloaded`
  - `a finished download joins the library with its show, episode and total`（含换页/重启后仍在）
  - `the running download shows its show, episode and percent in the library`
- **测试名**（模拟器）：`InjectedUITests.testSettingsSheetListsDownloadedShowsAndTheRunningTask`
- **修复版本**：0.1.12
- **验证边界**：封面是站点海报 URL，离线时需要联网才显示（离线就是底色块）；真实下载进度仍靠原生回传。

## REG-007 下载一离开前台就停

- **现象**：点下载后切到别的 App 或锁屏，下载停在原处，回来才继续；App 被系统回收后连进度都没了。
- **复现步骤**：
  1. 播放一集 MP4 直链，点「下载本集」。
  2. 立刻回主屏（或锁屏）停留半分钟。
  3. 回到 App：进度没有前进（0.1.11 用的是前台 `URLSession`）。
- **根因**：`MediaDownloader` 用 `URLSessionConfiguration.default`，会话只在 App 前台跑；
  任务和状态只在内存里，进程被回收就全丢；`AppDelegate` 也没有实现后台会话回调，
  后台跑完的事件交不回网页。
- **修复**：
  - 改用 `URLSessionConfiguration.background(withIdentifier: "org.dpdns.zhuiju.ios.downloads")`
    （`isDiscretionary=false`、`sessionSendsLaunchEvents=true`）。
  - 任务 / 进度 / 终态落 `kj-ios-download-tasks`（UserDefaults），`taskDescription` = 网页给的下载 id。
  - `AppDelegate` 实现 `application(_:handleEventsForBackgroundURLSession:completionHandler:)`；
    回到前台（`didBecomeActive`）或网页发 `downloadSync` 时重放状态：进度可重复，完成/失败/取消只交一次。
  - 后台跑完发本地通知（首次下载时请求授权，**拒绝授权不影响下载**）。
  - 进程被回收后重新拉起：`getAllTasks` 对账，任务已经不在了就如实标「下载被系统中断」，
    绝不标完成。取消/失败也不会写成完成。
- **支持范围**：MP4 / M4V / MOV / MKV / TS 的 https 直链可下；HLS（`.m3u8`）仍然如实拒绝、不会标完成。
- **后台传输由谁执行 / 之前为什么测不出来**：`URLSessionConfiguration.background` 的任务由系统的
  `com.apple.nsurlsessiond` 执行。第一次跑集成测试时后台会话立刻以
  `NSCocoaErrorDomain 4097`（connection to service named com.apple.nsurlsessiond）失败，
  看起来像 localhost 不通，其实不是：同一地址的前台请求正常，`launchctl print` 里守护进程
  `state = running`。真正的原因是模拟器测试宿主**没有签名**（CI 一直用
  `CODE_SIGNING_ALLOWED=NO`），nsurlsessiond 的 XPC 连接按代码签名拒了它。
  现在模拟器构建按 Xcode 默认做 ad-hoc 签名（`CODE_SIGN_IDENTITY=-`，设备 Release 包仍然不签名），
  工作流还会 `codesign -dv` 留档；测试里用前台预检把「受控源不可达」单独报出来。
- **测试名**（模拟器 XCTest，**真实后台会话**，系统触发 delegate）：
  - `BackgroundTransferIntegrationTests.testBackgroundSessionTransfersTheControlledFileAndRecordsItConsistently`
    （从 CI 的受控 http 源下载 `sample.mp4`：校验任务 id 来自系统、媒体元数据保留、文件大小与
    SHA-256 和受控源一致、完成记录落盘为 done、重连对账不改状态、终态只交给网页一次）
  - `BackgroundTransferIntegrationTests.testBackgroundSessionReportsProgressBeforeItFinishes`
    （进度由系统回调驱动，最终字节数等于文件大小）
- **测试名**（模拟器 XCTest，单元/状态机）：
  - `DownloadBackgroundTests.testAppDelegateAnswersTheBackgroundSessionCallback`
  - `DownloadBackgroundTests.testStartingADownloadPersistsTheTaskSoItCanBeRecovered`
  - `DownloadBackgroundTests.testDelegateTailMovesTheFileAndRecordsDoneUnit`
    （**只是收尾逻辑的单元测试**，手工调用 delegate；不充当后台传输的集成验证）
  - `DownloadBackgroundTests.testCancelledDownloadIsRecordedAsCancelledNotDone`
  - `DownloadSessionTests.testDownloadSessionIsBackgroundAndNamedForRelaunch`
  - `DownloadSessionTests.testRelaunchMarksOrphanedTasksAsInterruptedInsteadOfDone`
  - `DownloadSessionTests.testFinishedDownloadIsReplayedToThePageOnlyOnce`
  - `DownloadSessionTests.testRunningDownloadKeepsReportingProgress`
  - `DownloadSessionTests.testCompletionDoesNotDependOnNotificationPermission`
- **修复版本**：0.1.12
- **验证边界**（交 phone-test 真机）：模拟器证明了「真后台会话从受控源把文件传完、delegate 由系统触发、
  内容 hash 对得上、完成记录与重连一致」；仍未证明的是锁屏/切后台时系统给多少时间、本地通知在真实通知
  中心的样子、用户强杀 App 后的表现 —— 这些继续列真机项，不能用模拟器结果代替。

## REG-008 工具条上的「下载」被换成了「用播放器打开」

- **现象**（真机原话：「TMD 下载按钮怎么给我换成用播放器打开了！我在哪里下载呢！」）：
  下载完一集之后，播放器下方工具条里原本写着「下载本集」的那一格变成「用播放器打开」，
  点下去是把本地文件交给播放器 App，而不是下载。用户下一次想下载（下一集或重下）时，
  在详情/选集区找不到任何下载入口。
- **复现步骤**：
  1. 登录，进任意剧集播放页，点工具条的「下载本集」下一集 MP4 直链，等它完成。
  2. 回这一集的选集区，看那一格：文字变成「用播放器打开」。
  3. 换一集想再下载：点这一格只会打开播放器，没有下载。
- **引入提交**：`2a2ea5a`（0.1.11「Hide the site page header in fullscreen and put download on
  the tool row」）新增了这一格，`syncToolDownload()` 里 `else if (downloadState.path)` 把文案改成
  「用播放器打开」，点击分支 `if (downloadState.path) openLocal(); else startDownload();` 跟着改道。
  0.1.11 当时把「下完直接给播放器」当成了便利，实际是把下载入口弄丢了。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js`）：同一格承担了两个互斥语义 —— 没有文件时是下载，
  有文件时是「打开」。`downloadState.path` 是「最近一次下载完成」，不是「当前这一集已下载」，
  于是下完一集之后，后面每一集这一格都变成播放器入口。站点详情页历史上**没有**其它下载控件
  （`git log -S"data-download" -- src player` 无结果，批量/全集下载从未实现过），所以这一格就是
  唯一的下载入口，丢了就真的没地方下载。
- **修复**：这一格只做下载（`下载本集` → `下载 N%`，下载中再点=取消），不再随 `downloadState.path`
  变成播放器入口；「用其他播放器播放」保留在「外放」菜单（`#ppOpenLocal`）和设置面板
  （`#iosOpenDownloaded`），不占用下载那一格。
- **测试名**（模拟器，真 WKWebView + 原生桥接）：
  `InjectedUITests.testToolbarDownloadStaysADownloadEntryAfterAFinishedDownload`
  （先用原生回传的 done 造出「已下完」状态，断言文案仍是「下载本集」、位置还在弹幕那一格、
  点击发出 `download` 消息而不是 `openLocal`/`share`、下载中/完成后按钮仍是下载、
  设置-下载列表出现剧名/集号/进度且播放器入口仍单独存在）
- **测试名**（Node 夹具）：`the toolbar download button never turns into the player entry`
- **修复版本**：0.1.13（build 14）
- **验证边界**：真机仍需肉眼确认这一格的位置与点击手感；下载本身的后台行为见 REG-007。

## REG-009 下载文件、列表、通知、锁屏都写着「追剧AI 第X集」

- **现象**：下载下来的文件叫 `追剧AI_第19集.mp4`，设置里的下载列表、完成通知、
  锁屏「现在播放」也都只有 App 名和集号，看不出是哪部剧；换一部剧下载还是一样。
- **复现步骤**：
  1. 登录，进任意剧集播放页，点「下载本集」，等它完成。
  2. 看设置-下载列表里的条目名，或到「文件」App 里看文件名：`追剧AI_第19集.mp4`。
  3. 锁屏看「现在播放」：标题不是剧名。
- **引入提交**：`2a2ea5a`（0.1.11）的 `downloadName()` 一开始就是
  `return '追剧AI' + (label ? '_' + label : '') + ext;` —— 拿 App 名当剧名；
  `MediaDownloader.fileName(from:fallback:)` 还会被直链最后一段（`19.mp4`）顶掉，
  把剧名又丢一次。0.1.13 及以前没有任何媒体会话元数据，锁屏信息来自 WebKit 的兜底。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js` `downloadName()` / `ios/ZhuijuAI/MediaDownloader.swift`
  `fileName(from:fallback:)`）：文件名从来没有读 `showMeta().title`；原生层又会用链接里的
  文件名覆盖调用方给的剧名。
- **修复**：
  - JS 新增 `showTitle()`（取 `.detail-info h1` / `document.title` / `.ph-title`，拒绝 App 名）
    与 `safeName()`（只替换文件系统不接受的字符，保留中文和空格），文件名改成
    `真实剧名 第X集.mp4`；单集没有集号时用「正片」。
  - 原生 `fileName(from:fallback:)` 改为调用方给的名字优先，只有没给名字时才用链接最后一段。
  - 新增 `syncNowPlaying()`：播放开始和下载开始时写 `navigator.mediaSession.metadata`
    （`title` = 真实剧名，`artist` = 第X集，`artwork` = 海报）——iOS 锁屏读的是这份真实媒体会话
    元数据，不是 DOM 标题。
  - 2026-12-24：`aaec32b` 删除注入播放器层时把 `syncNowPlaying()` 一并删掉了，导致
    `InjectedUITests.testDownloadedFileAndNowPlayingUseTheShowTitle` 再次失败。现已恢复，
    并在视频 `play`、自动起播和单集下载入队三个入口同步；原有锁屏元数据断言保持不变。
  - 旧记录补名：`readLibrary()` 里把仍是 `追剧AI…` 的名字按 `剧名 + 集号` 改写；只动显示名，
    不动 `path`、不移动/覆盖任何已有文件，重复执行结果一致（幂等）。
- **测试名**（模拟器，真 WKWebView + 原生桥接）：
  `InjectedUITests.testDownloadedFileAndNowPlayingUseTheShowTitle`（断言桥接消息里
  `name == 测试剧 第19集.mp4`，以及 `navigator.mediaSession.metadata.title/artist` 是真实剧名/集号）
- **测试名**（原生单元）：`DownloadTests.testFileNamePrefersTheCallersNameOverTheUrlSegment`
- **测试名**（Node 夹具）：`the download file is named after the show, not the app`
- **修复版本**：0.1.14（build 15）
- **验证边界**：真机锁屏/通知中心的呈现仍需肉眼确认（`navigator.mediaSession` 在模拟器里可读，
  但系统锁屏 UI 不进模拟器截图）；本次不声称已在真机上看过锁屏。

## REG-010 选集页没有批量下载，下载仍是一次一集

- **现象**：详情/选集页只有单集入口（工具条上的「下载本集」），想下一整部剧只能一集一集点；
  没有多选、没有「一键全集」、没有「从本集往后」；也没有任何地方能看到「整部剧下到第几集了」，
  更没法对整部剧暂停/继续/取消。原生层同时只跑一条任务，第二条会顶掉第一条。
- **复现步骤**：
  1. 登录，进任意剧集的详情/选集页。
  2. 看选集区上方：没有任何批量下载入口。
  3. 点工具条「下载本集」，再换一集点一次：第一集被取消（`MediaDownloader.begin` 里先 `stop`）。
  4. 回首页 → 设置：只有一条「下载进度」，看不到「这部剧下了几集、还剩几集」。
- **根因**：
  1. `MediaDownloader` 是单槽（`activeId` / `activeTask`），`start` 第一件事就是 `stop(silent: true)`；
     没有队列、没有并发上限、没有按剧聚合，也没有暂停（`cancel(byProducingResumeData:)` 从未用过）。
  2. 网页侧 `startDownload()` 只处理「当前这一集」：用 `mediaUrl()` 拿正在播放的地址，
     没有逐集解析（`/api/play?show=&ep=&line=`），也没有选集页的批量入口与队列进度面板。
- **修复**：
  - 原生：`MediaDownloader` 改成持久队列。`queued/running/paused/done/failed/cancelled` 六态落
    `kj-ios-download-tasks`；并发上限 `maxConcurrent = 2`（`planStarts`）；按 `showId + epKey` 去重
    （`duplicateIndex`，只挡排队/下载/暂停，完成或失败过的集还能重下）；暂停用
    `cancel(byProducingResumeData:)` 拿真实 resumeData 落盘、继续时 `downloadTask(withResumeData:)`；
    取消只停任务、只改状态，**不删除已下载文件**；`reconcile` 把不在系统里的 running 标「系统中断」并把
    排队任务重新调度；`summary` 让「有一集失败」永远不等于「整部剧完成」；总字节未知时 `knownBytes=false`。
  - 原生：`rejection(of:)` 如实拒绝 HLS（`.m3u8`）、`.html` 播放页、明文 http、图片等非视频扩展名，
    并留一条 `failed` 记录说明原因（不静默丢弃）。
  - 原生：新增桥接 `downloadBatch` / `downloadPause` / `downloadResume` / `downloadCancel`，
    以及 `window.__zhuijuDownloads('snapshot', tasks)` 队列快照（重启后网页也能对齐状态）。
  - 网页：选集区上方新增批量条 `#iosBatchBar`（`iosBatchSelect` 选择 / `iosBatchAll` 一键全集 /
    `iosBatchForward` 从本集往后 / `iosBatchStart` 下载已选）；每一集先用
    `/api/play?show=&ep=&line=` 解析真实片源并核对 `showId/idx/verified`，HLS、播放页 URL、
    不匹配的集跳过并给出原因（不把播放网页当视频）。
  - 网页：设置面板的下载列表按剧显示「任务 N/M 集 · 进行中 · 排队 · 已暂停 · 失败 · 总进度」，
    并带「暂停整部剧 / 继续下载 / 取消整部剧」；总字节未知时只写「已收 X MB」，不编百分比。
  - 原位「下载本集」（工具条那一格）保持不变，和批量走同一条队列（REG-008 不回退）。
- **测试名**（模拟器 XCTest，队列纯逻辑 + 落盘状态机）：
  - `DownloadQueueTests.testTheQueueNeverRunsMoreThanTwoDownloadsAtOnce`
  - `DownloadQueueTests.testTheSameShowEpisodeIsNeverQueuedTwiceWhileItIsStillActive`
  - `DownloadQueueTests.testAFinishedOrFailedEpisodeCanBeDownloadedAgain`
  - `DownloadQueueTests.testOneFailedEpisodeNeverLetsTheWholeShowLookComplete`
  - `DownloadQueueTests.testAnUnknownLengthNeverProducesAFabricatedPercentage`
  - `DownloadQueueTests.testHlsPagesAndPlainHttpAreRejectedWithARealReason`
  - `DownloadQueueTests.testPauseMarksQueuedEpisodesPausedAndResumePutsThemBackInTheQueue`
  - `DownloadQueueTests.testCancelStopsTheTasksButKeepsFilesThatAreAlreadyDownloaded`
  - `DownloadQueueTests.testQueuedEpisodesAreScheduledAgainAfterARelaunch`
  - `DownloadQueueTests.testANewQueueRecordCarriesTheShowAndEpisodeForDeduplication`
- **测试名**（模拟器，真 WKWebView）：`InjectedUITests.testEpisodePageHasBatchDownloadEntryAndSelectionMode`
- **测试名**（Node 夹具）：
  - `one tap batch download resolves every episode to its real media url before queueing`
  - `an HLS or page-url episode is skipped with a reason instead of being downloaded`
  - `download from the current episode onward starts at the selected episode`
  - `the selection mode picks episodes for a chosen batch without leaving the page`
  - `the settings sheet shows the whole show queue with pause, resume and cancel`
  - `a failed episode never lets the show look complete and an unknown length has no percent`
- **修复版本**：0.1.14（build 15）
- **验证边界**：暂停的续传效果取决于片源服务器是否支持 Range；拿不到 resumeData 时继续会从 0 重下
  （如实重置进度，不谎报）。真机锁屏/强杀后的队列恢复仍需肉眼验收。

## REG-011 全屏只有一种画面比例，没有适应/裁剪/拉伸

- **现象**：全屏只能看到固定的一种画面比例；4:3 或超宽片源在「适应」下留着大片黑边，
  想看满屏也没有任何入口；换集、旋转、杀掉 App 重进之后同样没有记忆。
- **复现步骤**：
  1. 进任意剧集播放页，点播放，点「全屏」进横屏。
  2. 找遍控制栏：只有 播放 / 进度 / 外放 / 倍速 / 全屏，没有画面比例。
  3. 想铺满屏幕只能忍着黑边。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js`）：注入层只写死了一条
  `html[data-ios-immersive] #player video{object-fit:contain!important}`，没有档位、没有控件、没有持久化。
- **修复**：
  - 控制栏新增 `#ppFit`，放在「倍速」与「全屏」之间（全屏仍是控制栏最右端那一个，老位置不变），
    点一下按 适应 → 裁剪 → 拉伸 循环，按钮文字与 `aria-label` 跟着走。
  - 选择落 `localStorage['kj-ios-fit']`，由 `html[data-ios-fit=contain|cover|fill]` 三条样式
    （写在沉浸态那条之后，同优先级下后写者胜）落到真正的 `#player video` 计算样式上。
  - `applyFit()` 在挂载、`applyImmersive()`（进/退全屏、旋转）与每次 `play` 时重新应用，
    所以换集、旋转、重进 App 都保持记住的那一档。
  - 不动控制栏自动收起、点一下画面调出/收起、安全区与全屏遮罩（REG-001/REG-005 的断言仍在）。
- **测试名**（模拟器，真 WKWebView）：
  - `FitModeTests.testTheFitButtonCyclesContainCoverAndFillAndRemembersTheChoice`
  - `FitModeTests.testARememberedFitAppliesToANewEpisodeAndSurvivesANewPage`
  - `FitModeTests.testRemovingTheFitAttributeFallsBackToTheSiteDefault`（反向对照：拿掉 `data-ios-fit`
    必须退回站点默认的 contain，证明前两条断言真由这条样式驱动）
- **测试名**（出包关卡，真 App + 真点击 + 截图）：
  - `DisplaySmokeUITests.testTheAppPlaysDownloadsAndShootsEveryFitMode`
  - `DisplaySmokeUITests.testTheChosenFitModeSurvivesARelaunch`
  - 截图：`03-fullscreen-adapt` / `04-fullscreen-cover` / `05-fullscreen-fill` / `08-fit-remembered-after-relaunch`
- **修复版本**：0.1.14（build 15）
- **验证边界**：模拟器能证明 `object-fit` 真落到 video 的计算样式、真 App 里三档各截一张；
  4:3 / 2.35:1 / 竖屏片源在真机上的观感与刘海安全区不被裁仍需肉眼验收。

## REG-012 暂停后立刻继续，旧任务的续传数据会写进新任务

- **现象**：下载中先暂停、马上点继续，队列看起来在跑，但下一次续传会拿错数据：
  要么进度跳回旧任务的位置，要么直接失败；暂停后改成取消时，晚到的回调还会把记录改回
  「暂停」并留下续传数据。
- **复现步骤**：
  1. 选一集开始下载（要真的跑起来、有已收字节）。
  2. 点「暂停整部剧」，立刻点「继续下载」（中间不留间隔）。
  3. 看设置里的下载列表：这条记录的 `resumeData` 属于已经被取消的旧任务，
     `taskIdentifier` 已经是新任务。
- **根因**（`ios/ZhuijuAI/MediaDownloader.swift`）：旧实现是
  `task.cancel(byProducingResumeData:)` 的回调里直接
  `update(id) { $0.resumeData = data.base64EncodedString() }`——
  既不核对当前是否还是「暂停」状态，也不核对回调属于哪一条任务。用户连点时新任务
  已经建好，旧回调后到，于是把旧任务的续传数据写进了新记录。
- **修复**：
  - 每条记录带 `generation`，每次真正 `downloadTask.resume()` 时 +1。
  - 暂停时捕获当前 `generation`，回调统一切回主队列，交给 `storeResumeData`：
    必须同时满足「状态还是 paused」且「generation 没变」才落盘，否则整条丢弃。
  - 系统没给 resumeData（片源不支持 Range / 数据为空）时保持 paused、`resumeData` 为空，
    继续时从 0 重下，进度如实归零，不伪造续传。
- **测试名**（模拟器，真实后台 task + 进程外受控慢速源）：
  - `DownloadQueueTests.testPauseThenImmediateResumeNeverWritesTheOldTasksResumeDataIntoTheNewTask`
  - `DownloadQueueTests.testPauseAndResumeWithoutResumeDataStillRestartsFromZeroAndNeverStalls`
  - `DownloadQueueTests.testRepeatedPauseAndResumeKeepsOneRecordPerEpisodeAndNeverExceedsTheLimit`
  - `DownloadQueueTests.testCancelWhileThePauseCallbackIsStillPendingStaysCancelled`
- **测试环境（0.1.14 第 2 轮修的）**：受控片源原来在测试宿主进程里用 `NWListener` 起，
  iOS 14+ 的本地网络隐私会拦掉外部对 App 自身监听 socket 的入站连接——日志里就是
  `nw_listener_socket_inbox_create_socket setsockopt SO_NECP_LISTENUUID failed` 加 20 秒
  `received=0`，服务端连 GET 都没收到。现在改由 CI 在进程外启动
  `ios/Tests/Fixtures/controlled_source.py`（支持 Range，先发 64KB 再每 0.5 秒吐 8KB；
  `/norange-*.mp4` 不提供 Range），传输照旧由系统的 `nsurlsessiond` 后台会话执行。
  迟到回调的顺序由 `#if DEBUG` 的 `MediaDownloader.testResumeDataCallbackDelay` 控制，
  Release 不编译这段，产品规则没放宽。
- **验证记录**（0.1.14 第 2 轮）：
  - 红（旧 `storeResumeData`，测试不变）：[run44287326899](https://github.com/kenzhao11/kanju-clone/actions/runs/44287326899)
    —— `testALateResumeDataPayloadFromAnOlderTaskIsAlwaysDiscarded` 两条断言红：
    generation 3 的 resumeData 被写进 generation 4 的记录、取消后的记录还留着 resumeData。
  - 绿（本修复）：[run44290938803](https://github.com/kenzhao11/kanju-clone/actions/runs/44290938803)
    —— XCTest 62 条全绿、Node 89 项全绿；同一轮 UI 出包关卡另有两条待修（见下）。
  - 受控源在 CI 里由 `ios/Tests/Fixtures/controlled_source.py` 提供，日志里有
    `controlled-source health 200`，四条竞态测试都跑在真实后台传输上。
- **修复版本**：0.1.14（build 15）
- **验证边界**：模拟器能证明状态机在真实传输上的行为；但模拟器里的后台会话**不保证**
  第二次取消时给出 resumeData（实测 `testLastResumeDataBytes = -1`），所以「有数据的旧任务
  晚到」这条路径由确定性状态机测试钉住，真实传输那条只断言「没被污染」。真机上长时间暂停、
  系统杀掉 App 后再续传仍要肉眼验收。

## REG-013 批量全部完成时片库仍是「已下载 0/N 集」

- **现象**：模拟器 09 显示队列 5/5、总进度 100%，但设置里的片库写着「已下载 0/5 集」，
  下载进度行还是「尚未下载」；5 集明明都落盘了，列表里一部剧都找不到。
- **复现步骤**：
  1. 登录，进有 5 集的详情页，点「一键全集」。
  2. 等 5 条任务全部 `done`（原生记录里 5 条都有真实 path）。
  3. 打开首页设置 → 下载列表：仍是空的。
- **根因**：
  1. `window.__zhuijuDownload` 开头就 `if (!downloadState.id || payload.id !== downloadState.id) return;`
     批量任务的 id 和「当前单集」的 `downloadState.id` 不是一个，5 条 `done` 全在入口被丢掉；
  2. 即使收到，`recordDownloaded(payload, pendingMeta)` 用的 `pendingMeta` 只在单集
     `startDownload()` 里赋值，批量路径没有设置它 → `title` 为空直接 `return`；
  3. 原生 `done` 事件只带 path/name/size/showId/epKey/ep，不带剧名/总集数/封面，
     换页或重启后网页侧无从把完成项并回同一部剧。
- **修复**：
  - 原生：两条下发路径（`eventsForPage` 与 `emitStateEvents`）的 `done` 事件补上
    `title / epLabel / cover / showTotal`（总集数用独立字段，不占用字节 `total`）。
  - 网页：所有 `done`（包括 id 与当前单集不匹配的批量任务）只要带真实 `path`，就经
    `metaFromDone()` 从事件字段 → 「一键全集」记住的剧信息 → 队列快照补齐元数据，
    再调用同一个 `recordDownloaded()` 写片库；没有 path 一律不记，绝不伪造完成文件。
  - 若这条 `done` 正好是**当前这一集**（按 `epKey` / 集标签比对），同时把单集进度行
    改成本集真实落盘结果，不再出现「队列 5/5、片库 5/5、脚下写着尚未下载」。
  - `recordDownloaded()` 按 `showId + epKey` 去重；同集同 path 同 size 的重复回传直接跳过，
    换页/重启/重复 backfill 都幂等，不会重复通知或重复写盘。
  - 片库列表合成时「标题相同也算同一部」并收下队列里的真 `showId`：过去只按 id 比，
    同一部剧会成两条、`queueSummary(show.id)` 找不到任务（run 44324188770 的
    `DownloadQueueUITests` 因此看不到任务数与暂停/取消）。
  - 单集老路径（无 showId/epKey 的 done）仍走 `pendingMeta`，REG-009 不回退。
- **测试名**（模拟器，真 WKWebView + 原生真实 done 事件）：
  `LibraryDoneTests.testAllFiveFinishedBatchEpisodesAppearInTheDownloadLibrary`
  （真点一键全集 → 写 5 条真实落盘记录 → 用 `MediaDownloader.eventsForPage()` 生成的 done 事件
  交给网页 → 断言设置面板「已下载 5/5 集」、剧名与 5 个集号齐全；再把同一批 done 重送一遍，
  断言仍是 5/5、不多出集）
- **沙盒夹具**：`downloadQueue.test.mjs` 的
  `every finished batch episode lands in the settings library, and replay stays idempotent`
  （同一批 done → 片库 3/3 + 逐集可见 + 重送幂等；不修真就红）与
  `a show already in the library by title keeps its queue progress when the real showId arrives`
  （片库里已有同名剧、队列带真 showId 时不能变成两条，任务数与暂停/取消不能丢）
- **真实模拟器出包关卡**：`BatchDownloadSmokeUITests`（第 09 张图）现在要求真队列跑到
  「全部完成」、片库「已下载 5/5 集」、第19~23集逐集可见、单集进度行不再是「尚未下载」。
  旧断言只要求「片库 >= 2 条集记录」，队列 5/5 而片库 0/5 也能过（run 44300418982 的图 09 就是现场）。
- **红/绿证据**（都在 `fix/ios-0.1.14-final` 上，没改 main）：

| 运行 | 代码 | 结果 |
| --- | --- | --- |
| [44310127444](https://github.com/kenzhao11/kanju-clone/actions/runs/44310127444) | 只加了 `LibraryDoneTests`（修复前） | **红**：`已下载 1/1 集` ≠ `已下载 5/5 集`，5 个批量集号一个都没进片库 |
| 44300418982 的图 09（`dbb3581`） | 修复前的出包关卡 | 现场就是队列 `任务 5/5 集 · 总进度 100% · 全部完成` + 片库 `已下载 0/5 集` + `下载进度：尚未下载` |
| [44310316242](https://github.com/kenzhao11/kanju-clone/actions/runs/44310316242) / [44318702236](https://github.com/kenzhao11/kanju-clone/actions/runs/44318702236) | 修复提交 | **红，但不是代码**：`The job was not acquired by Runner of type hosted`（macOS 队列容量），改 workflow_dispatch 重跑 |
| [44324188770](https://github.com/kenzhao11/kanju-clone/actions/runs/44324188770) | 修复 + 加严的出包关卡 | 出包关卡与 9 张图**全过**（图 09 已显示 5/5），但两条 XCTest 红：`DownloadQueueUITests` 看不到任务数（同剧两 id），`LibraryDoneTests` 算出 6/5（别的用例遗留的 第19集）|
| [44330227019](https://github.com/kenzhao11/kanju-clone/actions/runs/44330227019) | `2f75521` | **全绿**：模拟器 **63 条** + Node **91 项** + UI 冒烟 **3 条** + Release 包编译通过；9 张图导出 `export-exit=0`；IPA sha256 `ca804e77f231092fb832eacc1e8869f3a0e65aa6dbc4c08fd050c7d4b9d32a87` |
| [44334040691](https://github.com/kenzhao11/kanju-clone/actions/runs/44334040691) | `88dc610`（含批量入口先滚动再点） | **全绿**，同一组数字；图 09 仍为 `已下载 5/5 集` + 第19~23集逐集可见 |
| [44337773903](https://github.com/kenzhao11/kanju-clone/actions/runs/44337773903) | **最终 `38ee701`** | **全绿**：模拟器 **63 条** + Node **91 项** + UI 冒烟 **3 条** + Release 包编译通过；9 张图导出 `export-exit=0`；图 09/06 都显示 `测试剧 · 已下载 5/5 集 · 第19~第23集 · 任务 5/5 集 · 总进度 100% · 全部完成`；IPA sha256 `2ec0cf74116b7d559e664d1c5e63fbf4ca7717ea907cfe4a689f55491071955a` |
- **修复版本**：0.1.14（build 15）
- **验证边界**：断言的是网页片库与原生完成事件的绑定；真实片源下载与后台传输由
  `BackgroundTransferIntegrationTests` 覆盖，真机锁屏/通知仍属真机项。

## REG-014 选集旁的「投屏」占了下载的位置，下载只能绕到工具条上

- **现象**：播放页视频下方、选集标题旁边是一个「投屏」入口。App 里没有投屏能力，
  点它只会弹出一个不属于这里的菜单；用户想下一整部剧时，这个最顺手的位置上没有下载，
  只能去工具条找那一格「下载本集」，或者先展开选集再慢慢挑。
- **复现步骤**：
  1. 进任意剧集播放页，看视频下方、选集标题右侧。
  2. 那里写着「投屏」；点它没有任何可用的下载动作。
- **根因**：这一格是站点模板渲染的投屏入口，注入层从没接管过它；
  0.1.14 的批量下载挂在选集区上方的一条批量条上，和「选集」这个位置是分开的。
- **修复**：
  - 注入层新增 `castEntryNode()` / `mountDlEntry()`：把站点那个投屏入口隐藏
    （`data-ios-hidden="cast"`，不删节点）、在**同一位置**换成 `#iosDlButton`「下载」。
  - 点它**不跳页、不弹层**：`#iosDlPanel` 是按钮下面普通文档流里的一块，
    就地展开可下载的集数列表（`选集下载 · 共 N 集`），把下方内容推开而不是盖住画面。
  - 每一条是 `#iosDlRow<集号>`，带状态文字：`已下载`（片库里有这一集）/ `下载中 N%`
    （队列里这一集在跑，总长度未知时只写「下载中」，不编百分比）/ `排队中` / `已暂停` /
    `失败` / `已取消` / `未下载`。状态优先看共享队列，其次看片库。
  - 单选 = 点条目；`全选` / `清空` / `下载已选 (k)` 与选集网格上的选中状态是**同一份**，
    入队走 `startBatch()`，也就是 0.1.14 那条原生持久队列（并发上限 2、按 showId+集号去重、
    暂停/继续/取消都在原生层）。网页侧没有第二条下载通道。
  - 0.1.14 的批量条 `#iosBatchBar` 原样保留（REG-010 的入口不回退），两处共享选中与队列。
- **测试名**（模拟器，真 App + 真点击 + 截图）：
  - `EpisodeDownloadSheetUITests.testTheCastEntryNextToTheEpisodesIsADownloadButtonThatExpandsInPlace`
    （投屏入口消失、下载按钮在原位、展开前没有列表、点开后同一页面里出现「共 5 集」与每集状态、
    原播放页元素仍在即没有跳页）
  - `EpisodeDownloadSheetUITests.testSelectingEpisodesQueuesThemAndShowsDownloadedAndDownloadingStates`
    （单选 1 集 → 全选 5 集 → 下载已选 → 队列真的出现下载中/排队 → 有集变成已下载）
  - 截图：`010-download-entry`、`011-download-panel`、`012-download-panel-all-selected`、
    `013-download-queue-states`、`014-download-final-states`
- **修复版本**：0.1.15（build 16）
- **验证边界**：模拟器能证明入口替换、就地展开、选中状态与真实入队；真机上仍需确认
  站点实际投屏按钮的命中（不同模板可能用不同的文案/类名，`castEntryNode()` 按文字、
  无障碍名和 cast/dlna/airplay 类名三路识别，认不出时会退回挂在选集网格上方，不会瞎挡功能）。

## REG-015 全屏画面填充点了没变化（拉伸/平铺无效）

- **现象**：全屏下点「拉伸」「平铺」，画面没有任何变化；三档控件还一直挂在控制栏上，
  竖屏页内也能看到，恢复了播放也不收起。
- **复现步骤**：进播放页 → 全屏 → 点「拉伸」/「平铺」→ 画面比例不变（始终是等比留黑边）。
- **根因**（0.1.15，`ios/ZhuijuAI/AppBootstrap.js`）：档位只写了 CSS
  `html[data-ios-fit=...] #player video{object-fit:...!important}`。三个问题叠在一起：
  1. 注入层自己的沉浸态规则 `html[data-ios-immersive] #player video{...object-fit:contain!important}`
     与这三条**同优先级**，站点重渲染播放器或回写内联样式时谁后写谁赢，档位会被顶回 contain；
  2. `object-fit` 只在「元素盒子」与视频宽高比不一致时才产生效果，站点给的是 100%×100% 的盒子，
     一旦容器和视频比例接近，它本来就看不出变化；
  3. 这个 App **没有自己的 AVPlayerLayer**（视频由 WKWebView 的 `<video>` 播，全仓无 AVPlayer/AVPlayerLayer），
     所以「改 videoGravity」在这里唯一可靠的等价物是**改元素自身的几何**，改 CSS 属性不够。
- **修复**：
  - 三档改成按 `video.videoWidth/videoHeight` 与容器尺寸算**像素几何**：默认=等比装进屏幕、
    拉伸=盒子铺满（非等比）、平铺=等比放大到盖满并被容器裁边；直接写 `width/height` 到 `<video>`，
    渲染层必须照做，没有第二条样式能覆盖它（`applyFitGeometry()`）。
  - 容器尺寸变化（旋转、进出全屏）与换集/首帧后重算（`refitSoon()`、`loadedmetadata`/`play` 钩子）。
  - 控件按规格挪到**屏幕顶部**，只在「全屏 + 暂停」出现（`#iosFitBar`，当前项高亮），
    恢复播放随控制栏一起收起；控制栏里原来那一格删掉，竖屏/设置面板都不再出现。
  - 选择落 `localStorage['kj-ios-fit']`（contain/fill/cover = 默认/拉伸/平铺），重进保持。
- **测试名**：本次按 HARK-SMALL-UI-EXEMPT（Ken 2026-11-19 03:08）不新增 XCUITest、不跑模拟器；
  代码层确认见下。
- **代码层确认**：`applyFitGeometry()` 是唯一写入画面几何的地方，写入对象是
  `document.getElementById('video')`（当下可见的那个 `<video>`），三档分别算出不同的
  `style.width/height` 像素值；`syncFitBar()` 只决定控件显隐与高亮，不参与渲染。
  **未在真机验证**，需手机自测。
- **修复版本**：0.1.16（build 17）
- **验证边界**：本次只做到编译通过 + 本地 Node 夹具；像素几何在真机上的观感（尤其刘海与安全区）
  必须真机确认。

## REG-016 下载要绕两步，且已下载的集没法单独删掉

- **现象**：①选集旁的下载入口点开后是一排「全选 / 一键全集 / 从本集往后 / 下载已选」，
  想下某一集要先选再确认；设置面板里还有整部剧的队列进度与暂停/继续/取消。
  ②已下载列表只能看，删不掉；想清掉某一集只能去「文件」App 里翻。
- **复现步骤**：播放页 → 下载 → 选出「下载已选」→ 两步才入队；设置 → 已下载 → 没有任何删除入口。
- **根因**：0.1.14 的批量下载把「多选 + 二次确认」当成了唯一入口；片库只写不删，
  网页侧没有删文件的原生通道（`MediaDownloader` 只下载不删）。
- **修复**（照 ios/UX_SPEC.md §2 §3）：
  - 集数网格替代批量条：一行 5 格，每格标状态（可下载 / 下载中 N% / 已下载）；
    **点一格立刻入队**并提示「已加入下载」，可以连续点多集，走同一条共享队列（并发/去重不变）。
  - 删掉 `#iosBatchBar`（选择 / 一键全集 / 从本集往后 / 下载已选）与面板里的 `全选/清空/下载已选`；
    设置面板里的整部剧队列块（暂停整部剧 / 继续 / 取消整部剧）一并删除。
  - 已下载列表改「一行一集」，支持左滑露出红色「删除」；删除时先删片库记录，再让原生
    `deleteLocal` 删掉**这一行对应的那个文件**（路径必须落在 App 的 Documents 里，越界拒绝）。
    没有一键全部删除，也没有多选。
- **测试名**（Node 夹具，随本次改动更新）：
  `tapping one cell in the episode grid queues exactly that episode`、
  `the grid shows each episode state and never offers a batch action`、
  `a downloaded row can be deleted on its own, and only that file is asked to be removed`；
  同时删除已不存在的批量条用例（一键全集 / 选择模式 / 从本集往后 / 整部剧暂停继续取消）。
- **修复版本**：0.1.16（build 17）
- **验证边界**：左滑手势走 touch 事件，模拟器/真机手感与删除后文件是否真的消失需真机确认。

## REG-018 下载线路不统一：官方 1080P 未优先、各端规则不一致

- **现象**：网页桌面/手机、安卓、iOS 下载时按当前播放线路或旧排序取源，经常不用官方 1080P；换线后也不按官方 1080P→其他 1080P→官方其他画质→剩余线路降级，各端显示和失败提示不一致。
- **修复**：新增下载专用策略并接入网页、Android、iOS 下载解析；在线播放选线逻辑保持独立；失败线路逐条降级，换线重下不混分片并记录实际线路标签。
- **测试**：下载策略 Node 专项 **8/8**；全量 Node **523 通过 / 5 未执行**，5 条 `coverPathGuard` 用例因 Windows 创建符号链接 `EPERM`；`check-web-native-deps` **109/109**、`npm run build`、常驻 catalog 脚本 **14/14** 通过。CI/XCTest 待 rebase 后 runner 验证。

## REG-017 全屏画面模式改成顶部下拉后仍然要真的改画面（拉伸/平铺复检）

- **现象**：0.1.16 已把三档改成像素几何，但控件是一排居中按钮；0.1.17 按新规格把它挪到
  全屏顶部「剧名旁」的下拉里。挪位置本身不会修 bug，所以这条记的是**复检**：
  换了控件之后，三档必须仍然落到当下可见的 `<video>` 的真实像素宽高上。
- **根因（历史）**：见 REG-015 —— 只改 CSS `object-fit`；本 App 没有自己的 AVPlayerLayer，
  唯一可靠的等价实现是把几何算出来写到当前可见的 `<video>` 上。
- **本次做法**：
  - 下拉只有三个选项（默认/拉伸/平铺），按钮文字就是当前档位；选项立即调用
    `chooseFit()` → `applyFitGeometry()`。
  - `applyFitGeometry()` 仍然只写 `document.getElementById('video')` 的
    `style.width/height`（像素），默认=`min` 缩放、拉伸=容器宽高、平铺=`max` 缩放并裁边；
    旋转、进出全屏、换集首帧（`loadedmetadata`/`play`）都会 `refitSoon()` 重算。
  - 控件显隐跟着「点屏幕或暂停」：`syncFitBar()` 把顶部栏、左右侧按钮、第二排统一
    `on/off`，播放且控制栏收起时一起藏起来（规格 §4）。
- **测试名**：本次按 HARK-SMALL-UI-EXEMPT 不新增 XCUITest、不跑模拟器；
  代码层确认：三档分支产生不同像素值，写入对象是当前可见的 `<video>`。
- **修复版本**：0.1.17（build 18）
- **验证边界**：**未在真机验证**。真机上要确认：下拉展开/收起、锁屏与截图位不挡画面、
  4:3 与 2.35:1 片源在三档下的观感、横屏安全区不被裁。

## REG-018 五屏布局按规格重排（腾讯视频布局，非素材）

- **现象**：播放页/下载/我的下载/全屏控件/播放设置这五处与规格不一致：没有顶部返回+投屏/分享/更多，
  剧名旁没有追剧与下载，没有「选集 全N集 ›」与信息行；下载只能从选集面板里点；
  全屏没有锁屏/截图位与第二排（字幕/倍速/画质/选集）；没有从右侧滑出的播放设置面板。
- **修复（照 ios/UX_SPEC.md，仅布局与交互，未使用任何腾讯 logo/图标/素材）**：
  - 播放页：`#iosTopBar`（返回 ‹ / 剧名 / 投屏 / 分享 / ···）；`#iosTitleRow`（剧名 + 追剧 + 下载 ⬇）；
    `#iosInfoRow`（类型/评分/标签 · 简介 ›）；`#iosEpHead`（`选集 全N集 ›`，点开展开全部）。
  - 下载页 `#iosDlPage`：整页推入，标题「点击集数即可下载」、`下载画质 720P ›`、
    **每行 6 格**的集数网格（点一格立刻入队并变青）、底部 `查看下载列表` + 剩余空间；
    **没有下载全部**。
  - 我的下载 `#iosMinePage`：`正在下载` 行（剧名+集号+进度/已收+角标集数）、按剧分组
    （海报/剧名/已下载几集/占用）、每行左滑删除（删记录+删文件）、底部已用/剩余。
  - 全屏：`#iosFsTop`（返回 / 剧名+第几集 / 画面模式下拉 / 投屏 / 分享 / ···）、
    左右居中的锁屏与截图、`#iosFsRow2`（字幕/倍速/画质/选集/下一集）。
  - 播放设置 `#iosPlaySettings`：从右侧滑出，图标排（下载/撑满全屏/画中画/音频播放）+
    列表（定时关闭/循环播放/跳过片头片尾/分集标题）+ ✕。
  - 移除：弹幕按钮、会员/广告/VIP/预告角标（按文案匹配隐藏，不删站点节点）。
- **测试名**：按 HARK-SMALL-UI-EXEMPT 不新增 XCUITest；下载页/我的下载的旧 Node 用例同步到新契约。
- **修复版本**：0.1.17（build 18）
- **验证边界**：**未在真机验证**。以下需要手机自测：投屏/分享是否调到系统面板、
  锁屏（目前只提示，不真的禁用触摸）、截图项（提示用侧键）、画质切换（仅记录选择，
  片源由站点决定）、相关推荐横排（站点没有该数据，本次未生成，避免编造内容）。

## 模拟器验收记录

`InjectedUITests` 在 GitHub Actions 的 `macos-15` + iOS 模拟器上跑（`ios-unsigned.yml` 的
“Run WKWebView playback regression on simulator” 步骤），不联网、不签名、不需要站点密码。

| 运行 | 代码 | 结果 |
| --- | --- | --- |
| [44215579006](https://github.com/kenzhao11/kanju-clone/actions/runs/44215579006) | 0.1.9 的 `AppBootstrap.js`（临时对照分支，已删） | **7 条全红**，失败信息就是本次的三个 bug |
| [44214561047](https://github.com/kenzhao11/kanju-clone/actions/runs/44214561047) | 本分支（0.1.10） | 7 条全绿 + Node 接口测试全绿 + Release 包编译通过 |
| [44222400396](https://github.com/kenzhao11/kanju-clone/actions/runs/44222400396) | 0.1.10 的 `AppBootstrap.js`（对照分支，已删） | 头栏那条**红**：`replayed=true/none/none/block`（片名小签收起了，顶上头栏还是 block）；工具条下载按钮那条也红（按钮不存在） |
| [44221519568](https://github.com/kenzhao11/kanju-clone/actions/runs/44221519568) | 本分支（0.1.11） | 模拟器 26 条全绿 + Node 76 项全绿 + Release 包编译通过 |
| [44233858043](https://github.com/kenzhao11/kanju-clone/actions/runs/44233858043) | **只含新测试**的 0.1.12 分支（修复前） | 模拟器 32 条里 **16 条红**：`main=[0,60,844,330]`、`barHidden=false`、`missing-library`、后台任务没有落盘、AppDelegate 不接后台会话 |
| [44236687669](https://github.com/kenzhao11/kanju-clone/actions/runs/44236687669) | 本分支（0.1.12 / build 13） | 模拟器 **37 条全绿** + Node **81 项全绿** + Release 包编译通过；`ZhuijuAI-unsigned.ipa` sha256 `0704361af0cb12020d132de893de666fe861569cefd8d55059ccc6df2bd96604` |
| [44238897789](https://github.com/kenzhao11/kanju-clone/actions/runs/44238897789) | 加上真后台传输集成测试（未签名宿主） | **红**：后台会话 XPC 4097，传输根本没开始（前台预检通过，说明不是本地网络） |
| [44241110324](https://github.com/kenzhao11/kanju-clone/actions/runs/44241110324) | 本分支第 1 轮整改（ad-hoc 签名的模拟器宿主） | 模拟器 **39 条全绿**（含两条真后台会话传输）+ Node **81 项全绿** + Release 包编译通过；IPA sha256 `caa9e64009be9fa16e238d27008e77b568789257dee320200309d35dd44171a5` |
| [44247573395](https://github.com/kenzhao11/kanju-clone/actions/runs/44247573395) | 0.1.13 只含新回调测试（修复前） | **红**：`text=用播放器打开`、点击发出 `openLocal` 而不是 `download`（REG-008） |
| [44248933173](https://github.com/kenzhao11/kanju-clone/actions/runs/44248933173) | 本分支（0.1.13 / build 14） | 模拟器 **40 条全绿** + Node **82 项全绿** + Release 包编译通过；IPA sha256 `abca8058b32931e7e0ad18fa213a45dc49a9ecf619fca3671e3586e2130d66a6` |

0.1.9 那次的具体失败（可直接对照现象）：

```
# 0.1.9：连片名小签都没收起（replayed=false/inline/block）
landscape=true playing=true/none/none fullscreen=true/none/none exited=false/inline/block replayed=false/inline/block
  → 退出一次全屏后再播，标题回到 display:inline，工具条 block（REG-001）
{"label":0,"toolbar":0,"tabbar":0}
  → 标准全屏的 :fullscreen 规则一条都没有（REG-001 第二条路）
TypeError: null is not an object (evaluating 'sheet.hidden')
  → 注入层自己的设置面板压根不存在（REG-002）
{"pauseCalls":0,"menuOpen":true,"preference":null}
  → 「外放」只弹菜单、没暂停、也没记住使用方式（REG-003）
```

0.1.10 复核时新增的失败（真机上标题还在的那条）：

```
# 小签和工具条都收起了，但顶上那条头栏还在 —— 就是手机截图里看到的「百日谎言」
landscape=true playing=true/none/none/block fullscreen=true/none/none/block exited=false/inline/block/block replayed=true/none/none/block
  → `.page-head`（返回 + 片名 + 主题 + 菜单）始终 display:block（REG-001 第三条）
testToolbarDownloadButtonReplacesTheDanmakuSlot → missing-button
  → 工具条上根本没有下载按钮（REG-004）
```

## 历史条目

## REG-019 单集下载页与设置账号状态

- **现象**：下载入口曾分散在播放器工具栏、选集内嵌区域与设置下载库，用户无法确认点一次究竟下载什么；设置里的账号入口也没有未开放状态。
- **复现步骤**：打开播放页，点剧名旁「下载」，点一集并打开「查看下载列表」；另从设置面板检查个人资料与账号安全行。
- **根因**：旧版同时保留批量下载交互和多处下载入口；新版账号资料接口尚未开放。
- **对应测试名**：`EpisodeDownloadSheetUITests.testSiteDownloadEntryOpensTheStandaloneEpisodeGrid`、`EpisodeDownloadSheetUITests.testTappingAnEpisodeDownloadsOnlyThatEpisode`、`BatchDownloadSmokeUITests.testTheEpisodePageOffersSingleDownloadAndShowsItsLibraryEntry`、`InjectedUITests.testSettingsSheetShowsTheRunningDownload`。
- **修复版本**：0.1.18（build 19）；账号两行暂显示「即将上线」。

0.1.1~0.1.9 的问题与修复过程记录在 `IOS_FIXES_0.1.2.md` ~ `IOS_FIXES_0.1.6.md`、`IOS_REVIEW_0.1.1.md`；
本表从 0.1.10 起作为新增回归的正式清单。

## REG-020 点下载没反应、进度不进格子、两套播放器叠在一起（0.1.19）

- **现象**：真机上点网站的下载按钮，什么都不发生；下载页/我的下载一条队列都看不到。
  播放页同时出现网站自己的控制栏和 App 注入的那套控件；进全屏后标题栏收起异常，转屏方向也跟系统对不上。
- **复现步骤**：
  1. 打开任意剧集播放页，点网站上的下载入口。
  2. 观察：没有任何提示，下载页的集数格子没有状态，我的下载为空。
  3. 播放任意一集，点网站控制栏的全屏，再转屏。
  4. 观察：画面上同时有一套站点控件和一套注入控件，退出全屏后标题/工具条/方向都可能回不来。
- **根因**：
  1. `WebViewController.beginDownload` 要求 `signedIn == true` 且必须有 `id`，网站发来的消息两者都没有，被静默丢弃。
  2. 注入层 `startBatch` 读 `localStorage['kj-auth-token']` 做登录门控，新站没有这个 key，即使请求走到注入层也被挡回。
  3. 下载页刷新调用已被删除的 `syncDownloadRow()` / `syncTencentUI()`，运行期抛错，格子状态不再更新；
     当集完成时也没有重渲染「我的下载」。
  4. 注入层仿了站点 `#ppCtrl` 一套控件，还用 `#playTools,.pp-toolbar,#btnFull,…{display:none!important}` 藏掉站点自己的工具条；
     全屏由注入层发 `fullscreen/inline` 让原生锁竖屏、改约束，与站点自己的 `requestFullscreen` / `data-ios-immersive` 互相打架。
- **修复**：
  - **播放器控件全删，全屏方向改由原生配合**：删除注入层自建的控件、全屏浮层、`PlayerAction.fullscreen/inline`、
    `requestRotation`、页面几何与状态栏覆盖。build 21 先试过「App 完全不锁方向」，真机点全屏仍停在竖屏；
    build 22 起改成两态策略（平时竖屏、站点全屏时横屏铺满、退出回原位），细节见 REG-021。
  - **不再画第二套播放器**：删掉注入层自建的顶部条、全屏浮层、画面档位下拉、倍速 / 外放 / 投屏菜单、复制链接按钮，
    以及全部 `data-ios-immersive` 全屏样式与几何计算。站点自己的工具条、顶栏右侧按钮、选集投屏入口一律不再隐藏。
  - 2026-12-24：选集区的 `.ep-head [data-action="cast"]` 曾被 `installMineAndCastUI()` 再次改写成
    App 投屏按钮并拦截点击。现已停止改写，保留站点原标签和原行为；Node 与 UI smoke 都钉住这一点。
  - **下载不再被登录态或 id 拦掉**：`beginDownload` / `beginBatchDownload` 不再要求 `signedIn`，也不因缺 id 静默返回；
    缺 id 时按「剧号 + 集号」补一个稳定 id（`dl-<剧号>-<集号>`），全空才用一次性 UUID。
  - **单集消息也带身份**：`beginDownload` 把 `showId` / `epKey` / `epLabel` / 剧名补进 meta，
    下载页格子、「我的下载」和离线播放才能按同一部剧、同一集对上。
  - **网页侧 id 稳定**：`startBatch` 原来用 `'dl' + Date.now() + '-' + key`，同一集再点一次会变成新 id、续传数据接不上；
    改成 `dl-<剧号>-<集号>`。
  - **进度 / 完成 / 回前台**三条路径都走 `syncDownloadPage()` + `renderMinePageIfOpen()`；
    队列快照 `__zhuijuDownloads('snapshot')` 负责下载页格子的进度条与「我的下载」的百分比。
  - 新增 `playLocal`：离线播放用原生播放器播本地已下载文件。
- **测试名**（Node 夹具，`ios/Tests/bootstrap.test.mjs`、`ios/Tests/downloadQueue.test.mjs`）：
  - `the site own download menu row opens the native download page`
  - `download page opens without an app login and queues the tapped episode`
  - `a single-episode download queues without any login state`
  - `download progress appears in the download page and a completed episode joins my downloads`
  - `each finished episode lands in my downloads, and replay stays idempotent`
  - `no native player overlay is injected any more`
  - `layout fallback keeps the light tabbar and category cards without touching site tools`
    （站点顶栏右侧按钮、选集投屏入口都不再被隐藏）
  - `the injected layer reports site fullscreen state without touching the page`（全屏只发一条方向消息、不写属性、不写全屏样式）
  - `a native video fullscreen also reports enter and exit exactly once`（video 原生全屏这条路也只发方向消息）
  - `tapping the same episode twice reuses the same download id`（同一集重复点下载 id 稳定）
  - `tapping one cell in the episode grid queues exactly that episode`
- **测试名**（Swift 单元，`ios/Tests/VersionTests.swift`；本机无 Xcode，未能在 Windows 上编译）：
  - `testRotationStaysFreeInEveryDirection`
  - `testDownloadIdentifierIsStableForTheSameEpisode`
  - `testDownloadIdentifierKeepsTheIDThePageSent`
  - `testDownloadIdentifierFallsBackToTheFileNameAndThenAUUID`
- **随功能退役的用例**（只退役「被删掉的注入层功能」自己的用例，不是退役用户看得见的问题）：
  - 控件本身已不存在：注入层的全屏按钮、画面档位下拉、倍速菜单、外放菜单、投屏菜单、复制链接，
    以及「注入层自造沉浸态」这条实现路径。对应
    `landscape playback becomes immersive without forcing rotation`、
    `portrait playback stays inline until the fullscreen button is used`、
    `explicit exit wins over automatic landscape immersion`、
    `landscape playback goes immersive again after a fullscreen round trip`、
    `rotating back to landscape during playback restores immersive mode`、
    `the standard fullscreen api hides the title and keeps immersion in sync`、
    `fullscreen hides every floating control and restores them on exit`、
    `entering fullscreen closes the top toolbar panels`、
    `fullscreen fit dropdown selects and remembers the requested mode`、
    `portrait playback keeps video sizing untouched and immersive fit geometry is restored`、
    `fullscreen sits at the right end of the control bar and drives native rotation`、
    `native fullscreen requests are rerouted to the in-page bar`、
    `rate menu offers 2.5x and 3x and applies the chosen one`、
    `a clamped playback rate is reported instead of pretending 3x works`、
    `control bar follows playback position and seeking`、
    `external playback hands the direct url to the native share sheet`、
    `external playback refuses blob streams and says why`、
    `external playback without the app bridge falls back to the system share sheet`、
    `cast menu lists playback actions without download or local-player entries`、
    `the cast button hands the episode to a third-party player in one tap by default`、
    `a long press on the cast button still opens the full menu`、
    `the cast menu keeps playback actions and excludes downloads`、
    `HLS lines can still be played by an external player even though they cannot be downloaded`、
    `copy link puts the direct url on the clipboard`、
    `a played episode keeps its direct url after the player element is rebuilt`、
    `an unresolved episode is not mistaken for a media url`、
    `the player page url is refused even when it fills the source tag`（页面地址这条改成
    `download refuses a resolved player page url instead of saving the page`）、
    `immersive hides the site page header that carries the film title`。
  - 模拟器侧同时退役 `InjectedUITests` 的六条（横屏沉浸、标准全屏规则、投屏一键外放、外放菜单、外放开关、全屏铺满）。
  - **仍然适用的站点全屏 / 头栏回归**：REG-001、REG-005、REG-011、REG-015、REG-017 讲的是用户看得见的要求
    （全屏时头栏与工具条不能压在画面上、画面比例不能被裁、退出全屏要能回上一页）。这些要求**不退役**，
    只是实现从「注入层隐藏 + 像素几何」换成「站点播放器自己的 Fullscreen API + 系统方向」：
    真实全屏只渲染播放器元素，站点头栏本来就不在画面里。具体按真机复核，并由 REG-021 钉住
    「平时竖屏、站点全屏时横屏铺满、退出回原位；注入层只报方向、不接管全屏」这条策略。
  - REG-003 / REG-014 里「注入层的外放菜单 / 投屏让位」随注入控件删除而退役；站点自己的投屏入口不再被隐藏，
    投屏回到站点原生行为（属于站点功能，不在 App 回归清单里）。
- **修复版本**：0.1.19（build 21 起步；方向策略在 build 22 按 REG-021 修正）
- **验证边界**：Node 夹具能证明逻辑与消息（build 22 本机 67 条全过）；Swift 未在本机编译（Windows 无 Xcode），
  真站选择器、WKWebView 里的网站全屏与旋转、原生下载进度、离线播放都必须真机复核。

## REG-021 网页播放器全屏与横竖屏（build 22 定稿为两态）

- **要求（Ken 2026-11-20 真机实测后确认）**：全屏只有两种状态，没有中间态：
  1. **窗口模式（默认）**：竖屏，视频在详情页原来的位置小窗播放，下面的选集、简介照常显示和滚动；
  2. **全屏模式**：点站点播放器自己的全屏按钮 → 横屏铺满整个屏幕。
  点站点退出按钮或返回退出后，必须回到详情页视频原来的位置继续播放，详情页内容和播放进度都不变；
  不允许「竖屏全屏」或半屏之类的中间状态。播放器只保留站点自己那一套，App 不再往里加控件。
- **复现 / 复核步骤**：
  1. 进详情页，确认视频在原来的位置小窗播放，下面选集 / 简介都在（竖屏）。
  2. 点站点播放器全屏 → 屏幕转成横屏、画面铺满，站点自己的控制栏还在。
  3. 点退出全屏 / 返回 → 回到详情页原位，进度没跳、选集没丢，可以继续播。
  4. 再点一次全屏，重复第 2、3 步仍然正常（不能只第一次生效）。
- **根因（build 21 真机现象）**：
  1. iPhone 的 `WKWebView` 默认关闭「元素全屏」（`WKPreferences.isElementFullscreenEnabled` 默认 false），
     站点播放器调 `element.requestFullscreen()` 会被直接拒绝，点全屏看起来就像没反应；
  2. build 21 把注入层的全屏接管全删了，`WebViewController` 又对所有方向一律放行，
     没有任何东西把界面切到横屏；手机竖着拿时系统自然不会转，于是停在竖屏；
  3. WebKit 自己弹出的网页全屏控制器是系统控制器，不看我们 VC 的 `supportedInterfaceOrientations`，
     只认 `AppDelegate.application(_:supportedInterfaceOrientationsFor:)` 返回的全局掩码。
- **本次保证**：
  - `WebViewController` 打开 `isElementFullscreenEnabled`（iOS 15.4+），并实现两态方向：
    `interfaceOrientations(forFullscreen: false) == .portrait`、`true == .landscape`；
    网页报告进入全屏 → `requestGeometryUpdate(.iOS(interfaceOrientations: .landscape))`（iOS 16+），
    退出 → 回 `.portrait`；iOS 15 用 `attemptRotationToDeviceOrientation()` 让系统重新评估。
  - `AppDelegate` 实现 `supportedInterfaceOrientationsFor`，和 VC 共用同一份掩码，系统全屏控制器也吃这条。
  - 注入层只在 `fullscreenchange` / `webkitfullscreenchange` / `webkitbeginfullscreen` / `webkitendfullscreen`
    时发一条 `{action:'playerFullscreen', on:true|false}`；**不写 `data-ios-immersive`、不改页面几何、
    不加 `:fullscreen` 样式、不藏站点控件、不重建页面**。退出后页面没被重建，详情页位置和进度自然保持原样。
  - build 23 起：站点对「播放器容器」的 requestFullscreen 会改道到系统原生视频全屏
    （video.webkitEnterFullscreen()），避免容器元素全屏黑屏；细节见 REG-024。
- **测试名**：
  - Node：`the injected layer reports site fullscreen state without touching the page`、
    `a native video fullscreen also reports enter and exit exactly once`、
    `no native player overlay is injected any more`、
    `layout fallback keeps the light tabbar and category cards without touching site tools`
  - Swift：`VersionTests.testFullscreenSwitchesBetweenPortraitAndLandscape`
- **修复版本**：0.1.19（build 22）
- **验证边界**：**真机**（模拟器测不准 WKWebView 里网站全屏的真行为）：旋转时序、刘海安全区、
  退出全屏后能否回到详情页原位继续播放、iOS 15 上的退路。

## REG-022 下载列表要按「剧名 + 集数」逐条显示进度（build 22）

- **现象（Ken 真机 build 21）**：下载列表只看到一条笼统的「正在下载 N 集」，看不出是哪部剧的哪一集，
  也没有逐集进度条；多集一起下时分不清谁在跑、谁在排队。
- **复现步骤**：详情页点某集下载 → 点「查看下载列表」→「我的下载」；再批量下 3 集重复看。
- **根因**：
  1. `renderMinePage()` 只渲染 `running[0]` 这一条大行，其余集只写一句「其余 N 集排队」，没有逐集的行和进度条；
  2. 进度只更新那一行的文字；批量任务的剧名 / 集号只在快照里，首包进度到达时行上常常没有剧名；
  3. 下载页和「我的下载」没有按任务逐行重建，完成一集后看起来像卡住。
- **修复**：
  - 「我的下载」的下载区改成**一集一行**：`剧名 + 第N集` + 进度条 + 百分比 + 已下载 / 总大小；
    排队中的集也列出来并写「排队中」；行 id 用任务 id，进度事件按 id 只更新自己那一行。
  - 剧名 / 集号三级兜底：原生事件带的 → 「一键全集」记住的 → 片库 / 当前页；
    进度事件每 0.25 秒到达一次，每次都会重渲染这一区（实时刷新）。
  - 完成事件带 `path` 才写入片库；点已下载的一集走 `playLocal` 用原生播放器播本地文件。
- **测试名**（Node）：`download progress appears in the download page and a completed episode joins my downloads`、
  `every downloading episode shows its show, episode and live percent in my downloads`、
  `a running download restores its state and appears in my downloads`、
  `the running download shows its show, episode and percent in the library`、
  `each finished episode lands in my downloads, and replay stays idempotent`
- **修复版本**：0.1.19（build 22）
- **验证边界**：**真机**：真实的 URLSession 进度、后台切回、多集并发、离线播放。

## REG-023 首页顶栏不要 App 的设置齿轮（build 22）

- **要求**：首页顶栏保持 0.1.17 的样子，不放 App 自己加的设置按钮；设置入口只从站点「我的」菜单进。
- **根因**：0.1.18 的注入层往首页顶栏塞过自己的控件，用户看到两个入口、样式也和站点不一致。
- **本次保证**：注入层不再创建任何顶栏按钮（`#iosTopBar` 不复活），并隐藏站点顶栏自带的
  `[data-action="settings"]` 齿轮；站点菜单里的设置入口仍然能打开 App 的设置面板。
- **测试名**：`the home top bar carries no app settings gear and settings stay in the menu`
- **修复版本**：0.1.19（build 22）

## REG-024 点全屏黑屏 / 只剩声音 / 退不出去（build 22 真机，build 23 修）

- **现象（Ken 真机 build 22）**：点站点播放器的全屏后画面全黑，声音还在；站点自己的退出按钮也找不到，
  像卡在全屏里出不来。
- **复现步骤**：详情页播放任意一集 → 点站点播放器自己的全屏 → 观察画面和退出入口。
- **根因**：站点播放入口走标准 Fullscreen API，而且是把「播放器容器」整个元素 requestFullscreen()。
  build 22 打开了 WKWebView 的 isElementFullscreenEnabled，于是 WebKit 用系统「元素全屏」控制器接管；
  iOS 上这种容器元素全屏会丢掉 video 的视频图层（只剩声音、画面全黑），站点画在容器里的退出按钮
  也跟着被盖住或失效，所以看起来退不出去。播放内核本身没问题，是「全屏用错了哪套」。
- **修复（build 23）**：注入层在页面脚本之前把 Element.prototype.requestFullscreen /
  webkitRequestFullscreen 包一层：请求的元素（或它内部的 video）有视频时，改成调
  video.webkitEnterFullscreen()，由系统原生视频播放器接管 —— 画面正常、自带 Done 和下滑退出；
  不搬动视频节点、不写全屏 CSS、不做旋转、不重布局。
  - 返回的 Promise 按 Fullscreen 契约兑现：等 webkitbeginfullscreen 才算成功；调用抛错或 1.5 秒内
    系统没回事件就拒绝，不会假装进了全屏（站点自己能提示）。
  - 同一时间只保留**一个**原生全屏请求（token 就是这次请求对象）：已经在这个视频的全屏里，
    新请求直接 resolve；已有请求在等结果时，新请求明确 reject，不按 video 堆队列，
    也不会出现一次 begin 把多个请求一起算成功。旧请求的定时器只认自己的 token，不会误伤后一次。
  - begin / end 只认「这次请求的视频」或「当前在全屏的视频」：别的 video 进退全屏一律忽略，
    不清全局状态、不报方向。
  - 有视频的元素只走原生播放器这条路，**失败也不回退**到会黑屏的容器元素全屏。
  - iOS 15.0–15.3 的 WKWebView 没有 Element 全屏 API（isElementFullscreenEnabled 从 15.4 才有），
    注入层会补出 requestFullscreen / webkitRequestFullscreen 和 document.fullscreenEnabled，
    让站点的全屏按钮照常出现并改道到原生视频全屏；document.exitFullscreen 也转成原生退出。
    video.webkitEnterFullscreen 本身不受这个开关管：WebKit 源码 HTMLVideoElement.idl 里
    webkitEnterFullscreen / webkitExitFullscreen 没有 EnabledBySetting 门控。
    **这条兼容层没有真机证据**（手上没有 15.0–15.3 的设备），只按公开 API 可用性实现，按未验证处理。
  - 退出后补发的 fullscreenchange / webkitfullscreenchange 只发给站点；补发期间注入层不再根据
    残留的 document.fullscreenElement 判断「进全屏」，避免原生方向又横过去。
  - 只注入主 frame（forMainFrameOnly: true）。**播放器到底在不在主 frame，仓库里没有证据**：
    站点播放页要口令，首页拿不到；下载地址来自站点 API，不能反推 <video> 的位置。
    所以这里不猜 iframe、也不加跨 frame 逻辑，列为待真机核实的缺口。
  - 公开属性 webkitDisplayingFullscreen 可用时做两件事：调用后 300ms 宽限核对一次，以及页面回到
    前台（pageshow / visibilitychange）时核对一次（属性说不是全屏就补一次退出）。
    重点：300ms 核对发现已在全屏时不能再只兑现 Promise，必须和 begin 事件走同一条成功路径
    （enterNativeVideoFullscreen：记当前视频 + 发一次 playerFullscreen(true) + 兑现这次 token）。
    否则方向还停在竖屏、后面的 end 事件被当成无关视频丢掉、document.exitFullscreen 也找不到视频。
    属性不存在就只认 begin / end 事件，风险如实记在这里。
  - 原生兜底：页面开始新导航或网页进程被杀时，把全局方向状态复位回竖屏；它只处理换页/崩溃，
    **不能代替系统播放器 Done / 下滑退出**的事件兜底。
  原来「进 / 出全屏 → 原生锁横屏 / 回竖屏」的两态方向处理保持不动；退出后页面没有重建，
  详情页位置和播放进度都保持原样。
- **测试名**（Node）：
  a site fullscreen request on the player uses the native video player, not the black element fullscreen、
  a native video fullscreen also reports enter and exit exactly once、
  a native video fullscreen only resolves after the system reports it started、
  a native video fullscreen failure rejects and never falls back to the black element fullscreen、
  leaving the native player keeps portrait even if the page still reports a fullscreen element、
  a second fullscreen request while one is pending is rejected instead of stacking up、
  another video ending never ends the fullscreen video、
  the public webkitDisplayingFullscreen property can confirm a started fullscreen、
  coming back to the page clears a fullscreen the system already ended、
  iOS 15.0-15.3 without the element fullscreen API still reaches the native video player、
  the injected layer reports site fullscreen state without touching the page
- **修复版本**：0.1.19（build 23）
- **验证边界**：**真机**：容器全屏确实走原生视频全屏、横屏铺满、退出回原位续播；
  Node 用例只证明注入层行为。未验证项：iOS 15.0–15.3 的实际表现、播放器是否在 iframe 里、
  真实设备上是否保留用户手势、以及 system Done 退出时事件会不会丢；这几项都不声称已通过。

## REG-025 已下载的集交给其他播放器离线播放（build 23）

- **需求（Ken 2026-11-20 授权）**：已下载完成的一集能点「外部播放」，用 iOS「打开方式」菜单交给
  已安装的播放器（VLC / Infuse / nPlayer / SenPlayer 等），播的是本地文件、完全离线；
  不跳在线地址、不做后台 HTTP 服务、不在 App 内换播放内核。
- **入口**：「我的下载」里某部剧的某一集（已完成）行内「外部播放」；下载中 / 未完成的集没有 path，
  不显示这个入口。点整行仍然是 App 内 AVPlayer 播放，两条路并存。
- **原生**：WebViewController.presentOpenInMenu 用 UIDocumentInteractionController：
  路径必须是下载器**真实落盘目录**（MediaDownloader.directory() = Documents/Downloads）里的**普通文件**；
  目标和根都做 standardizedFileURL + resolvingSymlinksInPath，再按**完整路径组件**比较，
  `.../Documents-evil/x.mp4` 这种同前缀兄弟目录、目录本身、符号链接逃逸都拒绝。
  类型只处理下载器实际允许的 mp4/m4v/mov/mkv/ts：系统有声明类型且 conforms 到 movie / audiovisualContent 就用它；
  mkv/ts 在部分系统上没有声明类型，改用同扩展名、conforming 到 public.movie 的动态类型，
  不把所有扩展名硬套成 public.movie；取不到类型就明确提示「这个格式不能交给其他播放器」，不开菜单。
  iPad 用屏幕中间的小矩形做 popover 锚点；控制器由 documentInteraction 强引用，菜单关闭后释放。
- **反馈**：文件不在 / 文件已删 / 格式不支持 / 没有能接收的 App / 用户取消，都用网页 toast 说一句；
  用户真的选了 App 就直接切走，不再多弹提示。
- **提示链路**：notifyPlayerNotice 用 Swift 插值把 JSON 转义后的字符串拼进 evaluateJavaScript。
  复审揪出过一次：写成字面量便成了网页里的未定义变量，上面这些提示一条都发不出去。
- **测试名**（Node）：
  a finished episode offers the system player hand-off, a running one does not、
  the native open-in result is shown as a toast、
  the native notice bridge inserts the escaped message instead of a literal variable、
  the open-in hand-off only accepts regular files inside the real download folder、
  the open-in hand-off gives every allowed format a real type or a clear refusal
- **修复版本**：0.1.19（build 23）
- **验证边界**：**真机**：系统菜单里实际出现哪些播放器、对方能否完整读取并离线播放、
  mkv / ts 是否真能被某个播放器接住、iPad 锚点位置。本机是 Windows，Swift 既编不了也跑不了，
  presentOpenInMenu 的路径与类型逻辑**没有本机编译/运行证据**；Node 用例只钉源码守卫，不能替代真机。

## REG-026 build24 单集下载状态双源与删除复活

- **现象**：详情页点某一集下载，下载页不能马上看到这一集；删除后重启或重新进页，已删除的集又出现在片库。
- **根因**：原生下载器用 `kj-ios-download-tasks` 作为持久队列，网页同时把 `kj-ios-queue` / `kj-ios-downloads` 当状态源。左滑删除只删网页片库和本地文件，原生任务和晚到回调还在；重新进页时旧快照和 done 事件又写回片库。
- **修复（build24）**：
  - 原生记录成为唯一事实源：网页不再读写 `kj-ios-queue`，只接收原生 `__zhuijuDownloads('snapshot')`；启动时清掉旧缓存。
  - 点集先在内存里放一条 `queued` 乐观行，下载页/我的下载立刻显示排队；原生快照到达后按同一 `showId + epKey` 覆盖。
  - 左滑删除发 `deleteDownload`：原生先真删本地文件（`removeItem`，不再挪进 `.trash`），删成功才取消任务、写墓碑、清记录；文件删不掉就保留记录，回传 `deleteResult` 失败原因，网页撤掉自己的墓碑并把这一行放回列表；网页同步写墓碑，过滤晚到进度和旧快照。
  - 墓碑改成**独立持久存储**（`kj-ios-download-tombstones-v1`，`showId|epKey -> 删除时间`）：之前只从 `kj-ios-download-tasks` 记录里读墓碑，记录被 `suffix(400)` 裁掉后屏障就没了。现在旧的“一删一键”墓碑会迁移并清掉，记录里的 `deletedAt` 也并进来；保留最近 2000 条（有界）。主动重下同一集时明确清掉对应墓碑，并用新任务 id 建记录；集合清理旧记录时不再顺手删墓碑。
- **测试名**（Node）：tapping one cell in the episode grid queues exactly that episode、the tapped episode appears immediately while its source is still being resolved、a downloaded row can be deleted on its own, and only that file is asked to be removed、old snapshots, late done events and app restarts never resurrect a deleted episode、a deleted row is only reported gone after the native confirms the file is removed、a failed native delete puts the row back and clears the web tombstone、native records are the single source and deleted rows never come back、deleting an episode really removes the file and never pretends success、the tombstone store keeps blocking after the task records are trimmed
- **修复版本**：0.1.19（build 24，待出包）
- **验证边界**：本地 Node 89/89 通过（含上述两条删除路径与两条 Swift 源码守卫）；真机待 Ken 安装 build24 后验收。Windows 无 Xcode，Swift 未本地编译。

## REG-027 站上真实线路是 HLS，点下载却整条被拒（build 25）

- **现象**：详情页点某一集下载，下载页/我的下载里这一集直接失败或者根本没有进度，永远下不完。
- **根因（源码可证）**：
  - 网页侧 `resolveEpisodeUrl` 对 `data.kind === 'hls'` 直接返回「HLS 分片线路，不能整集下载」，
    地址以 `.m3u8` 结尾的再拒一次；
  - 原生侧 `MediaDownloader.rejection(of:)` 对 `.m3u8/.m3u` 同样直接拒绝，只收 https 的 MP4/M4V/MOV/MKV/TS 直链；
  - 之前所有的「下载通过」验证用的都是 DEBUG 受控源（127.0.0.1 回环 MP4），跟站上真实线路不是一回事。
- **修复（build 25）**：
  - 网页：`kind=hls` 或以 `.m3u8` 结尾的线路照常入队，并带上 `kind: 'hls'` 与页面 `referer`；MP4 直链仍走整文件下载。
  - 原生：`rejection` 放行 HLS 清单；`MediaDownloader.launch` 识别到 HLS 记录就交给 `HLSDownloader`。
  - `HLSManifest.swift`（新增，纯解析）：主清单按带宽（相同再看分辨率）挑最高一路；媒体清单解析 `#EXTINF`、
    `#EXT-X-MEDIA-SEQUENCE`、`#EXT-X-KEY`（AES-128 / IV）、`#EXT-X-MAP`（fMP4 初始化段排最前）、
    `#EXT-X-BYTERANGE`、`#EXT-X-ENDLIST`；相对 URI 按清单地址解析，分片没带 query 时继承清单的 query。
  - `HLSDownloader.swift`（新增）：分片走单独一条后台会话（`org.dpdns.zhuiju.ios.hls`），并发 ≤ 4、
    每片失败最多重试 3 次；请求带 Referer / User-Agent / Range；AES-128 用 CommonCrypto 解码（PKCS7）；
    fMP4 合成 `.mp4`、纯 TS 合成 `.ts`，写进 `Documents/Downloads` 后走原来的「完成」路径。
  - 进度：已下好的分片按字节汇总，再按「已完成时长 / 总时长」折算总量，网页百分比就是「已完成的分片 / 总片数」。
  - 中断恢复：任务状态、分片清单、已下分片（缓存目录）都持久化；暂停只停任务、删除才清缓存；
    重启后接着下，不从 0 重来；用户暂停/删除造成的取消不算分片失败，也不消耗重试次数。
  - DRM：SAMPLE-AES 等非 AES-128 线路明确失败并给出原因。
  - **复审补强（第一轮审核打回的三处，同一轮修完）**：
    - 分片失败改成挂一张「专属重试票」：有票期间 `pump` 不再抢跑；定时器要核对票号
      （`retryScheduled[key] == ticket`）才允许动手，被新一轮重试、暂停或删除顶掉的旧票直接作废；
      仍然是初次 + 最多 3 次重试；暂停/删除时把还没到点的票一并清掉。
    - 接管系统交回的后台任务前先核对持久记录（任务还在、阶段是 segments、分片下标有效、该片还没下完、没被暂停），
      对不上的直接 `cancel()`，不进内存；晚到的完成回调如果任务已删/已暂停/该片已完成就直接丢弃，
      不写缓存、不改进度，删掉的任务不会因为晚回调复活。
    - `EXT-X-BYTERANGE`：长度必须大于 0、给了偏移就必须非负、偏移 + 长度用 `addingReportingOverflow` 防溢出；
      省略偏移时按「解析后的完整资源地址（含 query）」续算上一段结束位置，不再拿原始 URI 字符串当 key。
- **测试名**（Node）：HLS 主清单：按带宽挑最高的一路，带宽相同看分辨率、HLS 相对地址和查询串：分片不带 query 时继承清单自己的 query、
  HLS 加密与初始化段：只认 AES-128，IV 缺省按媒体序号补、HLS 下载器：分片走后台会话，并发 4、每片重试 3 次、
  HLS 分片进度：按已完成的分片折算，长剧集不会提前跳到 100%、HLS 合成：解密用 CommonCrypto，按分片顺序写进下载目录、
  HLS 边界：DRM 线路明确拒绝，暂停/删除/重启都不从头再下、整文件下载不再拒绝 HLS，并且接到分片下载器、
  网页侧把 HLS 线路交给原生，并带上 Referer、AppDelegate 接住 HLS 那条后台会话、
  夹具清单结构自检：主清单三类码率、AES-128、EXT-X-MAP、纯 TS、
  download sends HLS playlists to native as hls and still refuses blob streams、
  HLS 重试票：失败分片只由自己的定时器拉起，pump 不抢跑、旧票作废、
  HLS 接管后台任务与晚到回调：先核对持久记录，删掉/完成/暂停的分片一律丢弃、
  HLS BYTERANGE 契约：长度>0、偏移非负、加法防溢出、按完整资源地址续算、
  BYTERANGE 夹具：同一资源省略偏移接着数，换 query 当成另一份资源
- **修复版本**：0.1.19（build 25）
- **验证边界**：**真实线路未验证**。站点 `/` 与 `/api/play` 需要访问口令，手上没有凭据，
  「两部不同来源的剧各下一集 + ffprobe 核对」这一条没有做，也不拿回环源冒充。Windows 本机没有 Xcode，
  新增的 Swift 文件没有本地编译；Node 用例（本轮 104/104）只钉源码守卫与夹具结构，不是 Swift 行为测试。**真机**待办：真实 HLS 的清单解析、AES 解密、
  fMP4/TS 合成、切后台续下、完成后播放。
  **已知限制**：纯 TS 合成出来的 `.ts` 系统播放器打不开（AVFoundation 不支持 MPEG-TS），App 内会提示改用「用其他播放器打开」；
  fMP4 合成的 `.mp4` 可以 App 内直接播。

## REG-028 App 显示名与文案从「追剧AI」改为「阿噗影视」（build 26）

- **现象**：手机桌面图标下的名字、系统里显示的 App 名仍是旧的「追剧AI」，与站上的「阿噗影视」不一致。
- **根因**：`ios/ZhuijuAI/Info.plist` 的 `CFBundleDisplayName` 写死 `追剧AI`，`CFBundleName` 取自
  `$(PRODUCT_NAME)`（`ZhuijuAI`）；H5 外壳 `ios-shell/ZhuijuH5` 的显示名与离线提示也还是旧名。
- **修复（build 26）**：
  - `ios/ZhuijuAI/Info.plist`：`CFBundleDisplayName` = `阿噗影视`，`CFBundleName` = `阿噗影视`（字面值，不再取 PRODUCT_NAME）。
  - `ios-shell/ZhuijuH5/Info.plist`：显示名 `追剧AI H5` → `阿噗影视 H5`；`WebViewController.swift` 离线提示
    `连不上 追剧AI` → `连不上 阿噗影视`。
  - 不动 Bundle ID（`org.dpdns.zhuiju.ios` / `org.dpdns.zhuiju.h5`）、target/工程名（`ZhuijuAI`）、
    `PRODUCT_NAME`（可执行文件与 `ZhuijuAI.app` 产物名）、包内类名与变量名、UA 里的 `ZhuijuAI/<版本>`（站点按该前缀识别 App）、
    站点域名与接口。App 内网页部分的站名来自已上线的站点，站点已经是「阿噗影视」，注入层无需改。
- **测试名**：无（Ken 2026-11-19 的 HARK-SMALL-UI-EXEMPT：只改显示名的文案类改动不新增/不跑测试，编译通过即可出包）。
- **修复版本**：0.1.19（build 26）
- **验证边界**：Windows 本机没有 Xcode，`xcodebuild` 只在云端打包时跑；真机桌面名与「设置」里的 App 名需 Ken 装新包后核对。

## REG-029 部分影视下载直接失败 / 取消过一集后队列永远排队（build 27）

- **现象**（Ken 真机反馈）：
  1. 站上能正常播放的剧，点下载立刻失败（提示片源服务器返回 403 / 网络中断），换几部都下不了；
  2. 「一键全集」里排队的集一直停在「排队中」，一集都不往下走；取消或删过一集之后更容易复现，杀 App 重开也不动。
- **根因（代码 + 实测证据，不照抄“绝对路径”那套假说）**：
  1. **整文件（MP4 直链）下载发的是裸请求**：`MediaDownloader.launch` 用 `session.downloadTask(with: url)`，
     后台会话默认 UA 是 `App名/版本 CFNetwork/...`；**HLS 的 UA 也只有 `ZhuijuAI/<版本> iOS`**
     （`record.meta["userAgent"] ?? WebViewController.userAgent`），整文件连 Referer 都没带。
     网页播放器用的是真 Safari UA + 站点 Referer，片源 CDN 按 UA/防盗链放行，播放能过、下载不能过。
     实测（`ios/scripts/probe_matrix.py`，同一批 DB 里判定 `ok` 的真实线路，只记状态码不记签名）：
     | 线路（脱敏域名） | 无 UA | App 令牌 UA | Safari UA + Referer |
     | --- | --- | --- | --- |
     | svip.xgplay12.com（xigua） | 403 | 200 | 200 |
     | cdn5.ryplay5.com（ruyi） | 连接被拒 | 200 | 200 |
     | ukzy.ukubf3.com（uku） | 000/403 | 403 | 403 |
     | sign.site.zshtys888.com（official-r，DB 判 ok） | 402 | 402 | 402 |
     结论：**UA 是最直接的差异**；`sign.site…` 这类“当时 ok、现在 402”的是令牌过期，重试必须重新解析。
  2. **取消/删除后记录会被启动对账“复活”**：`MediaDownloader.reconcile` 对上系统里还在的任务时
     无条件 `records[index].status = "running"`，不看记录是否已 cancelled / 已删除 / failed。
     `URLSessionTask.cancel()` 是异步的，取消后的下一次对账（页面加载、回到前台、切页各一次）
     会把它写回 running，而那条任务再也不会发终态回调 —— 于是两个并发名额被僵尸永久占住，
     后面的集全部停在「排队中」。孤儿后台任务（记录已删）以前也从不 `cancel()`。
  3. **没有集号的入队请求被静默丢掉**：`enqueue` 里 `if epKey.isEmpty { continue }`，
     网页已经先画了一行「排队中」（乐观行），原生既没有记录也没有失败事件 → 永远排队、实际没下。
  4. **取消用的是 `HLSDownloader.pause`**：分片任务和分片缓存都留着，重启后与本地队列对不上，成为僵尸。
- **修复（build 27，只动下载底层，不碰改名/播放/界面）**：
  - `MediaDownloader`：新增 `mediaUserAgent`（浏览器 UA + `ZhuijuAI/<版本> iOS` 令牌）与
    `mediaRequestHeaders(from:)`；整文件下载改成 `URLRequest`，带 `Referer` / `User-Agent` / `Accept`。
    网页加载完由 `WebViewController.captureMediaUserAgent` 把真实 `navigator.userAgent` 交给原生（兜底才是常量 UA）。
  - `HLSDownloader`：清单/分片/密钥统一用同一份浏览器 UA（只在网页给的是真浏览器 UA 时照用），
    同一个 id 换了清单地址时先丢旧分片缓存；重启对账时把“记录还在下、但没拿到后台回调”的 job 重新 `pump`。
  - `reconcile`：加防重入；**只接管 queued/running 且未删除的记录**，终态记录对应的任务与孤儿任务一律 `cancel()`；
    同时清掉旧版本遗留的 HLS 僵尸 job（`HLSDownloader.discardZombies`）。
  - `enqueue`：缺集号的请求落一条 `failed` 记录（原因：这一集缺少集号，没法下载），不再静默丢。
  - 取消/失败 → `HLSDownloader.discard`（连分片缓存一起清），暂停才 `pause`（保留已下分片继续续传）。
  - 网页：失败的那一格写「失败 · 点一下重试」，点格子会重新解析 `/api/play`（拿新地址）再入队。
- **测试名**（Node，`ios/Tests/downloadFailure.test.mjs`，10 条源码守卫）：整文件下载带上页面 Referer 和浏览器 UA，
  不再发裸请求、媒体请求头：有浏览器 UA 就用网页的，只有 App 令牌就退回兜底 UA、HLS 分片不用裸 App 令牌当 UA、
  启动对账：只接管队列里的任务，孤儿和终态任务一律 cancel、HLS 重启后：没拿到后台回调的 job 也要接着下，
  不能停成僵尸、取消/失败丢分片缓存，暂停保留、没有集号的入队请求要落一条失败记录，不能静默丢掉、
  暂停的一集不会被启动对账当僵尸清掉：缓存留着，调度停掉、同一 id 换清单：旧清单、密钥、分片回调按代次作废、
  失败的那一格写清「点一下重试」，点格子会重新解析片源再入队。
- **审核第一轮意见（已修，仍是 build 27 同一交付）**：
  1. `discardZombies` 原来只把 queued/running 当活任务，暂停中的 HLS job 被当僵尸，
     切页/回前台/重启一次对账就把已下好的分片删掉，续传变重下。现在 MediaDownloader 对账把 paused
     算活任务，`discardZombies(isLive:isPaused:)` 对暂停 job 只停分片调度、保留 job 与分片缓存；
     进程重启后 `paused` 内存态为空，也从记录把暂停态同步回来。
  2. 同一 id 换清单时旧回调会污染新任务：清单/密钥请求仍可能晚到，`planning` 被旧回调清掉后还能双开，
     密钥与分片回调只按 id 查找就写进新 job。现在每次 `begin`/`discard`/`fail`/合成完成都换代次，
     清单、密钥、分片下载和重试定时器全部带代次校验，旧回调既不能清解析标记，也不能写进度或缓存。
     新增两条源码守卫测试（暂停对账保留缓存、换清单代次作废旧回调）。Swift 行为仍需**真机**验证。
- **修复版本**：0.1.19（build 27）
- **验证边界**：Windows 上既没有 Swift 编译器也跑不了 iOS 模拟器；Swift 这几处只有源码守卫 + 审核目视，
  **编译门禁是 packaging-only 的 xcodebuild**，真正行为要等新包安装后**真机**验证（UA/Referer 是否过 CDN、
  取消后队列是否继续、重启后是否续下、失败格是否可重试）。3 部真实样本（谷雨 / 倾世锦鳞谷雨来 / 古玉劫后香）
  是数据库 + 源站探测证据，**不是**真机下载成功证据。

## REG-030 下载记录删不掉（build 27）【真机】

- **现象**：我的下载里某些历史条目，左滑点「删除」后提示删除失败，条目一直留着；重装或换包（build 号变化）后更容易出现。
  下载中 / 排队 / 失败的集在列表里根本没有删除入口，失败的集连行都不显示；失败的集还一直占着队列名额。
- **根因（代码可证，非猜测）**：
  - 记录里存的是**沙盒绝对路径** `/var/mobile/Containers/Data/Application/<UUID>/Documents/Downloads/x.mp4`
    （网页 `recordDownloaded` 直接存 `payload.path`，原生 `complete(id:)` 也直接存 `payload["path"]`）。
  - `MediaDownloader.removeDownloadedFile(at:)` 当时把这条绝对路径 `resolvingSymlinksInPath()` 后，
    与**当前** `Documents/Downloads` 做 `pathComponents` 前缀比较；App 换一次容器，旧记录里的 `<UUID>` 就不再等于当前容器，
    前缀必然不匹配，函数直接 `return false`（`refuse to delete file outside download directory`），
    网页把失败原样显示回来 —— 于是这一行永远删不掉。
  - 同一份绝对路径还喂给离线播放和「其他播放器打开」，换容器后同样失效（表现为「文件不在了」）。
  - 删除入口只挂在已下载片库行（`.ip-eprow`）上：`data-dl-task` 的下载中/排队行没有删除键，
    `queueTaskRows()` 也只收 `running/queued`，`failed` 行既不显示也无处清理。
- **修复（build 27）**：
  - 只持久化**相对路径** `Downloads/<文件名>`：网页 `relativeDownloadPath()`、原生 `MediaDownloader.relativePath(for:)`；
    `downloadsFolder` 只写一处。`loadRecords()` 读到旧绝对路径就就地迁移成相对路径（只改写法，不动文件）。
  - 新增唯一解析入口 `MediaDownloader.fileURL(forStoredPath:)`：先校验来路（只认裸文件名、`Downloads/<文件名>`、
    旧容器 `…/Documents/Downloads/<文件名>`），再取最后一段文件名拼到**当前** `Documents/Downloads`，
    仍做「必须是下载目录直接子项」的边界检查（`..`、`.`、空串、目录一律拒绝）。
    删除、App 内离线播放、外部播放器打开、删除后回填都走这一个入口。
    网页侧 `relativeDownloadPath()` 用同一套写法校验：`/tmp/x.mp4`、`../../outside.mp4`、`Downloads/子目录/x.mp4`
    这类越界路径一律归一成空串（记录仍可删，文件不动），不再凭文件名映射到下载目录里的同名文件。
  - `removeDownloadedFile(at:)` 不再拿旧绝对路径去比较；文件本来就不存在视为**清理成功**并清记录；
    真实权限/磁盘错误仍返回失败并把原因回给网页，不虚报释放空间。
  - 下载中 / 排队 / 失败三种行都能左滑删：网页 `deleteQueuedTask()` 写墓碑后发 `deleteDownload`（`path` 为空表示没有文件要删）；
    原生 `deleteEpisode` 先 `task.cancel()`、`HLSDownloader.discard(id:)`、清 `path`、写墓碑，再 `pump()` 释放并发名额；
    取消回调 / 旧快照 / 晚到 done 都被墓碑挡住，不会复活记录。
  - 删除正在 App 内播放的那一集：`WebViewController` 记住当前播放器和文件，先 `pause()` + 收起播放器，再删文件。
  - 已下载列表仍然只有左滑删除一个入口，没有新增其它删除按钮；队列行的删除键沿用同一套左滑露出。
- **改动文件**：`ios/ZhuijuAI/MediaDownloader.swift`、`ios/ZhuijuAI/WebViewController.swift`、
  `ios/ZhuijuAI/AppBootstrap.js`、`ios/Tests/bootstrap.test.mjs`、`ios/Tests/downloadQueue.test.mjs`、`ios/Tests/nativeSource.test.mjs`。
- **测试名（Node）**：a downloaded row saved with an old app-container path can still be deleted、a new download is stored as a relative path, never the absolute sandbox path、downloading, queued and failed rows can all be deleted and never come back、deleting a running row asks native for that task only and lets the queue move on、a stored path from an old app container still resolves inside the current downloads folder、download records only persist a relative path and rebuild the absolute one on use、deleting the episode that is playing offline stops the player before removing the file、deleting a running job cancels the task, drops its cache and frees the queue slot、a cancelled job callback never writes a deleted record back、a stored path outside the downloads folder is never mapped onto a same-named file、the native path resolver only accepts paths that really point into downloads。
- **审核第一轮意见（已修）**：只取文件名归一，会把任意来源的路径（包括越界路径）也落到下载目录里的同名文件，删除时可能误删。
  已加与原生一致的写法校验，并补两条测试（网页侧行为测试 + 原生源码测试）；旧测试里用 `/tmp/...` 伪路径当原生 done 回传的夹具
  改成真实沙盒 `…/Documents/Downloads/...` 形式（只改夹具数据，断言一条未改）。
- **本地验证**：套内存硬上限跑 `python C:\Users\kenzh\hark_tasks\memcap.py 2048 node --test Tests/*.test.mjs` → 删除线单独 **115/115 通过**；
  两条线合并后同一命令 **126/126 通过**（0 失败，未触发 memcap）。Windows 无 Xcode，Swift 未本地编译，
  编译只在 packaging-only 工作流里发生。
- **验收边界**：以下都要**真机**（Ken 装新包后）核对：旧记录（换过容器的绝对路径）能删、删完文件真的不在了、
  下载中/排队/失败左滑删后队列继续走、删正在播的那一集先停播、删除失败时条目留在列表里。
  本轮未做云端测试、未跑模拟器/XCUITest/UI smoke/截图门禁（HARK-NO-CLOUD-TEST）。
- **已知限制**：记录只存文件名，两条不同记录若文件名恰好相同会指向同一个文件（现网文件名带剧名+集号，未发现撞名）；
  这不是跨目录映射：非下载目录的路径已按上一条校验拒绝解析。

## REG-031 一条失败的测试断言把 node 进程吃到 40GB（夹具 DOM 展开）

- **现象**：跑 `Tests/downloadQueue.test.mjs` 的 `a failed episode never lets the show look complete...` 时，node 进程涨到 40GB，把电脑撑死，被 Hark 杀掉；`--max-old-space-size` 完全拦不住。
- **根因（已复现，按版本对过）**：触发版本是 `kanju-build27` 工作树里**未提交的草稿 AppBootstrap**（补丁 `Temp/kanju-build27-draft-queue.patch`，blob `556d9d2`，后被改成 `c0a99fc`，两者都复现），不是任何已提交版本（4f1b14f / 4712d53 / 2f3297b 全部通过）。草稿把 failed/paused 也渲染进 `iosMineQueue`，测试断言 `assert.equal(queueNode, null, ...)` 必然失败；Node 的 assert 用 `customInspect:false, depth:1000` 展开 actual，而夹具节点的 `children` / `parentNode` 都可枚举且互相引用，共享子树被反复展开，报错字符串指数膨胀：只有 3 行队列就 **569,919 字符**，规模再大就是几十 GB。进程死于 `Committing semi space failed` / `Fatal process out of memory: Worklist::Segment::Create`。不是 App 代码的死循环。
- **修复**：`Tests/fixture-dom.mjs` 新增夹具节点单行 inspect 摘要；`downloadQueue.test.mjs` / `bootstrap.test.mjs` 把每个夹具节点的 `children` / `parentNode` 改为不可枚举（读写行为不变），assert 展开时不再遍历整棵 DOM；新增一条回归钉住「报错必须是小段文本」。没有删测试、跳测试或放宽断言。
- **测试名**：`a fixture node prints as one short line so a failed assertion cannot dump the whole DOM`（Node，`Tests/downloadQueue.test.mjs`）。
- **修复版本**：0.1.19（build 27，本分支 2f3297b 之后）
- **验证**：全部套 `python C:/Users/kenzh/hark_tasks/memcap.py 2048`：本分支 113/113 通过；同一条失败断言在草稿代码上修复前 OOM、修复后 52ms 内以普通 AssertionError 失败，内存降到 512MB 也不会 OOM。触发版本 hash、复现命令和完整证据见 `ios/DOWNLOAD_TEST_MEMORY_20261120.md`。
- **验证边界**：这是 Node 夹具/测试基础设施问题，不涉及 Swift 编译或真机行为。

## REG-032 切到后台后 HLS 下载实际停住（build 27 报，build 28 修）【真机】

- **现象**（Ken 真机 build 26/27）：一部剧下载中，切到其他 App 看 10 多分钟，回来进度几乎没动。
- **复现步骤**：选一部 HLS 线路的剧（绝大多数线路都是 HLS）→ 点下载 → 立刻切到别的 App（或锁屏）→ 等 10 分钟 →
  回到 App 看「我的下载」那一行的进度；同样条件下锁屏 10 分钟再回来看。
- **根因（源码可证，两条，非猜测）**：
  1. **分片派发是进程内串行的**。`HLSDownloader.pump` 用 `maxSegmentConcurrency - active` 算「空位」，
     系统里任何时刻最多只有 4 条分片任务，下一片必须**等进程内收到完成回调**才发。
     App 被挂起后没有代码继续发任务，这 4 条传完队列就空了 —— 分片任务本身在后台会话里，
     但「发下一片」这一步绑在 App 进程上，这就是进度不动的原因。
     线上片源实测：单集 401~1378 个分片（`hongniu`/`jinying` 用 AES-128，其余多为 `METHOD=NONE`），
     一部剧要几百次「完成回调 → 发下一片」的接力，挂起期间不可能完成。
  2. **后台事件收尾回调没有归还**。`adoptBackgroundEvents` 只在 `systemTasks.isEmpty` 时才调用
     `handleEventsForBackgroundURLSession` 给的 completionHandler。一集有几百片时系统任务几乎从不空，
     回调就一直没交回系统；iOS 据此认为 App 还在处理事件，不再为这条会话唤醒/续跑，分片彻底停住。
  - **用户初步判断的核对结果**：`isDiscretionary` 两条后台会话早已是 `false`（疑虑 3 排除）；
     `foregroundSession` 只做清单/密钥，媒体分片走的是后台会话 `org.dpdns.zhuiju.ios.hls`（疑虑 2 与源码不符），
     **但「一片完成才发下一片」这条已确认，是主因**。
- **修复（build 28，采用方案二：全量计划一次入队）**：
  - `pump` 不再算空位：解析完清单后把**所有未完成分片一次性投递**进系统后台队列；
    并发改由 `URLSessionConfiguration.httpMaximumConnectionsPerHost = maxSegmentConcurrency`（4）限制，
    任务归系统所有，App 挂起/锁屏都由系统继续传，不再依赖进程内回调接力。
  - `adoptBackgroundEvents` 重写：认领系统任务 → 记「本进程已对账」→ 磁盘对账 → 再补发缺失分片。
    **认领与收尾分开**：这趟只负责接管和补发，收尾回调不在这儿归还。
    completionHandler 改为在 `urlSessionDidFinishEvents` 里归还（这一轮事件真的处理完才还）。
    **第二次送审后强化（审核 2026-11-21 第 2 轮）**：
    1. 回调改用 `pendingCompletions` 数组排队：上一轮还没还完系统又唤醒一次时，两张票都留下来逐张归还；
       旧版用单个变量，后一次唤醒会覆盖前一次，前一张永远不还，系统最后会终止 App。
    2. **整条删掉超时兜底**（`armFinishEventsDeadline` / `finishEventsTicket` / `adoptionQuiet` / `delegateDepth`，第 3 轮审核）。
       原因：分片代理和兜底定时器都在主队列上跑，定时器触发时同步的 `finish(key:…)` 已退出、`delegateDepth` 必为 0，
       它根本看不见「还在排队、还没送达」的回调；`adoptionQuiet` 首次对账后也一直为 true。
       「到点」永远证明不了「事件已送完」，这条机制不能加固，只能删。
       现在归还的唯一路径是 `urlSessionDidFinishEvents` —— 系统在那里保证本轮事件已全部送达。
    3. **轮次改用唤醒票，不用单个布尔值**（`roundActivity` 已删，第 3 轮审核）。旧版会被这种交错骗过：
       「上一轮超时归还 → 下一轮登记 completion → 上一轮迟到分片进 `finish` → 置 true →
       上一轮迟到的 `urlSessionDidFinishEvents` 取走下一轮全部 completion」。
       现在 `handleEventsForBackgroundURLSession` 每登记一张唤醒票 `wakeTickets += 1`，
       `urlSessionDidFinishEvents` 每次只销一张、只还最早登记的那一张；没有票就是迟到的尾巴，直接忽略；
       连续两次唤醒时两次收尾各还一张，后登记的那张不会被本轮还没送完的事件提前还掉。
       迟到分片回调的归属仍由原有代次/任务号校验拦下。
    `ensureAdoption()` 让首次发包前必先对账，避免进程重建后给同一片再发一条任务。
  - 新增 `reconcileDisk(id:)`：`seg-<序号>.part` 是整片下完才改名的，存在即视为已完成；
    进程死在落库前也不重下，整集齐了直接 `finalize`，不会停在「其实已经下完」的活儿上。
  - `startSegment` 增加 `inFlight` 兜底（同一片绝不发两条系统任务）；投递计数改走本类新增的
    `bumpAttempts`（内存立即加一、落盘按秒节流）。
    **修正**：送审版误用了 `update(id, force: false)`，而这个签名只存在于 `MediaDownloader`，
    `HLSDownloader` 自己的 `update` 只有 `(id, mutate)` —— 跨类用不了，会直接编译失败（审核 2026-11-21 第 1 条）。
  - 暂停/恢复/取消/删除语义不变：`pause` 仍保留已下分片、`cancel`/`discard` 仍清缓存并取消全部已投递任务，
    代次校验与墓碑语义沿用（晚到回调不会复活已删记录）。
  - mp4 直链原本就走后台会话，未改动。
- **改动文件**：`ios/ZhuijuAI/HLSDownloader.swift`、`ios/Tests/backgroundDownload.test.mjs`（新增）、
  `ios/project.yml`（build 27→28）、`.github/workflows/ios-ipa-only.yml`（产物 build 断言 28）、`ios/REGRESSIONS.md`。
- **测试名**（Node，`ios/Tests/backgroundDownload.test.mjs`，10 条）：分片全量入队：pump 把剩下的分片一次性交给系统队列，
  不再按空位在进程内派发、后台会话并发上限交给系统：整集分片一次入队，仍在 4 条连接内排队、
  后台事件收尾：认领与收尾分开，归还只由 `urlSessionDidFinishEvents` 触发、
  **连续两次后台唤醒不吞回调：攒成队列，逐张归还**、
  **迟到的收尾碰不到下一轮：按唤醒票数逐张归还，不用单个布尔值表示轮次**、
  **不设超时兜底：源码里没有任何「到点就还收尾回调」的路径**、
  分片投递计数走本类自己的节流写，不调用不存在的 `update(id:force:)`、重启对账：先认回系统里在跑的分片再发新任务，
  磁盘上已完成的分片不重下、暂停/删除照样停掉已经投递进系统队列的全部分片、mp4 直链仍然走真正的后台会话。
- **本地验证**：套内存硬上限 `python C:\Users\kenzh\hark_tasks\memcap.py 2048 node --test ios/Tests/*.test.mjs Tests/*.test.mjs`：
  首次送审版（`746527f`）6 条里 4 条红；第 1 轮审核打回后新增 1 条编译签名守卫，改完 **133/133**。
  第 2 轮审核打回后改契约、补 3 条（连续两次唤醒、轮次校验、兜底判定）：回退到 `00aeaac` 时 **4 条红**，
  改完后全仓 **136/136 通过**（0 失败）。
  第 3 轮审核打回后（超时兜底、单个布尔值轮次两条）：先把测试改成新契约，对 `f562b4d` 跑 **4 条红**
  （收尾契约、两次唤醒逐张还、唤醒票、无超时路径），改完后全仓 **139/139 通过**（0 失败，未触发 memcap）。
  旧测试未删、未跳；四处断言修改都是审核指出契约错之后改的（第 1 轮：只在 `urlSessionDidFinishEvents` 归还；
  第 2 轮：单张回调改队列；第 3 轮：超时兜底整条删除、轮次改唤醒票），改后断言比旧版更严，不是放宽。
- **修复版本**：0.1.19（build 28）
- **为什么没选方案一（AVAssetDownloadURLSession）**：
  1. 现有回归有 15+ 条源码守卫钉住分片引擎（pump/retry/finalize/decrypt），规则不许删测试或改断言；
  2. `.movpkg` 只能 AVFoundation 播，而 App 的离线播放入口、外部播放器打开、左滑删除、相对路径都按单文件设计，
     换方案要重做整条播放/删除/片库链路；
  3. 该 API 没有受支持的途径给每个分片请求注入本仓库必需的 Referer/UA（本仓库已有 CDN 403 实证），
     AES-128 线路的密钥获取也不受我们控制。
- **验证边界（真机待验收，未提前声称通过）**：Windows 上没有 Swift 编译器，Swift 只做了源码守卫 + 打包阶段编译；
  以下四项必须在 Ken 装 build 28 后真机核对：
  1. m3u8 剧下载中切到别的 App 10 分钟，回来进度明显前进或已完成；
  2. 锁屏 10 分钟，回来进度继续；
  3. 完成后断网，App 内离线播放正常（AES-128 线路也要能播）；
  4. 左滑删除能真删掉文件，队列继续走、记录不复活。
  已知平台边界：解密与合成必须在 App 进程里做，后台只保证「传输」；如果全部片段在后台传完，
  合成会在回到前台时进行。
  收尾回调按 iOS 的平台约定归还：`handleEventsForBackgroundURLSession` 登记、`urlSessionDidFinishEvents` 收尾，
  一一配对，**不再设任何超时兜底**（上一版的 14 秒硬上限已删除）。若系统始终不调 `urlSessionDidFinishEvents`，
  回调会一直挂着，最终由系统终止 App —— 这是 iOS 已定义的边界；App 内部没有办法更早、更安全地自证
  「事件已送完」，不做超出平台契约的承诺。

## REG-033 原生「我的下载」：断网也能按剧看全库、离线播放、长按分享单集（build 29）

- **需求（Ken）**：设置面板最上方要一个**原生**离线「我的下载」入口；飞行模式下不加载远端网页也能按剧看全库、
  离线播放，并把已完成的单个文件分享给其他 App；一级按剧分组（集数 + 占用）、二级按集；只左滑删除，
  一级删整剧、二级删单集；下载中的集置顶并显示进度。
- **改动文件**：
  - `ios/ZhuijuAI/DownloadLibraryViewController.swift`（新增）：一级按剧列表 + 二级集列表 + 长按分享 + 左滑删除 + 底部真实占用/剩余空间；
  - `ios/ZhuijuAI/WebViewController.swift`：新增 `myDownloads` 原生动作、`presentDownloadLibrary()`、断网页的离线入口按钮，
    并在转发下载事件的同时广播 `downloadLibraryDidChange`（`eventSink` 仍归网页独占，没有第二个静态回调）；
  - `ios/ZhuijuAI/AppBootstrap.js`：设置面板**最上方**新增「下载 → 我的下载」一行，点击关闭面板后交给原生；
  - `ios/project.yml`、`.github/workflows/ios-ipa-only.yml`：build 28→29 与出包断言同步。
- **数据源**：只有一份 —— `MediaDownloader.snapshotForPage()`。没有第二份持久化，也没改下载文件命名 / 目录 / 后台引擎。
  快照没有封面与总集数，所以界面用占位封面、集数只按真实已完成的集算；占用按磁盘枚举（记录里的 `size` 只是字段），
  剩余空间取系统 `volumeAvailableCapacityForImportantUsage`。
- **删除语义**：复用 `removeDownloadedFile(at:)`（安全路径解析、只删下载目录直接子项、目录与越界一律拒绝、
  文件本来不在算成功）与 `deleteEpisode(id:showId:epKey:)`（取消任务、丢 HLS 缓存、写墓碑、pump）。
  顺序是「停同文件播放 → 删文件成功 → 删记录」；文件删不掉时记录保留并弹提示。整剧删除按集循环，
  部分失败只保留失败的那几集并如实告知删掉了几集，不假装整剧原子删除。
- **分享语义**：只分享磁盘上这一个已完成文件（解析后必须落在 `Documents/Downloads` 直接子项、是普通文件、
  扩展名属于 mp4/m4v/mov/mkv/ts）；iPad 有 popover 锚点；缺文件 / 格式不支持 / 删除失败都用原生 alert 明确反馈。
  不复用旧的 `UIDocumentInteractionController`（那是旧「打开方式」入口），也不复用 `presentLocalFile`（它缺严格校验）。
- **验证（本条为功能交付，Ken 指定免新增/运行测试）**：
  - 本地 Node 源码守卫与夹具：`python C:\Users\kenzh\hark_tasks\memcap.py 2048 node --test ios/Tests/*.test.mjs Tests/*.test.mjs`
    → **139/139 通过**，未触发 memcap；旧测试未删、未跳、未改断言。
  - Swift 在 Windows 上编不了，编译由 packaging-only 工作流（`ios-ipa-only.yml`，Release、无签名）验证。
  - **真机待验收**（装 build 29 后核对）：①飞行模式下从报错页进「我的下载」能按剧看到全库；②点已完成集能离线播放；
    ③长按「分享本地文件」把这个文件分享到其他 App，iPad 位置正确；④一级左滑删整剧、二级左滑删单集都能真删掉文件，
    队列继续走、被删的集不复活；⑤底部占用与系统设置里的 App 占用基本一致。
- **审核第 1 轮返修（只读审核列出的 3 条）**：
  1. **删除竞态遗留孤儿文件**：删除不再用确认框打开时的旧快照路径，改为删除时按最新记录重取
     （新增 `MediaDownloader.currentStoredPath(id:showId:epKey:)`，一级整剧、二级单集都走它）。
     另外 `complete(id:payload:)` 对「已被墓碑作废的集」顺手删掉刚落盘的文件：用户删除的那几秒里刚好下完，
     不会再留下没人认领的文件。
  2. **「全库」被 400 条上限截断**：`persist` 改成「已完成且有落盘路径的记录全保留（极端兜底 2000 条，
     最旧的裁掉），其余记录仍只留最近 400 条」。片库不再因为条数裁剪丢已下载的剧集。
     遗留说明：本版之前已被旧逻辑裁掉的记录恢复不了分组（文件仍在磁盘、占用已计入底部），本版起新完成的都会留在片库。
  3. **部分 HLS 下载（.ts）无法 App 内播放**：App 内播放只认可 mp4/m4v/mov（`inAppPlayableExtensions`）；
     `.ts`/`.mkv` 点开时弹出说明并给「用其他应用打开」，二级长按的第一项也变成「用其他应用打开」，
     不再把用户丢进系统播放器的黑屏与 1.5 秒失败提示。
- **审核第 2 轮返修（1 条）**：
  4. **最新记录没路径、旧快照有路径时仍可能遗留孤儿文件**：删除改为「最新记录 + 界面快照」两份路径都算
     （`downloadLibraryDeletionPaths`，去空去重），逐份停播、逐份删除；只要有一份删不掉就返回失败、
     记录原样保留并提示。一级整剧、二级单集都走同一函数，`removeDownloadedFile(at: nil)` 不再被当成
     「没有文件、直接删记录」的捷径。

## REG-034 我的下载封面：飞行模式也显示同一部剧的海报（build 30）【真机】

- **现象（Ken）**：切到飞行模式打开「我的下载」，每一部剧都是一块灰砖占位；一级剧分组、二级各集都没有封面。
- **复现步骤**：
  1. 联网下载任意一部剧的任意两集，返回后进入设置 → 我的下载。
  2. 打开飞行模式（或直接断网），杀掉 App 重开，从报错页进「我的下载」。
  3. 观察：一级列表每行都是灰色占位砖；进二级看集列表，也没有这部剧的封面。
- **根因**（`ios/ZhuijuAI/MediaDownloader.swift` + `DownloadLibraryViewController.swift`）：
  1. 封面只存在记录 `meta["cover"]` 里，是一个**远端 http 地址**，从来没往本机落过盘；断网时一个字节都取不到。
  2. 原生快照（`snapshotForPage`）根本没带封面字段，片库注释里也写着「快照不带封面，所以用占位图」，
     界面上取不到任何图。
- **修复**：
  - `MediaDownloader` 新增封面存储：`Documents/DownloadCovers/cover-<稳定剧哈希>.img`，**不进** `Documents/Downloads`
    （下载目录里每个直接子项都是可播/可分享/可删的整集文件，封面混进去会被当成一集、也会把占用算歪）。
    文件名由 showId（没有就用剧名）算稳定哈希，同一部剧的每一集写同一个相对路径 `coverPath`。
  - 开始下载（`enqueue`）就把封面取回落盘；老记录在片库打开时 `backfillCovers` 按记录里带的封面地址补一次。
    成功一次即落盘并写回该剧全部记录；远端 404/410 记进「明确无图」名单只补一次；
    **断网 / 超时不算结论**，下次打开片库还会再试。
  - 快照新增 `coverPath`（本机相对路径，不是远端地址），一级、二级都只读这一张本地图。
  - 取不到封面时画**带剧名**的占位砖（最多两行剧名），不留白。
  - 删除：整剧删到一集不剩时才删这部剧的封面；还有别的集在用就保留。路径按 `DownloadCovers` 直接子项校验，
    越界/目录/符号链接解析后跑出目录的一律拒绝，不会误删别剧或用户其它文件。
  - 补图是异步的，所以落盘前再确认这部剧还有未删除的记录：删掉最后一集之后才回来的响应直接丢弃，
    不会把刚清掉的封面又写回来；写路径也只写活记录，墓碑不写指向已删文件的脏路径（审核第 3 条）。
  - 路径校验还要求目标是**普通文件**：`DownloadCovers` 里若出现目录或别名，读写删一律拒绝，
    避免 `removeItem` 顺着目录递归删掉子树（审核第 4 条）。
  - 二级列表的刷新签名带上 `coverPath`：补图完成的通知到达时签名会变，封面立刻从占位换成真图，
    不用退出重进（审核第 5 条）。
- **改动文件**：`ios/ZhuijuAI/MediaDownloader.swift`、`ios/ZhuijuAI/DownloadLibraryViewController.swift`、
  `ios/REGRESSIONS.md`。
- **修复版本**：0.1.19 build 30。
- **验证边界**：Swift 在 Windows 上编不了；本版按 Ken 最新规则**不跑云端 CI / 模拟器 / 截图**，
  只用 packaging-only 工作流（Release、无签名）验证能编译出包。
  **真机待验收**（装 build 30 后核对）：①联网下载后立刻断网，进「我的下载」一级每部剧都有海报；
  ②进二级，各集行左侧是同一部剧的封面小图；③老记录（之前下的、当时没封面）联网打开片库后自动补上，
  再断网重开仍在；④取不到封面的剧显示带剧名的灰砖而不是空白；⑤删整剧后重启 App，这部剧的封面目录里不再留残留文件，
  其它剧封面完好。

## REG-035 离线播放：全屏横屏、进度/倍速/上下集/选集（build 30）【真机】

- **现象（Ken）**：从「我的下载」点已下载的集，弹的是系统播放器（AVPlayerViewController）：没有选集/上一集/下一集，
  没有倍速和画面模式，退出全屏后方向不回来，也没有断点续播。
- **复现步骤**：
  1. 飞行模式 → 设置 → 我的下载 → 选一部已下载的剧 → 点某一集。
  2. 观察：系统播放器，只有系统自带控件；想切下一集只能退出来重新点。
- **根因**：离线播放入口 `presentLocalPlayback` 直接 `AVPlayerViewController`，没有任何 App 自己的控件层；
  全屏方向也没有接入 App 的全局方向掩码（`WebViewController.supportedOrientations`），所以退出全屏不会回竖屏。
- **修复**（新增 `ios/ZhuijuAI/OfflinePlayerViewController.swift`，由 `WebViewController` 承接）：
  - 一套完整控件：返回（全屏里先退出全屏）、剧名+集名、播放/暂停、时间、可拖动进度条、倍速（和在线播放同一份
    九档表 0.5–3×）、上一集/下一集、选集、画面模式（默认/拉伸/平铺）、全屏按钮；暂停时画面模式照样能切换。
    三档按 REG-015/017 的语义落映射：默认=等比留黑边（`.resizeAspect`）、拉伸=非等比铺满容器（`.resize`）、
    平铺=等比放大填满并裁边（`.resizeAspectFill`），循环顺序也是默认→拉伸→平铺（审核第 2 条）。
  - 选集 / 上一集 / 下一集只认「已完成 + 本地真的存在 + App 内能播（mp4/m4v/mov）」的集，播放单在片库
    二级处一次算好，下载中/失败/已删的集不会出现。
  - 方向只在一处判断：离线播放器在场时允许竖屏+横屏，**手机横拿自动进全屏**；全屏状态锁横屏；
    点「退出全屏」后主动要回竖屏并锁住，等设备真的回到竖屏才重新放开自动旋转（避免手还横着又立刻弹回全屏）。
    全屏时界面被锁在横屏、系统不会再报一次旋转，所以「拿着手机站直」靠设备姿态通知判断：
    全屏 + 设备回到竖持 → 主动退出全屏、请求竖屏几何，0.5 秒后把自动旋转放开（审核第 1 条）。
    片库、网页等其它页面仍然只竖屏。
  - 进度按稳定的 `showId|epKey` 存本机（`kj-ios-offline-progress`），每 5 秒、暂停、切集、退出各存一次；
    再次打开同一集从上次位置续播（剩不到 10 秒则从头开始）。
  - 不动在线播放、后台下载、左滑删除、第三方播放器打开：网页的 `playLocal` 入口保持原样；
    片库删除前仍先停播同一个文件（`stopLibraryPlayback` 现在同时管系统播放器和离线播放器）。
- **改动文件**：`ios/ZhuijuAI/OfflinePlayerViewController.swift`（新增）、`ios/ZhuijuAI/WebViewController.swift`、
  `ios/ZhuijuAI/DownloadLibraryViewController.swift`、`ios/project.yml`、`.github/workflows/ios-ipa-only.yml`。
- **修复版本**：0.1.19 build 30。
- **验证边界**：Swift 在 Windows 上编不了；本版按 Ken 最新规则**不跑云端 CI / 模拟器 / 截图**，
  只用 packaging-only 工作流（Release、无签名）验证能编译出包。
  **真机待验收**（装 build 30 后核对）：①点全屏进横屏铺满，退出全屏回竖屏；②系统未锁方向时手横拿自动横屏，
  转回竖屏退出全屏；③进度条可拖动、倍速生效、暂停后仍可切默认/拉伸/平铺；④上一集/下一集只走已下载的集，
  选集列表只列已下载的集；⑤退出再进同一集从上次位置续播；⑥在线播放、后台下载、左滑删除、第三方播放器打开都不变。

## REG-036 离线播放器：点按钮/返回退出全屏后仍锁竖屏，再横拿不再自动全屏（build 30 返修）

- **现象（审核开发二 · 第二轮）**：手机一直竖持 → 点全屏（进横屏）→ 点返回退出全屏 → 再把手机横过来，
  自动全屏失效，界面一直停在竖屏。
- **复现步骤**：
  1. 我的下载 → 点一集 → 竖持手机点右下「全屏」，界面转成横屏铺满。
  2. 点左上返回（或全屏按钮）退出全屏，界面回竖屏。
  3. 保持界面不动，把手机横过来：**不会自动进全屏**；只有先竖直再横拿才恢复。
- **根因**：主动退出全屏时外层把方向锁成竖屏（`WebViewController.offlineRotationLocked = true`），
  而补解锁只写在设备方向通知的「全屏 + 竖持」分支（旧 `OfflinePlayerViewController.swift:190`）。
  设备本来就竖持时，退出全屏不会再产生一次方向变更通知，锁就一直留着，横拿也进不了全屏。
- **修复**：
  - 解锁统一收口到 `setFullscreen`（`OfflinePlayerViewController.swift:734`）：`!on && explicit` 时调
    `scheduleRotationUnlock()`（`:752`）。按钮（`:697`）、返回键（`:631`）、姿态通知（`:184`）都经过这里，三条路都能解到。
  - 加代数守卫 `fullscreenGeneration`（`:107`，每次切换 `:737` 自增）：延时回调先核对自己那一代是否还是当前代
    （`:757`），这半秒里又进出过全屏就作废，不会把新一次退出上的锁提前解开。
  - 解锁前按 `isDevicePortrait`（`:200`）看当前姿态，姿态未知时退回界面几何判断；手还横着就不解锁，
    避免解完立刻被判成「横拿」又弹回全屏（`:759`）。
  - 姿态通知分支去掉原来那份单独的延时解锁，只负责「全屏 + 竖持 → 退出全屏」。
- **回归测试**：`ios/Tests/playerOrientation.test.mjs`（node，把控制器的判定顺序原样建模）
  - `旧版复现审核给的场景：竖持点全屏→返回退出→再横拿，进不去全屏`（旧逻辑红 → 新逻辑绿）
  - `新版同一个场景：退出后按当前姿态解锁，横拿能自动进全屏`
  - `新版：手还横着点退出时先不解锁，回到竖持才解`
  - `新版：上一次退出排的延时回调不会解开新一次退出的锁`
  - `新版：系统旋转引起的退出不算主动退出，不锁方向`
  - `新版：全屏时竖持手机 → 姿态通知退出全屏并随后解锁`
- **改动文件**：`ios/ZhuijuAI/OfflinePlayerViewController.swift`、`ios/REGRESSIONS.md`、`ios/Tests/playerOrientation.test.mjs`。
- **修复版本**：0.1.19 build 30。
- **验证边界**：Windows 上没有 Xcode/模拟器，Swift 侧只到「packaging-only 能编出包」；上面 node 用例是对控制器
  判定顺序的建模对照，不是真机/模拟器证据。**真机待验收**：①竖持点全屏→返回退出→横拿，应自动进全屏；
  ②手横着点退出应先回竖屏、不弹回全屏；③退出后连点两次全屏，第二次退出照样能横拿自动进屏。

## REG-037 封面路径解析顺着符号链接走：删 A 剧封面会删掉 B 剧封面、写 A 会覆盖 B（build 30 返修）

- **现象（审核开发二 · 第二轮）**：`DownloadCovers` 里若出现「A 的封面是一个指向 B 封面的符号链接」，
  `coverURL` 把文件名那一段也解析了链接，拿到的路径就是 B —— 删 A 实际删 B，写入 A 实际覆盖 B。
- **复现步骤**（真实文件系统即可复现，见回归用例）：
  1. `DownloadCovers/cover-b.img` 是普通文件；`DownloadCovers/cover-a.img` 是指向它的符号链接。
  2. 请求 A 的路径 → 旧实现返回 B 的路径。
  3. 用返回值删 A：B 的封面文件消失（A 的链接还在，成了悬空链接）。写入同理覆盖 B。
- **根因**：`MediaDownloader.coverURL(forStoredPath:)` 旧写法治 `resolvingSymlinksInPath()` 落在了整条路径上
  （`MediaDownloader.swift:497`），解析后「是不是封面目录直接子项」的层级检查照样通过，文件身份却已经被换掉。
- **修复**：
  - 只解析**目录**那一段（容器路径本身可能是 `/var → /private/var` 的链接），文件名那一段原样拼接、不解析（`:499`）。
    这样拿到的永远是「封面目录里名叫 X 的那个文件」，`removeItem` / `write` 不会再落到别的文件上。
  - `isRegularFileOrMissing`（`:519`）先认链接再判类型：用 `destinationOfSymbolicLink`（`:521`）认链接本体
    （悬空链接也算），命中即拒绝；再走「存在且是普通文件」。目录、别名、特殊类型一律拒绝。
  - 悬空链接因此也被挡住：旧实现把它当「路径没变、只是还没落盘」放行，写入会顺着链接在封面目录外建文件。
- **回归测试**：`ios/Tests/coverPathGuard.test.mjs`（node，真实临时目录 + 真符号链接，共 9 条，其中需要建链接的 5 条）
  - 跑法：在具备链接权限的环境里执行——本仓库用 WSL Ubuntu + Linux 版 node20，
    `node --test ios/Tests/` 时 151 条全过、0 fail、0 skipped（跑在 2GB cgroup 里）。
  - 系统不允许建链接时（Windows 普通权限、未开开发者模式 → EPERM）这 5 条**直接失败并说明原因**，
    不使用 `t.skip`：安全用例「没执行」不能当成「通过」。
  - `旧版缺陷：A 封面链接到 B 封面时，删 A 真的会删掉 B`
  - `新版：同样的链接被拒绝，删除与写入都碰不到 B 封面`
  - `悬空链接：旧版当「还没落盘」放行、写入会跑到目录外，新版拒绝`
  - 另有 `普通封面`、`首次落盘`、`目标是目录`、`写法边界`、`整剧删除流程`、`封面链接指向封面目录之外` 六条对照
- **改动文件**：`ios/ZhuijuAI/MediaDownloader.swift`、`ios/REGRESSIONS.md`、`ios/Tests/coverPathGuard.test.mjs`。
- **修复版本**：0.1.19 build 30。
- **验证边界**：同上，Swift 侧只到 packaging-only 能编出包；node 用例在真实文件系统上跑了 9 组对照（含旧实现确实误删 B 的演示）。
  **真机待验收**：①正常下载/补图后封面照常显示；②整剧删光后只删本剧封面，别的剧封面还在；③断网打开片库老记录照常补图。

## WEB-REG-001 Worker 出口撞 Cloudflare 子请求上限，官方默认线被换掉（Web/Worker，非 iOS）

- **现象**：`/api/play` 默认线路排序正确，但起播常回退别家；`tried` 里有 `resolve_failed`、
  `resolve_Too many subrequests by single Worker in…`、`probe_timeout`。
- **根因**（`worker/api/src/index.js`）：Cloudflare 免费版每次 Worker 调用最多 50 个子请求。
  旧实现把 20 多条线路全部送去 resolve-line + 媒体探测；并发 4、7 秒超时，跑到后段就在
  `getGuest` / `resolve-line` 处撞上限。撞限后统一报 `resolve_failed`，原站默认线路被判死，
  `selectPlayable` 于是换到别家线路。另有：上游 429 不重试、会话过期强制刷新被 5 分钟节流挡住。
- **修复**：
  - 有界重试：非默认线 2 次尝试，原站默认线 3 次；429/403/5xx 退避；会话过期强制刷新不受节流挡；
    撞到子请求上限立即停止重试。
  - 有界探测：原站默认线路排到最前，只探测前 8 条；其余条目保留为「未探测/状态未知」，不标 dead。
  - 兜底：429 或子请求上限时复用同一 show+集+provider+标签、7 天内验证过的直链。
  - 默认线路拿到真实地址但 Worker 侧媒体探测超时/网络失败时，作为 `verified:false`、
    `probeDegraded:true` 的候选交给浏览器（用户自己的网络仍可能可播），不再换成别家线路；
    `sources` 表不写入未验证线路。
- **复现测试**（`Tests/worker-egress.test.mjs`，Node，旧实现下先红）：
  - `a 429 from resolve-line is retried instead of losing the official line`（红：选到备用线）
  - `a resolved origin-default line survives a worker-side transport timeout as unverified`（红：选到备用线）
  - `a rate-limited resolve reuses the last verified media url for the same episode`（红：选到备用线）
  - `the subrequest limit reuses the last verified url instead of losing the official line`（红：选到备用线）
  - `a long line list never probes more lines than the worker subrequest budget allows`（红：20 条全去解析）
  - `a hard HTTP failure on the origin-default line still falls back to a verified line`（对照组，修复前后都绿）
- **结果**：旧实现 5 红 1 绿；修复后全套 `node --test Tests/*.test.mjs` 82 通过 / 0 失败 / 0 跳过。
  诊断实例 `kanju-api-diag-ken` 上线后抽查对照表前 14 部：10 部有响应的全部命中原站默认线路
  （其中 3 部为未验证候选），未再出现「换到别家线路」。

## WEB-REG-002 审核返修：限流被判死线、空标签缓存冒充语言版本、软失败清空已验证记录、固定探 8 条（Web/Worker，非 iOS）

- **现象**（审核开发二在 `dc462b2` 上复现的四条 P1）：
  1. 默认线持续 429 / 撞子请求上限且无缓存时被标 `dead` 并换成别家；HLS 已拿到播放地址、
     只是首片请求超时（`first_segment_*`）也算硬失败。
  2. 同 show+集+provider 下一条**空标签**旧直链，会被当成带标签默认线的缓存复用，语言无法保证。
  3. 默认线已有 `ok` + 指纹，新地址探测 `fetch_failed` 时失败分支把旧记录改成 `fetch_failed` 并清空指纹。
  4. 固定只探前 8 条：前 8 条全失败、第 9 条可播时接口直接 500。
- **根因**：上一版用「固定 8 条」代替真实子请求预算；软/硬失败共用一张判定表；
  缓存命中允许空标签通配；写失败的 `saveSource` 没排除软失败。
- **修复**（`Tests/worker-egress-review.test.mjs` 的复现用例先红后绿）：
  - 新增 `probe-budget.js`：按真实 fetch 计数，上限 44（Cloudflare 免费版 50 留余量）。
    `signedFetch`、HLS/MP4 探测都过这个计数；用完的线路是「未探测/状态未知」，绝不标 dead。
    取消固定 8 条，前 8 条失败时会继续探第 9 条及之后。
  - 限流/预算不足/首片不可达统一归为软失败：默认线不再被标 dead；回退别家时响应带
    `originDefaultStatus:'rate_limited'` 与 `probeDegraded:true`，说明不是线路本身死了。
  - `cachedSourceUrl` 必须标签完全一致，空标签旧记录不能再冒充粤语/普通话版本。
  - 软失败一律不写 `sources`，已验证直链和指纹不会被一次 `fetch_failed` 清掉。
  - `Tests/worker-egress.test.mjs` 的预算用例改为统计**所有** fetch，不再只数官方线解析请求。
- **复现测试**（`Tests/worker-egress-review.test.mjs`，Node）：
  - `a rate-limited origin default is unknown, not dead, and the fallback is flagged`
  - `an HLS default with an unreachable first segment stays an unverified candidate`
  - `an unlabelled cached source cannot stand in for a labelled origin default`
  - `a soft probe failure never overwrites a previously verified source`
  - `probing continues past eight failed lines when a later line is playable`
  - `the worker never spends more than the Cloudflare subrequest budget`
- **结果**：在 `dc462b2` 上新增 6 条中 5 红 1 绿（预算守卫绿）；修复后全套
  `node --test Tests/*.test.mjs` 88 通过 / 0 失败 / 0 跳过，`node --check` 全过。
- **验证边界**：Node 夹具 + 真实调用链，未做生产部署或浏览器实播。
  4 部综艺缺集（第 1 项）按用户要求未处理。

## WEB-REG-003 第三轮返修：多层 HLS 软失败、CORS 误判、预算与重定向计数（Web/Worker，非 iOS）

- **现象**（审核开发二在 `c26112a` 上复现的四条 P1）：
  1. 默认线 MP4 地址返回 429，或主清单→子清单→首片断网，仍被标 `dead`；备用线降级没有标记。
     反过来首片明确缺 CORS 时，又被当作未验证候选抢在可播备用线前。
  2. 默认线已有 `ok` + 指纹时，多层 HLS 软失败仍把旧记录改成 `no_playable_variant`、清空指纹。
  3. HLS 变体或初始化片段处预算耗尽，报成 `no_playable_variant` / `playlist_dependencies_unavailable`，最终标 `dead`。
  4. 媒体请求自动跟随重定向，一个重定向链只记一次子请求。
- **根因**：软失败分类用 `first_segment_` 一刀切且漏掉 429/5xx/多层 HLS；预算错误在 HLS 聚合和依赖 catch 里被改写；`fetch(redirect:'follow')` 让重定向链只扣一次预算。
- **修复**：
  - `source-selection.js`：`*_cors_blocked`、`first_segment_not_media/empty/decryption_failed` 明确为硬失败；
    `http_429|5xx`、首片传输失败、`playlist_dependencies_unavailable` 归为软失败。
  - `playback-probe.js`：主清单聚合子清单时保留首个软失败原因；依赖请求 catch 保留 `probe_budget_exceeded`，
    CORS 单独报硬失败；新增 `createCountedFetch`，手动跟随重定向，每一跳都扣预算，并记录最终 URL。
  - `index.js`：MP4 探测也走同一个计数 fetch，异常时保留 `probe_budget_exceeded`。
- **复现测试**（`Tests/worker-egress-review.test.mjs`，7 条均在 `c26112a` 上确认先红）：
  - `a rate-limited MP4 default stays unknown and the fallback is flagged`
  - `an HLS master-to-segment transport failure stays an unverified default`
  - `a first segment without browser CORS is a dead line, not an unverified candidate`
  - `an HLS transport failure never clears a verified cached source`
  - `an HLS variant stopped by the probe budget reports probe_budget_exceeded`
  - `an HLS init segment stopped by the probe budget reports probe_budget_exceeded`
  - `every redirect hop is charged to the probe budget`
- **结果**：修复后全套 `node --test Tests/*.test.mjs` **95 通过 / 0 失败 / 0 跳过**；
  `node --check`、`npm run build` 全过。Cloudflare 官方口径（Context7）确认免费版 50 个子请求、重定向每跳计数。
- **验证边界**：Node 夹具 + 真实调用链，未做生产部署或浏览器实播；4 部综艺缺集（第 1 项）继续按用户要求不处理。

## WEB-REG-004 第四轮返修：HLS 密钥明确 404、重试丢地址（Web/Worker，非 iOS）

- **现象**（审核开发二在 `2341950` 上复现的两条 P1）：
  1. HLS 密钥明确返回 404，仍被归为软失败，未验证的官方线抢占已验证备用线。
  2. 首次探测已拿到官方地址，重试因预算耗尽/限流没拿到地址时，空结果覆盖首次结果，官方线被当成「没地址」换成别家。
- **根因**：密钥/初始化片段 catch 把 `http_404` 折叠为 `playlist_dependencies_unavailable`（软失败）；`mergeOriginRetry` 无条件用重试结果替换首次结果。
- **修复**：
  - `playback-probe.js` 原样带出明确 HTTP 状态码为 `playlist_dependencies_http_<status>`；`source-selection.js` 把 4xx（除 429）列为硬失败。
  - `origin-default.js` 的 `mergeOriginRetry`：重试无地址且只是软失败/未知、首次有地址时保留首次；明确失败（会员/403）仍替换。
- **复现测试**（`Tests/worker-egress-review.test.mjs`，3 条均在 `2341950` 上先红）：
  - `an HLS key with a definite HTTP 404 is dead, not an unverified default`
  - `an origin-default retry with no address keeps the first resolved URL`
  - `mergeOriginRetry only replaces the first probe when the retry has an address or a definite failure`
- **结果**：修复后全套 `node --test Tests/*.test.mjs` **98 通过 / 0 失败 / 0 跳过**；`node --check`、`npm run build` 全过。
- **验证边界**：Node 夹具 + 真实调用链，未做生产部署或浏览器实播；4 部综艺缺集（第 1 项）继续按用户要求不处理。

## WEB-REG-005 第五轮返修：重试解析超时/断网丢地址（Web/Worker，非 iOS）

- **现象**（审核开发二在 `838d751` 上复现的唯一残留 P1）：HLS 密钥 404 已通过；但重试解析请求超时或断网时，异常被包装成未识别的 `resolve_<message>`，空结果覆盖首次结果，官方线被误标 `dead`、`originDefaultStatus:'unavailable'` 并切到备用线。
- **根因**：`mergeOriginRetry` 用「已知软失败白名单」判断能否保留首次地址，未识别的 `resolve_*`（`resolve_fetch failed`、`resolve_connect timeout…`、`resolve_probe_aborted`）不在白名单内；同一批错误在 `isSoftProbeFailure` 里也被判成硬失败。
- **修复**：
  - `origin-default.js` 的 `mergeOriginRetry` 改为「明确失败黑名单」：重试无地址时，只有会员/登录限制、解析接口明确 HTTP 4xx（429 除外）才替换首次结果，其余传输类失败一律保留首次已解析地址。
  - `source-selection.js` 的 `isSoftProbeFailure` 把非 HTTP 4xx 的 `resolve_*` 归为软失败，明确 HTTP 4xx 仍按硬失败。
- **复现测试**（`Tests/worker-egress-review.test.mjs`，2 条在 `838d751` 上先红）：
  - `an origin-default retry whose resolve request times out keeps the first resolved URL`（真实 `/api/play` 调用链）
  - `mergeOriginRetry only replaces the first probe when the retry has an address or a definite failure`（扩充三种未识别 `resolve_*` 与两种明确失败断言）
- **结果**：修复后全套 `node --test Tests/*.test.mjs` **99 通过 / 0 失败 / 0 跳过**；`node --check`、`npm run build` 全过。证据：`outputs/worker-egress-review-fix-round5-20261122.md`。
- **验证边界**：Node 夹具 + 真实调用链，未做生产部署或浏览器实播；4 部综艺缺集（第 1 项）继续按用户要求不处理。

## WEB-REG-006 热门默认放不了 + 起播慢（Web/Worker，非 iOS，fix/web-play-fast-20261214）

- **现象**（Hark 2026-12-14 实测）：热榜前 30 部只有 9 部拿到播放地址，18 部 503「error code: 1102」
  （Worker 超 CPU），3 部裸 500（《流浪地球》《沧元图》报跨请求 Promise 已结束）；
  《喜人奇妙夜 第3季》官方 D 线报 playback_token_insufficient，集列表停在 20261106～20 的旧集；
  《凡人修仙传》第1集缓存直链带签名已过期打开 402。前端每页打包 9.5MB 的 catalog.gen.js。
- **根因**：
  1. 访客共用一个固定 anon_id（meta），该上游访客词元额度耗光后所有官方线永远 402，force 刷新还是同一个 id；
  2. 无缓存 /api/play 先全量并行探测所有候选线（解析+m3u8 拉取+首片读取+SHA256 指纹）再返回，子请求与 CPU 爆表；
  3. 已验证直链快取按 checked_at 7 天一刀切，签名 URL 实际过期时间不看；
  4. 节流模块级保存进行中的 Promise 链（gate），跨请求 await 触发 Cloudflare 已结束请求错误；
  5. 集数表无新鲜度概念，同步停更就一直用旧集/token。
- **修复**：
  - 访客池（meta guest_pool_v1，不改表结构）：匿名共用、登录用户按 owner 各自绑一个上游访客；
    token 不足/等级要求时标记耗尽并用全新 anonymous_id 重试一次；额度误标的 provider_health member 读取时视为无效。
  - 先回答后校验：无手选线时只 probeOne 原站默认 ticket 线（保留限流缓存复用/指纹/未验证兜底语义），
    硬失败才试下一条，其余线由播放器 optionsPartial 补拉后再逐条 strict 解析；直链默认线维持全量并行语义。
  - 直链缓存按签名真实过期（x-expires/expires/verify/auth_key，提前 5 分钟作废），读不到最多 10 分钟；
    strict=1 回源时删除已判失效的缓存行。
  - 节流只保存槽位时间戳数值，不跨请求存 Promise；集数表超 6 小时在 waitUntil 后台刷新回写 D1，
    播放凭证失效时刷新并用新 token 重试一次；定时同步分 3 批每批 30 部。
  - 任何异常统一回 {error, retryable} JSON；前端 resolvePlay 对 retryable 自动重试一次（strict 除外）。
  - 前端首屏走 /api/list|home-feed|show，catalog.gen.js 改动态 import 兜底；hls.js 改 npm 包打包，不再走 jsdelivr。
- **复现测试**（`Tests/web-play-fast.test.mjs`，11 条，先于修复提交 7279c99 在 CI/本地确认红）：
  签名过期解析与缓存判定、访客额度耗尽重建、默认线快速路径、dup 默认线换线、过期签名不复用、
  集数过期后台刷新、错误 JSON、节流跨请求、集数新鲜度。
- **结果**：全套 `node --test Tests/*.test.mjs` **144 通过 / 0 失败**（其中 1 条老夹具时间因新规由 1 小时改为 5 分钟，
  断言未改）；`vite build` 全过，catalog 9,523,367B 改为懒加载独立 chunk，首页首屏 JS 约 77KB（未压缩构建口径），
  hls.js 995KB 为播放时懒加载 chunk。测试 Worker kanju-api-staging 最终版 d8013b79 实测：
  30 部热门第1集拿到地址 30/30、Range 全 200/206、1102=0、裸500=0、token_insufficient=0、官方线 27/30、
  中位 1032ms（多轮 0.58~1.03s）、最慢一部冷探 8.4s 略超 6s 目标；喜人集数刷到 36 集含目标集、官方D 可播（GET Range 206）。
- **验证边界**：Node 夹具全链路 + vite 构建 + staging 部署烟测；正式合 main 与生产部署待 Hark 验收、Ken 点头。

## WEB-REG-007 审核返修：冷启动最慢 8.4s 超 6s 上限（慢默认线被下一阶段重探叠加）

- **现象**：`fix/web-play-fast-20261214` 首轮送审被审核开发阻断——30 部热门中位 1032ms 达标，但最慢《挽救计划》8381ms 超「最慢 ≤6s」验收。
- **根因**：原站默认 ticket 线有界探测 4 秒超时后，代码又在「并行提前返回」块里把同一条线重探一遍（4s 界+前缀等待+上游慢延迟叠加）；分段计时（wrangler tail）另证 MP4 探测读满 8MB 约 3s、探测前串行 D1 读取约 1s。
- **修复**：快速路径共用 4.8s 总预算（从 playUrl 入口起算），已试过的线记入 attemptedFastLines 不再重探；默认线探测上限 3.4s；MP4 只读 1MB 头部（清晰度靠首样本 SPS/首页 moov）；探测前四项独立 D1 读取并行。超预算全失败回结构化 502 {retryable}，不再落全量重探。
- **复现测试**（`Tests/web-play-fast.test.mjs`「慢默认线只探一次且总耗时不叠加」，446d083 先红）：官方 ticket 解析慢 4.5s 时，老代码本地实测 8622ms 且官方解析 2 次；修复后 3127ms、解析 1 次。
- **结果**：全套 `node --test Tests/*.test.mjs` 145 通过 / 0 失败。staging（c19bdddd）多轮验收：拿到地址 29~30/30、Range 全 200/206（喜人官方D 的 HEAD 例外同 WEB-REG-006）、1102=0、裸500=0、token_insufficient=0、中位 0.94~1.93s、最慢 4.56~5.73s。
- **验证边界**：staging 同 D1 多轮实测；《挽救计划》英语线在 Worker 出口间歇全慢探，单次请求偶回 retryable 502（前端自动重试一次第二次吃后台落盘直链）。正式合 main 与生产部署待 Hark 验收、Ken 点头。

## WEB-REG-008 播放器控制栏图标难区分（网页全屏/全屏同形、弹幕徽标被窄屏藏掉、无状态标记）

- **现象**：Hark 对比原站 kanju17 完整播放页——`webfull` 与 `fullscreen` 两个图标都是「往外的四角」几乎一样；窄屏断点把 `.dm-icon i`（弹幕设置齿轮徽标）藏掉，两个弹幕按钮变成一模一样的「弹」；弹幕开关开启状态无任何标记；全部控制按钮无 title 悬停提示。
- **修复**：`webfull` 改为矩形框+角上箭头朝里，新增 `webfullExit`（框+箭头朝外）与 `exitfull`（向内收拢角）供进出切换；弹幕开关加右下角徽标（开=绿色✓、关=绿色⊘且整个图标变绿 #16e09d），aria-label/title 随状态切「关闭弹幕/打开弹幕」；弹幕设置保留齿轮徽标（窄屏缩小到 7px 不隐藏，容器 ≤280px 才藏整个设置按钮）；网页全屏/全屏进出后换退出图标与「退出网页全屏/退出全屏」提示；控制栏全部按钮 title 与 aria-label 一致并动态同步。按钮数量、位置、功能、快捷键与 App 端 player-ctrl.js 均未动。
- **复现测试**（`Tests/player-ctrl-icons.test.mjs`，03fedd3 先红）：图标形状互异、徽标与状态标签同步、窄屏不藏徽标、title 全覆盖共 6 条；修复后全套 `node --test Tests/*.test.mjs` 151 通过 / 0 失败。
- **验证**：本地 vite + 无头 Chrome（--mute-audio）实拍 1440/390 两态控制栏裁剪图，点弹幕开关徽标/提示同步、点弹幕设置仅开 #plDm 面板、网页全屏进出图标与提示互换均实测通过（`outputs/player-ctrl-icons/*-crop.png`）。原生全屏在无头 Chrome 被权限拒绝（Permissions check failed），走既有网页全屏回退，退出图标互换由测试断言覆盖、待真实浏览器手势验收。
- **状态**：未部署正式；审核通过后待 Hark 验收、Ken 点头再合 main 上生产。

## REG-038 未校验片源被 App 拦下：后端「先回答、后校验」后 iOS 播不了、批量下载整批失败（build 31）

- **现象**：后端改为冷启动先返回 `verified:false` 的默认线（正式 kanju-api 热门里约四成），App 却在两处只认 `verified === true`：在线播放校验不过直接提示「片源身份或集数校验失败，已停止播放」，批量下载逐集解析同样校验，没播过的集整批失败。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js`）：`validResult()`（约 67 行）与 `resolveEpisodeUrl()`（约 1567 行）都把 `verified !== true` 当成硬失败。未校验只是后端还没验完指纹，不代表串集；串集风险由 showId/idx/episodeNumber/kind/https/无用户名密码这些身份字段把关。
- **修复**：
  - 两处去掉 `verified === true` 要求，其余防串集检查全部保留（批量解析另补上 URL 用户名/密码拒绝，与在线播放一致）。
  - 批量下载遇到 `verified:false` 的片源时先探针：MP4 用 Range GET `bytes=0-0`，HLS 取清单看 `#EXTM3U`；明确 402/403/404（或清单取不到）才带 `strict=1` 重新请求该集一次并改用严格校验地址入队，只重试一次、不循环；探针不确定（网络/CORS 抛错、302 等其他状态）时按原地址入队交给原生下载判定，不替它判死。已校验片源不探针、不多打接口。
  - 在线播放的 502 retryable 自动重试与换线 strict 请求经复核无误判：站点两次请求 generation/集号不变、串行发出，App 的 `playbackController` 只中止被新请求取代的旧请求；新增用例钉住。
- **测试名**（Node 夹具，先于修复提交 308cb92 确认红）：`unverified tentative result with matching identity still plays`、`site 502 retryable auto-retry and strict line switch are not aborted as stale`（`ios/Tests/bootstrap.test.mjs`）；`an unverified tentative episode still queues for batch download when its link answers`、`an unverified episode whose link answers 403 is re-resolved once with strict=1`、`an unverified episode with mismatched showId is still skipped in batch download`（`ios/Tests/downloadQueue.test.mjs`）。老用例 `reject mismatched title, index, episode, credentials and HTTP` 保留其余五类拦截断言不变（本条行为变更只摘掉 verified 一类）。
- **结果**：`node --test ios/Tests/*.test.mjs` 共 156 条，151 过、5 条失败——失败全部是 `coverPathGuard.test.mjs` 的符号链接用例在 Windows 无权限（EPERM），在未修复的 main（9b0281c）上同样 5 条失败，与本次改动无关。
- **线上注入自测**（临时夹具提取现有 `fixture()`，把线上接口真实返回喂给同一份 AppBootstrap.js，未入库）：《多喜一家人》与《光阴之外》第 1 集返回 `verified:false`，注入后 `window.fetch` 均 200 起播；伪造 showId 不符的返回仍被拦。《多喜一家人》第 1–3 集全为 `verified:false`，三集逐一点击均成功入队（`downloadBatch` 3 条消息）。三集真实链接 curl Range GET 为 206/206/302（跟随后 206），探针不会误杀。
- **验证边界**：以上都是注入层/夹具层验证；WKWebView 模拟器与真机未跑（本任务不跑云端测试 CI），需 Ken 装 build31 包后在真机确认：冷启动未校验剧第 1 集能播、批量下载未播过的集能下完。原生全屏改道与离线播放器未动。
- **修复版本**：0.1.20（build 31）

## REG-039 热门剧批量下载：解析无并发上限 + 直链过期不换链（build32）

- **现象**：热门剧点下多集后长时间「排队中」，部分集最终失败；冷启动时大批 /api/play
  触发后端 CPU 超限（1102）与上游额度（402）。排队靠后的集拿到的是点下那刻的直链，
  轮到开下时已过期（403/410），直接失败；在线播放因每次拿新链不受影响。
- **根因**（`ios/ZhuijuAI/AppBootstrap.js` + `MediaDownloader.swift`）：
  1. `startBatch` 对所有选中集同时发 `/api/play` 且 `Promise.all` 等整批解析完才入队；
  2. 原生 `launch` 用入队时的 URL 开下，排队期间不判过期、失败后不重新解析；
     界面在入队前只显示乐观行「排队中」，解析阶段与排队阶段无法区分。
- **修复**：
  - 解析并发上限 3（`runResolvesLimited`），每集解析成功立刻单独入原生队列；
    乐观行状态改 `resolving`，界面词「解析中」与「排队中」分开。
  - `/api/play` 返回 402/429/500/502/503 或网络错误：退避重试最多 2 次（5s、15s），耗尽才标失败。
  - 开下前判过期：入队记 `resolvedAt`，launch 时距解析 >10 分钟或下载拿到 401/403/404/410
    （含 HLS 清单/分片透传的 HTTP 码），原生标失败并发出 `needsRefresh`；网页同线路
    （`line` 保留）走现有 `resolveEpisodeUrl` 严格校验重新解析一次，新 item 带
    `refreshAttempted=1` 防循环；后台收到的事件攒到回前台再做，丢失的由回前台补发兜底。
  - 同时下载 2 集不变；HLS 分片后台调度不变（REG-032）。
- **测试名**（Node 夹具，先于修复提交 e702f09 确认红）：
  `batch resolving is capped at three concurrent /api/play calls and each episode shows resolving`、
  `a 503 from /api/play is retried with backoff and then queues`、
  `retryable resolve failures stop after two retries instead of looping`、
  `a needsRefresh event re-resolves the episode once on the same line and marks the new item`、
  `a needsRefresh arriving while hidden waits for the foreground`（`ios/Tests/downloadQueue.test.mjs`）；
  XCTest 纯判定 `RemuxAndRefreshTests.testStaleLinksNeedAResolveButFreshOnesDoNot`、
  `testOnlyDefiniteExpiryStatusesTriggerARefresh`、`testHlsFailureReasonsKeepTheirHttpStatus`。
  既有断言仅两处适配：点格后立即状态允许「解析中」（行为变更）、两处源码字符串断言跟随
  `resolving` 守卫与 `result.kind` 重构同步，语义不变。
- **修复版本**：0.1.21（build32）
- **验证边界**：Node 夹具覆盖状态码/时序/去重/后台延迟；真实站点批量（前10部×10集）与
  前台/后台对照需登录态+真机，本机未做，清单见 `ios/DOWNLOAD_QUEUE_0121.md`。若限流后
  后端仍大面积 1102/402，主因在后端，只报告不越界改后端。

## REG-040 已下载影片 2.5/3 倍速偶尔卡顿：拼接文件未转封装（build32）

- **现象**：已下载影片 2.5/3 倍速播放偶尔卡顿（4K 更明显），1 倍速正常；MP4 直链下载的不卡。
- **根因**（`ios/ZhuijuAI/HLSDownloader.swift finalize`）：HLS 分片解密后只做字节拼接，
  TS 源落盘为裸 MPEG-TS（无索引、接缝 PTS 跳变，DISCONTINUITY 处更甚），
  fMP4 源落盘为 init+分片拼接，均非标准 MP4；高速播放需反复跨接缝对时。
- **修复**：
  - 新增 `HLSRemuxer.swift`：AVAssetReader→AVAssetWriter 直通拷贝转标准 MP4（不重新编码），
    `RemuxTimelineNormalizer` 把接缝时间戳接成连续（回跳/前跳都收敛到上一片结束处，
    音视频小间隔与 DTS-PTS 差保留）。不引第三方库（ffmpeg-kit 已停更），包体积不增。
  - finalize 先拼临时文件再转封装；失败/空间不足（剩余 < 文件+64MB）保留拼接文件当备用，
    记录 meta 标 `remux=fallback`，照常发完成；成功标 `remux=done`。进程被杀重启从分片重拼再转，幂等。
  - 旧下载迁移：回前台时逐个处理（正在播的跳过），标准 MP4 直接标 done，TS/fMP4 转成同名 .mp4
    并更新记录 path（进度按剧+集号存，不受影响）。
  - `OfflinePlayerViewController`：`audioTimePitchAlgorithm = .timeDomain`；
    Debug 下统计 droppedVideoFrames / stalls / waiting 次数与时长并以 `[OfflinePlayerStats]` 输出。
- **测试名**：XCTest `RemuxAndRefreshTests`（时间戳连续化 4 条、容器分类、空间门槛、
  迁移候选筛选、构建号）；Node 侧无真原生播放，本机未跑 XCTest（需 CI/真机）。
- **修复版本**：0.1.21（build32）
- **验证边界**：本机无法真机实测 5 分钟样本对比，见 `ios/HLS_REMUX_0121.md` 的取数方法与
  验收清单；若 MP4 直链样本在 3x 同样大量掉帧，按任务书停下报 Ken（根因另有）。转封装对
  无 AVAssetReader 可读轨道的畸形拼接文件会回退备用文件，不丢数据。
- **返工（审核开发不通过后，build32 同包号修订）**：初版音视频共用一个
  `RemuxTimestampNormalizer` 且按轨逐条读样本——某轨样本迟到/接缝跳变时会被另一轨的
  `lastEnd` 校正，压掉真实音画起始偏移（音轨晚开始 >2 秒会被当前跳阈值吞掉）。
  改为每轨独立归一化器、共用同一全局原点（`unifiedOrigin` 取各轨最小呈现时间的最小值，
  `scanTimeline` 按轨收集）：本轨首样相对原点的偏移原样保留，接缝回跳/前跳只在本轨
  `lastEnd` 内收敛；无种子旧行为不变，旧单轨断言不改。
  新增 XCTest `testALateAudioTrackKeepsItsStartOffsetFromVideo` /
  `testSeamJumpsAreCorrectedPerTrackNotAcrossTracks`。
  红测先行提交 `e17e439` 的 push run 49347368746 在 Node 基线一步失败
  （`coverPathGuard` 悬空链接 1 条，311 过 1 红，与本次无关、基线既有），未进 Swift 编译，
  故 XCTest 红绿以审核静态复核 + 出包编译为准，模拟器全量待该基线 Node 问题修复后补跑，
  不在此冒充已跑。

## REG-041 批量下载 HLS：分片文件在 finalize 时消失（长 showId 目录撞名 + 并发 finalize）（build33）

- **现象**（2026-12-15 09:34，iPhone 14 Plus，云初令 2160P HLS 连点第 1–10 集）：
  下完 7 集里 5 集在合成时失败「合成这一集失败：未能打开文件 seg-N.part，因为它不存在」
  （第2集 seg-1、第4集 seg-9、第5集 seg-14、第6集 seg-286、第7集 seg-0），只有第1、3集成功；
  底部「已使用 0.0 MB」但实际已下 1963.9 MB。
- **根因**（`ios/ZhuijuAI/HLSDownloader.swift segmentDirectory`）：
  真实剧集 showId 形如 `av_<100+ 字符>`（见 `src/catalog.gen.js`），网页生成的 job id
  `dl-<showId>-<集>-<时间>-<随机>` 的前 80 个字符对同一部剧每一集**完全相同**；
  旧 `segmentDirectory` 只取 `safe.prefix(80)`，10 集全部共用同一个 `Caches/hls/<前80字符>` 目录。
  两集并发下载写同一批 `seg-i.part` 互相覆盖；先合成完的一集 `finish()` 又删掉整个共享目录，
  另一集 finalize 读分片时就报不存在（先成功的 1、3 集与后面失败的交错正好对应这一时序）。
  次要竞态：`HLSRemuxer` 用静态 `sessionShift`，两集并发转封装会互相覆盖时间线位移；
  `resume` 在 finalize 期间把 phase 改回 segments；`begin` 在 finalize 期间会换代并删目录。
- **修复**：
  - 分片目录名改为「短前缀 + 完整 id 的 FNV-1a 64 位摘要」，同一部长 showId 各集目录唯一；
    目标文件名超长时同样带摘要，不再截断撞名。旧版遗留的共享目录不再复用（未完成任务重下）。
  - 所有删分片目录走统一入口 `removeSegmentDirectory(id:reason:)`，Release 也输出
    `[HLSDir] remove id=… reason=…`；finalize 开始/缺片/开始转封装/remux=done|fallback + elapsed
    都输出 `[HLSFinalize]` NSLog，先拿日志能证明谁在什么时候删/缺了哪片。
  - finalize 拼文件前用 `missingSegmentIndices` 逐片核对存在且非空；缺片不丢数据也不直接失败，
    只把缺的片标回未完成重下，下齐再合成。
  - `HLSLifecycle`：`resume` 在 finalizing 时直接返回、不再把 phase 改回 segments；
    `begin` 在 finalize 期间忽略同一 id 的重入（不换代、不删目录）；
    `discardZombies` 跳过 finalizing 的 job。
  - `HLSRemuxer` 去掉静态 `sessionShift`，改为每次 remux 的局部值；remux 回调固定主线程
    （并再兜一层），两集并发 finalize 不再互相改状态。
  - `migrateOldDownloads` 只处理 done 且 `!HLSDownloader.hasJob(id:)` 的记录，不碰正在下载/合成。
  - 「已使用」改由原生按 `Documents/Downloads` 普通文件大小求和（`MediaDownloader.downloadedBytesOnDisk`），
    通过 `window.__zhuijuStorage` 推给网页；不再用 WKWebView 恒为 0 的 `navigator.storage.estimate()`。
  - 网页详情页/播放页点某一集：先发 `playEpisode` 给原生；原生只认已完成、文件存在、App 内可播的集，
    打开 `OfflinePlayerViewController`（播放列表=这部剧所有已下载集，从该集开始）；
    否则回调 `window.__zhuijuPlayOnline` 走在线。续播进度与在线共用 `kj-progress`
    （进入时读在线位置，离线保存时写回 localStorage，登录时同步 `/api/user/progress`）。
  - `[OfflinePlayerStats]` 去掉 `#if DEBUG`：Release 也输出，每 30 秒一条 + 切倍速一条 + 退出一条。
- **测试名**（Node，`ios/Tests/hlsFinalizeGuard.test.mjs` 9 条 + `ios/Tests/downloadQueue.test.mjs` 2 条）：
  `长 showId 的每一集分片目录必须唯一（不能只取前 80 字符）`、
  `两集并发 finalize：各自的 finish 只能删自己的分片目录`、
  `finalize 中途来 needsRefresh / 重新入队：不重置阶段、不换代、不删分片目录`、
  `并发转封装不共用静态 sessionShift（两集同时 finalize 不互相改时间线）`、
  `finalize 始终输出 remux=done/fallback 与耗时（Release 也打日志）`、
  `旧下载迁移不碰正在下载/合成的任务`、
  `Release 包也输出离线播放统计（30 秒、切倍速、退出各一条）`、
  `「已使用」等于已下载文件大小之和（原生统计传给网页，不再用 navigator.storage.estimate）`、
  `网页点已下载集先问原生走离线；文件缺失/未下载回退在线；进度与在线共用`、
  `episode tap asks native first, sends online resume progress, and offline progress writes back to kj-progress`、
  `used space shown in the download pages comes from native downloaded bytes, not 0.0 MB estimate`。
  XCTest `DownloadRaceGuardTests`（长 id 目录唯一、一集 finish 不删另一集分片、finalize 缺片检测、
  needsRefresh 中途不能重置/换代、offlinePlaybackTarget 已下载离线/未下载在线/文件删了回退）。
- **两条旧断言改写说明**（`downloadFailure.test.mjs`、`hlsDownload.test.mjs`）：
  - `downloadFailure.test.mjs`：删除分片目录改走带日志/归属的统一入口 `removeSegmentDirectory`，
    僵尸清理筛选条件新增 `&& !finalizing.contains($0)`（不能清正在 finalize 的 job）；
    断言从旧的 `removeItem(at: segmentDirectory…)` / `filter { !isLive($0) }` 同步到新写法，
    保留的语义不变（死任务清缓存、暂停任务必须保留缓存、finalizing 不清理）。
  - `hlsDownload.test.mjs`：「合成完要清掉分片缓存」断言从 `removeItem(at: directoryOfSegments)`
    改为 `removeSegmentDirectory(id: id, reason:`，因为 finalize 不再直接按捕获目录删，
    必须经统一入口校验归属并留日志。其余旧断言未删未改。
- **修复版本**：0.1.21（build33）
- **验证边界**：Windows 本机可跑 Node 测试（新增 11 条全过；基线 `coverPathGuard` 5 条因
  Windows 无符号链接权限无法执行，不计通过）。XCTest 需 macOS 模拟器/真机，本机未跑；
  CI `ios-unsigned` 的 Node 步骤存在基线 `coverPathGuard` 悬空链接失败（与本次无关），
  未冒充 XCTest 已绿。真机 10 集连下与详情页点已下载集离线播放待 Ken 装 build33 验收。


> 合入 main（build36）时注明：上文 build32/build33 的 REG-039～REG-041 与 build36 的 REG-039/REG-040 为并行分支各自编号，内容互不覆盖，引用时以下方标题为准。

## REG-039 iOS build36：底部「我的」下载库与播放器 DLNA/AirPlay 投屏

- **范围**：build31/a54478c 上只改 iOS；底部「片单」在 iOS 重标为「我的」并打开原生下载库，原片单入口保留在「我的下载」页头；播放器弹幕入口替换为投屏并关闭弹幕。
- **新增测试**：`ios/Tests/MineCastTests.swift`（SSDP/XML、SOAP、局域网手动地址、本地 HTTP Range/token）及 `ios/Tests/mine-cast-contract.test.mjs`（片单入口保留、iOS 我的/投屏钩子、本地网络文案）。
- **实现**：DLNA 解析及 SOAP、SSDP 发现、手动 IP 端口探测、已用设备记忆、本地文件随机 token HTTP 服务与 Range 分块传输、DLNA 播放/暂停/Seek/Stop/音量/进度轮询；AirPlay 使用 AVPlayer + AVRoutePickerView；首次投屏前说明本地网络权限。版本设为 0.1.22/build36。
- **验证**：macOS CI run 49574197777 attempt 3：Node 回归 **310/310 通过**（TMPDIR 改用 runner.temp 后悬空链接用例通过；Node v22.23.5，runner macos15 20261207.0585.1）。XcodeGen 生成通过；模拟器 WKWebView 套件仍红，失败为基线旧用例（MediaDownloader 无差异）：`BackgroundTransferIntegrationTests` 两项（相对路径断言/集号守卫）、`DownloadBackgroundTests` 三项（集号守卫）、`DownloadQueueTests.testHlsPagesAndPlainHttpAreRejectedWithARealReason`（HLS 已支持，与旧断言不符）、`DownloadQueueUITests.testEpisodePageDownloadsOneEpisodeFromTheNewDownloadPage`、`FitModeTests` 三项（基线代码中无 `#ppFit`）。未删测试、未改断言。只打包 workflow run 49700531364 成功：IPA 4,705,799 字节，SHA-256 `ffdff5a3bcb25b5471a8044b2c772267429ef5426c39275fad3a0fec0c60296d`，包内 0.1.22/build36，已放到桌面 `iOS软件包\ApuYingshi-0.1.22-build36-unsigned.ipa`。
- **已知限制**：SSDP 组播需要 `com.apple.developer.networking.multicast` entitlement（已声明），无签名侧载包大概率没有苹果授权，实际发现可能失败；已实现手动 IP 单播探测（12211/49152/80/1400）兜底，真机未验证。在线片源仍直发来源 URL（无 Referer/HLS 安全代理）；AirPlay 路由切换与真机投屏（Macast/电视）未验证。不得把本记录当成完整验收。
- **验证边界**：未跑真机/电视/Macast；不合 main，待 Hark/Ken 实测。

## REG-040 DLNA IPv6 地址校验把公网/回环当局域网（审核返修，build36）

- **现象**：审核开发指出 `DLNAProtocol.isPrivateLANAddress` 对 IPv6 的判定是「含 `:` 且不以 `fe80` 开头即局域网」，公网 IPv6 与 IPv6 回环写法（如 `0:0:0:0:0:0:0:1`、`::ffff:127.0.0.1`）都会通过；局域网设备可用 SSDP `LOCATION` 诱使 App 请求外部地址，手动探测共用同一校验同样受影响。
- **根因**（`ios/ZhuijuAI/DLNAProtocol.swift`）：IPv6 没有做解析和范围允许名单，只做了前后缀排除。
- **修复**：完整解析 IPv6（含 `::` 展开、内嵌 IPv4 尾、zone 后缀剥离），仅放行 ULA `fc00::/7`、链路本地 `fe80::/10` 与 IPv4-mapped/compatible 形式下内嵌为私网/链路本地的地址；`::`、`::1`（任意写法）、组播、文档段和全球单播全部拒绝。IPv4 改为严格四段十进制校验（拒前导零八进制写法）。SSDP `LOCATION` 与手动 `manualDevice` 共用该校验。
- **复现测试**：`MineCastTests.testDlnaRejectsPublicLoopbackAndUnspecifiedIPv6AndAllowsOnlyLocalIPv6`（先红提交 `63c2de7`，后绿随本次修复）。
- **二轮返修（夹具转义）**：复审指出 `MineCastTests` 第 35/44/50/62 行 SSDP 夹具写成双反斜杠 `\\r\\n`，生成字面文本而非 CRLF，`parseSSDP` 解不出 `LOCATION`，ULA/链路本地正向断言必红。已全部改为真实 `\r\n`（断言未改、未删）；生产代码判定经复审确认无误，未动。顺带修正 `testDlnaSoapEscapesUriAndBuildsTransportActions` 的期望层级：DIDL 与 SOAP 两层转义后 body 中为 `&amp;lt;`（旧期望在基线 run 49702480296 起即红），现同时断言 metadata 单层转义，未删/未跳过任何用例。
- **验证边界**：CI 模拟器用例覆盖解析/拒绝/放行矩阵；真机电视/Macast/AirPlay 仍未验证，SSDP 组播限制不变。
## REG-044 网页播放页「下载」跳 App 下载页、且取 blob: 地址永远下不到文件

- **现象**：普通浏览器打开播放页点「下载」，不下载当前这一集，反而跳到 `/download/` 的 App 下载页；
  即使不跳，旧 `mediaUrl()` 取 `video.currentSrc`，HLS 播放时是 `blob:` 地址，拿它下载必然失败。
  控制栏「外放 → 下载本集」另一套逻辑只支持 MP4、m3u8 直接拒绝，还把整集读进内存拼 Blob。
- **复现步骤**：
  1. 普通浏览器（非 App）打开任意剧集播放页并播放一集。
  2. 点侧栏「下载」按钮。
  3. 观察：跳到 App 下载页，而不是把这一集文件存到本机；点控制栏「外放 → 下载本集」遇 HLS 只提示不能下载。
- **根因**（`src/pages/player.js`、`src/player-ctrl.js`）：
  1. 播放页 `key === 'dl'` 无 iOS 桥时直接 `window.location.href = u('/download/')`。
  2. `mediaUrl()` 优先返回 `video.currentSrc`，HLS 下是 `blob:`；真实源地址是 `/api/play` 返回、
     `hls.loadSource` 用的那个，页面没有保存它。
  3. 控制栏下载分支自成一套：拒绝 m3u8、整集进内存、文件名 `追剧AI_` 与播放页不一致。
- **修复**：
  - 下载逻辑抽成公共模块 `src/episode-download.js`：播放页按钮与控制栏「下载本集」共用；
    App 内（iOS `iosPlayer` 桥 / 安卓注入标记 `__zhuijuAndroidHost`、`__zhuijuAndroidNativeActions` 或 WebView UA 的 `wv`）
    一律交给原生，普通安卓 Chrome 不是 App、不被误判。安卓原生代码未动。
  - `currentSource` 保存当前集 `/api/play` 的真实 url/downloadToken/kind，`mediaUrl()` 只取它（不再取 `currentSrc`）；
    传给 iOS 桥的仍是这一真实地址。自动换线成功时同步更新。
  - MP4：经 kanju-api 新增 `/api/download` 签名转发（`worker/api/src/download-proxy.js`，
    HMAC+6 小时过期，只认刚签发地址，文件模式精确匹配、分片模式同源同目录），流式透传、带
    `Content-Disposition: attachment`、透传 Range，不缓冲整文件；前端边下边写（File System Access /
    Service Worker / Blob 三级 sink）。
  - HLS：master 选最高画质 → 分片 4~6 并发拉取 → AES-128 WebCrypto 解密 → mux.js 转封装 MP4，
    失败退回存 `.ts`；分片跨域被拒改走转发接口分片模式。SAMPLE-AES 等下不了的线路明确提示并自动试同集其他线路。
  - 交互：下载中按钮变百分比、再点取消、完成 toast「已下载 xx（xx MB）」；未登录弹登录（保持原规则）；
    文件名统一 `阿噗影视_片名_第N集.mp4` 并去掉非法字符。
- **测试名**（Node，`Tests/web-real-download.test.mjs` 16 条）：
  按钮不再跳转、mediaUrl 不用 blob:/传 iOS 桥仍是真实地址、安卓 App 分流不走网页下载不报错、
  iOS App 分流、host 识别（普通安卓 Chrome 为 browser）、文件名、master 选最高画质、AES 解密向量、
  SAMPLE-AES 判不支持、MP4 流式写盘、HLS 全链路转封装、转封装失败退回 .ts、加密线路自动换线、
  签名过期/篡改被拒且只认授权地址、控制栏不再拒绝 m3u8、转发接口流式+下载头+Range。
  XCTest：`InjectedUITests.testSiteDownloadButtonStaysOnTheNativePathInTheApp`
  （iPhone App 内点站点下载仍进原生下载页、URL 不变）。S20：以 host 识别单测覆盖
  （`__zhuijuAndroidHost` / WebView `wv` UA 判 android-app，普通安卓 Chrome 判 browser），
  安卓原生代码未动，真机 S20 点击仍需真机验收。
- **修复版本**：网页 fix/web-real-download（未发版，staging 验证后合 main）
- **验证边界**：Node 单测与转发接口集成测试在本机全过；真实片源（MP4/普通 HLS/AES HLS 各一集完整下载、
  mpv 打开核时长与声音、取消重下、内存上限）需在 staging 用桌面 Chrome 实测记录后才算验收，
  本机无站点登录态与真实选集时不冒充已实测。SAMPLE-AES/DRM 线路按设计提示换线、自动试其他线路。
  - 2026-12-16 staging 实测更新：MP4 线路《今天是太阳雨》第1集经 `/api/download` 转发完整下载
    970,104,587 字节，ffprobe：h264 1920x1080 + AAC，时长 2780.8s；Range 断点续传返回 206 与
    正确的 Content-Range/Content-Disposition。HLS 线路《云初令》第1集为 EXT-X-BYTERANGE 分片
    （545 片、共 1176MB）：首轮实测发现旧实现不处理 BYTERANGE（整文件拉取会错位）、且给 fetch 传
    `headers: null` 在真实 fetch 下报错，两处已修（BYTERANGE 按 Range 拉取、headers 缺省不传）并补单测；
    修复后 Range 拉取首片返回 206 且长度精确、TS 同步字节正确，部分文件（334MB）可解码
    （hevc+aac，701.8s，顺序正确），但本机代理下约 0.36MB/s，全集需约 55 分钟未下完，不冒充全集通过。
    mux.js 现行 4/5/6 版已无 TS→MP4 转封装器、hls.js 的转封装器不对外导出，故默认退回存 `.ts`
    并提示（已注入工厂时可转 MP4，单测覆盖）；`mux.js` 依赖已撤销。
  - 2026-12-16 审核开发二复审（不通过 7 项）逐条修复：①`showDirectoryPicker({mode:'readwrite'})`；
    ②所有 sink(FS/SW/Blob/目录) 实现 `abort()`，MP4/HLS 失败与取消路径统一释放写入器；
    ③转发分片白名单扩到 `key.bin`/`.key`/`.dat` 与 BYTERANGE 常用图片扩展(`a.png` 等)，仍限同源同目录+签名；
    ④HLS 解析 `EXT-X-MAP` 初始化段并先于分片写盘（fMP4 直拼 MP4、不走 TS 转封装），缺初始化段直接失败不报完成；
    ⑤BYTERANGE 拉取校验 206 + Content-Range + 精确长度，上游回 200 整文件判失败；
    ⑥过期重解析改走全页共享解析闸(≤2 在飞)且同集多分片同时过期只解析一次，不再逐分片直调；
    ⑦新增批量 2 集同一目录完整落盘集成单测(队列+目录 sink)，补齐 7 条复审回归测试(共 32 条下载相关)。
    本地全量 183/183 通过、vite build 通过；kanju-api-staging 已更新到 e5008722。
    边界不变：真实桌面 Chrome 批量 2–3 集完整落盘实测仍受本机代理速度(~0.36MB/s)与上游匿名额度 403 限制
    未完成，不冒充通过；MP4 整集与 HLS 部分文件实测结论见上一条。
  - 2026-12-16 复审2（不通过 3 项：4 续/6 续/7）修复：
    ④续 `EXT-X-MAP` 初始化段不再递增媒体序号（`sequence: null`）——此前 MAP 占一号导致
    后面所有分片的 AES 隐式 IV 整体错位一位、解出乱码还报成功；新增「MEDIA-SEQUENCE:100 +
    MAP + 无显式 IV 的 AES 分片」回归测试，断言序号 [null,100,101] 且解密明文一致。
    ⑥续 解析闸全页统一为同一把：队列初次解析、过期重解析、换线解析（nextSource）共用
    同一个 limiter（默认模块级共享闸 ≤2 在飞，队列经 `resolveLimiter` 参数传给每集下载，
    播放页 `runQueuedEpisode` 已转发）；此前初次解析与重解析各用一把闸，实测峰值 3。
    新增「队列 3 集初次+重解析叠加」回归测试复现峰值 3 → 修复后 ≤2。
    ⑦续 批量 2 集真实下载补测完成：用同一队列代码路径（`EpisodeDownloadQueue` 并发 2 +
    `downloadEpisode`，目录落盘换等价的 fs sink）经生产 `/api/play` 匿名解析《今天是太阳雨》
    第1、2集真实 MP4 直链完整下载，两集同时在下、133.4 秒下完 1978.6MB（平均 15.5MB/s），
    落盘字节与上报一致（970,104,587 / 1,104,592,948），ffprobe 双集均为 h264 1920x1080+aac、
    时长 2780.8s / 3161.6s 可正常解码；实测后已删本地大文件。边界：未在真实 Chrome 里走
    `showDirectoryPicker` UI 点选目录（前端 staging 部署入口不在本机），浏览器目录选择器
    本身仍未实测，不冒充；HLS 线路全集仍受分片 CDN 速度与上游 403 限制未下完（见上条）。
  - 2026-12-16 复审2 第 7 项补证（真实浏览器）：桌面 Chrome 158 在同一次运行里完成
    系统文件夹选择器点选 + Chrome「允许修改文件」授权 + 同一 `readwrite` 目录句柄下
    《今天是太阳雨》第 1、2 集并行完整落盘（970,104,587 / 1,104,592,948 字节，与 Node 路径
    实测逐字节一致；18:00:49Z–18:07:51Z），ffprobe 双集 h264 1920x1080+aac、2780.8s/3161.6s 可播。
    原始脚本、浏览器写入的清单（含全过程日志）、双集 ffprobe 输出、sha256 与完成截图全部入库：
    `evidence/web-real-download-batch-20261216/`（含复现说明；直链只记域名、令牌只记有无，无密钥原文）。
    代码路径与播放页共用 `pickDownloadDirectory`/`EpisodeDownloadQueue`/`downloadEpisode`/
    `createDirectorySinkFactory`，解析与转发走 kanju-api-staging；边界不变：未走线上播放页选集面板 UI
    （登录门），HLS 全集仍未下完（见上条），不冒充。落盘大文件暂留在本机
    `Downloads/apu-batch-evidence-20261216/` 供复核，审核确认后删。本地复测：下载相关 34/34；
    全量 Node 357 条中 352 过、5 条 `coverPathGuard` 符号链接用例在 Windows 无链接权限（EPERM）未执行，
    与本次无关，不计通过。
  - 2026-12-16 合并门禁补修（REG-037 基线红，非 REG-044 引入）：最新审核确认第 4/6/7 项
    全过、只剩 CI 红在既有 `coverPathGuard`「悬空链接」一条（run `49606319987`：356 过/1 红，
    `c0bc823` 的 run `49611808171` 仍 queued 未出结果）。根因是测试脚手架的平台别名问题：
    macOS `$TMPDIR` 为 `/var/...`（→`/private/var/...`），悬空链接的 `realpath` 抛错后兜底
    回退整条词法路径，与已解析的根目录不同源，被误判「在目录外」返回 `null`，旧版缺陷在
    macOS 上复现不出来（Linux/WSL 默认 TMPDIR 无别名时原样通过）。修法（断言不变）：沙盒根
    先 `realpathSync.native`（同 REG-043 分支 `b0a438b` 的既有修法），`resolveReal` 兜底改为
    只规范化已存在的父目录再拼文件名段。复现与验证：WSL Ubuntu + Linux Node，把 TMPDIR 指向
    一个符号链接别名目录，修前 8/9（正是 CI 的 `null` vs 期望对象）、修后别名与普通 TMPDIR
    均 9/9。产品代码 `MediaDownloader.coverURL` 未动。

## REG-045 网页下载经 Cloudflare 转发视频流量：改为浏览器直连片源、/api/download 下线 410（2026-12-16）

- **根因**：REG-044 的网页下载把 MP4 与 HLS 分片都经 kanju-api `/api/download` 转发（download grant 签名后 Worker 流式透传），视频大流量走 Cloudflare，违反 Ken「下载只走本地直连、不经 Cloudflare 中转」的规矩。
- **复现测试**：新增 `Tests/web-download-direct.test.mjs`（7 条）：MP4 只直连不请求 `/api/download`、MP4 跨域失败改浏览器原生下载、HLS 跨域失败报 `direct-download-unsupported` 明确提示、HLS 跨域后自动换下一条线路、Worker 端点回 410 且不触碰上游、grant/转发引用清零、批量上限 3 集/分片闸 8 的守卫。旧代码上 6 红 1 过（守卫条）。
- **修复版本**：fix/web-download-direct（自 73d7d84 开分支；先推测试等 CI 红，再推修复）。仅部署 staging，审核通过 + Ken 同意后才合 main 上正式。
- **修复要点**（随修复提交补记）：前端删除转发尝试与 downloadToken，MP4 拉不到（跨域 TypeError）时交给浏览器原生下载直链，HLS 拉不到时抛明确错误并由既有 nextSource 换线；Worker `/api/download` 回 410，`/api/play` 不再签发 download grant；App 内仍走原生桥不变。
  - 2026-12-16 修复提交：`src/episode-download.js` 删除 `buildDownloadProxyUrl` 与全部转发尝试（含分片 segment 模式），`fetchBytes` 只直连且把浏览器跨域 TypeError 归一为 `direct-download-unsupported`（文案「这条线路不支持网页下载，请换线路或用 App 下载」）；MP4 直连被跨域拒绝时先 abort 已建 sink 再走可注入的 `nativeDownload`（默认 a 标签打开直链）并回 `nativeDownload:true`；`downloadEpisode` 换线提示区分加密/跨域两类。`src/pages/player.js`、`src/player-ctrl.js` 删除 downloadToken 与 proxyBase 传参。`worker/api/src/index.js`：`/api/download` 改回 410 中文说明（不再触碰上游），`/api/play` 不再签发 grant。`worker/api/src/download-proxy.js` 模块保留未删（其单元测试按「不删测试」保留；端点与签发已下线）。既有 `Tests/web-real-download.test.mjs` 中唯一断言转发透传的用例按新规格替换为 410 断言（行为由本 REG 明确变更，非弱化）。
  - 验证：新增 7 条复现测试红→绿；下载相关 41/41；全量 Node（`--max-old-space-size=2048`）364 条中 359 过、5 红全为 `coverPathGuard` 符号链接用例在 Windows 的 EPERM（与 REG-044 同基线，CI macOS 跑）。批量规矩未动：队列同时最多 3 集、分片总并发闸默认 8、每集轮到才解析。
  - 2026-12-16 staging（仅 staging，未碰正式）：kanju-api-staging 版本 `82332744-f7c1-44ba-9d16-6f073696305b`（CN_RELAY_* 沿用已配）、zhuiju-web-staging 版本 `2a16911a-4c95-41ee-8f0f-5b7e02a1e994`（`https://zhuiju-web-staging.kenzhao123.workers.dev`，service binding → kanju-api-staging）；验 `/api/download` 回 410 中文、`/api/health` 200。两轮 CI：测试先行 `49710359226` bootstrap 红（预期复现）、修复 `49711337670` bootstrap success。
  - 2026-12-16 片源直连采样（staging `/api/play` 逐线路 strict 解析 + 本机带 Origin 头 Range 探测，只记域名与状态）：tv/movie/anime 热门各 2 部第 1 集共 36 条线路，23 条拿到直链且全部 HTTP 206、`access-control-allow-origin: *`（网页直连可拉）；13 条未拿到是解析/探测失败（专享U/专享4K-Y 多为 http_403、个别 probe_timeout、官方R http_404），非跨域问题。实际片源域名：`byteimg.com`（p3/p6/p9-volc-community-sign、heycan-sign）、`bytetos.com`（lf3/lf6-csp-sign）、`toutiaovod.com`（v6/v26）、`onewsvod.com`（v6-custom0001）、`ixigua.com`（v9-xg-web-s）、`bdxiguavod.com`（v26-qosd、v3-picotv）、`wikjdd.cn`（lf1，bytevod-cloudflare 海外线 HLS）。边界：跨域结论以响应头为准，真实 Chrome 下载与批量 3 集由 Hark 实测后才算验收。
  - 2026-12-16 审核开发二复核不通过（HEAD `a03b8ca`）后返工：①原生接管被误报完成——队列无条件 `done/100%`、播放页标「已下过」禁重下（实测写入 0 字节）；②跨域 `<a download target=_blank>` 异步自动点击未证明能触发下载。新增 `Tests/web-download-direct-handoff.test.mjs`（4 条，旧码全红）后修复：`downloadEpisode` 跨域分支回 `needsUserClick:true,directUrl` 且不再默认自动点击；新增只造不点的 `createNativeDownloadLink`；队列落新状态 `handed-off`（percent 0、存 nativeUrl、不进「已下过」去重名单、可再 enqueue/retry）；播放页下载列表给用户可点的「点击直链下载」入口（用户手势点击），控制栏同样挂可点直链且不再报「已下载」。既有直连测试断言不变全过。验证：下载相关 45/45；全量 Node（`ios/Tests/*.test.mjs Tests/*.test.mjs`，`--max-old-space-size=2048`）368 条 363 过、5 红仍为 Windows 符号链接 EPERM 基线。待重新送审，正式未动。返工提交：测试先行 `021aff5`（本地旧码 4/4 红）、修复 `023af3e`；前端 staging 已更新至版本 `1aac115b-f636-490d-abf7-a79a2b2982a6`（kanju-api-staging 未动，仍 `82332744`；验 health 200、download 410）。
  - 2026-12-16 staging Chrome 实测不通过后返工2（Hark 实测：单集没存盘却报完成、HLS 存 .ts、面板多「陪看」、换线不显线路）：新增 `Tests/web-download-direct-rework2.test.mjs`（8 条，旧码全红，含 `hevc-sample.ts` fixture）；修复：①面板「开始下载」点击当下先调 `showDirectoryPicker` 选目录（单集也选），拿到写权限再入队；删除 SW 流式兜底（`createServiceWorkerSink` 与 `public/download-sw.js` 一并去掉），`showSaveFilePicker` 失败明确抛错不再静默落兜底，队列与下载函数拒绝 0 字节结果（状态以真正写入为准）；②新增自带 TS→MP4 转封装 `src/ts-to-mp4.js`（PAT/PMT/PES 解析、H.264/HEVC Annex B→AVCC/HVCC、AAC ADTS→MP4A，输出 fMP4 流式写盘），默认对 HLS 分片转出 .mp4，不支持的编码第一分片就抛错退回 .ts——mux.js 实测不支持 HEVC（只出音频）故不采用；真实 4K-HEVC 分片（《疾风劲草》第2集官方C线首片 623,972B）转封装后 ffprobe 时长 8.01s 与源一致、全解码通过；③下载面板排除标签「陪看」（上游目录尾项 idx12，非集数；播放页选集网格不动）；④队列解析拿到线路后立刻记 `lineLabel`，下载列表各状态都显示实际线路。验证：新增 8/8、下载相关 53/53、全量 376 条 371 过（5 红仍为 Windows 符号链接 EPERM 基线）。Chrome 实测（staging `80d1ee33`，独立测试配置、测试号 `kenzhao_dltest2`）：第1集经 1080P-官方Z 直连 MP4 完整落盘 `阿噗影视_疾风劲草_第1集.mp4` 283,491,227B、ffprobe 42:09.20 与播放页一致；第2集经 official-v 直连 MP4 落盘 315,764,859B、41:58.60 一致（本次解析未走 HLS 线，HLS 转封装在 Chrome 内的落盘证据靠真实分片 Node 转封装 + 单测，边界如实）；面板无「陪看」、下载列表显示线路、全程无 `/api/download` 请求。正式未动、未合 main。
  - 2026-12-16 已上正式（Ken 明确批准跳过本轮审核直接上线）：合并 `fix/web-download-direct` 入 main（merge `d352a9c`，REGRESSIONS 两边追加条目已合并保留）；正式部署带 `--message` 记提交：kanju-api 版本 `b780e492-9793-40de-82d8-805f7efaf1d4`、zhuiju-web 版本 `2ceb1e34-f753-4417-8833-439a76e90402`。回滚点（上线前正式版）：前端 `670f53a3-8b27-4efa-9ffb-72ddeadf1e7a`、后端 `e70a23b0-322c-4e96-8613-2ac2dd1a7206`。上线后验证：正式 `/api/health` 200、`/api/download` 回 410 中文说明、密码门 200。审核开发二的复核已由 Ken 批准跳过（已通知），CI run `49726411501`（c73e086）推送时仍在跑，bootstrap 结果待其完成，不冒充全绿。
  - 2026-12-16 审核开发二复核不通过（HEAD `c73e086`）后返工3：①AAC esds 写坏——`u8v(0x80, 0x80, 0x80, len)` 因 `u8v` 只取首参把描述符长度字节全丢了，且 `mp4a` 声道写死 2、采样大小写 2；改 `mp4Descriptor(tag, payload)` 按实际 payload 长度写变长长度，声道数取 ADTS 实际值、采样大小 16。②H.264 SPS 无条件按高档 profile 读 chroma 段且不处理裁剪——Baseline 320x180 读出 16x16、High 读出 320x192；改按 profile 决定是否读高档段（非高档 chroma=1），并读 `mb_adaptive_frame_field_flag`/`direct_8x8`/裁剪四段按 `cropUnitX/Y`（SubWidthC/SubHeightC 与 `2-frame_mbs_only`）扣裁剪。③自动换线后仍标旧线路——`downloadEpisode` 换线时回调新增 `onSourceLabel`，队列立刻同步 `task.lineLabel` 并刷新，失败时 error 附 `sourceLabel`（最后试过的线）队列在 catch 里同步，播放页 `runQueuedEpisode` 透传回调。新增 `Tests/web-download-direct-rework3.test.mjs`（5 条）+ fixtures `avc-baseline-320x180-mono.ts`/`avc-high-320x180-stereo.ts`（ffmpeg 生成的 Baseline/High 320x180+AAC）：旧码本地 5/5 红（16x16、320x192、esds 长度对不上、换线失败仍旧线），修复后 5/5 绿，解析 MP4 盒直接断言 avc1/tkhd 尺寸、mp4a 声道/采样大小、ESDS 三层描述符长度与 AudioSpecificConfig 声道；ffprobe 独立复核输出：Baseline 单声道 320x180/AAC LC/1ch、High 双声道 320x180/AAC LC/2ch，均全解码通过，既有 HEVC/720 fixture 不回归。验证：新增 5/5、下载相关 58/58、全量 Node 381 条 376 过（5 红仍为 Windows `coverPathGuard` 符号链接 EPERM 基线）。提交：测试先行 `e296695`、修复 `2952277`。staging 前端已更新至版本 `93791ea0-08ba-418b-9207-d3e0af8afac4`（kanju-api-staging 未动；未登录验 health 401 密码门，未带测试号 cookie，不冒充登录态验证）。注意：正式站已在此前经 Ken 确认跳过审核上线（`2ceb1e34`，含本三处缺陷的容器元数据问题），本返工待审核通过后合 main 重新部署正式，不在本提交内动正式。
  - 2026-12-16 返工3已上正式（Ken 指令「把刚才修复好的也上线正式版」；审核开发二复审通过 HEAD `490e247`）：合 `fix/web-download-direct` 入 main（merge `56643c1`，REGRESSIONS 两边条目保留）；合并后下载测试 24/24（web-download-direct*）；只部署前端 zhuiju-web（后端 kanju-api 未动，仍 `b780e492`）：正式版本 `f6ab368c-1f28-450c-880e-01d95523658e`（deploy message 记 merge sha），回滚点为上线前正式版 `2ceb1e34-f753-4417-8833-439a76e90402`。验证：wrangler deployments list 显示 100% 为新版；正式根路径 200 密码门、未登录 /api/health 与 /api/download 回 401 unauthorized（密码门预期，未带 cookie 不冒充登录态验证）；新构建 assets/player-DVDWbTbE.js 含 onSourceLabel 与裁剪逻辑。CI：main run `49730091728`（56643c1）推送时 in_progress，分支 run `49728950867`（490e247）亦未结束，不冒充全绿；此前失败 run `49726411501` 为 iOS UI smoke 3 项、Node 通过。

## REG-042 iOS 离线投屏没有入口且搜索靠组播（build37，0.1.22/build37）

- **现象**（Ken 真机 build36-main）：已下载视频在离线播放器里没有投屏按钮，也没有搜索附近电视/电脑的列表；build36 的 DLNA 发现靠 SSDP 组播（239.255.255.250），侧载包拿不到 `com.apple.developer.networking.multicast` 授权，实际搜不到设备，只能手动输 IP。
- **复现测试**：先红提交 `fced6fc`（`OfflineCastTests` 引用尚不存在的 `unicastSearchRequest/subnetAddresses/OfflineCastSheetViewController/offlineCastButton`，Node 契约 4 条同红）。
- **修复**：
  - 发现主路改为单播：取 Wi-Fi IPv4 与掩码（`LANAddress`，优先 en0），`DLNAProtocol.subnetAddresses` 枚举同网段（/24 以下收窄到本机 /24、排除网络/广播/本机），BSD UDP 对每个 IP:1900 发两包 M-SEARCH（`MediaRenderer:1` 与 `ssdp:all`，`unicastSearchRequest` 的 HOST 写目的地址），3 秒收响应窗口，LOCATION 拉描述取 `friendlyName` 与 AVTransport 控制地址；全程 `[CastDiscovery]` NSLog（local/targets/sent/每条响应 LOCATION/设备名），真机 grep 这一行即证明单播是否收到响应。
  - Bonjour 补充：NWBrowser 浏览 `_airplay._tcp`/`_raop._tcp` 上报设备名，点选走系统 AirPlay；Info.plist 的 NSBonjourServices 补 `_raop._tcp`。列表顶部固定系统 `AVRoutePickerView`。
  - 离线播放器顶栏加投屏按钮（`offlineCastButton`，与全屏/模式同一套顶栏控件，竖屏与横屏全屏都有），点开 `OfflineCastSheetViewController`：边搜边显示设备、状态行中文提示、手动 IP 固定底部备用。
  - DLNA 投本地文件复用 build36 的 `CastHTTPServer`（随机 token 路径、Range、正确 MIME），`SetAVTransportURI` 发 `http://手机IP:端口/...`；投屏后手机端播控面板可播放/暂停、拖进度（Seek）、退出投屏（Stop+关服务并从投屏位置续播）；本地播放器静音续播保活并在进后台时起后台任务。AirPlay 走 `AVPlayer(fileURL)` + `AVPlayerViewController` 播本地文件，退出从 AirPlay 位置续播。
  - 权限：首次投屏前中文说明；搜索失败/为空/服务拉起超时均给中文提示并指向「设置 > 阿噗影视 > 本地网络」，不静默。在线投屏不改：`discover()` 已恢复 build36 的组播原样（WebViewController 在线与本地文件投屏两处调用不变），单播+Bonjour 只由离线 sheet 的新入口 `discoverOffline()` 触发。
- **测试名**：`OfflineCastTests`（单播包格式、/24 与 /30 子网枚举、非法掩码、宽掩码收窄、列表边搜边显示与底部手动 IP、离线播放器投屏按钮）；Node `offline-cast-contract.test.mjs` 4 条。未删测试、未改断言。
- **修复版本**：0.1.22（build37）
- **验证边界**：本机 Windows 无法跑 XCTest / 真机单播证明；单播对 Macast 的实际响应、Macast 拉本地文件的画面与拖进度，须 Ken 装 build37 后真机验收（日志认 `[CastDiscovery]`/`[OfflineCast]`）。CI 模拟器结果以 run 为准，不冒充全绿（基线红项见 REG-039）。

## REG-046 iOS 离线 DLNA 投屏锁屏后断流（build38，0.1.22/build38）

- **现象**（Ken 真机 build37）：DLNA 投到电脑 Macast，手动锁屏后播到一半断了（断流分钟数 Ken 未填，按"锁屏后一段时间内"处理）。
- **根因**（`ios/ZhuijuAI/OfflinePlayerViewController.swift` build37）：进后台只靠 `beginBackgroundTask`（系统只给约 30 秒）+ 本地播放器挂在 `playerLayer` 上静音续播；视频图层会让播放器进后台被暂停，没有活跃音频时 App 很快被挂起，`CastHTTPServer` 不再响应电视的 Range 请求。另：`viewDidDisappear` 无条件 `stopCastingServices()`，离开播放器页就掐投屏。
- **复现测试**：先红提交 `a7f6b66`（`CastKeepAliveTests` 引用尚不存在的 `transportState`/`CastKeepAliveAudio`/`servedRequestCount`/`beginCastKeepAlive`，Node 契约 6 条同红）。
- **修复**：
  - 连接成功（`onConnected`）即 `beginCastKeepAlive()`：`isIdleTimerDisabled = true`；本地播放器与图层断开（`playerLayer.player = nil`）继续静音走进度保住同步/续播点；一段自生成的无声 WAV（`CastKeepAliveAudio`，本地视频没音轨也有音频占会话）循环播放 + `UIBackgroundModes audio`（build37 已有）保活；每 60 秒打一条 `[OfflineCast] keepalive heartbeat` 日志（port/served/前后台/rate），`CastHTTPServer` 每笔服务请求打 `[CastHTTPServer]` 行并计数（`servedRequestCount`），真机 grep 即可证明锁屏数分钟后服务器仍响应 Range。
  - 停止投屏（用户点停、切集）统一走 `stopCastingServices` → `endCastKeepAlive()`：恢复自动锁屏、播放器挂回图层、停保活音频与心跳定时器（验收项：停投屏后屏幕恢复自动锁屏）。
  - `viewDidDisappear` 在保活进行中不掐投屏：静态数组留住播放器页直到收尾，不停服务、不暂停本地播放器、不还音频会话。
  - 电视端停播收尾：`DLNACastController` 轮询 `GetTransportInfo`，连满 3 轮（约 6 秒）`STOPPED` 才经 `onRemoteStopped` 关会话（防点播过渡态误判）。**审核返工**：该检测原本对共用控制器的在线投屏会话也生效（可能自停），已限定为离线专用开关 `monitorsRemoteStop`（默认 false，仅 `OfflinePlayerViewController.startOfflineDLNA` 传 true，在线 `WebViewController` 零改动且不传）；新增 Node 契约断言与 `CastKeepAliveTests.testRemoteStopMonitoringDefaultsOffSoOnlineCastIsUnaffected` 钉住。
  - Item 4 核查结论：服务器无空闲超时（NWListener/NWConnection 默认无、每笔响应 `Connection: close`），暂停多久电视再发新 Range 请求都能服务；拖进度是新的 Range 请求，`parseRange` 任意起点stateless。风险只在 App 被挂起，已由保活解决。
- **测试名**：`CastKeepAliveTests`（状态解析、静音 WAV 头、Range 计数、保活开关与图层断开/恢复、离开页面不掐保活）；Node `cast-keepalive-contract.test.mjs` 6 条。未删测试、未改断言。
- **修复版本**：0.1.22（build38）
- **验证边界**：本机 Windows 无法跑 XCTest / 真机锁屏证明；锁屏连播 20 分钟、暂停 5 分钟再播、拖进度、停投屏恢复自动锁屏须 Ken 装 build38 真机验收（日志认 `[OfflineCast] keepalive` 与 `[CastHTTPServer] served=`）。

## REG-047 苹果CMS v10 / TVBox 兼容接口（feat/maccms-api，staging 2026-12-19）

- **需求**：新增 `/tv/<TVBOX_KEY>/api.php/provide/vod`（ac=list、ac=detail/videolist、/play 302）、`/tv/<TVBOX_KEY>/tvbox.json`；zhuiju-web 对 `/tv/` 常量时间校验密钥后经 service binding 转发给 kanju-api；list/detail 只读 D1，不调上游/中转，只有 /play 才调用现有 `playUrl()`。现有 `/api/*`、android/ios 未动。
- **实现**：`worker/api/src/maccms.js`（路径解析、分类/列表/详情格式、线路排序、原始 lineKey URL 编码）；`worker/api/src/index.js`（`/tv/` 路由，过期集数后台刷新，播放 302）；`cloud/web/src/index.js`（`/tv/` 密钥门与固定错误转发）；两份 `wrangler.toml` 显式关闭 observability。
- **审核返工**（审核开发二 `ad8e086` 不通过 → `27df53d` 复审通过）：指定 lineKey 严格匹配不回落（仅 default 允许自动选线）；`/tv/` 转发异常固定返回 `{error:"upstream_unreachable"}` 不回显密钥/URL；缺密钥仍返回空 list/空 sites/403；lineKey 保留原始标签并 URL 编码、展示名单独清洗。
- **staging 实测修复**：FongMi 影视 5.9.6 配 staging `tvbox.json`（密钥 ***）后发现 `site.type=1` 的分类请求是 `ac=detail&t=1&pg=1`（不带 ids），原实现按 ids-only 详情返回空列表。`d464d89` 改为 `ac=detail|videolist` 不带 ids 时走分页列表；新增回归测试先红后绿（`Tests/maccms-api.test.mjs` 15/15，全量 `Tests/*.test.mjs` 224/224 通过）。本地单测断言 list/detail 上游与中转调用次数为 0。
- **staging 验证**：kanju-api-staging 版本 `7b60485a-0e8d-480b-8cde-35a9fd2ccd23`（`d464d89`），zhuiju-web-staging 版本 `af22e873-e94e-49f1-8de3-9dd263274808`。FongMi：首页/分类有海报，搜索「疾风劲草」返回 2 条、可进详情；线路切换（默认/1080P-官方S/1080P-官方Z/4K海外-官方C/高清-官方B）与各线路选集过滤正常；m3u8（4K海外-官方C 第1集，首帧约 3.3s）与 mp4（1080P-官方Z 第2集）均播通。2.5×/3.0× 各 5 分钟（720p HLS《爱情公寓 第4季》360资源）：播放器显示对应倍速、无报错，但模拟器软件解码/代理网络下实际进度约 1.95×/1.81× 且有瞬时缓冲，未达到标称 2.5×/3.0× 的「不卡」验收，属测试环境性能限制；需 Ken 决定接受或另找更低码率源复测。
- **验证边界**：仅部署 staging，正式未动；真实 TVBox/手机、正式上线待 Ken 同意且开发二 TV 测试结束后进行。
- **TV 0.1.5/code6 服务端复核（2026-12-19）**：正式 Worker 版本未变（`kanju-api` `4ecaa810-6739-430b-b275-e300eda6166f`、`zhuiju-web` `b5c54104-31da-455f-9087-af1cf776ac7b`），`CN_RELAY_URL`/`CN_RELAY_KEY` secret 名称仍在，代码含 `5929cae`/`52b0ad9` relay 预算修复。`/tv/` 逐线路探测 8 条：4 条 302、4 条 502（`play unavailable`，4–10s）；通过站点 cookie 调 `/api/play` 对失败线路返回 `所选线路在本集不可用`（`retryable:true`），默认线路 302 正常，属线路级可用性/超时而非本次鉴权部署或中转丢失，未回滚。TV 客户端 0.1.5/code6 修复见 `android/REGRESSIONS.md`；模拟器未在 Pinky adb 列出，验收待续。

- **TVBOX_KEY 换短密钥（2026-12-19）**：正式 `kanju-api`、`zhuiju-web` 的 `TVBOX_KEY` 已换为 8 位短密钥（仓库/提交/日志/报告不写明文），桌面密钥文件已更新；回滚 Worker 版本 `kanju-api` `4ecaa810-6739-430b-b275-e300eda6166f`、`zhuiju-web` `b5c54104-31da-455f-9087-af1cf776ac7b`。生产验证：新密钥片单 200（5750 部/60 条）、`tvbox.json` 200；旧密钥 401；网站首页 200，手机 `/api/*` 仍为登录门 401（非 5xx）。TV 客户端 0.1.6/code7 内置密钥与普通启动入口见 `android/REGRESSIONS.md`，未合 main。
## REG-048 单元测试宿主 WebView 的 downloadSync 抢走后台下载终态事件（main CI 51552622708，build39）

- **现象**：合并提交 `ab50dc6` 的完整 CI run `51552622708`：模拟器 `BackgroundTransferIntegrationTests.testBackgroundSessionTransfersTheControlledFileAndRecordsItConsistently` 在 `BackgroundTransferIntegrationTests.swift:132` 失败（`eventsForPage()` 为空 0 != 1；下载、落盘、重连对账均通过）。同一提交的分支 CI `51547345557` 全绿，属竞态。
- **根因**：单元测试以真 App 为宿主，宿主启动后 `WebViewController.loadHome()` 加载线上站点，注入的 `AppBootstrap.js` 在页面加载后 800ms 发 `downloadSync` → `WebViewController.flushDownloadEvents()` 调 `restore` + `eventsForPage()`；`MediaDownloader` 的 `delivered` 标记是全局静态的，宿主这次同步把测试等着读取的 done 终态先消费掉了。
- **修复**（`ios/ZhuijuAI/WebViewController.swift`）：新增 `Site.isHostedUnitTest`（DEBUG 下检测当前进程已加载 `.xctest` 包且未设置 `KJ_TEST_HOME_URL`；UI 测试的 App 进程和正式包都为 false）。命中时 `flushDownloadEvents()` 直接返回不再消费事件、`appDidBecomeActive` 不碰下载状态、`loadHome()` 只加载空白 HTML 不联网。
- **测试名**：`DownloadSessionTests.testHostedUnitTestHostWebViewCannotConsumePageTerminalEvents`（建起宿主 WebViewController 并调用 `flushDownloadEvents()` 后，终态事件仍能由测试读到一次，且读取后才标记已交付）。未删测试、未改断言。
- **修复版本**：0.1.22（build39，随下一次打包）
- **验证**：完整 CI run `51557789672`（分支 `fix/ios-bg-test-isolation` 代码提交 `76d4b00`，macOS-15）：WKWebView 模拟器 XCTest **110/110** 通过（含新增用例 `testHostedUnitTestHostWebViewCannotConsumePageTerminalEvents`）、UI smoke 5/5、Release/IPA/截图导出全部成功。上一提交 `a3b7e80`（run `51555008506`）仅因测试访问到 `Site` 的私有成员编译失败，已把判定改为 `WebViewController.isHostedUnitTest`。

## WEB-SEC-001 匿名 /api/progress 越权读写（安全扫描中危）

- **现象**：未登录请求 `/api/progress?device=xxx` 可按 `device` 字符串读取他人播放进度；
  `POST /api/progress` 可不带登录覆盖任意 `device` 进度，缺省还写入共用的 `"web"`，可无限写 D1。
- **客户端审计**：检查 kanju-clone 当前客户端 `src/`、`ios/`、`android/`（含 TV）及
  `fix/android-download-b33` 分支，所有进度调用走 `/api/user/progress` 或 `/api/user/progress/bulk`，
  未发现客户端调用匿名 `/api/progress`；`src/runtime.js` 的 `device: 'web'` 属弹幕请求。
- **修复**：`worker/api/src/index.js` 匿名 `/api/progress`（GET/POST/PUT）统一返回
  `401 {"error":"请先登录"}`，删除基于请求 `device` 的读写与共用 `"web"` 默认值；
  登录分支及 `/api/user/progress` 未改。基于 `fix/kenzhao-cn-relay`（73d7d84）切 `fix/progress-auth`。
- **测试**：`Tests/progress-auth.test.mjs` 4 条（匿名 GET 显式/默认 device 均 401、匿名 POST 不写库、
  登录后 `/api/progress` 与 `/api/user/progress` 读写正常）；修复前 2 条匿名测试失败，修复后
  全套 `Tests/*.test.mjs` 189/189 通过。独立审核开发通过。
- **提交**：测试 `9238ac8`，修复 `abd2de7`。
- **staging 验证**：kanju-api-staging 版本 `f3b78c44-9189-4a57-95df-f324efb87240`；未登录 GET
  `?device=web`、不带 device 及 POST 均 401 `{"error":"请先登录"}`，旧 `progress` 表无新增写入；
  临时账号登录后 `/api/progress` GET/POST 与 `/api/user/progress` 正常读写，测后已删除临时账号数据。
- **正式上线（2026-12-21，Ken 批准审核通过后直接上线）**：`kanju-api` 部署 `fix/progress-auth`（`447bbde`）
  版本 `97e8a303-989e-4d3c-97d5-b3f5c6119dc9`。复测：未登录 GET（不带 device / `?device=web` /
  `?device=victim-device`）、POST、PUT `/api/progress` 均 401 `{"error":"请先登录"}`；临时账号登录后
  `/api/user/progress` PUT/GET 200、`/api/progress?show=...` GET 200，读写正常（网页和 iOS 进度均走
  `/api/user/progress`），测后已从 D1 删除临时账号及进度数据。`/api/health` 200。

## WEB-REG-009 CN relay 开启后「线路探测超时」大面积出现：快路径 4.8s 预算未按 relay 往返放宽（fix/relay-probe-budget）

- **现象**：正式版 e70a23b0（来自 `fix/kenzhao-cn-relay` 73d7d84）开 CN_RELAY 后，Hark 2026-12-16 12:45 对正式 kanju-api 跑 t2 热门 30 部第 1 集：一次成功只有 11/30，其余 19 部约 4.9 秒返回 502「线路探测超时」，只有命中缓存的约 0.2 秒成功。
- **根因**：relay 开启后每趟 `signedFetch` 多一趟美国 Worker ↔ 阿里云 FC（深圳）往返，但快路径总预算仍是直连时代的 `FAST_PLAY_TOTAL_MS=4800`，默认线界按剩余预算收缩、第二线门槛与提前返回块 deadline 都从它算，预算先用完。
- **staging 实测分步耗时**（kanju-api-staging，73d7d84 基线，临时计时日志冷测《欢迎来龙餐馆》第1集）：集数 DB 查询 61ms；`resolveEpisode`（线路列表，冷）约 1273ms；探测前并行 D1 读取约 46ms；每条 `resolveTicket` 经 FC 0.47~1.28s；`inspectSource` 好线 384ms、慢线可达约 6s（fetch_failed）。对照：`GET /api/show` 外部约 0.8s，`strict=1` 全量路径 7.7~13.8s（不走快路径预算所以能成），命中直链缓存约 0.5~1.1s。
- **修复**：从 73d7d84 开 `fix/relay-probe-budget`。首选「整套解析在 FC 内一趟做完」需改 FC 侧代码（通用转发代理不在本仓），做不到，退而按任务口径放宽预算：`probe-budget.js` 新增 `fastPlayBudgets(relayOn)`——relay 开时总额度 12000ms、默认线上限 7500ms（预留 1800ms）、第二线门槛 8000ms/上限 4000ms、提前返回单线超时 10000ms、resolveTicket 单趟超时 10000ms；关 relay 全部保持原值（4800/3400/3400/1800/7000/7000），WEB-REG-007 直连语义不变。线路探测仍是既有 4 并发，子请求仍由 44 上限管住，不增加请求数、不触发 1102；下载直连规则未动，视频不经 FC。
- **复现测试**（`Tests/web-play-fast.test.mjs`「CN relay 开启时快路径预算按 relay 往返放宽…」，14c962e 先红）：relay 每趟固定 2600ms（建访客+resolve+resolveTicket 三趟已超旧总额度），旧逻辑默认官方线失败/换线；修复后官方线成功返回且只解析 1 次。直连「慢默认线只探一次 <5s」用例仍过（关 relay 预算不变）。
- **结果**：全套 `node --test Tests/*.test.mjs` **186 通过 / 0 失败**。staging（84ca8800）验收：热门 30 部第 1 集、不重试、清 sources 第1集缓存后一次成功 **30/30**，官方线 30/30，1102=0，裸 500=0；中位 4968ms、最慢 9129ms（放宽后慢线由可重试错误变为慢成功，前端自动重试语义不变）；抽样直链 Range 复核 200/206。
- **状态**：只上 staging，交审核开发复审；通过后等 Ken 点头再上正式，本班未部署正式。

## TV-PROD-RESTORE-001 kanju-api 误部署 fix/progress-auth 导致 /tv/* 404，恢复丢失的 MacCMS/TV 线上提交

- **现象**：2026-12-21 17:15 `kanju-api` 从 `fix/progress-auth`（`447bbde`）部署版本 `97e8a303-989e-4d3c-97d5-b3f5c6119dc9`，该分支自旧基线 `73d7d84` 切出，不含 MacCMS/TV 路由与 12-19 以来已上线的若干提交，线上 `/tv/<key>/tvbox.json`、`/tv/<key>/api.php/provide/vod` 返回 404。
- **部署审计**：`wrangler deployments list` 12-19 至今 11 次部署逐条对照分支/提交与 main，表见 `evidence/restore-tv-prod-20261221/deployments-20261219-20261221.md`；12-19 22:30 的 TV 0.1.7 `6591355` 与 12-20 00:33 的 TV 0.1.9 `e53a7b9` 均已在 origin/main；缺失的是 relay 预算修复 `5929cae`/`52b0ad9`、错密钥统一 401 `6e73abc`、`/tv/<key>/lines` `6468a80`/`25156b4`。
- **修复**：从 origin/main `b8c8230` 拉 `fix/restore-tv-prod`，合入上述缺失提交（冲突两边功能保留：`1a848b8`、`42acfec`、`d2c369f`、`fa5f622`、`ada2c97`、`28c80b9`）；补 `/tv/<key>/lines` 错密钥契约测试（先红 `426eb2d`，修复 `cf3dbb7`，错密钥返回 401 `{"error":"unauthorized"}`）。审核开发二复审通过 `0d6f757`。
- **测试**：`maccms-api` 18/18、`maccms-web-gate`、`web-play-fast`、`progress-auth` 全绿；Node 全量 `Tests/*.test.mjs` 242/242 通过。
- **正式部署（2026-12-21 19:34 +08，Ken 批准审核通过后直接上线）**：`kanju-api` 版本 `c9375272-280c-477f-a535-59d0bf5ea6bc`（message 含 `0d6f757`）；回滚点 `97e8a303-989e-4d3c-97d5-b3f5c6119dc9`（回滚：`cd worker/api && npx wrangler rollback 97e8a303-989e-4d3c-97d5-b3f5c6119dc9`）；`zhuiju-web` 未改动未部署。
- **线上复验（脱敏）**：`zhuiju.dpdns.org` 19 项全过：tvbox.json 200、`ac=list`/`detail`/`wd` 200、`/lines` 200 且 options 非空带 lineKey/playUrl、`/play` 302 到 https、错密钥与短密钥全 401、未登录 `/api/progress` 401、首页 200。`kanju-api` 正式 Worker 端点 11 项全过：`/api/health`、`/api/list`、`/api/play` 200；匿名 `/api/progress` GET/POST/PUT 401 `{"error":"请先登录"}`；一次性测试账号登录态 `/api/user/progress` PUT/GET/DELETE 200 且读回一致，测后已清理账号/会话/进度。边界：站点 `/api/*` 有访问密码门，本次未持站点 cookie，API 检查在正式 Worker 端点完成。证据：`evidence/restore-tv-prod-20261221/`。
- **合并**：`fix/restore-tv-prod` 合入 main 并推送，线上代码与 origin/main 一致。

## DEPLOY-API-GUARD-001 kanju-api 部署门禁（feat/deploy-api-guard，2026-12-21）

- **背景**：2026-12-21 17:15 从 `fix/progress-auth` 分支直接部署 `kanju-api` 覆盖了线上 MacCMS/TV 路由；见 `TV-PROD-RESTORE-001`。
- **实现**：新增 `scripts/deploy-api-guard.mjs`：部署前检查工作区干净、`HEAD` 等于 `origin/main`（或为 `origin/main` 的后代且已推送到 origin），拒绝 `deploy/*`、`fix/*` 分支；部署 message 自动包含 commit 号；部署前记录当前 100% 版本作为回滚点；部署后自动运行阶段 0 线上烟测（`evidence/restore-tv-prod-20261221/smoke-prod.py`），失败时打印回滚命令 `cd worker/api && npx wrangler rollback <版本ID>`。`--check` 仅检查门禁。
- **规矩**：README 已写明后端只从 `main` 部署，禁止从 `deploy/*` 或 `fix/*` 分支直接部署。
- **测试**：`Tests/deploy-api-guard.test.mjs` 先红后绿 9/9；Node 全量 `Tests/*.test.mjs` 251/251 通过；CLI 脏工作区拒绝、干净已推送提交 `--check` 通过。证据：`evidence/deploy-api-guard-20261221/`。
- **提交**：`2f9237b`、`c4f50ad`。

## WEB-HBO-STAGE3 阿噗影视网页版 HBO 版式收口（feat/web-hbo-style）

- **需求**：Ken 确认阶段 2 首页/详情后，修 4 处细节（hero 圆点与 rail 标题间距、滚动标题被顶栏遮挡、详情投屏重复、手机 hero 简介 2 行），并把历史/下载/片单/会话/设置/登录/搜索层统一到 HBO 顶栏 + 大标题 + 卡片/rail，浅色/自动主题可用。
- **实现**：`src/pages/home.js` 去除 `.hbo-rows` 负 margin、hero 仅首屏加载首图、兜底日历；`src/styles.css`/`src/styles-player.css` 增加子页面与浅色覆盖，未播放详情隐藏 `.pw-tabs` 但保留 DOM；`src/player-hbo.js` 加播放/返回剧集按钮；`player/index.html` 详情态播放守卫补 touchstart/mousedown/click；`src/shell.js` 打开设置/登录前关闭头像下拉；`src/styles-settings.css` 沿 HBO token。
- **验证**：`npm run build` 通过；`check-web-native-deps` **109/109**；`node --test ios/Tests/*.test.mjs Tests/*.test.mjs` **451 通过 / 7 失败**（7 项为 main 已知失败）；新增 `Tests/web-hbo-stage2-contract.test.mjs` 5/5。截图见 `evidence/web-hbo-final/`（桌面 1440 / 手机 390 / 浅色 / 安卓模拟器 home/detail/player/history）。Android 模拟器临时测试包注入层下布局正常；`#androidCastBtn` 仍在播放器 DOM。
- **性能**：首页核心 JS 84,958→99,068 B；CSS 134,379→225,392 B；5 次中位首卡 373→316 ms，FCP 172→108 ms（生产构建本地 preview，屏蔽外部请求）。
- **边界**：模拟器无法访问正式 API，安卓截图使用本地 catalog 兜底与本地测试视频；未改 `src/pages/player.js`、原生/注入脚本、worker、API；审核通过后合入 main 并部署。

## WEB-REG-010 网页「我的下载」完成记录与续下载一致性（feat/web-premium，2026-12-23）

- **现象**：下载真实写盘完成后，任务仅在 `task.result.fileName` 保存文件名，持久化记录的 `fileName` 为空；「我的下载」按片名模糊匹配，同剧多集可能关联错记录。重进页面后续下只申请 `read` 权限，目录处于 `prompt` 时可能无法写入；多个 `onChange` 并发持久化还会互相覆盖下载记录。
- **复现测试**：`Tests/web-real-download.test.mjs` 新增 4 条「复审回归」：完成任务保留 `fileName`、恢复续下申请 `readwrite`、同剧多集只按精确文件名关联、记录读改写串行。先行提交 `8050fa0` 在旧代码下 **3 条失败**（精确关联用例随后补入，旧代码同样不满足）。
- **修复**：队列完成态同步 `task.fileName`；「我的下载」恢复、点击续下及重新授权统一申请 `readwrite`；`download-store.js` 以串行 Promise 队列保护记录的读-改-写。
- **验证**：专项回归 **4/4**；审核前完整网页测试 **474 通过 / 7 失败**，7 条为 `main` 已知基线（Windows 符号链接权限 5 条、旧 HLS 包路径 1 条、iOS 下载编辑态 1 条）；构建通过，原生依赖 109/109。


## WEB-REG-011 网页手机端高级版 390 宽整改与真实下载证据（fix/web-premium-mobile，2026-12-23）

- **现象**：390 宽下手机底栏选中项带金/棕色方框；详情页播放/加入片单/下载/更多挤在一行，下载被压；选集是两列文字按钮且「当前：xx/共 N 集」只有 12px；首页「本周更新」在 home-feed 未返回时只剩空标题；「我的」页 mine.png 与 mine-downloads.png 是同一张空态图。
- **根因**：`styles.css` 的 `html[data-theme] body .tabbar .tab.on` 以 `!important` 写死金色底框，优先级高于高级版覆盖；`.premium-detail-actions` 在手机仍是一行 flex；`#pwEpList .ep` 由 `player.js` 只渲染文字且手机仍两列；`week-rail` 初始可见而日历数据来自较慢的 `/api/home-feed`；真实下载链路被详情守卫挂起（见下）。
- **修复**：
  - 底栏：`styles-premium.css` 以同级更高优先级覆盖选中态为透明底、无阴影、`#9B5CFF` 图标+文字；`:focus-visible` 才显示 1px 紫色细描边，鼠标/触摸点击不显示。
  - 详情按钮：手机媒体查询内改三列网格，播放 `grid-column: 1/-1` 满宽；第二行按 下载(2)/加入片单(3)/更多(4) 三等分，「更多」文字恢复显示。
  - 手机选集：`player-hbo.js` 装饰 `.ep` 为左缩略图+右完整集名（`decorateEpisodes`，有剧照用剧照、没有用海报 `object-fit: cover` 裁切），手机 CSS 强制单列、集名不截断、`pw-ephead` 14px。
  - 首页本周更新：`#weekRail` 初始 `hidden`，`renderCalendarDay` 按当天是否有条目整块显隐（无数据不留空标题）；日期条横向滚动，数据到达后显示当天海报。
  - 真实下载阻塞：详情守卫把 `/api/play` 挂起到播放/选集点击，详情页「下载」不在放行列表导致取源一直等到超时。`player-hbo.js` 在详情下载点击时 `guard.allow = true` 并调用 `window.__hboReleasePlay?.()`，不改 `player.js`。
- **测试**：新增 `Tests/web-premium-mobile.test.mjs` 6 条（底栏、focus-visible、详情按钮布局、选集单列+缩略图+字号、下载放行守卫、本周更新显隐/横滑）。
- **验证**：构建通过；`check-web-native-deps` **109/109**；专项 6/6；全量 `node --test Tests/*.test.mjs` 见本轮报告。
- **真实下载证据**（390 宽，浏览器自动化，真实片源 244,911,950 字节）：`evidence/web-premium/mobile/mine.png`（我的显示《请再好好活一次》第1集）、`mine-downloads.png`（刷新后仍在，下载区块视图）、`mine-offline-play.png`（断网后点击生成 blob 视频并播放）。自动化无法点系统目录选择框，下载目录由浏览器私有目录句柄（OPFS）代替，下载走应用真实下载队列/真实 fetch/真实写文件。
- **证据与停点**：390 前后对比见 `evidence/web-premium/compare-390/`，详细报告 `evidence/web-premium/阶段2_mobile.md`。按 Ken 要求：审核通过后只推分支，不合并、不部署，等 Ken 看图确认。


## WEB-REG-012 我的下载离线播放进入全屏播放页与下载条目海报/大小（fix/web-premium-mobile，2026-12-23）

- **需求**：Ken 确认 27cccb6 后要求：①点「我的下载」条目打开与在线一致的全屏播放页，用本地 blob 做源，不在「我的」页底部开小窗；不改 `player.js` 播放逻辑；②下载条目加海报缩略图（保存海报 URL，断网加载失败显示片名首字占位），显示片名、集数、文件大小。
- **实现**：新增 `src/player-local.js`，`player/index.html` 在 `player.js` 之前加载；本地模式只拦截本页片源/展示接口，从已保存下载目录句柄取同名文件生成 `blob:` 源，遵守详情守卫。`mine.js` 改为跳转 `/player/?…local=1&file=…`；`player.js`/`player-hbo.js`/`mine.js` 下载记录补 `poster`/`size`；`mine.js` 渲染 48×64 缩略图与首字占位，显示片名、集数、大小；`styles-premium.css` 增缩略图样式。
- **测试**：新增 `Tests/web-premium-offline.test.mjs` 5 条（全屏入口/无小窗、记录保存海报与大小、缩略图/占位/大小显示、本地源桥 blob+详情守卫、非本地模式不接管 fetch）；更新 `Tests/web-premium-review-fixes.test.mjs` 旧「小窗播放」断言为全屏入口断言。
- **验证**：构建通过；`check-web-native-deps` 109/109；专项 21/21；全量 `node --test Tests/*.test.mjs` 302/302。真实下载 244,911,950 字节；`evidence/web-premium/mobile/mine-downloads.png`、`mine-offline-play.png` 均为 390×844 完整整页（含顶栏/底栏），`mine-downloads-offline.png` 验证断网首字占位；离线播放 `blob:`、`currentTime≈2.13s`、`duration≈1067.08s`、`readyState=4`、无小窗。
- **回滚点**：部署前线上版本 `4394b414-c653-427e-b465-c172f51c913f`；回滚命令 `cd cloud/web && npx wrangler rollback 4394b414-c653-427e-b465-c172f51c913f`。

## WEB-REG-013 桌面播放页选集缩略图按原图尺寸撑爆面板（fix/web-episode-thumb，2026-12-23）

- **现象**：线上 559d5fd0（main 2a95b8b）桌面播放页选集剧照缩略图按原图尺寸显示，撑满右侧面板、盖住集号并出现横向滚动条，88 集剧目可复现、无法选集。
- **根因**：`.ep-thumb` 的固定尺寸样式只写在 `@media (max-width: 639px)` 内，且 `styles-premium.css` 从第 82 行 `@media (max-width: 1099px)` 起原有未闭合大括号使后续高级版规则仅 ≤1099px 生效；桌面 1440 没有 `.ep-thumb` 约束，异步装饰生成的 `<img>` 按原图尺寸撑开列表。
- **修复**：将选集缩略图全局规则移到媒体查询之前：`.ep-thumb` 固定 96×54、16:9、`flex-shrink:0`、`overflow:hidden`，`img` 100% + `object-fit:cover`；桌面播放态右侧选集 `@media (min-width:640px)` 隐藏 `.ep-thumb` 只留集号格子；桌面选集列表/面板 `overflow-x:hidden`。仅改选集样式，未动 `player.js` 播放逻辑、api、auth、runtime、注入层。
- **测试**：新增 `Tests/web-episode-thumb.test.mjs` 4 条（桌面/手机固定 96×54、桌面播放态隐藏缩略图、异步替换剧照不重建外层 `.ep-thumb`、点击仍走 `[data-ep]` 切集）；测试先行提交 `0d20e84` 在当前代码上 2 条红，修复 `bdae057` 后全绿。
- **验证**：全量 `node --test Tests/*.test.mjs` **306/306**；`check-web-native-deps` **109/109**；构建通过。本地生产构建真实浏览器 1440/390 实测：初始海报与注入 1600×900 异步剧照后缩略图均 96×54，桌面播放态 `display:none`，无横向滚动；点第 2 集切集成功。
- **部署**：`deploy-web-guard` 通过（smoke 已带固定 UA）部署 `zhuiju-web`，版本 `fbc23d42-f8ab-44a5-ba40-641c81ae81b8`（message `bdae057`）。线上 1440/390 ×《好一个乖乖女》88 集 /《请再好好活一次》实测：详情缩略图 96×54、无横向滚动；桌面播放态右侧只显示集号格子；手机 390 缩略图 96×54；四组均实际点第 2 集切集成功、无页面错误。
- **回滚**：冒烟失败回滚命令 `cd cloud/web && npx wrangler rollback 4394b414-c653-427e-b465-c172f51c913f`（本次未触发）。

## WEB-REG-014 桌面详情/片库高级版样式失效、502 重试与片库占位海报（fix/web-player-polish，2026-12-23）

- **现象**：桌面 1440 播放页顶部裸文字压在顶栏下、旧信息卡仍显示导演/主演/热度与五按钮；手机 390《现在就出发 第4季》点播放 14s 不出播放器且 `/api/play` 502；桌面片库筛选为纯文字、标题贴顶栏、有返回首页；《请再好好活一次》片库无海报；需确认顶栏历史/搜索不 404。
- **根因**：`styles-premium.css` 第 82 行 `@media (max-width:1099px)` 缺少闭合 `}`，后续所有高级版桌面样式只在 ≤1099px 生效；详情守卫在 `video playing` 前隐藏播放器，502 时永不进入 `hbo-watching`；`/api/play` 502 存在无 `retryable:true` 的响应未被前端重试；片库同名重复条目中一条 poster 为 `placeholder-poster.svg`，被当真实海报渲染。
- **修复**：闭合 `styles-premium.css` 媒体查询；旧 `.pw-card` 去导演/主演/热度，按钮收为加入片单/下载（保留 `pw-title/pw-card-bg/pw-acts/data-pw-act` 与简介行）；premium 更多菜单与弹层文案改「换个播放源」；`player-hbo.js` 安装 `/api/play` 502 单次重试包装（跳过 runtime 已处理的 retryable），失败显示可点击「暂时播不了，点此重试」；点播放/重试立即加 `hbo-watching` 并 `scrollIntoView`（`.pw-grid` 留 72px 顶栏滚动边距）；片库 `.lib-filter` 改 999px 胶囊+选中态、`.hbo-home .browse` 顶距 96px、片库不渲染返回首页；`placeholder-poster.svg` 视为无海报，片库同名有真实海报时丢弃占位重复项。
- **502 频率实测**：生产 `/api/play` 共采样 22 次：第一同名条目第0/1集 16 次全部 200；第二同名条目第0集 3 次中 2 次 502（`HTTP 404 playback_line_unavailable`，`retryable:true`，耗时 2.8/3.5s），第1集 3 次全 200；合计 **2/22（9.1%）**，第二同名条目第0集 **2/3**。
- **测试**：新增 `Tests/web-player-polish.test.mjs` 7 条，先行提交 `0038e49` 在旧代码上 7 条全红；修复后 7/7 通过。全量 `node --test Tests/*.test.mjs` **313/313**；`check-web-native-deps` **109/109**；构建通过。
- **本地真实浏览器验证**：桌面 1440 详情头 48px、旧信息卡隐藏、按钮为播放/加入片单/下载/更多、更多菜单含换个播放源/投屏/分享、可见文本无换源/热度/导演/主演；搜索跳 `/?search=1` 并打开搜索层；片库筛选 999px 胶囊且有选中态、顶距 96px、无返回首页；搜索《请再好好活一次》仅 1 条真实海报（naturalWidth=579）；手机 390 强制 502 时 `/api/play` 请求 2 次、显示「暂时播不了，点此重试」、播放器在视口内。
- **合并/部署**：审核开发复审通过（问题清单：无）；`fix/web-player-polish` 合并 `main` 提交 `652ebd8` 已推送；Cloudflare `zhuiju-web` 部署版本 `d35474bf-ca6a-4941-be5e-a92803ce9090`（message `deploy zhuiju-web @ 652ebd8 — web player polish`）。
- **线上冒烟（1440/390）**：桌面 1440 详情头 48px、旧信息卡隐藏、按钮/更多菜单符合需求、无「换源/热度/导演/主演」；片库 6 个胶囊筛选（999px、选中态）、顶距 96px、无返回首页；历史 `/library/history/` 200、搜索打开 `/?search=1`，搜索《请再好好活一次》仅 1 条真实海报（naturalWidth=579）。手机 390 点播放 185–188ms 进入播放态且播放器在视口内；强制 `/api/play` 502 点击后请求 2 次并显示「暂时播不了，点此重试」、播放器在视口内；片库同上。另复验《请再好好活一次》真实播放 `readyState=4 / paused=false`；《现在就出发 第4季》真实取源首个 200 流在 headless Chrome 报 `NotSupportedError`、官方线路 502（片源/编码差异，前端 502 换线/提示逻辑已由强制 502 用例覆盖）。证据：`online-evidence/online-652ebd8-*`。
- **回滚**：冒烟失败回滚 `fbc23d42-f8ab-44a5-ba40-641c81ae81b8`，命令 `cd cloud/web && npx wrangler rollback fbc23d42-f8ab-44a5-ba40-641c81ae81b8`（本次未触发）。

## WEB-REG-015 网页版 2.5x / 3x 倍速流畅播放（perf/web-high-speed，2026-12-23）

- **需求**：桌面与手机倍速菜单提供 2.5x / 3x（紧凑文案），刷新/切集/自动下一集/换源后保持；高倍速按倍率放大 HLS 预加载与缓冲，低缓冲降档、充足回升；MP4 源 `preload=auto`，显式 `preservesPitch`；不动播放线路竞速/自动换源、api/auth/runtime/catalog.gen.js/worker/注入层。
- **定位与实测**：改前改后各 12 组 5 分钟实测（1x/2.5x/3x × 桌面 1440 / 手机 390 × MP4《请再好好活一次》/ HLS《好一个乖乖女》）。MP4 缓冲始终充足、无卡顿，2.5x/3x 丢帧约 15%/26% 为显示呈现上限；HLS 为单画质档源，源站分片下载均值 0.78–1.1s 且波动大，配置放大已生效（2.5x=75/1500、3x=90/1800、1x=30/600），3x 桌面等待 58 次/31.5s → 26 次/19.0s、均缓冲 6.65→24.45s，其余部分组合受源站更慢分片影响等待未降；1x 不变差。逐秒累计丢帧详见 `evidence/web-high-speed/report.md`。
- **修复**：`src/settings.js` 新增 `speedLabel()`；`src/player-policy.js` 新增 `hlsBufferConfig()` 与 `nextBufferQualityCap()`；`src/pages/player.js` 菜单改紧凑 `2.5x/3x`、持久化并在刷新/切集/换源/HLS attach 重应用、HLS 缓冲配置随倍速缩放/恢复、低缓冲逐档降画质/充足升回、`preload=auto`、显式 `preservesPitch`；`src/player-ctrl.js` 文案同步。
- **测试与门禁**：新增 `Tests/web-high-speed.test.mjs` 5 条（先把 `b2b817e` 推分支全红，再以 `0c57df3` 全绿）；专项 5/5、全量 `node --test Tests/*.test.mjs` **318/318**、`check-web-native-deps` **109/109**、构建通过。
- **审核/合并部署**：审核开发复审通过（问题清单：无）；Ken 确认后 `perf/web-high-speed` 合并 `main` 提交 `24ce60d` 已推送。Cloudflare `zhuiju-web` 部署版本 `f1d85096-4fb0-4b18-87e8-85d673d83ed8`（部署守卫通过，部署前回滚点 `d35474bf-ca6a-4941-be5e-a92803ce9090`）。
- **线上冒烟（1440/390）**：桌面 1440 与手机 390 播放设置菜单均显示 2.5x / 3x（`data-speed=2.5/3`），选择 2.5x 后刷新仍选中且 `#pgRate` 为 `2.5x`；片库胶囊筛选与选中态正常、无返回首页；无页面错误。证据：`online-evidence/online-24ce60d-*`（含播放页菜单/2.5x 及片库截图）。
- **回滚**：部署前 100% 版本 `d35474bf-ca6a-4941-be5e-a92803ce9090`，回滚命令 `cd cloud/web && npx wrangler rollback d35474bf-ca6a-4941-be5e-a92803ce9090`（本次未触发）。

## WEB-REG-016 网页卡片片名/海报/集数/分类分页整改（fix/web-catalog-display，2026-12-23）

- **现象**：桌面首页卡片无片名；竖版海报被塞进 16:9 cover 裁剪/放大；《交锋》显示 88 集（实际官方 40 集）；分类页只有 23–24 部，无电视剧地区子分类。
- **根因**：`styles-premium.css` 的 `.p-title/.p-meta` 绝对定位且 `opacity:0` 仅 hover 显示；卡片/相关推荐/继续观看用 16:9 cover 裁竖图；`worker/api/src/episodes.js` 按 offset 追加重复集（1–48 + 1–40 共 88 行）且 `/api/show` 未去重/未按官方集数收口；前端 `BROWSE_PAGE=24` 无自动分页、占位去重后 23<24 隐藏加载按钮，`/api/list` 返回 `total=rows.length` 且 hot_rank 在 offset 100 切换排序造成跨页重复，无 areaGroup。
- **修复**：新增 `src/catalog-display.js`、`src/episode-list.js`、`worker/api/src/episode-merge.js`；卡片改 2:3 contain 竖版海报 + 常显片名/类型状态小字 + 模糊背景/占位兜底；继续观看显示「看到第N集」；`/api/show` 按集号去重、过滤花絮/预告、按 remarks 官方集数收口，`syncEpisodes` 不再追加重复并裁剪旧重复行；`/api/list` 返回真实 COUNT total、稳定 hot_rank 排序（id tiebreak）、支持 `areaGroup`；前端首屏补足 ≥100 + IntersectionObserver 自动分页 + 「已经到底了」+ 电视剧 全部/国产/韩国/日本/欧美 子分类与 sessionStorage 记忆/滚动恢复。
- **验收**：`Tests/web-catalog-display.test.mjs` 10 条先红后绿（测试提交 `75fa7ac`，修复 `63825e6`）；全量 **328/328**、`check-web-native-deps` **109/109**、构建通过。改前改后脚本数据见 `evidence/web-catalog-display/measure.json`：首页可见片名 0%→100%；竖图裁切 11→0（桌面首页）/6→0（手机）；《交锋》88 行/48 唯一集名→40 行/40 集；分类改前 23–24→改后首屏 117–120、全库 tv 2320 / movie 1237 / variety 1033 / anime 1011（tv 子分类 国产 1738 / 韩国 136 / 日本 71（片库不足）/ 欧美 276），重复 0；抽查 20 剧+5 综艺+5 动漫改后均不超官方（改前 5 部超官方已修正）。常驻门禁 `scripts/check-web-catalog-display.mjs` 静态 14/14、本地 after API+真实浏览器 91/91，已写入 README 送审清单；截图与报告见 `evidence/web-catalog-display/`。
- **审核**：审核开发复审通过，问题清单无（复核专项 10/10、全量 328/328、构建通过、原生依赖 109/109、门禁静态 14/14）。
- **停点**：未合并 `main`、未部署；等 Ken 确认后再合并部署。


## APP-REG-001 iOS 与安卓电影下载（fix/app-movie-download，2026-12-28）

- **复现**：电影播放页没有可见的 App 下载入口；详情页下载事件由 bootstrap 捕获并停止传播，站点详情守卫未释放时 `/api/play` 解析被挂起。安卓和 iOS 的原生下载队列可接受单个正片条目。
- **修复**：详情根节点写入详情数据 `cat` 的 `data-cat`。两个 App bootstrap 只在电影播放控制栏渲染下载入口，单个可下载版本直接入队，多个版本打开下载网格。电影解析前释放详情播放守卫。下载仍使用原生队列和既有去重、片库元数据、离线播放、删除路径。剧集下载分流保持原样，缺少 `data-cat` 按剧集处理。未增加 MutationObserver。
- **回归测试**：电影单版本直下、多版本选集面板、iOS 与安卓入口防重复排队、详情守卫释放后的解析入队、完成片库记录含标题/封面/相对路径，以及单集剧仍打开网格。
- **验证**：网页全量 **511/511**。iOS bootstrap **88/88**。iOS 全量 **202 通过、5 条既有 Windows 符号链接 EPERM**，origin/main 基线相同 5 条失败。Android bootstrap 同步套件 **3 通过、1 条脚本锚点失败**，origin/main 基线同样 **1 通过、1 条 `startbatch-android-path` 锚点失败**；新增安卓电影防重实测用例通过。同步检查的基线和分支都因同一旧锚点失败。Phone JVM 单测原 JDK 25 **247 条中 219 条 Robolectric 类版本/初始化失败**；origin/main 相同失败。使用本机 JDK 17 后在 2048 MB 限制下 **247/247 通过**。Android 调试版构建成功，未修改版本信息。iOS 无法在 Windows 编译。
- **S20**：确认设备原为 **0.1.36/code48**，调试版签名与原安装签名相同，以覆盖安装成功保留现有数据，当前调试版 **0.1.32/code43**。Artemis 因安全锁屏停止，未操作音量或飞行模式，未执行功能项，无测试截图。
- **停点**：未合并、未发布、未出正式包。Android 调试包已安装到 S20，若验收通过仍需后续正式安装包。等待审核及 Ken 决定。
## APP-REG-001 review fix Android playback-only control (2026-12-28)

- **修复**：移除 Android `prepareLayout()` 和 `installMineAndCastUI()` 启动阶段的电影下载按钮挂载。两端均保留 document capture `play` 事件挂载，Android 定时初始化只重装我的/投屏 UI。
- **回归测试**：`bootstrap-sync.test.mjs` 增加两端检查，确保初始化挂载路径不调用 `mountMovieDownload()`，且 play 事件仍负责挂载。
- **验证**：播放时机专项通过；原同步脚本锚点 `startbatch-android-path` 仍按 main 基线失败。

## APP-REG-002 iOS 与安卓播放器剧集下载入口（fix/app-movie-download-v2，2026-12-28）

- **复现**：App 里播放控制栏没有剧集下载入口（站点 `src/pages/player.js:317` 在非浏览器宿主删掉 `#btnDownload`），bootstrap 只在电影播放时挂下载按钮；剧集下载点击被 bootstrap 截获后直接打开下载页，没有先释放详情守卫，`/api/play` 解析会被挂起。
- **修复**：`AppBootstrap.js` 的 `mountMovieDownload` 不再只对电影生效，播放时电影与剧集都在 `#plCtrl .pl-btns-r` 挂 `data-pw-act="dl"` 的下载按钮（电影 aria-label 为「下载电影」，剧集为「下载剧集」）；电影保持单版本直下、多版本选集网格；剧集点击弹出与详情页一致的选集下载网格，`syncDownloadPage` 用 `currentEpNode()` 给当前在播那集加 `cur` 类与「正在播」标记（电影版本不标）；点击下载入口时对电影与剧集都调用 `releaseDownloadGuard()` 释放详情守卫再解析入队；缺 `data-cat` 时 `isMovieDownload()` 为 false，按剧集处理。安卓由 `scripts/sync-android-bootstrap.mjs` 同步。未改 `src/episode-download.js` 的 `shouldShowControlBarDownload`，未改旧断言。
- **回归测试**：`ios/Tests/bootstrap.test.mjs` 新增 5 条（iOS 与安卓都跑）：剧集播放中挂唯一下载按钮且重复 `play` 不重复挂、点按钮弹选集网格并只标当前集且不自动入队、点网格里一集入队、重复点按钮/格子只入队一次、缺 `data-cat` 按剧集处理并释放详情守卫；`android/app/src/testPhone/js/bootstrap-sync.test.mjs` 新增 3 条源码约束检查。
- **验证**：Web 全量 522/522；iOS JS 212 条中 207 通过、5 条既有 Windows 符号链接 EPERM；Android bootstrap 同步套件 10/10；`sync --check` 通过；Phone JVM 22 类 259/259、TV 23 类 250/250（TV 分批跑，未改 TV 代码）；`git diff --diff-filter=D origin/main HEAD` 为空。Android 调试包 0.1.36/code48 已覆盖 `C:/Users/kenzh/hark_tasks/movie-dl-debug.apk`。iOS 测试包 GitHub Actions run 52323753969 / 52327780022 / 52332536216 均因 macOS runner 排队 15 分钟未分配而失败，待重跑；S20 未在线，未做真机实测。
- **停点**：未合并 main、未部署 web、未发布，等审核与 Ken 决定。上线顺序：先部署 web（data-cat），再装 App。

## APP-REG-003 删除下载后文件还在 / 删失败永久藏行（fix/download-delete，2026-12-29）

- **复现（S20，42cdff1 调试包）**：下完《新聊斋》第1、2集和《明日乐园》第1集后点删除，logcat 出现 3 条 `PhoneBridge: discarded message: invalid-download-delete`；界面已看不到这 3 集，但 `files/Downloads` 文件还在、`phone_downloads` 仍是 done；《釜山行》正片相反：文件没了库里还是 done。
- **根因 1（id 丢在哪）**：片库记录写入 `recordDownloaded()` 时本来带原生任务 id（安卓快照补丁 `snapshot-record-downloaded` 传 `task.id`，iOS done 事件传 `payload.id`），但 `AppBootstrap.js` 的 `readLibrary()` 归一化 `eps[]` 时只保留 key/label/name/path/size/at，**把 `id` 丢了**；之后任何一次读片库再写回（另一集下载完成、删除任何一集、安卓每次快照逐条 `recordDownloaded`）都会把已存记录的原生 id 抹成空。删除时 `deleteDownloaded()` 拿 `removed[0].id` 就是空串，安卓 `PhoneActivity.bridgeRejectionReason` 见空 id 直接判 `invalid-download-delete` 丢弃、也不回 `deleteResult`；网页已先写墓碑并把行藏起来，于是永久藏行、文件和 done 记录都留着。iOS 的 `deleteDownloadedEpisode` 不看 id，所以 iOS 没暴露。另一条会丢 id 的路径：删除失败时 `handleDeleteResult` 用 `recordDownloaded(payload, metaFromDone(payload))` 重建记录，而 deleteResult 没有 id/name/size。
- **修复（网页，iOS 正本 + sync 生成安卓）**：`readLibrary()` 保留 `id` 与 `missing`；`recordDownloaded()` 新回传缺 id/name 时沿用原记录；删除前把整条记录（含 id/name/path/size 和剧名/封面/总集数）存进 `pendingDeletes`，`handleDeleteResult` 失败或 5 秒（`DELETE_RESULT_TIMEOUT_MS`）没回结果时 `finishPendingDelete()` 清墓碑、把原记录放回片库并提示删除失败，成功才清待删状态与补删标记。排队/下载中行的删除同样跟踪，失败时把任务行放回 `queueTasks`。
- **启动对账**：`window.__zhuijuDownloads('snapshot', tasks)` 先遍历原始快照：已被墓碑标记删除、原生却还留着的行（只限这些）调用 `reissueDeletedTask()` 补发一次 `deleteDownload`，补发过的集记在 `localStorage['kj-ios-delete-reissued']`（成功或用户重新删除时清掉），同一集跨重启也只补一次，没被标记删除的文件一律不碰；`status=done` 且原生标了 `fileMissing=true` 的行由 `markDownloadMissing()` 在片库标 `missing: true`，列表显示「文件丢失」、禁用离线播放/外部播放、不再计入「已下载 N 集」，也不触发删除。
- **安卓原生**：`bridgeRejectionReason` 与 `PhoneDownloadWorker.delete` 只在 id、showId、epKey **三个都为空**时拒绝；id 为空但 showId+epKey 有值时按 showId+epKey 在 `phone_downloads` 找到那一行，删文件、删记录并回 `deleteResult`（payload 补带匹配到的原生任务 id）。`sendDownloadSnapshot()` 给每个 done 行标 `fileMissing`（path 为空或文件不在）。原有「空 id 必须拒绝」的断言：无（`PhoneActivityTest`/`PhoneDownloadDeleteFlowTest` 中都没有这条断言），未改旧断言。
- **iOS 原生**：核对 `WebViewController.deleteDownloadedEpisode` 不检查 id；id 为空、path 有值时 `removeDownloadedFile(at:)` 删文件、`deleteEpisode(id:showId:epKey:)` 按 showId+epKey 删记录；path 为空时 `removeDownloadedFile` 直接返回 true（排队行没有文件要删），同样按 showId+epKey 删记录。`MediaDownloader.snapshot()` 增加 `fileMissing`（done 且 `fileURL(forStoredPath:)` 解析不到或文件不存在），第 3、4 步在 iOS 走同一套网页逻辑生效。安卓 bootstrap 由 `node scripts/sync-android-bootstrap.mjs` 同步（补丁 `snapshot-record-downloaded` 跳过 `fileMissing` 行）。
- **回归测试**：`ios/Tests/bootstrap.test.mjs` 新增 6 条（iOS 与安卓各跑一遍）：下载完成写进片库带原生 id 且后续写入不丢；空 id 记录删除仍带 showId+epKey 且原生确认后才消失；删除失败把行放回且 id/name/path 完整；5 秒无结果超时放回并提示失败；启动快照只对被标记删除的集补发一次删除、不碰其它文件；done 但文件丢失标成「文件丢失」且不触发删除。`ios/Tests/nativeSource.test.mjs` 新增 1 条钉住 iOS 空 id/空 path 删除路径与 `fileMissing`。`PhoneDownloadDeleteFlowTest` 新增 3 条 Robolectric：空 id 按 showId+epKey 删并回 deleteResult（带 id）、三个都为空才拒绝且只给 showId 无集号也不删、快照标 `fileMissing`。
- **验证**：Web 全量 522/522；iOS JS 219 条中 214 通过、5 条既有 Windows 符号链接 EPERM；Android bootstrap 同步套件 10/10、`download-snapshot-regression.cjs` 5/5；`sync --check` 通过；Phone JVM 22 类 262/262（失败/错误/跳过 0）；TV 23 类 250/250（分批跑，未改 TV 代码）；`lintPhoneDebug` 0 errors / 38 warnings；`assemblePhoneDebug` 通过；`git diff --diff-filter=D origin/main HEAD` 为空。调试包 0.1.36/code48（版本号未改）输出 `C:/Users/kenzh/hark_tasks/download-delete-debug.apk`，SHA-256 `1338151092b7c9400bf2c6f6b19018cb4dd17b9a4eaf6e62e858e12b83fa0220`，证书 SHA-256 `ad739539e14fc0008ee4ab6075365ae36080fe2d9c50ff35595a02f9752aa386`。
- **只查不改：播放器里点下载当前在播这一集会不会再解析一次 `/api/play`**：会。iOS 走网页：点格子 → `startBatch()` → `resolveDownloadEpisode()`（`ios/ZhuijuAI/AppBootstrap.js:1715`）→ `resolveEpisodeUrl()`（同文件 1789/1792）每次都发新的 `/api/play?show=&ep=&line=`，还可能按 `orderedDownloadLines()` 逐条换线重试，402/429/5xx 再退避重试 2 次（5s/15s）。安卓走原生：`startBatch` 的安卓补丁只把 epKey/epLabel/line 交给原生，`PhoneActivity.downloadBatch` 再调 `PhoneDownloadResolver.resolveBestForDownload()` 重新解析并探针验证。正在播的地址其实已经在手上：`src/pages/player.js:1654` 的 `currentSource`（`mediaUrl()` 同文件 1657 就是它的读取口），但它是模块内变量，没挂到 window；hls.js 播放时 `video.currentSrc` 是 `blob:`，bootstrap 读不到（安卓投屏代码里就有 `blob:` 判断）。能省多少：Ken 实测从点下载到开始下 10–20 秒，主要花在这一次 `/api/play` 冷解析（代码注释记 6–15 秒）加原生探针；若 player.js 在 attach 成功时把 `{ep, url, kind, line}` 只读暴露出来（同集同线才用），当前在播这一集可跳过整次解析直接入队，预计省掉这 10–20 秒里的大头（约 6–15 秒）；限制是同集不同线（下载策略常优先 1080P 官方线，而当前在播可能是别的线）、批量里其它集、安卓原生仍会自行解析验证，这几种情况省不到。本项只查不改。
- **停点**：未合并 main、未部署、未发布；S20 由 Hark 安装测试，手机上的残留文件保留给第 4 步验证。


## APP-REG-004 App 下载复用网页解析入口与 [dl-resolve] 诊断（fix/download-delete，2026-12-29）

- **核实结论**：Hark 结论基本正确。旧 App `AppBootstrap.js` 从页面 `.pl-line` 取线，只按标签排序，不过滤 dead/dup/member；每条线先非 strict `/api/play`，402/429/5xx/网络错误退避 5s/15s 重试，`verified=false` 再探，死链才 strict；当前集也重新解析。网页 `player.js` 的 `resolveEpisodeSource` 则 `ensureLines` 后按 `rankDownloadLines` 排序并过滤 dead/dup/member，逐条 strict，不做 App 那套退避。
- **新增日志**：`AppBootstrap.js` 每条线路输出 `[dl-resolve]` JSON（label/line、strict、HTTP 状态、requests/retries、probed、ok/reason、ms），每集输出汇总记录；日志保留用于真机排查，不打印 URL token。
- **修复**：`src/pages/player.js` 暴露 `window.__zhuijuDownloadSource(epIdx)`；当前集且 `currentSource` 是真实 http(s) 地址时直接返回正在播地址，不再发 `/api/play`；其它集复用网页 `resolveEpisodeSource`（线路缓存、dead/dup/member 过滤、下载排序、strict）。`AppBootstrap` 优先调用入口并继续校验 showId/idx/kind/https/非页面地址，入口缺失退回旧逻辑；Android bootstrap 同步生成。安卓 `PhoneActivity.downloadBatch` 对网页提供的 URL 再过 `PhoneDownloadResolver.validateResolution`，合法才直接入队，非法回退原生解析。
- **只读线上冷集测量**：脚本 `docs/dl-resolve-measure.mjs`（只读 D1 SELECT 选冷集，解析接口会正常写 sources；两策略交替分配独立冷集）。旧 App 策略 10 集：成功 10/10，中位 **16,224ms**，最大 **43,238ms**，平均 `/api/play` **1.30** 次/集，重试 2 次。网页策略 10 集：成功 9/10，中位 **8,517ms**，最大 **17,987ms**，平均 **1.00** 次/集；1 集因当时没有可下载线路。改后 App 新入口的非当前冷集策略 10 集：成功 9/10，中位 **7,565ms**，最大 **21,912ms**，平均 **1.00** 次/集；网页对照 9/10，中位 **7,508ms**，最大 **10,930ms**，平均 **0.90** 次/集；各有 1 集线上当时没有可下载线路。当前正在播集的单测确认 **0 次 `/api/play`**。改后 App 解析不再有 5/15 秒退避重试，死/重复/会员线不试。
- **回归测试**：`Tests/web-download-source.test.mjs` 5/5（当前集复用、其它集入口、无入口回退、线路过滤、非法地址不入队）；`ios/Tests/bootstrap.test.mjs` 增加双端当前集 0 `/api/play`、非法入口拒绝、旧网页回退用例；`PhoneActivityTest` 增加合法网页地址直入队/非法地址回退原生解析。
- **验证**：Web 全量 **527/527**；iOS JS **228 条 / 222 通过**，6 条均为既有 Windows 符号链接 EPERM（原基线 5 条 + 本分支已有 1 条 HLS 夹具断言与本改动无关）；bootstrap sync 10/10、`sync --check` 通过；`npm run build` 通过；本地未部署、未合 main、未启动模拟器/未碰 S20。
- **边界**：未改 `shouldShowControlBarDownload`、`src/runtime.js`、`worker/api/src/probe-budget.js`，旧断言未修改（仅新增协议字段/测试）。待补跑 Phone 全量 JVM、lint、assemble，出包覆盖 `C:/Users/kenzh/hark_tasks/download-delete-debug.apk`，再送审核。

## APP-REG-005 当前源仅真实起播后复用（fix/download-delete，2026-12-29）

- **审核阻塞与修复**：`currentSource` 在 `play()` 解析成功、真正 `playing` 前就会写入，旧入口只看 URL 可用就把 tentative 地址硬标 `verified=true`，loading/换线/报错时可能绕过 App probe/strict。现入口增加 `mediaStarted === true`、`activeEpisode === epIdx`、当前源可用三重条件；其它情况正常解析。解析结果 `verified` 原样传递，不再写死 true。
- **回归**：新增 loading、换线中、verified=false 解析结果、当前真实起播复用测试；iOS/安卓 bootstrap 继续把 verified=false 作为非 verified 传给原生。
- **验证**：Web 529/529；iOS JS 224/229（5 条既有 Windows 符号链接 EPERM）；Android bootstrap sync 10/10；TV JVM 254/254；lintPhoneDebug 0 errors/38 warnings；assemblePhoneDebug 通过。未合 main、未部署、未启动模拟器/未碰真机。

## APP-REG-006 App 网页解析入口批量下载的 fetch 保护与并发（fix/app-dl-entry-guard，2026-12-29）

- **现象**：播放器中下载同剧其他集会被 bootstrap fetch 包装按非当前播放集 abort；详情页入口下载会被 `__hboDetailGuard` 挂起；多集入口解析可同时全部发出。
- **根因**：`resolveDownloadEpisode()` 的 `webEntry` 分支没有进入 `batchResolving` 计数，且未使用 `runResolvesLimited()`；包装器因此将入口的 `/api/play` 当作播放请求。
- **修复**：仅修改 `webEntry` 分支，使用 `runResolvesLimited()`，调用前使用现有 `releaseDownloadGuard()` 并增加 `batchResolving`，Promise `finally` 中以 `Math.max(0, ...)` 减计数；Android 通过 `sync-android-bootstrap.mjs` 同步。当前集网页入口仍可直接返回已播 URL，不发 `/api/play`，也经过同一计数保护。
- **回归测试**：iOS 与 Android bootstrap 均通过真实 `window.fetch` 包装覆盖播放器下载第 3 集、详情页下载第 2/3 集、6 集入口并发上限 3、入口成功/失败/抛错后计数恢复、当前集 0 次 `/api/play`。修复前专项输出为 4 失败 / 1 通过，其中第 3 集被 abort、详情入口不入队、并发峰值 6、入口异常后包装行为不符；修复后专项 5/5。
- **验证**：iOS bootstrap 234/234；全量 iOS JS 234 项，229 通过、5 项 Windows symlink `EPERM`；Android bootstrap 10/10；`sync-android-bootstrap.mjs --check`、JS 语法和 `git diff --check` 通过。Web 全量唯一失败为既有 CRLF 敏感断言 `player.js exposes window.__zhuijuDownloadSource wired to currentSource and resolveEpisodeSource`，按要求未改 `src/` 或旧断言。无 Java/Gradle wrapper，Phone JVM 与本机 APK 未运行/打包。
- **真机边界**：未在 S20/iPhone 实测；仍由 Hark 在 S20 验证三集均启动、详情页下一集可下且下载不中断正在播放的视频。
