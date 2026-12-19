import Foundation
import Network
import UIKit

/// 投屏时只暴露当前这一集。默认绑定随机端口，URL 带不可预测 token；本地文件支持 Range。
final class CastHTTPServer {
    struct Response {
        let statusCode: Int
        let headers: [String: String]
        let body: Data
    }

    let token: String
    let path: String
    private let fileURL: URL
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "org.dpdns.zhuiju.cast-http")
    private let countLock = NSLock()
    private var servedCount = 0
    /// 已服务的合法 Range/整文件请求数（锁屏保活的真机日志证据：锁屏后这个数继续涨 = 服务器没被挂起）。
    private(set) var servedRequestCount: Int {
        get { countLock.lock(); defer { countLock.unlock() }; return servedCount }
        set { countLock.lock(); servedCount = newValue; countLock.unlock() }
    }
    private(set) var port: UInt16 = 0
    var onReady: (() -> Void)?

    init(fileURL: URL) throws {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDirectory), !isDirectory.boolValue else {
            throw NSError(domain: "CastHTTPServer", code: 1, userInfo: [NSLocalizedDescriptionKey: "本地视频文件不存在"])
        }
        self.fileURL = fileURL
        self.token = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        self.path = "/cast/\(token)/\(fileURL.lastPathComponent.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "video.mp4")"
    }

    func start() throws {
        guard listener == nil else { return }
        let listener = try NWListener(using: .tcp, on: .any)
        self.listener = listener
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            if case .ready = state, let port = listener.port {
                self.port = port.rawValue
                DispatchQueue.main.async { self.onReady?() }
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            connection.start(queue: self.queue)
            self.receive(connection: connection, buffer: Data())
        }
        listener.start(queue: queue)
    }

    func stop() {
        listener?.cancel()
        listener = nil
        port = 0
    }

    func playbackURL(host: String) -> URL? {
        guard port > 0 else { return nil }
        return URL(string: "http://\(host):\(port)\(path)")
    }

    /// 纯函数入口供 XCTest 验证，网络层和鉴权层共用同一份响应逻辑。
    func response(path requestedPath: String, range: String?) -> Response {
        guard requestedPath == path else { return Response(statusCode: 403, headers: [:], body: Data()) }
        guard let data = try? Data(contentsOf: fileURL) else { return Response(statusCode: 404, headers: [:], body: Data()) }
        servedRequestCount += 1
        return rangedResponse(data: data, range: range)
    }

    private func rangedResponse(data: Data, range: String?) -> Response {
        let total = data.count
        var headers = ["Accept-Ranges": "bytes", "Content-Type": mimeType, "Content-Length": String(total)]
        guard let range, let bounds = parseRange(range, total: total) else {
            return Response(statusCode: 200, headers: headers, body: data)
        }
        let body = data.subdata(in: bounds.lowerBound..<bounds.upperBound + 1)
        headers["Content-Length"] = String(body.count)
        headers["Content-Range"] = "bytes \(bounds.lowerBound)-\(bounds.upperBound)/\(total)"
        return Response(statusCode: 206, headers: headers, body: body)
    }

    private func parseRange(_ header: String, total: Int) -> ClosedRange<Int>? {
        guard total > 0, header.lowercased().hasPrefix("bytes="),
              let part = header.dropFirst(6).split(separator: ",").first else { return nil }
        let pieces = part.split(separator: "-", omittingEmptySubsequences: false)
        guard pieces.count == 2 else { return nil }
        if pieces[0].isEmpty, let suffix = Int(pieces[1]), suffix > 0 {
            return max(0, total - suffix)...(total - 1)
        }
        guard let start = Int(pieces[0]), start >= 0, start < total else { return nil }
        let end = pieces[1].isEmpty ? total - 1 : min(total - 1, Int(pieces[1]) ?? -1)
        guard end >= start else { return nil }
        return start...end
    }

    private var mimeType: String {
        switch fileURL.pathExtension.lowercased() {
        case "m3u8": return "application/vnd.apple.mpegurl"
        case "webm": return "video/webm"
        case "mov": return "video/quicktime"
        default: return "video/mp4"
        }
    }

    private func receive(connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, isComplete, error in
            guard let self else { connection.cancel(); return }
            var request = buffer
            if let data { request.append(data) }
            if let headerEnd = request.range(of: Data("\r\n\r\n".utf8)) {
                self.respond(connection: connection, request: request.subdata(in: 0..<headerEnd.lowerBound))
            } else if !isComplete, error == nil {
                self.receive(connection: connection, buffer: request)
            } else { connection.cancel() }
        }
    }

    private func respond(connection: NWConnection, request: Data) {
        let text = String(data: request, encoding: .utf8) ?? ""
        let lines = text.components(separatedBy: "\r\n")
        let parts = lines.first?.split(separator: " ").map(String.init) ?? []
        guard parts.count >= 2, parts[0] == "GET" || parts[0] == "HEAD" else {
            write(connection: connection, response: Response(statusCode: 405, headers: [:], body: Data()))
            return
        }
        let requested = String(parts[1].split(separator: "?").first ?? "")
        let range = lines.dropFirst().first(where: { $0.lowercased().hasPrefix("range:") }).map { String($0.dropFirst(6)).trimmingCharacters(in: .whitespaces) }
        guard requested == path else { write(connection: connection, response: Response(statusCode: 403, headers: [:], body: Data())); return }
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: fileURL.path), let size = attributes[.size] as? NSNumber else {
            write(connection: connection, response: Response(statusCode: 404, headers: [:], body: Data())); return
        }
        let total = size.int64Value
        let bounds = parseRange(range, total: total)
        let start = bounds?.lowerBound ?? 0
        let end = bounds?.upperBound ?? max(0, total - 1)
        let count = total == 0 ? 0 : end - start + 1
        servedRequestCount += 1
        NSLog("[CastHTTPServer] %@ %@ range=%ld-%ld total=%lld served=%d fg=%@", parts[0], requested, start, end, total, servedRequestCount, UIApplication.shared.applicationState == .active ? "active" : "background")
        var headers = ["Accept-Ranges": "bytes", "Content-Type": mimeType, "Content-Length": String(count)]
        if let bounds { headers["Content-Range"] = "bytes \(bounds.lowerBound)-\(bounds.upperBound)/\(total)" }
        let status = bounds == nil ? 200 : 206
        let phrase = status == 200 ? "OK" : "Partial Content"
        var header = "HTTP/1.1 \(status) \(phrase)\r\nConnection: close\r\n"
        for (key, value) in headers { header += "\(key): \(value)\r\n" }
        header += "\r\n"
        let headerData = Data(header.utf8)
        if parts[0] == "HEAD" || count == 0 {
            connection.send(content: headerData, completion: .contentProcessed { _ in connection.cancel() })
            return
        }
        streamFile(connection: connection, header: headerData, offset: start, remaining: count, first: true)
    }

    private func streamFile(connection: NWConnection, header: Data?, offset: Int64, remaining: Int64, first: Bool) {
        guard remaining > 0, let handle = try? FileHandle(forReadingFrom: fileURL) else { connection.cancel(); return }
        do {
            try handle.seek(toOffset: UInt64(offset))
            let chunk = try handle.read(upToCount: Int(min(256 * 1024, remaining))) ?? Data()
            try handle.close()
            guard !chunk.isEmpty else { connection.cancel(); return }
            let payload = (first ? (header ?? Data()) : Data()) + chunk
            connection.send(content: payload, completion: .contentProcessed { [weak self] error in
                guard let self, error == nil else { connection.cancel(); return }
                self.streamFile(connection: connection, header: nil, offset: offset + Int64(chunk.count), remaining: remaining - Int64(chunk.count), first: false)
            })
        } catch { try? handle.close(); connection.cancel() }
    }

    private func parseRange(_ header: String?, total: Int64) -> ClosedRange<Int64>? {
        guard total > 0, let header, header.lowercased().hasPrefix("bytes="), let part = header.dropFirst(6).split(separator: ",").first else { return nil }
        let pieces = part.split(separator: "-", omittingEmptySubsequences: false)
        guard pieces.count == 2 else { return nil }
        if pieces[0].isEmpty, let suffix = Int64(pieces[1]), suffix > 0 { return max(0, total - suffix)...(total - 1) }
        guard let start = Int64(pieces[0]), start >= 0, start < total else { return nil }
        let end = pieces[1].isEmpty ? total - 1 : min(total - 1, Int64(pieces[1]) ?? -1)
        guard end >= start else { return nil }
        return start...end
    }

    private func write(connection: NWConnection, response: Response) {
        let phrase = response.statusCode == 200 ? "OK" : response.statusCode == 206 ? "Partial Content" : response.statusCode == 403 ? "Forbidden" : response.statusCode == 404 ? "Not Found" : "Method Not Allowed"
        var header = "HTTP/1.1 \(response.statusCode) \(phrase)\r\nConnection: close\r\n"
        for (key, value) in response.headers { header += "\(key): \(value)\r\n" }
        header += "\r\n"
        connection.send(content: Data(header.utf8) + response.body, completion: .contentProcessed { _ in connection.cancel() })
    }
}
