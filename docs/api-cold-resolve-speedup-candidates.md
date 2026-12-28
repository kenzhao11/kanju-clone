# /api/play 冷集解析提速候选

这轮只增加分段计时，没有实施以下提速。耗时收益是代码路径估算，需在 debug_timing 线上数据出来后修正。

| 候选方案 | 估算节省 | 风险 | 红线影响 |
| --- | --- | --- | --- |
| episode、origin default、provider health、stats、first episode 等互不依赖的 D1 读取并行 | 若当前仍有串行等待，估算省 20–500ms，主要取决于 D1 往返延迟 | 并发 D1 请求更集中，需确认绑定与 row read 额度 | 不触碰红线文件，可在 index.js 实现 |
| 将 guest pool 的可用 cookie 查询与 episode resolve 前置并行 | 估算省 guest pool D1 等待时间，常见约 10–300ms | guest 状态变化和额度耗尽重建须保持原有重试、隔离和 owner 语义 | 可在 index.js 实现，不改 secret 或 relay |
| 对首个满足默认线/1080 官方选线规则的候选先返回地址，媒体首片探测后台补做 | 若 resolveTicket 后 m3u8/首片占 1–5s，估算起播地址路径可省 0.5–5s | 地址可返回但浏览器可能无法播放，必须保留回退和 status/串集校验一致性 | 可在 index.js/playback-probe.js 实现，不触碰 probe-budget.js |
| 为已解析 ticket 或媒体地址建立短 TTL 的非 Promise 结果缓存 | 命中时估算省 0.5–4s，取决于 resolveTicket relay 与上游耗时 | 签名 URL 过期、跨集复用和缓存容量管理风险，需要尊重 URL 真实过期时间 | 可在 index.js 实现，不改 throttle.js 或中转逻辑 |
| 减少冷集同一请求内的 guest pool 重复读取 | 每次额外 D1 往返估算省 10–300ms | session expired、guest token exhausted 时不能复用失效 cookie | 可在 index.js 实现，仍保留 resolveTicket 既有重试 |
| 调整 resolveEpisode 上游 resolve 请求的并行准备阶段 | 若 guest 身份和本地 D1 可独立先取，估算省 10–300ms | 不能并发发同一 episode resolve 或改变匿名额度/签名契约 | 不动 secrets 或 relay 文件，可在 index.js 调整调用顺序 |

计时分析按关键路径而不是把各字段 dur 相加：`line_probe` 已包含其内部的 `resolveTicket`、`m3u8`、`segment`，嵌套子段与父段绝不能重复累加；并行 worker 或软熔断备选之间时间重叠，也不能直接相加，应看同一请求时间轴上最靠后完成的非重叠关键路径段，以及父段扣除子段后的自身开销（如 line_probe 内串集指纹 D1 核对）。p50/p90 也按关键路径各段占 `total` 的占比与 `total` 本身来拆分。若关键路径花在 resolveTicket 的 guest/relay 往返，优先评估 guest/relay 路径；若花在 m3u8/segment（扣除嵌套后属子段路径），再评估地址先返与后台探测；若 D1（d1_episode/d1_metadata/d1）占关键路径比重大，再看查询并行度和重复查询。实施前再用冷集样本验证，避免把上游 429、页面下载或浏览器首帧时间误算成 Worker 可节省时间。
