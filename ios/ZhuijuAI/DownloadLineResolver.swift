import Foundation

/// 单集下载入口的线路解析：先按下载专用排序表选线，解析失败自动换下一条并记录原因。
/// 只服务下载，不参与在线播放线路策略。
final class DownloadLineResolver {
    struct Resolved: Equatable {
        let url: URL
        let kind: String
        let line: String
        let lineLabel: String
    }

    enum ResolveError: Error, Equatable {
        case failed(String)

        var message: String {
            switch self {
            case .failed(let text): return text
            }
        }
    }

    typealias Fetcher = (URLRequest, @escaping (Data?, URLResponse?, Error?) -> Void) -> Void

    static let shared = DownloadLineResolver()

    private let fetch: Fetcher
    private let baseURL: String

    init(baseURL: String = "https://zhuiju.dpdns.org", fetch: Fetcher? = nil) {
        self.baseURL = baseURL
        if let fetch {
            self.fetch = fetch
        } else {
            let session = URLSession.shared
            self.fetch = { request, completion in
                session.dataTask(with: request, completionHandler: completion).resume()
            }
        }
    }

    private static func endpoint(baseURL: String, path: String, query: [URLQueryItem]) -> URL? {
        var components = URLComponents(string: baseURL + path)
        components?.queryItems = query
        return components?.url
    }

    func resolve(
        showId: String,
        epKey: String,
        referer: String,
        completion: @escaping (Result<Resolved, ResolveError>) -> Void
    ) {
        let ref = referer.isEmpty ? baseURL + "/" : referer
        let pageOrigin: String
        if let components = URLComponents(string: ref),
           let scheme = components.scheme, let host = components.host {
            let portSuffix = components.port.map { ":\($0)" } ?? ""
            pageOrigin = scheme + "://" + host + portSuffix
        } else {
            pageOrigin = baseURL
        }
        guard let linesURL = Self.endpoint(baseURL: pageOrigin, path: "/api/lines", query: [
            URLQueryItem(name: "show", value: showId),
            URLQueryItem(name: "ep", value: epKey),
        ]) else {
            DispatchQueue.main.async { completion(.failure(.failed("线路列表地址无效"))) }
            return
        }
        var request = URLRequest(url: linesURL)
        request.timeoutInterval = 20
        request.setValue(ref, forHTTPHeaderField: "Referer")
        fetch(request) { [weak self] data, response, error in
            guard let self else { return }
            guard error == nil,
                  let http = response as? HTTPURLResponse,
                  http.statusCode == 200,
                  let data,
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let rawOptions = object["options"] as? [[String: Any]] else {
                let reason = error?.localizedDescription ?? "线路列表获取失败"
                DispatchQueue.main.async {
                    completion(.failure(.failed("本集暂无可下载线路；线路列表获取失败：\(reason)")))
                }
                return
            }
            let ordered = DownloadLinePolicy.ordered(rawOptions,
                label: { $0["label"] as? String ?? "" },
                quality: { $0["quality"] as? Int ?? 0 })
            let candidates: [(line: String, label: String)] = ordered.compactMap { item in
                let line = (item["lineKey"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                    ?? (item["key"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                    ?? ""
                guard !line.isEmpty else { return nil }
                let label = (item["label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? line
                return (line, label)
            }
            self.tryLines(candidates, index: 0, failures: [], showId: showId, epKey: epKey,
                          pageOrigin: pageOrigin, referer: ref, completion: completion)
        }
    }

    private func tryLines(
        _ lines: [(line: String, label: String)],
        index: Int,
        failures: [String],
        showId: String,
        epKey: String,
        pageOrigin: String,
        referer: String,
        completion: @escaping (Result<Resolved, ResolveError>) -> Void
    ) {
        guard index < lines.count else {
            let reason = failures.isEmpty
                ? "本集暂无可下载线路"
                : "本集暂无可下载线路；试过线路：" + failures.joined(separator: "；")
            DispatchQueue.main.async { completion(.failure(.failed(reason))) }
            return
        }
        let candidate = lines[index]
        guard let playURL = Self.endpoint(baseURL: pageOrigin, path: "/api/play", query: [
            URLQueryItem(name: "show", value: showId),
            URLQueryItem(name: "ep", value: epKey),
            URLQueryItem(name: "line", value: candidate.line),
            URLQueryItem(name: "strict", value: "1"),
        ]) else {
            tryLines(lines, index: index + 1, failures: failures + ["\(candidate.label)：线路地址无效"],
                     showId: showId, epKey: epKey, pageOrigin: pageOrigin, referer: referer, completion: completion)
            return
        }
        var request = URLRequest(url: playURL)
        request.timeoutInterval = 45
        request.setValue(referer, forHTTPHeaderField: "Referer")
        fetch(request) { [weak self] data, response, error in
            guard let self else { return }
            var failure: String?
            if let error {
                failure = error.localizedDescription
            } else if let http = response as? HTTPURLResponse, http.statusCode != 200 {
                failure = "解析失败（\(http.statusCode)）"
            } else if let data,
                      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let message = object["error"] as? String, !message.isEmpty {
                    failure = message
                } else if let media = object["url"] as? String,
                          let mediaURL = WebViewController.shareableURL(media),
                          (object["showId"] as? String) == showId,
                          (object["idx"] as? NSNumber)?.intValue == Int(epKey) {
                    let kind = (object["kind"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "mp4"
                    if kind == "mp4" || kind == "hls" {
                        let resolved = Resolved(url: mediaURL, kind: kind, line: candidate.line, lineLabel: candidate.label)
                        DispatchQueue.main.async { completion(.success(resolved)) }
                        return
                    }
                    failure = "线路类型不支持下载"
                } else {
                    failure = "解析结果与选集不匹配或地址不可下载"
                }
            } else {
                failure = "解析失败"
            }
            self.tryLines(lines, index: index + 1,
                          failures: failures + ["\(candidate.label)：\(failure ?? "解析失败")"],
                          showId: showId, epKey: epKey, pageOrigin: pageOrigin, referer: referer, completion: completion)
        }
    }
}
