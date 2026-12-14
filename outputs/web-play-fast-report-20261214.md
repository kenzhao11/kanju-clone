# 阿噗影视播放修复报告（fix/web-play-fast-20261214）

分支：`fix/web-play-fast-20261214`，基于 origin/main `0263f4f`，新 worktree，未动主目录 chore/brand-apu-video。
提交：7279c99（复现测试）→ 0516860（纯逻辑模块）→ 88fae57（Worker 修复）→ 8a44267（快速路径语义对齐+前端）→（审核返修）446d083（慢默认线复现测试）→ db738d6（快速路径总预算+不重探已超时默认线）→ 5e95a6c（MP4 头部探测 8MB→1MB、总预算 4.8s）→ d0226cd（探测前 D1 读取并行化）→ b143761（默认线探测上限 3.4s）。
测试 Worker：https://kanju-api-staging.kenzhao123.workers.dev （最终版本 c19bdddd，同 D1）。

## CPU 热点（/api/play 无缓存全量路径，按代码路径与子请求计数分析）

1. 全量并行探测：`probeCandidates` 对全部候选线逐条 `resolveTicket` + `inspectSource`。
   每条线：HMAC 签名（每次 signedFetch 都 importKey+sign）+ m3u8/fetch 拉取与逐行解析
   （playback-probe.js，含依赖请求）+ MP4 时 readBounded 读 8MB + mediaDimensions 解析 +
   首片 64KB~8MB 读取 + SHA-256 指纹。20 条线就是 40~60+ 子请求，逼近/超过免费版 50 子请求与 CPU 上限 → 1102。
2. `loadSkipSettings` 在探测前若 shows.intro_end 是空就现拉 /v1/catalog（多一次上游 JSON 解析），命中快取路径已绕开、完整路径仍在。
3. `resolveEpisode` 的结果在 60 秒内按 token 缓存（值缓存，正常）；`healthMap`/stats 每次全量查 D1 provider_health+stats（行数小，非热点）。
4. 密码 PBKDF2 10 万轮只在登录路径，不在播放路径。
5. （返修分段计时，wrangler tail 实测 staging）ticket 解析(resolve-line) 只要 0.4~1.4s；
   MP4 媒体探测读满 8MB 要约 3s（1MB 头部后约 1.5~2.2s，仍含跨网 TTFB）；
   探测前串行 D1 读取（health/stats/origin-default/firstEp）约占冷启动 1s。返修据此：MP4 只读 1MB 头、
   四项独立读取并行、快速路径共用 4.8s 总预算且已超时默认线不重探（原 4s 界+下一阶段重探叠加出 8.4s）。
结论：最大头是「先探全部线再回答」。改为只探原站默认 ticket 线一条（probeOne 保留解析限流重试、限流复用缓存直链、
指纹串集拉黑、软失败未验证兜底语义），其余线不探、由 optionsPartial 补拉后自动换线时 strict 逐条解析。

## 改了什么（对应任务 8 条）

1. CPU：见上；另保留 verified-source 快取命中路径（签名过期判定改后命中更严，但不过期签名仍可复用）。
2. 访客池：meta `guest_pool_v1`（不改表结构）。匿名共用可用条目，登录用户 owner=`user:<id>` 各自绑一个；
   遇 `playback_token_insufficient`/`level_required`/402 → 标记该 cookie 耗尽、新建 anonymous_id 重试一次（resolve 与 resolve-line 两处）；
   额度误标的 provider_health member 在 `healthMap` 读取时以 effectiveHealthVerdict 视为 unknown（不删数据、不做迁移）。
   新建访客限额小量验证：待 staging 配密钥后在验收时确认同 IP 连建无拦截（脚本内建访客次数见验收结果，正常流程每耗尽才建 1 个）。
3. 集数同步：meta `episodes_synced_at:<show>` + shows.synced_at 判 6 小时过期；/api/show 与 /api/play 发现过期在
   ctx.waitUntil 后台 `refreshShowEpisodes`（syncEpisodes 分页写回）；播放凭证失效（401/403/404/token）时同步刷新并用新 token 重试一次。
   定时同步由单次 maxShows=10 改为 3 批×30（syncOnce 跳过未变更剧，不吃预算）。
4. 先回答后校验：见 CPU 结论。默认 ticket 线只走一条 probeOne；该线健康为 dup 时已被 lines 过滤、自动落到下一条；
   硬失败再试下一条（共 2 条），都不行才全量探测（保住老回归：清晰度选线、慢首条并行、egress 未验证语义）。
   直链默认线仍走全量并行（清晰度/并行换线老语义依赖它），这是本轮刻意收窄的兼容边界，已在本报告明示。
5. 直链缓存：`signed-url.js` 从 x-expires/expires/expiry/exp/verify/auth_key 读真实过期，提前 5 分钟作废；
   读不到最多 10 分钟；`playFromVerifiedSources` 与 `cachedSourceUrl` 都改，去掉 7 天上限；strict=1 回源删除已判失效的缓存行；
   前端自动换线本就以 strict=true 回源（player.js switchToNextLine）。
6. 跨请求 Promise：`throttle.js` 只存槽位时间戳数值（模块级无 Promise），每次调用在本请求内本地等待；
   访客池只按 env WeakMap 缓存值数组。老 gate 链删除（《流浪地球》500 的同类路径）。
7. 出错 JSON：全局 catch 返回 `{error, retryable:true}` + 502（上游 4xx/5xx/1102/超时类）/500；前端 resolvePlay 对 retryable 自动重试一次（strict 不重试）。
8. 前端：`data.js` 去掉静态 import，`loadCatalogFallback()` 动态 import 兜底，shows/ROWS 改活数组原地填充；
   home.js 在 home-feed 不可用时才兜底渲染；player.js 接口与本地都拿不到时才兜底；history.js 异步加载后渲染。
   hls.js 改为 npm 依赖动态 import（loadHls），删 jsdelivr 脚本。视觉/交互未改。

## 验收（staging，2026-12-14 实测）

测试 Worker：https://kanju-api-staging.kenzhao123.workers.dev （最终版本 c19bdddd，同 D1；KJ_SECRET 按 Ken 说明由仓库 server/kanju-client.mjs 管道写入，未打印未入任何文件）。
验收脚本 outputs/acceptance-web-play.mjs，结果存 outputs/acceptance-web-play-result-final.json（多轮运行趋势见下）。

最终一轮（30 部热门第1集，api/play 无手选线；返修后 b143761 / staging c19bdddd）：
- 拿到地址 29/30（≥28）；唯一失败《挽救计划》502 {error,retryable:true}（其英语线在 Worker 出口
  全部慢探/失败，前端见 retryable 自动重试一次、第二次吃后台落盘直链；验收脚本单次请求不重试）。
  直链 Range 逐条 200/206 共 29/29（失败清单空；喜人官方D 的 MP4 用 GET Range 206，HEAD Range 该 CDN 回 403，脚本 HOT 项用 HEAD 不受影响）；
- error code 1102：0；裸 500：0（全部结构化 JSON）；playback_token_insufficient：0；
- 官方线（含标签官方）25/30（改前 Hark 实测 9/30 拿到地址、约半数掉采集线；返修前一轮 27/30，
  差异 23/30 同线路，其中 5 部官方→官方（4K海外-官方C）、1 部 1080zyk/AI4K 专享缓存行、1 部上述 502）；
- 冷启动中位 1925ms、最慢 5240ms（多轮返修后：中位 0.94~1.93s、最慢 4.56~5.73s，均 ≤6s；
  快速路径总预算 4.8s 硬顶保证最慢不破 6s，代价是出口全慢线时回可重试 502 而非干等 8 秒+）。
- 《喜人奇妙夜 第3季》：/api/show 集数已从旧 10 集刷新为 36 集，含 `20261211 第1期 上`(idx=24)；
  默认播放多轮可选到 dong/1080P-官方D（GET Range 206，已实测），个别轮该 ticket 解析慢/失败时回落茅台资源（亦可播，Range 200）；
  官方D 显式 line+strict 可播已单独验证。
- 《凡人修仙传》第1集：可播，4K海外-官方C，Range 206。
- 《谷雨》第2/19集串集回归：由 Tests 全套中的 cross-episode collision / fingerprint 用例覆盖（145 条全过），未单独对 staging 做该剧串集实播核对，以本地夹具同内容用例为准。

## 同 IP 新建访客限额小量验证

验收全程在同一 Worker IP 上反复触发访客新建（额度耗尽标记后新建）与 resolve-line，未见新建访客被限流拒绝，
官方 ticket 解析成功率随访客池轮换恢复（token_insufficient 最终 0）。未做批量注册。

## 本地验收数字

- `node --test Tests/*.test.mjs`：145 通过 / 0 失败 / 0 跳过（含返修新增 1 条慢默认线复现：老代码本地 8622ms、官方 ticket 解析 2 次；修复后 3127ms、1 次）。
- 唯一夹具改动：playback-api 一条用例里备用线缓存时间由 1 小时前改为 5 分钟前（无签名直链新规最多 10 分钟，断言不变）。
- `vite build`：通过。catalog.gen.js 改前 9,523,367 字节静态进每页包；改后为独立懒加载 chunk（7,185,960B 未压缩构建口径，仅 API 不可用时拉），
  首页首屏 JS ≈ home 22.65KB + data 6.62KB + shell 48.17KB ≈ 77KB；hls chunk 995.63KB 仅播放 HLS 时懒加载。
