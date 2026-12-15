import XCTest
import AVFoundation
@testable import ZhuijuAI

/// 0.1.21 build34 回归（REG-042）：build33 新下载的 HLS 文件在离线播放器里黑屏 00:00/00:00，
/// AVFoundation 报 -11829（文件解析失败）。
/// 修复契约：
/// 1. finalize 完的文件必须先被 AVURLAsset 验证（isPlayable=true、duration>0）才允许标 done，
///    remux=done 和 fallback 两条路都要过验证；验证不过就标失败并写原因。
/// 2. remux 的时间线归一化按 DTS（解码顺序）判接缝，不能拿 PTS 回退（B 帧重排）误判成接缝。
/// 3. fallback 保留拼接文件时按源容器用扩展名（TS 用 .ts），不能把裸 TS 伪装成 .mp4。
/// 4. 离线播放器 item 失败时显示「本集文件无法播放」并停在本集，不自动跳下一集。
final class Build34PlaybackTests: XCTestCase {

    // MARK: - 1. finalize 验证闸门（remux=done 与 fallback 两条路）

    func testValidatedRemuxOutputIsMarkedDoneAndValidatedFallbackIsMarkedFallback() {
        XCTAssertEqual(HLSFinalizePolicy.decision(remuxSucceeded: true, validated: true), .done)
        XCTAssertEqual(HLSFinalizePolicy.decision(remuxSucceeded: false, validated: true), .fallback)
    }

    func testUnvalidatedOutputNeverBecomesDoneOrFallback() {
        for remuxSucceeded in [true, false] {
            let decision = HLSFinalizePolicy.decision(remuxSucceeded: remuxSucceeded, validated: false)
            guard case .fail(let reason) = decision else {
                return XCTFail("验证不过的文件绝不能标已下载")
            }
            XCTAssertTrue(reason.contains("无法播放"), "失败原因要写清楚：合成后的文件无法播放")
        }
    }

    func testFallbackKeepsSourceContainerExtension() {
        XCTAssertEqual(HLSFinalizePolicy.fallbackExtension(container: "ts"), "ts",
                       "裸 MPEG-TS 拼接文件不能叫 .mp4，AVFoundation 会按扩展名当 MP4 解析失败")
        XCTAssertEqual(HLSFinalizePolicy.fallbackExtension(container: "mp4"), "mp4")
        XCTAssertEqual(HLSFinalizePolicy.fallbackExtension(container: ""), "mp4")
    }

    func testValidatorRejectsGarbageFileAndAcceptsRealMedia() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("build34-validate-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        let garbage = directory.appendingPathComponent("broken.mp4")
        try Data(repeating: 0x41, count: 4096).write(to: garbage)
        let garbageRejected = expectation(description: "garbage rejected")
        HLSOutputValidator.validate(url: garbage) { ok, duration in
            XCTAssertFalse(ok, "打不开的文件不能被当成可播")
            XCTAssertEqual(duration, 0, accuracy: 0.0001)
            garbageRejected.fulfill()
        }
        wait(for: [garbageRejected], timeout: 15)

        // 造一个最小可播 MP4，验证器必须放行（证明不是永远返回 false）。
        let good = directory.appendingPathComponent("good.mp4")
        try makeTinyVideo(at: good)
        let goodAccepted = expectation(description: "good accepted")
        HLSOutputValidator.validate(url: good) { ok, duration in
            XCTAssertTrue(ok, "AVURLAsset 能加载且 duration>0 的 MP4 必须通过")
            XCTAssertGreaterThan(duration, 0)
            goodAccepted.fulfill()
        }
        wait(for: [goodAccepted], timeout: 15)
    }

    private func makeTinyVideo(at url: URL) throws {
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let settings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: 64,
            AVVideoHeightKey: 64,
        ]
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: input,
            sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: 64,
                kCVPixelBufferHeightKey as String: 64,
            ]
        )
        XCTAssertTrue(writer.canAdd(input))
        writer.add(input)
        XCTAssertTrue(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        guard let pool = adaptor.pixelBufferPool else {
            throw NSError(domain: "Build34", code: 1, userInfo: [NSLocalizedDescriptionKey: "no pixel buffer pool"])
        }
        for frame in 0..<10 {
            while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.005) }
            var buffer: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &buffer)
            guard let pixel = buffer else { continue }
            CVPixelBufferLockBaseAddress(pixel, [])
            if let base = CVPixelBufferGetBaseAddress(pixel) {
                memset(base, 0x20, CVPixelBufferGetDataSize(pixel))
            }
            CVPixelBufferUnlockBaseAddress(pixel, [])
            adaptor.append(pixel, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 10))
        }
        input.markAsFinished()
        let done = DispatchSemaphore(value: 0)
        writer.finishWriting { done.signal() }
        done.wait()
        XCTAssertEqual(writer.status, .completed, "测试夹具 MP4 写入失败: \(String(describing: writer.error))")
    }

    // MARK: - 2. 时间线归一化按 DTS，不被 B 帧 PTS 回退误判

    func testBFramePTSReorderIsNotTreatedAsASeamBecauseDTSIsMonotonic() {
        var normalizer = RemuxTimestampNormalizer(globalOrigin: 0.0)
        // 解码顺序：I 帧 PTS 0.00 / DTS -0.20，P 帧 PTS 0.40 / DTS 0.00，B 帧 PTS 0.08 / DTS 0.04。
        // PTS 从 0.40 回到 0.08 是 B 帧重排，不是接缝；按旧 PTS 判定会把它推到 0.44 并污染整条时间线。
        _ = normalizer.adjust(pts: 0.00, dts: 0.00, duration: 0.04)
        let p = normalizer.adjust(pts: 0.40, dts: 0.04, duration: 0.04)
        XCTAssertEqual(p.pts, 0.40, accuracy: 0.001)
        XCTAssertEqual(p.dts, 0.04, accuracy: 0.001)
        let b = normalizer.adjust(pts: 0.08, dts: 0.08, duration: 0.04)
        XCTAssertEqual(b.dts, 0.08, accuracy: 0.001, "DTS 单调递增，B 帧重排不能触发接缝校正")
        XCTAssertEqual(b.pts, 0.08, accuracy: 0.001, "PTS 应保留 B 帧真实的呈现时刻")
    }

    func testRealBackwardSeamStillCollapsesUsingDTS() {
        var normalizer = RemuxTimestampNormalizer(globalOrigin: 0.0)
        _ = normalizer.adjust(pts: 0.00, dts: 0.00, duration: 0.04)
        _ = normalizer.adjust(pts: 0.04, dts: 0.04, duration: 0.04)
        _ = normalizer.adjust(pts: 0.08, dts: 0.08, duration: 0.04)
        // 接缝：DTS 回跳到 10.0（真实回退），必须接到上一片结束处。
        let seam = normalizer.adjust(pts: 10.00, dts: 10.00, duration: 0.04)
        XCTAssertEqual(seam.dts, 0.12, accuracy: 0.001, "真实回跳要接到上一片结束处")
        XCTAssertEqual(seam.pts, 0.12, accuracy: 0.001)
    }

    // MARK: - 3. 离线播放器失败不跳集

    func testOfflinePlayerFailureStaysOnCurrentEpisodeAndShowsMessage() {
        XCTAssertFalse(OfflinePlaybackFailurePolicy.shouldAdvance, "加载失败不能被当成播完去跳下一集")
        XCTAssertEqual(OfflinePlaybackFailurePolicy.message(fromDetailPage: false), "本集文件无法播放")
        let fromDetail = OfflinePlaybackFailurePolicy.message(fromDetailPage: true)
        XCTAssertTrue(fromDetail.contains("本集文件无法播放"), "要明确显示本集文件无法播放")
        XCTAssertTrue(fromDetail.contains("在线"), "从详情页进来时可提示改在线播")
    }
}
