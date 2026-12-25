# Netflix 周榜片库匹配覆盖预览验收报告（fix/netflix-match-coverage，2026-12-25）

## 0. 安全边界（严格遵守）
- 分支从最新 `origin/main`（`5fbc6f1`，含 `dcca6e1`、`80c449e`、`5fbc6f1`）拉出；只改 `worker/api`、`scripts/sync-netflix.mjs`、周榜页显示 `src/pages/netflix.js` 及测试与证据文件。
- **全程未写生产 `kanju-db`、未 push 到生产管理接口、未部署 Worker、未合 `main`**。生产写库需 `--allow-prod-write` 并等 Ken 看完预览点头；后端上线只能从 `main` 走部署守卫。
- 预览库：本地 SQLite 快照 `%TEMP%/nfx-coverage-preview.sqlite`（基线从生产只读按主键分页拉取最新 5,883 部 `shows` 与当期 120 条周榜生成；基线快照另存未改动的 `nfx-coverage-base.sqlite`）。所有脚本写库均只作用于该本地预览库，生产 D1 零写入。
- 预览服务：本地 Node HTTP 直接调用真实 `worker/api/src/index.js` 的 `worker.fetch`（node:sqlite 适配 D1），页面以 `VITE_PROXY_BASE=http://127.0.0.1:8802` 本地构建后用无头 Chrome 打开。未改动安卓/TV 代码（无需 Artemis）。

## 1. 原站搜索方式核查（任务 4 前置）
- `GET /v1/browse/catalog` 的 **`q` 查询参数真实支持关键词搜索**（实测 `q=信号` 返回《信号》2016、《第二个信号》等 8 条相关卡）。
- `keyword`、`query` 参数被忽略（返回全站热度榜），`/v1/search` 404；`/v1/suggest` 有返回（结果在 `suggestions` 字段）。
- 因此自动补抓采用 `/v1/browse/catalog?scope=public&sort=heat_desc&limit=20&page=1&q=<TMDB中文名或港台名>` 搜原站，匹配后按现有 `worker/api/src/sync.js` 的 `UPSERT_SHOW` + `syncEpisodes` 入库流程（`syncSingleShow` 复用同一函数），并写 `tmdb_id` / `tmdb_media`。节流沿用原站 `server/kanju-client.mjs` `throttle`（Worker 管理接口侧沿用 `fetchJson` 的 `throttle`）。每周最多补抓 60 条，用 `meta` 表 `netflix_auto_ingest_count:<weekStart>` 按周计数，重复运行不会超额。

## 2. 周榜加日本 JP
- `NETFLIX_TOP10_REGIONS = ['GLOBAL','HK','TW','SG','KR','JP','US']`（7 地区 × 2 类型 × 10 名 = 140 条）；官方 TSV 实测 JP 当期 Films/TV 各满 10 条。
- 海报 N 标 `NETFLIX_REGIONS` 仍为 `HK/TW/SG/KR/US` 五地不变。周榜页新增「日本」页签，不加新页面、不加新筛选。

## 3. 改前 / 改后对比（周期 2026-12-14 ~ 12-20）

### A. 同口径对比：原 6 地区（全球+HK/TW/SG/KR/US，共 120 条）
| 指标 | 改前 | 改后（预览，严规则） | 说明 |
| --- | ---: | ---: | --- |
| TMDB 对上数（条目位） | 116 | 116 | 本项保持（另有 4 条 TMDB 未匹配，7 地区合计 133/140） |
| 片库有数（周榜显示为片库有且可点） | 61 | **90** | 改前线上接口未扣 0 集可播，改后接口已扣 0 集可播仍净增 29 条 |
| 新补抓入库数 | 0 | （计入下表 25 条总量） | 见说明 |
| 待人工确认数 | —（旧版无此清单） | 见 7 地区合计口径 | — |

### B. 含日本的新口径：7 地区（全球+HK/TW/SG/KR/JP/US，共 140 条）
| 指标 | 数值 |
| --- | ---: |
| 总条目 | 140 |
| TMDB 对上数（条目位，脚本审计） | **133**（TMDB 未对上 7 条） |
| 片库有数（真实 `/api/netflix/top10` 接口，`inLibrary=true` 且可点） | **105** |
| 　其中各地区片库有数（满分为各地区 20 条 = 电影 10 + 剧集 10） | 全球 15、HK 17、TW 17、SG 13、KR 16、JP **15**、US 12 |
| 新补抓入库数（本次预览真实抓进预览库并写 `tmdb_id`/`tmdb_media`） | **25**（全部成功、0 错误，周额度 25/60，明细见 `top10-latest-audit.md`「本周自动补抓入库明细」） |
| 待人工确认数（`top10-latest-audit.md`「待人工确认」清单项数） | **21**（另有片库正向自动匹配阶段转入人工确认的候选/别名/无年份项，汇总于 `forward-strict-links.json` `rejectedCount`） |

注：`inLibrary` 统计的是**显示层片库有可播片**的条目数（已扣除 0 集可播；与 DB `in_library` 关联数一致，因本期预览库 105 条关联全有可播 token）。DB `in_library` 关联为 105 条（含补抓新增的 25 条）。反向匹配（2b）在本次真实数据上增量为 0 的原因是预览先跑了正向 2a 已把这些片匹配上 `shows.tmdb_id`；2b 反向+双向确认链路已由 `Tests/netflix-coverage.test.mjs` 中的 `runWeeklySync` 端到端用例独立验证通过。

## 4. 库内 tmdb_id 与手动对照表变化
- 原库有 `tmdb_id`：**3,576** 条（61%）。
- 本次严筛选自动写入 `tmdb_id` + `tmdb_media`：**174** 条（全部为有效库内年份、TMDB 主名/原名/冒号主标题严格匹配；短剧额外要求同年）。
- 独立片库手动对照表 `NETFLIX_SHOW_MANUAL_MAP` 写入：**2** 条（《信号》→ 64840 tv、《EVA 新世纪福音战士新剧场版1.11序》→ 15137 movie，均已人工核实 TMDB 详情）。
- 自动补抓入库的新片直接带 `tmdb_id`/`tmdb_media`：**25** 条。
- 合计预览 `shows` 有 `tmdb_id` 数：**3,576 → 3,782**（总片数因补抓从 5,883 → 5,908）。
- **转人工确认而不自动写**：初版宽筛的 454 条自动候选经人工复核发现别名撞名、短剧跨年、库内无年份、`XX剧场版`统称配单片等风险后，规则收紧并撤回不再达标项；未写入的 **279** 条候选/原因已记入 `forward-strict-links.json` `rejectedItems` 供人工对照表确认。

## 5. 三部指定片验收（当期都在榜，已真实显示片库有且能进详情）
数据与接口见 `preview-api-verification.json`，无头 Chrome 打开页面与详情页见 `chrome-verification-summary.json`（`pageErrorCount = 0`，3 个详情页 `newPageErrors = 0` 且正文含目标片名）：
| 片 | 榜单位置（部分） | 关联方式 | 预览显示片名 | 详情页 /api/show | 集数可播 |
| --- | --- | --- | --- | --- | --- |
| 《信号》 | KR 剧集 #9 | 手动片库表（TMDB 主名被写为「第二个信号」，人工核实 64840 即 Signal S1） | 信号 | 200，title=信号 | 16/16 |
| 《潜伏6》 | HK 电影 #6、TW #9、SG #10、KR #8 | 正向冒号主标题自动唯一匹配 | 潜伏6 | 200，title=潜伏6 | 2/2 |
| 《EVA 1.11序》 | HK 电影 #8、JP 电影 #8（新增日本后也在榜） | 手动片库表（需求已给 15137） | EVA 新世纪福音战士新剧场版1.11序 | 200 | 1/1 |

截图：`desktop-hk-movie-weekly.png`（含日本页签、潜伏6、EVA）、`desktop-jp-tv-weekly.png`、`desktop-kr-tv-weekly.png`、`detail-insidious6.png`、`detail-eva-111.png`、`detail-signal.png`。

## 6. 20 条新写 tmdb_id 人工核对
- 见 `tmdb-sample-20.md` 与 `tmdb-sample-20.json`：**20/20 人工核对一致**，跨年项均符合允许的年份 ±1 规则。
- 核对过程中真抓出并修掉的问题：仅别名撞名（柳条人→Wicker/编个丈夫）、短剧跨年（神龙出渊 2024/2025）、库内无年份自动写、以及「名侦探柯南剧场版（统称）」被冒号前缀规则配到具体某部剧场版。对应规则已全部收紧并加防回归单测。

## 7. 季剧与「0 集可播」与每日重算
- 季剧：选中 `tmdb_media='tv'` 且季号对应（如库内 `XX 第二季` 而非 `XX 第1季`）的 `show_id`；`tmdb_id` 仍为剧集系列 id，点进去跳对应季详情（单测 `chooseLibraryRowForEntry` 覆盖）。
- 「0 集可播」：`netflixTop10Payload` 按 `episodes.token` 统计可播集（走 `idx_episodes_show` 只查当周涉及影片），有分集行但 0 可播时返回 `inLibrary=false, showId=null, playableCount=0`；前端 `src/pages/netflix.js` 同样检查 `playableCount`，不渲染跳转链接、保留灰色「暂无片源」。预览页实测灰色卡（如 `Proxies`/`我是单身`）`href` 为空。
- 每日刷新立即生效：脚本 `--badges` 默认在刷新标识后执行 `relinkCurrentTop10`（也可单独 `--relink-top10`）。预览实测写库 176 条新映射后，未跑周三 TSV 重抓就直接重算当前 120 条周榜的 `in_library/show_id` 并立即生效。`runBadges` 也会在老数据 `tmdb_media` 为空时自动回退验证 `/movie` vs `/tv` 并回填 `tmdb_media`。

## 8. 测试与已知失败
- 新增 `Tests/netflix-coverage.test.mjs`（13 个用例）+ 更新 `Tests/netflix.test.mjs` 中因「周榜加日本 140 条」和新增 `tmdb_media` 参数而需同步的测试数据/mock（断言未放宽，含 JP 缺失仍拒绝原子替换）。专项 `Tests/netflix.test.mjs Tests/netflix-coverage.test.mjs` **27/27 通过**。
- 前端 `vite build` 构建通过；本地无头 Chrome（`--headless=new --mute-audio`）周榜页 + JP 页签 + 3 个详情页 **pageerror = 0**；测试完已关闭本次 Chrome。
- 全量 CI 同款 Node 门禁 `node --test --test-concurrency=4 ios/Tests/*.test.mjs Tests/*.test.mjs`：**592 条中 587 过、5 条「已知失败」**——5 条全部来自 `ios/Tests/coverPathGuard.test.mjs` 的符号链接用例在当前 Windows 环境 `EPERM`（无权创建 symlink，基线已知 Windows 失败，CI macOS 上执行），与本次 Netflix 后端改动无关；除这 5 条外无其他失败。
- D1 读取约束：前端 `/api/netflix/top10` 不新增任何片名匹配或逐条 LIKE（只按 `show_id IN (...)` 查当周的 shows 与对应分集计数，列有索引且有 300s 公共缓存头）；全表拉取与标题匹配全部只在同步脚本内存里做一次。

## 9. 生产上线前提醒（本次未执行）
1. 须先在目标 D1 执行 `worker/api/migrate-v17.sql`（`ALTER TABLE shows ADD COLUMN tmdb_media TEXT NOT NULL DEFAULT ''`，非幂等，用 `PRAGMA table_info` 确认列不存在再执行一次）——**必须在部署新 Worker 代码之前完成**，否则新 `SELECT ... tmdb_media` 查询会报列不存在。
2. 生产写映射/周榜/补抓须带 `--allow-prod-write`（且确认 Ken 点头），补抓生产开启 `--auto-ingest` 前建议先看本期预览补抓明细。Worker 部署只能从合并后的 `main` 走 `scripts/deploy-api-guard.mjs`（本次按要求不部署、不合 main）。
