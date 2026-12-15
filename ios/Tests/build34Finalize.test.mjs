import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

/* 0.1.21 build34（REG-042）：build33 新下载的 HLS 文件在离线播放器黑屏 00:00/00:00，
   AVFoundation -11829。修复契约：
   1) finalize 产物（remux=done 与 fallback 两条路）必须经 AVURLAsset 验证
      （isPlayable=true、duration>0）才允许标 done，否则标失败写原因；
   2) 时间线归一化按 DTS 判接缝，B 帧 PTS 回退不能误判；
   3) fallback 保留拼接文件时按源容器扩展名（ts -> .ts），不能裸 TS 伪装 .mp4；
   4) 离线播放器 item 失败显示「本集文件无法播放」并停在本集，不跳下一集。 */
const hls = await readFile(new URL('../ZhuijuAI/HLSDownloader.swift', import.meta.url), 'utf8');
const remuxer = await readFile(new URL('../ZhuijuAI/HLSRemuxer.swift', import.meta.url), 'utf8');
const player = await readFile(new URL('../ZhuijuAI/OfflinePlayerViewController.swift', import.meta.url), 'utf8');
const project = await readFile(new URL('../project.yml', import.meta.url), 'utf8');

function section(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, '找不到段落: ' + startMark);
  const end = source.indexOf(endMark, start + startMark.length);
  assert.ok(end > start, '找不到结束标记: ' + endMark);
  return source.slice(start, end);
}

test('finalize 产物必须经 AVURLAsset 验证后才允许标已下载（done 与 fallback 两条路）', () => {
  const finalize = section(hls, 'private static func finalize', 'private static func decrypt');
  assert.ok(finalize.includes('HLSOutputValidator.validate'), 'finalize 必须调用 AVURLAsset 验证器');
  assert.ok(finalize.includes('HLSFinalizePolicy.decision'), '验证结果要走统一的 done/fallback/fail 判定');
  const policy = section(hls, 'enum HLSFinalizePolicy', 'final class HLSDownloader');
  assert.ok(policy.includes('validated: Bool'), '判定必须依赖 isPlayable/duration 验证结果');
  assert.ok(policy.includes('case fail('), '验证不过必须标失败并带原因');
  assert.ok(policy.includes('无法播放'), '失败原因要写清楚文件无法播放');
  assert.ok(!finalize.includes('finish(optimized: true)'), 'remux 成功后不能绕过验证直接 finish');
});

test('HLSOutputValidator 用 AVURLAsset 校验 isPlayable 与 duration>0', () => {
  assert.ok(hls.includes('enum HLSOutputValidator'), '要有独立的 AVURLAsset 验证器');
  const validator = section(hls, 'enum HLSOutputValidator', 'enum HLSFinalizePolicy');
  assert.ok(validator.includes('AVURLAsset(url:'), '必须用 AVURLAsset 实际加载文件');
  assert.ok(validator.includes('isPlayable'), '必须校验 isPlayable');
  assert.ok(validator.includes('duration'), '必须校验 duration');
  assert.ok(validator.includes('duration > 0') || validator.includes('duration.isFinite && duration > 0'),
    'duration 必须大于 0');
});

test('fallback 按源容器用扩展名（TS 用 .ts，不把裸 TS 命名成 .mp4）', () => {
  const finalize = section(hls, 'private static func finalize', 'private static func decrypt');
  assert.ok(finalize.includes('HLSFinalizePolicy.fallbackExtension'), 'fallback 扩展名要由策略函数决定');
  const policy = section(hls, 'enum HLSFinalizePolicy', 'final class HLSDownloader');
  assert.ok(policy.includes('container == "ts"'), 'ts 容器 fallback 必须用 .ts');
});

test('时间线归一化按 DTS 判接缝，B 帧 PTS 回退不误判为接缝', () => {
  const normalizer = section(remuxer, 'struct RemuxTimestampNormalizer', 'enum RemuxPolicy');
  assert.ok(normalizer.includes('func adjust(pts: Double, dts: Double, duration: Double)'),
    '归一化器要提供按 DTS 判接缝的入口');
  const dtsFn = normalizer.slice(normalizer.indexOf('func adjust(pts: Double, dts: Double'));
  assert.ok(dtsFn.includes('lastDTS') || dtsFn.includes('candidateDTS'),
    '接缝判定必须基于 DTS 单调性');
  const perform = section(remuxer, 'private static func performRemux', '/// 取一条样本的时间信息');
  assert.ok(perform.includes('dts:'), 'remux 要把样本 DTS 传给归一化器');
});

test('离线播放器 item 失败：显示「本集文件无法播放」并停在本集，不跳下一集', () => {
  assert.ok(player.includes('OfflinePlaybackFailurePolicy'), '失败处理策略要可单测');
  assert.ok(player.includes('本集文件无法播放'), '要显示明确的失败提示');
  assert.ok(player.includes('AVPlayerItemFailedToPlayToEndTime'), '要监听播放失败通知');
  assert.ok(player.includes('item.status == .failed') || player.includes('status == .failed'),
    '要处理 AVPlayerItem.status == .failed');
  const policy = section(player, 'enum OfflinePlaybackFailurePolicy', 'final class OfflinePlayerViewController');
  assert.ok(policy.includes('shouldAdvance') && policy.includes('false'),
    '加载失败绝不能当成播完自动跳下一集');
});

test('版本号为 0.1.21 build35', () => {
  assert.ok(project.includes('MARKETING_VERSION: "0.1.21"'));
  assert.ok(project.includes('CURRENT_PROJECT_VERSION: "35"'));
});
