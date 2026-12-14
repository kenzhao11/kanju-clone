# 阿噗影视播放修复报告（fix/web-play-fast-20261214）

分支：`fix/web-play-fast-20261214`，基于 origin/main `0263f4f`，新 worktree，未动主目录 chore/brand-apu-video。
提交：7279c99（复现测试）→ 0516860（纯逻辑模块）→ 88fae57（Worker 修复）→ 8a44267（快速路径语义对齐+前端）。
测试 Worker：https://kanju-api-staging.kenzhao123.workers.dev （版本 e2982052-3ac4-4a84-a6c1-ecdc4d73c5b6，同 D1）。

## CPU 热点（/api/play 无缓存全量路径，按代码路径与子请求计数分析）

1. 全量并行探测：`probeCandidates` 对全部候选线逐条 `resolveTicket` + `inspectSource`。
   每条线：HMAC 签名（每次 signedFetch 都 importKey+sign）+ m3u8/fetch 拉取与逐行解析
   （playback-probe.js，含依赖请求）+ MP4 时 readBounded 读 8MB + mediaDimensions 解析 +
   首片 64KB~8MB 读取 + SHA-256 指纹。20 条线就是 40~60+ 子请求，逼近/超过免费版 50 子请求与 CPU 上限 → 1102。
2. `loadSkipSettings` 在探测前若 shows.intro_end 是空就现拉 /v1/catalog（多一次上游 JSON 解析），命中快取路径已绕开、完整路径仍在。
3. `resolveEpisode` 的结果在 60 秒内按 token 缓存（值缓存，正常）；`healthMap`/stats 每次全量查 D1 provider_health+stats（行数小，非热点）。
4. 密码 PBKDF2 10 万轮只在登录路径，不在播放路径。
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

## 验收（staging）

状态：测试 Worker 已部署并连通（/api/health 正常），但新 Worker 名下没有 KJ_SECRET 密钥
（密钥只加密存在正式 kanju-api 的 Secret 里，读不回），未配密钥前所有上游调用在 HMAC 处失败，
统一回 JSON `{error, retryable:true}`（已实测，见下方北京）。配好密钥后重跑 acceptance-web-play.mjs 即得 30 部数据。
- 同 IP 新建访客限制：待配密钥后由验收脚本确认（正常路径只在耗尽时新建，届时计数访客创建次数）。

## 本地验收数字

- `node --test Tests/*.test.mjs`：143 通过 / 0 失败 / 0 跳过（含新增 11 条 web-play-fast，老 egress/cache/playback 全套）。
- 唯一夹具改动：playback-api 一条用例里备用线缓存时间由 1 小时前改为 5 分钟前（无签名直链新规最多 10 分钟，断言不变）。
- `vite build`：通过。catalog.gen.js 改前 9,523,367 字节静态进每页包；改后为独立懒加载 chunk（7,185,960B 未压缩构建口径，仅 API 不可用时拉），
  首页首屏 JS ≈ home 22.65KB + data 6.62KB + shell 48.17KB ≈ 77KB；hls chunk 995.63KB 仅播放 HLS 时懒加载。
- staging 烟测（无密钥）：30 部热门 /api/play 中 29 部回 500+`{error,retryable:true}`（HMAC 密钥缺失），
  1 部吃 D1 已验证缓存直链且 Range 200/206；无 1102、无裸 500（都是结构化 JSON）。
  这组数字只证明错误格式对，正式 30 部验收待密钥就位。
