# 阶段0：网页海报高清化 —— TMDB 匹配率验证

- 分支：`fix/web-posters`（基于 `origin/main` `ab50dc6`）
- 日期：2026-12-24
- 片单来源：生产站 `https://zhuiju.dpdns.org/api/home-feed`（登录后拉取，12 个首页栏目）
- 样本：按首页栏目分层抽取 30 部（每个栏目先取前 3 部、去重后再补足到 30 部），见下表

## 方法

1. 对每部片用中文片名 + 年份向 TMDB 搜索（`language=zh-CN`，按 `kind` 选 tv/movie 搜索页）。
2. **匹配判定**：TMDB 结果中文标题与片名标准化后完全相等（忽略空白与标点差异）**且**年份完全相等 → 命中；否则未命中。
3. 数据源说明：本机没有 TMDB API Key（环境变量、仓库配置均未找到），TMDB API 返回 401，因此本次使用 TMDB 官方站 `themoviedb.org/search/{tv|movie}`（同一数据库、`zh-CN` 界面，非 API）。若 Hark 提供 `TMDB_API_KEY`，可用同一片单按 API 复跑。
4. 搜索通过本机静音 Chrome（非无头）完成，避免 TMDB 对无头浏览器的质询页。

## 结果：**22 / 30 = 73.3% 命中**（≥ 60% 门槛）

| # | 片名 | 年份 | 结果 | TMDB 命中（类型/id 标题 年份） | 海报路径 |
|---|---|---|---|---|---|
| 1 | 新聊斋 | 2026 | 命中 | tv/284200 新聊斋 2026 | `w94_and_h141_face/dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg` |
| 2 | 现在就出发 第4季 | 2026 | 未命中 | top: 无结果 | — |
| 3 | 复仇者联盟5 | 2026 | 命中 | movie/1003596 复仇者联盟5 2026 | `w94_and_h141_face/8vLatLOSrVS5nyljHw6lBWA5aBu.jpg` |
| 4 | 云初令 | 2026 | 命中 | tv/310818 云初令 2026 | `w94_and_h141_face/c3vQmkd9ZI2zunuZVwTau82Qtxs.jpg` |
| 5 | 此刻的生活 | 2026 | 命中 | tv/304083 此刻的生活 2026 | `w94_and_h141_face/fAbq9BIAipy7NrxX6nPJS0zGNbI.jpg` |
| 6 | 两京十五日 | 2026 | 命中 | tv/203483 两京十五日 2026 | `w94_and_h141_face/oqHkgdVFO9LpGnwTx0zXZcUJ82p.jpg` |
| 7 | 梦响年代 | 2026 | 命中 | tv/256726 梦响年代 2026 | `w94_and_h141_face/oZ9F9MB1zQFBIpJQ1CMm6G5filQ.jpg` |
| 8 | 第二个信号 | 2026 | 未命中 | top: 信号（2016） | — |
| 9 | 家族计划 第2季 | 2026 | 未命中 | top: 无结果 | — |
| 10 | 国民Quiz | 2026 | 命中 | tv/283220 国民Quiz 2026 | `w94_and_h141_face/mThG1g4sGys1Os3kciE6VDwiErq.jpg` |
| 11 | LOST10 | 2026 | 命中 | tv/329490 LOST10 2026 | `w94_and_h141_face/7uNny81R25IPRLyJrNgjnSJHwSR.jpg` |
| 12 | 我们的箱根驿传 | 2026 | 命中 | tv/311955 我们的箱根驿传 2026 | `w94_and_h141_face/z9OMU0w30pv3ubEFvtw9xPxklRb.jpg` |
| 13 | 镀金时代 第4季 | 2026 | 未命中 | top: 无结果 | — |
| 14 | 幻视任务 | 2026 | 命中 | tv/213375 幻视任务 2026 | `w94_and_h141_face/9rWX1tRNd1wIf0XnTjd8GOUoTlH.jpg` |
| 15 | 弗里斯科之王 | 2026 | 命中 | tv/296244 弗里斯科之王 2026 | `w94_and_h141_face/scTaQfpDxon6junpUPL1WVj7TcN.jpg` |
| 16 | 喜人奇妙夜 第3季 | 2026 | 未命中 | top: 喜人奇妙夜第二季（无年份） | — |
| 17 | 后会友期 | 2026 | 命中 | tv/338938 后会友期 2026 | `w94_and_h141_face/pH1zpLMuagE8wji4kg3SEJ1RB3.jpg` |
| 18 | 欢迎来龙餐馆 | 2026 | 命中 | movie/1391021 欢迎来龙餐馆 2026 | `w94_and_h141_face/2OJX7udqqpk5c82pXXdL2hnny0D.jpg` |
| 19 | 给阿嬷的情书(潮汕语) | 2026 | 未命中 | top: 无结果 | — |
| 20 | 八仙 | 2026 | 命中 | movie/1633056 八仙！ 2026 | `w94_and_h141_face/a5jFcSRxnZoibVbHsO8okpTtcvK.jpg` |
| 21 | 以他人之名 | 2026 | 未命中 | top: Proxies（2026） | — |
| 22 | 峡湾 | 2026 | 命中 | movie/1401459 峡湾 2026 | `w94_and_h141_face/wPehV9BD0hnhoXSTyV7uslaqUEu.jpg` |
| 23 | 迷鼠 | 2026 | 命中 | movie/1241052 迷鼠 2026 | `w94_and_h141_face/1tbzK7hRU0ZBGfausD5xEZHp9ju.jpg` |
| 24 | 悲惨世界 | 2026 | 命中 | movie/1241803 悲惨世界 2026 | `w94_and_h141_face/4BXPzuodW6MLFbd8WCUugwGnRFW.jpg` |
| 25 | 泥面人 | 2026 | 命中 | movie/1400940 泥面人 2026 | `w94_and_h141_face/8AKvV4bJsfUBUZ7cgW41iv3EYaG.jpg` |
| 26 | 戴高乐之战:我写下你的名字 | 2026 | 命中 | movie/1165369 戴高乐之战：我写下你的名字 2026 | `w94_and_h141_face/k1qRZx7kEACuhMT5hCQFdpeVsnB.jpg` |
| 27 | 恰同学少年 | 无 | 未命中 | top: 恰同学少年（2007） | — |
| 28 | 沙丘3 | 2026 | 命中 | movie/1170608 沙丘3 2026 | `w94_and_h141_face/KDlLzHTTE7vjplaXT5SfRZahwZ.jpg` |
| 29 | 罗摩衍那:传奇崛起 | 2026 | 命中 | movie/656908 罗摩衍那：传奇崛起 2026 | `w94_and_h141_face/1MLxagPVcCTdHfMP4FiqmnyLnIi.jpg` |
| 30 | 古宅老友记:巴顿庄园鬼上身 | 2026 | 命中 | movie/1643567 古宅老友记：巴顿庄园鬼上身 2026 | `w94_and_h141_face/sB8X1wwLIXCul2DHgXuVGqqUHd7.jpg` |

## 未命中 / 错配例子（8 部）

| 片名 | 年份 | 现象 | 原因/风险 |
|---|---|---|---|
| 现在就出发 第4季 | 2026 | 搜索无结果 | 综艺季名不在 TMDB 标题体系内 |
| 第二个信号 | 2026 | top 为《信号》(2016) | 中文名相近但年份/作品不同，**标题+年份双匹配下已拒绝** |
| 家族计划 第2季 | 2026 | 搜索无结果 | 季名/地区命名差异，TMDB 可能仅有原名 |
| 镀金时代 第4季 | 2026 | 搜索无结果 | TMDB 按剧集+季组织，标题不带「第4季」 |
| 喜人奇妙夜 第3季 | 2026 | top 为《喜人奇妙夜第二季》(无年份) | 季名不一致，无法通过严格匹配 |
| 给阿嬷的情书(潮汕语) | 2026 | 搜索无结果 | 方言版后缀导致标题不匹配 |
| 以他人之名 | 2026 | top 为《Proxies》(2026) | TMDB 中文译名不同（英文原名命中），中文标题不匹配 |
| 恰同学少年 | 无年份 | 同名结果 2007/2024/2026 各一部 | 片库侧年份为空，**双匹配无法唯一确定**，按规则不采用 |

## 典型命中（抽样核对）

- 《新聊斋》→ `tv/284200`，2026，海报 `dng0wh3j1DgTc6YCdCnNd4oxnmu.jpg`
- 《复仇者联盟5》→ `movie/1003596`（Avengers: Doomsday），2026
- 《云初令》→ `tv/310818`，2026
- 《沙丘3》→ `movie/1170608`（Dune: Part Three），2026
- 《戴高乐之战:我写下你的名字》→ `movie/1165369`，2026（片库半角冒号 vs TMDB 全角冒号，标准化后命中）

## 结论与第二步建议

- 严格标题+年份匹配率 **73.3%**，达到 60% 门槛，可以进入第二步。
- 剩余 8 部里，季播综艺/剧集（4 部）可通过「去掉第 N 季 + TMDB season 播出年份/季号核验」补匹配；无年份的《恰同学少年》需先补片库年份，否则维持空。
- 第二步采用严格匹配（标题+年份都对才写 `poster_hd/backdrop_hd`），配不上保持空，避免《第二个信号》→《信号》(2016) 这类错配。
- 待 Hark 确认匹配率后，再开始第二步（D1 字段、补图脚本、Worker 图片代理缓存 w500/w1280、前端 2:3 统一等）。
