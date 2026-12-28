# 播放预热第 0 步诊断

诊断基线为 origin/main fb520bf5d1b3edce33cb9fa13d9f819de7d5e3c3，独立 worktree 为 C:/Users/kenzh/Documents/worktrees/play-prewarm，分支为 fix/play-prewarm。2026-12-28 再次 fetch 后 origin/main 仍为该提交。当前阶段仅增加 docs 下的诊断材料。

## 详情页

- player/index.html 第 24–30 行创建详情守卫，第 57–67 行将普通 /api/play 挂入 pendingPlayFetches，第 72–87 行在用户点击后放行，并阻止未获用户许可的视频播放。守卫用于让详情页停留时保持不自动播放。
- 守卫第 57 行已有明确的预热放行标记 __hboDetailPrefetchActive。src/prefetch-play.js 第 21–26 行在同步 fetch 调用期间设置并立即恢复该标记。预热请求可在点击之前实际发出，普通请求仍受守卫限制。
- src/pages/player.js 第 1071–1091 行已有 maybePrefetchDetailStart，第 2602–2607 行以 initialEp 调用。这里没有 1.5 秒停留延时，播放器初始化完成便开始预取。初始化之前仍需等待详情数据及登录用户进度，第 85–118 行。
- 选集使用第 118 行的 pickStartEpisode。src/player-policy.js 第 140–151 行的顺序为续播集、原站默认集、第一集。因此无续播时也可能预取原站默认集，与本轮要求的第一集存在差异。
- 第 2274–2284 行在目标集、quality、preferred 一致且小于 5 分钟时复用结果或等待同一个 Promise，随后等待守卫放行才 attach。请求未完成时也不会立即再发同参数解析。第 2307–2314 行只在未获得有效结果时进入正常解析。
- src/prefetch-play.js 只请求并返回 JSON，不调用 video、观看记录或 playback-result。
- 预热请求仅使用该文件第 16 行的 45 秒 timeout，没有接收外部 AbortSignal。player.js 第 2612–2624 行的离页/隐藏事件只处理播放进度，没有取消详情预热。

## 下一集与 preferred

- src/pages/player.js 第 1040–1067 行已有下一集预热。src/player-policy.js 第 54–60 行定义触发点为播放到 60% 或剩余 180 秒，先到者触发，并排除电影。这早于本轮举例的 80% 或剩余 120 秒。
- player.js 第 2496、2513、2555 行分别由 playing、loadedmetadata、timeupdate 驱动预取。timeupdate 第 2550 行要求 mediaStarted、非 pending、非自动切换并且 activeEpisode 对应当前集。提前手点下一集若尚未跨过触发点，就没有现成预热结果可用。
- 第 1031–1037、1046、1054 行给下一集计算并传递 preferred/quality。preferred 来自 lastSuccessfulProvider 或 kj-line。第 994–999、2415–2422 行只保留符合记住线路条件的自动成功线路，采集备用线可能清空 preferred。不能认定每次下一集都带当前线。
- 第 1011–1014 行定义结果缓存 5 分钟和在途等待 4.5 秒。第 2286–2304 行复用完成结果或等待在途，超过 4.5 秒进入正常 resolvePlay。参数不匹配则丢弃缓存。第 2391–2399 行提供预取地址 6 秒未出画面的正常解析回退。
- worker/api/src/index.js 第 1552–1577 行已有 preferred 单线快路径，第 1637–1646 行成功后立即返回。第 1561 行存在清晰度条件，preferred 标签画质低于请求 quality 时跳过该快路径。第 1602–1630 行还有现存 4 秒软熔断，可在首选未结束时启动一个同桶备选。失败后才进入后续选线。
- 因此“带 preferred 仍总是整层探测”的前提与代码不符。实际是否走快路径还取决于 preferred 是否存在于该集候选、标签画质是否满足请求以及单线是否成功。

## 请求数量、重试与有效期

- player.js 的详情预取和下一集预取使用独立状态，没有全页面单一预热槽位，也没有用于替换请求时取消旧请求的 controller。下一集参数变化会从 Map 删除旧项后新发，旧网络请求仍可在途。
- src/prefetch-play.js 第 45–48 行对 retryable 返回重试一次。API 第 2824 行附近将错误统一映射为 retryable 502，因此预热限流后可能再次请求，与本轮“限流就停止预热”有差异。
- API 第 1240–1243 行的 playCache 缓存完成结果，命中窗口 90 秒。本次静态检查没有发现 /api/play 在途 Promise 去重。客户端 4.5 秒等待超时后另发正常请求，不能凭相同 cache key 保证在途请求被合并。
- worker/api/src/throttle.js 第 3–7 行明确记录了跨请求共享 Promise 的 Cloudflare 生命周期问题。因此若后续要补后台去重，需要按 Worker 请求上下文设计，不能直接增加模块级 Promise Map。
- 客户端 TTL 从预取完成起算 5 分钟，第 1058、1084 行更新 at。它没有解析源 URL 的签名到期时间，不能凭 TTL 单独证明地址仍有效。

## 复查方式和测量范围

已通过 memcap 2048 执行 Tests/player-start-tuning.test.mjs、Tests/player-policy.test.mjs、Tests/api-cold-resolve-regression.test.mjs，61/61 通过。既有 vm 测试直接执行真实守卫和预热函数，覆盖点击前预热发网络请求、普通请求仍被挂起、预热完成后复用及重试行为。本阶段没有修改测试和业务代码。

冷集测量脚本为 docs/prewarm-diagnose.py，通过 memcap 2048 运行。每个样本有前一集 sources 记录，目标下一集 sources 数量为 0，并在请求前再次确认。带 preferred 的值来自前一集 sources 记录，代表曾解析并存下的线路，无法证明用户浏览器实际成功播放过。两组使用不同冷集，quality 均为 1080，debug_timing=1，顺序交错、无并发、无主动重试。样本有候选顺序偏差与剧目差异，耗时对照只用于诊断，不能作为严格配对性能结论。

原始数据保留 HTTP 状态、总请求时间、Server-Timing 和脱离媒体 URL 的结果字段，见 docs/prewarm-diagnostic-measurements.json。API 总时间与浏览器点击到 playing 是不同指标。该阶段未做三组浏览器验收。

2026-12-28 本机直连生产 API 的结果如下。中位及最大时间包含失败响应，不排除 502。

| 请求组 | 冷集数 | 客户端总时间中位 | 客户端总时间最大 | Server-Timing total 中位 | HTTP 502 | 计时中出现 rate_limited 的请求数 |
| --- | --- | --- | --- | --- | --- | --- |
| preferred 来自前一集已存线路 | 10 | 7.942 秒 | 12.624 秒 | 7.358 秒 | 3 | 0 |
| 不带 preferred | 10 | 12.701 秒 | 12.823 秒 | 12.228 秒 | 1 | 2 |

全部 20 个请求均在 65 秒 curl 上限内结束，60 秒以上响应为 0。这里只能确认返回地址或失败，未验证浏览器是否在 60 秒内 playing。带 preferred 的失败原因分别为 http_403、探测超时、http_444。不带 preferred 的失败为探测超时。两组各请求一次，没有客户端重试。所有目标集请求前 sources 行数均为 0。样本取自既有 sources 的下一集，候选数最多每剧两集，受 SQL 排序和可用冷集分布影响，最终两组并非每剧配对，不能把中位差额直接归因为 preferred。

## 执行边界

方案 A 的核心预热、守卫放行和点击复用，以及方案 B 的下一集预热和 preferred 快路径均已存在。按本轮“方案里的东西其实已经有了，先停下来报告”的要求，在诊断材料完成后停止业务修改，等待确认是否针对上述缺口修复。
