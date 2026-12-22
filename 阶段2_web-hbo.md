# 阿噗影视网页版 HBO Max 风格改版 — 阶段 2（首页 / 详情页重排）

- **分支**：`feat/web-hbo-style`（基于 `origin/main` `0331236`，阶段 1 提交 `2d1bf7b` 之后）
- **本轮范围**：只做首页与详情/播放页的结构重排；历史 / 下载 / 片单 / 设置等页面留到 Ken 确认后再做
- **状态**：**未合并 `main`、未部署**；未改 `src/pages/player.js`（0 行改动）、`player-policy.js`、`player-ctrl.js`、`runtime.js`、`api.js`、`auth.js`、`worker/`、任何原生或注入脚本、后端

---

## 1. 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/shell.js` | 新增 `hboTopbar()`：桌面透明顶部导航（logo / 首页·短剧·历史·片单 / 搜索图标 + 头像）；`shell({ hbo: true })` 不再渲染左侧栏和右上胶囊导航；头像下拉复用 `sidebarInner()`，保留账号、主题三态、成长、扫一扫/分享/通知/APP、历史/收藏、游客提示、登录退出；`bindShell` 增加账号下拉、搜索层开合、滚动变黑 |
| `src/pages/home.js` | 首页结构重排：70vh 全宽 hero 5 部轮播、继续观看横版卡、本周更新日期 rail、大家都在看/电视剧/动漫/综艺/电影 rail、搜索层（`#q`、快速/智能、热门词、推荐输入）、账号下拉入口；保留 `#q`/`#searchForm`/`#days`/`.day.on`/搜索与浏览逻辑 |
| `src/player-hbo.js`（新增） | 详情页模板层：把 player.js 已渲染的 `.pw-detail-bg`、`.pw-card`、`#pwGrid`、`.pw-side`、`#pwRelated` 重排为 HBO 式 hero + Tab + 剧集卡片 + 更多推荐；新增「播放」「加入片单」展示按钮；不触碰播放/选线/进度逻辑 |
| `player/index.html` | 增加详情态自动播放守卫（不带 `v=live` 时先停在详情，点播放/选集后放行）和 `player-hbo.js` 入口；仍加载原 `player.js` |
| `src/styles.css` | 追加 Stage 2 首页样式：顶部导航/账号下拉/搜索层/全宽 hero/rail/横版继续观看/日期条/浏览网格/深浅主题/手机适配；覆盖注入层 `.topbar` 的 `!important` 背景 |
| `src/styles-player.css` | 追加 Stage 2 详情页样式：全宽 hero、大标题/按钮、剧集/更多推荐 Tab、剧集大卡片、播放中顶部全宽播放器 + 右侧选集栏；保留原 `.pw-tabs`/`#pwEpList`/`#pwEpGrid`/`#pwEpCount`/`#pwCast` |
| `scripts/check-web-native-deps.mjs` | 把 `src/player-hbo.js` 与 `player/index.html` 纳入检查文本；检查项仍为 **109/109** |

**未改**：`src/pages/player.js` 任何一行（模板也通过 `player-hbo.js` 外部重排，不需要改 player.js 模板）；`src/shell.js` 的 `posterCard` 只把卡片链接从 `&v=live` 改为详情地址（播放按钮/继续观看仍带 `v=live`）；`src/pages/player.js` 的启动逻辑、`src/shell.js` 的侧栏数据源、原生/注入脚本全部未动。

---

## 2. 片库横版图 / 剧照字段调查

- 本地片库 `src/catalog.gen.js` 共 2004 部，其中 **1094 部有 `backdrop` 字段**（横版剧照，实测 860×484 WebP 等），且 `backdrop` 与竖版 `poster` 不同；其余没有横图。
- 后端 `/api/show?id=` 返回 `backdrop`；`/api/home-feed` 的 row 条目只返回 `poster`，不含 `backdrop`。
- **没有新增后端接口**：首页 hero 先用 `hot` 前 5 部的真实数据渲染，随后对 5 部调用现有 `/api/show?id=` 补充 `backdrop` 与简介（已有接口，并发 5 个请求）；详情页也通过现有 `/api/show` / 本地 catalog 取 `backdrop`。
- **降级**：`backdrop` 为空或加载失败时，hero 自动切到「右侧放大竖版海报 + 左侧渐变」构图（`.poster-composition`）；详情页保留 poster 作为背景，不会出现纯色块。这个限制已写入本报告。
- hero 首张图 `loading="eager"`，其余 slide 和所有 rail 海报 `loading="lazy"`，并保留 `onerror` 占位 SVG 回退。

---

## 3. 首页实现要点

- **去掉桌面左侧旧侧栏**：首页 `shell({ hbo: true })` 不渲染 `.sidebar`、`.navpill`；账号、主题、成长、扫一扫/分享/通知/APP、历史/收藏、游客提示、登录退出全部收进右上角头像下拉（`#hboAccount`）。`#drawer`、`.sb-links` 等兼容节点仍在。
- **顶部透明导航**：左 logo「阿噗影视」，中 首页 / 短剧 / 历史 / 片单，右 搜索图标 + 头像；初始透明叠在 hero 上，`.main` 滚动超过 24px 后加 `.scrolled` 变黑；手机只显示 logo + 搜索 + 头像，底部 `.tabbar` 保留。
- **全宽 hero 轮播**：占首屏 70vh（桌面 520–820px，手机 66vh）；5 部来自 `hot` 前 5，自动每 6.5s 切换，支持左右箭头和圆点；左下角标题 + 元信息 + 一句简介 +【立即观看】【详情】；底部渐变融入黑色。
- **内容行 rail**：继续观看（横版 16:9 卡 + 进度条）、本周更新（`#days` / `.day.on` 日期 chip，点击日期切换下方 `#weekStrip` rail）、大家都在看、电视剧、动漫、综艺、电影。每行标题 + 左右翻页按钮 + 「查看全部」；桌面卡片宽 178px（约 6–7 张/行），手机 132px 横滑。原四列分类块 `.cats` 已移除。
- **搜索**：点顶栏搜索图标打开搜索层，`#q` 保留；快速/智能、热门影片、推荐输入都在搜索层内，不再占首页大块位置；搜索结果/分类浏览复用原 `openBrowse` 逻辑。
- **手机**：顶栏 logo + 搜索 + 头像；hero 全宽大图；日期条单行横滑并保留当天自动滚入可见；rail 横滑；底部 tabbar 保留。

## 4. 详情 / 播放页实现要点

- **同一路由、同一 `#player` / `#video`**：未新增路由；`player-hbo.js` 在 `player.js` 渲染完成后只移动已有 DOM 节点、加展示按钮和样式类。
- **未播放时**：全宽 `backdrop` hero + 大标题（`.pw-title`）+ 元信息（`.pw-meta`）+【播放】【加入片单】【换源】【投屏】【下载】【分享】+ 导演/主演/简介；下方 Tab「剧集 / 更多推荐」；剧集用 168px 起的大卡片网格（不是一行小 chip）；`#pwRelated` 保留为更多推荐 rail。
- **点播放后**：`#player.is-playing` 触发 `.hbo-detail.is-playing`；播放器在顶部全宽显示，桌面右侧保留选集栏（`.pw-side`），移动端上下堆叠；原 `.pw-tabs`（选集/投屏）和 `#pwCast` 行为保留。
- **详情态不自动播放**：`player/index.html` 里的展示守卫在 URL 不带 `v=live` 时拦截首次 `play` 事件并暂停；点击「播放」/剧集后放行。`v=live` 链接（立即观看、继续观看、历史续播）不拦截。
- **原生依赖**：`.pw-title`、`.pw-caret`、`.pw-card-bg`、`#pwEpCount`、`#pwEpList .ep`、`#pwEpGrid .ep`、`.pw-tabs`、`.pw-acts`、`[data-pw-act]`、`[data-pw-tab]`、`.pw-side`、`.pw-grid`、`.pw-stage` 等全部保留在 DOM 中；`player.js` 0 行改动。

---

## 5. 验收结果（本轮）

### 5.1 构建与检查

- `npm run build`：**通过**（Vite 5.4.21，35 modules transformed）。
- `node scripts/check-web-native-deps.mjs`：**109/109 passed**。
- `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`：**446 通过、7 失败**（总 453）；7 项与 `main` 已知失败一致（Windows 无 symlink 权限的 `coverPathGuard` 5 项、`downloadQueue` 旧用例、legacy HLS 路径），没有新增失败。
- 未运行 Android/iOS 真机或模拟器；本轮只做网页预览 + 静态原生依赖检查（Android 注入层实测见阶段 1，本轮新顶部导航的注入覆盖已按阶段 1 的方式用更高优先级 `!important` 写在 `src/styles.css`，待 Ken 确认后全套验收再在 Android 模拟器复测）。

### 5.2 交互冒烟（本地生产构建预览，Chrome 1440×900 / 390×844）

- hero 5 张 slide，自动轮播 6.5s 后从 0 → 1；点下一部生效；点圆点回到第 1 部。
- 首页滚动 `.main` 560px 后 `.hbo-nav` 增加 `.scrolled`，背景变为 `rgba(8,8,12,0.98)`；顶部初始透明。
- 账号下拉可开合，包含主题三态、账号、成长、扫一扫/分享/通知/APP、历史/收藏、游客提示、登录退出。
- 点不同日期 chip，`.day.on` 切换，`#weekStrip` 重新渲染。
- 搜索图标可打开搜索层；`#q` 输入/提交/热门词沿用原逻辑。
- 用本地 `kj-history` / `kj-progress` 模拟一条观看记录：继续观看 rail 显示横版卡 + 进度条 + 第 2 集 5:20 · 27%。
- 详情页初始 `.pw-stage` 隐藏、hero 显示、`#video.paused === true`；点击「播放」后 `.pw` 变为 `hbo-detail is-playing`、`#video.paused === false`、旧错误状态被清空、播放器顶部全宽 + 右侧 360px 选集栏。
- 详情页点「更多推荐」Tab 滚动到 `#pwRelated`（scrollTop 0 → 435）。

### 5.3 截图与对照

目录：`evidence/web-hbo-stage2/`

- 本轮要求 3 张：
  - `home-desktop-1440.png`：首页桌面 1440×900（深色默认，真实片库数据）
  - `home-mobile-390.png`：首页手机 390×844
  - `detail-desktop-1440.png`：详情页桌面 1440×900（《尚公主》，真实 backdrop + 40 集）
- 与 HBO Max 官网并排对照：
  - `compare-home-desktop.png`（左：阿噗首页 1440；右：HBO Max 官网 Shows 页）
  - `compare-home-mobile.png`（左：阿噗手机首页；右：HBO Max 官网 Shows 页桌面参考）
  - `compare-detail-desktop.png`（左：阿噗详情页；右：HBO Max 官网 The Last of Us 详情页）
- 官网参考原图在 `reference/`：
  - `hbo-shows-listing.png`（`https://www.hbomax.com/shows`，2026-12-22 通过 Firecrawl 代理截取，1920×1080）
  - `hbo-home-landing.png`（`https://www.hbomax.com/`，1920×1080）
  - `hbo-show-detail-legal-modal.png` / `hbo-show-detail-us-legal-modal.png`（`https://www.hbomax.com/gb/en/show/93ba22b1-...` 与 `/thelastofus`，1920×1080）
  - **说明**：内置浏览器直接访问 hbomax.com 返回 403（地区限制），改用 Firecrawl 代理取得公开页截图；HBO Max 流媒体首页需登录，未登录公开页以 Shows 页作版式参考；详情页被官网 Legal Terms and Privacy 地区同意弹层遮挡，弹层无法在无头会话中关闭，背景/底部按钮仍可作对照。
- 额外验证截图（`extra/`）：`home-light-1440.png`（浅色主题）、`home-scrolled-1440.png`（滚动后顶部变黑 + 继续观看/本周更新/大家都在看）、`home-account-1440.png`（头像下拉）、`detail-mobile-390.png`。

### 5.4 之前 4 个小问题

1. **分类行竖排**：旧四列分类块 `.cats` 已删除，改为独立横向 rail（大家都在看/电视剧/动漫/综艺/电影）。
2. **手机顶栏图标**：手机顶栏改为 logo + 搜索图标 + 头像，不再只有汉堡/主题/设置。
3. **浅色青绿日期**：浅色主题日期 chip 改用 `--hbo-focus-bg` / `--hbo-text` / 金色 `--hbo-accent`，不再使用青绿；`home-light-1440.png` 可见。
4. **空白海报**：所有海报保留真实 URL + `onerror` 占位 SVG 回退；卡片有占位背景；`loading="lazy"` 保留，hero 首张 eager。截图脚本等待图片加载/解码后拍摄，最终截图中无空白卡。

---

## 6. 待 Ken 确认

- 请先看 `compare-home-desktop.png`、`compare-home-mobile.png`、`compare-detail-desktop.png` 三张并排对照。
- 本轮**停在这里**：未合并 `main`、未部署；历史 / 下载 / 片单 / 设置页、Android 注入层复测、iOS 真机验收、生产账号冒烟留到 Ken 点头后继续。
