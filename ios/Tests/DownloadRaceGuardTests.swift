import XCTest
@testable import ZhuijuAI

/// 0.1.21 build33 下载合成竞态回归（REG-041）。
/// 真实剧集 showId 长度 >100 字符，旧 segmentDirectory 只截前 80 字符：
/// 同一部剧所有集共用一个分片目录，两集并发下载/合成互相删文件。
final class DownloadRaceGuardTests: XCTestCase {

    func testLongShowIdsProduceDistinctSegmentDirectories() {
        let show = "av_11r8C6YQBbEwnXSLgPkpXBr8a6knud-m8Zj5bcSXdcpG8mQ-vMYEC-OmE6GG0wYU8_vDj7_XQCQ98mo"
        let first = HLSDownloader.segmentDirectory(id: "dl-\(show)-0-mabc12-xyz123")
        let second = HLSDownloader.segmentDirectory(id: "dl-\(show)-1-mabc12-xyz123")
        XCTAssertNotEqual(first.path, second.path, "同一部长 showId 的不同集不能共用一个分片目录")
    }

    func testFinishingOneEpisodeNeverDeletesAnotherEpisodesSegments() throws {
        let show = "av_11r8C6YQBbEwnXSLgPkpXBr8a6knud-m8Zj5bcSXdcpG8mQ-vMYEC-OmE6GG0wYU8_vDj7_XQCQ98mo"
        let first = HLSDownloader.segmentDirectory(id: "dl-\(show)-0-mabc12-xyz123")
        let second = HLSDownloader.segmentDirectory(id: "dl-\(show)-1-mabc12-xyz123")
        let fm = FileManager.default
        try fm.createDirectory(at: first, withIntermediateDirectories: true)
        try fm.createDirectory(at: second, withIntermediateDirectories: true)
        defer {
            try? fm.removeItem(at: first)
            try? fm.removeItem(at: second)
        }
        try Data([1, 2, 3]).write(to: first.appendingPathComponent("seg-0.part"))
        try Data([4, 5, 6]).write(to: second.appendingPathComponent("seg-0.part"))
        try fm.removeItem(at: first)
        XCTAssertTrue(fm.fileExists(atPath: second.appendingPathComponent("seg-0.part").path),
                      "一集合成完成删自己的目录，不能删到另一集的分片")
    }

    func testFinalizeMissingSegmentsAreDetectedBeforeConcat() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("hls-missing-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        try Data([1]).write(to: directory.appendingPathComponent("seg-0.part"))
        try Data([2]).write(to: directory.appendingPathComponent("seg-2.part"))
        let missing = HLSDownloader.missingSegmentIndices(directory: directory, segmentCount: 3)
        XCTAssertEqual(missing, [1], "finalize 前要能逐片核对并指出缺失分片")
    }

    func testNeedsRefreshMidFinalizeCannotResetOrBumpTheFinalizingJob() {
        XCTAssertTrue(HLSLifecycle.shouldIgnoreBegin(existingPhase: "finalize", finalizing: true),
                      "finalize 中途同一 id 重新入队/needsRefresh 不能重建 job 或换代")
        XCTAssertFalse(HLSLifecycle.shouldIgnoreBegin(existingPhase: "segments", finalizing: false))
        XCTAssertEqual(HLSLifecycle.resumeAction(phase: "finalize", finalizing: true), .none,
                       "正在 finalize 时 resume 必须什么都不做，不能把阶段改回 segments")
        XCTAssertEqual(HLSLifecycle.resumeAction(phase: "finalize", finalizing: false), .finalize,
                       "进程重启后 phase=finalize 且不在进行中才重新合成")
        XCTAssertEqual(HLSLifecycle.resumeAction(phase: "segments", finalizing: false), .pumpSegments)
    }
}
