# 阿噗影视网页海报高清化 + 尺寸统一（fix/web-posters）

- 分支：`fix/web-posters`，基于 `origin/main` `ab50dc6`
- 状态：代码与本地验证完成，已推送分支；**未合并 main、未部署 Worker/网页、未写入生产 D1**
- 本地门禁：`node --test Tests/*.test.mjs` **344/344**；`scripts/check-web-catalog-display.mjs` **18/18**；`scripts/check-web-native-deps.mjs` **109/109**；`npx vite build` 通过

## 一、改动内容

### 后端
- `worker/api/schema.sql` + `worker/api/migrate-v13.sql`：`shows` 增加 `poster_hd`、`backdrop_hd`（存相对路径 `/api/img/tmdb/<size>/<file>`）。
- `/api/list`、`/api/home-feed`、`/api/show`、`/api/user/progress` 返回 `poster_hd` / `backdrop_hd`；`/api/home-feed` 的栏目快照按 `shows` 表补齐两字段；列表/首页缓存键升级（`/api/list?v=3`、`/api/home-feed?v=6`）。
- `worker/api/src/poster-images.js`：新增自有图片代理 `GET /api/img/tmdb/{w500|w1280}/<tmdb文件>`，仅允许固定尺寸与合法 TMDB 文件名，经 Cloudflare `fetch` 拉取 `image.tmdb.org` 并写入 `caches.default`（一年 immutable），非法路径/方法/非图片响应拒绝且不缓存。
- `scripts/backfill-web-posters.mjs`：批量补图脚本。用 TMDB 搜索 API（中文片名 + 年份，`language=zh-CN`）；只有**标准化标题完全相等且年份完全相等**才采用，否则写入 NULL（保持空）；海报取 w500，横图仅取原图 `width >= 1280` 且 `aspect_ratio >= 1.2` 的 backdrop，取 w1280；没有合格横图时 `backdrop_hd` 保持空。支持 `--db` 本地 SQLite、`--remote` wrangler D1、`--sql` 导出 SQL、`--apply` 写库；无 TMDB Key 时不执行任何写入。
- `server/proxy.mjs`（本地开发/验收用）：透传新字段，并在本地实现同样的 `/api/img/tmdb/...` 路径与 `KANJU_DB` 覆盖。

### 前端
- 海报统一：`posterSrc` 优先 `poster_hd`（其次 `poster`，最后占位图）；卡片 2:3 容器 + `object-fit: cover; object-position: center top`；仅高宽比 < 1.2（不够竖）的横图加 `.is-wide` 退回 `contain` + 同图模糊补边（首页/片库/相关推荐一致）。
- 首页轮播：只收录有合格横图 `backdrop_hd` 的片；不再用旧 `backdrop` 或竖海报拉满全宽。没有可轮播片时显示占位。
- 继续观看：优先 `backdrop_hd`，没有则用 `poster_hd` 走竖图兜底。
- 详情页：背景只使用 `backdrop_hd`；没有合格横图时改为暗色渐变底 + 右侧正常尺寸 2:3 海报（手机在标题上方居中显示海报）；有 `backdrop_hd` 时隐藏侧边海报。
- 详情页选集：去掉海报/剧照缩略图与播放三角，改为纯集数格子（桌面 5 列、手机 3 列）。
- `src/runtime.js` 未改（保持原 sha256）；`src/pages/player.js` / `src/player-hbo.js` 仅改展示与图片字段，不改播放/选线/进度逻辑；`#video` / `.ep` / `window.__zhuiju*` 原生钩子保留。

## 二、本地浏览器验收（1440×900 / 390×844，静音 Chrome，pageerror=0）

验收方式：本地静态站 + 本地 API（生产 `/api/home-feed`、`/api/list` 第 1/2 页、`/api/show` 新聊斋/云初令快照，按阶段0匹配结果补入真实 TMDB 海报/合格横图）+ 真实 TMDB 图片经 `/api/img/tmdb/...` 路径加载；未部署到生产。证据：`measure.json` 与本目录 10 张截图。

| 页面 | 视口 | 卡片/剧集 | 高清海报 | 2:3 容器 | 结论 |
|---|---|---|---|---|---|
| 首页 | 1440 | 100 卡片 | 12 张 `w500` | 全部达标（1 张横图走模糊补边） | 5 个轮播全部为 `w1280` 合格横图 |
| 首页 | 390 | 100 卡片 | 12 张 | 全部达标 | 5 个轮播全部为 `w1280` |
| 片库 | 1440 / 390 | 117 卡片 | 13 张 | 全部达标 | 无错比例，横图走 contain+模糊 |
| 详情·新聊斋（有横图） | 1440 / 390 | 22 集 | 海报 500×750 | 选集 0 个缩略图；列数 5 / 3 | 背景为 `w1280/o8xpi...jpg`，侧边海报按规则隐藏 |
| 详情·云初令（无合格横图；原图 1248 宽） | 1440 / 390 | 24 集 | 海报 500×750 | 选集 0 个缩略图；列数 5 / 3 | 无背景图，暗色渐变底 + 右侧/顶部正常尺寸海报 |

截图：
- 首页：`desktop-home.png`、`mobile-home.png`（首屏轮播）；`desktop-home-posters.png`、`mobile-home-posters.png`（海报栏）
- 片库：`desktop-library.png`、`mobile-library.png`
- 详情：`desktop-detail.png`、`mobile-detail.png`；无合格横图兜底：`desktop-detail-nobackdrop.png`、`mobile-detail-nobackdrop.png`

说明：截图中的 API 数据/顺序来自当前生产站快照，海报与横图为阶段0匹配到的真实 TMDB 资源；因本机没有 TMDB API Key，未对全库 2004 部执行批量补图，也未写入生产 D1。拿到 Key 后按下面命令补图：

```bash
TMDB_API_KEY=xxx node scripts/backfill-web-posters.mjs --remote --sql posters-remote.sql
# 核对 SQL 后：
npx wrangler d1 execute kanju-db --remote --file=posters-remote.sql
```

## 三、验证边界
- 未合并 main、未部署 `zhuiju-web` / `kanju-api`、未写生产 D1。
- 生产真实网络下图片代理缓存效果、TMDB 在国内的可用性需部署后实测；本地已用同一路径验证拉取真实 TMDB 图片成功（w500）。
- 阶段0 匹配率 73.3%（22/30），本脚本只采用严格标题+年份双匹配；季播「第N季」类目前按规则保持空。
