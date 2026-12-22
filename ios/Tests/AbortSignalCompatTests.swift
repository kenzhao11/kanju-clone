import XCTest
import WebKit

@MainActor
final class AbortSignalCompatTests: XCTestCase {
    func testAbortSignalAnyPolyfillCombinesSignalsInWebKit() async throws {
        let configuration = WKWebViewConfiguration()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        let loaded = expectation(description: "blank document loaded")
        let delegate = NavigationWaiter(loaded: loaded)
        webView.navigationDelegate = delegate
        webView.loadHTMLString("<html><body></body></html>", baseURL: URL(string: "https://zhuiju.dpdns.org/"))
        await fulfillment(of: [loaded], timeout: 30)
        let script = """
        (function(){
          var Signal = AbortSignal, Controller = AbortController;
          Signal.any = function(signals) {
            var c = new Controller(), list = Array.from(signals || []), listeners = [];
            function stop() { listeners.forEach(function(x){ try{x[0].removeEventListener('abort',x[1]);}catch(e){} }); listeners=[]; }
            for (var i=0;i<list.length;i++) if (list[i] && list[i].aborted) { try{c.abort(list[i].reason);}catch(e){c.abort();} return c.signal; }
            list.forEach(function(s){ if(!s || !s.addEventListener)return; var f=function(){stop();try{c.abort(s.reason);}catch(e){c.abort();}};listeners.push([s,f]);s.addEventListener('abort',f,{once:true}); });
            return c.signal;
          };
          var a=new Controller(), b=new Controller(), combined=Signal.any([a.signal,b.signal]);
          b.abort('timeout');
          return combined.aborted && combined.reason === 'timeout';
        })()
        """
        let value = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Any?, Error>) in
            webView.evaluateJavaScript(script) { value, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: value) }
            }
        }
        XCTAssertEqual(value as? Bool, true)
        webView.navigationDelegate = nil
    }
}

@MainActor
private final class NavigationWaiter: NSObject, WKNavigationDelegate {
    private let loaded: XCTestExpectation
    init(loaded: XCTestExpectation) { self.loaded = loaded }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded.fulfill() }
}
