// 上游请求节流（模块级）。
//
// 旧实现模块级存了一个 Promise 链（gate）：请求 A 创建的 Promise 被请求 B
// 在另一个请求上下文里 await，Cloudflare 会抛
// "This promise was created by a request that has since ended"（实测 500）。
// 改为只存时间戳数值（value，不存 Promise）：每次调用在本请求内预订槽位、
// 本地等待，属于本请求的 Promise 用完即弃，跨请求只共享那个数字。
export function createThrottle(minGapMs = 120, nowFn = Date.now) {
  let nextSlotAt = 0
  return async function throttle() {
    const now = nowFn()
    const start = Math.max(now, nextSlotAt)
    nextSlotAt = start + minGapMs
    const wait = start - now
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  }
}
