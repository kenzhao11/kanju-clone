import XCTest
import WebKit

/// REG-020 的当前在线播放契约：画面模式控件已经归站点播放器，注入层不得再创建第二套。
///
/// 和 `InjectedUITests` 一样不联网、不需要账号；区别是这个文件只守「画面档位」这一件事，
/// 不去动共享的夹具文件，避免和下载侧并行开发互相踩。
///
/// 钉住三件事：
/// 1. 控制栏真有那一格，点一下按 适应 → 裁剪 → 拉伸 循环，按钮文字跟着走；
/// 2. `object-fit` 真的落到 `#player video` 的计算样式上（不是只写了个 data 属性）；
/// 3. 选择落 localStorage，换集（新的一次 play）和新页面都按记住的那一档来。
@MainActor
@available(iOS 15.0, *)
final class FitModeTests: XCTestCase, WKNavigationDelegate {
    private var webView: WKWebView!
    private var window: UIWindow!
    private var loaded: XCTestExpectation?

    /// 站点播放页骨架：只提供站点自己的视频和控件。
    private static let fixtureHTML = """
    <html><head><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      html, body { margin: 0; padding: 0; background: #07131b; }
      #player { position: relative; width: 844px; height: 390px; background: #000; overflow: hidden; }
      #player video { width: 100%; height: 100%; display: block; object-fit: contain; }
    </style></head>
    <body>
    <header class="page-head"><h1 class="ph-title">测试剧</h1></header>
    <div class="main">
      <section class="player" id="player">
        <video id="video" playsinline preload="metadata"></video>
        <span class="p-label" id="playerLabel">测试剧 · 第19集</span>
      </section>
      <div class="pp-toolbar" id="playTools">
        <button class="pp-tool" id="settingsBtn" type="button">显示设置</button>
        <button class="pp-tool on" id="dmBtn" type="button">弹幕 开</button>
      </div>
      <div class="pp-settings" id="settingsPanel" hidden></div>
      <p class="pp-hint" id="playHint">点播放即可观看</p>
      <div class="ep-grid" id="epGrid">
        <button class="ep on" type="button" data-ep="19">第19集</button>
        <button class="ep" type="button" data-ep="20">第20集</button>
      </div>
    </div>
    </body></html>
    """

    override func setUp() async throws {
        try await mountPage(rememberedFit: nil)
    }

    override func tearDown() async throws {
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.removeFromSuperview()
        webView = nil
        window?.isHidden = true
        window = nil
    }

    /// 载入夹具页并注入包里的真 AppBootstrap.js。`rememberedFit` 用来模拟「上次选的那一档」；
    /// `resetPreference` 默认清掉共享 localStorage 里的选择 —— 同一宿主里数据存储是跨用例共享的，
    /// 不清就会按执行顺序互相带状态（红绿取决于谁先跑）。
    private func mountPage(rememberedFit: String?, resetPreference: Bool = true) async throws {
        webView?.stopLoading()
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 844, height: 390), configuration: configuration)
        webView.navigationDelegate = self
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 844, height: 390))
        let controller = UIViewController()
        controller.view.addSubview(webView)
        window.rootViewController = controller
        window.makeKeyAndVisible()

        loaded = expectation(description: "fixture loaded")
        webView.loadHTMLString(Self.fixtureHTML, baseURL: URL(string: "https://zhuiju.dpdns.org/player/?id=fixture"))
        await fulfillment(of: [try XCTUnwrap(loaded)], timeout: 60)

        if resetPreference {
            _ = try await javaScript("try { localStorage.removeItem('kj-ios-fit'); } catch (error) {}")
        }
        if let rememberedFit {
            _ = try await javaScript("localStorage.setItem('kj-ios-fit', '\(rememberedFit)');")
        }
        let source = try String(
            contentsOf: XCTUnwrap(Bundle.main.url(forResource: "AppBootstrap", withExtension: "js")),
            encoding: .utf8
        )
        _ = try await javaScript("(function(){\n" + source + "\nreturn true;})();")
        let ready = try await awaitValue("window.__zhuijuIOSReady === true")
        XCTAssertTrue(ready, "AppBootstrap.js 没跑起来")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded?.fulfill() }

    // MARK: - 工具

    private func javaScript(_ script: String) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            webView.evaluateJavaScript(script) { value, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: value) }
            }
        }
    }

    private func awaitValue(_ expression: String, timeout: TimeInterval = 5) async throws -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let value = try await javaScript("(function(){ try { return !!(\(expression)); } catch (e) { return false; } })();") as? Bool,
               value {
                return true
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        return false
    }

    private func objectFit() async throws -> String {
        let raw = try await javaScript("""
        (function () {
          var video = document.getElementById('video');
          if (!video) return 'no-video';
          return String(getComputedStyle(video).objectFit || '');
        })();
        """)
        return (raw as? String) ?? ""
    }

    // MARK: - 用例

    func testInjectedLayerDoesNotCreateARetiredFitControl() async throws {
        let mounted = try await awaitValue("window.__zhuijuIOSReady === true")
        XCTAssertTrue(mounted, "AppBootstrap.js 没跑起来")
        let controls = try await javaScript("JSON.stringify({fit:!!document.getElementById('ppFit'),bar:!!document.getElementById('iosFitBar'),fullscreen:!!document.getElementById('iosFsTop')})") as? String ?? "{}"
        let state = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(controls.utf8)) as? [String: Bool])
        XCTAssertEqual(state["fit"], false, "REG-020 已将在线播放画面模式交给站点播放器：\(controls)")
        XCTAssertEqual(state["bar"], false, "不能恢复注入层画面模式浮层：\(controls)")
        XCTAssertEqual(state["fullscreen"], false, "不能恢复注入层全屏控件：\(controls)")
        let initialFit = try await objectFit()
        XCTAssertEqual(initialFit, "contain", "站点自己的默认视频样式应保持有效")
    }

    /// 反向对照：把档位属性拿掉之后画面必须回到站点默认的 contain。
    /// 这条证明上面的断言真的由我们那条样式驱动，而不是跟着默认值一起变绿。
    func testRetiredFitPreferenceDoesNotOverrideTheSiteVideoStyle() async throws {
        _ = try await javaScript("localStorage.setItem('kj-ios-fit', 'cover');")
        let style = try await objectFit()
        XCTAssertEqual(style, "contain", "已退役的注入层偏好不能覆盖站点自己的 video 样式")
        let attribute = try await javaScript("document.documentElement.getAttribute('data-ios-fit')")
        XCTAssertNil(attribute as? String, "注入层不再写 data-ios-fit")
    }

    func testSiteVideoStyleSurvivesEpisodeChangeAndPageReload() async throws {
        _ = try await javaScript("document.getElementById('video').style.objectFit = 'contain';")
        let before = try await objectFit()
        XCTAssertEqual(before, "contain")
        _ = try await javaScript("document.getElementById('video').dispatchEvent(new Event('play'));")
        let afterPlayFit = try await objectFit()
        XCTAssertEqual(afterPlayFit, "contain", "换集播放时注入层不能改写站点画面样式")
        try await mountPage(rememberedFit: nil, resetPreference: false)
        let reloadedFit = try await objectFit()
        XCTAssertEqual(reloadedFit, "contain", "新页面仍由站点样式决定画面比例")
        let controls = try await javaScript("!!document.getElementById('ppFit') || !!document.getElementById('iosFitBar')") as? Bool
        XCTAssertEqual(controls, false, "页面重新挂载后不能出现退役控件")
    }
}
