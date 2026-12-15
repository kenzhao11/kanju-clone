import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

/* 0.1.21 build33：10 集批量下载在 finalize 读分片时出现 seg-N.part 不存在。
   代码核查出的根因：真实剧集 showId 形如 av_<100+ 字符>，而 segmentDirectory 只取
   sanitize 后 id 的前 80 个字符 —— 同一部剧每一集的 id 前 80 字符完全相同，全部落到
   同一个分片目录；两集并发下载互相覆盖/删除分片，一集 finish() 又删掉整目录，另一集
   finalize 就读不到分片。这里先钉住修复契约（先红后绿）。 */
const hls = await readFile(new URL('../ZhuijuAI/HLSDownloader.swift', import.meta.url), 'utf8');
const remuxer = await readFile(new URL('../ZhuijuAI/HLSRemuxer.swift', import.meta.url), 'utf8');
const player = await readFile(new URL('../ZhuijuAI/OfflinePlayerViewController.swift', import.meta.url), 'utf8');
const web = await readFile(new URL('../ZhuijuAI/WebViewController.swift', import.meta.url), 'utf8');
const downloader = await readFile(new URL('../ZhuijuAI/MediaDownloader.swift', import.meta.url), 'utf8');
const bootstrap = await readFile(new URL('../ZhuijuAI/AppBootstrap.js', import.meta.url), 'utf8');

function section(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, '找不到段落: ' + startMark);
  const end = source.indexOf(endMark, start + startMark.length);
  assert.ok(end > start, '找不到结束标记: ' + endMark);
  return source.slice(start, end);
}

test('长 showId 的每一集分片目录必须唯一（不能只取前 80 字符）', () => {
  const dir = section(hls, 'static func segmentDirectoryName', 'static func segmentDirectory(');
  assert.ok(!dir.includes('safe.prefix(80)'), '只截前 80 字符会让同一部剧所有集共用一个分片目录');
  assert.ok(hls.includes('segmentDirectoryName(id:'), '目录名要用完整 id 的稳定摘要');
  assert.ok(/stableHash|fnv|hash/i.test(hls), '目录名必须带完整 id 的稳定哈希');
});

test('两集并发 finalize：各自的 finish 只能删自己的分片目录', () => {
  const finalize = section(hls, 'private static func finalize', 'private static func decrypt');
  assert.ok(finalize.includes('removeSegmentDirectory(id: id, reason:'), '删目录要走带归属与日志的统一入口');
  assert.ok(!finalize.includes('removeItem(at: directoryOfSegments)'), '不能直接按捕获的目录删，必须先核对归属');
  assert.ok(finalize.includes('missingSegmentIndices'), '拼文件前要逐片核对文件存在');
  assert.ok(finalize.includes('recover') || finalize.includes('重下') || finalize.includes('pump(id: id)'),
    '缺片时要把缺的片重下，不能直接失败');
});

test('finalize 中途来 needsRefresh / 重新入队：不重置阶段、不换代、不删分片目录', () => {
  const resume = section(hls, 'static func resume(id: String)', 'static func adoptBackgroundEvents');
  assert.ok(!resume.includes('jobs[id]?.phase = "segments"'), 'resume 不能把 finalize 改回 segments');
  assert.ok(resume.includes('finalizing.contains(id)'), 'finalize 进行中时 resume 必须直接返回');
  const begin = section(hls, 'private static func begin(', 'private static func plan(');
  const guardAt = begin.indexOf('finalizing.contains(record.id)');
  const bumpAt = begin.indexOf('bumpGeneration(id: record.id)');
  assert.ok(guardAt >= 0, 'begin 必须识别正在 finalize 的同一 job');
  assert.ok(guardAt < bumpAt, 'finalize 中的 job 不能被新 begin 换代或删目录');
  const zombies = section(hls, 'static func discardZombies(', 'private static func generation(for');
  assert.ok(zombies.includes('!finalizing.contains'), '对账清僵尸不能碰正在 finalize 的 job');
});

test('并发转封装不共用静态 sessionShift（两集同时 finalize 不互相改时间线）', () => {
  assert.ok(!remuxer.includes('private static var sessionShift'), '静态 sessionShift 会被两集并发 remux 互相覆盖');
  const perform = section(remuxer, 'private static func performRemux', '/// 取一条样本的时间信息');
  assert.ok(perform.includes('let sessionShift = scan.sessionShift') || perform.includes('scan.sessionShift'),
    'sessionShift 必须是每次 remux 的局部值');
  assert.ok(perform.includes('sessionShift: sessionShift') || perform.includes('sessionShift:'),
    'adjustedSample 要显式接收本次的 sessionShift');
});

test('finalize 始终输出 remux=done/fallback 与耗时（Release 也打日志）', () => {
  const finalize = section(hls, 'private static func finalize', 'private static func decrypt');
  assert.ok(finalize.includes('NSLog("[HLSFinalize]'), 'finalize 要输出可抓的 NSLog');
  assert.ok(finalize.includes('remux='), '日志要带 remux=done/fallback');
  assert.ok(finalize.includes('elapsed='), '日志要带转封装耗时');
  assert.ok(finalize.includes('missing='), '缺片时要打出缺失分片与目录');
  assert.ok(hls.includes('[HLSDir] remove'), '删除分片目录要留日志（含 id / 原因）');
});

test('旧下载迁移不碰正在下载/合成的任务', () => {
  const migrate = section(downloader, 'private static func migrateOldDownloads', 'private static func fail(id: String, failure: Failure)');
  assert.ok(migrate.includes('HLSDownloader.hasJob'), '迁移前要跳过仍有 HLS job 的记录');
});

test('Release 包也输出离线播放统计（30 秒、切倍速、退出各一条）', () => {
  assert.ok(player.includes('NSLog("[OfflinePlayerStats]'), '统计日志不能只在 Debug 输出');
  const logFn = section(player, 'private func logPlaybackStats', 'private func loadCurrentEpisode');
  assert.ok(!logFn.includes('#if DEBUG'), '日志函数本身不能再被 DEBUG 包住');
  assert.ok(logFn.includes('NSLog("[OfflinePlayerStats]'));
  assert.ok(player.includes('periodic30s') && player.includes('logPlaybackStats(context: "periodic30s")'),
    '每 30 秒一条');
  assert.ok(player.includes('logPlaybackStats(context: "speed")'), '切倍速时一条');
  assert.ok(player.includes('logPlaybackStats(context: "disappear")'), '退出时一条');
});

test('「已使用」等于已下载文件大小之和（原生统计传给网页，不再用 navigator.storage.estimate）', () => {
  assert.ok(bootstrap.includes('window.__zhuijuStorage'), '网页要接收原生统计结果');
  const storage = section(bootstrap, 'function storageText()', 'function ensureDownloadPage()');
  assert.ok(!storage.includes('navigator.storage.estimate'), 'WKWebView 的 estimate 恒为 0，不能用它算已使用');
  assert.ok(storage.includes('applyStorageFooters'), '要用原生回传的已下载字节数');
  assert.ok(bootstrap.includes('nativeStorage') && bootstrap.includes('已使用'), '要用原生回传的已下载字节数');
  assert.ok(web.includes('downloadStorage'), '网页会向原生要下载占用');
  assert.ok(downloader.includes('static func downloadedBytesOnDisk()'), '原生按磁盘上已下载文件求和');
  const bytes = section(downloader, 'static func downloadedBytesOnDisk()', '// MARK:');
  assert.ok(bytes.includes('isRegularFileKey') && bytes.includes('total += Int64(size)'), '求和规则：下载目录里的普通文件大小之和');
});

test('网页点已下载集先问原生走离线；文件缺失/未下载回退在线；进度与在线共用', () => {
  assert.ok(bootstrap.includes("action: 'playEpisode'"), '点集要交给原生判断是否已下载');
  assert.ok(bootstrap.includes('window.__zhuijuPlayOnline'), '原生判定文件缺失时要能回退在线播放');
  assert.ok(bootstrap.includes('kj-progress'), '要读取在线续播进度');
  assert.ok(bootstrap.includes('window.__zhuijuOfflineProgress'), '离线播放进度要写回在线那份');
  assert.ok(web.includes('case playEpisode'), '原生要处理 playEpisode 动作');
  const handler = section(web, 'fileprivate func beginPlayEpisode', 'private static func javaScriptString');
  assert.ok(handler.includes('offlinePlaybackTarget'), '原生先查这部剧这一集有没有已完成且存在的本地文件');
  assert.ok(handler.includes('__zhuijuPlayOnline'), '没有本地文件时回退在线');
  assert.ok(downloader.includes('static func offlinePlaybackTarget(showId:'), '离线播放列表=这部剧所有已下载且存在的集');
  const target = section(downloader, 'static func offlinePlaybackTarget(showId:', 'private static func fail(id: String, failure: Failure)');
  assert.ok(target.includes('status == "done"') || target.includes('"done"'), '只认已完成的集');
  assert.ok(target.includes('fileExists'), '文件必须真的存在');
  assert.ok(player.includes('resumeHint') || player.includes('resumeAt'), '从网页进入也要从上次进度续播');
});
