// Cloudflare 免费版一次 Worker 调用最多 50 个子请求。留 6 个给入口处已有的
// 会话/目录请求，探测阶段最多用 44 个。计数用完之后的线路保持「未探测」，
// 不能标成死线，也不能继续发请求撞上限。
export function createProbeBudget(limit = 44) {
  let used = 0
  return {
    get used() { return used },
    get remaining() { return Math.max(0, limit - used) },
    canSpend(cost = 1) { return used + cost <= limit },
    spend(cost = 1) { used += cost; return used <= limit },
  }
}

// 快路径（无手选线）总预算：直连时 4.8s 总额、默认线最多 3.4s 是按美国 Worker 直连上游实测定的
// （staging 直连冷启动中位约 1~2s）。开了 CN relay（阿里云 FC 深圳转发）后，每趟 signedFetch 多一趟
// 美<->深往返：staging 冷测 resolveEpisode 约 1.3s、每条 resolveTicket 0.5~1.3s、媒体探测另算，
// 建访客+resolve+resolveTicket 三趟就能吃掉旧总额度，默认线在拿到地址前被界限 abort，提前返回块
// deadline 随即耗尽 -> 502「线路探测超时」（正式 2026-12-16 实测热门 30 部仅 11/30 成功）。
// relay 开启时整套预算放宽到 12s（各段上限按实测往返同步放大），关 relay 时保持原值不变，
// 保证 WEB-REG-007 的「慢默认线总耗时不叠加 <5s」直连语义不回归。
// 注意：这里只放宽墙钟预算，不增加子请求数（仍由 createProbeBudget 的 44 上限管），不触发 1102。
export function fastPlayBudgets(relayOn = false) {
  return relayOn
    ? { totalMs: 12000, defaultMaxMs: 7500, defaultReserveMs: 1800, secondGateMs: 8000, secondMaxMs: 4000, secondReserveMs: 1500, earlyProbeTimeoutMs: 10000, resolveTicketTimeoutMs: 10000 }
    : { totalMs: 4800, defaultMaxMs: 3400, defaultReserveMs: 900, secondGateMs: 3400, secondMaxMs: 1800, secondReserveMs: 800, earlyProbeTimeoutMs: 7000, resolveTicketTimeoutMs: 7000 }
}
