import XCTest
import AVFoundation
@testable import ZhuijuAI

/// REG-043 诊断（临时）：实测哪种输入形态能被 AVURLAsset/AVAssetReader 读入。
/// 证据背景：裸 .ts 文件 loadValues 报 -11828「无法打开」（underlying -12847）。
final class Build35DiagTests: XCTestCase {

    private func bundleFile(_ name: String, _ ext: String) throws -> URL {
        guard let url = Bundle(for: Self.self).url(forResource: name, withExtension: ext) else {
            throw NSError(domain: "Diag", code: 1, userInfo: [NSLocalizedDescriptionKey: "缺 fixture \(name).\(ext)"])
        }
        return url
    }

    private func probe(_ label: String, _ url: URL) {
        let asset = AVURLAsset(url: url)
        let semaphore = DispatchSemaphore(value: 0)
        var loadError: NSError?
        asset.loadValuesAsynchronously(forKeys: ["tracks", "playable", "duration"]) {
            _ = asset.statusOfValue(forKey: "tracks", error: &loadError)
            semaphore.signal()
        }
        let waited = semaphore.wait(timeout: .now() + 20) == .success
        let tracks = waited ? asset.tracks(withMediaType: .video).count + asset.tracks(withMediaType: .audio).count : -1
        print("DIAG variant=\(label) waited=\(waited) tracks=\(tracks) playable=\(asset.isPlayable) duration=\(asset.duration.seconds) error=\(HLSRemuxer.describeError(loadError))")
    }

    func testDiagInputVariants() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("build35-diag-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        let fixture = try bundleFile("yunchuling2160", "ts")

        // 1) 原名 .ts
        let asTS = directory.appendingPathComponent("input.ts")
        try FileManager.default.copyItem(at: fixture, to: asTS)
        probe("ts-ext", asTS)

        // 2) 改名 .mp4
        let asMP4 = directory.appendingPathComponent("input.mp4")
        try FileManager.default.copyItem(at: fixture, to: asMP4)
        probe("mp4-ext", asMP4)

        // 3) 改名 .concat-part（finalize 现行临时拼接文件名）
        let asPart = directory.appendingPathComponent("input.mp4.concat-part")
        try FileManager.default.copyItem(at: fixture, to: asPart)
        probe("concat-part-ext", asPart)

        // 4) 本地 m3u8 播放列表引用两个分片文件
        let seg0 = directory.appendingPathComponent("seg0.ts")
        let seg1 = directory.appendingPathComponent("seg1.ts")
        try FileManager.default.copyItem(at: try bundleFile("yunchuling2160-seg0", "ts"), to: seg0)
        try FileManager.default.copyItem(at: try bundleFile("yunchuling2160-seg1", "ts"), to: seg1)
        let playlist = """
        #EXTM3U
        #EXT-X-VERSION:3
        #EXT-X-TARGETDURATION:8
        #EXT-X-MEDIA-SEQUENCE:0
        #EXT-X-PLAYLIST-TYPE:VOD
        #EXTINF:7.680000,
        seg0.ts
        #EXTINF:5.000000,
        seg1.ts
        #EXT-X-ENDLIST
        """
        let playlistURL = directory.appendingPathComponent("index.m3u8")
        try playlist.write(to: playlistURL, atomically: true, encoding: .utf8)
        probe("local-hls-playlist", playlistURL)


        // 6) 本地 m3u8（绝对 file:// 分片地址）+ 多键状态分别打印 + 轮询 tracks
        let playlistAbs = """
        #EXTM3U
        #EXT-X-VERSION:3
        #EXT-X-TARGETDURATION:8
        #EXT-X-MEDIA-SEQUENCE:0
        #EXT-X-PLAYLIST-TYPE:VOD
        #EXTINF:7.680000,
        \(seg0.absoluteString)
        #EXTINF:5.000000,
        \(seg1.absoluteString)
        #EXT-X-ENDLIST
        """
        let playlistAbsURL = directory.appendingPathComponent("index-abs.m3u8")
        try playlistAbs.write(to: playlistAbsURL, atomically: true, encoding: .utf8)
        probe("local-hls-abs", playlistAbsURL)

        let assetAbs = AVURLAsset(url: playlistAbsURL)
        var errTracks: NSError?
        var errDuration: NSError?
        let sem2 = DispatchSemaphore(value: 0)
        assetAbs.loadValuesAsynchronously(forKeys: ["tracks", "duration", "playable"]) {
            _ = assetAbs.statusOfValue(forKey: "tracks", error: &errTracks)
            _ = assetAbs.statusOfValue(forKey: "duration", error: &errDuration)
            sem2.signal()
        }
        _ = sem2.wait(timeout: .now() + 20)
        print("DIAG variant=hls-abs-detail tracksErr=\(HLSRemuxer.describeError(errTracks)) durationErr=\(HLSRemuxer.describeError(errDuration)) duration=\(assetAbs.duration.seconds) tracksNow=\(assetAbs.tracks.count)")
        for attempt in 0..<10 {
            let n = assetAbs.tracks(withMediaType: .video).count + assetAbs.tracks(withMediaType: .audio).count
            print("DIAG variant=hls-abs-poll attempt=\(attempt) tracks=\(n) duration=\(assetAbs.duration.seconds)")
            if n > 0 { break }
            Thread.sleep(forTimeInterval: 0.5)
        }
        if let reader = try? AVAssetReader(asset: assetAbs) {
            print("DIAG variant=hls-reader created tracks=\(assetAbs.tracks.count)")
            _ = reader
        } else {
            print("DIAG variant=hls-reader created=false")
        }

        // 5) AVAssetReader 直接读 .ts（不经 loadValues 的 tracks 查询）
        if let reader = try? AVAssetReader(asset: AVURLAsset(url: asTS)) {
            print("DIAG variant=reader-ts canRead=true")
            _ = reader
        } else {
            print("DIAG variant=reader-ts canRead=false")
        }
    }
}
