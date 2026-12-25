// 片库 show_id ↔ TMDB id 手动对照表（与 Netflix 英文名→TMDB 的 netflix-manual-map.js 完全分开）。
// 只登记人工核实过的片库行：key 为 shows.id，value 为 { tmdbId, mediaType }（mediaType 指明 tmdb_id 属于 /movie 还是 /tv）。
// 未登记的行一律走清洗标题 + 年份±1 + 三语言唯一候选 / 双向确认规则，绝不按片名猜。
export const NETFLIX_SHOW_MANUAL_MAP = {
  // 信号（2016 剧，库内 16 集）：TMDB /tv/64840 first_air_date 2016-01-22、S1 共 16 集已人工核实一致（TMDB 中文主名被写为「第二个信号」，别名含「信號」，不走自动猜测）。
  'av_eqfnx5IiE4uiZ8boXgaMwSt-illjl3B9X6KgQnqqRLoWzW0bU-3FnZucWYv7TVP3jfroy24kwPVTd-k': { tmdbId: 64840, mediaType: 'tv' },
  // EVA 新世纪福音战士新剧场版1.11序（2007）：Ken 指定手动给 TMDB 15137（/movie）
  'av_SqsKvO731-gs0xwHWhTz0rGd6DCmZ2JO6nj4XOi35QnTAp2gyz_o4hGsJrAfghiJpHyteUhDBb5oouU': { tmdbId: 15137, mediaType: 'movie' },
}

export function manualTmdbForShow(row) {
  const hit = NETFLIX_SHOW_MANUAL_MAP[String(row?.id || '')]
  if (!hit || !(Number(hit.tmdbId) > 0)) return null
  const mt = hit.mediaType === 'movie' ? 'movie' : hit.mediaType === 'tv' ? 'tv' : null
  return { tmdbId: Number(hit.tmdbId), mediaType: mt }
}
