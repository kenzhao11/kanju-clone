# kanju-api · Cloudflare Worker + D1

线上地址：https://kanju-api.kenzhao123.workers.dev
D1：`kanju-db`（`41dca879-dd13-416f-acf0-3ca6e8feb9a1`）

## 部署

新建空 D1 数据库时执行 `schema.sql`。已有数据库先检查并只执行尚未应用的增量迁移，再执行 schema 和部署；不要对已有数据库重放 `migrate-v7.sql`，因为 SQLite 不支持 `ADD COLUMN IF NOT EXISTS`。

```powershell
cd worker/api
# 新数据库：
wrangler d1 execute kanju-db --remote --file=schema.sql
# 旧数据库：先检查 sources.quality；缺列时执行一次 v7，然后都执行幂等的 v8 与 schema。
wrangler d1 execute kanju-db --remote --command="PRAGMA table_info(sources)"
wrangler d1 execute kanju-db --remote --file=migrate-v7.sql  # 仅当 quality 列不存在
wrangler d1 execute kanju-db --remote --file=migrate-v8.sql
wrangler d1 execute kanju-db --remote --file=migrate-v14.sql  # 仅当 users.avatar 列不存在
wrangler d1 execute kanju-db --remote --file=schema.sql
# 部署必须经仓库根目录 scripts/deploy-api-guard.mjs 门禁；禁止直接运行 npx wrangler deploy。
npm run deploy
'<上游签名密钥>' | wrangler secret put KJ_SECRET   # 加密 Secret，不是明文 var
```

v7 migration 仅新增 `sources.quality` 列，不改写或删除现有来源记录。v8 用 `CREATE TABLE/INDEX IF NOT EXISTS` 安全重复执行；记录仅来自已登录会话；每次 `/api/play` 为已登录用户签发绑定用户、作品、集数、线路且 30 分钟过期的 HMAC 凭证，`attemptId` 不可自造，并按凭证唯一键去重。凭证只在响应中生成，不复用共享播放缓存。浏览器反馈只更新播放历史统计，不能改写 Worker 确认的串集健康状态。部署前应先备份/核对远端 D1，并确认 v7 列状态；本任务未对远端 D1 执行迁移。

## 数据同步（从本地 SQLite）

```powershell
node server/export-d1.mjs           # 生成 worker/api/sql/*.sql（INSERT OR REPLACE）
$files = Get-ChildItem worker/api/sql/*.sql | Sort-Object Name
foreach ($f in $files) { wrangler d1 execute kanju-db --remote --file=$f.FullName }
```

## 首页栏目 / 分类热榜同步（v5）

原来首页各栏是按库内 `heat_value` 现拼的，和各分类热榜只同步了「电视剧」，
所以电影、综艺、动漫、以及栏目顺序都和原站对不上。现在：

- `src/feed-sync.js` 把原站 `/v1/feed/home` 的 **11 个栏目原顺序、原标题、原条目**
  写进 D1 `feed_rows`，`/api/home-feed` 直接按这个顺序输出；
- `hot_rank` 保存 电视剧(series)/电影(movie)/综艺(variety)/动漫(anime) 的 `heat_desc` 名次，
  `/api/list?cat=…&sort=heat` 按名次排序，第一屏与原站一致；
- 原站首页没有综艺栏目，接口层按综艺热榜补一栏「综艺热播」；
- 分集改成 `src/episodes.js` 共用：上游标称集数 > 库内实际分集数时补尾部，
  只有枚举完整且达到标称集数才裁剪，避免「显示 20 集只能播 17 集」和超长剧丢集。

手动同步（每段控制在 30 秒内，避免 Worker 请求超时）：

```powershell
node sync-all.mjs feed 6      # 首页 11 栏目 + 缺集补全
node sync-all.mjs hot 3       # 四个分类热榜（100 名/类）
node sync-all.mjs update 4    # 最近更新的新剧/新集
```

`wrangler.toml` 的 Cron（UTC 18:00 = 北京 02:00）会依次跑 feed → hot → update。

## 接口

| 路径 | 说明 |
| --- | --- |
| `/api/health` | 服务状态与行数 |
| `/api/list?cat=tv&q=&page=1` | 列表/搜索（非搜索返回 `stats` 精确 `total`，搜索 `total=null` 并返回 `hasMore`） |
| `/api/stats` | 从 `stats` 表读取 shows/episodes/sources/origin_defaults 计数（替代四表 `COUNT(*)`） |
| `/api/home-feed` | 首页各分区与本周日历（统一缓存） |
| `/api/show?id=` | 详情 + 分集 + 线路健康度 |
| `/api/lines?show=&ep=` | 该集可选线路（官方/普通） |
| `/api/play?show=&ep=&line=` | 解析并校验后返回直链 |
| `/api/playback-result` | 登录后 POST `{showId,provider,ok,attemptId}`；按播放尝试去重，探测结果不计入实播历史 |
| `/api/audit?show=` | 线路体检结果 |
| `/api/progress` | 播放进度读写 |
| `POST /api/auth/register` | 账号注册，返回 30 天会话令牌 |
| `POST /api/auth/login` | 账号密码登录 |
| `GET /api/auth/me` | 校验当前会话（返回 avatar） |
| `PUT /api/auth/avatar` | 登录用户选择内置头像（白名单 id） |
| `POST /api/auth/logout` | 注销当前会话 |
| `GET/PUT/DELETE /api/user/progress` | 登录用户的观看记录与断点进度 |
| `POST /api/sync` | 手动触发增量同步（需 `x-sync-key`） |

账号接口使用 `Authorization: Bearer <token>`。密码以 PBKDF2-SHA256 加盐保存，
数据库保存的是会话令牌哈希；观看进度按用户存储，可跨浏览器和设备续看。

## D1 读量优化（migrate-v16）

- 非搜索列表总数与四表统计读 `stats` 表（触发器自动维护）；查行数请用 `/api/stats` 或 `SELECT key,value FROM stats`，不要再跑四表 `COUNT(*)`。
- 苹果CMS热度列表按 `content_kind` 拆查 `(content_kind, heat_value DESC, updated_ts DESC)` 索引后归并；首页、`/api/list` 非搜索与苹果CMS非搜索列表走 Workers Cache API 缓存 5 分钟，同步后 bump `meta.catalog_cache_epoch` 立即换缓存键。
- 搜索：含连续 ≥3 字片段时走 `shows_fts`（FTS5 trigram，触发器同步）缩候选再套原 `LIKE` 保证结果一致；单字/两字自动回退 `LIKE`。上线前先执行 `migrate-v16.sql`（回滚脚本 `rollback-v16.sql`）。

## Netflix 周榜片库匹配与 tmdb_media（migrate-v17，分支 fix/netflix-match-coverage）

- `migrate-v17.sql` 给 `shows` 新增 `tmdb_media`（`'movie'|'tv'|''`）：记录该 `tmdb_id` 在 TMDB `/movie` 还是 `/tv` 命名空间对上；周榜接口优先按它判断影片/剧集类型，不再只看 `content_kind`。迁移后 `tmdb_id` 与 `tmdb_media` 由同步脚本写库。
- 周榜地区为 `GLOBAL + HK/TW/SG/KR/JP/US`（含日本，共 7 地区 × 2 类型 × 10 名 = 140 条）；海报 N 标上架地区仍保持 `HK/TW/SG/KR/US` 五地不变。
- 管理接口（均需 `x-sync-key = sha256(KJ_SECRET + ':sync')` 前 16 位）：新增 `GET /api/admin/netflix/top10`、`POST /api/admin/netflix/top10-relink`（只更新已存在周榜行的 `show_id/in_library/display_title`）、`POST /api/admin/netflix/ingest`（按现有入库流程补抓单部并写 `tmdb_id/tmdb_media`，`meta` 表按周强制上限 60 条）。`badges`/`tmdb-map` 支持可选 `tmdbMedia` 写入。
- `/api/netflix/top10` 增加 `playableCount`：片库有关联但 0 集可播（有分集行但 token 全空）时 `inLibrary=false`，前端保持灰色「暂无片源」且不跳转。
- 同步脚本 `scripts/sync-netflix.mjs`：新增 `--link-tmdb`（正向三语言+年份±1+详情别名复核唯一候选）、`--relink-top10`、`--sqlite-file <path>`（本地预览 SQLite 跑全流程，零生产写库），`--weekly` 支持 `--auto-ingest`（原站 `/v1/browse/catalog` 的 `q` 关键词搜索补抓，每周≤60 条），`--badges` 默认跑完后重算当前周榜 `in_library/show_id`（`--no-relink-top10` 可关）。片库手动对照表在 `worker/api/src/netflix-show-manual-map.js`（与英文名对照表分开）。

## 增量同步

`wrangler.toml` 里配置了 Cron：`0 18 * * *`（每天 UTC 18:00，即北京时间 02:00）。

- 数据源：`/v1/browse/catalog?scope=public&sort=update_desc&limit=20&page=N`
- 每天依次同步最近更新和热门电视剧（每类最多 10 部 / 3 页）
- 新剧会补详情简介与全部分集（最多 8 页 × 48）
- 水位线：`meta.last_sync_at`，回看 3 天
- 手动触发：`x-sync-key = sha256(KJ_SECRET + ":sync")` 前 16 位

## 说明

- 匿名访客 cookie 存在 D1 的 `meta` 表，冷启动自动复用
- 官方 1080P 需要该 cookie；`resolve-line` 是 `POST`
- 播放前按媒体类型做内容指纹比对（HLS 首片字节、MP4 源地址和长度）；串集线路自动拉黑
- `KJ_SECRET` 已用 `wrangler secret put` 存为加密 Secret（`secret_text`），不再有明文变量

## 苹果CMS v10 / TVBox 兼容接口（feat/maccms-api）

仅通过密钥路径暴露，不走站点 cookie 门：

- `/tv/<TVBOX_KEY>/api.php/provide/vod?ac=list`：分类、片单、`t`/`pg`/`wd` 分页搜索
- `/tv/<TVBOX_KEY>/api.php/provide/vod?ac=detail&ids=...`（`ac=videolist` 同义）；不带 `ids` 的 `ac=detail`/`ac=videolist` 也按 `t`/`pg`/`wd` 分页列表返回（兼容 FongMi `site.type=1` 的分类请求）
- `/tv/<TVBOX_KEY>/tvbox.json`：TVBox 配置，`sites[0]` 为 `apu` / `阿噗影视`
- `/tv/<TVBOX_KEY>/play/<show>/<ep>/<lineKey|default>.m3u8|.mp4`：302 到片源直链

密钥用 Worker Secret 保存，`kanju-api` 与 `zhuiju-web` 都要设置：

```powershell
wrangler secret put TVBOX_KEY
```

行为边界：
- `list`/`detail` 只读 D1，不调用上游，也不经阿里云 CN 中转；`detail` 不解析直链。
- 集数表超过 6 小时按现有 `isEpisodesStale` 逻辑在 `waitUntil` 后台刷新，不挡本次返回。
- 线路第一条固定为「默认」并覆盖全部集；其余线路只来自 `sources` 表中 `status='ok'` 的记录，按 `lineKey` 跨集对齐、按 `orderLines` 排序；某集没有该线路就不列这一集，不做逐集补全。展示线路名会清洗 `$`/`#`，但播放地址里的 `lineKey` 保留原始标签并做 URL 编码。
- 播放端点指定具体 `lineKey` 时按原线路严格匹配，不可用直接返回错误，不静默换线；只有「默认」按网站规则自动选线并允许回落。需要 Referer/额外请求头的线路在探测阶段不会以 `ok` 落盘，因此不会出现在列表中；`/play` 不做视频代理。
- 密钥错或缺：`vod` 返回空 `list`，`tvbox.json` 返回空 `sites`，`/play` 返回 403。两份 `wrangler.toml` 显式关闭 `[observability]`/Workers Logs；日志和错误响应不输出完整 URL 或密钥（`zhuiju-web` 转发 `/tv/` 异常时只返回固定错误）。

## 第三轮修复（fix/server-round3，migrate-v18）

- 迁移脚本 `scripts/round3-migrate.mjs`：幂等补列/建表（`shows.pinyin_full/pinyin_initials/merge_key`、`show_merges`、`merged_sources`、`play_format_cache`）→ 回填全拼/首字母与合并键 → 按规则合并重复条目；支持 `--db <D1_ID>`（D1 HTTP API，凭据只读环境变量 `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`）与 `--sqlite <file>` 本地预演，`--dry-run` 只出计划，`--report <json>` 输出合并组明细。
- 分类对应表统一在 `src/content-kind.js`：`series/short_drama→1 电视剧`、`movie→2 电影`、`anime/animation→3 动漫`、`variety/documentary/sports→4 综艺`；`/tv` 与 `/api/list` 共用，网页综艺分类补回漏掉的 `sports`。上游个别标错（如《鱿鱼游戏 第2季》被标 variety、部分真人剧被标 anime）不按片名硬编码改类。
- 重复合并规则：规范化片名相同（NFKC + 小写 + 去空白标点）+ 两年份非空且相同 + 映射后分类相同；主条目取分集实际条数多者，同则入库更早者。副条目线路写入 `merged_sources`（重名标签追加 2/3…），旧 id 记入 `show_merges`：详情/播放/线路/进度接口自动映射到主条目；同步入库（`sync.js`）对新条目调用同一合并逻辑。
- 全拼搜索：`src/pinyin.js` 提供全拼与首字母；`/tv` 的 `wd` 与 `/api/list` 的 `q` 支持片名包含（忽略大小写空格）、首字母包含、全拼前缀，排序片名直中在前、其余保持原排序；`/tv` 搜索 `total/pagecount` 精确计入拼音命中。
- 播放地址后缀：详情里默认线路按 `play_format_cache`（`/tv/<key>/play` 实际探测后落库）→ 原站默认对照表 → 已落盘 sources 推断真实格式，MP4 用 `.mp4`、HLS 保持 `.m3u8`；推断不出时保持 `.m3u8`。播放端点同时接受 `.m3u8`/`.mp4`，旧地址继续 302 到同一视频。
- 评分：上游 kanju32 接口（catalog/browse/detail/resolve）没有 `vod_score`/`vod_douban_score` 或任何评分字段，未做采集与补历史；详情预留 `vod_score` 字段固定返回空字符串，不编造、不抓第三方。

### 3b 规则调整（覆盖上面第三轮的合并/搜索口径）

- 合并第四条件：分集数（`episodes` 表实际行数）相同，或其中一条为 0 集；主条目在一方为 0 集时取有集者，否则取入库更早者，再同取 id 升序。一次性判定：已写入 `show_merges` 的组合不再拆开，已合并副条目后续同步跳过、不参与再分组。
- 副条目隐藏不删除：副条目在 `shows`、`episodes`、`sources`、`progress`、`user_progress`、`danmaku`、健康度等表的原行全部保留；进度（`progress`/`user_progress` 保留更新时间较新者）与弹幕「复制」到主条目。列表、搜索、`ac=detail`（无 ids）、`netflix/top10`、`/api/list`、`/api/home-feed`、`/api/home-calendar`、`/api/stats`（`shows` 计数与 `kind:*` 分类计数在读时扣除副条目，不改 `stats` 表存储值）与 `hot_rank` 展示均排除副条目；旧 id 请求详情/播放/线路/进度/弹幕仍映射主条目。只回滚 Worker 代码后旧代码忽略 `show_merges`，副条目原样回到列表，`stats` 与全表数一致，无需数据修复。
- 搜索三组排序：①片名包含（忽略大小写空格）②首字母或全拼完全等于查询词 ③其它命中；多组命中归最前组，组内保持 `heat_value DESC, updated_ts DESC`；命中条件与分页字段含义不变。
- 上线备份与回滚建议改用 Time Travel：迁移前 `wrangler d1 time-travel info kanju-db` 记录书签；出问题 `wrangler d1 time-travel restore kanju-db --bookmark <BOOKMARK>`（免费版保留 7 天，官方文档说明恢复不额外计行数/费用）。
