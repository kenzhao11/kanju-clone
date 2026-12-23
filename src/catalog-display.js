// 卡片展示文案：类型（剧/电影/综艺/动漫）+ 更新状态或年份。
// 只使用已有字段，不编造；缺失部分省略。

export const KIND_SHORT = {
  series: '剧',
  short_drama: '剧',
  tv: '剧',
  movie: '电影',
  variety: '综艺',
  documentary: '综艺',
  anime: '动漫',
  animation: '动漫',
}

export function shortKind(show) {
  const kind = String(show?.kind ?? show?.content_kind ?? '').trim()
  if (KIND_SHORT[kind]) return KIND_SHORT[kind]
  const cat = String(show?.cat ?? '').trim()
  if (KIND_SHORT[cat]) return KIND_SHORT[cat]
  const label = String(show?.kindLabel ?? '').trim()
  if (/电影/.test(label)) return '电影'
  if (/综艺|纪录/.test(label)) return '综艺'
  if (/动漫|动画/.test(label)) return '动漫'
  if (/剧/.test(label)) return '剧'
  return ''
}

export function parseOfficialEpisodes(remarks) {
  const text = String(remarks ?? '')
  const m = text.match(/更新至\s*(\d+)\s*集/) || text.match(/全\s*(\d+)\s*集/) || text.match(/共\s*(\d+)\s*集/)
  return m ? Number(m[1]) : 0
}

const GENERIC_REMARKS = /^(?:高清|正片|HD|TC|TS|抢先版|电影|完结|已完结|更新中|最新上线)$/i

export function statusLabel(show) {
  const remarks = String(show?.remarks ?? show?.badge ?? '').trim()
  if (remarks) {
    const update = remarks.match(/更新至\s*(\d+)\s*集/)
    if (update) return `更新至第${update[1]}集`
    const full = remarks.match(/全\s*(\d+)\s*集/)
    if (full) return `全 ${full[1]} 集`
    if (!GENERIC_REMARKS.test(remarks)) {
      const period = remarks.match(/第\s*\d+\s*期(?:上|下|加更版)?/)
      if (period) return period[0].replace(/\s+/g, '')
      if (/加更|收官|完结|首播|正片/.test(remarks)) return remarks
    }
  }
  const year = String(show?.year ?? '').trim()
  return year
}

export function cardMeta(show) {
  return [shortKind(show), statusLabel(show)].filter(Boolean).join(' · ')
}
