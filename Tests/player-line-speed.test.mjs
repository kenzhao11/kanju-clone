// 复现测试：网页播放器选线/换线/预取/自动升级（2026-12-27 起播慢、不自动落 1080P 官方线）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  qualityRank,
  rankPlayableLines,
  linePriorityRank,
  compareLinePriority,
  isOfficial1080,
  shouldPrefetchNext,
  prefetchPreferredProvider,
  canAutoUpgradeToOfficial1080,
  autoUpgradeCandidates,
  shouldRememberLine,
  allowsAutoSwitchTo,
  autoSwitchCandidates,
} from '../src/player-policy.js'

const player = readFileSync(new URL('../src/pages/player.js', import.meta.url), 'utf8')

test('qualityRank(4K) 返回 2160（先判 4K 再判数字）', () => {
  assert.equal(qualityRank('4K-官方A'), 2160)
  assert.equal(qualityRank('4K'), 2160)
  assert.equal(qualityRank('1080P-官方Z'), 1080)
  assert.equal(qualityRank('海外C'), 0)
})

test('rankPlayableLines 目标清晰度固定 1080，不再用 actualQuality（4K 线上不追 4K）', () => {
  const ranked = rankPlayableLines([
    { provider: 'uhd', label: '4K-海外A', quality: 2160, successRate: 1 },
    { provider: 'off1080', label: '1080P-官方Z', quality: 1080, successRate: 0.9 },
    { provider: 'sd720', label: '720P-官方B', quality: 720 },
  ], { targetQuality: 2160 })
  assert.equal(ranked[0].provider, 'off1080', '目标固定 1080：1080P 官方线排最前，4K 不能因为 target=2160 被顶上去')
})

test('rankPlayableLines 的 quality 为 0 时用 qualityRank(label) 兜底', () => {
  const ranked = rankPlayableLines([
    { provider: 'a', label: '1080P-官方Z', quality: 0 },
    { provider: 'b', label: '4K-海外A', quality: 0 },
    { provider: 'c', label: '720P-官方B', quality: 0 },
  ])
  assert.equal(ranked[0].provider, 'a')
  assert.equal(ranked[ranked.length - 1].provider, 'b', '4K 线排最后')
})

test('rankPlayableLines 候选顺序按统一优先顺序：原站默认1080官方 > 1080官方 > 官方/1080采集 > 4K/海外', () => {
  const ranked = rankPlayableLines([
    { provider: 'overseas', label: '海外C', quality: 0 },
    { provider: 'collect', label: '1080P-普通', quality: 1080 },
    { provider: 'off1080b', label: '1080P-官方B', quality: 1080 },
    { provider: 'off1080a', label: '1080P-官方A', quality: 1080, originDefault: true },
    { provider: 'k4', label: '4K-官方D', quality: 0 },
  ])
  assert.deepEqual(ranked.map((l) => l.provider), ['off1080a', 'off1080b', 'collect', 'k4', 'overseas'])
})

test('linePriorityRank：4K/海外线第 5 档，原站默认 1080P 官方线第 2 档', () => {
  assert.equal(linePriorityRank({ label: '4K-海外A' }), 5)
  assert.equal(linePriorityRank({ label: '1080P-官方Z', originDefault: true }), 2)
  assert.equal(linePriorityRank({ label: '1080P-官方Z' }), 3)
  assert.equal(linePriorityRank({ label: '1080P-采集' }), 4)
  assert.equal(isOfficial1080({ label: '1080P-官方Z' }), true)
  assert.equal(isOfficial1080({ label: '1080P-采集' }), false)
  assert.equal(isOfficial1080({ label: '720P-官方B' }), false)
})

test('下集预取触发：播到 60% 或只剩 3 分钟，先到哪个算哪个；单集电影不预取', () => {
  // duration 1000s: 60% = 600s; 只剩3分钟 = t>=820s
  assert.equal(shouldPrefetchNext({ duration: 1000, currentTime: 599, hasNext: true, isMovie: false }), false)
  assert.equal(shouldPrefetchNext({ duration: 1000, currentTime: 601, hasNext: true, isMovie: false }), true)
  // 短片（200s）：只剩 3 分钟已是开头 t>=0 时预取 → t=0? duration 200-180=20s
  assert.equal(shouldPrefetchNext({ duration: 200, currentTime: 19, hasNext: true, isMovie: false }), false)
  assert.equal(shouldPrefetchNext({ duration: 200, currentTime: 21, hasNext: true, isMovie: false }), true)
  // 电影 / 没有下一集
  assert.equal(shouldPrefetchNext({ duration: 1000, currentTime: 700, hasNext: true, isMovie: true }), false)
  assert.equal(shouldPrefetchNext({ duration: 1000, currentTime: 700, hasNext: false, isMovie: false }), false)
  assert.equal(shouldPrefetchNext({ duration: NaN, currentTime: 0, hasNext: true, isMovie: false }), false)
})

test('预取下一集的 preferred：当前线属于「记住线路」条件才带，否则不带', () => {
  // 第 2、3 档（1080P 官方线）→ 带 preferred
  assert.equal(prefetchPreferredProvider({ provider: 'bytevod-lv3', label: '1080P-官方Z', group: 'official' }), 'bytevod-lv3')
  // 第 4、5 档（4K/海外/采集）→ 不带
  assert.equal(prefetchPreferredProvider({ provider: 'overseas', label: '海外C' }), '')
  assert.equal(prefetchPreferredProvider({ provider: 'k4', label: '4K-官方A' }), '')
  assert.equal(prefetchPreferredProvider({ provider: 'collect', label: '1080P-普通' }), '')
  // 手选线路总是带（无论档位）
  assert.equal(prefetchPreferredProvider({ provider: 'overseas', label: '海外C' }, { manualKey: 'overseas|海外C' }), 'overseas')
  assert.equal(prefetchPreferredProvider(null), '')
})

test('记住线路：只记手选线，或自动播成功且属于第 2、3 档的线', () => {
  assert.equal(shouldRememberLine({ label: '1080P-官方Z' }), true)
  assert.equal(shouldRememberLine({ label: '1080P-官方Z', originDefault: true }), true)
  assert.equal(shouldRememberLine({ label: '海外C' }), false)
  assert.equal(shouldRememberLine({ label: '4K-官方A' }), false)
  assert.equal(shouldRememberLine({ label: '1080P-普通' }), false)
  assert.equal(shouldRememberLine({ label: '海外C' }, { manual: true }), true)
})

test('自动升级到 1080P 官方线：只跑第 4/5 档且没有手选线时触发，最多 2 条 1080P 官方线', () => {
  // 当前在海外线（第 5 档），没有手选 → 可以升级；候选只有 1080P 官方线
  const options = [
    { provider: 'overseas', label: '海外C', quality: 0 },
    { provider: 'off1080', label: '1080P-官方Z', quality: 1080 },
    { provider: 'off720', label: '720P-官方B', quality: 720 },
    { provider: 'k4', label: '4K-官方D', quality: 0 },
  ]
  const candidates = autoUpgradeCandidates(options, { currentProvider: 'overseas', currentLabel: '海外C', manualKey: '', attempted: new Set() })
  assert.deepEqual(candidates.map((l) => l.provider), ['off1080'])
  assert.equal(canAutoUpgradeToOfficial1080({ label: '海外C' }, {}), true)
  assert.equal(canAutoUpgradeToOfficial1080({ label: '4K-官方A' }, {}), true)
  assert.equal(canAutoUpgradeToOfficial1080({ label: '1080P-官方Z' }, {}), false, '已经在 1080P 官方线段上不用升级')
  assert.equal(canAutoUpgradeToOfficial1080({ label: '海外C' }, { manualKey: 'overseas|海外C' }), false, '手选了粤语等字符不自动升级换掉')
  // 候选最多 2 条，且只挑 1080P 官方线
  const many = [
    { provider: 'o1', label: '1080P-官方A', quality: 1080 },
    { provider: 'o2', label: '1080P-官方B', quality: 1080 },
    { provider: 'o3', label: '1080P-官方C', quality: 1080 },
  ]
  assert.equal(autoUpgradeCandidates(many, { currentProvider: 'overseas', manualKey: '' }).length, 2)
})

test('手选粤语线后不会被自动升级换掉，也仍然不会自动切成普通话', () => {
  const manualKey = 'zdfy|1080P-官方Z · 粤语'
  const options = [
    { provider: 'zdfy', label: '1080P-官方Z · 粤语', quality: 1080 },
    { provider: 'zdfy', label: '1080P-官方Z', quality: 1080 },
    { provider: 'other2', label: '1080P-官方Z · 粤语', quality: 1080 },
  ]
  assert.equal(canAutoUpgradeToOfficial1080({ label: '海外C' }, { manualKey }), false)
  assert.deepEqual(autoUpgradeCandidates(options, { currentProvider: 'zdfy', currentLabel: '1080P-官方Z · 粤语', manualKey }), [], '手选线路一律不自动升级')
  assert.equal(allowsAutoSwitchTo(manualKey, options[1]), false)
  const switches = autoSwitchCandidates(options, { currentKey: manualKey, currentProvider: 'zdfy', manualKey })
  assert.deepEqual(switches.map((o) => o.provider), ['other2'])
})

test('prefetch 缓存键与 5 分钟有效期由 player.js 用 prefetchCache 实现（静态检查）', () => {
  assert.match(player, /PREFETCH_TTL_MS\s*=\s*5\s*\*\s*60_000|300_000|5\s*\*\s*60\s*\*\s*1000/, '预取结果缓存 5 分钟')
  assert.match(player, /prefetchCache|prefetchNext/, '播放器要预取下一集')
  assert.match(player, /PREFETCH_FAIL_TIMEOUT_MS|6_000/, '6 秒内没出画面就走正常流程')
  assert.match(player, /upgradeAttempted|autoUpgrade/, '每集最多尝试一轮自动升级')
  assert.match(player, /rankPlayableLines\(/, '自动换线仍用 rankPlayableLines')
})

test('自动升级候选必须先独立验证能起播，失败不打断当前播放（审核返工：升级失败会中断原线路）', () => {
  const upgrade = player.slice(player.indexOf('async function maybeAutoUpgradeOfficial1080'), player.indexOf('function renderLineList()'))
  // 1) 候选先用独立的 <video> 验证（probeUpgradeCandidate），验证通过才替换当前源。
  assert.match(player, /function probeUpgradeCandidate\(/, '要有独立的候选验证函数')
  const probeIdx = upgrade.indexOf('probeUpgradeCandidate(')
  const attachIdx = upgrade.indexOf('attach(result.url')
  assert.ok(probeIdx > 0, '升级流程要调用 probeUpgradeCandidate')
  assert.ok(attachIdx > probeIdx, '必须先 probe 验证、通过后才 attach 替换当前源')
  // 2) 验证不过就 continue，不能覆盖 currentProvider/currentLineKey/currentSource。
  const probeBlock = upgrade.slice(probeIdx, probeIdx + 200)
  assert.match(probeBlock, /if \(!probeOk\) continue/, '验证不过要跳过该候选，不动当前播放')
  // 3) 替换后起播失败要恢复旧 source/provider/lineKey/quality。
  assert.match(upgrade, /if \(!switched\) \{[\s\S]{0,400}currentProvider = before\.provider/, '替换后失败要恢复原线路')
  assert.match(upgrade, /attach\(before\.source\.url/, '替换后失败要重新挂回旧源')
  assert.match(upgrade, /restoreTime\(\)/, '恢复时要恢复进度与倍速')
  // 4) 升级失败不弹提示。
  assert.doesNotMatch(upgrade, /showToast\(|sayPlayStatus\([^)]*失败/, '升级失败不能弹提示')
})
