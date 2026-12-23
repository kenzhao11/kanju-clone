import XCTest
@testable import ZhuijuAI

final class DownloadLinePolicyTests: XCTestCase {
    func testSharedCaseTableUsesOfficial1080ThenOther1080ThenOfficialThenRest() throws {
        let url = Bundle(for: DownloadLinePolicyTests.self).url(forResource: "download-line-policy-cases", withExtension: "json")
            ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/download-line-policy-cases.json")
        let data = try Data(contentsOf: url)
        let table = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let lines = try XCTUnwrap(table["cases"] as? [[String: Any]])
        let expected = try XCTUnwrap(table["orderedProviders"] as? [String])
        let sorted = DownloadLinePolicy.ordered(lines, label: { $0["label"] as? String ?? "" }, quality: { $0["quality"] as? Int ?? 0 })
        XCTAssertEqual(sorted.compactMap { $0["provider"] as? String }, expected)
    }

    func testSameCategoryRetainsInterfaceOrder() {
        let lines = [("B", "1080P-官方B"), ("A", "1080P-官方A"), ("C", "1080P-官方C")]
        let sorted = DownloadLinePolicy.ordered(lines, label: { $0.1 }, quality: { _ in 1080 })
        XCTAssertEqual(sorted.map(\.0), ["B", "A", "C"])
    }

    func testSingleEpisodeDownloadEntryRoutesThroughLineResolverWhenShowAndEpisodeKnown() {
        XCTAssertEqual(DownloadEntryPolicy.route(showId: "show-1", epKey: "2"),
                       .resolveLines(showId: "show-1", epKey: "2"))
        XCTAssertEqual(DownloadEntryPolicy.route(showId: " show-1 ", epKey: " 2 "),
                       .resolveLines(showId: "show-1", epKey: "2"))
        XCTAssertEqual(DownloadEntryPolicy.route(showId: "show-1", epKey: ""), .direct)
        XCTAssertEqual(DownloadEntryPolicy.route(showId: "", epKey: "2"), .direct)
    }
}
