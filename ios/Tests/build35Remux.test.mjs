/* 0.1.21 build35（REG-043）：云初令 2160P 真机下满 3 集，finalize 时 remux 仍失败，
   退回的 .ts 备用过不了 AVURLAsset 验证，整集标「合成后的文件无法播放（AVFoundation 打不开）」。
   本机 ffprobe 证据：分片是裸 MPEG-TS（EXT-X-BYTERANGE 从 .png 伪装文件切出），
   HEVC Main 3840x1608 has_b_frames=5，AAC-LC，无加密/DISCONTINUITY，DTS 连续。
   修复契约：
   1. [HLSRemuxer] 失败时打印 AVAssetWriter/Reader 完整 NSError（domain/code/userInfo）
      与首个 append 失败样本的 pts/dts/duration，不许只打 reason 短码。
   2. 真实 fixture（yunchuling2160.ts)在 XCTest 里经 HLSRemuxer 转出能被 AVURLAsset
      加载、时长误差 <1s 的 MP4（Build35RemuxTests）。
   3. 下载面板「已下载」与「我的下载」同源：原生快照里 done 但文件不存在的记录
      快照层就降级，前端 dlDownloaded 只认快照/片库双确认，失败事件清掉片库条目。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const read = (rel) => readFileSync(root + rel, 'utf8')

test('转封装失败打印完整 writer error 与首个失败样本（不许只打短码）', () => {
  const src = read('ZhuijuAI/HLSRemuxer.swift')
  assert.ok(src.includes('describeError'), '需要把 NSError 的 domain/code/underlying 展开打印')
  assert.match(src, /fail reason=append[^"]*sample=/, 'append 失败要带首个失败样本的 pts/dts')
  assert.ok(src.includes('trackFormat'), '要打印每条轨 format description 的编码类型，排查 HEVC hvc1/hev1')
})

test('真实 2160P fixture 的 XCTest 存在并断言可播与时长', () => {
  const src = read('Tests/Build35RemuxTests.swift')
  assert.ok(src.includes('yunchuling2160.ts'), '必须用真机同线路分片 fixture，不许用合成小样冒充')
  assert.ok(src.includes('HLSRemuxer.remux'), '必须真跑转封装')
  assert.ok(src.includes('fixtureDuration'), '必须断言产物时长与分片总时长误差 <1s')
})

test('下载面板与我的下载同源：快照层降级缺文件记录，前端片库不再单独说了算', () => {
  const media = read('ZhuijuAI/MediaDownloader.swift')
  assert.ok(media.includes('snapshotEffectiveStatus') || media.includes('effectiveStatus'),
    '原生快照要把 done 但文件不存在的记录降级，前端和片库看同一份')
  const boot = read('ZhuijuAI/AppBootstrap.js')
  assert.ok(boot.includes('forgetDownloaded'), '原生报失败/文件没了时前端要清掉片库条目，不许面板还显示已下载')
  assert.ok(boot.includes('pruneLibraryAgainstSnapshot') || boot.includes('reconcileLibrary'),
    '收到原生快照时要对账片库：与快照矛盾的「已下载」条目必须清掉')
})

test('版本号为 0.1.21 build35', () => {
  const project = read('project.yml')
  assert.ok(project.includes('MARKETING_VERSION: "0.1.21"'))
  assert.ok(project.includes('CURRENT_PROJECT_VERSION: "35"'))
})
