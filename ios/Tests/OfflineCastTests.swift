import AVKit
import XCTest
@testable import ZhuijuAI

/// REG-042 红测（build37 离线投屏）：单播 M-SEARCH 发现必须不依赖组播权限，
/// 离线播放器必须有投屏按钮、设备列表必须边搜边显示、手动 IP 在底部备用。
final class OfflineCastTests: XCTestCase {

    // MARK: - 单播搜索包

    func testUnicastSearchPacketIsAddressedToTheDestinationHost() {
        let packet = DLNAProtocol.unicastSearchRequest(searchTarget: DLNAProtocol.mediaRenderer, destinationHost: "192.168.1.20")
        XCTAssertTrue(packet.hasPrefix("M-SEARCH * HTTP/1.1\r\n"))
        XCTAssertTrue(packet.contains("HOST: 192.168.1.20:1900\r\n"), "单播包的 HOST 应是目的地址，不是组播地址")
        XCTAssertTrue(packet.contains("ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n"))
        XCTAssertTrue(packet.contains("MAN: \"ssdp:discover\""))
        let packetAll = DLNAProtocol.unicastSearchRequest(searchTarget: "ssdp:all", destinationHost: "192.168.1.20")
        XCTAssertTrue(packetAll.contains("ST: ssdp:all\r\n"))
    }

    // MARK: - 子网枚举

    func testSubnetAddressesSlash24ExcludesNetworkBroadcastAndSelf() {
        let addresses = DLNAProtocol.subnetAddresses(localIP: "192.168.1.37", netmask: "255.255.255.0")
        XCTAssertEqual(addresses.count, 253)
        XCTAssertTrue(addresses.contains("192.168.1.1"))
        XCTAssertTrue(addresses.contains("192.168.1.254"))
        XCTAssertFalse(addresses.contains("192.168.1.0"))
        XCTAssertFalse(addresses.contains("192.168.1.255"))
        XCTAssertFalse(addresses.contains("192.168.1.37"))
        XCTAssertEqual(addresses.first, "192.168.1.1")
    }

    func testSubnetAddressesSlash30AndInvalidInputs() {
        // /30：网络 .4、广播 .7、可用 .5（本机）与 .6
        XCTAssertEqual(DLNAProtocol.subnetAddresses(localIP: "10.0.0.5", netmask: "255.255.255.252"), ["10.0.0.6"])
        // 掩码不连续、IP 非法都返回空，不能瞎扫全网段
        XCTAssertTrue(DLNAProtocol.subnetAddresses(localIP: "192.168.1.37", netmask: "255.0.255.0").isEmpty)
        XCTAssertTrue(DLNAProtocol.subnetAddresses(localIP: "999.1.1.1", netmask: "255.255.255.0").isEmpty)
        XCTAssertTrue(DLNAProtocol.subnetAddresses(localIP: "192.168.1.37", netmask: "255.255.255").isEmpty)
    }

    func testSubnetAddressesWideMaskIsCappedToTheLocalSlash24() {
        // /16 有六万多地址不能逐个扫；收窄到本机所在 /24（任务要求 3 秒内出结果、并发约 32 的量级）
        let addresses = DLNAProtocol.subnetAddresses(localIP: "192.168.5.37", netmask: "255.255.0.0")
        XCTAssertEqual(addresses.count, 253)
        XCTAssertTrue(addresses.allSatisfy { $0.hasPrefix("192.168.5.") })
    }

    // MARK: - 设备列表（边搜边显示、手动 IP 在底部、AirPlay 系统按钮）

    func testOfflineCastSheetShowsDevicesIncrementallyAndKeepsManualIPAtBottom() throws {
        let sheet = OfflineCastSheetViewController()
        sheet.loadViewIfNeeded()

        // 系统 AirPlay 按钮在列表里
        XCTAssertNotNil(findView(in: sheet.view, where: { $0 is AVRoutePickerView }), "列表里必须放 AVRoutePickerView")
        // 手动 IP 字段存在且在底部容器里（不是搜不到才出现的入口）
        let field = findView(in: sheet.view, where: { $0.accessibilityIdentifier == "offlineCastManualIPField" }) as? UITextField
        XCTAssertNotNil(field, "手动 IP 输入框必须常驻底部")
        let connect = findView(in: sheet.view, where: { $0.accessibilityIdentifier == "offlineCastManualConnect" })
        XCTAssertNotNil(connect, "手动 IP 连接按钮必须常驻底部")

        func device(_ host: String, _ name: String) throws -> DLNADevice {
            try XCTUnwrap(DLNAProtocol.manualDevice(host: host, port: 12211, name: name))
        }
        sheet.addDevice(try device("192.168.1.20", "Macast"))
        sheet.addDevice(try device("192.168.1.20", "Macast")) // 同一 LOCATION 不重复
        sheet.addDevice(try device("192.168.1.30", "客厅电视"))
        XCTAssertEqual(sheet.deviceCount, 2)
        XCTAssertEqual(sheet.statusText, "找到 2 台设备，点选即可投屏")

        // 搜索结束仍为空：中文提示必须指向本地网络设置，不静默
        let empty = OfflineCastSheetViewController()
        empty.loadViewIfNeeded()
        empty.finishSearch(hint: nil)
        XCTAssertTrue(empty.statusText.contains("本地网络"), "空结果提示应提到本地网络设置，实际：\(empty.statusText)")
    }

    // MARK: - 离线播放器投屏按钮

    func testOfflinePlayerHasCastButtonVisibleInControls() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("offline-cast-\(UUID().uuidString).mp4")
        try Data("not-a-real-mp4-but-a-local-file".utf8).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let episode = OfflineEpisode(showId: "show-1", epKey: "1", epLabel: "第1集", fileURL: file)
        let player = OfflinePlayerViewController(playlist: OfflinePlaylist(showTitle: "测试剧", episodes: [episode]), startIndex: 0)
        player.loadViewIfNeeded()
        let button = findView(in: player.view, where: { $0.accessibilityIdentifier == "offlineCastButton" }) as? UIButton
        XCTAssertNotNil(button, "离线播放器控制层必须有投屏按钮")
        XCTAssertFalse(button?.isHidden ?? true)
        XCTAssertNotNil(button?.superview?.superview, "按钮应在顶栏容器里，竖屏/全屏同一套控件")
    }

    // MARK: - 工具

    private func findView(in root: UIView, where predicate: (UIView) -> Bool) -> UIView? {
        if predicate(root) { return root }
        for sub in root.subviews {
            if let hit = findView(in: sub, where: predicate) { return hit }
        }
        return nil
    }
}
