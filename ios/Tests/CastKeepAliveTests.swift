import AVKit
import XCTest
@testable import ZhuijuAI

/// REG-046 红测（build38 离线 DLNA 投屏保活）：Ken 真机 build37 投 Macast 时
/// 锁屏后播到一半断流。根因是进后台只靠约 30 秒的 beginBackgroundTask，
/// 本地播放器仍挂在 playerLayer 上会被系统暂停，App 一挂起本地文件服务就停。
/// 修复要求：投屏期间禁自动锁屏、静音音频保活、播放器与图层断开、
/// 离开播放器页不掐投屏、电视端停止时收尾。
final class CastKeepAliveTests: XCTestCase {

    // MARK: - 电视端状态解析（电视停播收尾用）

    func testTransportStateParsesCurrentTransportState() {
        let xml = "<CurrentTransportState>STOPPED</CurrentTransportState>"
        XCTAssertEqual(DLNAProtocol.transportState(xml), "STOPPED")
        XCTAssertEqual(DLNAProtocol.transportState("<CurrentTransportState>PLAYING</CurrentTransportState>"), "PLAYING")
        XCTAssertEqual(DLNAProtocol.transportState("<u:CurrentTransportState xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\">PAUSED_PLAYBACK</u:CurrentTransportState>"), "PAUSED_PLAYBACK")
        XCTAssertNil(DLNAProtocol.transportState("<something>else</something>"))
    }

    func testRemoteStopMonitoringDefaultsOffSoOnlineCastIsUnaffected() {
        // 审核返工（REG-046）：电视端停播检测是离线保活收尾专用，在线投屏共用同一控制器，
        // 默认必须关、绝不能因连轮 STOPPED 自我 stop()。
        XCTAssertFalse(DLNACastController().monitorsRemoteStop)
    }

    // MARK: - 静音保活音频文件

    func testSilentLoopFileIsARealWAVFile() throws {
        let url = CastKeepAliveAudio.silentLoopFileURL()
        let data = try Data(contentsOf: url)
        XCTAssertGreaterThan(data.count, 8000, "1 秒 8kHz 16bit 单声道静音 WAV 应有实际字节，不是空文件")
        XCTAssertEqual(String(data: data.subdata(in: 0..<4), encoding: .ascii), "RIFF")
        XCTAssertEqual(String(data: data.subdata(in: 8..<12), encoding: .ascii), "WAVE")
    }

    // MARK: - 服务器计数（真机日志证明后台仍响应 Range）

    func testCastHTTPServerCountsServedRangesAfterLongPause() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("cast-keepalive-\(UUID().uuidString).mp4")
        try Data(repeating: 0xAB, count: 1000).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }

        let server = try CastHTTPServer(fileURL: file)
        let first = server.response(path: server.path, range: "bytes=10-19")
        XCTAssertEqual(first.statusCode, 206)
        XCTAssertEqual(first.body.count, 10)
        XCTAssertEqual(server.servedRequestCount, 1)

        // 电视暂停几分钟后拖进度 = 一次新的 Range 请求，服务器不该因为空闲断开
        let afterPause = server.response(path: server.path, range: "bytes=500-599")
        XCTAssertEqual(afterPause.statusCode, 206)
        XCTAssertEqual(afterPause.body.count, 100)
        XCTAssertEqual(server.servedRequestCount, 2)

        let wrong = server.response(path: "/cast/nope", range: nil)
        XCTAssertEqual(wrong.statusCode, 403)
        XCTAssertEqual(server.servedRequestCount, 2, "未授权路径不计入已服务请求")
    }

    // MARK: - 保活开关（禁锁屏 + 与图层断开 + 停止恢复）

    func testCastKeepAliveDisablesIdleTimerDetachesPlayerLayerAndRestoresOnStop() throws {
        let player = try makePlayer()
        defer { player.endCastKeepAlive() }
        player.loadViewIfNeeded()
        XCTAssertFalse(player.castKeepAliveActive)
        XCTAssertFalse(player.isPlayerLayerDetachedForCast)

        player.beginCastKeepAlive()
        XCTAssertTrue(player.castKeepAliveActive, "投屏期间保活必须开着")
        XCTAssertTrue(UIApplication.shared.isIdleTimerDisabled, "投屏期间必须禁自动锁屏")
        XCTAssertTrue(player.isPlayerLayerDetachedForCast, "保活时本地播放器必须与 playerLayer 断开，免得进后台被图层暂停")

        player.endCastKeepAlive()
        XCTAssertFalse(player.castKeepAliveActive)
        XCTAssertFalse(UIApplication.shared.isIdleTimerDisabled, "停止投屏后必须恢复自动锁屏（验收项）")
        XCTAssertFalse(player.isPlayerLayerDetachedForCast, "停止保活后播放器应重新挂回图层")
    }

    func testViewDidDisappearKeepsCastKeepAliveRunning() throws {
        let player = try makePlayer()
        defer { player.endCastKeepAlive() }
        player.loadViewIfNeeded()
        player.beginCastKeepAlive()

        player.viewDidDisappear(false)

        XCTAssertTrue(player.castKeepAliveActive, "离开播放器页不能掐掉投屏保活；只有用户点停或电视端停才收尾")
        XCTAssertTrue(UIApplication.shared.isIdleTimerDisabled)
    }

    // MARK: - 工具

    private func makePlayer() throws -> OfflinePlayerViewController {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("cast-keepalive-player-\(UUID().uuidString).mp4")
        try Data("not-a-real-mp4-but-a-local-file".utf8).write(to: file)
        let episode = OfflineEpisode(showId: "show-1", epKey: "1", epLabel: "第1集", fileURL: file)
        return OfflinePlayerViewController(playlist: OfflinePlaylist(showTitle: "测试剧", episodes: [episode]), startIndex: 0)
    }
}
