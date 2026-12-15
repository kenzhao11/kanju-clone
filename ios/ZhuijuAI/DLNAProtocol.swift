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
        let lower = host.lowercased()
        if lower == "localhost" || lower == "127.0.0.1" || lower == "::1" { return false }
        let parts = lower.split(separator: ".").compactMap { Int($0) }
        guard parts.count == 4 else { return lower.contains(":") && !lower.hasPrefix("fe80") }
        if parts[0] == 10 || (parts[0] == 192 && parts[1] == 168) { return true }
        if parts[0] == 172 && (16...31).contains(parts[1]) { return true }
        return parts[0] == 169 && parts[1] == 254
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
    static func getVolume() -> String { envelope(service: renderingControl, action: "GetVolume", body: "<InstanceID>0</InstanceID><Channel>Master</Channel>") }

    static func time(_ milliseconds: Int64) -> String {
        let seconds = max(0, milliseconds) / 1000
        return String(format: "%02d:%02d:%02d", seconds / 3600, (seconds / 60) % 60, seconds % 60)
    }
    static func tag(_ xml: String, _ name: String) -> String? {
        guard let start = xml.range(of: "<\\(name)(?:\\s[^>]*)?>", options: .regularExpression),
              let end = xml.range(of: "</\\(name)>", options: .regularExpression, range: start.upperBound..<xml.endIndex) else { return nil }
        return String(xml[start.upperBound..<end.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    static func timeMilliseconds(_ value: String?) -> Int64 {
        guard let value else { return 0 }
        let parts = value.split(separator: ":").compactMap { Int64($0.split(separator: ".").first ?? "0") }
        guard parts.count == 3 else { return 0 }
        return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000
    }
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
