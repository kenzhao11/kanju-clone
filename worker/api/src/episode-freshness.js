// 集数表新鲜度：shows.synced_at（或 meta episodes_synced_at:<show>）
// 超过 6 小时没更新就视为过期。/api/show、/api/play 发现过期时在
// ctx.waitUntil 里从原站拉最新集列表写回 D1（不挡本次响应），
// 播放遇到凭证失效时同步刷新一次再重试（见 index.js refreshShowEpisodes）。
export const EPISODE_STALE_MS = 6 * 3600_000

export function parseTimeMs(value) {
  if (value == null || value === '') return NaN
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN
  const s = String(value).trim()
  if (/^\d+$/.test(s)) return Number(s)
  const ms = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z')
  return Number.isFinite(ms) ? ms : NaN
}

export function isEpisodesStale(syncedAt, now = Date.now()) {
  const ms = parseTimeMs(syncedAt)
  if (!Number.isFinite(ms)) return true
  return now - ms > EPISODE_STALE_MS
}
