// Netflix 官方周榜英文片名 → TMDB id 的手动对照表（人工核对后填写，绝不自动猜）。
// 结构：按媒体类型分组，key 为 Netflix TSV 中的 show_title（或去除第 N 季后的英文片名），值为 TMDB id（整数）。
// 入库标准：TMDB alternative_titles 中存在与 Netflix 英文标题精确对应（大小写/标点后一致）的别名，
// 且该条目 watch/providers 在对应地区有 provider_id=8（或 Netflix 自制）。仅人工核对证据后添加。

export const NETFLIX_MANUAL_MOVIE_MAP = {
  // TMDB alt title(US) 精确为 "Dr. Seuss' The Grinch"；TMDB title "The Grinch" (2018)；US watch/providers 有 8。
  'Dr. Seuss\' The Grinch': 360920,
  // TMDB alt title 精确为 "Evangelion:1.11 You Are (Not) Alone"（US，且 1.11 版本）；HK watch/providers 有 8。
  'EVANGELION:1.11 You Are (Not) Alone.': 15137,
  // TMDB alt title(US) 精确为 "Kungfu (International Cut)"（127 分钟国际版记录，非 99 分钟原版 Kung Fu Hustle）；HK/TW 有 8。
  'Kungfu (International Cut)': 1272405,
}

export const NETFLIX_MANUAL_TV_MAP = {
  // TMDB alt title(US) 精确为 "Special Ops: Lioness"；HK/SG watch/providers 有 8。
  'Special Ops: Lioness': 113962,
  // 以下 2026-12-20 期仍故意留空（有多个 Netflix 在架候选或特辑名无唯一 TMDB 别名证据），交由灰色「暂无片源」呈现：
  // movie "Hope"（1058424 与 255709 均同名且在 Netflix 有片源）、tv "Our Blues"（135840 与 335339）、tv "WWE Raw: John Cena Classic"（特辑名无唯一证据）。
}
