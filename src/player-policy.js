export function qualityRank(label = '') {
  const text = String(label)
  // 先判 4K/UHD：标签「4K-官方A」先被数字正则按 4 当清晰度会得到 0，必须优先判。
  if (/4K|UHD/i.test(text)) return 2160
  const match = text.match(/(\d{3,4})\s*[pP]?/)
  if (match) return Number(match[1])
  if (/高清|HD/i.test(text)) return 720
  return 0
}

// —— 全端统一线路优先顺序（与 worker/api/src/line-order.js 一致）——
// 1. 手选线路（调用方排最前）
// 2. 原站默认线，且是 1080P 官方线
// 3. 其余 1080P 官方线，同档按历史成功率
// 4. 其余官方线和 1080P 采集线
// 5. 最后：标签含「4K」或「海外」的线
export function isPremiumOrOverseas(option) {
  return /4K|UHD|海外/i.test(String(option?.label || ''))
}

export function isOfficial1080(option) {
  return qualityRank(option?.label || '') === 1080
    && (/官方/.test(String(option?.label || '')) || option?.group === 'official')
}

export function linePriorityRank(option) {
  if (isPremiumOrOverseas(option)) return 5
  if (option?.originDefault && isOfficial1080(option)) return 2
  if (isOfficial1080(option)) return 3
  return 4
}

export function compareLinePriority(a, b) {
  const tierA = linePriorityRank(a)
  const tierB = linePriorityRank(b)
  if (tierA !== tierB) return tierA - tierB
  const rateA = Number.isFinite(Number(a?.successRate)) ? Number(a.successRate) : -1
  const rateB = Number.isFinite(Number(b?.successRate)) ? Number(b.successRate) : -1
  if (rateA !== rateB) return rateB - rateA
  if ((a?.group === 'official') !== (b?.group === 'official')) return a?.group === 'official' ? -1 : 1
  return 0
}

// 记住线路：只记住用户手选的线，或自动播成功且属于第 2、3 档的线。
// 自动落到第 4、5 档的备用线不写 lastSuccessfulProvider，也不写 kj-line。
export function shouldRememberLine(option, { manual = false } = {}) {
  if (manual) return true
  if (!option) return false
  if (isPremiumOrOverseas(option)) return false
  return linePriorityRank(option) === 2 || linePriorityRank(option) === 3
}

// 预取下一集：当前集播到 60% 或只剩 3 分钟（先到哪个算哪个）触发；单集电影不预取。
export function shouldPrefetchNext({ duration, currentTime, hasNext = true, isMovie = false } = {}) {
  if (!hasNext || isMovie) return false
  const d = Number(duration)
  const t = Number(currentTime)
  if (!Number.isFinite(d) || d <= 0 || !Number.isFinite(t) || t < 0) return false
  return t >= d * 0.6 || d - t <= 180
}

// 预取下一集是否带 preferred：当前线符合「记住线路」条件才带它作 preferred，否则不带。
export function prefetchPreferredProvider(option, { manualKey = '' } = {}) {
  if (!option) return ''
  if (manualKey) return option.provider || ''
  return shouldRememberLine(option) ? (option.provider || '') : ''
}

// 自动升级到 1080P 官方线：没有手选线路、当前在第 4、5 档线上。
export function canAutoUpgradeToOfficial1080(currentOption, { manualKey = '' } = {}) {
  if (manualKey) return false
  if (!currentOption) return false
  const tier = linePriorityRank(currentOption)
  return tier === 4 || tier === 5
}

// 自动升级候选：按优先顺序最多 2 条 1080P 官方线（不含当前线、skip/dead 的线）。
export function autoUpgradeCandidates(options, { currentProvider = '', currentLabel = '', manualKey = '', attempted = new Set() } = {}) {
  if (manualKey) return []
  const isCurrent = (o) => (currentLabel ? String(o.label) === String(currentLabel) : o.provider === currentProvider)
  return (options || [])
    .filter((o) => o.provider && !isCurrent(o) && !['dead', 'dup', 'member'].includes(o.status))
    .filter((o) => !attempted.has(lineKeyOfOption(o)))
    .filter((o) => isOfficial1080(o) && !isPremiumOrOverseas(o))
    .sort(compareLinePriority)
    .slice(0, 2)
}


// 线路标识：provider|label。同一 provider 会有多个语言版本
// （如 1080P-官方Z 与 1080P-官方Z · 粤语），只看 provider 会把它们当成同一条线路。
export function lineKeyOfOption(option) {
  if (option?.key) return option.key
  return `${option?.provider || ''}|${option?.label ?? ''}`
}

// 合并两次线路探测结果：按 provider|label 区分，粤语版本不会被普通话覆盖。
// 新的「状态未知」不覆盖已有的明确状态（如已判定的 dup/dead）。
export function mergeLineOptionsList(existing, incoming) {
  const options = new Map((existing || []).map((option) => [lineKeyOfOption(option), option]))
  for (const option of incoming || []) {
    const key = lineKeyOfOption(option)
    const previous = options.get(key)
    if (previous && option.status === 'unknown' && previous.status !== 'unknown') continue
    options.set(key, { ...previous, ...option })
  }
  return [...options.values()]
}

// 手选线路后，自动换线不得换语言版本：用户点了粤语，粤语播不了就提示，
// 不能悄悄切成同源的普通话。没有手选时返回 true，按原有规则自动换线。
export function lineLabelOfKey(key = '') {
  const parts = String(key).split('|')
  return (parts.length > 1 ? parts.slice(1).join('|') : '').trim()
}

export function allowsAutoSwitchTo(manualKey, option) {
  if (!String(manualKey || '')) return true
  return lineLabelOfKey(lineKeyOfOption(option)) === lineLabelOfKey(manualKey)
}

// 自动换线候选：排除当前线路、已失败和不可用线路；手选过线路时只保留同一语言版本。
export function autoSwitchCandidates(options, { currentKey = '', currentProvider = '', failed = new Set(), manualKey = '' } = {}) {
  const isCurrent = (option) => (currentKey ? lineKeyOfOption(option) === currentKey : option.provider === currentProvider)
  return (options || []).filter((option) => option.provider &&
    !isCurrent(option) &&
    !failed.has(lineKeyOfOption(option)) &&
    !['dead', 'dup', 'member'].includes(option.status) &&
    allowsAutoSwitchTo(manualKey, option))
}

// 手选线路：用户点了哪一条就只认哪一条，包括语言版本。
// 粤语探测失败时应当提示「所选线路不可用」，不能回退到同 provider 的普通话。
export function lineRequestOptions(requestedLine = '') {
  return { strict: Boolean(String(requestedLine || '')) }
}

// 起播集：有续播用续播，否则用原站默认集，再否则用列表第一集。
// resumeIdx 为 null 表示没有续播记录——不能把它当成第 0 集。
export function pickStartEpisode(episodes, { resumeIdx = null, originDefaultIdx = null } = {}) {
  const list = Array.isArray(episodes) ? episodes : []
  const findIdx = (value) => {
    if (value == null || value === '') return undefined
    return list.find((episode) => Number(episode.idx) === Number(value))?.idx
  }
  const resumed = findIdx(resumeIdx)
  if (resumed != null) return resumed
  const origin = findIdx(originDefaultIdx)
  if (origin != null) return origin
  return list[0]?.idx ?? 0
}

export function rankPlayableLines(options, { preferred = '', failed = new Set(), targetQuality = 1080 } = {}) {
  const target = 1080
  const qualityOf = (option) => Number(option.quality) || qualityRank(option.label) || 0
  return [...options]
    .filter((option) => option.provider && !failed.has(option.provider) && !failed.has(lineKeyOfOption(option)))
    .filter((option) => !['dead', 'dup', 'member'].includes(option.status))
    .sort((a, b) => {
      // 统一优先顺序：原站默认1080官方 > 1080官方 > 官方/1080采集 > 4K/海外
      const pri = compareLinePriority(a, b)
      if (pri !== 0) return pri
      const aRank = qualityOf(a)
      const bRank = qualityOf(b)
      if ((aRank === target) !== (bRank === target)) return aRank === target ? -1 : 1
      if (aRank !== bRank) return bRank - aRank
      const aPreferred = a.provider === preferred
      const bPreferred = b.provider === preferred
      if (aPreferred !== bPreferred) return aPreferred ? -1 : 1
      return 0
    })
}

// 语言桶：label 末尾「 · 后缀」为语言桶（如 粤语 / 英语），无后缀归默认语言桶 ''（与服务端 D-a 规则一致）。
export function lineLanguageBucket(label = '') {
  const text = String(label || '')
  const at = text.lastIndexOf(' · ')
  return at >= 0 ? text.slice(at + 3).trim() : ''
}

// B 预取复用前核对参数：quality 与 preferred 必须与本次正播请求一致，否则不复用旧预取（成品或在途都不用）。
export function prefetchEntryMatches(entry, quality, preferred = '') {
  if (!entry || !entry.params) return false
  return Number(entry.params.quality) === Number(quality) && String(entry.params.preferred || '') === String(preferred || '')
}

// 非手选且本次起播未带 preferred（API 参数）时，自动换线才套五层官方顺序。
export function shouldApplyOfficialFiveTierSwitch({ manualKey = '', preferred = '' } = {}) {
  return !manualKey && !preferred
}

// 非手选自动换线按官方优先五层顺序（currentLabel 传原站默认线 label，缺省回退失败线桶）；同层稳定。
export function sortSameLanguageOfficial1080First(rankedList, currentLabel = '') {
  const bucket = lineLanguageBucket(currentLabel)
  const rank = (option) => {
    const sameBucket = lineLanguageBucket(option?.label || '') === bucket
    const premium = isPremiumOrOverseas(option)
    const official = option?.group === 'official' || /^(official|bytevod|bytedance)/i.test(String(option?.provider || '')) || /官方/.test(String(option?.label || ''))
    const official1080 = qualityRank(option?.label || '') === 1080 && official
    if (sameBucket && official1080 && !premium) return 0
    if (sameBucket && official && !premium) return 1
    if (!sameBucket && official && !premium) return official1080 ? 2 : 3
    if (sameBucket && !premium) return 4
    return 5
  }
  return [...(rankedList || [])]
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const ta = rank(a.item)
      const tb = rank(b.item)
      return ta !== tb ? ta - tb : a.index - b.index
    })
    .map((x) => x.item)
}

export function shouldHandlePlaybackShortcut({ defaultPrevented, onControl }) {
  return !defaultPrevented && !onControl
}

export function nextEpisodeAfter(episodes, current) {
  const numberOf = (episode) => Number(episode.number || String(episode.label || '').match(/^第\s*(\d+)\s*[集期]/)?.[1] || Number(episode.idx) + 1)
  const active = episodes.find((episode) => Number(episode.idx) === Number(current))
  if (!active) return null
  const number = numberOf(active)
  return episodes.reduce((next, episode) => {
    const candidate = numberOf(episode)
    return candidate > number && (!next || candidate < numberOf(next)) ? episode : next
  }, null)
}

export function shouldShowNextCue({ duration, currentTime, current, cancelled }) {
  return Number.isFinite(duration) && duration > 0 && duration - currentTime <= 10 && current !== cancelled
}

// 快取起播只带「库里已验证过的线路」，不是这一集的完整线路清单：
// 播放器必须再补拉一次 /api/lines，否则自动换线会以为没有候选、线路菜单也会少项。
export function needsFullLineList(result) {
  if (result?.optionsPartial) return true
  return !result?.options?.length
}

// 自动换线的等待策略（2026-11-22 审核 P1-2）。
// 快取起播带回的线路列表只是库内已验证的那几条，不是整集清单。只有「手上一个可用
// 备用线都没有」时才值得有界等待补拉；已经有候选就立刻换线，不能被补拉拖慢。
export function autoSwitchPlan({ candidateCount = 0, partial = false, afterRefresh = false } = {}) {
  if (candidateCount > 0) return 'switch'
  if (!partial) return 'give-up'
  if (afterRefresh) return 'give-up'
  return 'await-refresh'
}

// 补拉在等待窗口（8 秒）之后才回来时，播放器可能已经提示过「没有可用线路」。
// 只要还没播起来、也没有另一次换线在跑，就要用补到的列表再试一次，不能提示完就放弃。
export function shouldRetrySwitchAfterRefresh({ wanted = true, switching = false, playing = false } = {}) {
  return Boolean(wanted && !switching && !playing)
}

// 换线时手上的清单如果只是「库里已验证的部分清单」，候选全失败后补拉可能带回
// 还没试过的新线路：只要补拉还在跑，就必须登记一次续接，不能因为起初有几条
// 候选就直接判定这一集没有可用线路（2026-11-22 审核 P1-1）。
// afterRefresh 表示这次本身就是续接后的重试，只允许再试一次，避免循环。
export function shouldScheduleRefreshRetry({ partial = false, afterRefresh = false } = {}) {
  return Boolean(partial && !afterRefresh)
}

// 「已恢复播放」不能只看 paused/ended：缓冲卡死时 paused=false、currentTime 不动，
// 补拉回来的可用线路会被误判成「已经在播」而错过立即换线（2026-11-22 审核 P1-2）。
// advancing 表示最近确实有进度推进，由播放器按时间窗计算后传入。
export function playbackResumed({ paused = true, ended = false, advancing = false } = {}) {
  return !paused && !ended && Boolean(advancing)
}

export function sampleStall(previous, { now, position, suspended }) {
  if (suspended) return null
  const since = !previous || Math.abs(position - previous.position) >= 0.05 ? now : previous.since
  return { since, position: since === now ? position : previous.position, expired: now - since >= 8000 }
}

// HLS 来源选择：Chromium（含安卓 WebView）的 canPlayType 对 HLS 只回 'maybe'，
// 照它走原生会撞上跨域 Range 拒绝之类的硬错误，所以只要有 MSE 就让 hls.js 先试；
// 加载后 Hls.isSupported() 为假时由播放器回落原生。Apple 平台（iOS/iPadOS/macOS Safari）
// 一律保持原生 HLS 的老行为，不进这条路。
export function shouldPreferHlsJs({ hasMediaSource = false, hasManagedMediaSource = false, userAgent = '' } = {}) {
  const ua = String(userAgent || '')
  const appleMobile = /iPhone|iPad|iPod/.test(ua)
  const appleDesktopSafari = /Safari\//.test(ua) && !/Chrome|Chromium|Android|CriOS|FxiOS/.test(ua)
  if (appleMobile || appleDesktopSafari) return false
  return !!(hasMediaSource || hasManagedMediaSource)
}

// 高倍速下内容消耗更快：>1.5x 按倍率放大 HLS 预加载目标，≤1.5x 保持原来的 30/600。
export const HLS_BASE_BUFFER = Object.freeze({ maxBufferLength: 30, maxMaxBufferLength: 600 })

export function hlsBufferConfig(rate, base = HLS_BASE_BUFFER) {
  const numeric = Number(rate) || 1
  const factor = numeric > 1.5 ? numeric : 1
  return {
    maxBufferLength: Math.round(base.maxBufferLength * factor),
    maxMaxBufferLength: Math.round(base.maxMaxBufferLength * factor),
  }
}

// 缓冲不足时逐档降低 HLS 画质上限；缓冲恢复后逐档升回，冷却期内不连续切换。
export function nextBufferQualityCap({ cap = -1, levelCount = 0, currentLevel = 0, bufferAhead = 0, rate = 1, now = 0, lastActionAt = 0, cooldownMs = 1000 } = {}) {
  const numeric = Number(rate) || 1
  if (numeric <= 1.5 || levelCount < 2) return { cap: -1, action: cap === -1 ? 'none' : 'reset' }
  const max = levelCount - 1
  const currentCap = cap < 0 || cap > max ? max : cap
  if (now - lastActionAt < cooldownMs) return { cap: cap < 0 ? currentCap : cap, action: 'none' }
  const low = 6 * numeric
  const high = 12 * numeric
  if (bufferAhead < low) {
    const active = currentLevel >= 0 && currentLevel <= currentCap ? currentLevel : currentCap
    const next = Math.max(0, Math.min(currentCap, active) - 1)
    if (next < currentCap) return { cap: next, action: 'down' }
    return { cap: currentCap, action: 'none' }
  }
  if (bufferAhead >= high && currentCap < max) return { cap: currentCap + 1, action: 'up' }
  return { cap: cap < 0 ? -1 : currentCap, action: 'none' }
}
