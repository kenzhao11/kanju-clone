import Foundation

struct DLNASSDPResponse {
    let location: URL
    let searchTarget: String
    let uniqueServiceName: String
    let address: String
}

struct DLNADevice {
    let name: String
    let manufacturer: String
    let location: URL
    let avTransportURL: URL
    let renderingControlURL: URL?
    let avTransportServiceType: String
    let renderingControlServiceType: String
}

enum DLNAProtocol {
    static let mediaRenderer = "urn:schemas-upnp-org:device:MediaRenderer:1"
    static let avTransport = "urn:schemas-upnp-org:service:AVTransport:1"
    static let renderingControl = "urn:schemas-upnp-org:service:RenderingControl:1"

    static func searchRequest() -> Data {
        let value = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 3\r\nST: \(mediaRenderer)\r\n\r\n"
        return Data(value.utf8)
    }

    /// 单播 M-SEARCH（build37）：侧载包拿不到组播 entitlement，不靠 239.255.255.250，
    /// 逐个对同网段 IP 的 1900 端口发，HOST 头写目的地址。只需本地网络权限。
    static func unicastSearchRequest(searchTarget: String, destinationHost: String) -> String {
        "M-SEARCH * HTTP/1.1\r\nHOST: \(destinationHost):1900\r\nMAN: \"ssdp:discover\"\r\nMX: 3\r\nST: \(searchTarget)\r\n\r\n"
    }

    /// 同网段待扫地址：按本机 IP 与掩码算网络，排除网络/广播/本机自己。
    /// /24 以下（掩码小于 24）逐个扫太慢，收窄到本机所在 /24；掩码必须连续、IP 必须合法，
    /// 否则返回空（调用方据此给中文提示，不瞎扫）。
    static func subnetAddresses(localIP: String, netmask: String) -> [String] {
        guard let ip = parseIPv4(localIP), let mask = parseIPv4(netmask), let prefix = netmaskPrefix(mask) else { return [] }
        let effectivePrefix = max(prefix, 24)
        var network = [Int](repeating: 0, count: 4)
        for i in 0..<4 {
            let shift = i * 8
            let maskOctet = effectivePrefix > shift ? (effectivePrefix >= shift + 8 ? 0xff : (0xff << (8 - (effectivePrefix - shift))) & 0xff) : 0
            network[i] = ip[i] & maskOctet
        }
        guard effectivePrefix <= 30 else { return [] }
        let hostBits = 32 - effectivePrefix
        let count = 1 << hostBits
        var result: [String] = []
        result.reserveCapacity(count - 2)
        let base = network.map { UInt32($0) }
        let networkValue = (base[0] << 24) | (base[1] << 16) | (base[2] << 8) | base[3]
        let selfValue = (UInt32(ip[0]) << 24) | (UInt32(ip[1]) << 16) | (UInt32(ip[2]) << 8) | UInt32(ip[3])
        for offset in 1..<(count - 1) {
            let value = networkValue + UInt32(offset)
            if value == selfValue { continue }
            result.append("\((value >> 24) & 0xff).\((value >> 16) & 0xff).\((value >> 8) & 0xff).\(value & 0xff)")
        }
        return result
    }

    static func parseIPv4(_ text: String) -> [Int]? {
        let parts = text.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var octets: [Int] = []
        for part in parts {
            guard !part.isEmpty, part.count <= 3, part.allSatisfy({ $0.isNumber }), let value = Int(part), (0...255).contains(value) else { return nil }
            if part.count > 1 && part.hasPrefix("0") { return nil }
            octets.append(value)
        }
        return octets.count == 4 ? octets : nil
    }

    /// 掩码前缀长度；掩码必须形如 111...1100...00，不连续返回 nil。
    static func netmaskPrefix(_ mask: [Int]) -> Int? {
        var seenZero = false
        var prefix = 0
        for octet in mask {
            for bit in (0..<8).reversed() {
                if (octet >> bit) & 1 == 1 {
                    if seenZero { return nil }
                    prefix += 1
                } else { seenZero = true }
            }
        }
        return prefix
    }

    static func parseSSDP(_ raw: String, address: String) -> DLNASSDPResponse? {
        let lines = raw.components(separatedBy: .newlines)
        guard let first = lines.first, first.range(of: " 200 ") != nil else { return nil }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = String(line[..<colon]).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let value = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespacesAndNewlines)
            headers[key] = value
        }
        guard let locationText = headers["location"], let location = URL(string: locationText),
              location.scheme?.lowercased() == "http", let host = location.host, isPrivateLANAddress(host) else { return nil }
        return DLNASSDPResponse(location: location, searchTarget: headers["st"] ?? "", uniqueServiceName: headers["usn"] ?? "", address: address)
    }

    static func parseDescription(_ xml: String, location: URL) -> DLNADevice? {
        let parser = XMLParser(data: Data(xml.utf8))
        let delegate = DescriptionParser()
        parser.delegate = delegate
        guard parser.parse(), let av = delegate.services.first(where: { $0.type.contains("AVTransport") }),
              let avURL = URL(string: av.controlURL, relativeTo: location)?.absoluteURL else { return nil }
        let rendering = delegate.services.first(where: { $0.type.contains("RenderingControl") })
        let renderingURL = rendering.flatMap { URL(string: $0.controlURL, relativeTo: location)?.absoluteURL }
        return DLNADevice(name: delegate.name, manufacturer: delegate.manufacturer, location: location,
                          avTransportURL: avURL, renderingControlURL: renderingURL,
                          avTransportServiceType: av.type, renderingControlServiceType: rendering?.type ?? "")
    }

    static func manualDevice(host: String, port: Int = 80, name: String = "手动设备") -> DLNADevice? {
        let clean = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, port > 0, port <= 65535,
              let rawAddress = URLComponents(string: "http://\(clean)")?.host,
              !rawAddress.contains("/") else { return nil }
        var components = URLComponents()
        components.scheme = "http"
        components.host = rawAddress
        components.port = port
        components.path = "/"
        guard let address = components.url, isPrivateLANAddress(rawAddress) else { return nil }
        return DLNADevice(name: name.isEmpty ? rawAddress : name, manufacturer: "手动添加", location: address,
                          avTransportURL: address, renderingControlURL: nil,
                          avTransportServiceType: avTransport, renderingControlServiceType: "")
    }

    private static func isPrivateLANAddress(_ host: String) -> Bool {
        var lower = host.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        if lower.hasPrefix("[") && lower.hasSuffix("]") { lower = String(lower.dropFirst().dropLast()) }
        if lower == "localhost" { return false }
        // Strip an IPv6 zone identifier (fe80::1%en0); validity is judged on the address itself.
        if let zone = lower.firstIndex(of: "%") { lower = String(lower[..<zone]) }
        if lower.contains(":") { return isLocalIPv6(lower) }
        return isPrivateIPv4(lower)
    }

    private static func isPrivateIPv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        var octets: [Int] = []
        for part in parts {
            guard !part.isEmpty, part.count <= 3, part.allSatisfy({ $0.isNumber }), let value = Int(part), (0...255).contains(value) else { return false }
            if part.count > 1 && part.hasPrefix("0") { return false } // reject octal-looking forms
            octets.append(value)
        }
        if octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) || (octets[0] == 169 && octets[1] == 254) { return true }
        return octets[0] == 172 && (16...31).contains(octets[1])
    }

    private static func isLocalIPv6(_ host: String) -> Bool {
        guard let groups = parseIPv6Groups(host) else { return false }
        if groups.allSatisfy({ $0 == 0 }) { return false } // :: unspecified
        if groups[0..<7].allSatisfy({ $0 == 0 }) && groups[7] == 1 { return false } // ::1 loopback (any spelling)
        // IPv4-mapped ::ffff:a.b.c.d and deprecated IPv4-compatible ::a.b.c.d: judge by the embedded IPv4.
        let mapped = groups[0..<5].allSatisfy({ $0 == 0 }) && groups[5] == 0xffff
        let compatible = groups[0..<6].allSatisfy({ $0 == 0 })
        if mapped || compatible {
            return isPrivateIPv4("\(groups[6] >> 8).\(groups[6] & 0xff).\(groups[7] >> 8).\(groups[7] & 0xff)")
        }
        // Allowlist only: ULA fc00::/7 and link-local fe80::/10. Global unicast,
        // documentation, multicast and every other range are rejected.
        if (groups[0] & 0xfe00) == 0xfc00 { return true }
        return (groups[0] & 0xffc0) == 0xfe80
    }

    private static func parseIPv6Groups(_ host: String) -> [Int]? {
        var text = host
        if text.contains(".") {
            // Embedded IPv4 tail, e.g. ::ffff:192.168.1.20 -> ::ffff:c0a8:0114
            guard let lastColon = text.lastIndex(of: ":") else { return nil }
            let tail = text[text.index(after: lastColon)...]
            let parts = tail.split(separator: ".", omittingEmptySubsequences: false)
            guard parts.count == 4 else { return nil }
            var octets: [Int] = []
            for part in parts {
                guard !part.isEmpty, part.count <= 3, part.allSatisfy({ $0.isNumber }), let value = Int(part), (0...255).contains(value) else { return nil }
                octets.append(value)
            }
            text = String(text[..<lastColon]) + ":" + String(octets[0] * 256 + octets[1], radix: 16) + ":" + String(octets[2] * 256 + octets[3], radix: 16)
        }
        let groupTexts: [String]
        if text.contains("::") {
            let halves = text.components(separatedBy: "::")
            guard halves.count == 2 else { return nil }
            let head = halves[0].isEmpty ? [String]() : halves[0].split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            let tail = halves[1].isEmpty ? [String]() : halves[1].split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            guard head.count + tail.count < 8 else { return nil }
            groupTexts = head + Array(repeating: "0", count: 8 - head.count - tail.count) + tail
        } else {
            groupTexts = text.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            guard groupTexts.count == 8 else { return nil }
        }
        var groups: [Int] = []
        for group in groupTexts {
            guard !group.isEmpty, group.count <= 4, group.allSatisfy({ $0.isHexDigit }), let value = Int(group, radix: 16), (0...0xffff).contains(value) else { return nil }
            groups.append(value)
        }
        return groups.count == 8 ? groups : nil
    }

    static func soapAction(_ service: String, _ action: String) -> String { "\"\(service)#\(action)\"" }

    static func videoMetadata(title: String, mime: String, uri: String) -> String {
        let safeTitle = escape(title.isEmpty ? "视频" : title)
        return "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\"><item id=\"0\" parentID=\"-1\" restricted=\"1\"><dc:title>\(safeTitle)</dc:title><upnp:class>object.item.videoItem</upnp:class><res protocolInfo=\"http-get:*:\(escape(mime.isEmpty ? "video/mp4" : mime)):*\">\(escape(uri))</res></item></DIDL-Lite>"
    }

    static func setAVTransportURI(uri: String, metadata: String) -> String {
        envelope(action: "SetAVTransportURI", body: "<InstanceID>0</InstanceID><CurrentURI>\(escape(uri))</CurrentURI><CurrentURIMetaData>\(escape(metadata))</CurrentURIMetaData>")
    }
    static func play() -> String { envelope(action: "Play", body: "<InstanceID>0</InstanceID><Speed>1</Speed>") }
    static func pause() -> String { envelope(action: "Pause", body: "<InstanceID>0</InstanceID>") }
    static func stop() -> String { envelope(action: "Stop", body: "<InstanceID>0</InstanceID>") }
    static func seek(milliseconds: Int64) -> String { envelope(action: "Seek", body: "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>\(time(milliseconds))</Target>") }
    static func setVolume(_ volume: Int) -> String { envelope(service: renderingControl, action: "SetVolume", body: "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>\(min(100, max(0, volume)))</DesiredVolume>") }
    static func getPositionInfo() -> String { envelope(action: "GetPositionInfo", body: "<InstanceID>0</InstanceID>") }
    static func getTransportInfo() -> String { envelope(action: "GetTransportInfo", body: "<InstanceID>0</InstanceID>") }
    static func getVolume() -> String { envelope(service: renderingControl, action: "GetVolume", body: "<InstanceID>0</InstanceID><Channel>Master</Channel>") }

    static func time(_ milliseconds: Int64) -> String {
        let seconds = max(0, milliseconds) / 1000
        return String(format: "%02d:%02d:%02d", seconds / 3600, (seconds / 60) % 60, seconds % 60)
    }
    static func tag(_ xml: String, _ name: String) -> String? {
        let escapedName = NSRegularExpression.escapedPattern(for: name)
        let qualifiedName = "(?:[A-Za-z_][A-Za-z0-9_.-]*:)?\(escapedName)"
        guard let start = xml.range(of: "<\(qualifiedName)(?:\\s[^>]*)?>", options: .regularExpression),
              let end = xml.range(of: "</\(qualifiedName)>", options: .regularExpression, range: start.upperBound..<xml.endIndex) else { return nil }
        return String(xml[start.upperBound..<end.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    static func timeMilliseconds(_ value: String?) -> Int64 {
        guard let value else { return 0 }
        let parts = value.split(separator: ":").compactMap { Int64($0.split(separator: ".").first ?? "0") }
        guard parts.count == 3 else { return 0 }
        return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000
    }
    /// GetTransportInfo 的 CurrentTransportState（STOPPED/PLAYING/PAUSED_PLAYBACK…）。
    static func transportState(_ xml: String) -> String? { tag(xml, "CurrentTransportState") }
    static func escape(_ value: String) -> String { value.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;").replacingOccurrences(of: "'", with: "&apos;") }
    private static func envelope(service: String = avTransport, action: String, body: String) -> String { "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:\(action) xmlns:u=\"\(service)\">\(body)</u:\(action)></s:Body></s:Envelope>" }
}

private final class DescriptionParser: NSObject, XMLParserDelegate {
    struct Service { let type: String; let controlURL: String }
    var name = ""
    var manufacturer = ""
    var services: [Service] = []
    private var element = ""
    private var value = ""
    private var serviceType = ""
    private var controlURL = ""
    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName qName: String?, attributes attributeDict: [String : String] = [:]) { element = name.split(separator: ":").last.map(String.init) ?? name; value = "" }
    func parser(_ parser: XMLParser, foundCharacters string: String) { value += string }
    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName qName: String?) {
        let key = name.split(separator: ":").last.map(String.init) ?? name
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        switch key { case "friendlyName": self.name = text; case "manufacturer": manufacturer = text; case "serviceType": serviceType = text; case "controlURL": controlURL = text; case "service": if !serviceType.isEmpty && !controlURL.isEmpty { services.append(Service(type: serviceType, controlURL: controlURL)); serviceType = ""; controlURL = "" }; default: break }
        value = ""
    }
}
