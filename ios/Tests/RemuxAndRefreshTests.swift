import XCTest
@testable import ZhuijuAI

/// 0.1.21 build32 两条修复的纯逻辑回归：
/// 1. 离线转封装的时间戳连续化与准入判定（REG-040）；
/// 2. 下载链接过期换链的判定（REG-039）。不碰网络、不碰真机播放。
final class RemuxAndRefreshTests: XCTestCase {

    // MARK: - 时间戳连续化

    func testNormalTimestampsPassThroughWithFirstSampleAsOrigin() {
        var normalizer = RemuxTimestampNormalizer()
        XCTAssertEqual(normalizer.adjust(pts: 1260.0, duration: 0.04).start, 0, accuracy: 0.0001)
        XCTAssertEqual(normalizer.adjust(pts: 1260.04, duration: 0.04).start, 0.04, accuracy: 0.0001)
        XCTAssertEqual(normalizer.adjust(pts: 1260.08, duration: 0.04).start, 0.08, accuracy: 0.0001)
    }

    func testABackwardJumpAtASegmentSeamIsRebasedToAContinuousTimeline() {
        var normalizer = RemuxTimestampNormalizer()
        _ = normalizer.adjust(pts: 100.0, duration: 1.0)
        _ = normalizer.adjust(pts: 101.0, duration: 1.0)
        _ = normalizer.adjust(pts: 102.0, duration: 1.0)
        // 下一片 PTS 回跳（EXT-X-DISCONTINUITY / 接缝对不齐）：必须接在上一片结束处，不许往回跳。
        let seam = normalizer.adjust(pts: 90.0, duration: 1.0)
        XCTAssertEqual(seam.start, 3.0, accuracy: 0.0001)
        let next = normalizer.adjust(pts: 91.0, duration: 1.0)
        XCTAssertEqual(next.start, 4.0, accuracy: 0.0001)
    }

    func testALargeForwardJumpAtASegmentSeamDoesNotLeaveAHoleInTheTimeline() {
        var normalizer = RemuxTimestampNormalizer()
        _ = normalizer.adjust(pts: 0.0, duration: 2.0)
        let seam = normalizer.adjust(pts: 500.0, duration: 2.0)
        XCTAssertEqual(seam.start, 2.0, accuracy: 0.0001)
    }

    func testInterleavedAudioAndVideoKeepTheirRelativeTiming() {
        var normalizer = RemuxTimestampNormalizer()
        _ = normalizer.adjust(pts: 10.00, duration: 0.04)   // 视频
        let audio = normalizer.adjust(pts: 10.02, duration: 0.02)
        XCTAssertEqual(audio.start, 0.02, accuracy: 0.0001, "音视频小间隔不能被当成接缝跳掉")
        let video = normalizer.adjust(pts: 10.04, duration: 0.04)
        XCTAssertEqual(video.start, 0.04, accuracy: 0.0001)
    }

    // 审核复现（REG-040 返工）：音轨比视频晚 3 秒开始时，共用一个归一化器会把
    // 音轨首样当成「接缝前跳」压到视频的 lastEnd 上，音画起始偏移就没了。
    // 修法：每轨一个归一化器、共用全局原点；原点由各轨最小呈现时间统一算出。
    func testALateAudioTrackKeepsItsStartOffsetFromVideo() {
        XCTAssertEqual(RemuxTimestampNormalizer.unifiedOrigin([103.0, 100.0, 101.0]) ?? -1, 100.0, accuracy: 0.0001)
        var video = RemuxTimestampNormalizer(globalOrigin: 100.0)
        var audio = RemuxTimestampNormalizer(globalOrigin: 100.0)
        XCTAssertEqual(video.adjust(pts: 100.0, duration: 0.04).start, 0, accuracy: 0.0001)
        XCTAssertEqual(audio.adjust(pts: 103.0, duration: 0.02).start, 3.0, accuracy: 0.0001, "音轨晚开始 3 秒是真实偏移，不许被本轨之外的轨道压掉")
        XCTAssertEqual(audio.adjust(pts: 103.02, duration: 0.02).start, 3.02, accuracy: 0.0001)
        XCTAssertEqual(video.adjust(pts: 100.04, duration: 0.04).start, 0.04, accuracy: 0.0001)
    }

    // 接缝处两轨跳变幅度不同（视频回跳、音频前跳）：各自在本轨时间线上收敛，
    // 不能拿另一轨的 lastEnd 来校正本轨，否则接缝后音画同步被改掉。
    func testSeamJumpsAreCorrectedPerTrackNotAcrossTracks() {
        var video = RemuxTimestampNormalizer(globalOrigin: 0.0)
        var audio = RemuxTimestampNormalizer(globalOrigin: 0.0)
        _ = video.adjust(pts: 0.0, duration: 1.0)
        _ = video.adjust(pts: 1.0, duration: 1.0)          // 视频本轨时间线到 2.0
        _ = audio.adjust(pts: 0.02, duration: 1.0)
        _ = audio.adjust(pts: 1.02, duration: 1.0)         // 音频本轨时间线到 2.02（起始偏移 0.02 保留）
        XCTAssertEqual(video.adjust(pts: 0.5, duration: 1.0).start, 2.0, accuracy: 0.0001, "视频接缝回跳只接到视频上一片结束处")
        XCTAssertEqual(audio.adjust(pts: 50.0, duration: 1.0).start, 2.02, accuracy: 0.0001, "音频接缝前跳只接到音频上一片结束处，不许接到视频的 2.0")
        XCTAssertEqual(audio.adjust(pts: 51.0, duration: 1.0).start, 3.02, accuracy: 0.0001)
        XCTAssertEqual(video.adjust(pts: 1.5, duration: 1.0).start, 3.0, accuracy: 0.0001)
    }

    // MARK: - 转封装准入

    func testContainerClassificationDistinguishesTsFragmentedAndStandardMp4() {
        let ts = RemuxPolicy.classify(prefix: [0x47, 0x40, 0x00, 0x10, 0x00, 0x00, 0x47], hasFragmentedBox: false)
        XCTAssertEqual(ts, .mpegTS)
        var ftyp = [UInt8](repeating: 0, count: 16)
        ftyp[4] = 0x66; ftyp[5] = 0x74; ftyp[6] = 0x79; ftyp[7] = 0x70 // "ftyp"
        XCTAssertEqual(RemuxPolicy.classify(prefix: ftyp, hasFragmentedBox: true), .fragmentedMP4)
        XCTAssertEqual(RemuxPolicy.classify(prefix: ftyp, hasFragmentedBox: false), .standardMP4)
        XCTAssertEqual(RemuxPolicy.classify(prefix: [0x00, 0x01], hasFragmentedBox: false), .unknown)
    }

    func testRemuxIsSkippedWhenFreeSpaceCannotHoldAnotherCopy() {
        XCTAssertFalse(RemuxPolicy.shouldRemux(fileSize: 700_000_000, freeBytes: 100_000_000))
        XCTAssertTrue(RemuxPolicy.shouldRemux(fileSize: 700_000_000, freeBytes: 700_000_000 + 64_000_000))
        XCTAssertFalse(RemuxPolicy.shouldRemux(fileSize: 0, freeBytes: 9_000_000_000))
    }

    func testMigrationSkipsThePlayingEpisodeAndAlreadyRemuxedOnes() {
        func record(id: String, path: String, remux: String?) -> MediaDownloader.Record {
            var meta = ["kind": "hls"]
            if let remux = remux { meta["remux"] = remux }
            var item = MediaDownloader.Record(
                id: id, url: "https://media.example/x.m3u8", name: path, title: "测试剧", ep: "第1集",
                meta: meta, received: 10, total: 10, status: "done", path: path, size: 10,
                reason: "", delivered: true, taskIdentifier: 0, updatedAt: 1)
            item.showId = "show-1"
            item.epKey = "0"
            return item
        }
        let records = [
            record(id: "a", path: "Downloads/测试剧 第1集.ts", remux: nil),
            record(id: "b", path: "Downloads/测试剧 第2集.ts", remux: "done"),
            record(id: "c", path: "Downloads/测试剧 第3集.mp4", remux: "fallback"),
        ]
        let candidate = MediaDownloader.nextRemuxCandidate(records: records, playingPath: "Downloads/测试剧 第1集.ts")
        XCTAssertEqual(candidate?.id, "c", "正在播的跳过、已标记完成的跳过；失败留过拼接文件的可以再试")
    }

    // MARK: - 过期换链判定

    func testStaleLinksNeedAResolveButFreshOnesDoNot() {
        XCTAssertEqual(MediaDownloader.launchRefreshDecision(resolvedAt: 1000, now: 1000 + 601, refreshAttempted: false), .needsRefresh)
        XCTAssertEqual(MediaDownloader.launchRefreshDecision(resolvedAt: 1000, now: 1000 + 599, refreshAttempted: false), .proceed)
        XCTAssertEqual(MediaDownloader.launchRefreshDecision(resolvedAt: nil, now: 99999, refreshAttempted: false), .proceed, "没有解析时刻的旧记录按原样下，不猜")
        XCTAssertEqual(MediaDownloader.launchRefreshDecision(resolvedAt: 1000, now: 99999, refreshAttempted: true), .proceed, "已经换过一次链的只许按原样下（或直接失败），不许循环")
    }

    func testOnlyDefiniteExpiryStatusesTriggerARefresh() {
        for code in [401, 403, 404, 410] {
            XCTAssertTrue(MediaDownloader.httpStatusNeedsRefresh(code), "\(code) 应触发换链")
        }
        for code in [402, 429, 500, 502, 503, 200] {
            XCTAssertFalse(MediaDownloader.httpStatusNeedsRefresh(code), "\(code) 不许借换链循环（402/429/5xx 已在解析层退避）")
        }
    }

    func testHlsFailureReasonsKeepTheirHttpStatus() {
        if case .http(403) = MediaDownloader.failure(fromHlsReason: "清单服务器返回 403") {} else {
            XCTFail("清单 403 必须带状态码透传，否则网页换链无从触发")
        }
        if case .http(404) = MediaDownloader.failure(fromHlsReason: "分片下载失败（分片服务器返回 404），已重试 3 次") {} else {
            XCTFail("分片 404 必须带状态码透传")
        }
        if case .network = MediaDownloader.failure(fromHlsReason: "合成这一集失败：disk full") {} else {
            XCTFail("非 HTTP 原因保持 network")
        }
    }

    func testBuildIs0122Build36() {
        let projectYml = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("project.yml")
        let text = (try? String(contentsOf: projectYml, encoding: .utf8)) ?? ""
        func value(_ key: String) -> String? {
            for line in text.split(separator: "\n") where line.contains(key + ":") {
                let parts = line.split(separator: "\"")
                if parts.count >= 2 { return String(parts[1]) }
            }
            return nil
        }
        let info = Bundle.main.infoDictionary
        XCTAssertEqual(info?["CFBundleShortVersionString"] as? String, value("MARKETING_VERSION"))
        XCTAssertEqual(info?["CFBundleVersion"] as? String, value("CURRENT_PROJECT_VERSION"))
    }
}
