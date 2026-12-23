# 阿噗影视网页版高级感改版（feat/web-premium）自查与验收

- **分支 / 提交**：`feat/web-premium` → `17ec44d`（最新复审范围说明；核心返修 `25decfd`、下载持久化 `d5b726b`、基线说明 `43badb9`；规范单独提交 `3c5ba65`）；未合入 main、未部署。
- **基线**：最新 `main` `736b984`。
- **红线**：`player.js`、`player-policy.js`、`player-ctrl.js`、`runtime.js`、`api.js`、`auth.js`、`catalog.gen.js`、`worker/` 均未改；原生注入层脚本未改；注入层自绘 `#iosDlPage` / `#iosMinePage` / `#iosSettingsSheet` 样式未动。

## Logo 覆盖率（阻塞项说明）

现有 `/api/list`、`/api/show`、`src/catalog.gen.js` 均无 `logo` / `logo_zh` / `logo_en` 字段，只有海报与横版 `backdrop`。
- **TMDB 片名 Logo 覆盖率：0 / 2004 = 0%**（本地片库 2004 部；横版 backdrop 1094 / 2004 = 54.6%）。
- 按规范「都没有才用文字标题」实现：模板已支持 `logo / logo_zh / logo_en`（zh 优先、其次 en），当前全部回退为 600 字重文字标题；**未改 api**，待 Ken 决定是否扩展数据源。

## 导航最终方案与 App 兼容性

| 位置 | 网页版 | App 内 |
| --- | --- | --- |
| 桌面顶栏 | 首页、片库、历史、片单 + 搜索 + 头像 | 同左 |
| 头像菜单 | 我的下载（第一项）、设置、分享、账号/登录、主题 | 我的下载/设置由原生接管 |
| 手机底栏 | 首页、片库、片单、我的（四等宽，无中间分享大按钮） | 原生自绘页接管，见下 |

- **手机底栏中间「分享」大头像按钮：移除**。理由：规范「一屏只有一个主角、一个主按钮」「禁止彩色角标/大头像按钮」，居中的圆形头像分享按钮与首页 hero 的「播放」、详情页的「播放」争抢主按钮；分享移入头像菜单和「我的」页，功能保留。
- **原生注入层入口查证**（`ios/ZhuijuAI/AppBootstrap.js`、`android/app/src/phone/assets/app-bootstrap.js`）：
  - iOS：`installMineAndCastUI()` 用 `.tabbar .tab` 的文字「片单」定位，改名为「我的」并加 `data-ios-mine-tab`；点击该按钮 `postNative({ action: 'myDownloads' })`，打开的是**原生下载列表**，不是 `#iosMinePage`。`#iosMinePage` 由 `[data-ios-act="open-mine"]`（及下载页「查看下载列表」路径）打开；`#iosSettingsSheet` 由 `[data-action="settings"]` 打开；`[data-pw-act="dl"], #ppDownload` 打开 `#iosDlPage`。
  - Android：同样按 `.tabbar .tab` 文字「片单」加 `data-android-mine-tab` 并绑定 `openMinePage()`（原生「我的」页）；`[data-pw-act="dl"]` 打开 `#iosDlPage`；`[data-ios-act="open-native-library"]` 调原生片库；向 `.sb-links` 追加片单链接。
  - 未发现原生注入层按文字「短剧」查找入口，无需保留旧「短剧」文案。
- **兼容处理**：网页在检测到原生宿主时给 `body` 加 `is-native-app`，隐藏网页新增的「我的」Tab（`data-web-mine`），让原生照常把「片单」改名「我的」并打开原生页；App 内底栏为 3 等宽（首页、片库、我的），离线文件仍在原生队列。网页 `handleShellAction` 在 App 内对 `open-downloads / open-mine / settings` 直接 `return`，不调用 `preventDefault / stopPropagation`，因此不会阻断注入层自身的点击监听（已由 `Tests/web-premium-review-fixes.test.mjs` 静态验证；安卓模拟器未安装，未做真机运行验证）。浏览器里底栏为四等宽，走网页版「我的」页与现有网页下载逻辑。
- **网页版「我的下载」**：`src/download-store.js` 用 IndexedDB 持久化用户授权的下载目录句柄与下载记录；重进页面自动恢复目录并列出已下载影片，点条目直接 `URL.createObjectURL(file)` 离线播放；未落盘的记录接入 `EpisodeDownloadQueue` 可从「我的下载」继续下载。详情下载入口点击时写入下载记录。
- 原有导航的 `.topbar.hbo-nav` / `.hbo-links` / `.tabbar` / `.tab` / `.tb-ico` / `.tb-label` / `data-action` / `data-pw-act` / `data-ios-act` 均保留，`check-web-native-deps` **109/109**。

## 片库页

- 「片库」链接 `/?cat=all`，复用现有 `?cat=` 分类浏览视图，无新增后端接口。
- 顶部筛选：全部（默认）/ 电视剧 / 动漫 / 综艺 / 电影 / 短剧，点击更新 `?cat=` 并即时刷新。
- 「短剧」沿用后端 `cat=tv` 结果，按 `kind === 'short_drama'` 前端过滤并分页（后端 `/api/list` 无 `short` 分类，未改 api）；首次加载缓存 33 部短剧，之后翻页零额外请求。

## 规范 v1 逐条自查表

| 条 | 要求 | 状态 | 说明 |
| --- | --- | --- | --- |
| 1 | 颜色 | 做到 | 设计变量集中在 `src/tokens.css`：`#0B0B0F` / `#16161C` / `#202028` / `rgba(255,255,255,.08)`，文字 `#FFFFFF / .68 / .45`，唯一强调 `#9B5CFF` 仅用于焦点、进度条、选中态；无金色/橙色/绿色/彩色角标/渐变按钮；头像改为单色 SVG 无渐变无彩色；`theme-color` 深色 `#0B0B0F` / 浅色 `#F5F5F7`；浅色仅换明度、同结构。片源画面自身颜色不计入界面。 |
| 2 | 字体 | 做到 | MiSans 变量字体子集 woff2（98 个按 unicode-range 分片，`font-display: swap`），回退 PingFang SC / Microsoft YaHei；可见文字经浏览器计算样式核验仅 12/14/16/20/28/48 与 400/500/600。 |
| 3 | 间距 | 做到 | 页边距 `max(16px, 4vw)`，rail 卡片间距 12px，右侧露出下一张卡；主要块级间距 8 的倍数；TV 安全区未改（本轮只做网页）。 |
| 4 | 图片 | 部分做到 | 16:9 横图优先（1094/2004 有 backdrop），无横图才用海报；卡片圆角 6，加载骨架 + 统一 SVG 占位；**片名 Logo 覆盖率 0%（见上）**，当前按规范回退文字标题，未改 api。 |
| 5 | 信息克制 | 做到 | 海报卡无更新集数/热度/年份角标，仅少数新片有极小「新」；标题与一行信息仅在悬停/聚焦显示；本周更新日期条无「N 部」；详情页仅 Logo/标题、一行元信息、两行可展开简介、按钮，演员在简介展开后；旧「导演/主演/简介」表格已移除。 |
| 6 | 按钮 | 做到 | 主按钮白底黑字「播放」，次按钮「加入片单」「下载」直接可见；换源/投屏/分享收进「⋯ 更多」；TV 详情页不在本轮范围。 |
| 7 | 线路（最重要） | 做到 | 首页与详情页无线路标签；「已自动切换到…」「线路不可用」提示在展示层隐藏；仅全部线路失败时显示统一错误 +「换一条线路」按钮；手动换线在播放器设置菜单，名称统一「线路 N · 1080P/4K/高清」；详情「更多 → 换源」点击后通过原播放器 `#lineList .pl-line[data-line]` 触发真正切线；倍速「1.00」不常驻。选线/自动切线/进度逻辑未改。 |
| 8 | 播放器控制栏 | 做到 | 仅保留播放/暂停、进度、时间、下一集、设置（倍速/线路画质/弹幕）、全屏；音量/画中画/网页全屏/常驻线路胶囊隐藏，原生依赖仍在 DOM；设置菜单里 `P2P 共享加速`、`画质增强`、`更多设置`、`1.00` 在展示层隐藏（播放器原逻辑未改）；提示统一在画面内左下角，toast 3 秒消失；TV 图标按钮不在本轮范围。 |
| 9 | 首页结构 | 做到 | hero 5 部、8 秒/张、600ms 渐隐；rail 顺序：继续观看、本周更新、大家都在看、电视剧、动漫、综艺、电影；进站弹窗改为首页顶部可关闭细横幅；「点击加载更多」改为骨架 + IntersectionObserver 自动加载；导航行已按最终方案更新；桌面隐藏底栏、仅 ≤1099px 显示四等宽底栏。 |
| 10 | 动效 | 部分做到 | 统一 200ms ease-out，卡片悬停 1.06 + 阴影，hero 600ms crossfade，遵守 `prefers-reduced-motion`；列表/图片淡入未逐卡单独实现（首屏用骨架过渡）。 |
| 11 | 禁止清单 | 做到 | 无打断式弹窗、彩色角标、表格式信息；可见界面无线路名/资源名/接口/「1.00」/错误码；同屏仅一个主按钮。播放流程自动化校验可见文本无技术词。 |

## 验收结果

- `npm run build` 通过；`node scripts/check-web-native-deps.mjs` **109/109**。
- `node --test Tests/web-premium-review-fixes.test.mjs`：**9/9 通过**。
- `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`：**471 通过 / 7 失败**。这 7 条失败名称与 main `736b984` 基线一致（见 `baseline-main-tests.log` 与 `current-main-test-run.log`），但基线 pass 数为 462，本分支新增 9 条返修专项测试均通过；不是声称全套零失败。
- 播放流程（桌面 1440 + 手机 390）：**38/38 通过**（首页→详情→播放→点画面暂停→按钮暂停→空格暂停→继续→全屏中暂停→换线→切集→详情下载入口可见；暂停后播放器始终可见；无技术提示）。
- 导航与片库：**22/22 通过**（顶栏/底栏文字、六个筛选、默认全部、各分类 URL 与结果、无报错）。
- 字号/字重审计：桌面与手机各 5 个核心页面可见文字全部落在规范允许集合内。
- 本地生产构建首屏出内容：桌面 1440 **1.48s**、手机 390 **1.30s**；CSS 合计 **388 KB**，MiSans 分片字体 **5.6 MB**（按字符范围按需加载）。
- 复审提交范围：`25decfd..ec164cc`（核心改动在 `25decfd` 与 `d5b726b`；其余提交补入截图、日志和报告）。请只读复核上述 review-fixes 测试与实现、完整回归/构建/109 项原生依赖结果、导航入口兼容和截图证据目录；尤其验证「更多→换源」真切线、浏览器「我的下载」持久化与实际离线播放、App 原生页事件优先级。指出任何仍不满足要求的问题及文件:行号。

## 截图与对照

- 目录：`evidence/web-premium/{desktop,mobile,light/desktop,light/mobile}/`（已随提交入库），共 14 个页面 × 4 组（深色/浅色 × 1440/390），含「片库」、手机「我的」、我的下载、桌面头像菜单、设置、登录弹窗、搜索层。
- 并排对照：`evidence/web-premium/compare/`（首页、片库、详情、播放器 vs HBO Max 公开参考页）。Netflix 官网对应页需登录/地区校验，未能取得可公开对照截图，故并排对比以 HBO Max 公开页为参照。
- App 内点「我的」→「下载」的安卓模拟器截图：本机未检测到 adb / Android SDK 模拟器，未执行；原生入口选择器与样式归属已按上文查证并保留。

## 待 Ken 确认

1. TMDB 片名 Logo 覆盖率 0%，是否扩 API/数据模型补 Logo 字段（本轮未动 api）。
2. 确认后我再合入 main、部署并做线上复测；当前未合入 main、未部署。
