import XCTest
import AVFoundation
@testable import ZhuijuAI

/// 0.1.21 build35 回归（REG-043）：云初令第5集 2160P（4K海外-官方C）真机下满分片，
/// finalize 时 remux 仍失败，退回的 .ts 备用文件过不了 AVURLAsset 验证，
/// 整集标「合成后的文件无法播放」，4K HLS 一集都下不了。
///
/// 证据（2026-12-15 本机 ffprobe）：该线路分片是裸 MPEG-TS（每片用
/// EXT-X-BYTERANGE 从 .png 伪装文件里切 68 字节头之后的数据），视频 HEVC Main
/// 3840x1608、25fps、has_b_frames=5，音频 AAC-LC；无加密、无 DISCONTINUITY；
/// 分片间 DTS 连续无回退。ffmpeg `-c copy` 能转出 MP4——问题在 iOS
/// AVAssetReader/AVAssetWriter passthrough 这条路上，必须用真分片在本机复现并打印
/// writer 的完整 NSError（含 underlying error）与第一个失败样本。
final class Build35RemuxTests: XCTestCase {

    /// fixture：云初令第5集 2160P 前 2 个分片按 BYTERANGE 切好后拼接（1,450,044 字节，
    /// 清单时长 7.68+5.00=12.68s）。来源与 ffprobe 结论见 REG-043。
    private let fixtureDuration = 12.68

    private func fixtureURL() throws -> URL {
        guard let url = Bundle(for: Self.self).url(forResource: "yunchuling2160", withExtension: "ts") else {
            throw NSError(domain: "Build35", code: 1, userInfo: [NSLocalizedDescriptionKey: "缺 fixture yunchuling2160.ts（检查 Tests target 资源）"])
        }
        return url
    }

    func testReal2160FixtureRemuxesToPlayableMP4() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("build35-remux-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        let input = directory.appendingPathComponent("yun-chuling-ep5-2160.ts")
        try FileManager.default.copyItem(at: try fixtureURL(), to: input)
        let output = directory.appendingPathComponent("yun-chuling-ep5-2160.mp4")

        let remuxDone = expectation(description: "remux finished")
        var remuxOK = false
        HLSRemuxer.remux(input: input, output: output) { ok in
            remuxOK = ok
            remuxDone.fulfill()
        }
        wait(for: [remuxDone], timeout: 120)
        XCTAssertTrue(remuxOK, "真实 2160P HEVC TS 分片经 HLSRemuxer 必须转封装成功（失败原因见 [HLSRemuxer] 日志里的完整 writer error）")
        XCTAssertTrue(FileManager.default.fileExists(atPath: output.path), "转封装产物必须落盘")

        let validated = expectation(description: "output validated")
        HLSOutputValidator.validate(url: output) { ok, duration in
            XCTAssertTrue(ok, "转封装产物必须被 AVURLAsset 加载：isPlayable=true")
            XCTAssertEqual(duration, self.fixtureDuration, accuracy: 1.0, "产物时长应与分片总时长误差 <1s")
            validated.fulfill()
        }
        wait(for: [validated], timeout: 30)

        let asset = AVURLAsset(url: output)
        XCTAssertFalse(asset.tracks(withMediaType: .video).isEmpty, "产物必须有视频轨")
        XCTAssertFalse(asset.tracks(withMediaType: .audio).isEmpty, "产物必须有音频轨")
        if let video = asset.tracks(withMediaType: .video).first {
            XCTAssertEqual(video.formatDescriptions.count > 0, true, "视频轨必须有 format description")
        }
    }
}
