# 阿噗影视网页版手机端整改（fix/web-premium-mobile，2026-12-23）

- **分支 / 基线**：`fix/web-premium-mobile`，从 `origin/main` `ff859b3` 拉出（`merge-base --is-ancestor ff859b3 HEAD` 为真）。
- **续做（2026-12-23）**：Ken 已看图确认 `27cccb6`，本轮在其上补两项：①「我的下载」点条目进入与在线一致的全屏播放页，用本地 blob 作源；②下载条目增加海报缩略图（保存海报 URL，断网回退片名首字占位）并显示片名、集数、文件大小。审核通过后合并 main、部署并冒烟；当前线上回滚点 `4394b414-c653-427e-b465-c172f51c913f`。
- **红线核对**：未改 `player-policy`、`player-ctrl`、`runtime`、`api`、`auth`、`catalog.gen.js`、`worker`、注入层 `#iosDlPage/#iosMinePage/#iosSettingsSheet`；未改 `player.js` 的播放/选线/进度逻辑（仅在下载记录写入时补 `poster`/`size` 字段）。新增 `src/player-local.js`（播放页本地源桥），`player/index.html` 在 `player.js` 前加载它；改动 `src/pages/mine.js`、`src/styles-premium.css`、`src/player-hbo.js`、`src/pages/player.js`（仅记录字段）、测试与证据。

## 逐项结果

1. **手机底栏选中态**：去掉金/棕色方框（`styles.css` 里 `html[data-theme] body .tabbar .tab.on` 的金色底框被同级更高优先级覆盖为透明底、无阴影）；选中项图标+文字统一 `#9B5CFF`；`:focus-visible` 为 1px 紫色细描边，鼠标/触摸点击不显示。
2. **手机详情页按钮**：播放单独一行满宽（实测 358px 宽）；第二行 下载 / 加入片单 / 更多 三等分（各 114px），下载完整可见，「更多」文字恢复显示。
3. **手机选集**：改为一列列表（实测 `grid-template-columns: 358px` 单列），左侧 96px 16:9 缩略图（有剧照用剧照，没有用海报 `object-fit: cover` 裁切），右侧集名完整显示不截断；「当前：xx/共 N 集」实测 14px（≥13px）。
4. **手机首页「本周更新」**：`#weekRail` 初始隐藏，`/api/home-feed` 到达后渲染日期横滑（7 天，可横向滚动）+ 当天更新海报（16 张）；当天无数据时整块隐藏，不留空标题。空数据等待期间也不会出现空标题。
5. **我的下载真实证据**：真实下载《请再好好活一次》第 1 集（MP4，244,911,950 字节，写入应用真实下载队列/真实 fetch/真实文件），记录 `done / 100% / fileName=阿噗影视_请再好好活一次_第1集.mp4`；三张图见下。另修复了真实下载被详情守卫挂起 `/api/play` 导致 45s 超时的问题（详情页点「下载」时放行守卫，不改 `player.js`）。

## 验证

- `npm run build`：通过。
- `node scripts/check-web-native-deps.mjs`：**109/109**，原生 DOM/class/data-*/route/window 契约保留。
- 专项：`node --test Tests/web-premium-mobile.test.mjs` **6/6**（含新增的下载放行守卫回归）。
- 全量：`node --test Tests/*.test.mjs` **296 通过 / 0 失败**。
- 浏览器 390 宽计算样式实测：底栏选中 `color: rgb(155, 92, 255)`、`background: transparent`、`box-shadow: none`；focus-visible `outline: 1px solid rgb(155, 92, 255)`；详情按钮坐标与宽高符合 1+3 布局；选集单列、缩略图 96px、集名 `scrollWidth == clientWidth`；本周更新 7 天/16 卡且 `scrollWidth > clientWidth`、`overflow-x: auto`。

## 真实下载证据（390 宽，三张图）

- `evidence/web-premium/mobile/mine.png`：我的页显示《请再好好活一次》第1集。
- `evidence/web-premium/mobile/mine-downloads.png`：刷新后仍在（下载区块视图，390x520）。
- `evidence/web-premium/mobile/mine-offline-play.png`：断网（`navigator.onLine=false`）后点击条目，生成 `blob:` 视频并播放：`paused=false`、`currentTime≈4.07s`、`duration≈1067s`、`readyState=4`、`networkState=1`。

说明：自动化浏览器无法点击系统目录选择框，下载目录由浏览器私有目录句柄（OPFS）代替；下载内容仍来自真实片源，经过应用真实的下载队列、fetch 与写文件链路，刷新后句柄/记录持久化，断网从本地文件播放。未改任何下载逻辑。

## 390 宽前后对比图（before = main `ff859b3`，after = 本分支）

- 首页：`evidence/web-premium/compare-390/home-before-after.png`（单图 `home-before.png` / `home-after.png`）
- 详情：`evidence/web-premium/compare-390/detail-before-after.png`（单图 `detail-before.png` / `detail-after.png`）
- 我的：`evidence/web-premium/compare-390/mine-before-after.png`（单图 `mine-before.png` / `mine-after.png`）
- 我的下载：`evidence/web-premium/compare-390/mine-downloads-before-after.png`（单图 `mine-downloads-before.png` / `mine-downloads-after.png`）

## 提交

- 分支：`fix/web-premium-mobile`（提交号见本轮回报/推送后分支头）。
- 回归记录：`ios/REGRESSIONS.md` 追加 `WEB-REG-011`。


## 本轮补充：离线全屏播放与下载条目海报（2026-12-23，基于 27cccb6）

1. **离线播放进入全屏播放页**：`src/pages/mine.js` 点已下载条目不再在「我的」页底部开小窗，改为跳转 `/player/?id=…&ep=…&local=1&file=…&title=…&label=…&poster=…`（`localPlayerUrl/openLocalPlayer`）。`src/player-local.js` 在 `player.js` 之前加载，本地模式下只拦截本页的 `/api/health`、`/api/show`、`/api/play`、`/api/lines`、`/api/danmaku`、`/api/playback-result` 等接口：从已保存的下载目录句柄找到同名文件，`URL.createObjectURL(file)` 生成 `blob:` 源交给原播放器；遵守详情守卫，首次仍需用户点播放，不修改 `player.js` 播放逻辑。断网时剧照加载失败会移除破图，保留深色占位。
2. **下载条目海报/信息**：`player.js`、`player-hbo.js`、`mine.js` 写入下载记录时保存 `poster`（海报 URL）与 `size`；`mine.js` 渲染 48×64 海报缩略图（无海报或图片加载失败时移除 `<img>`，露出片名首字占位），同时显示片名、集数、文件大小（如「第1集 · 233.6 MB」）。`styles-premium.css` 增加缩略图样式，字号仍只用 12/14/16/20/28/48。

### 本轮验证

- `npx vite build`：通过。
- `node scripts/check-web-native-deps.mjs`：**109/109**。
- 专项：`Tests/web-premium-mobile.test.mjs` 7/7、`Tests/web-premium-offline.test.mjs` 5/5、`Tests/web-premium-review-fixes.test.mjs` 9/9（三文件共 **21/21**）。
- 全量：`node --test Tests/*.test.mjs` **302 通过 / 0 失败**。
- 本地 390 宽浏览器验证：点条目进入 `/player/?…local=1`，`video.currentSrc` 为 `blob:`，播放到 0.51s / 3s，`readyState=4`，无 `#minePlayer` 小窗。
- 真实片源 390 宽证据（同一轮重新下载《请再好好活一次》第1集 244,911,950 字节，记录 `size=244911950`、`poster` 为百度图床海报 URL）：
  - `evidence/web-premium/mobile/mine-downloads.png`：**390×844 完整整页**（含顶栏与底栏），海报缩略图加载成功（`naturalWidth=579`），显示「请再好好活一次 / 第1集 · 233.6 MB」。
  - `evidence/web-premium/mobile/mine.png`：完整「我的」页，含同一条目。
  - `evidence/web-premium/mobile/mine-downloads-offline.png`：阻断全部外网（仅保留本地静态站点）后重载，海报请求失败被移除，露出首字「请」占位。
  - `evidence/web-premium/mobile/mine-offline-play.png`：**390×844 完整整页**（含顶栏与底栏），阻断外网后点击条目进入全屏播放页，点播放后 `video.currentSrc=blob:http://127.0.0.1:5211/…`、`paused=false`、`currentTime≈2.13s`、`duration≈1067.08s`、`readyState=4`、`error=null`、无 `#minePlayer`；外部请求仅拦截到海报图，其余全部由本地源桥响应。
- 说明：自动化无法点击系统目录选择框，下载目录由浏览器私有目录句柄（OPFS）代替；下载仍走真实片源、真实下载队列/fetch/写文件。断网证据以阻断全部外网请求（仅保留本地静态站点）模拟，避免本地静态页也被 Playwright offline 一并阻断。

### 合并/部署

- 审核：审核开发复审通过（问题清单：无）。
- 合并提交号：`2a95b8b`（`main` fast-forward 合并，已推送；`merge-base --is-ancestor ff859b3 HEAD` 通过）。
- 部署版本 ID：`559d5fd0-e182-435d-80a7-6140a5bc75ec`（100%，`wrangler deployments status` 已确认）。
- 部署过程：`deploy-web-guard` 部署前烟测因请求未带 UA 被 Cloudflare 1010 拦截（无 UA 返回 `403 error code: 1010`，带固定 UA 返回预期 `401`）；按约定回退为干净 `main` 上普通 `npx wrangler deploy`，随后手动带 UA `ApuVideo-DeployGuard/1.0` 跑预/后烟测全部通过（`tv-list` total 5850、`lines` 34 一致、`cookie-homepage`/`cookie-playback-page` 200）。
- 回滚点：`4394b414-c653-427e-b465-c172f51c913f`；回滚命令：`cd cloud/web && npx wrangler rollback 4394b414-c653-427e-b465-c172f51c913f`。
- 线上冒烟（桌面 1440 + 手机 390）全部通过：首页出内容（hero 5 / 110 个播放链接 / 104 张已加载图）、详情页 30 集、点击播放后 `playing=true / paused=false / readyState=4`、下载第 1 集完成（`downloadOk=true`）、「我的」显示下载条目（海报加载 `naturalWidth=579`，文案含「请再好好活一次 / 第1集 · 233.6 MB」），无页面错误。
- 冒烟截图与 JSON 路径（均位于 `C:/Users/kenzh/.openmausbot/task-workspaces/aa861c3b-a7cc-430a-bf1c-38249cd022bd/b8961a9c-e178-486d-8fd2-9ad4a8ce01be/online-evidence/`）：
  - 桌面 1440：`online-2a95b8b-desktop-1440-home.png`、`online-2a95b8b-desktop-1440-detail.png`、`online-2a95b8b-desktop-1440-play.png`、`online-2a95b8b-desktop-1440-mine.png`、`online-2a95b8b-desktop-1440-smoke.json`。
  - 手机 390：`online-2a95b8b-mobile-390-home.png`、`online-2a95b8b-mobile-390-detail.png`、`online-2a95b8b-mobile-390-play.png`、`online-2a95b8b-mobile-390-mine.png`、`online-2a95b8b-mobile-390-smoke.json`。
