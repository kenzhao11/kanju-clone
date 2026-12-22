# 阿噗影视网页版 HBO Max 风格改版 — 阶段 0 调研与设计

- **仓库 / 基线**：`kanju-clone`，从 `origin/main`（`0331236`，已包含 TV 版 `feat/tv-hbo-style`）新建 worktree
- **分支**：`feat/web-hbo-style`
- **阶段范围**：只调研、截图、设计；**未修改任何业务代码、后端、原生代码或测试**
- **结论**：Web 目前有 9 个页面/状态需要改版；原生依赖集中在播放页选集、播放器、首页搜索/日期条、设置入口和底部导航。阶段 1 应按“保留全部 ID/class/函数/路径，只改外观”的方式落地。

---

## 1. 原生依赖清单（改版红线）

> 依据：`ios/ZhuijuAI/WebViewController.swift`、`ios/ZhuijuAI/AppBootstrap.js`、`ios-shell/ZhuijuH5/WebViewController.swift`、`ios-shell/ZhuijuH5/AppBootstrap.js`、`android/app/src/phone/assets/app-bootstrap.js`、`android/app/src/phone/java/org/dpdns/zhuiju/PhoneActivity.java`。
> 机器可读版：`evidence/web-hbo-phase0/native-dependencies.json`。

### 1.1 必须保留的 ID

`#video`、`#player`、`#playHint`、`#epMore`、`#epGrid`、`#pwEpCount`、`#pwEpList`、`#pwEpGrid`、`#q`、`#days`、`#nextEpBtn`、`#pipBtn`、`#ppDownload`、`#btnDm`、`#btnDmSet`、`#dmBtn`、`#androidCastBtn`、`#lineSelect`、`#playTools`、`#lineBar`、`#settingsPanel`。

注入层还会创建/使用这些内部 ID（页面不能占用同名或删除注入层节点）：
`#iosDanmakuExpand`、`#iosDanmakuSettings`、`#iosSettingsSheet`、`#iosSettingsCard`、`#iosSettingsHead`、`#iosSettingsBody`、`#iosSettingsClose`、`#iosSettingAccount`、`#iosSettingSpeed`、`#kjSettingSpeed`、`#iosDlPage`、`#iosDlGrid6`、`#iosDlCount`、`#iosDlCell6-`、`#iosDlFree`、`#iosDlListBtn`、`#iosDlQuality`、`#iosOpenDownloaded`、`#iosMinePage`、`#iosMineBody`、`#iosMineUsage`、`#iosToast`。

### 1.2 必须保留的 class / 选择器

| 来源 | 关键选择器（全部保留原名） |
| --- | --- |
| iOS `WebViewController.swift` | `.ep`、`.ep.on`、`#video`、`video` |
| iOS `AppBootstrap.js` | `.ep`、`.ep.on`、`.pw-title`、`.detail-info h1`、`.ph-title`、`.ph-subtitle`、`.pw-caret`、`.pw-card-bg`、`.detail-poster img`、`.line.on`、`.pl-line.on`、`.pp-tabs`、`.pp-tab`、`.day.on`、`.tabbar .tab`、`.tb-label`、`.tb-ico`、`.ios-page`、`#pwEpList .ep`、`#pwEpGrid .ep`、`#epGrid .ep`、`#btnDm, #dmBtn`、`#pipBtn`、`#nextEpBtn` |
| Android `app-bootstrap.js` | 上述全部，加上 `#drawer`、`.drawer`、`.sb-links`、`.dm-input`、`.dm-layer`、`.danmaku-layer`、`.dm-list`、`.pw-cast`、`.ip-eprow .ip-epbody`、`.ios-dl-task-inner`、`#pwCast`、`#androidCastBtn` |
| iOS-shell `AppBootstrap.js` | `#player`、`#player video`、`#playTools`、`#playTools .dm-input`、`#lineBar`、`#settingsPanel`、`html[data-app-landscape]` |

**数据属性不能改名或删参数**：`data-action`、`data-ep`、`data-play`、`data-line`、`data-pw-act`、`data-pw-tab`、`data-setting-action`、`data-setting-toggle`、`data-theme-setting`、`data-dm-setting`、`data-dl-delete`、`data-dl-path`、`data-dl-command`、`data-ios-act`、`data-ios-cast`、`data-ios-mine-tab`、`data-show`。

**注入层还会按这些 class 做样式覆盖**（阶段 1 不要依赖同名 class 做冲突样式，尽量用外层新 class 或 CSS 变量）：
`.topbar`、`.page-head`、`.tabbar`、`.tabbar .tab`、`.tabbar .tab.center .tab-circle`、`.brand .brand-mark`、`.main`、`.pcard-link`、`.p-badge`、`.p-heat`、`.cat-list`、`.ccard`、`.ep-grid`、`.ep`、`.pp-tabs`、`.dm-layer`、`.dm-item`、`.days`、`.strip`、`.line-group`、`#playHint`、`.pp-hint`、`.ios-page`、`.ios-page .ip-eprow .ip-epbody`、`.ios-page .ios-dl-task-inner`。

### 1.3 必须保留的 window 函数 / 全局变量

**原生 → 网页调用**（名字、参数、行为都不能变）：
`window.__zhuijuStorage`、`window.__zhuijuPlayOnline`、`window.__zhuijuDownloads`、`window.__zhuijuDownload`、`window.__zhuijuOfflineProgress`、`window.__zhuijuPlayerNotice`、`window.__zhuijuOfflineSpeed`、`window.__zhuijuCastResume`、`window.__zhuijuHandleBack`、`window.__zhuijuOpenDownloads`、`window.__zhuijuMirroring`、`window.__zhuijuAndroidHost`、`window.__zhuijuAndroidNativeActions`。

**注入层内部/宿主约定**：
`window.__zhuijuIOSReady`、`window.__zhuijuAppReady`、`window.__zhuijuTestOrigin`、`window.__zhuijuAccessRedirecting`、`window.__zhuijuResolveRetryDelaysMs`、`window.__zhuijuCastPositionMs`。

### 1.4 必须保留的 URL 路径

- 页面路由：`/`、`/player/`、`/library/history/`、`/library/sessions/`、`/download/`、`/playlists/`
- 原生/注入层直接依赖：`/api`、`/api/`、`/api/list`、`/api/play`、`/api/user/progress`、`/playlists/`
- 网页现有接口（阶段 1 不改）：`/api/health`、`/api/lines`、`/api/show`、`/api/home-calendar`、`/api/home-feed`、`/api/danmaku`、`/api/comments`、`/api/auth/login`、`/api/auth/register`、`/api/auth/logout`、`/api/auth/me`、`/api/user/progress/bulk`、`/api/playback-result`
- 原生站点入口：`https://zhuiju.dpdns.org/`（iOS `Site.home`、Android `HOME`、iOS-shell `Site.home`）

### 1.5 原生行为对改版的约束

1. **选集**：`.ep` 的点击由注入层捕获，并读取 `data-ep` / `.ep.on`；选集按钮标签还会被用来校验集数。不能把 `.ep` 换成 `button.episode` 或改掉 `data-ep`。
2. **播放器**：`#video` 必须存在且是 `<video>`；`#player` 是 iOS-shell 横屏铺满的容器；`#playHint` 承载原生播放兜底提示；`#pipBtn` 承载画中画。
3. **播放页头部**：`.ph-title`、`.ph-subtitle`、`.pw-title`、`.pw-caret`、`.pw-card-bg` 被注入层读取/适配，不能删。
4. **设置入口**：`[data-action="settings"]`、`[data-setting-action]`、`[data-theme-setting]`、`[data-setting-toggle]`、`[data-dm-setting]`、`#iosDanmakuExpand` 必须保留。
5. **底部导航**：`.tabbar .tab`、`.tb-label`、`.tb-ico` 被 iOS 注入层用于替换中间「分享」图标和隐藏/调整标签，不能改结构名。
6. **搜索/日期条**：`#q`、`#days`、`.day.on` 被原生脚本读取；日期条重建后原生会恢复 `.day.on` 位置。
7. **下载/我的**：`[data-pw-act="dl"]`、`#ppDownload`、`[data-dl-delete]`、`[data-dl-path]`、`[data-dl-command]` 以及 `.ios-page` 内节点不能改名。

---

## 2. 页面清单与现状截图

本地用独立无头 Chrome 对 `http://127.0.0.1:5199/` 的 `origin/main` 页面截图；桌面 1440×900、手机 390×844。截图均为游客态/本地静态片库，未登录、未使用测试账号或主账号。

| 页面 | 路由 / 触发状态 | 现状桌面截图 | 现状手机截图 | 阶段 1 外观目标 |
| --- | --- | --- | --- | --- |
| 登录门 | `/` + 登录弹窗（`[data-action="login"]`） | `current-desktop-login.png` | `current-mobile-login.png` | 深色玻璃弹窗、白色主按钮、金色焦点/提示 |
| 首页 | `/` | `current-desktop-home.png` | `current-mobile-home.png` | 左导航 + 大 hero + 白色主按钮 + 横向卡片 |
| 分类 / 搜索 | `/?cat=tv` / 输入关键词后结果 | `current-desktop-category.png`、`current-desktop-search.png` | `current-mobile-category.png`、`current-mobile-search.png` | 统一网格/筛选 chip、卡片 hover/focus |
| 详情 / 选集 | `/player/?id=...`（当前 Web 没有独立详情路由，详情与选集在播放页右侧/下方） | `current-desktop-detail.png` | `current-mobile-detail.png` | 大标题 + 背景渐变 + 线路/选集 chip |
| 播放页外层 | `/player/?id=...` | `current-desktop-player.png` | `current-mobile-player.png` | 黑色舞台 + 玻璃控制条 + 右侧玻璃信息面板 |
| 历史 | `/library/history/` | `current-desktop-history.png` | `current-mobile-history.png` | 深色列表卡片 + 金色进度/焦点 |
| 下载 | `/download/` | `current-desktop-download.png` | `current-mobile-download.png` | 统一卡片、圆角、按钮层级 |
| 片单 | `/playlists/` | `current-desktop-playlists.png` | `current-mobile-playlists.png` | 统一卡片/空状态 |
| 设置 | 任意页设置面板（`[data-action="settings"]`） | `current-desktop-settings.png` | `current-mobile-settings.png` | 深色玻璃/卡片分组、白色选中态 |
| 会话记录（补充） | `/library/sessions/` | 未单独截图 | 未单独截图 | 沿用历史页视觉 token |

截图目录：`evidence/web-hbo-phase0/`。  
说明：`detail` 与 `player` 是同一路由的两种观察状态；阶段 1 不新增路由，只改现有 DOM/CSS 的视觉。

---

## 3. HBO Max 风格设计稿

### 3.1 设计来源

TV 版参考文件：
- `android/app/src/tv/java/org/dpdns/zhuiju/TvHboTheme.kt`（颜色、字号、圆角、间距、动效）
- `android/app/src/tv/java/org/dpdns/zhuiju/TvHboComponents.kt`（按钮、卡片、进度条、对话框、焦点缩放）
- `TvHomePage.kt`、`TvDetailPage.kt`、`TvPlayerPage.kt`（首页 hero、详情、播放器布局）
- TV 实机参考图：`evidence/hbo-shots/home-final.png`、`detail-final.png`、`player-controls-final.png` 等

### 3.2 CSS 变量（已落地到原型 `evidence/web-hbo-phase0/prototype/tokens.css`）

```css
:root {
  /* 颜色 */
  --hbo-bg: #08080C;
  --hbo-surface: #121218;
  --hbo-surface-elevated: #1B1B23;
  --hbo-surface-glass: rgba(20, 20, 27, .92);
  --hbo-glass-border: rgba(255, 255, 255, .18);
  --hbo-scrim: rgba(0, 0, 0, .72);
  --hbo-text: #FFFFFF;
  --hbo-text-secondary: #C8C8CD;
  --hbo-text-tertiary: #96969E;
  --hbo-accent: #FFD678;
  --hbo-outline: rgba(255, 255, 255, .22);
  --hbo-divider: rgba(255, 255, 255, .14);
  --hbo-button-rest: rgba(255, 255, 255, .20);
  --hbo-poster-placeholder: #17171E;
  --hbo-focus-bg: #FFFFFF;
  --hbo-focus-text: #08080C;

  /* 圆角 */
  --hbo-radius-sm: 6px;
  --hbo-radius-md: 10px;
  --hbo-radius-lg: 16px;
  --hbo-radius-xl: 24px;
  --hbo-radius-pill: 999px;

  /* 间距 */
  --hbo-space-xxs: 4px;
  --hbo-space-xs: 8px;
  --hbo-space-sm: 12px;
  --hbo-space-md: 16px;
  --hbo-space-lg: 24px;
  --hbo-space-xl: 32px;
  --hbo-space-xxl: 44px;

  /* 动效与阴影 */
  --hbo-focus-scale: 1.08;
  --hbo-button-focus-scale: 1.06;
  --hbo-focus-duration: 150ms;
  --hbo-hero-fade: 500ms;
  --hbo-nav-expand: 200ms;
  --hbo-shadow-focus: 0 12px 32px rgba(0, 0, 0, .45);
  --hbo-shadow-dialog: 0 32px 80px rgba(0, 0, 0, .55);
}
```

### 3.3 组件规范

- **字体**：无衬线系统字体栈（`-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`）；大标题/hero 使用超粗字重、紧字距；正文 15px/1.7，辅助文字 12px。
- **按钮**：
  - 主按钮：白底黑字、全圆角 pill、`padding: 12px 22px`，hover/focus 放大 1.06、加 `--hbo-shadow-focus`。
  - 次按钮：半透明白 20% 底 + `--hbo-outline` 边框，白字；hover/focus 变白底黑字。
  - 紧凑 chip：全圆角、1px 描边；选中态白底黑字（TV 版 `HboFocusButton` 的 `selected` 行为）。
- **卡片**：
  - 海报卡 2:3，圆角 10px，边框 `--hbo-divider`；hover/focus 放大 1.08 + 白色 2px 焦点边 + 阴影。
  - 继续观看卡 16:9，底部 4px 白色进度条。
  - 卡片标题 13px/1.35，辅助信息 11px `--hbo-text-tertiary`。
- **玻璃面板**：`--hbo-surface-glass` + `--hbo-glass-border`，圆角 24px，阴影 `--hbo-shadow-dialog`；用于播放器右侧信息、设置/登录弹窗。
- **焦点/悬停**：沿用 TV 的 150ms 过渡；`scale` 1.08（卡片）/1.06（按钮）；焦点边框白色；`prefers-reduced-motion` 下关闭缩放。
- **导航**：桌面左侧 248px 深色 rail（对应 TV 展开态导航，保留网页侧栏信息）；手机顶部栏 + 底部 72px 玻璃 tabbar；所有原导航项保留。
- **播放器**：黑色舞台 + 顶部玻璃 pill（倍速/清晰度）+ 底部渐变控制条；进度条 4px 白色，控制按钮用 `--hbo-button-rest` 圆形/胶囊；右侧信息面板在桌面并列，手机堆叠到下方。

### 3.4 原型与效果图

静态原型（可直接打开预览）：
- `evidence/web-hbo-phase0/prototype/tokens.css`
- `evidence/web-hbo-phase0/prototype/proto.css`
- `evidence/web-hbo-phase0/prototype/home.html`
- `evidence/web-hbo-phase0/prototype/detail.html`
- `evidence/web-hbo-phase0/prototype/player.html`

手机 + 桌面合并效果图：
- 首页：`evidence/web-hbo-phase0/design-home-both.png`
- 详情 / 选集：`evidence/web-hbo-phase0/design-detail-both.png`
- 播放页外层：`evidence/web-hbo-phase0/design-player-both.png`

单独尺寸图：`design-{home,detail,player}-{desktop,mobile}.png` 与 `design-*-viewport.png`。

---

## 4. 阶段 1 改动范围与实施顺序

### 4.1 可以改

- 样式：`src/styles.css`、`src/styles-settings.css`、`src/styles-player.css`（只改外观）
- 模板结构：`src/shell.js`、`src/pages/home.js`、`src/pages/history.js`、`src/pages/download.js`、`src/pages/playlists.js`、`src/settings-panel.js`
- 图标与入口：`src/icons.js`、`index.html`

### 4.2 不要碰

- `src/pages/player.js` 的播放、选线、进度、自动下一集逻辑（播放页只改 CSS 和按钮外观；优先不改 `player.js` 的 JS）
- `src/player-policy.js`、`src/player-ctrl.js`、`src/runtime.js`、`src/api.js`、`src/auth.js` 的逻辑
- `src/catalog.gen.js`、`worker/` 后端
- 开发二正在 `perf/instant-play-s1` 修改的文件；每天 rebase 一次 `main`，冲突不确定先问，不覆盖开发二改动

### 4.3 实施顺序建议

1. 在 `styles.css` 顶部新增 `--hbo-*` token（不删除旧变量），先做全局背景、文字、按钮、卡片、侧栏/顶部/底部导航。
2. 改 `shell.js` 模板结构：仅调整 class/包裹层/图标，保留所有原生依赖的 ID/class/data-*；不改登录、抽屉、设置绑定逻辑。
3. 首页 `home.js`：只改模板和卡片/日期条/搜索框外观；保留 `#q`、`#searchForm`、`#days`、`.day.on`、`.pcard` 等。
4. 历史/下载/片单/设置：改模板和样式，保留 `[data-action]`、`[data-pw-act]`、`[data-setting-*]`。
5. 播放页：只改 `styles-player.css` 和按钮外观；保留 `#player`、`#video`、`#playHint`、`.ep`/`.ep.on`、`.pl-*`、`#pipBtn`、`#nextEpBtn` 等。
6. 用脚本逐项检查原生依赖；再跑构建、Node 测试、本地预览截图和冒烟。

### 4.4 阶段 1 验收对应

1. `npm run build` 通过。
2. `node --test ios/Tests/*.test.mjs Tests/*.test.mjs` 与 `main` 一致（已知 7 个失败，不能多）。
3. 每页改前/改后桌面 1440 + 手机 390 截图。
4. 用 `tvtest` 测试账号做功能冒烟：登录 → 搜一部剧 → 播放 → 切集 → 倍速 → 全屏 → 退出看历史进度；不使用主账号。
5. 原生依赖清单逐项自动检查（建议脚本检查 `native-dependencies.json` 中 mustPreserve 的 ID/class/属性/全局函数/路径）。
6. 找审核开发开新线程审核。

---

## 5. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 改了 `.ep`/`.ep.on`/`data-ep` | iOS/Android 点击选集、原生下载、进度校验失效 | 保留原 DOM 结构；只加外观 class；用脚本检查 |
| 删了 `.ph-title`/`.pw-title`/`.pw-caret`/`.pw-card-bg` | 注入层读取标题/背景失败，原生全屏/下载页异常 | 保留这些 class 和层级；仅改样式 |
| 改了 `#player`/`#video`/`#playTools`/`#lineBar`/`#settingsPanel` | iOS-shell 横屏铺满、原生全屏、画中画、线路/设置面板失效 | 不改 ID；播放器外观用 CSS 覆盖 |
| 改了 `.tabbar .tab`/`.tb-label`/`.tb-ico` | iOS 注入层替换图标/隐藏标签失败 | 保留结构名，只改样式和图标内容 |
| 改了 `[data-action="settings"]` 等 data 属性 | 原生设置面板/主题切换/下载入口失效 | 保留全部 data-*；新增外观 class 不替换 |
| 注入层 CSS 带 `!important`（`.topbar`、`.page-head`、`.tabbar`、`.pcard-link` 等） | 网页新样式在 App 内被覆盖或与原生样式冲突 | 不依赖同名覆盖；App 内用原生注入样式兜底；必要时后续单独协调注入层 |
| 网页浅色主题与 TV 暗色冲突 | 浅色主题对比度差或功能丢失 | 保留主题切换；用同一 token 映射浅色变量，阶段 1 检查深/浅/自动三态 |
| 桌面侧栏信息较多，TV 是窄 rail | 统一视觉与保留功能冲突 | 保留侧栏全部功能，收窄为 248px 深色 rail；不删除账号/快捷入口 |
| 底部 tabbar 固定定位在长页截图/真机安全区问题 | 内容被遮挡、iPhone 底部安全区 | 保留 `.tabbar`，加 `padding-bottom: env(safe-area-inset-bottom)`；阶段 1 真机/模拟器复验 |
| `backdrop-filter` 性能 | iOS WebKit 滚动掉帧 | 优先半透明纯色/渐变；沿用注入层已关闭 backdrop-filter 的性能策略 |
| 每天 rebase 冲突 | 覆盖开发二 `perf/instant-play-s1` 改动 | 只改允许文件；冲突不猜，先问；rebase 后重跑构建/测试/截图 |

---

## 6. 阶段 0 交付物

- 本文件：`阶段0_web-hbo.md`
- 原生依赖机器可读清单：`evidence/web-hbo-phase0/native-dependencies.json`
- 现状截图：`evidence/web-hbo-phase0/current-{desktop,mobile}-*.png`
- 设计原型：`evidence/web-hbo-phase0/prototype/{tokens.css,proto.css,home.html,detail.html,player.html}`
- 设计效果图：`evidence/web-hbo-phase0/design-{home,detail,player}-both.png`

阶段 0 完成后停止，等确认后再进入阶段 1。
