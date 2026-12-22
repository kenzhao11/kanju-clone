# 阿噗影视网页版 HBO Max 风格改版 — 阶段 3（细节返修 + 其余页面铺开）

- **分支**：`feat/web-hbo-style`（基线阶段 2 `1cf3b34`）
- **状态**：已提交并推送分支，待审核开发审核；**尚未合入 `main`、尚未部署**
- **未动**：`src/pages/player.js` 0 行；`player-policy.js`、`player-ctrl.js`、`runtime.js`、`api.js`、`auth.js`、`worker/`、原生/注入脚本、后端均未改；注入层自绘的 `#iosDlPage` / `#iosMinePage` / `#iosSettingsSheet` 本轮未动

---

## 1. 本轮 4 处细节返修

1. **hero 圆点与「本周更新」标题挤在一起**
   - 去掉 `.hbo-rows` 的负 margin（原 `margin-top:-56px`），改为 `margin-top:0; padding:10px 0 72px`；圆点保持在 `.hbo-hero` 内部（`bottom:30px`），手机 `bottom:16px`。
   - 首页滚动截图 `extra-home-scrolled.png` 中圆点位于 hero 底部，下方 rail 标题不再重叠。
2. **滚动后 rail 标题被顶栏盖住**
   - 同样移除负 margin，并在 `.rail` 增加 `scroll-margin-top:84px`、`.main` 增加 `scroll-padding-top:84px`；滚动到 560px 时「继续观看」标题完整显示在顶栏下方（`extra-home-scrolled.png`）。
3. **详情页「投屏」出现两次**
   - 详情页未播放态的 `.pw-tabs`（选集/投屏 chip 行）改为 `display:none !important`，**DOM 与 `data-pw-tab` 全部保留**；hero 保留唯一「投屏」按钮。hero 按钮仍调用原 `[data-pw-tab="cast"]` 的点击行为，投屏 pane 注入「‹ 返回剧集」按钮（点击隐藏的 `[data-pw-tab="eps"]`）。
   - App 内投屏确认：Android 注入层会隐藏 `[data-pw-act="cast"]` / `[data-pw-tab="cast"]` / `#pwCast`，并在播放器控制栏创建 `#androidCastBtn`；iOS 注入层用 `#btnDmSet` 改造成 `#iosCastButton`。本轮在 Android 模拟器实测 `#androidCastBtn` 仍在 DOM 且 `display:grid`，不依赖 `.pw-tabs` 的可见性。
4. **手机 hero 简介最多 2 行**
   - `.hero-desc` 保留 `-webkit-line-clamp:2`，手机再加 `line-clamp:2` 与 `max-height: calc(1.65em * 2)`；`mobile/home.png` 已核对为 2 行截断。

---

## 2. 其余页面统一 HBO 版式

| 页面 | 改动 |
| --- | --- |
| 历史 `/library/history/` | 改用 `shell({hbo:true})` 顶栏；大标题「播放历史」+ 副标题 + 数量；历史条目改为响应式卡片网格（缩略图/标题/集数进度/进度条），保留 `#filter`、`#historyCount`、空状态登录 CTA |
| 会话记录 `/library/sessions/` | 顶栏 + 大标题「会话记录」+ 计数/本机 chip；搜索条与空状态卡片 |
| 片单 `/playlists/` | 顶栏 + 大标题「片单」；片单 Tab、我的收藏卡、新建片单、空状态登录 CTA 全部套用 HBO 卡片/按钮 |
| 下载 `/download/` | 顶栏 + 大标题「阿噗影视应用下载」；6 张客户端卡片改为 HBO 卡片网格（桌面 3 列 / 手机 1 列），保留所有 `data-dl` 按钮 |
| 设置面板 | 沿用阶段 1 的 HBO token 卡片/白黑主按钮；顶栏/头像入口不改；修复打开设置面板时头像下拉仍留在背后（打开设置/登录前先关闭下拉） |
| 登录弹窗 | 沿用 HBO 深色玻璃 + 白色主按钮，浅色主题走同一 token；`login.png` 已覆盖桌面/手机/浅色 |
| 搜索层 | 顶栏搜索图标展开搜索层；深色/浅色截图覆盖桌面/手机；`#q`、快速/智能、热门词、推荐输入保留 |
| 浅色 / 自动主题 | 新增浅色覆盖压掉旧青绿强调（历史空态按钮、下载徽标/图标、搜索框焦点与发送按钮等），统一到 `--hbo-accent` 金 / `--hbo-focus-bg` 黑；自动主题验证系统浅色→`light`、系统深色→`dark` |
| 离线/接口失败兜底 | 首页 `applyFeed` 在 `/api/home-feed` 不可用且本地 catalog 兜底时，生成 7 天「本周更新」日历（真实 catalog 数据），避免 Android 模拟器无法访问 API 时本周更新为空 |

---

## 3. 验收结果

### 3.1 构建与测试

- `npm run build`：**通过**。
- `node scripts/check-web-native-deps.mjs`：**109/109 passed**。
- `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`：**451 通过 / 7 失败**（总 458）；7 项仍为 `main` 旧失败（`coverPathGuard` 5 项 Windows 无 symlink 权限、`downloadQueue` 旧用例、legacy HLS 路径）。
- 新增 `Tests/web-hbo-stage2-contract.test.mjs` 5 条：hero 圆点位置/负 margin、手机简介 2 行、详情 `.pw-tabs` 保留但视觉隐藏、`player.js` 未改逻辑、四个子页面使用 HBO 顶栏；5/5 通过。

### 3.2 网页截图（生产构建，Chrome 1440×900 / 390×844）

目录：`evidence/web-hbo-final/`

- `desktop/`：`home`、`detail`、`history`、`download`、`playlists`、`sessions`、`search`、`settings`、`login`；额外 `extra-home-scrolled`、`extra-account`、`extra-detail-playing`。
- `mobile/`：同样 9 个页面/状态。
- `light/`：同样 9 个页面/状态 + `auto-light-home.png`；自动主题深色也通过 `data-theme=dark` 断言（未单独截图）。
- 首页 hero 首张实图加载，其余 4 张在轮播/预加载时再加载；详情页 `回到剧集` 按钮保留在 `#pwCast`，播放态隐藏。

### 3.3 安卓注入层模拟器实测

- 临时复制工程 `C:/Users/kenzh/AppData/Local/Temp/kanju-android-previewtest`（包名 `org.dpdns.zhuiju.previewtest`，仅把首页指向本地 `http://127.0.0.1:5199/`），AVD `web-hbo-preview-test`，adb 序列 `emulator-5554`，`adb reverse tcp:5199 tcp:5199`。
- 截图在 `evidence/web-hbo-final/android/`：
  - `home.png`：顶栏注入的品牌 logo / 搜索 / 头像、hero、本周更新日期条、rail、底部 tabbar 正常；注入层未压坏新布局。
  - `detail.png`：hero、大标题、按钮、剧集大卡片、剧集/更多推荐 Tab 正常；Android 注入隐藏 hero 投屏按钮与 `.pw-tabs`，页面无重复投屏。
  - `player.png`：播放态顶部全宽播放器 + 下方选集栏（手机堆叠）；`#player.is-playing`、视频在播（3s 时 paused=false, currentTime≈2.2s）。
  - `history.png`：顶栏 + 大标题 + 搜索条 + 空状态卡片正常。
- **实测限制**：模拟器无法访问正式 `kanju-api`（连接超时），首页/详情/历史使用本地 catalog 兜底的真实片库数据；播放截图使用本地测试视频 + 临时 mock `/api/play`（模拟器无正式登录会话），仅用于验证注入层下的播放器布局与 `is-playing` 切换，不代表线上片源播放。`#androidCastBtn` 在播放器 DOM 中存在且 `display:grid`。

### 3.4 性能（`evidence/web-hbo-final/perf/perf.json`）

方法：生产构建本地 `vite preview`，headless Chrome 1440×900，屏蔽外部请求，5 次取中位数；对比基线为 `origin/main` 构建。

| 指标 | 改前（main） | 改后（本分支） |
| --- | --- | --- |
| 首页核心 JS（home+shell+data+styles+watch-history） | 84,958 B | 99,068 B（+14,110 B ≈ +13.8 KiB） |
| CSS 三份合计（styles+player+settings-panel） | 134,379 B | 225,392 B（+91,013 B ≈ +88.9 KiB） |
| 首张卡片出现（中位数，5 次） | 373 ms | 316 ms |
| FCP（中位数，5 次） | 172 ms | 108 ms |

说明：本地测量波动较大（改后首卡 303–600ms、改前 308–699ms）；改后首页仅在首屏加载 hero 首图，其余 4 张延迟到轮播/预加载时加载，未观察到首页比 main 明显变慢。CSS 增量主要来自首页/详情/子页面/浅色主题/设置与搜索层全套样式。

---

## 4. 待审核 / 下一步

- 送审核开发新线程审核（需求、4 处返修、其余页面、红线 109/109、截图、Android 实测、性能）。
- 审核通过后按 Ken 指示合入 `main` 并用现有 guard 部署（部署前记录线上版本回滚点、只从 main 部署、TV `/tv/` 冒烟通过、测试账号线上冒烟、正式安卓 APK 加载线上站点截图；任何一步失败立即回滚并报告）。
