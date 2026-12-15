import XCTest
@testable import ZhuijuAI

/// build36 红测：先钉住 Mine/Cast 的跨层契约，再实现网页注入和原生协议层。
final class MineCastTests: XCTestCase {
    func testDlnaSsdpResponseAndDescriptionParsing() throws {
        let response = """
        HTTP/1.1 200 OK\r
        ST: urn:schemas-upnp-org:device:MediaRenderer:1\r
        USN: uuid:renderer-1::urn:schemas-upnp-org:device:MediaRenderer:1\r
        LOCATION: http://192.168.1.20:49152/desc.xml\r
        \r
        """
        guard let ssdp = DLNAProtocol.parseSSDP(response, address: "192.168.1.20") else {
            XCTFail("SSDP response should parse")
            return
        }
        XCTAssertEqual(ssdp.location.absoluteString, "http://192.168.1.20:49152/desc.xml")
        let description = """
        <root><device><friendlyName>客厅电视</friendlyName><manufacturer>Macast</manufacturer>
        <serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/control/av</controlURL></service>
        <service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/upnp/control/rc</controlURL></service></serviceList>
        </device></root>
        """
        guard let device = DLNAProtocol.parseDescription(description, location: ssdp.location) else {
            XCTFail("device description should parse")
            return
        }
        XCTAssertEqual(device.name, "客厅电视")
        XCTAssertEqual(device.avTransportURL.absoluteString, "http://192.168.1.20:49152/upnp/control/av")
        XCTAssertEqual(device.renderingControlURL?.absoluteString, "http://192.168.1.20:49152/upnp/control/rc")
    }

    func testDlnaSoapEscapesUriAndBuildsTransportActions() {
        let metadata = DLNAProtocol.videoMetadata(title: "第1集 <测试>", mime: "video/mp4", uri: "http://phone/cast?a=1&b=2")
        let body = DLNAProtocol.setAVTransportURI(uri: "http://phone/cast?a=1&b=2", metadata: metadata)
        XCTAssertTrue(body.contains("第1集 &lt;测试&gt;"))
        XCTAssertTrue(body.contains("http://phone/cast?a=1&amp;b=2"))
        XCTAssertTrue(DLNAProtocol.play().contains("<Speed>1</Speed>"))
        XCTAssertTrue(DLNAProtocol.seek(milliseconds: 61_000).contains("00:01:01"))
        XCTAssertTrue(DLNAProtocol.setVolume(120).contains("<DesiredVolume>100</DesiredVolume>"))
    }

    func testManualDeviceRequiresPublicPortAndRemembersNormalizedAddress() throws {
        XCTAssertNil(DLNAProtocol.manualDevice(host: "127.0.0.1", port: 12211, name: "本机"))
        guard let device = DLNAProtocol.manualDevice(host: "192.168.1.20", port: 12211, name: "Macast") else {
            XCTFail("manual device should parse")
            return
        }
        XCTAssertEqual(device.name, "Macast")
        XCTAssertEqual(device.location.host, "192.168.1.20")
        XCTAssertEqual(device.location.port, 12211)
    }

    func testLocalCastServerServesOnlyRandomTokenAndSupportsRange() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("cast-build36-\(UUID().uuidString).mp4")
        try Data("0123456789".utf8).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let server = try CastHTTPServer(fileURL: file)
        try server.start()
        defer { server.stop() }
        XCTAssertFalse(server.token.isEmpty)
        XCTAssertEqual(server.response(path: "/wrong/video.mp4", range: nil).statusCode, 403)
        let result = server.response(path: server.path, range: "bytes=2-5")
        XCTAssertEqual(result.statusCode, 206)
        XCTAssertEqual(result.body, Data("2345".utf8))
        XCTAssertEqual(result.headers["Content-Range"], "bytes 2-5/10")
    }

    func testBootstrapReplacesDanmakuWithMineAndCastContracts() throws {
        let source = try String(contentsOf: XCTUnwrap(Bundle(for: Self.self).url(forResource: "AppBootstrap", withExtension: "js")), encoding: .utf8)
        XCTAssertTrue(source.contains("iosMinePage"))
        XCTAssertTrue(source.contains("data-ios-cast"))
        XCTAssertTrue(source.contains("弹幕"))
        XCTAssertTrue(source.contains("投屏"))
        XCTAssertTrue(source.contains("myDownloads"))
    }
}
