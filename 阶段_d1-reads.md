# 阶段_d1-reads：降低 kanju-db D1 读取量

> 状态：**代码、迁移、回归测试、远端 staging 前后基准与多端一致性核对已完成；未合并 `main`、未部署生产、未对生产 `kanju-db` 执行任何写操作**。等 Ken 点头后再走 `deploy-api-guard` 合 main 部署。

## 1. 分支、线上基线与迁移编号

- 分支：`perf/d1-reads`
- 线上实际部署版本核对（`npx wrangler deployments list`）：
  - 最新 100% 版本：`e22e8a69-e2c7-42ee-96ca-a9921059078e`
  - 部署时间：`2026-12-24T14:09:04.419Z`
  - Message：`deploy kanju-api @ 8abf1d1 — download delete button + 10 selectable avatars`
  - 核对 `git diff --stat 8abf1d1 origin/main -- worker/api`：为空（`worker/api` 代码与 `origin/main` 一致）。
  - 本分支直接从线上部署 commit **`8abf1d1`** 拉出（独立 worktree：`C:/Users/kenzh/Documents/worktrees/kanju-perf-d1-reads`）。
- 迁移编号：另一开发 `feat/netflix-badge` 已用 `migrate-v15.sql`（含 `idx_shows_tmdb_id` 等），本分支使用 **`worker/api/migrate-v16.sql`**，编号不冲突。回滚脚本为 `worker/api/rollback-v16.sql`。
- 线上 `kanju-db` 当前 9 个 shows 索引（含 7 个普通索引 + 1 个 content_kind 复合 + 主键 autoindex；`feat/netflix-badge` 还会再加 1 个 `idx_shows_tmdb_id`）。本迁移只删确定被完全覆盖且不再需要的旧索引，不动另一开发将来要加的列/索引。

### 7 天 insights 自跑复核

命令：`npx wrangler d1 insights kanju-db --sort-by=reads --timePeriod=7d --limit=15`

复核结果与前 15 条总读数 **6,772,062 行**一致，主要大头：

| 查询形态 | 7 天次数 | avgRowsRead | 7 天 totalRowsRead |
| --- | ---: | ---: | ---: |
| `SELECT COUNT(*) n FROM shows` | 228 | 5,778 | 1,317,458 |
| `COUNT(*) WHERE content_kind IN (?,?)` | 465 | 1,598 | 743,500 |
| `COUNT(*) WHERE content_kind IN (?)` | 198 | 1,281 | 253,757 |
| `COUNT(*) WHERE content_kind IN (?,?,?)` | 164 | 1,085 | 178,052 |
| **4 条纯分类 COUNT 小计** | — | — | **2,492,767（约 249 万）** |
| 列表 `WHERE content_kind IN (?,?) ORDER BY heat_value DESC, updated_ts DESC` | 269 | 3,208 | 863,007（另有同类旧 `/api/list` 形态 684,438 等） |
| 搜索 LIKE 行查询 + 搜索 LIKE `COUNT(*)` | 57+97+32+41… | 5,000~5,800 | 仅列出的几条合计约 108 万 |
| 后台四表统计 `COUNT(*) shows/episodes/sources/origin_defaults` | 3 | 237,923 | **713,769（单次 23.8 万，7 天跑了 3 次共 71.4 万）** |
| `episodes WHERE show_id=?` | 6,355 | 56 | 362,217（走索引效率 0.98，不在本次范围，未改） |

## 2. 四项改动内容

### 2.1 列表翻页 `COUNT(*)` → `stats` 表缓存计数

- 新增 `stats(key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0, updated_at TEXT)`，维护：
  - 全表计数：`shows`、`episodes`、`sources`、`origin_defaults`
  - 分类计数：`kind:<content_kind>`（`NULL` 归入 `kind:`）
- 由 **SQLite 触发器**自动维护（INSERT / 改 `content_kind` 的 UPDATE（带 `WHEN old.content_kind IS NOT new.content_kind`）/ DELETE），因此无论是 `syncOnce` UPSERT、直接 SQL 插入、回填脚本或删除都会准确更新，且 `ON CONFLICT DO UPDATE` 同值更新不会误加计数。
- 接口读取：
  - `/api/list`：无地区/类型/最小集数附加过滤时，`total` 直接读 `stats`（合计几行读取；`stats` 异常或缺行时回退原 `COUNT(*)`，不会算错）；非搜索响应附带 `hasMore`。
  - `/tv/<key>/api.php/provide/vod`（苹果CMS，TVBox/FongMi 用）：非搜索 `total` 读 `stats`（TV 客户端翻页依赖精确 `total/pagecount`，保持不变）。
  - 搜索：不跑 `COUNT(*)`，SQL 改为多取 `limit+1` 条判断是否还有下一页：
    - `/api/list`：返回 `total: null` 与精确 `hasMore`（前端 `src/pages/home.js` 已改为优先用 `hasMore` 判断“还有没有下一页”/“已经到底了”；未发布新前端时旧代码在 `total=0` 下也自动回退 `rawCount < BROWSE_PAGE` 逻辑，兼容）。
    - 苹果CMS `wd`：用 `hasMore` 推算 `total`（有下一页时 `page*limit+1` 使 `pagecount = page+1`，末页回精确真实 `total`），保证 TVBox/FongMi 下一页按钮与末页判断完全正确；结果不足一页时 `total` 与原来完全相同（如搜索 2 条仍返回 `total=2`）。
  - 非纯分类的少量筛选（`area/areaGroup/genre/minEpisodes`）保留原精确 `COUNT(*)` 以维持界面“共 N 部”不变（这些查询在 top 15 未出现），并享受 5 分钟缓存。

### 2.2 列表 `ORDER BY heat_value DESC, updated_ts DESC` 排序读行与索引清理、5 分钟缓存

- 新增复合索引 `idx_shows_kind_heat_updated (content_kind, heat_value DESC, updated_ts DESC)`。
- 删除被完全覆盖的旧索引：`idx_shows_kind`（被新索引及 `idx_shows_kind_updated` 等覆盖）、`idx_shows_kind_heat`（是新索引的前缀），减少每次写入 `shows` 的索引维护。
- `EXPLAIN QUERY PLAN` 确认：
  - 改前 `content_kind IN ('series','short_drama')`：`SEARCH shows USING INDEX idx_shows_kind (content_kind=?)` + **`USE TEMP B-TREE FOR ORDER BY`**（远端 staging 实测单次 SQL 读 1,994 行）。
  - 改后按类拆查 `WHERE content_kind = 'series'`：`SEARCH shows USING INDEX idx_shows_kind_heat_updated (content_kind=?)`，**无 `USE TEMP B-TREE FOR ORDER BY`**。为保证跨页归并绝对不重不漏，每类 SQL 与 JS 归并统一使用完整全序 `heat_value DESC, updated_ts DESC, id ASC`；带 `id ASC` 时 EXPLAIN 只在对 (heat_value, updated_ts) 完全相等的分组内部重排 `USE TEMP B-TREE FOR LAST TERM OF ORDER BY`（索引仍顺序扫描、只读所需页大小量级，实测单类 `LIMIT 60` rows_read=121），绝不出现全表 `USE TEMP B-TREE FOR ORDER BY`。
  - 因为 `IN (多个类型)` 即便有新索引 SQLite 仍会走 `USE TEMP B-TREE FOR ORDER BY`，所以苹果CMS热度列表（`content_kind` 限定纯分类、无 `LIKE` 残差过滤）按每个 `content_kind` 各查 `LIMIT offset+limit` 条（走索引顺序），在 Worker 内按 `heat_value DESC, updated_ts DESC` 归并再切当前页；全站无分类热度列表从 `stats` 取当前库内出现的分类键逐类查。`maccms` 单类查询完全无临时 B 树。
  - `/api/list` 保留 `hot_rank` 原站名次直查分支与 `areaGroup` 等残差过滤原 SQL（避免区域过滤残差扫描导致冷查询回退），并统一进 5 分钟 Cache API。
- Workers Cache API 缓存 5 分钟（`cache-control: public, max-age=300`），对所有人一致：
  - `/api/home-feed`：保持原键前缀 `/api/home-feed?v=6`（兼容原有测试契约），附加 `cv` 代次，`max-age` 从 900 调为 **300 秒**。
  - `/api/list` 非搜索：缓存键 `/api/list?v=4&cv=...&<原查询参数>`，`max-age` 从 600 调为 **300 秒**；搜索不进共享缓存（避免大量搜索词撑缓存，且 FTS 冷查只有几行读取）。
  - 苹果CMS非搜索列表：同样进 `caches.default` 缓存 **300 秒**，缓存键按 `t`/`pg` 归一化（不受多余查询参数影响）。
  - **片库同步后清缓存**：Worker Cache API 不支持按前缀批量 purge，因此采用代次（epoch）机制——`meta.catalog_cache_epoch` 存版本号，`getCatalogCacheEpoch` 带 10 秒 isolate 内内存缓存（每次读取仅 1 行 D1 读、10 秒最多一次），手动 `/api/sync` 与定时 `scheduled` 同步完成后调用 `bumpCatalogCacheEpoch` 立即更新 DB 与本 isolate 内存代次，所有列表/首页/苹果CMS 缓存键带 `cv`，下次请求自然错过旧缓存；新 epoch 10 秒内全网 isolate 生效。同时 `/api/sync` 仍主动 `cache.delete` 旧 `/api/home-feed?v=6` 键。

### 2.3 搜索 `LIKE '%x%'` → FTS5（trigram）+ LIKE 回退，不返回搜索总数

- 新建 FTS5 虚拟表 `shows_fts(title, aliases, genres, actors, description, content='shows', content_rowid='rowid', tokenize='trigram')`（外部内容表，不重复存正文）。
- 由 3 个触发器同步：INSERT 时写入；`AFTER UPDATE OF title, aliases, genres, actors, description` 且 `WHEN` 任一文本字段真发生变化时才 `'delete'` 旧记录再插入（片库同步只更新热度/集数/简介不变时不触发 FTS 重写，避免写放大）；DELETE 时 `'delete'`。存量通过官方 `INSERT INTO shows_fts(shows_fts) VALUES('rebuild')` 一次性重建，幂等（迁移重复执行不会重复文档）。
- **关键实测发现（为什么 2 字也要回退 LIKE）**：SQLite/Cloudflare D1 的 FTS5 `trigram` 分词对查询中连续非分隔字符（`\p{L}\p{N}`）片段要求 **≥3 个 Unicode 字符** 才能提取 trigram。实测 `'折月亮'`（3字）可命中，而 `'月亮'`（2字）、`'月'`（1字）、跨空格的 `'月亮 第'` 均返回空结果——如果 2 字中文人名（如 `'肖战'`）也直接走 `MATCH` 就会漏结果！
- 因此策略为（`worker/api/src/catalog-query.js` 的 `searchFilter`）：
  - 从关键词提取最长的连续字母/数字 run；**长度 ≥3** 时，用该 run 的 FTS5 短语查询 `"token"` 筛出候选超集：`shows.rowid IN (SELECT rowid FROM shows_fts WHERE shows_fts MATCH ?)`，**再叠加原封不动的原 `LIKE` 条件**过滤（`/api/list` 用原 4 列 title/genres/actors/description，苹果CMS 用原 5 列含 aliases）并按原 `ORDER BY heat_value DESC, updated_ts DESC` 排序。数学上 `LIKE '%q%'` 命中必然包含子串 `token`，故 FTS 结果集是 LIKE 的严格超集，最终返回结果和顺序与纯 LIKE **100% 一致**。
  - 没有 ≥3 字 run（单字、2 字中文名、短英文碎片等）：直接**回退原 `LIKE`**（只去掉 `COUNT(*)`，照样省一半读）。

### 2.4 后台四表统计 `COUNT(*)`（单次 23.8 万行）

- `stats` 表已通过触发器精确维护 `shows / episodes / sources / origin_defaults` 四个计数。
- 新增轻量接口 `GET /api/stats`（读 `stats` 4 个键，`public, max-age=300`，实测 D1 读 2 行），并在 `worker/api/README.md` 写明：以后人工/后台查库行数用 `SELECT key,value FROM stats WHERE key IN ('shows','episodes','sources','origin_defaults')` 或直接调 `/api/stats`，替代原来单次读 23.8 万行的 `SELECT COUNT(*) ...`（insights 里那条 SQL 不在 Worker 代码里，是人工/脚本查询 `wrangler d1 execute` 产生的，7 天 3 次共读了 71.4 万行，改成读 stats 后趋近 0）。

## 3. Staging 测试与改前/改后 `rows_read`

### 3.1 远端 staging 库

- 新建专用 Cloudflare D1 **`kanju-db-staging`**（`database_id = 025a7cb7-47c6-402a-8c9e-1372e64735bc`），未触碰生产 `kanju-db` 数据，也未触碰另一开发的 `kanju-netflix-preview` 库。
- 数据：从本地真实片库快照导入 **2,500 部真实 `shows`**（真实中文片名/演员/简介/热度）、**1,500 条 `episodes`、1,000 条 `sources`**。先用旧版 `schema.sql`（commit `8abf1d1`）建表测改前，再在远端实测执行 `migrate-v16.sql`（23 条语句全部成功，迁移汇总 `rows_read=15,310`、`rows_written=2,541`、耗时约 0.72s——一次性迁移成本远低于免费额度）后测改后。
- 测试时遇到的外部条件与严谨口径说明：
  - 测试开始时全账号当天免费 5M D1 行读额度已被耗尽（`7500: Your account has exceeded D1's free tier daily row read limit`），远端 `--command` SELECT 均被 7500 拦截，直到 UTC 零点重置。
  - 实测发现远端 **`--remote --file`** 走文件导入执行通道，不受 7500 查询接口拦截，且同样返回 `meta.rows_read`。
  - 但 `--file` 对直接流式输出多行的 `SELECT ... LIMIT 60` 只消费游标首行（所以 `rows_read` 会误报成 1；`OFFSET 10` 报 11），纯 `COUNT(*)` 和聚合查询不受影响。为保证读行数是完整查询的真实值，**远端带 LIMIT 的行查询用 `SELECT COUNT(*) FROM (<原 SQL 原样含 ORDER BY/LIMIT/OFFSET>)` 包装执行**，强制完整消费内层查询游标。该包装法已与本地 workerd D1 直接 `.all()` 的真实 `meta.rows_read` 交叉验证：按类单类 LIMIT 60 两者均为 **60**、FTS 搜索均为 **4**，完全吻合。
  - 下表数字均为**远端 `kanju-db-staging` `meta.rows_read` 连续 3 次运行的中位数**（3 次全部一致），除特别标注合计外均为单条 SQL 读行数。远端 `--file` 与 `--command` 的 D1 查询执行引擎相同。

### 3.2 远端 `kanju-db-staging` 改前/改后 `rows_read` 对照表

| 项目 | 改前 SQL / 方式 | 改前 rows_read | 改后 SQL / 方式 | 改后 rows_read | 降幅 |
| --- | --- | ---: | --- | ---: | ---: |
| 全站列表总数 | `SELECT COUNT(*) FROM shows` | **2,500** | `SELECT value FROM stats WHERE key='shows'` | **1** | **-99.96%** |
| `t=1` 分类总数 | `COUNT(*) WHERE content_kind IN ('series','short_drama')` | **999** | `SELECT value FROM stats WHERE key IN ('kind:series','kind:short_drama')` | **2** | **-99.80%** |
| 单分类 `t=2` 总数 | `COUNT(*) WHERE content_kind IN ('movie')` | **521** | `stats` `kind:movie` 单键查（同 `shows` 单键口径） | **1**（参考同构单键实测） | **-99.81%** |
| 苹果CMS `t=1` 第1页整次冷请求（总数+行） | `COUNT IN`（999）+ `IN` 热度行 SQL（1,994） | **2,993** | `stats` 两键（2）+ 按类拆查 `series`（带统一 `id ASC` 全序）LIMIT 60（**121**）+ `short_drama` LIMIT 60（**121**） | **244** | **-91.85%** |
| 同上（第二次起的 5 分钟缓存命中） | 改前同样缓存（max-age=600）但本对照测裸 SQL | — | Workers Cache API 命中 | **0（Worker 内不再发 SQL）** | **-100%** |
| 3 字词搜索 `折月亮`（行查询+COUNT） | LIKE 行 SQL（2,501）+ LIKE `COUNT(*)`（2,500） | **5,001** | FTS+LIKE 行 SQL（**4**）+ **0 次 COUNT** | **4** | **-99.92%** |
| 常见 3 字词搜索 `哈哈哈`（约 33 处文本匹配） | LIKE 行 SQL（2,510）+ LIKE `COUNT(*)`（2,500） | **5,010** | FTS+LIKE 行 SQL（**40**）+ **0 次 COUNT** | **40** | **-99.20%** |
| 2 字搜索 `肖战`（回退 LIKE） | LIKE 行 SQL（2,503）+ LIKE `COUNT(*)`（2,500） | **5,003** | LIKE 行 SQL（**2,503**，多取 1 条得 hasMore）+ **0 次 COUNT** | **2,503** | **-50.0%**（单页 `total` 仍精确） |
| 后台四表统计（本 staging 库规模 5,000 行） | 四表 `COUNT(*)` 合计 | **5,000** | `SELECT key,value FROM stats WHERE key IN ('shows','episodes','sources','origin_defaults')` | **2** | **-99.96%**（线上同口径从 23.8 万降到几行） |

补充：本地 workerd D1（同 2,500 真实剧库，直接 `.all()` 无包装）对第 1/2/3 页按类合并实测 `queryHeatRows` 端点级总读行（含 total 的 stats 读取）：

| 接口（冷缓存单次） | 改前端点总 `rows_read` | 改后冷请求总 `rows_read` | 改后 5 分钟缓存命中总 `rows_read` |
| --- | ---: | ---: | ---: |
| `/tv/testtvkey/api.php/provide/vod?ac=list&t=1&pg=1` | 2,993 | 246 | 0 |
| 同上 `pg=2` | 2,993 | 486 | 0 |
| 同上 `pg=3` | 2,993 | 726 | 0 |
| 苹果CMS 全站无 `t` 列表 | 2,621 | 661 | 0 |
| 苹果CMS `t=2`（电影）第 2 页 | 762 | 242 | 0 |
| `/api/list?cat=tv&sort=heat`（走原站 hot_rank 分支） | 3,193 | 2,198（去掉 COUNT） | 0 |

按 7 天 insights 换算线上预估：仅 4 条纯分类 `COUNT(*)`（249.3 万行/周）就降到 stats 的 ~1–3 行/次，砍掉 **~249 万行/周**；后台四表统计 3 次（71.4 万行/周）改查 stats 后基本归零；列表与搜索叠加 5 分钟 Cache API 与 FTS（占线上大头的是 ≥3 字片名搜索与 2 字搜索去 COUNT），综合可减少原 top 15 查询读量的 **85%～95%**（剩余主要为 1～2 字回退 LIKE 的裸行扫描与少量冷缓存列表请求）。

## 4. 功能、界面与“结果/顺序跟线上一致”验证

### 4.1 同一数据下 改前代码（线上 `8abf1d1`） vs 改后代码 逐响应对比

在本地 workerd D1（同一库 2,500 部真实剧、含 `hot_rank` 前 100 名模拟数据）分别运行 `8abf1d1` 原版 `worker/api/src/index.js` 与本分支新代码，对比 **28 组接口响应**：

- 覆盖：
  - 分页：`/api/list?cat=tv` 第 1、2、3 页；`cat=anime` 第 2 页；苹果CMS `t=1` 第 1、2、3 页；无 `t` 全站列表；`t=2` 第 2 页。
  - 分类/地区：`cat=movie`、`areaGroup=kr` 及叠加 `area` 过滤。
  - 搜索：3 字 `折月亮`、2 字 `肖战`、单字 `肖`（`/api/list?q=` 与苹果CMS `wd=` 各跑一遍）。
  - 详情：`/api/show?id=`（多部不同剧）及苹果CMS `ac=detail&ids=`。
- 结果：**`diffs: []`**
  - 所有非搜索 `/api/list` 的 `items` 数组（含字段与排序）逐字节一致、`total` 一致；`hasMore` 与 `total` 边界一致。
  - 所有非搜索苹果CMS 的 `list` 与 `total`/`pagecount` 完全一致；搜索类苹果CMS 的 `list` 顺序完全一致，结果不足一页时 `total` 完全一致（多页搜索 `pagecount` 始终正确指向有/无下一页，末页 `total` 精确）。
  - 所有详情响应完整 JSON 逐字节一致。

### 4.2 Web 真实浏览器（Playwright Chromium headless，`--mute-audio`）

- 用本分支 `src/` 执行 Vite 生产构建（`VITE_PROXY_BASE=http://127.0.0.1:19180`），后端跑本分支 Worker 本地 D1（2,500 真实剧），静态站与 `/api` 同源反代：
  - 首页正常渲染（94 张海报卡片），`pageerror` = 0。
  - 点导航「片库」：自动分页补足首屏，显示 `已显示 119 部 / 共 2500 部`（`total` 来自 `stats`）。
  - 点分类「电视剧」：自动加载两页后显示 `已显示 120 部 / 共 995 部`（跨页合并无重复、总数精确）；点「电影」显示 `已显示 120 部 / 共 520 部`。
  - 搜索框输入 `折月亮` 回车：命中 1 张卡片；点进详情/播放页：URL 进入 `/player/?id=...`，显示《折月亮》简介、`当前：第1集/共 27 集` 及第1集～第10集选集按钮；点击「第1集」页面正常响应、**全程 `pageerror` 保持 0**（点击播放发起真实解析时，因本地测试环境无上游有效会员会话返回一次 HTTP 502，页面本身无报错；播放解析/选线/重定向链路已由下述测试套件覆盖）。

### 4.3 Android / TV 接口与测试

- TV（TVBox / FongMi / 苹果CMS 协议，Android TV 默认数据源即此）：本地 E2E 实测 `GET /tv/<key>/tvbox.json`（sites 配置正常）、`ac=list`（`total=2500, pagecount=42`）、`t=1&pg=1/2`（`total=995, pagecount=17`）、`wd=折月亮`（`total=1`）、`ac=detail&ids=`（返回《后会友期》详情）全部 **200** 且与改前一致。
- Android：本机 PATH 中无 JDK/gradle 且 `android/` 未带 `gradlew`，未在本机重跑原生 JVM 测试；Android 手机壳与 TV 请求的就是上述 `/api/list`、`/api/show`、`/tv/...` 接口，本次未改字段结构（仅在 `/api/list` 多返回一个可选 `hasMore`、搜索 `total` 置 `null`），并已通过契约测试。真机点测留待合并出包后按流程执行。

### 4.4 自动化测试

- 新增回归测试 `Tests/d1-reads-optimization.test.mjs`（8 条，覆盖：同热度同时间大分组逆序 ID 跨页归并零重复零漏片、NULL 热度/时间戳 SQLite DESC NULLS LAST 排序语义；索引增删与 EXPLAIN 无 TEMP B-TREE；`migrate-v16` 在旧库幂等回填与 FTS 触发器增删改同步；`stats` 在 INSERT/UPSERT 同分类/跨分类/DELETE 下计数准确且 `/api/stats` 零 `COUNT`；列表读 stats 不跑 `COUNT`、跨页含并列热度不重复不漏条；≥3 字 FTS 与 1～2 字回退 LIKE 结果顺序与 LIKE 完全一致、搜索无 `COUNT` 且 `hasMore` 在满页倍数边界准确；5 分钟 Cache API 缓存命中零 SQL、同步 bump 代次后缓存失效）。
- 全量 `node --test --test-concurrency=4 tests/*.test.mjs`：**365 通过 / 0 失败**（未删改任何既有断言来迁就变绿）。
- 常驻门禁 `node scripts/check-web-catalog-display.mjs`：**18/18 通过**。
- 数据库回滚脚本 `worker/api/rollback-v16.sql` 在本地实测：执行后 `stats`/`shows_fts` 及全部 v16 触发器消失，`idx_shows_kind`、`idx_shows_kind_heat` 恢复，`idx_shows_kind_heat_updated` 删除，旧 SQL 正常运行。

## 5. 改动文件清单

- `worker/api/migrate-v16.sql`（新增：`stats` + 触发器、新复合索引、删 2 个冗余索引、`shows_fts` + 同步触发器、`rebuild` 回填）
- `worker/api/rollback-v16.sql`（新增：D1 层回滚脚本）
- `worker/api/schema.sql`（同步为新装库结构）
- `worker/api/src/catalog-query.js`（新增：`searchFilter` / `readKindTotal` / `queryHeatRows` 及归并比较器）
- `worker/api/src/index.js`（接入 stats 总数、搜索 FTS/去 COUNT、`queryHeatRows`、5 分钟缓存与同步 bump 代次、`/api/stats`）
- `src/pages/home.js`（`loadBrowseItems` / `loadBrowsePage` 优先使用 `hasMore` 判断是否还有下一页）
- `worker/api/README.md`（补充 `/api/stats` 与 v16 说明）
- `Tests/d1-reads-optimization.test.mjs`（新增 6 条测试）

## 6. 回滚点与 Ken 点头后的上线步骤（当前未执行）

### 回滚点（已记录）

- Worker 代码回滚点：当前线上 100% 版本 ID **`e22e8a69-e2c7-42ee-96ca-a9921059078e`**（对应 commit **`8abf1d1`**）。
  - 回滚命令：`cd worker/api && npx wrangler rollback e22e8a69-e2c7-42ee-96ca-a9921059078e --name kanju-api`（部署 guard 每次运行也会自动打印它捕获的前版本回滚命令）。
- D1 结构回滚点：v16 上线前的 `kanju-db` 结构即 `schema.sql`（`8abf1d1` 版）+ 原 `idx_shows_kind` / `idx_shows_kind_heat`。若只回滚 Worker 版本，**无需动数据库**（旧代码不读 `stats`/`shows_fts`，新索引不影响结果）；若要彻底清理新增表并恢复旧索引，执行：
  `npx wrangler d1 execute kanju-db --remote --file=worker/api/rollback-v16.sql`。
  - 建议在执行生产迁移前先跑一次 D1 导出或确认 Time Travel 时间点（Cloudflare D1 支持 30 天 PITR 时间点恢复，上线前记录当前 UTC 时间作为 PITR 回滚时间点）。

### 上线顺序（必须按此顺序，避免新代码查不到 `stats`/`shows_fts`）

1. Ken 点头后，将 `perf/d1-reads` 合入 `main`（若 `feat/netflix-badge` 先合，`v15` 与 `v16` 编号天然无冲突；rebase 时注意 `schema.sql` 合并保留双方列/索引即可）。如需 web 端也立即用上 `hasMore` 改进，随 web 正常发布一起部署；**只部署 API 也兼容旧 web**。
2. **先在生产库跑迁移**（`migrate-v16.sql` 远端 `--file` 实测在账号查询接口报 7500 时也能正常完成，一次性读 ~1.5 万行、写 ~2,541 行指标行）：
   `npx wrangler d1 execute kanju-db --remote --file=worker/api/migrate-v16.sql`
   跑完用一次轻量查询核对 `SELECT key,value FROM stats WHERE key='shows'` 与片库数一致。
3. 再在干净 `main` 工作区跑 guard 部署 API：
   `node scripts/deploy-api-guard.mjs`（自动校验 HEAD 与 `origin/main`、打 `deploy kanju-api @ <sha>` message、做线上冒烟并给出回滚命令）。
4. 部署后用 `/api/stats`、`/api/list?cat=tv`、`/api/list?q=折月亮`、苹果CMS 列表各抽查一次，并观察次日 `wrangler d1 insights kanju-db --sort-by=reads --timePeriod=1d --limit=15` 的 `COUNT(*)` / `LIKE` 条目下降情况。

## 7. 审核返工记录

- 第 1 轮「审核开发二」结论：不通过（2 个阻塞项），本 commit 前的 `c4f0749` 对应问题如下，均已修复并补防回归测试：
  1. **苹果CMS 拆查 SQL 与 JS 归并排序键不一致**：原 `maccmsVod` 传 `idTiebreak: false`（SQL 无 `id ASC`），但 `heatRowCompare` 用 `id` 兜底；同热度同更新时间的大分组被单类 `LIMIT` 截断后，各页 SQL 候选集与 JS 重排结果不一致（审核实测 160 部 3 页仅 120 个唯一 ID）。修复：`queryHeatRows` 统一强制 `ORDER BY heat_value DESC, updated_ts DESC, id ASC`，移除 `idTiebreak` 选项，SQL 与 JS 归并共用同一严格全序。新增测试：160 部、两类型、同热度同时间、逆序插入 ID，苹果CMS `t=1` 3 页与 `/api/list` 3 页均 160 唯一 ID 且与 SQL 全序逐条一致。
  2. **NULL `heat_value` 被当成 0 参与比较**：SQLite `DESC` 将 `NULL` 排在所有非 NULL 数值（含 0、负数）之后，原 `Number(a.heat_value ?? 0)` 会把 NULL 热度剧排到 0/负热度剧之前。修复：`heatRowCompare` 对 `heat_value` 和 `updated_ts` 均显式处理 NULL（`NULL` 排在非 `NULL` 之后），非 NULL 再按数值/字符串比较，完全对齐 SQLite `DESC NULLS LAST`。新增测试：NULL 热度、-5、0、10 热度及 `NULL`/`非NULL` `updated_ts` 混合，接口顺序与 SQLite `ORDER BY heat_value DESC, updated_ts DESC, id ASC` 完全一致。
  - 返工后复测：专项测试 **8/8 通过**，全量测试 **365 通过 / 0 失败**；`diffs: []`（28 组改前改后响应一致）与 `pageerror=0` 结论保持，已按统一 `id ASC` 后的真实实测更新上方 `rows_read` 对照表。
