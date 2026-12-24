import XCTest
@testable import ZhuijuAI

final class DownloadLineResolverTests: XCTestCase {
    private func complete(_ request: URLRequest, status: Int = 200, object: Any,
                          _ completion: @escaping (Data?, URLResponse?, Error?) -> Void) {
        let data = try? JSONSerialization.data(withJSONObject: object)
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)
        completion(data, response, nil)
    }

    private func query(_ request: URLRequest) -> [String: String] {
        let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        var result: [String: String] = [:]
        for item in items { result[item.name] = item.value ?? "" }
        return result
    }

    private func fixtureOptions() -> [[String: Any]] {
        let url = Bundle(for: DownloadLineResolverTests.self).url(forResource: "download-line-policy-cases", withExtension: "json")
            ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/download-line-policy-cases.json")
        guard let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data),
              let table = object as? [String: Any],
              let cases = table["cases"] as? [[String: Any]] else { return [] }
        return cases.map { item in
            var option = item
            option["lineKey"] = "\(item["provider"] as? String ?? "")|\(item["label"] as? String ?? "")"
            return option
        }
    }

    func testUsesPageOriginForLineAndPlaybackRequests() {
        let expectedOrigin = URL(string: "http://127.0.0.1:8765")!
        let testMediaURL = URL(string: "https://media.example/fixture.mp4")!
        var requestedURLs: [URL] = []
        let resolver = DownloadLineResolver(baseURL: "https://zhuiju.dpdns.org") { request, completion in
            if let url = request.url { requestedURLs.append(url) }
            if request.url?.path == "/api/lines" {
                self.complete(request, object: ["options": [["lineKey": "fixture", "label": "官方1080P"]]], completion)
            } else {
                self.complete(request, object: [
                    "showId": "show-1", "idx": 2,
                    "url": testMediaURL.absoluteString, "kind": "mp4",
                ], completion)
            }
        }
        let done = expectation(description: "resolve using page origin")
        var resolvedSuccessfully = false
        var resolvedURL: URL?
        resolver.resolve(showId: "show-1", epKey: "2", referer: "http://127.0.0.1:8765/player/") { result in
            if case .success(let value) = result {
                resolvedSuccessfully = true
                resolvedURL = value.url
            }
            done.fulfill()
        }
        wait(for: [done], timeout: 3)
        XCTAssertTrue(resolvedSuccessfully)
        XCTAssertEqual(requestedURLs.map { $0.path }, ["/api/lines", "/api/play"])
        XCTAssertTrue(requestedURLs.allSatisfy { $0.scheme == expectedOrigin.scheme && $0.host == expectedOrigin.host && $0.port == expectedOrigin.port })
        XCTAssertEqual(resolvedURL?.scheme, "https", "本地 API origin 可以解析公开 HTTPS 媒体地址")
        XCTAssertEqual(resolvedURL?.host, "media.example")
    }

    func testFixtureServerContractCarriesShowAndEpisodeIdentityForBothRequests() throws {
        let fixtureURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("UITests/Fixtures/fixture_server.py")
        let source = try String(contentsOf: fixtureURL, encoding: .utf8)
        XCTAssertTrue(source.contains("if route == \"/api/lines\":"))
        XCTAssertTrue(source.contains("if route == \"/api/play\":"))
        XCTAssertTrue(source.contains("\\\"showId\\\": show"))
        XCTAssertTrue(source.contains("\\\"idx\\\": max(0, int(re.sub(\\\"\\\\D\\\", \\\"\\\", ep) or 0))"))
    }

    func testResolvesInDownloadOrderAndFallsBackAfterFirstLineFailure() {
        let options = fixtureOptions()
        var playLines: [String] = []
        let resolver = DownloadLineResolver { request, completion in
            let params = self.query(request)
            if request.url?.path == "/api/lines" {
                self.complete(request, object: ["options": options], completion)
                return
            }
            XCTAssertEqual(request.url?.path, "/api/play")
            XCTAssertEqual(params["strict"], "1")
            XCTAssertEqual(params["show"], "show-1")
            XCTAssertEqual(params["ep"], "2")
            let line = params["line"] ?? ""
            playLines.append(line)
            if line == "official-r|1080P-官方R" {
                self.complete(request, status: 502, object: ["error": "playback_line_unavailable"], completion)
            } else {
                self.complete(request, object: [
                    "showId": "show-1",
                    "idx": 2,
                    "url": "https://cdn.example.com/ep2.mp4",
                    "kind": "mp4",
                ], completion)
            }
        }
        let done = expectation(description: "resolve")
        resolver.resolve(showId: "show-1", epKey: "2", referer: "https://zhuiju.dpdns.org/player/") { result in
            switch result {
            case .success(let resolved):
                XCTAssertEqual(resolved.line, "official-s|1080P-官方S")
                XCTAssertEqual(resolved.lineLabel, "1080P-官方S")
                XCTAssertEqual(resolved.kind, "mp4")
                XCTAssertEqual(resolved.url.absoluteString, "https://cdn.example.com/ep2.mp4")
            case .failure(let error):
                XCTFail("unexpected failure: \(error.message)")
            }
            done.fulfill()
        }
        wait(for: [done], timeout: 3)
        XCTAssertEqual(playLines, ["official-r|1080P-官方R", "official-s|1080P-官方S"])
    }

    func testRejectsMismatchedEpisodeAndFallsBackToNextLine() {
        let options = fixtureOptions()
        var playLines: [String] = []
        let resolver = DownloadLineResolver { request, completion in
            let params = self.query(request)
            if request.url?.path == "/api/lines" {
                self.complete(request, object: ["options": options], completion)
                return
            }
            let line = params["line"] ?? ""
            playLines.append(line)
            if line == "official-r|1080P-官方R" {
                self.complete(request, object: [
                    "showId": "show-1",
                    "idx": 99,
                    "url": "https://cdn.example.com/wrong.mp4",
                    "kind": "mp4",
                ], completion)
            } else {
                self.complete(request, object: [
                    "showId": "show-1",
                    "idx": 2,
                    "url": "https://cdn.example.com/ep2.mp4",
                    "kind": "mp4",
                ], completion)
            }
        }
        let done = expectation(description: "resolve")
        resolver.resolve(showId: "show-1", epKey: "2", referer: "") { result in
            if case .failure(let error) = result { XCTFail("unexpected failure: \(error.message)") }
            done.fulfill()
        }
        wait(for: [done], timeout: 3)
        XCTAssertEqual(playLines, ["official-r|1080P-官方R", "official-s|1080P-官方S"])
    }

    func testAllLinesFailedListsEveryTriedLineAndReason() {
        let options = fixtureOptions()
        let resolver = DownloadLineResolver { request, completion in
            if request.url?.path == "/api/lines" {
                self.complete(request, object: ["options": options], completion)
                return
            }
            let line = self.query(request)["line"] ?? ""
            let status = line.hasPrefix("official") ? 502 : 403
            self.complete(request, status: status, object: ["error": "unavailable"], completion)
        }
        let done = expectation(description: "resolve")
        resolver.resolve(showId: "show-1", epKey: "2", referer: "") { result in
            switch result {
            case .success:
                XCTFail("should fail when every line fails")
            case .failure(let error):
                XCTAssertTrue(error.message.contains("本集暂无可下载线路"))
                XCTAssertTrue(error.message.contains("1080P-官方R：解析失败（502）"))
                XCTAssertTrue(error.message.contains("1080P-官方S：解析失败（502）"))
                XCTAssertTrue(error.message.contains("1080P-普通：解析失败（403）"))
            }
            done.fulfill()
        }
        wait(for: [done], timeout: 3)
    }
}
