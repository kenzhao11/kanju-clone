# 阿噗影视网页版 HBO Max 风格改版 — 阶段 1 实施报告

- **分支**：`feat/web-hbo-style`
- **基线**：阶段 0 `c7f6f3e`，已 rebase 最新 `origin/main`（`0331236`）
- **范围**：按 `阶段0_web-hbo.md` 4.1/4.2 执行；原生依赖清单为红线
- **状态**：未合并 `main`、未部署、未修改原生/注入脚本、未改后端

---

## 1. 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/styles.css` | 新增 HBO token、深色/浅色主题、hero 模糊海报背景、侧栏/导航/卡片/弹窗/设置/历史/下载/片单外观；针对注入层 `!important` 用更高优先级在网页侧解决；移除全部 `backdrop-filter` |
| `src/styles-player.css` | 播放页舞台、控制条、弹幕/设置按钮图标化、右侧玻璃信息面板、真实海报模糊背景；注入层 `#androidCastBtn` 用 CSS mask 显示为图标 |
| `src/styles-settings.css` | 设置面板跟随深/浅主题，不再固定浅绿 |
| `src/pages/home.js` | hero 改为真实海报（当前剧海报放大+模糊+渐变遮罩），保留 `#q`/`#searchForm`/`#days`/`.day.on`；手机 `.days` 单行横向滑动并保留当天自动滚入可见 |
| `src/pages/player.js` | 用当前剧海报作为详情/播放页背景（经 CSSOM 安全设置，不拼进内联 style）；弹幕开关和设置按钮改用图标（保留原「弹」文本节点和 badge 以满足现有测试契约） |
| `src/backdrop.js` | 背景图 URL 白名单（仅 http/https/data:image）与 CSSOM `setBackdrop()` 设置，避免 HTML 转义拼入 CSS `url()` 的注入风险 |
| `src/icons.js` | 新增 `danmaku`、`danmakuSet` 两个图标 |
| `scripts/check-web-native-deps.mjs` | 新增原生依赖自动检查脚本，改网页后可重复运行 |
| `Tests/backdrop-url-safety.test.mjs` | 新增 5 条背景图协议白名单、转义与禁止内联 style 拼接的回归测试 |

**没有改**：`src/pages/player.js` 的播放/选线/进度逻辑、`player-policy.js`、`player-ctrl.js`、`runtime.js`、`api.js`、`auth.js` 的逻辑、`catalog.gen.js`、`worker/`、任何原生或注入脚本。

---

## 2. 验收结果

### 2.1 构建与测试

- `npm run build`：**通过**。
- `node scripts/check-web-native-deps.mjs`：**109/109 通过**。
- `node --test ios/Tests/*.test.mjs Tests/*.test.mjs`：**446 通过、7 失败**（总 453），失败项与 `main` 已知 7 项一致，没有新增失败。
  - 7 项均为既有失败：`coverPathGuard` 符号链接权限（Windows 无 symlink 权限）、`downloadQueue` 旧用例、legacy HLS 路径等；与本次网页改版无关。
  - `Tests/player-ctrl-icons.test.mjs` 6/6 通过（本次改图标后单独复验）。
  - `Tests/backdrop-url-safety.test.mjs` 5/5 通过（审核返修新增）。

### 2.2 原生依赖红线

`scripts/check-web-native-deps.mjs` 静态检查覆盖：

- 必须保留的 ID、class、`.ep.on`/`.day.on`/`.pl-line.on`
- `data-*` 属性和设置/登录/下载入口
- 页面路由和 `/api/*` 路径
- `window.__zhuiju*` 全局函数/变量未被网页覆盖

结果：`109/109 passed`。

### 2.3 改前/改后截图

目录：`evidence/web-hbo-stage1/`

- `after-{desktop,mobile}-{home,search,category,history,download,playlists,player,detail,settings,login}.png`：全部页面改后截图，桌面 1440×900、手机 390×844。
- `current-{desktop,mobile}-*.png`：阶段 0 的改前截图，在 `../web-hbo-phase0/`，可一一对照。
- 主题三态：`theme-{dark,light,auto}-{desktop,mobile}.png`，深色为默认，浅色/自动保留且可读。
- 注入层实测：`android-home.png`、`android-player.png`、`android-detail.png`、`android-history.png`。

### 2.4 功能冒烟

脚本与日志：`evidence/web-hbo-stage1/smoke-local.py`、`smoke-local.log`（已用 `git add -f` 入库，可独立复核）。

本机未找到 `tvtest` 凭据文件，因此**没有做生产账号登录**，也没有使用主账号；脚本用本地模拟接口以 `tvtest` 用户名完成同一条 UI 链路，逐项通过：

1. 登录（tvtest 模拟接口）：通过
2. 搜索一部剧：通过
3. 播放：通过（真实 `<video>` 播放本地测试片）
4. 切集：通过（第 2 集）
5. 倍速：通过（1.50×）
6. 全屏：通过（`document.fullscreenElement` 命中 `#player`）
7. 退出全屏：通过
8. 退出到历史页：通过，显示「后会友期 · 第2集 · 0:05」

> 生产 `tvtest` 账号的真实登录/远端进度同步尚未在 Windows 上验证；账号凭据不可用，需 Ken 提供后再补一次真实账号冒烟。此限制不影响本轮纯外观改版的视觉验证。

### 2.5 Android 注入层实测

官方 Android APK 把首页写死为线上域名，无法直接加载本地预览。为验证注入层 `!important` 冲突，在**临时目录**（不在仓库内）复制了一份 Android 工程，仅把测试包首页改成本地预览地址、改测试包名 `org.dpdns.zhuiju.previewtest`，装入 Android 模拟器，通过 adb 端口转发加载本地页面。**仓库内原生代码和注入脚本未改动，正式 App 未覆盖。**

实测截图：

- `android-home.png`：HBO 首页、金色焦点、真实海报背景、深色主题生效。
- `android-player.png`：播放器控制条、图标化弹幕/设置按钮、注入层 `#androidCastBtn` 显示为投屏图标。
- `android-detail.png`：玻璃信息面板、真实海报背景、选集 chip。
- `android-history.png`：历史页深色卡片和空状态。

#### 注入层冲突处理清单

**网页侧已解决（未改注入脚本）**：

| 注入层规则 | 冲突表现 | 网页侧处理 |
| --- | --- | --- |
| `html` / `body` 强制青绿渐变、`body{background:transparent!important}` | 首页底色不是 HBO 黑色 | 更高优先级 `html[data-theme][data-theme]` / `html[data-theme] body` + `!important` |
| `.topbar,.page-head` 旧青绿渐变 `!important` | 页头颜色半新半旧 | `html[data-theme] body .topbar/.page-head` + `!important`，浅色主题同样覆盖 |
| 浅色 `.tabbar .tab` 绿色文字 `!important` | 浅色底部导航非 HBO 金 | 更高优先级浅色规则覆盖 |
| 安卓注入层删除弹幕按钮并创建文字「投屏」`#androidCastBtn` | 控制栏出现文字按钮 | 保留 ID 和事件，用 CSS `font-size:0` + SVG mask 显示投屏图标 |
| 注入层 `backdrop-filter:none` | 网页局部毛玻璃效果被关 | 网页全部移除 `backdrop-filter`，改为纯色/渐变，避免冲突且提升性能 |

**需要改注入层（本轮未改，按要求单独列出）**：

| 位置 | 说明 |
| --- | --- |
| `#iosDlPage` / `#iosMinePage` / `#iosSettingsSheet` | 注入层自绘的下载、我的、设置页仍是原青绿/薄荷色原生样式，不属于网页页面，网页 CSS 无法安全统一；若要求 App 内这三层也 HBO 化，需单独改注入脚本 |
| `.pcard-link` 的 `transform:none!important; transition:none!important` | 注入层为 WKWebView 滚动性能关闭卡片 hover/scale，网页里卡片悬浮放大在 App 内不会出现；这是有意性能策略，不建议轻易改 |
| `.tabbar .tab` 的「我的」替换与 `#androidCastBtn` 创建 | 属于原生功能入口，不是纯样式；本次只做图标化，不改行为 |
| `.topbar [data-action="settings"]{display:none!important}` | App 设置入口在「我的」里，网页顶栏齿轮在 App 内隐藏，属原生约定 |
| `.dm-layer` / `.dm-item` 的动画和裁剪 | 注入层为保证弹幕性能覆盖，网页侧保持兼容 |
| `.ep` 最小高度、`.cat-list` 168px 列宽、`.pp-tabs` touch-action | 注入层为触控/长标签做的修正，网页侧保留 |

**iOS 无法在 Windows 实测**：WebKit/WKWebView 的具体层叠、`requestFullscreen` 回退、安全区、横屏沉浸态等需上线后由 Ken 用 iPhone 检查。

### 2.6 性能

测量方法：生产构建本地预览，headless Chrome 1440×900，屏蔽外部请求，3 次取中位数。数据见 `evidence/web-hbo-stage1/perf.json`。

| 指标 | 改前 | 改后 | 变化 |
| --- | --- | --- | --- |
| 首页核心 JS（home+shell+data+styles+watch-history） | 84,958 B | 87,753 B | +2,795 B（+2.73 KiB） |
| 三份 CSS 合计 | 134,379 B | 178,338 B | +43,959 B（+42.93 KiB） |
| 首张卡片出现（中位数） | 540.1 ms | 455.0 ms | -85.1 ms |
| FCP（中位数） | 148 ms | 172 ms | +24 ms |

说明：CSS 增加主要来自完整 token、深浅主题、播放器和设置面板外观；JS 只增加少量模板逻辑。首页实际首屏未变慢，首张卡片出现更快；FCP 略增但在本地 preview 的测量波动范围内。`catalog.gen.js` 与 `hls.js` 体积未变。

### 2.7 审核返修（首轮不通过）

审核开发首轮指出：`src/pages/player.js` 将 `posterSrc()` 结果用 HTML `esc()` 后拼进内联 `style` 的 CSS `url('…')`，HTML 转义不等于 CSS 转义，恶意 URL 可能破坏声明并注入额外样式；同时 `smoke-local.log` 因 `.gitignore` 的 `*.log` 规则未入库。

已逐条修复：

- 新增 `src/backdrop.js`：仅允许 `http:`、`https:`、`data:image/` URL，通过 `setBackdrop(el, value)` 在节点创建后用 CSSOM `el.style.backgroundImage` 设置背景；不再把动态 URL 拼进 HTML `style` 属性。
- `src/pages/player.js` 的 `.pw-detail-bg` 与 `.pw-card-bg` 均移除内联 `background-image`，改为挂载后调用 `setBackdrop()`；播放/选线/进度逻辑未动。
- 新增 `Tests/backdrop-url-safety.test.mjs`：拒绝 `javascript:`/`data:text/html`/`vbscript:`，验证引号与 CSS 语法无法逃逸 `url()`，并静态断言播放页模板不再含内联背景 style。
- `smoke-local.log` 强制入库。
- 返修后重新构建、全量测试 446 通过 / 7 失败（与 main 同 7 项）、原生依赖 109/109；重拍 `after-{desktop,mobile}-{player,detail}.png` 并确认计算样式 `background-image` 生效、无页面错误。

---

## 3. 待审核

按任务要求，阶段 1 完成后推送分支，交审核开发开新线程审核；**不合并 main、不部署**，等 Ken 看完截图点头。
