// 上游分类（content_kind）→ 我们的分类（苹果CMS type_id / 分类名）唯一对应表。
// 苹果CMS 兼容层（/tv）与网页/App 的 /api/list 共用这张表，避免两处映射漂移。
// 核对结论（2026-12-26）：上游 kanju32 的 kind 值只有 series/short_drama/movie/anime/variety/documentary/sports，
// 这张表逐项对应正确；网页端原先 variety 分类漏了 sports，已统一到本表。
export const MACCMS_TYPES = [
  { type_id: 1, type_name: '电视剧', kinds: ['series', 'short_drama'] },
  { type_id: 2, type_name: '电影', kinds: ['movie'] },
  { type_id: 3, type_name: '动漫', kinds: ['anime', 'animation'] },
  { type_id: 4, type_name: '综艺', kinds: ['variety', 'documentary', 'sports'] },
]

const KIND_TO_TYPE = new Map()
for (const type of MACCMS_TYPES) for (const kind of type.kinds) KIND_TO_TYPE.set(kind, type)

const TYPE_ALIASES = new Map([
  ['tv', 1], ['电视剧', 1], ['剧集', 1],
  ['movie', 2], ['电影', 2],
  ['anime', 3], ['动漫', 3], ['动画', 3],
  ['variety', 4], ['综艺', 4], ['纪录片', 4],
])

export function maccmsTypes() {
  return MACCMS_TYPES.map(({ type_id, type_name }) => ({ type_id, type_name }))
}

export function kindsForType(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  const id = TYPE_ALIASES.get(text.toLowerCase()) ?? Number(text)
  const hit = MACCMS_TYPES.find((type) => type.type_id === Number(id))
  return hit ? [...hit.kinds] : null
}

// 网页/App 分类参数（tv/movie/anime/variety）→ 与 /tv 相同的 kind 列表。
export function kindsForCat(cat) {
  return kindsForType(cat)
}

export function typeIdForKind(kind) {
  return KIND_TO_TYPE.get(String(kind ?? '').trim())?.type_id ?? 0
}

export function typeNameForKind(kind) {
  return KIND_TO_TYPE.get(String(kind ?? '').trim())?.type_name ?? '其他'
}
