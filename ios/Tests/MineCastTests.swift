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

    func testSsdpRejectsNonLanLocationsAndManualAddressRejectsPublicHosts() {
        let outside = "HTTP/1.1 200 OK\r\nLOCATION: http://example.com/desc.xml\r\n\r\n"
        XCTAssertNil(DLNAProtocol.parseSSDP(outside, address: "203.0.113.4"))
        XCTAssertNil(DLNAProtocol.manualDevice(host: "8.8.8.8", port: 80, name: "public"))
        XCTAssertNil(DLNAProtocol.manualDevice(host: "192.168.1.2", port: 70000, name: "bad-port"))
    }

    func testDlnaRejectsPublicLoopbackAndUnspecifiedIPv6AndAllowsOnlyLocalIPv6() {
        // 公网 / 全局单播、文档段、组播一律拒绝（SSDP LOCATION 与手动探测共用同一校验）。
        for host in ["2606:4700:4700::1111", "2001:db8::1", "ff02::1", "2001:4860:4860::8888"] {
            let ssdp = "HTTP/1.1 200 OK\r\nLOCATION: http://[\(host)]:49152/desc.xml\r\n\r\n"
            XCTAssertNil(DLNAProtocol.parseSSDP(ssdp, address: host), "SSDP should reject \(host)")
            XCTAssertNil(DLNAProtocol.manualDevice(host: "[\(host)]", port: 80, name: host), "manual should reject \(host)")
        }
        // 回环（含展开写法与 IPv4-mapped 回环）、未指定地址拒绝。
        for host in ["::1", "0:0:0:0:0:0:0:1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1"] {
            let ssdp = "HTTP/1.1 200 OK\r\nLOCATION: http://[\(host)]:49152/desc.xml\r\n\r\n"
            XCTAssertNil(DLNAProtocol.parseSSDP(ssdp, address: host), "SSDP should reject loopback/unspecified \(host)")
            XCTAssertNil(DLNAProtocol.manualDevice(host: "[\(host)]", port: 80, name: host), "manual should reject loopback/unspecified \(host)")
        }
        // IPv4-mapped 公网地址拒绝，mapped 私网地址按私网放行。
        XCTAssertNil(DLNAProtocol.manualDevice(host: "[::ffff:8.8.8.8]", port: 80, name: "mapped-public"))
        XCTAssertNotNil(DLNAProtocol.manualDevice(host: "[::ffff:192.168.1.20]", port: 12211, name: "mapped-lan"))
        XCTAssertNotNil(DLNAProtocol.manualDevice(host: "[::ffff:c0a8:0114]", port: 12211, name: "mapped-lan-hex"))
        // 127.0.0.0/8 整段回环拒绝。
        XCTAssertNil(DLNAProtocol.manualDevice(host: "127.0.0.2", port: 80, name: "loopback-range"))
        // 仅允许明确的本地地址：ULA fc00::/7 与链路本地 fe80::/10。
        for host in ["fd00::1", "fc12:3456::1", "fe80::1"] {
            let ssdp = "HTTP/1.1 200 OK\r\nLOCATION: http://[\(host)]:49152/desc.xml\r\n\r\n"
            XCTAssertNotNil(DLNAProtocol.parseSSDP(ssdp, address: host), "SSDP should allow local \(host)")
            XCTAssertNotNil(DLNAProtocol.manualDevice(host: "[\(host)]", port: 12211, name: host), "manual should allow local \(host)")
        }
    }

    func testDlnaSoapEscapesUriAndBuildsTransportActions() {
        let metadata = DLNAProtocol.videoMetadata(title: "第1集 <测试>", mime: "video/mp4", uri: "http://phone/cast?a=1&b=2")
        let body = DLNAProtocol.setAVTransportURI(uri: "http://phone/cast?a=1&b=2", metadata: metadata)
        // DIDL metadata 层转义一次；外层 SOAP 再把 & 转义一次，故 body 里是 &amp;lt;。
        XCTAssertTrue(metadata.contains("第1集 &lt;测试&gt;"))
        XCTAssertTrue(body.contains("第1集 &amp;lt;测试&amp;gt;"))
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
        XCTAssertFalse(server.token.isEmpty)
        XCTAssertEqual(server.response(path: "/wrong/video.mp4", range: nil).statusCode, 403)
        let result = server.response(path: server.path, range: "bytes=2-5")
        XCTAssertEqual(result.statusCode, 206)
        XCTAssertEqual(result.body, Data("2345".utf8))
        XCTAssertEqual(result.headers["Content-Range"], "bytes 2-5/10")
        let suffix = server.response(path: server.path, range: "bytes=-3")
        XCTAssertEqual(suffix.statusCode, 206)
        XCTAssertEqual(suffix.body, Data("789".utf8))
        XCTAssertEqual(server.response(path: server.path + "../private.mp4", range: nil).statusCode, 403)
    }
}
