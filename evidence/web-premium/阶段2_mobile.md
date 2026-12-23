# 阿噗影视网页版手机端整改（fix/web-premium-mobile，2026-12-23）

- **分支 / 基线**：`fix/web-premium-mobile`，从 `origin/main` `ff859b3` 拉出（`merge-base --is-ancestor ff859b3 HEAD` 为真）。
- **停点**：审核通过后只推分支，**不合并 main、不部署**；等 Ken 看 390 前后对比图确认后再合并/部署。上一轮未经确认合入 main 的情况不再发生。
- **红线核对**：未改 `player.js`、`player-policy`、`player-ctrl`、`runtime`、`api`、`auth`、`catalog.gen.js`、`worker`、注入层 `#iosDlPage/#iosMinePage/#iosSettingsSheet`。改动仅：`src/styles-premium.css`、`src/pages/home.js`、`src/player-hbo.js`、新增 `Tests/web-premium-mobile.test.mjs`、`ios/REGRESSIONS.md`、`evidence/web-premium/` 截图。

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
