// Netflix 周榜片库匹配（纯函数、无 I/O）：标题清洗匹配、±1 年约束、唯一候选判定与双向确认。
import {
  cleanTitleKey, cleanTitleQueries, candidateMediaTypesForRow,
  libraryContentKindMatches, isAnimeDocMovieLikeRow, netflixSeasonNumberOf,
} from './netflix.js'

export function tmdbCandidateYear(c, mediaType) {
  const m = /^(\d{4})/.exec(String(mediaType === 'movie' ? c?.release_date || '' : c?.first_air_date || ''))
  return m ? Number(m[1]) : null
}

export function tmdbCandidateName(c, mediaType) {
  return String(mediaType === 'movie' ? c?.title || c?.original_title || '' : c?.name || c?.original_name || '').trim()
}

// 常用繁体字→简体字折叠（只用于标题等价键比较，降低港台译名简繁差异造成的漏配，不做模糊匹配）。
const T2S_PAIRS = [
  ['號','号'],['劇','剧'],['場','场'],['電','电'],['影','影'],['話','话'],['語','语'],['國','国'],['語','语'],['劇','剧'],['集','集'],['完','完'],
  ['愛','爱'],['戰','战'],['亂','乱'],['時','时'],['間','间'],['謀','谋'],['殺','杀'],['偵','侦'],['探','探'],['靈','灵'],['異','异'],['怪','怪'],
  ['學','学'],['園','园'],['傳','传'],['說','说'],['記','记'],['錄','录'],['紀','纪'],['實','实'],['驗','验'],['邊','边'],['境','境'],['線','线'],['終','终'],['結','结'],['聲','声'],
  ['運','运'],['動','动'],['軍','军'],['隊','队'],['長','长'],['門','门'],['開','开'],['關','关'],['見','见'],['聞','闻'],['東','东'],['南','南'],['車','车'],['馬','马'],
  ['龍','龙'],['鳳','凤'],['貓','猫'],['犬','犬'],['狐','狐'],['鴨','鸭'],['雞','鸡'],['魚','鱼'],['鯊','鲨'],['鯨','鲸'],['鷹','鹰'],['鳥','鸟'],['蟲','虫'],['蛇','蛇'],['獸','兽'],['靈','灵'],
  ['風','风'],['雲','云'],['雨','雨'],['雪','雪'],['雷','雷'],['電','电'],['陽','阳'],['陰','阴'],['晝','昼'],['夜','夜'],['夢','梦'],['醒','醒'],['淚','泪'],['血','血'],['骨','骨'],['魂','魂'],
  ['護','护'],['衛','卫'],['醫','医'],['藥','药'],['師','师'],['醫','医'],['學','学'],['校','校'],['園','园'],['島','岛'],['島','岛'],['島','岛'],['縣','县'],['市','市'],['區','区'],['鎮','镇'],['村','村'],
  ['雙','双'],['單','单'],['獨','独'],['無','无'],['有','有'],['真','真'],['假','假'],['新','新'],['舊','旧'],['古','古'],['今','今'],['未','未'],['來','来'],['過','过'],['後','后'],['前','前'],
  ['盜','盗'],['賊','贼'],['警','警'],['匪','匪'],['槍','枪'],['彈','弹'],['刀','刀'],['劍','剑'],['暗','暗'],['黑','黑'],['白','白'],['紅','红'],['藍','蓝'],['綠','绿'],['黃','黄'],['紫','紫'],['灰','灰'],['銀','银'],['金','金'],['鐵','铁'],['鋼','钢'],
  ['變','变'],['身','身'],['體','体'],['人','人'],['類','类'],['機','机'],['器','器'],['人','人'],['工','工'],['智','智'],['能','能'],['未','未'],['來','来'],['宇','宇'],['宙','宙'],['星','星'],['際','际'],['航','航'],['天','天'],
  ['蘋','苹'],['萬','万'],['聖','圣'],['誕','诞'],['節','节'],['禮','礼'],['樂','乐'],['聲','声'],['音','音'],['樂','乐'],['隊','队'],['團','团'],['員','员'],['演','演'],['導','导'],['編','编'],
  ['輯','辑'],['體','体'],['檢','检'],['查','查'],['審','审'],['判','判'],['罪','罪'],['惡','恶'],['罰','罚'],['囚','囚'],['監','监'],['獄','狱'],['逃','逃'],['脫','脱'],['險','险'],['謎','谜'],['謊','谎'],['言','言'],
  ['親','亲'],['愛','爱'],['婚','婚'],['姻','姻'],['家','家'],['庭','庭'],['兒','儿'],['童','童'],['女','女'],['男','男'],['老','老'],['少','少'],['王','王'],['后','后'],['皇','皇'],['帝','帝'],['將','将'],['相','相'],
  ['宮','宫'],['廷','廷'],['朝','朝'],['代','代'],['歷','历'],['史','史'],['傳','传'],['奇','奇'],['俠','侠'],['義','义'],['魔','魔'],['神','神'],['仙','仙'],['妖','妖'],['鬼','鬼'],['冥','冥'],['靈','灵'],['異','异'],
  ['鳴','鸣'],['泣','泣'],['繼','继'],['承','承'],['絆','绊'],['約','约'],['束','束'],['誓','誓'],['言','言'],['願','愿'],['望','望'],['希','希'],['光','光'],['闇','暗'],['暗','暗'],['影','影'],['刃','刃'],['牙','牙'],['爪','爪'],
  ['獵','猎'],['捕','捕'],['追','追'],['擊','击'],['戰','战'],['鬥','斗'],['爭','争'],['決','决'],['賽','赛'],['試','试'],['練','练'],['習','习'],['考','考'],['試','试'],['題','题'],['解','解'],['答','答'],['問','问'],['題','题'],
  ['錯','错'],['對','对'],['換','换'],['轉','转'],['迴','回'],['旋','旋'],['輪','轮'],['盤','盘'],['鎖','锁'],['鑰','钥'],['匙','匙'],['箱','箱'],['匣','匣'],['寶','宝'],['藏','藏'],['圖','图'],['紙','纸'],['筆','笔'],['書','书'],['頁','页'],['讀','读'],['寫','写'],
  ['聽','听'],['說','说'],['講','讲'],['唱','唱'],['跳','跳'],['舞','舞'],['畫','画'],['彩','彩'],['繪','绘'],['像','像'],['鏡','镜'],['頭','头'],['髮','发'],['臉','脸'],['眼','眼'],['淚','泪'],['手','手'],['足','足'],['心','心'],['腦','脑'],
  ['齡','龄'],['禍','祸'],['福','福'],['緣','缘'],['份','份'],['錢','钱'],['幣','币'],['財','财'],['產','产'],['買','买'],['賣','卖'],['貸','贷'],['款','款'],['債','债'],['務','务'],['商','商'],['業','业'],['貿','贸'],['易','易'],['價','价'],['值','值'],
  ['價','价'],['報','报'],['紙','纸'],['刊','刊'],['誌','志'],['訊','讯'],['息','息'],['號','号'],['碼','码'],['線','线'],['網','网'],['頁','页'],['站','站'],['點','点'],['擊','击'],['鍵','键'],['盤','盘'],['腦','脑'],['體','体'],['積','积'],['電','电'],['腦','脑'],
  ['彎','弯'],['灣','湾'],['臺','台'],['灣','湾'],['港','港'],['澳','澳'],['韓','韩'],['國','国'],['語','语'],['蘭','兰'],['荷','荷'],['蘭','兰'],['義','义'],['大利','利'],['齒','齿'],['輪','轮'],['齒','齿'],['獸','兽'],['醫','医'],['館','馆'],['廳','厅'],['樓','楼'],['層','层'],['棟','栋'],['室','室'],['房','房'],['間','间'],['床','床'],['邊','边'],
]
const T2S_MAP = new Map(T2S_PAIRS.map(([a, b]) => [a, b]))
export function foldChinese(text) {
  let out = ''
  for (const ch of String(text || '')) out += T2S_MAP.get(ch) || ch
  return out
}

// 等价标题键集合：包含完整清洗键（fold 简繁后）及冒号前主标题键（记为 'M:' 前缀，避免两个不同副标题的 M-M 互撞）。
export function titleMatchKeySet(text) {
  const set = new Set()
  const addText = (txt) => {
    const folded = foldChinese(txt)
    for (const q of cleanTitleQueries(folded)) {
      const full = cleanTitleKey(q)
      if (full) set.add(full)
      const ciA = q.indexOf(':')
      const ciB = q.indexOf('：')
      const colonIdx = ciA >= 0 && ciB >= 0 ? Math.min(ciA, ciB) : Math.max(ciA, ciB)
      if (colonIdx > 0) {
        const main = cleanTitleKey(q.slice(0, colonIdx))
        if (main && main !== full) set.add('M:' + main)
      }
    }
  }
  addText(text)
  return set
}

export function titleKeySetsMatch(a, b) {
  for (const k of a) {
    if (k.startsWith('M:')) {
      if (b.has(k.slice(2))) return true
    } else if (b.has(k) || b.has('M:' + k)) {
      return true
    }
  }
  return false
}

export function titlesEquivalent(a, b) {
  return titleKeySetsMatch(titleMatchKeySet(a), titleMatchKeySet(b))
}

export function yearWithinOne(a, b) {
  const x = Number(a)
  const y = Number(b)
  if (!Number.isInteger(x) || x < 1900 || !Number.isInteger(y) || y < 1900) return false
  return Math.abs(x - y) <= 1
}

// 自动写库只认 TMDB 主名/原名（或主名冒号前缀）等价：仅靠 alternative_titles 撞名容易误配，留给手动对照表。
export function tmdbDetailMatchesMainTitle(libTitle, detail, mt) {
  if (!detail) return false
  const want = titleMatchKeySet(libTitle)
  const names = [mt === 'movie' ? detail.title : detail.name, mt === 'movie' ? detail.original_title : detail.original_name].filter(Boolean)
  const cand = new Set()
  for (const n of names) for (const k of titleMatchKeySet(n)) cand.add(k)
  return titleKeySetsMatch(want, cand)
}

// 判断 TMDB 详情（含 alternative_titles / original_* / name|title）是否包含片库片名的等价写法。
export function tmdbDetailMatchesLibraryTitle(show, detail, mt, seasonBase = '') {
  const want = new Set()
  for (const k of libraryTitleMatchKeys(show.title || show, seasonBase)) want.add(k)
  // 把库内标题也走 M: 主标题键规则
  for (const k of titleMatchKeySet(show.title || '')) want.add(k)
  if (!want.size || !detail) return false
  const names = [mt === 'movie' ? detail.title : detail.name, mt === 'movie' ? detail.original_title : detail.original_name]
  const alt = detail?.alternative_titles?.titles || detail?.alternative_titles?.results || []
  for (const x of alt) if (x?.title) names.push(x.title)
  for (const tr of detail?.translations?.translations || []) {
    if (tr?.data?.title) names.push(tr.data.title)
    if (tr?.data?.name) names.push(tr.data.name)
  }
  const candSet = new Set()
  for (const n of names) for (const k of titleMatchKeySet(n)) candSet.add(k)
  return titleKeySetsMatch(want, candSet)
}

// 取标题去掉「第N季」后的原始检索词（用于季剧搜剧集系列名）。
export function stripSeasonSuffixText(value) {
  const raw = String(value || '').normalize('NFKC')
    .replace(/\s*第\s*[0-9零一二两三四五六七八九十]+\s*季\s*$/g, '')
    .replace(/\s*Season\s*\d+\s*$/i, '')
    .trim()
  return raw
}

export function libraryTitleMatchKeys(rowOrTitle, seasonBase = '') {
  const title = typeof rowOrTitle === 'string' ? rowOrTitle : String(rowOrTitle?.title || '')
  const keys = new Set()
  for (const q of cleanTitleQueries(title)) keys.add(cleanTitleKey(q))
  if (seasonBase) keys.add(cleanTitleKey(seasonBase))
  keys.delete('')
  return [...keys]
}

// 从一批 TMDB /search 响应（{ mt, query, payload }）里筛出「清洗标题一致 + 年份±1」的候选，并按命名空间+id 去重。
export function collectUniqueTmdbMatches(show, searchResults, { seasonBase = '', seasonNumber = null } = {}) {
  const wantKeys = titleMatchKeySet(show.title || '')
  if (seasonBase) {
    for (const k of titleMatchKeySet(seasonBase)) wantKeys.add(k)
  }
  const wy = Number(show.year)
  const hasYear = Number.isInteger(wy) && wy >= 1900
  const byKey = new Map()
  for (const batch of searchResults || []) {
    const mt = batch.mt === 'movie' ? 'movie' : 'tv'
    const results = Array.isArray(batch?.payload?.results) ? batch.payload.results : []
    for (const c of results) {
      const id = Number(c?.id)
      if (!Number.isInteger(id) || id <= 0) continue
      const name = tmdbCandidateName(c, mt)
      if (!name || !titleKeySetsMatch(wantKeys, titleMatchKeySet(name))) continue
      const year = tmdbCandidateYear(c, mt)
      if (hasYear && !yearWithinOne(year, wy)) continue
      if (!hasYear && !year) continue
      const key = `${mt}:${id}`
      if (!byKey.has(key)) {
        byKey.set(key, { key, tmdbId: id, mediaType: mt, title: name, year, popularity: Number(c.popularity) || 0, seasonNumber })
      }
    }
  }
  const candidates = [...byKey.values()].sort((a, b) => b.popularity - a.popularity || a.tmdbId - b.tmdbId)
  if (candidates.length === 1) return { status: 'unique', candidate: candidates[0], candidates }
  if (!candidates.length) return { status: 'unmatched', candidate: null, candidates }
  return { status: 'ambiguous', candidate: null, candidates }
}

// 给 TMDB 详情（zh-CN / zh-TW / zh-HK / alternative_titles）收集全部中文/原语言候选片名。
export function collectTmdbAltTitles(detailsByLang, mt, extraAltPayload = null) {
  const titles = new Set()
  for (const d of Object.values(detailsByLang || {})) {
    if (!d || typeof d !== 'object') continue
    const t = String(mt === 'movie' ? d.title || d.original_title || '' : d.name || d.original_name || '').trim()
    if (t) titles.add(t)
  }
  const alt = extraAltPayload?.alternative_titles || detailsByLang?.['zh-CN']?.alternative_titles
  if (Array.isArray(alt?.titles)) {
    for (const x of alt.titles) {
      const t = String(x?.title || '').trim()
      if (t) titles.add(t)
    }
  }
  return [...titles]
}

// 反向查找：用 TMDB 中文名/港台名/别名在片库内存索引里找「清洗标题一致 + 年份±1 + 类型兼容」的候选。
export function lookupKeysForTitle(title) {
  const out = new Set()
  for (const k of titleMatchKeySet(title)) out.add(k.startsWith('M:') ? k.slice(2) : k)
  return [...out]
}

export function buildLibraryTitleIndex(libraryRows = []) {
  const byKey = new Map()
  for (const row of libraryRows || []) {
    for (const key of lookupKeysForTitle(row?.title || '')) {
      if (!key) continue
      if (!byKey.has(key)) byKey.set(key, [])
      byKey.get(key).push(row)
    }
  }
  return byKey
}

export function rowSeasonNumber(title) {
  const m = /第\s*([0-9零一二两三四五六七八九十]+)\s*季\s*$/.exec(String(title || '').normalize('NFKC').trim())
  if (!m) return null
  const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  const txt = m[1]
  let n = 0
  if (/^\d+$/.test(txt)) n = Number(txt)
  else if (txt === '十') n = 10
  else if (txt.includes('十')) {
    const [a, b] = txt.split('十')
    n = (a ? digits[a] || 0 : 1) * 10 + (b ? digits[b] || 0 : 0)
  } else n = digits[txt] || 0
  return n > 0 ? n : null
}

export function findLibraryCandidatesByTmdbTitles({ tmdbTitles, year, mediaType, seasonNumber = null }, libraryRows, titleIndex = null) {
  const idx = titleIndex || buildLibraryTitleIndex(libraryRows)
  const pool = []
  const seen = new Set()
  const candTitleSet = new Set()
  for (const t of tmdbTitles || []) {
    for (const k of titleMatchKeySet(t)) candTitleSet.add(k)
    for (const key of lookupKeysForTitle(t)) {
      for (const row of idx.get(key) || []) {
        if (seen.has(row.id)) continue
        seen.add(row.id)
        pool.push(row)
      }
    }
  }
  const compatible = pool.filter((r) => {
    if (!titleKeySetsMatch(titleMatchKeySet(r.title), candTitleSet)) return false
    if (Number(r.year) > 1900 && year && !yearWithinOne(Number(r.year), Number(year))) return false
    if (!libraryContentKindMatches(mediaType, r.content_kind, r)) return false
    return true
  })
  if (seasonNumber) {
    const exact = compatible.filter((r) => rowSeasonNumber(r.title) === seasonNumber)
    if (exact.length) return exact
    return compatible.filter((r) => rowSeasonNumber(r.title) === null)
  }
  return compatible
}

// 双向确认的最后一步：拿候选自己的中文名去 TMDB /search/{mt} 再搜一次，
// 结果中满足「候选自身清洗标题一致 + 年份±1」的唯一 TMDB id 必须正好等于周榜的 tmdbId。
export function confirmRoundTripByOwnTitle(candidateRow, searchPayload, tmdbId, mediaType) {
  const want = titleMatchKeySet(candidateRow.title)
  const wy = Number(candidateRow.year)
  const hasYear = Number.isInteger(wy) && wy >= 1900
  const ids = new Set()
  for (const c of Array.isArray(searchPayload?.results) ? searchPayload.results : []) {
    const id = Number(c?.id)
    if (!Number.isInteger(id) || id <= 0) continue
    if (!titleKeySetsMatch(want, titleMatchKeySet(tmdbCandidateName(c, mediaType)))) continue
    if (hasYear && !yearWithinOne(tmdbCandidateYear(c, mediaType), wy)) continue
    ids.add(id)
  }
  return ids.size === 1 && ids.has(Number(tmdbId))
}

// 库内同 tmdb_id 多行时挑最合适的一行：tmdb_media 精确命中优先 → 季号一致优先 → 可播集多 → 热度高。
export function chooseLibraryRowForEntry(rows, mediaType, { seasonNumber = null, manualRowIds = [] } = {}) {
  const list = (rows || []).filter((r) => libraryContentKindMatches(mediaType, r.content_kind, r))
  if (!list.length) return null
  const manualIds = new Set(manualRowIds)
  const score = (r) => {
    let s = 0
    if (manualIds.has(String(r.id))) s += 100000
    if (r.tmdb_media === mediaType) s += 10000
    const rn = rowSeasonNumber(r.title)
    if (seasonNumber) {
      if (rn === seasonNumber) s += 5000
      else if (rn !== null) return -1
    } else if (rn !== null && rn !== 1) {
      // 无季号榜单条目默认优先非特定季/第一季整剧条目，避免把系列剧随机落到第 5 季上。
      s -= 2000
    }
    const play = Number(r.available_episode_count) > 0 || Number(r.episode_count) > 0 ? 1 : 0
    s += play * 500
    return s + Math.min(499, Number(r.heat_value) || 0) / 100
  }
  const ranked = list.map((r) => ({ r, s: score(r) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s || String(a.r.id).localeCompare(String(b.r.id)))
  return ranked[0]?.r || null
}

export { cleanTitleQueries, cleanTitleKey, candidateMediaTypesForRow, isAnimeDocMovieLikeRow, netflixSeasonNumberOf }
