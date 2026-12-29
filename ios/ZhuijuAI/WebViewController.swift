import AVKit
import Darwin
import LinkPresentation
import UniformTypeIdentifiers
import UIKit
import WebKit

final class WebViewController: UIViewController, UIDocumentInteractionControllerDelegate, AVPlayerViewControllerDelegate {
    private enum Site {
        static let defaultHome = URL(string: "https://zhuiju.dpdns.org/")!
        static let host = "zhuiju.dpdns.org"

        /// 出包关卡（XCUITest 截图工作流）要在没有账号、没有公网的模拟器里真点一遍页面。
        /// 起始地址只允许从**测试进程**的环境变量覆盖：正式包是 Release，`#if DEBUG`
        /// 之外读不到这条通道，线上地址永远是 defaultHome。
        static var testHome: URL? {
            #if DEBUG
            guard let raw = ProcessInfo.processInfo.environment["KJ_TEST_HOME_URL"],
                  let url = URL(string: raw) else { return nil }
            return url
            #else
            return nil
            #endif
        }

        static var home: URL { testHome ?? defaultHome }
        static var hostName: String { testHome?.host ?? host }

        /// 单元测试宿主：XCTest 以本 App 为宿主注入（进程里加载了 .xctest 包）。
        /// 宿主自己的 WebView 会在启动后自动加载站点并执行 AppBootstrap.js，其中的
        /// `downloadSync`（页面加载后 800ms）会顺手消费全局「终态只交给网页一次」的事件，
        /// 与同进程里的后台下载集成测试抢同一条队列。单元测试宿主不再自动同步下载事件。
        /// UI 测试的 App 进程不加载 .xctest 包，夹具站也用 `KJ_TEST_HOME_URL`，都不受影响；
        /// 正式包在 `#if DEBUG` 之外恒为 false。
        static var isHostedUnitTest: Bool {
            #if DEBUG
            guard testHome == nil else { return false }
            return Bundle.allBundles.contains { $0.bundleURL.pathExtension == "xctest" }
            #else
            return false
            #endif
        }
    }

    /// 网页通过 WKScriptMessageHandler 发来的动作。0.1.19 起播放器和全屏都归网站自己的播放器，
    /// 这里只剩下载、分享和本地文件这几件事。
    private enum PlayerAction: String {
        /// 网页请求把可播放地址交给系统分享面板（外部播放器 / AirPlay 的入口）。
        case share
        /// 下载一集到沙盒（0.1.19 起不再看 App 登录态，只看地址能不能下载）。
        case download
        /// 批量入队（选集页「一键全集」「从本集往后」「下载已选」都走这条）。
        case downloadBatch
        /// 整部剧暂停 / 继续 / 取消：只动队列，不删除已下载的文件。
        case downloadPause
        case downloadResume
        case downloadCancel
        case cancelDownload
        /// 网页回到前台/刚加载：把后台会话里的最新状态和终态补给它。
        case downloadSync
        /// 下载完成后用系统应用列表打开本地文件。
        case openLocal
        /// 已下载列表点一集：用系统播放器离线播放本地文件。
        case playLocal
        /// 已下载列表「用其他播放器打开」：把本地文件交给系统「打开方式」菜单。
        case openInOtherPlayer
        /// 已下载列表左滑删除：删掉这一集在本地的那个文件（只删这一个）。
        case deleteLocal
        /// 站点播放器进入 / 退出全屏：只切屏幕方向（全屏横屏、退出竖屏），不碰页面几何。
        case playerFullscreen
        /// 设置面板最上方「我的下载」：打开原生离线片库（不加载网页也能用）。
        case myDownloads
        /// 网页点某一集：原生先查这部剧这一集有没有已完成且存在的本地文件，有就离线播。
        case playEpisode
        /// 网页要「已使用」空间：返回下载目录普通文件大小之和与剩余空间。
        case downloadStorage
        case downloadDebugForegroundSession
        case cast
        case castLocal
    }

    /// 系统分享面板里的链接项：声明成标准 URL（`public.url`）并带上链接元数据，
    /// 这样面板认得出它是一条网页/媒体地址，而不是一块纯文本。
    private final class LinkShareItem: NSObject, UIActivityItemSource {
        private let url: URL
        private let title: String

        init(url: URL, title: String) {
            self.url = url
            self.title = title
        }

        func activityViewControllerPlaceholderItem(_ controller: UIActivityViewController) -> Any { url }

        func activityViewController(
            _ controller: UIActivityViewController,
            itemForActivityType type: UIActivity.ActivityType?
        ) -> Any? { url }

        func activityViewControllerLinkMetadata(_ controller: UIActivityViewController) -> LPLinkMetadata? {
            let metadata = LPLinkMetadata()
            metadata.originalURL = url
            metadata.url = url
            if !title.isEmpty { metadata.title = title }
            return metadata
        }
    }

    private final class PlayerBridge: NSObject, WKScriptMessageHandler {
        weak var target: WebViewController?

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            guard let body = message.body as? [String: Any],
                  let action = body["action"] as? String else { return }
            switch action {
            case PlayerAction.share.rawValue:
                target?.presentExternalShare(url: body["url"] as? String, title: body["title"] as? String)
            case PlayerAction.download.rawValue:
                target?.beginDownload(body)
            case PlayerAction.downloadBatch.rawValue:
                target?.beginBatchDownload(body)
            case PlayerAction.downloadPause.rawValue:
                target?.pauseDownloads(showId: body["showId"] as? String)
            case PlayerAction.downloadResume.rawValue:
                target?.resumeDownloads(showId: body["showId"] as? String)
            case PlayerAction.downloadCancel.rawValue:
                target?.cancelDownloads(showId: body["showId"] as? String)
            case PlayerAction.downloadSync.rawValue:
                target?.sendDownloadSyncSettings()
                target?.flushDownloadEvents()
            case PlayerAction.downloadDebugForegroundSession.rawValue:
                #if DEBUG
                let enabled = body["enabled"] as? Bool ?? false
                UserDefaults.standard.set(enabled, forKey: MediaDownloader.debugForegroundSessionKey)
                target?.sendDownloadSyncSettings()
                #endif
            case PlayerAction.cancelDownload.rawValue:
                target?.cancelDownload()
            case PlayerAction.openLocal.rawValue:
                target?.presentLocalFile(path: body["path"] as? String, name: body["name"] as? String)
            case PlayerAction.playLocal.rawValue:
                target?.presentLocalPlayback(path: body["path"] as? String)
            case PlayerAction.openInOtherPlayer.rawValue:
                target?.presentOpenInMenu(path: body["path"] as? String)
            case "deleteDownload":
                target?.deleteDownloadedEpisode(body)
            case PlayerAction.deleteLocal.rawValue:
                target?.deleteLocalFile(path: body["path"] as? String)
            case PlayerAction.myDownloads.rawValue:
                target?.presentDownloadLibrary()
            case PlayerAction.playEpisode.rawValue:
                target?.beginPlayEpisode(body)
            case PlayerAction.downloadStorage.rawValue:
                target?.sendStorageInfo()
            case PlayerAction.cast.rawValue:
                target?.presentCast(body)
            case PlayerAction.castLocal.rawValue:
                target?.presentLocalCast(body)
            case PlayerAction.playerFullscreen.rawValue:
                target?.setPlayerFullscreen(body["on"] as? Bool ?? false)
            default:
                /* 网页可能先上新动作、App 还没跟上：不认识的 action 直接忽略，不能因此崩或卡住。 */
                break
            }
        }
    }

    private let progressView = UIProgressView(progressViewStyle: .bar)
    private let errorContainer = UIView()
    private let errorLabel = UILabel()
    private let retryButton = UIButton(type: .system)
    /// 断网/页面加载失败时的离线入口：不用等网页，直接进原生片库。
    private let offlineLibraryButton = UIButton(type: .system)
    private var progressObservation: NSKeyValueObservation?
    private let downloader = MediaDownloader.shared
    private var lastFailedURL: URL?
    private var safeAreaConstraints: [NSLayoutConstraint] = []
    /// 「打开方式」面板要一直有人持有，否则控制器提前释放，菜单会跟着消失。
    private var documentInteraction: UIDocumentInteractionController?
    /// 用户是在菜单里选了 App，还是把菜单关掉了：只有后者才算“取消”。
    private var sendingToExternalPlayer = false
    private var castController: DLNACastController?
    private var castServer: CastHTTPServer?
    private var castControls: UIView?
    private var castPositionSeconds: Double = 0
    private var airPlayPlayer: AVPlayer?
    private var airPlayTimeObserver: Any?

    /// 站点用它区分「App 内」和浏览器。版本号从包信息里取，别再手写 ——
    /// 0.1.2 到 0.1.5 每版都靠改这一行字符串，一忘就会和包版本对不上。
    static var userAgent: String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
        return "ZhuijuAI/\(version) iOS"
    }

    /// 单元测试宿主判定（详见 `Site.isHostedUnitTest`）：测试也能读到这条。
    static var isHostedUnitTest: Bool { Site.isHostedUnitTest }

    private lazy var webView: WKWebView = {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        if #available(iOS 15.4, *) {
            /* iPhone 的 WKWebView 默认关掉「元素全屏」：站点播放器调 requestFullscreen() 会被拒绝，
               真机上点全屏就像没反应。打开后站点自己的全屏 API 才真正生效，铺满交给 WebKit。 */
            configuration.preferences.isElementFullscreenEnabled = true
        }
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        configuration.applicationNameForUserAgent = WebViewController.userAgent
        if #available(iOS 14.2, *) {
            configuration.allowsPictureInPictureMediaPlayback = true
        }
        let contentController = configuration.userContentController
        let bridge = PlayerBridge()
        bridge.target = self
        contentController.add(bridge, name: "iosPlayer")
        /* 夹具站的 origin 放行变量必须在 AppBootstrap.js 之前落到页面里。
           取值就复用上面 `Site.testHome` 那一条通道：测试没设环境变量时这里什么都不做，
           正式包（Release）读不到环境变量，线上页面照旧只认 zhuiju.dpdns.org。 */
        if let testHome = Site.testHome {
            var origin = "\(testHome.scheme ?? "http")://\(testHome.host ?? "127.0.0.1")"
            if let port = testHome.port { origin += ":\(port)" }
            contentController.addUserScript(WKUserScript(
                source: "window.__zhuijuTestOrigin = '\(origin)';",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            ))
        }
        if let scriptURL = Bundle.main.url(forResource: "AppBootstrap", withExtension: "js"),
           let source = try? String(contentsOf: scriptURL, encoding: .utf8) {
            let script = WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            contentController.addUserScript(script)
        }
        if let hlsURL = Bundle.main.url(forResource: "hls.min", withExtension: "js"),
           let hlsSource = try? String(contentsOf: hlsURL, encoding: .utf8) {
            let script = WKUserScript(source: hlsSource, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            contentController.addUserScript(script)
        }
        if let scriptURL = Bundle.main.url(forResource: "NativeHls", withExtension: "js"),
           let source = try? String(contentsOf: scriptURL, encoding: .utf8) {
            contentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.allowsBackForwardNavigationGestures = true
        // 页面内部自己用 .main 滚动；外层 WKScrollView 不应该再参与滚动。
        // .automatic 会在旋转/键盘弹出时反复调整 contentInset，表现为内容自己漂移。
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceVertical = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.scrollView.backgroundColor = .black
        webView.backgroundColor = .black
        webView.isOpaque = true
        webView.navigationDelegate = self
        webView.uiDelegate = self
        return webView
    }()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.black
        configureLayout()
        configureErrorView()
        observeProgress()
        /* 队列状态变化（进度/终态/暂停/排队）先到界面，再转发给网页。
           批量下载没有逐条的 onFinish，靠这条通道把状态推回去。 */
        MediaDownloader.eventSink = { [weak self] events in
            guard let self = self else { return }
            var finished = false
            for event in events {
                self.sendDownloadEvent(event)
                if let name = event["event"] as? String, name != "progress" { finished = true }
            }
            if finished { self.sendDownloadSnapshot() }
            /* 原生片库和网页用的是同一批事件：这里只广播，不抢 eventSink。 */
            DispatchQueue.main.async {
                NotificationCenter.default.post(name: .downloadLibraryDidChange, object: nil)
            }
        }
        /* 从后台回来时把后台会话的最新进度/终态补到网页上：
           切出去下载时网页是挂起的，收不到 delegate 回调。 */
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(appDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
        loadHome()
        downloader.migrateOldDownloads(playingPath: offlinePlayerController?.currentFilePath ?? localPlayerFileURL?.path)
    }

    @objc private func appDidBecomeActive() {
        /* 单元测试宿主里宿主自己的 UI 不碰下载状态，免得抢走测试要断言的事件。 */
        guard !Self.isHostedUnitTest else { return }
        flushDownloadEvents()
        downloader.migrateOldDownloads(playingPath: offlinePlayerController?.currentFilePath ?? localPlayerFileURL?.path)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        castController?.stop()
        castServer?.stop()
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        .lightContent
    }

    /// 全屏只有两种状态，没有中间态：
    /// 1. 窗口模式（默认）：竖屏，视频留在详情页原来的位置，下面的剧集和简介照常滚动；
    /// 2. 全屏模式：点站点播放器自己的全屏按钮后横屏铺满整块屏幕。
    /// 退出全屏（站点退出按钮或返回）必须回到详情页原位继续播放，所以这里只改屏幕方向，
    /// 不重建页面、不动播放进度，也不碰网页的尺寸和样式。
    private static var playerFullscreenActive = false

    /// 两种状态各自允许的方向：平时只竖屏，全屏只横屏（左右都行，跟着手握方向转）。
    static func interfaceOrientations(forFullscreen fullscreen: Bool) -> UIInterfaceOrientationMask {
        fullscreen ? .landscape : .portrait
    }

    /// 界面和 AppDelegate 共用同一份判断：网页全屏是 WebKit 自己弹的控制器，
    /// 它不看我们 VC 的 supportedInterfaceOrientations，只认 AppDelegate 返回的全局掩码。
    static var supportedOrientations: UIInterfaceOrientationMask {
        /* 原生离线播放器在场：竖屏看列表、横拿自动进全屏（全屏时锁横屏）。
           其他页面仍然是只竖屏。 */
        if offlinePlayerActive {
            if offlineFullscreen { return .landscape }
            if offlineRotationLocked { return .portrait }
            return .allButUpsideDown
        }
        return interfaceOrientations(forFullscreen: playerFullscreenActive)
    }

    /// 离线播放器在场 / 处于全屏 / 刚主动退出全屏（先锁竖屏）。
    static var offlinePlayerActive = false
    static var offlineFullscreen = false
    static var offlineRotationLocked = false
    private weak var offlinePlayerController: OfflinePlayerViewController?

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        Self.supportedOrientations
    }

    override var shouldAutorotate: Bool {
        true
    }

    /// 网页播放器报告全屏状态：进入 → 锁横屏铺满；退出 → 回竖屏，页面与进度保持原样。
    fileprivate func setPlayerFullscreen(_ active: Bool) {
        guard Self.playerFullscreenActive != active else { return }
        Self.playerFullscreenActive = active
        applyOrientation(Self.supportedOrientations)
        /* WebKit 的网页全屏控制器带弹出 / 收起动画，动画期间的方向请求可能被系统拒绝；
           动画结束后再要一次，避免真机上「第一次进全屏还是竖屏」。 */
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self = self, Self.playerFullscreenActive == active else { return }
            self.applyOrientation(Self.supportedOrientations)
        }
    }

    /// 网页的退出事件可能丢（换页、进程被杀）：页面一重新加载就把全屏方向状态复位，
    /// 避免全局掩码一直停在横屏。只动方向，不碰播放器。
    fileprivate func resetPlayerFullscreen() {
        guard Self.playerFullscreenActive else { return }
        setPlayerFullscreen(false)
    }

    /// iOS 16 起可以主动请求旋转；更老的系统只能让系统重新评估一次支持方向。
    private func applyOrientation(_ mask: UIInterfaceOrientationMask) {
        if #available(iOS 16.0, *) {
            setNeedsUpdateOfSupportedInterfaceOrientations()
            guard let scene = view.window?.windowScene else { return }
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
        } else {
            /* iOS 15 没有主动改方向的公开 API：换完掩码后让系统重新问一次。 */
            UIViewController.attemptRotationToDeviceOrientation()
        }
    }

    private func configureLayout() {
        progressView.progressTintColor = UIColor(red: 22.0 / 255.0, green: 224.0 / 255.0, blue: 90.0 / 255.0, alpha: 1)
        progressView.trackTintColor = .clear
        progressView.translatesAutoresizingMaskIntoConstraints = false
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        view.addSubview(progressView)

        safeAreaConstraints = [
            webView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ]
        NSLayoutConstraint.activate(safeAreaConstraints + [
            progressView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progressView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            progressView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            progressView.heightAnchor.constraint(equalToConstant: 2),
        ])
    }

    /// 能交给外部播放器的地址：只有 https 直链。
    /// 明文 http、blob:/data:（MSE 加密流）、以及非 URL 一律返回 nil —— 交给别的 App 也没法播。
    /// 唯一例外是 XCUITest 的受控源：只在测试进程（起始地址被环境变量覆盖）时
    /// 放行 127.0.0.1 的 http，正式包里这条分支永远不成立。
    static func shareableURL(_ raw: String?) -> URL? {
        guard let raw = raw,
              !raw.isEmpty,
              let link = URL(string: raw),
              link.host?.isEmpty == false else { return nil }
        let scheme = link.scheme?.lowercased()
        if scheme == "https" { return link }
        if scheme == "http", Site.testHome != nil, isLoopback(link), isVideoPath(link) { return link }
        return nil
    }

    static func isLoopback(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        return host == "127.0.0.1" || host == "localhost" || host == "::1"
    }

    static func isVideoPath(_ url: URL) -> Bool {
        let path = url.path.lowercased()
        return [".mp4", ".m4v", ".mov", ".mkv", ".ts"].contains { path.hasSuffix($0) }
    }

    /// 外部播放：把直链交给系统分享面板，由用户选已安装的播放器或 AirPlay。
    /// 加密流、blob: 和 DRM 内容在网页侧就已挡掉，这里再挡一次；
    /// 不引入任何第三方 SDK，也不需要用户登录。
    ///
    /// 一个真实边界：面板里出现哪些 App 由系统按「能不能处理 public.url」筛选，
    /// 只声明了视频文件类型（public.movie）的播放器不会出现在这里——
    /// 那类 App 要走「下载后用其他播放器打开」。
    fileprivate func presentExternalShare(url: String?, title: String?) {
        guard let link = Self.shareableURL(url) else { return }
        let presenter = presentedViewController ?? self
        let controller = UIActivityViewController(
            activityItems: [LinkShareItem(url: link, title: title ?? "")],
            applicationActivities: nil
        )
        if let popover = controller.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        }
        presenter.present(controller, animated: true)
    }

    // MARK: - 投屏

    private func presentCast(_ body: [String: Any]) {
        guard UserDefaults.standard.bool(forKey: "kj-ios-cast-local-network-explained") else {
            let explain = UIAlertController(title: "投屏需要本地网络", message: "阿噗影视需要搜索同一 Wi‑Fi 内的电视、盒子或 Macast。继续后系统会询问是否允许访问本地网络。", preferredStyle: .alert)
            explain.addAction(UIAlertAction(title: "暂不", style: .cancel))
            explain.addAction(UIAlertAction(title: "继续", style: .default) { [weak self] _ in
                UserDefaults.standard.set(true, forKey: "kj-ios-cast-local-network-explained")
                self?.showCastDeviceSheet(body)
            })
            (presentedViewController ?? self).present(explain, animated: true)
            return
        }
        showCastDeviceSheet(body)
    }

    private func showCastDeviceSheet(_ body: [String: Any]) {
        let alert = UIAlertController(title: "投屏设备", message: "正在搜索同一 Wi‑Fi 的电视、盒子和 Macast…", preferredStyle: .actionSheet)
        alert.addAction(UIAlertAction(title: "手动添加设备", style: .default) { [weak self] _ in self?.askManualCast(body) })
        alert.addAction(UIAlertAction(title: "使用 AirPlay", style: .default) { [weak self] _ in self?.presentAirPlay(url: body["url"] as? String, positionMs: (body["position"] as? NSNumber)?.int64Value ?? 0, title: body["title"] as? String ?? "视频") })
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        let controller = DLNACastController()
        castController = controller
        controller.onDevices = { [weak self, weak alert] devices in
            guard let self, let alert else { return }
            for device in devices {
                alert.addAction(UIAlertAction(title: device.name, style: .default) { [weak self] _ in self?.startCast(body, device: device) })
            }
            alert.message = devices.isEmpty ? "没有找到设备。请确认手机和电视在同一个 Wi‑Fi；电脑需安装 Macast，也可以手动输入设备 IP。" : "请选择设备"
        }
        controller.discover()
        let presenter = presentedViewController ?? self
        if let popover = alert.popoverPresentationController { popover.sourceView = view; popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1) }
        presenter.present(alert, animated: true)
    }

    private func askManualCast(_ body: [String: Any], localFile: URL? = nil, server: CastHTTPServer? = nil) {
        let alert = UIAlertController(title: "手动添加设备", message: "输入电视或 Macast 的局域网 IP，可选端口。", preferredStyle: .alert)
        alert.addTextField { $0.placeholder = "192.168.1.20:12211" }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "连接", style: .default) { [weak self, weak alert] _ in
            guard let text = alert?.textFields?.first?.text else { return }
            let parts = text.split(separator: ":", maxSplits: 1).map(String.init)
            let port = parts.count > 1 ? Int(parts[1]) ?? 80 : 80
            guard let fallback = DLNAProtocol.manualDevice(host: parts[0], port: port) else { self?.notifyPlayerNotice("请输入同一 Wi‑Fi 内的局域网 IP"); return }
            guard let self else { return }
            let controller = self.castController ?? DLNACastController(); self.castController = controller
            controller.probePorts(host: fallback.location.host ?? parts[0], ports: [port, 12211, 49152, 80, 1400]) { device in
                guard let device else { self.notifyPlayerNotice("没有读到设备描述，设备可能不支持 DLNA，请改用 AirPlay 或确认接收端已启动"); return }
                self.rememberCastDevice(device)
                if let localFile, let server, let host = Self.localIPv4Address(), let url = server.playbackURL(host: host) {
                    controller.onMessage = { [weak self] message in self?.notifyPlayerNotice(message) }
                    controller.onConnected = { [weak self] in self?.showCastControls(title: body["title"] as? String ?? localFile.lastPathComponent, duration: 0) }
                    controller.cast(device: device, url: url, title: body["title"] as? String ?? localFile.lastPathComponent, mime: Self.mimeType(for: localFile))
                } else { self.startCast(body, device: device) }
            }
        })
        (presentedViewController ?? self).present(alert, animated: true)
    }

    private func startCast(_ body: [String: Any], device: DLNADevice) {
        guard let raw = body["url"] as? String, let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { notifyPlayerNotice("当前线路没有可投屏地址"); return }
        let title = body["title"] as? String ?? "视频"
        let position = (body["position"] as? NSNumber)?.int64Value ?? 0
        castPositionSeconds = Double(position) / 1000
        let controller = castController ?? DLNACastController(); castController = controller
        controller.onMessage = { [weak self] message in self?.notifyPlayerNotice(message) }
        controller.onPosition = { [weak self] position, _ in self?.castPositionSeconds = Double(position) / 1000 }
        controller.onConnected = { [weak self] in self?.showCastControls(title: title, duration: (body["duration"] as? NSNumber)?.doubleValue ?? 0) }
        controller.cast(device: device, url: url, title: title, position: position, mime: (body["kind"] as? String) == "hls" ? "application/vnd.apple.mpegurl" : "video/mp4")
    }

    private func presentDownloadedCast(_ item: DownloadLibraryItem) {
        let path = downloader.currentStoredPath(id: item.id.isEmpty ? nil : item.id, showId: item.showId, epKey: item.epKey)
        let raw = path.isEmpty ? item.path : path
        let body: [String: Any] = ["path": raw, "title": item.episodeTitle, "duration": 0]
        guard UserDefaults.standard.bool(forKey: "kj-ios-cast-local-network-explained") else {
            let explain = UIAlertController(title: "投屏需要本地网络", message: "阿噗影视需要搜索同一 Wi‑Fi 内的电视、盒子或 Macast。继续后系统会询问是否允许访问本地网络。", preferredStyle: .alert)
            explain.addAction(UIAlertAction(title: "暂不", style: .cancel))
            explain.addAction(UIAlertAction(title: "继续", style: .default) { [weak self] _ in
                UserDefaults.standard.set(true, forKey: "kj-ios-cast-local-network-explained")
                self?.presentLocalCast(body)
            })
            (presentedViewController ?? self).present(explain, animated: true)
            return
        }
        presentLocalCast(body)
    }

    private func presentLocalCast(_ body: [String: Any]) {
        guard let raw = body["path"] as? String, let fileURL = MediaDownloader.fileURL(forStoredPath: raw),
              isInDownloadDirectory(fileURL), FileManager.default.fileExists(atPath: fileURL.path) else {
            notifyPlayerNotice("本地视频文件不存在或不在下载目录里")
            return
        }
        let server: CastHTTPServer
        do { server = try CastHTTPServer(fileURL: fileURL) }
        catch { notifyPlayerNotice("本地视频文件不可读取"); return }
        castServer?.stop(); castServer = server
        server.onReady = { [weak self] in self?.beginLocalCastDiscovery(body, fileURL: fileURL, server: server) }
        do { try server.start() }
        catch { notifyPlayerNotice("本地投屏服务启动失败，请检查本地网络权限"); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak server] in
            guard let self, let server, server.port == 0 else { return }
            self.notifyPlayerNotice("本地网络权限未开启，无法投屏；请到系统设置允许本地网络")
        }
    }

    private func beginLocalCastDiscovery(_ body: [String: Any], fileURL: URL, server: CastHTTPServer) {
        guard let host = Self.localIPv4Address(), let url = server.playbackURL(host: host) else {
            server.stop(); notifyPlayerNotice("无法获取 Wi‑Fi 地址，请确认手机已连接同一 Wi‑Fi"); return
        }
        let controller = castController ?? DLNACastController(); castController = controller
        controller.onMessage = { [weak self] message in self?.notifyPlayerNotice(message) }
        controller.onPosition = { [weak self] position, _ in self?.castPositionSeconds = Double(position) / 1000 }
        controller.onConnected = { [weak self] in self?.showCastControls(title: body["title"] as? String ?? fileURL.lastPathComponent, duration: (body["duration"] as? NSNumber)?.doubleValue ?? 0) }
        controller.onDevices = { [weak self] devices in
            guard let self else { return }
            let alert = UIAlertController(title: "投放本地视频", message: devices.isEmpty ? "搜索不到设备，请确认同一 Wi‑Fi 并开启 Macast 接收端，或手动添加 IP。" : "选择播放设备", preferredStyle: .actionSheet)
            for device in devices {
                alert.addAction(UIAlertAction(title: device.name, style: .default) { _ in
                    self.rememberCastDevice(device)
                    controller.cast(device: device, url: url, title: body["title"] as? String ?? fileURL.lastPathComponent, position: 0, mime: Self.mimeType(for: fileURL))
                })
            }
            alert.addAction(UIAlertAction(title: "手动添加设备", style: .default) { [weak self] _ in self?.askManualCast(body, localFile: fileURL, server: server) })
            alert.addAction(UIAlertAction(title: "AirPlay…", style: .default) { [weak self] _ in
                guard let self, let ip = Self.localIPv4Address(), let streamURL = server.playbackURL(host: ip) else { return }
                self.presentAirPlay(url: streamURL.absoluteString, positionMs: 0, title: body["title"] as? String ?? fileURL.lastPathComponent)
            })
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in server.stop() })
            if let popover = alert.popoverPresentationController { popover.sourceView = self.view; popover.sourceRect = CGRect(x: self.view.bounds.midX, y: self.view.bounds.midY, width: 1, height: 1) }
            (self.presentedViewController ?? self).present(alert, animated: true)
        }
        controller.discover()
    }

    private static func mimeType(for fileURL: URL) -> String {
        switch fileURL.pathExtension.lowercased() { case "mkv": return "video/x-matroska"; case "mov": return "video/quicktime"; case "m4v": return "video/x-m4v"; case "ts": return "video/mp2t"; default: return "video/mp4" }
    }

    private func rememberCastDevice(_ device: DLNADevice) {
        let record: [String: String] = ["name": device.name, "host": device.location.host ?? "", "port": String(device.location.port ?? 80)]
        var saved = UserDefaults.standard.array(forKey: "kj-ios-cast-devices") as? [[String: String]] ?? []
        saved.removeAll { $0["host"] == record["host"] && $0["port"] == record["port"] }
        saved.insert(record, at: 0)
        UserDefaults.standard.set(Array(saved.prefix(12)), forKey: "kj-ios-cast-devices")
    }

    private static func localIPv4Address() -> String? {
        var addresses: [String] = []
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
        defer { freeifaddrs(ifaddr) }
        for ptr in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let interface = ptr.pointee
            guard interface.ifa_addr.pointee.sa_family == sa_family_t(AF_INET) else { continue }
            let name = String(cString: interface.ifa_name)
            guard name.hasPrefix("en") || name.hasPrefix("bridge") else { continue }
            let address = UnsafeRawPointer(interface.ifa_addr).assumingMemoryBound(to: sockaddr_in.self).pointee.sin_addr
            var host = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            let converted = withUnsafePointer(to: address) { pointer in
                inet_ntop(AF_INET, pointer, &host, socklen_t(host.count))
            }
            if converted != nil {
                let value = String(cString: host)
                if !value.hasPrefix("169.254.") { addresses.append(value) }
            }
        }
        return addresses.first
    }

    private func showCastControls(title: String, duration: Double) {
        let panel = UIView(); panel.backgroundColor = UIColor(white: 0.08, alpha: 0.97); panel.layer.cornerRadius = 14
        let label = UILabel(); label.text = "正在投屏 · \(title)"; label.textColor = .white; label.font = .boldSystemFont(ofSize: 16)
        let buttons = UIStackView(); buttons.axis = .horizontal; buttons.distribution = .fillEqually; buttons.spacing = 8
        func button(_ text: String, action: Selector) -> UIButton { let b = UIButton(type: .system); b.setTitle(text, for: .normal); b.tintColor = .white; b.addTarget(self, action: action, for: .touchUpInside); return b }
        buttons.addArrangedSubview(button("上一集", action: #selector(castPreviousEpisode)))
        buttons.addArrangedSubview(button("播放", action: #selector(castPlay)))
        buttons.addArrangedSubview(button("暂停", action: #selector(castPause)))
        buttons.addArrangedSubview(button("下一集", action: #selector(castNextEpisode)))
        buttons.addArrangedSubview(button("退出投屏", action: #selector(castStop)))
        let slider = UISlider(); slider.minimumValue = 0; slider.maximumValue = Float(max(1, duration)); slider.addTarget(self, action: #selector(castSeek(_:)), for: .valueChanged); slider.accessibilityLabel = "投屏进度"
        castController?.onPosition = { position, total in
            DispatchQueue.main.async {
                slider.maximumValue = Float(max(1, total) / 1000)
                if !slider.isTracking { slider.value = Float(position / 1000) }
            }
        }
        let volume = UISlider(); volume.minimumValue = 0; volume.maximumValue = 100; volume.value = 50; volume.addTarget(self, action: #selector(castVolume(_:)), for: .valueChanged); volume.accessibilityLabel = "电视音量"
        let stack = UIStackView(arrangedSubviews: [label, slider, volume, buttons]); stack.axis = .vertical; stack.spacing = 14; stack.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(stack); panel.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(panel)
        NSLayoutConstraint.activate([panel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20), panel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20), panel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -20), stack.topAnchor.constraint(equalTo: panel.topAnchor, constant: 16), stack.bottomAnchor.constraint(equalTo: panel.bottomAnchor, constant: -16), stack.leadingAnchor.constraint(equalTo: panel.leadingAnchor, constant: 16), stack.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -16)])
        castControls?.removeFromSuperview(); castControls = panel
    }

    @objc private func castPlay() { castController?.play() }
    @objc private func castPause() { castController?.pause() }
    @objc private func castPreviousEpisode() { webView.evaluateJavaScript("(function(){var b=document.querySelector('.ep.on');var p=b&&b.previousElementSibling;if(p&&p.matches('.ep'))p.click();})()", completionHandler: nil) }
    @objc private func castNextEpisode() { webView.evaluateJavaScript("(function(){var b=document.querySelector('.ep.on');var n=b&&b.nextElementSibling;if(n&&n.matches('.ep'))n.click();})()", completionHandler: nil) }
    @objc private func castSeek(_ slider: UISlider) { castController?.seek(milliseconds: Int64(slider.value * 1000)) }
    @objc private func castVolume(_ slider: UISlider) { castController?.setVolume(Int(slider.value)) }
    @objc private func castStop() {
        castController?.stopPlayback(); castController?.onPosition = nil; castServer?.stop(); castServer = nil
        if let observer = airPlayTimeObserver, let item = airPlayPlayer?.currentItem { airPlayPlayer?.removeTimeObserver(observer); airPlayTimeObserver = nil }
        airPlayPlayer?.pause(); airPlayPlayer = nil
        castControls?.removeFromSuperview(); castControls = nil
        let seconds = castPositionSeconds
        webView.evaluateJavaScript("(function(){var v=document.getElementById('video');if(v){v.muted=false;v.currentTime=\(seconds);v.play().catch(function(){});}})()", completionHandler: nil)
    }


    private func presentAirPlay(url rawURL: String? = nil, positionMs: Int64 = 0, title: String = "视频") {
        guard let rawURL, let url = URL(string: rawURL), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
            notifyPlayerNotice("AirPlay 需要当前集的 HTTP/HTTPS 地址")
            return
        }
        let player = AVPlayer(url: url)
        airPlayPlayer = player
        player.seek(to: CMTime(value: positionMs, timescale: 1000))
        let controller = AVPlayerViewController()
        controller.player = player
        controller.delegate = self
        controller.modalPresentationStyle = .fullScreen
        let picker = AVRoutePickerView(frame: .zero)
        picker.tintColor = .white
        picker.activeTintColor = .systemGreen
        picker.prioritizesVideoDevices = true
        picker.translatesAutoresizingMaskIntoConstraints = false
        let panel = UIView()
        panel.backgroundColor = UIColor(white: 0.08, alpha: 0.84)
        panel.layer.cornerRadius = 12
        panel.translatesAutoresizingMaskIntoConstraints = false
        let label = UILabel()
        label.text = "选择 AirPlay 设备"
        label.textColor = .white
        label.font = .boldSystemFont(ofSize: 14)
        label.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(label)
        panel.addSubview(picker)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: panel.leadingAnchor, constant: 10),
            label.centerYAnchor.constraint(equalTo: panel.centerYAnchor),
            picker.leadingAnchor.constraint(equalTo: label.trailingAnchor, constant: 8),
            picker.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -4),
            picker.centerYAnchor.constraint(equalTo: panel.centerYAnchor),
            picker.widthAnchor.constraint(equalToConstant: 44), picker.heightAnchor.constraint(equalToConstant: 44),
            panel.widthAnchor.constraint(equalToConstant: 176), panel.heightAnchor.constraint(equalToConstant: 52)
        ])
        if let overlay = controller.contentOverlayView {
            overlay.addSubview(panel)
            NSLayoutConstraint.activate([
                panel.topAnchor.constraint(equalTo: overlay.safeAreaLayoutGuide.topAnchor, constant: 12),
                panel.trailingAnchor.constraint(equalTo: overlay.trailingAnchor, constant: -14)
            ])
        }
        castControls = panel
        (presentedViewController ?? self).present(controller, animated: true) { player.play() }
        airPlayTimeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 1, preferredTimescale: 600), queue: .main) { [weak self] time in self?.castPositionSeconds = time.seconds }
    }

    @objc private func closeAirPlayPicker() { castControls?.removeFromSuperview(); castControls = nil }

    func playerViewController(_ playerViewController: AVPlayerViewController, willEndFullScreenPresentationWithAnimationCoordinator coordinator: UIViewControllerTransitionCoordinator) {
        castPositionSeconds = playerViewController.player?.currentTime().seconds ?? castPositionSeconds
        playerViewController.player?.pause()
        let seconds = castPositionSeconds
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            guard let self else { return }
            self.webView.evaluateJavaScript("(function(){var v=document.getElementById('video');if(v){v.muted=false;v.currentTime=\(seconds);v.play().catch(function(){});}})()", completionHandler: nil)
        }
    }

    // MARK: - 下载

    /// 当前页面的 origin（scheme://host[:port]/）：下载请求没有带页面来源时，用它当 Referer。
    private func pageOrigin() -> String {
        guard let url = webView.url, let scheme = url.scheme, let host = url.host else { return "" }
        if let port = url.port { return scheme + "://" + host + ":" + String(port) + "/" }
        return scheme + "://" + host + "/"
    }

    /// 网站自己的下载按钮：能认出剧集时统一走下载选线解析，不能认出的旧消息才直下。
    fileprivate func beginDownload(_ body: [String: Any]) {
        let fallbackName = body["name"] as? String ?? "video.mp4"
        let showId = Self.showIdentifier(body)
        let epKey = body["epKey"] as? String ?? ""
        let id = Self.downloadIdentifier(
            explicit: body["id"] as? String,
            showId: showId,
            epKey: epKey,
            name: fallbackName
        )
        let title = (body["title"] as? String) ?? ((body["show"] as? [String: Any])?["title"] as? String) ?? ""
        let episodeLabel = body["epLabel"] as? String ?? ""
        let referer = (body["referer"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? pageOrigin()
        if case .resolveLines(let resolvedShow, let resolvedEp) = DownloadEntryPolicy.route(showId: showId, epKey: epKey) {
            resolveBestDownloadSource(body, showId: resolvedShow, epKey: resolvedEp, id: id,
                                      fallbackName: fallbackName, title: title, episodeLabel: episodeLabel, referer: referer)
            return
        }
        guard let link = Self.shareableURL(body["url"] as? String) else {
            sendDownloadEvent(["event": "failed", "id": id, "reason": "这条线路的地址不能下载"])
            return
        }
        let name = MediaDownloader.fileName(from: link.absoluteString, fallback: fallbackName)
        /* 单集消息也要把「哪部剧、哪一集」交给原生：下载页的格子、我的下载和离线播放都按这两个字段认。 */
        var meta: [String: Any] = body["meta"] as? [String: Any] ?? [:]
        if !showId.isEmpty { meta["showId"] = showId }
        if !epKey.isEmpty { meta["epKey"] = epKey }
        /* 整文件下载也要带和网页一致的 UA / Referer：不然防盗链/UA 白名单的线路直接 403。 */
        if meta["userAgent"] == nil { meta["userAgent"] = MediaDownloader.mediaUserAgent }
        if meta["referer"] == nil || (meta["referer"] as? String ?? "").isEmpty {
            meta["referer"] = pageOrigin()
        }
        if meta["epLabel"] == nil, let label = body["epLabel"] as? String { meta["epLabel"] = label }
        if meta["title"] == nil, let title = (body["show"] as? [String: Any])?["title"] as? String { meta["title"] = title }
        /* HLS 线路要把「这是清单」和页面来源一起带下去：原生据此走分片下载、并带上正确的 Referer。 */
        if let kind = body["kind"] as? String, !kind.isEmpty { meta["kind"] = kind }
        if let referer = body["referer"] as? String, !referer.isEmpty { meta["referer"] = referer }
        if let line = body["line"] as? String { meta["line"] = line }
        if let lineLabel = body["lineLabel"] as? String, !lineLabel.isEmpty { meta["lineLabel"] = lineLabel }
        if let resolvedAt = body["resolvedAt"] as? String { meta["resolvedAt"] = resolvedAt }
        if let refreshAttempted = body["refreshAttempted"] as? String { meta["refreshAttempted"] = refreshAttempted }
        downloader.start(
            id: id,
            url: link,
            name: name,
            meta: meta,
            onProgress: { _, _ in },
            onFinish: { _ in /* 状态由 eventSink + snapshot 统一回传，避免同一条终态投两遍 */ }
        )
        sendDownloadSnapshot()
    }

    /// 网页消息里用来认剧的字段：新版用 showId，旧版放在 show.id / show.title 里。
    static func showIdentifier(_ body: [String: Any]) -> String {
        if let showId = body["showId"] as? String, !showId.isEmpty { return showId }
        if let show = body["show"] as? [String: Any] {
            if let id = show["id"] as? String, !id.isEmpty { return id }
            if let title = show["title"] as? String, !title.isEmpty { return title }
        }
        return ""
    }

    /// 下载任务的稳定 id：同一集重复点下载必须落到同一条记录（续传数据、暂停/继续都按 id 存）。
    /// 优先用网页给的 id，其次「剧号-集号」，再其次文件名，最后才用一次性 UUID。
    static func downloadIdentifier(explicit: String?, showId: String, epKey: String, name: String) -> String {
        if let explicit = explicit, !explicit.isEmpty { return explicit }
        let show = showId.trimmingCharacters(in: .whitespacesAndNewlines)
        let key = epKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if !show.isEmpty, !key.isEmpty { return "dl-\(show)-\(key)" }
        let fileName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !fileName.isEmpty { return "dl-" + fileName }
        return "dl-" + UUID().uuidString
    }

    /// App 原生入口再次按同一排序表重选线路，避免网页单集/旧版请求和批量请求绕过规则。
    private func resolveBestDownloadSource(_ body: [String: Any], showId: String, epKey: String, id: String,
                                           fallbackName: String, title: String, episodeLabel: String, referer: String) {
        DownloadLineResolver.shared.resolve(showId: showId, epKey: epKey, referer: referer) { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure(let error):
                self.sendDownloadEvent(["event": "failed", "id": id, "showId": showId, "epKey": epKey, "reason": error.message])
            case .success(let resolved):
                let baseName = fallbackName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? (title + " " + episodeLabel).trimmingCharacters(in: .whitespacesAndNewlines)
                    : fallbackName
                let name = baseName.isEmpty ? "video.mp4" : baseName
                var item: [String: Any] = [
                    "id": id,
                    "showId": showId,
                    "epKey": epKey,
                    "epLabel": episodeLabel,
                    "title": title,
                    "url": resolved.url.absoluteString,
                    "kind": resolved.kind,
                    "line": resolved.line,
                    "lineLabel": resolved.lineLabel,
                    "referer": referer,
                    "resolvedAt": String(Int(Date().timeIntervalSince1970)),
                    "name": name,
                ]
                if let meta = body["meta"] as? [String: Any] { item["meta"] = meta }
                let show: [String: Any] = ["id": showId, "title": title]
                self.beginBatchDownload(["show": show, "items": [item]])
            }
        }
    }

    /// 批量入队：一条消息带整批选集，原生层负责去重、并发上限和持久化。
    /// 不看登录态（新站没有 App 登录态）；某条缺 id 就按剧号+集号补，绝不整条丢掉。
    fileprivate func beginBatchDownload(_ body: [String: Any]) {
        guard let items = body["items"] as? [[String: Any]], !items.isEmpty else { return }
        let bodyShow = Self.showIdentifier(body)
        var requests: [MediaDownloader.Request] = []
        for item in items {
            let itemName = item["name"] as? String ?? "video.mp4"
            let itemShow = (item["showId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? bodyShow
            let itemEpKey = item["epKey"] as? String ?? ""
            let id = Self.downloadIdentifier(explicit: item["id"] as? String,
                                             showId: itemShow, epKey: itemEpKey, name: itemName)
            guard let link = Self.shareableURL(item["url"] as? String) else {
                sendDownloadEvent(["event": "failed", "id": id, "reason": "这条线路的地址不能下载"])
                continue
            }
            let name = MediaDownloader.fileName(from: link.absoluteString, fallback: itemName)
            var meta: [String: String] = (body["show"] as? [String: Any])?.reduce(into: [:]) { result, pair in
                if let text = pair.value as? String { result[pair.key] = text }
                else if let number = pair.value as? NSNumber { result[pair.key] = number.stringValue }
            } ?? [:]
            meta["showId"] = itemShow.isEmpty ? (meta["id"] ?? "") : itemShow
            meta["epKey"] = itemEpKey
            meta["epLabel"] = (item["epLabel"] as? String) ?? ""
            meta["title"] = (item["title"] as? String) ?? meta["title"] ?? ""
            if let kind = item["kind"] as? String, !kind.isEmpty { meta["kind"] = kind }
            if let line = item["line"] as? String { meta["line"] = line }
            if let lineLabel = item["lineLabel"] as? String, !lineLabel.isEmpty { meta["lineLabel"] = lineLabel }
            if let resolvedAt = item["resolvedAt"] as? String { meta["resolvedAt"] = resolvedAt }
            if let refreshAttempted = item["refreshAttempted"] as? String { meta["refreshAttempted"] = refreshAttempted }
            if let referer = item["referer"] as? String, !referer.isEmpty { meta["referer"] = referer }
            /* UA / Referer 必须和网页播放时一致：片源 CDN 按 UA 拦的线路，下载才能和播放一样过。 */
            if meta["referer"] == nil || (meta["referer"] ?? "").isEmpty {
                meta["referer"] = item["referer"] as? String ?? pageOrigin()
            }
            meta["userAgent"] = MediaDownloader.mediaUserAgent
            requests.append(MediaDownloader.Request(id: id, url: link, name: name, meta: meta))
        }
        if !requests.isEmpty { downloader.enqueue(requests) }
        sendDownloadSnapshot()
    }

    fileprivate func pauseDownloads(showId: String?) {
        guard let showId = showId, !showId.isEmpty else { return }
        downloader.pause(showId: showId)
        sendDownloadSnapshot()
    }

    fileprivate func resumeDownloads(showId: String?) {
        guard let showId = showId, !showId.isEmpty else { return }
        downloader.resume(showId: showId)
        sendDownloadSnapshot()
    }

    fileprivate func cancelDownloads(showId: String?) {
        guard let showId = showId, !showId.isEmpty else { return }
        downloader.cancel(showId: showId)
        sendDownloadSnapshot()
    }

    fileprivate func cancelDownload() {
        downloader.cancel()
        sendDownloadSnapshot()
    }

    /// 把后台会话里的状态补回网页：进度每次都可以重发，完成/失败/取消只发一次。
    func flushDownloadEvents() {
        /* 单元测试宿主里宿主网页的 downloadSync 不能消费事件：同一进程的集成测试
           （BackgroundTransferIntegrationTests）正等着从 eventsForPage() 读到这条终态。 */
        guard !Self.isHostedUnitTest else { return }
        downloader.restore { [weak self] in
            guard let self = self else { return }
            self.sendDownloadSnapshot()
            for event in self.downloader.eventsForPage() {
                self.sendDownloadEvent(event)
            }
            self.sendDownloadSnapshot()
            self.sendStorageInfo()
        }
    }

    /// 「已使用」= 下载目录里所有已下载文件大小之和；剩余空间取系统真实可用容量。
    /// 网页的 navigator.storage.estimate() 在 WKWebView 里恒为 0，不能拿来显示。
    fileprivate func sendStorageInfo() {
        let used = MediaDownloader.downloadedBytesOnDisk()
        let free = DownloadLibraryViewController.freeDiskBytes()
        let payload: [String: Any] = [
            "used": NSNumber(value: used),
            "free": free.map { NSNumber(value: $0) } ?? NSNull(),
        ]
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        let script = "window.__zhuijuStorage && window.__zhuijuStorage(" + text + ");"
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    /// 网页点某一集：只认已完成、文件真的存在、App 内能播的本地文件；
    /// 有就打开离线播放器（播放列表=这部剧所有已下载集，从这一集开始，带在线进度续播）；
    /// 没有（未下载/下载中/失败/文件被删）就回网页走在线播放。
    fileprivate func beginPlayEpisode(_ body: [String: Any]) {
        let showId = (body["showId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let epKey = (body["epKey"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let resumeAt = (body["resumeAt"] as? NSNumber)?.doubleValue ?? 0
        if let (playlist, start) = MediaDownloader.offlinePlaybackTarget(showId: showId, epKey: epKey) {
            NSLog("[OfflineEntry] showId=%@ ep=%@ -> offline index=%d/%d", showId, epKey, start, playlist.episodes.count)
            presentOfflinePlayer(playlist, startIndex: start, resumeAt: resumeAt)
            return
        }
        NSLog("[OfflineEntry] showId=%@ ep=%@ -> online fallback", showId, epKey)
        let showLiteral = Self.javaScriptString(showId)
        let epLiteral = Self.javaScriptString(epKey)
        let script = "window.__zhuijuPlayOnline && window.__zhuijuPlayOnline(\(showLiteral), \(epLiteral));"
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private static func javaScriptString(_ value: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: [value])) ?? Data("[]".utf8)
        let text = String(data: data, encoding: .utf8) ?? "[]"
        return String(text.dropFirst().dropLast())
    }

    private func sendDownloadSyncSettings() {
        #if DEBUG
        let enabled = UserDefaults.standard.bool(forKey: MediaDownloader.debugForegroundSessionKey)
        let enabledLiteral = enabled ? "true" : "false"
        let script = "window.__zhuijuDebugForegroundDownload=true;window.__zhuijuDebugForegroundDownloadEnabled=\(enabledLiteral);window.__zhuijuIOSReady && window.__zhuijuSettingsSync && window.__zhuijuSettingsSync();"
        webView.evaluateJavaScript(script, completionHandler: nil)
        #else
        webView.evaluateJavaScript("window.__zhuijuDebugForegroundDownload=false;", completionHandler: nil)
        #endif
    }

    /// 队列快照：网页侧用它算整剧进度、恢复暂停/排队状态。
    private func sendDownloadSnapshot() {
        let tasks = downloader.snapshotForPage()
        guard JSONSerialization.isValidJSONObject(tasks),
              let data = try? JSONSerialization.data(withJSONObject: tasks),
              let text = String(data: data, encoding: .utf8) else { return }
        let script = "window.__zhuijuDownloads && window.__zhuijuDownloads(\"snapshot\", " + text + ");"
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(script, completionHandler: nil)
        }
        sendStorageInfo()
    }

    /// 把下载好的本地文件交给系统：文件类型（public.movie / public.mpeg-4）是
    /// 播放器 App 能出现在列表里的方式，也是这类 App 唯一合法的入口。
    /// 兼容老网页的删除消息：只删这一集对应的那个文件，记录由网页侧先删。
    /// 路径由下载器按真实下载目录边界校验。
    fileprivate func deleteLocalFile(path: String?) {
        guard let raw = path?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return }
        if !downloader.removeDownloadedFile(at: raw) {
            notifyPlayerNotice("删除本地文件失败，这一集还留着")
        }
    }

    fileprivate func presentLocalPlayback(path: String?) {
        guard let fileURL = MediaDownloader.fileURL(forStoredPath: path) else {
            notifyPlayerNotice("这一集的文件已经不在了，请重新下载")
            return
        }
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            NSLog("playLocal missing: %@", path ?? "")
            notifyPlayerNotice("这一集的文件已经不在了，请重新下载")
            return
        }
        let player = AVPlayer(url: fileURL)
        let controller = AVPlayerViewController()
        controller.player = player
        controller.modalPresentationStyle = .fullScreen
        let presenter = presentedViewController ?? self
        presenter.present(controller, animated: true) { player.play() }
        /* 记住当前在播哪个文件：删除这一集时先停播。 */
        localPlayerController = controller
        localPlayerFileURL = fileURL
        /* TS 分片合成出来的 .ts 文件系统播放器打不开：1.5 秒内没进入播放就收掉播放器，
           提示改用「用其他播放器打开」，不把用户丢在一个黑屏里。 */
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self, weak controller] in
            guard let controller = controller, controller.presentingViewController != nil else { return }
            guard let item = controller.player?.currentItem, item.status == .failed else { return }
            controller.dismiss(animated: true) {
                self?.notifyPlayerNotice("这个格式 App 内播不了，请点「用其他播放器打开」")
            }
        }
    }

    /// 下载器实际落盘的扩展名（MediaDownloader 只接受这五种，别的格式不会被下载成文件）。
    fileprivate static let externalPlayerExtensions: Set<String> = ["mp4", "m4v", "mov", "mkv", "ts"]

    /// 只有下载器真正的落盘目录（Documents/Downloads）里的文件才能交给外部播放器。
    /// 两边都标准化并解析符号链接，再按**完整路径组件**比较：
    /// `.../Documents-evil/x.mp4` 这种同前缀的兄弟目录不算在下载目录里。
    private func isInDownloadDirectory(_ fileURL: URL) -> Bool {
        guard let directory = MediaDownloader.directory() else { return false }
        let root = directory.standardizedFileURL.resolvingSymlinksInPath()
        let target = fileURL.standardizedFileURL.resolvingSymlinksInPath()
        let rootComponents = root.pathComponents
        let targetComponents = target.pathComponents
        guard targetComponents.count > rootComponents.count else { return false }
        return Array(targetComponents.prefix(rootComponents.count)) == rootComponents
    }

    /// 「打开方式」用的系统类型。mp4/m4v/mov 用系统声明好的类型；
    /// mkv/ts 在部分系统上没有声明类型，用同扩展名、conforming 到 public.movie 的动态类型，
    /// 而不是把所有扩展名硬套成 public.movie。只处理下载器实际允许的扩展名，
    /// 取不到类型就返回 nil，由调用方明确提示，不猜别的格式能不能播。
    private func externalPlayerType(for fileURL: URL) -> UTType? {
        let ext = fileURL.pathExtension.lowercased()
        guard Self.externalPlayerExtensions.contains(ext) else { return nil }
        if let declared = UTType(filenameExtension: ext),
           declared.conforms(to: .movie) || declared.conforms(to: .audiovisualContent) {
            return declared
        }
        guard let derived = UTType(tag: ext, tagClass: .filenameExtension, conformingTo: .movie),
              derived.conforms(to: .movie) || derived.conforms(to: .audiovisualContent) else {
            return nil
        }
        return derived
    }

    /// 网页左滑删除一集：先真删本地文件，删成功才取消任务、写墓碑、清记录。
    /// 文件删不掉（被占用、权限、路径越界）就原样保留记录，并把失败回给网页；
    /// 旧实现把文件挪进 .trash，看着删了其实还占空间，失败也当成功。
    /// 当前 App 内离线播放的是哪个文件：删除同一集时要先停播再删文件。
    private weak var localPlayerController: AVPlayerViewController?
    private var localPlayerFileURL: URL?

    fileprivate func deleteDownloadedEpisode(_ body: [String: Any]) {
        let taskId = body["id"] as? String
        let showId = body["showId"] as? String ?? ""
        let epKey = body["epKey"] as? String ?? ""
        let fileURL = body["path"] as? String
        /* 删除请求代次（跨页面重载不复用的 token，原样回传）：网页靠它认出迟到的成功回执只对应当时那条旧记录。 */
        let deleteGen = body["deleteGen"] as? String ?? ""
        /* 删的就是正在播的那一集：先停播，否则播放器还占着文件，删了也白删。 */
        if let target = MediaDownloader.fileURL(forStoredPath: fileURL) {
            stopLocalPlayback(of: target)
        }
        guard downloader.removeDownloadedFile(at: fileURL) else {
            sendDeleteResult(ok: false, id: taskId, showId: showId, epKey: epKey,
                             reason: "删除本地文件失败，这一集还留在下载列表里",
                             record: downloadRecord(id: taskId, showId: showId, epKey: epKey), deleteGen: deleteGen)
            sendDownloadSnapshot()
            return
        }
        downloader.deleteEpisode(id: taskId, showId: showId, epKey: epKey)
        sendDownloadSnapshot()
        sendDeleteResult(ok: true, id: taskId, showId: showId, epKey: epKey, reason: "", record: nil, deleteGen: deleteGen)
    }

    /// 原生「我的下载」：设置面板最上方的入口和断网页的入口都走这里。
    /// 片库不读网页状态，飞行模式下也能按剧看全库、离线播放、分享单集。
    fileprivate func presentDownloadLibrary() {
        let library = DownloadLibraryViewController(downloader: downloader)
        /* 播放和停播仍交给本类：它已经管着离线播放器的生命周期（同一集删之前先停播）。 */
        library.onPlay = { [weak self] playlist, startIndex in
            self?.presentOfflinePlayer(playlist, startIndex: startIndex)
        }
        library.onCast = { [weak self] item in
            self?.presentDownloadedCast(item)
        }
        library.onStopPlayback = { [weak self] path in
            self?.stopLibraryPlayback(path: path)
        }
        let navigation = UINavigationController(rootViewController: library)
        navigation.modalPresentationStyle = .fullScreen
        navigation.overrideUserInterfaceStyle = .dark
        (presentedViewController ?? self).present(navigation, animated: true)
    }

    // MARK: - 离线播放器

    /// 真正的离线播放：片源是本机已下载完成的文件，控件和在线播放同一套。
    /// 方向只在这里统一切，其他页面（网页、片库）始终只竖屏。
    fileprivate func presentOfflinePlayer(_ playlist: OfflinePlaylist, startIndex: Int, resumeAt: Double = 0) {
        guard !playlist.episodes.isEmpty else {
            notifyPlayerNotice("这一部剧还没有下载完成的集")
            return
        }
        let player = OfflinePlayerViewController(playlist: playlist, startIndex: startIndex, resumeAt: resumeAt)
        player.owner = self
        /* 离线播的进度同步回在线那份（localStorage kj-progress + 登录时服务端），下次在线续播不从头。 */
        player.onProgress = { [weak self] showId, epKey, position, duration in
            self?.syncOfflineProgress(showId: showId, epKey: epKey, position: position, duration: duration)
        }
        Self.offlinePlayerActive = true
        Self.offlineFullscreen = false
        Self.offlineRotationLocked = false
        player.onFullscreenChange = { [weak self] fullscreen, explicit in
            Self.offlineFullscreen = fullscreen
            /* 只有用户自己点「退出全屏」才锁竖屏；旋转导致的切换不反向抢方向。 */
            Self.offlineRotationLocked = explicit && !fullscreen
            self?.applyOfflineOrientation()
        }
        player.onClose = { [weak self] in
            self?.finishOfflinePlayer()
        }
        offlinePlayerController = player
        (presentedViewController ?? self).present(player, animated: true)
    }

    /// 离线播放进度写回网页：在线播放下次打开同一集从同一位置续播。
    private func syncOfflineProgress(showId: String, epKey: String, position: Double, duration: Double) {
        guard !showId.isEmpty, !epKey.isEmpty, position.isFinite, position >= 0 else { return }
        let payload: [String: Any] = [
            "showId": showId, "epKey": epKey,
            "position": NSNumber(value: position),
            "duration": NSNumber(value: duration.isFinite ? duration : 0),
        ]
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        let script = "window.__zhuijuOfflineProgress && window.__zhuijuOfflineProgress(" + text + ");"
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    /// 离线播放器收回：方向状态全部复位，回到只竖屏。
    fileprivate func finishOfflinePlayer() {
        Self.offlinePlayerActive = false
        Self.offlineFullscreen = false
        Self.offlineRotationLocked = false
        offlinePlayerController = nil
        applyOfflineOrientation()
    }

    /// 设备真的回到竖屏了，放开自动旋转（否则手还横着会立刻又进全屏）。
    func unlockOfflineRotation() {
        guard Self.offlineRotationLocked else { return }
        Self.offlineRotationLocked = false
        applyOfflineOrientation()
    }

    private func applyOfflineOrientation() {
        if #available(iOS 16.0, *) {
            setNeedsUpdateOfSupportedInterfaceOrientations()
            let mask = Self.supportedOrientations
            view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
        } else {
            UIViewController.attemptRotationToDeviceOrientation()
        }
    }

    /// 片库删文件前停播：只处理路径真的指向同一个文件的情况。
    fileprivate func stopLibraryPlayback(path: String?) {
        guard let fileURL = MediaDownloader.fileURL(forStoredPath: path) else { return }
        stopLocalPlayback(of: fileURL)
        offlinePlayerController?.stopIfPlaying(fileURL)
    }

    /// 停掉正在播的这个离线文件：只处理同一个文件，别的播放页面不动。
    private func stopLocalPlayback(of fileURL: URL) {
        guard let controller = localPlayerController, let playing = localPlayerFileURL else { return }
        guard playing.standardizedFileURL.path == fileURL.standardizedFileURL.path else { return }
        controller.player?.pause()
        if controller.presentingViewController != nil {
            controller.dismiss(animated: false, completion: nil)
        }
        localPlayerController = nil
        localPlayerFileURL = nil
    }

    /// 这一集在原生快照里的样子：删除失败时网页靠它把片库那一行放回列表。
    private func downloadRecord(id: String?, showId: String, epKey: String) -> [String: Any]? {
        return downloader.snapshotForPage().first { entry in
            let sameId = !(id ?? "").isEmpty && (entry["id"] as? String) == id
            let sameEpisode = !showId.isEmpty && !epKey.isEmpty
                && (entry["showId"] as? String) == showId && (entry["epKey"] as? String) == epKey
            return sameId || sameEpisode
        }
    }

    /// 删除结果回给网页：成功才让那一行消失；失败时网页清掉自己的墓碑，把这一行放回去。
    private func sendDeleteResult(ok: Bool, id: String?, showId: String, epKey: String, reason: String, record: [String: Any]?, deleteGen: String) {
        var payload: [String: Any] = [
            "ok": ok,
            "id": id ?? "",
            "showId": showId,
            "epKey": epKey,
            "reason": reason,
            "deleteGen": deleteGen,
        ]
        if let record = record {
            payload["path"] = record["path"] ?? ""
            payload["name"] = record["name"] ?? ""
            payload["size"] = record["size"] ?? 0
            payload["title"] = record["title"] ?? ""
            payload["epLabel"] = record["epLabel"] ?? ""
        }
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        let script = "window.__zhuijuDownloads && window.__zhuijuDownloads(\"deleteResult\", " + text + ");"
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    /// 已完成的一集交给系统「打开方式」菜单（UIDocumentInteractionController）。
    /// 系统会把本地文件复制进用户选中的播放器，不需要后台服务，也不给别的 App 传我们读不到的 file 地址。
    /// 下载中 / 未完成的集网页侧不会给入口；这里再挡一次缺文件、路径越界、格式不支持
    /// 和没有可接收 App 的情况。
    fileprivate func presentOpenInMenu(path: String?) {
        let raw = path?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !raw.isEmpty else {
            notifyPlayerNotice("这一集还没有下载完成")
            return
        }
        let fileURL = MediaDownloader.fileURL(forStoredPath: raw)
        guard let fileURL = fileURL, isInDownloadDirectory(fileURL) else {
            notifyPlayerNotice("这个文件不在 App 的下载目录里")
            return
        }
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDirectory),
              !isDirectory.boolValue else {
            notifyPlayerNotice("这一集的文件已经不在了，请重新下载")
            return
        }
        guard let type = externalPlayerType(for: fileURL) else {
            notifyPlayerNotice("这个格式不能交给其他播放器，请用 App 内播放")
            return
        }
        /* 上一次的菜单没关干净：先收起来，避免同时挂两个控制器。 */
        if let current = documentInteraction {
            current.dismissMenu(animated: false)
            documentInteraction = nil
        }
        sendingToExternalPlayer = false
        let controller = UIDocumentInteractionController(url: fileURL)
        /* 类型来自系统声明或按扩展名派生的 conforming 类型；mkv/ts 能不能出现在某个播放器的菜单里
           取决于那个 App 自己声明的类型，真机未验证。 */
        controller.uti = type.identifier
        controller.delegate = self
        documentInteraction = controller
        /* iPad 上这是 popover，必须给锚点；放屏幕中间的小矩形，iPhone 会忽略。 */
        let anchor = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        let presented = controller.presentOpenInMenu(from: anchor, in: view, animated: true)
        if !presented {
            documentInteraction = nil
            notifyPlayerNotice("没有找到能打开这个视频的播放器")
        }
    }

    func documentInteractionController(
        _ controller: UIDocumentInteractionController,
        willBeginSendingToApplication bundleIdentifier: String?
    ) {
        sendingToExternalPlayer = true
    }

    func documentInteractionControllerDidDismissOpenInMenu(_ controller: UIDocumentInteractionController) {
        let cancelled = !sendingToExternalPlayer
        sendingToExternalPlayer = false
        if documentInteraction === controller { documentInteraction = nil }
        /* 选了 App 就直接切过去了，不用再弹提示；把菜单关掉才告诉用户「已取消」。 */
        if cancelled { notifyPlayerNotice("已取消") }
    }

    /// 原生把「打开方式」的结果告诉网页：网页侧用同一个 toast 显示。
    private func notifyPlayerNotice(_ message: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [message]),
              let text = String(data: data, encoding: .utf8) else { return }
        /* [message] 序列化成 ["..."]，去掉两端方括号就是给 JS 的字符串字面量。 */
        let quoted = String(text.dropFirst().dropLast())
        /* 这里要用 Swift 插值把转义后的字符串字面量拼进去；不插值直接写字面量的话，网页读到的是未定义变量，提示永远不会显示。 */
        let script = "window.__zhuijuPlayerNotice && window.__zhuijuPlayerNotice(\(quoted));"
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    fileprivate func presentLocalFile(path: String?, name: String?) {
        guard let fileURL = MediaDownloader.fileURL(forStoredPath: path) else { return }
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        let presenter = presentedViewController ?? self
        let controller = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
        if let popover = controller.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        }
        presenter.present(controller, animated: true)
    }

    /// 回传给网页的下载事件（网页里的 `window.__zhuijuDownload`）。
    private func sendDownloadEvent(_ payload: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        let script = "window.__zhuijuDownload && window.__zhuijuDownload(\(text));"
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private func configureErrorView() {
        errorContainer.backgroundColor = UIColor.black
        errorContainer.isHidden = true
        errorContainer.translatesAutoresizingMaskIntoConstraints = false

        errorLabel.text = "页面加载失败，请检查网络后重试"
        errorLabel.textColor = .white
        errorLabel.font = .preferredFont(forTextStyle: .body)
        errorLabel.numberOfLines = 0
        errorLabel.textAlignment = .center
        errorLabel.translatesAutoresizingMaskIntoConstraints = false

        retryButton.setTitle("重新加载", for: .normal)
        retryButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        retryButton.addTarget(self, action: #selector(retry), for: .touchUpInside)
        retryButton.translatesAutoresizingMaskIntoConstraints = false

        offlineLibraryButton.setTitle("我的下载（离线可用）", for: .normal)
        offlineLibraryButton.titleLabel?.font = .preferredFont(forTextStyle: .subheadline)
        offlineLibraryButton.addTarget(self, action: #selector(openOfflineLibrary), for: .touchUpInside)
        offlineLibraryButton.translatesAutoresizingMaskIntoConstraints = false

        errorContainer.addSubview(errorLabel)
        errorContainer.addSubview(retryButton)
        errorContainer.addSubview(offlineLibraryButton)
        view.addSubview(errorContainer)
        NSLayoutConstraint.activate([
            errorContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            errorContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            errorContainer.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            errorContainer.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            errorLabel.centerXAnchor.constraint(equalTo: errorContainer.centerXAnchor),
            errorLabel.centerYAnchor.constraint(equalTo: errorContainer.centerYAnchor, constant: -24),
            errorLabel.leadingAnchor.constraint(greaterThanOrEqualTo: errorContainer.leadingAnchor, constant: 32),
            errorLabel.trailingAnchor.constraint(lessThanOrEqualTo: errorContainer.trailingAnchor, constant: -32),
            retryButton.centerXAnchor.constraint(equalTo: errorContainer.centerXAnchor),
            retryButton.topAnchor.constraint(equalTo: errorLabel.bottomAnchor, constant: 20),
            offlineLibraryButton.centerXAnchor.constraint(equalTo: errorContainer.centerXAnchor),
            offlineLibraryButton.topAnchor.constraint(equalTo: retryButton.bottomAnchor, constant: 12),
        ])
    }

    private func observeProgress() {
        progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] webView, _ in
            let progress = Float(webView.estimatedProgress)
            self?.progressView.setProgress(progress, animated: true)
            self?.progressView.isHidden = progress >= 1
        }
    }

    private func loadHome() {
        lastFailedURL = nil
        errorContainer.isHidden = true
        /* 单元测试宿主不需要联网加载线上站点的页面外壳（避免网络时序拖慢/干扰同进程测试）。 */
        if Self.isHostedUnitTest {
            webView.loadHTMLString("<!doctype html><html><body></body></html>", baseURL: nil)
            return
        }
        webView.load(URLRequest(url: Site.home))
    }

    @objc private func retry() {
        let url = lastFailedURL ?? webView.url ?? Site.home
        errorContainer.isHidden = true
        webView.load(URLRequest(url: url))
    }

    /// 页面加载不出来（飞行模式）时也能进「我的下载」：这条入口完全走原生。
    @objc private func openOfflineLibrary() {
        presentDownloadLibrary()
    }

    private func showError(_ error: Error) {
        let code = (error as NSError).code
        if ((error as NSError).domain == NSURLErrorDomain && code == NSURLErrorCancelled)
            || ((error as NSError).domain == "WebKitErrorDomain" && code == 102) {
            return
        }
        errorLabel.text = "页面加载失败，请检查网络后重试"
        errorContainer.isHidden = false
    }

    private func isSite(_ url: URL?) -> Bool {
        guard let url, url.user == nil, url.password == nil else { return false }
        if let testHome = Site.testHome, url.host?.lowercased() == testHome.host?.lowercased() {
            /* 测试夹具站是同机 http 服务：只放行它自己的 host，其它照样拦。 */
            return url.port == testHome.port
        }
        guard url.scheme?.lowercased() == "https" else { return false }
        return url.host?.lowercased() == Site.host && (url.port == nil || url.port == 443)
    }

    private func openExternally(_ url: URL) {
        guard let scheme = url.scheme?.lowercased() else { return }
        if scheme == "https" || scheme == "mailto" || scheme == "tel" {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    }

    private func presentJavaScriptPrompt(
        title: String,
        message: String,
        defaultText: String?,
        completion: @escaping (String?) -> Void
    ) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = defaultText
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completion(nil) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in
            completion(alert.textFields?.first?.text ?? "")
        })
        present(alert, animated: true)
    }
}

extension WebViewController: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        if let frame = navigationAction.targetFrame, !frame.isMainFrame {
            decisionHandler(.allow)
            return
        }
        if navigationAction.targetFrame == nil {
            if isSite(url) {
                webView.load(navigationAction.request)
            } else if navigationAction.navigationType == .linkActivated {
                openExternally(url)
            }
            decisionHandler(.cancel)
            return
        }
        if isSite(url) {
            decisionHandler(.allow)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if navigationAction.navigationType == .linkActivated
            && (scheme == "https" || scheme == "mailto" || scheme == "tel") {
            openExternally(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        errorContainer.isHidden = true
        /* 换页之后网页已经不在全屏，end 事件可能永远不来：这里兜底回竖屏。 */
        resetPlayerFullscreen()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        errorContainer.isHidden = true
        progressView.isHidden = true
        captureMediaUserAgent(from: webView)
        sendStorageInfo()
    }

    /// 把网页真实的 `navigator.userAgent` 交给原生下载器。
    /// 片源 CDN 经常按 UA 放行/拒绝：网页能播、下载却 403，根因就是下载请求发的不是浏览器 UA。
    /// 这里取网页自己的 UA（系统 Safari UA + 我们追加的 App 令牌），下载和播放才是同一种客户端。
    private func captureMediaUserAgent(from webView: WKWebView) {
        webView.evaluateJavaScript("navigator.userAgent") { value, _ in
            guard let ua = value as? String, ua.contains("Mozilla/") else { return }
            MediaDownloader.mediaUserAgent = ua
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        lastFailedURL = failingURL(from: error) ?? webView.url
        showError(error)
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        lastFailedURL = failingURL(from: error) ?? webView.url
        showError(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        lastFailedURL = webView.url
        /* 网页进程都没了，页内状态一起消失：方向也要跟着复位。 */
        resetPlayerFullscreen()
        webView.reload()
    }

    private func failingURL(from error: Error) -> URL? {
        (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL
    }
}

extension WebViewController: WKUIDelegate {
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url, isSite(url) {
            webView.load(navigationAction.request)
        } else if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url {
            openExternally(url)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = UIAlertController(title: "提示", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = UIAlertController(title: "提示", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        presentJavaScriptPrompt(title: "输入", message: prompt, defaultText: defaultText, completion: completionHandler)
    }
}
