const qualityRankValue = (label = '') => {
  const text = String(label)
  if (/4K|UHD/i.test(text)) return 2160
  const match = text.match(/(\d{3,4})\s*[pP]?/)
  if (match) return Number(match[1])
  if (/高清|HD/i.test(text)) return 720
  return 0
}

export const qualityRank = qualityRankValue

// 标签含「4K」/「海外」的线：排在最后（第 5 档），不影响 1080P 官方线。
export const isPremiumOrOverseas = (line) => /4K|UHD|海外/i.test(String(line?.label || ''))

// 1080P 官方线：标签 qualityRank = 1080，且标签含「官方」或 group = official。
export const isOfficial1080 = (line) => qualityRankValue(line?.label || '') === 1080
  && (/官方/.test(String(line?.label || '')) || line?.group === 'official')

// 全端统一优先顺序（2026-12-27）：
// 1. 用户手选过的线路（由调用方在最前面排好，这里只管其余）
// 2. 原站默认线，前提是 1080P 官方线
// 3. 其余 1080P 官方线，同档按历史成功率
// 4. 其余官方线和 1080P 采集线
// 5. 最后：标签含「4K」或「海外」的线
export function linePriorityRank(line) {
  if (isPremiumOrOverseas(line)) return 5
  if (line?.originDefault && isOfficial1080(line)) return 2
  if (isOfficial1080(line)) return 3
  return 4
}

export function compareLinePriority(a, b, successfulProviders = new Map()) {
  const tierA = linePriorityRank(a)
  const tierB = linePriorityRank(b)
  if (tierA !== tierB) return tierA - tierB
  // 同一档内按历史成功率（有 2 次以上统计才算可信），再按官方组、顺序。
  const scoreA = successfulProviders.get(a.provider)
  const scoreB = successfulProviders.get(b.provider)
  const totalA = Number(scoreA?.total) || 0
  const totalB = Number(scoreB?.total) || 0
  const measuredA = totalA >= 2
  const measuredB = totalB >= 2
  if (measuredA !== measuredB) return measuredA ? -1 : 1
  if (measuredA && measuredB) {
    const rateA = Number(scoreA.successes || 0) / totalA
    const rateB = Number(scoreB.successes || 0) / totalB
    if (rateA !== rateB) return rateB - rateA
  }
  if (a.group !== b.group) return a.group === 'official' ? -1 : 1
  return 0
}

export function orderLines(lines, successfulProviders = new Map()) {
  return [...lines].sort((a, b) => {
    // 只有对照表命中的原站默认线路（originDefault）排最前；
    // 上游 selected 只是列表第一条，不可信，不参与排序。
    if (a.originDefault !== b.originDefault) return a.originDefault ? -1 : 1

    const rankA = Number(a.quality) || 0
    const rankB = Number(b.quality) || 0
    if ((rankA === 1080) !== (rankB === 1080)) return rankA === 1080 ? -1 : 1
    if (rankA > 0 && rankB > 0 && rankA !== rankB) return rankB - rankA

    const scoreA = successfulProviders.get(a.provider)
    const scoreB = successfulProviders.get(b.provider)
    const totalA = Number(scoreA?.total) || 0
    const totalB = Number(scoreB?.total) || 0
    const measuredA = totalA >= 2
    const measuredB = totalB >= 2
    if (measuredA !== measuredB) return measuredA ? -1 : 1
    if (measuredA && measuredB) {
      const rateA = Number(scoreA.successes || 0) / totalA
      const rateB = Number(scoreB.successes || 0) / totalB
      if (rateA !== rateB) return rateB - rateA
    }
    if (a.group !== b.group) return a.group === 'official' ? -1 : 1
    if (a.group === 'official') return a.index - b.index
    return a.priority - b.priority
  })
}
