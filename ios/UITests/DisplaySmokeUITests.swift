import XCTest

/// 出包关卡：在模拟器里**启动真 App**、真点页面、逐张截图。
///
/// 和 `ios/Tests/` 里那些用例的分工：那边是「注入层逻辑 + 真 WKWebView」，这里是
/// 「原生外壳 + 起始地址 + 旋转 + 下载桥 + 设置面板」整条链路，而且每一步都留下
/// `XCUIScreen.main.screenshot()`（`lifetime = .keepAlways`，由 workflow 导出 PNG 上传）。
///
/// 页面来自同机受控夹具站（`ios/UITests/Fixtures/fixture_server.py`，端口 8765）：
/// 没有账号、不连公网，但片源是真的 mp4 —— 截图里必须有画面，不接受空白。
///
/// 起始地址通过 `KJ_TEST_HOME_URL` 传给 App（只在 Debug 构建里读，见 `KJTestLaunch.swift`）。
///
/// REG-020 / REG-024 之后，画面模式属于站点播放器，全屏改道到系统原生视频播放器。
/// 本文件分别验证站点三档画面模式、真实时间轴、真实下载入队、原生全屏横竖屏往返，
/// 先断言后截图；任何一步失败都先留诊断截图和可访问性树。
@MainActor
final class DisplaySmokeUITests: XCTestCase {
    private let fixtureBase = "http://127.0.0.1:8765"
    private let playerPath = "/player/index.html?id=demo&ep=19"

    private func launchApp() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["KJ_TEST_HOME_URL"] = fixtureBase + playerPath
        app.launch()
        app.activate()
        return app
    }

    /// 每一步都留一张原图：名字固定、有序号，导出后就是 `01-playing.png` 这种。
    private func attachScreenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// 失败现场：诊断图 + 可访问性树 + 当前方向。diagnostic-* 不是必需图，只用于定位。
    private func attachDiagnostics(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "diagnostic-" + name
        shot.lifetime = .keepAlways
        add(shot)
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "diagnostic-tree-" + name
        tree.lifetime = .keepAlways
        add(tree)
        let orientation = XCTAttachment(string: "orientation=\(String(describing: XCUIDevice.shared.orientation))")
        orientation.name = "diagnostic-orientation-" + name
        orientation.lifetime = .keepAlways
        add(orientation)
    }

    private func fail(_ message: String, _ diagnostic: String, _ app: XCUIApplication) {
        attachDiagnostics(app, name: diagnostic)
        XCTFail(message)
    }

    /// 网页里的按钮：只按 **button role** 找（`.any` 会把文本节点/隐藏面板里的节点也算上，
    /// 44292507284 的批量那一步就是这么点错的）。exact 用 aria-label 精确匹配，
    /// dynamic 用 CONTAINS 匹配运行态文案（画面模式：默认/拉伸/平铺）。
    private func webButton(_ app: XCUIApplication, labels: [String], exact: Bool = false,
                           timeout: TimeInterval = 15) -> XCUIElement? {
        let buttons = app.buttons
        let predicates = labels.map { label in
            NSPredicate(format: exact ? "label == %@" : "label CONTAINS %@", label)
        }
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            for predicate in predicates {
                let candidate = buttons.matching(predicate).firstMatch
                if candidate.exists && candidate.isHittable { return candidate }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return nil
    }

    /// 原生视频全屏会盖住页面按钮，但页面 DOM 仍应把「全屏播放」改成「退出全屏」。
    /// 这里只确认状态已经出现，不要求被系统播放器盖住的页面按钮可点。
    private func webButtonPresent(_ app: XCUIApplication, label: String,
                                  timeout: TimeInterval = 15) -> Bool {
        app.buttons[label].waitForExistence(timeout: timeout)
    }

    /// 下载页的格子带「集名 + 状态」；原播放页那个纯「第19集」选集按钮不能误点。
    private func downloadCell(_ app: XCUIApplication, episode: String,
                              timeout: TimeInterval = 20) -> XCUIElement? {
        let predicate = NSPredicate(format: "label BEGINSWITH %@ AND label != %@", episode + " ", episode)
        let candidate = app.buttons.matching(predicate).firstMatch
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if candidate.exists && candidate.isHittable { return candidate }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return nil
    }

    private func requireButton(_ app: XCUIApplication, labels: [String], exact: Bool = false,
                               what: String, timeout: TimeInterval = 15) -> XCUIElement? {
        guard let element = webButton(app, labels: labels, exact: exact, timeout: timeout) else {
            fail("页面上找不到「\(labels.joined(separator: " / "))」（\(what)）", "missing-" + what, app)
            return nil
        }
        return element
    }

    /// 一次性拍下网页可访问性树（逐条 `element(boundBy:)` 在 DOM 变化时会抛
    /// 「No matches found for Element at index N」，那是探针自己的脆弱，不是产品问题）。
    private func labelTexts(_ app: XCUIApplication) -> [String] {
        let web = app.webViews.firstMatch
        guard web.exists, let snapshot = try? web.snapshot() else { return [] }
        var texts: [String] = []
        func walk(_ node: XCUIElementSnapshot) {
            texts.append([node.label, node.value as? String ?? "", node.identifier].joined(separator: " | "))
            for child in node.children { walk(child) }
        }
        walk(snapshot)
        return texts
    }

    private func waitForLabel(_ app: XCUIApplication, timeout: TimeInterval,
                              _ accept: (String) -> Bool) -> String? {
        guard app.webViews.firstMatch.waitForExistence(timeout: timeout) else { return nil }
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            for text in labelTexts(app) where accept(text) { return text }
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        }
        return nil
    }

    /// REG-020 之后画面模式属于站点播放器。选择后必须等站点按钮显示新档位，
    /// 不能只点一下菜单就当成已经生效。
    private func chooseFit(_ app: XCUIApplication, mode: String) -> Bool {
        guard let fit = webButton(app, labels: ["画面模式"], timeout: 10) else { return false }
        fit.tap()
        guard let option = webButton(app, labels: ["画面" + mode], exact: true, timeout: 10) else {
            return false
        }
        option.tap()
        return webButton(app, labels: ["画面模式 " + mode], exact: true, timeout: 10) != nil
    }

    private func waitForOrientation(_ app: XCUIApplication, landscape: Bool,
                                    timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            let frame = app.windows.firstMatch.frame
            if frame.width > 0 && frame.height > 0,
               (frame.width > frame.height) == landscape { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    /// REG-024：站点全屏改道到系统原生视频播放器。进入时看真实横屏和页面状态，
    /// 不用被系统播放器盖住的页面按钮来冒充“没进入全屏”。
    private func enterNativeVideoFullscreen(_ app: XCUIApplication, what: String) -> Bool {
        guard let full = requireButton(app, labels: ["全屏播放", "全屏"], exact: true,
                                       what: what, timeout: 20) else { return false }
        full.tap()
        guard waitForOrientation(app, landscape: true, timeout: 30) else {
            fail("点了全屏后系统画面没有转成横屏", what + "-landscape", app)
            return false
        }
        guard webButtonPresent(app, label: "退出全屏", timeout: 15) else {
            fail("原生全屏已经开始，但站点全屏按钮状态没有切到「退出全屏」", what + "-state", app)
            return false
        }
        return true
    }

    /// 用系统原生视频播放器的真实退出手势离开全屏；不能调用页面 API 绕过用户路径。
    private func exitNativeVideoFullscreen(_ app: XCUIApplication) -> Bool {
        if waitForOrientation(app, landscape: false, timeout: 1) { return true }
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).tap()
        for label in ["完成", "Done"] {
            let done = app.buttons[label]
            if done.exists && done.isHittable {
                done.tap()
                if waitForOrientation(app, landscape: false, timeout: 15) { return true }
            }
        }
        for _ in 1...2 {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.18))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.82))
            start.press(forDuration: 0.1, thenDragTo: end)
            if waitForOrientation(app, landscape: false, timeout: 15) { return true }
        }
        return false
    }

    // MARK: - 主链路：播放 → 下载本集 → 站点三档画面模式 → 原生全屏 → 设置

    func testTheAppPlaysDownloadsAndShootsEveryFitMode() {
        let app = launchApp()

        // 01 播放：点夹具页自己的播放按钮，视频真的开始播（控制栏变成「暂停」）
        let play = requireButton(app, labels: ["开始播放测试片"], exact: true,
                                 what: "fixture-play", timeout: 60)
        guard play != nil else { return }
        play!.tap()
        // 「播放 / 暂停」是常驻 aria-label，不能当播放证据；看真时间轴从 0:00 走到 0:0N。
        let playing = waitForLabel(app, timeout: 30) { text in
            text.range(of: #"\b00:0[0-9] / 00:0[0-9]\b"#, options: .regularExpression) != nil
                && !text.contains("00:00 /")
        }
        if playing == nil {
            fail("点了播放之后视频没有真的开始（时间轴没有走动）", "playing-not-started", app)
            return
        }
        attachScreenshot("01-playing")

        // 让受控片源停在暂停态，站点自己的画面模式菜单保持可操作。
        if let pause = webButton(app, labels: ["播放 / 暂停"], exact: true, timeout: 10) {
            pause.tap()
            _ = webButton(app, labels: ["播放"], exact: true, timeout: 8)
        }
        guard chooseFit(app, mode: "默认") else {
            fail("站点播放器不能切回默认画面模式", "fit-not-default", app)
            return
        }

        // 02 新版下载页：剧名旁的下载入口打开单集网格。
        let download = requireButton(app, labels: ["下载"], exact: false, what: "title-download")
        guard download != nil else { return }
        download!.tap()
        // 第 19 集已由 BatchDownloadSmokeUITests 真实下载；同一模拟器的 App 数据跨用例保留，
        // 再点会按已下载记录直接打开本地播放器。这里用本用例独占的第 23 集，仍然走真实下载队列。
        let episode = downloadCell(app, episode: "第23集", timeout: 30)
        guard episode != nil else { return }
        attachScreenshot("02-download-page")
        episode!.tap()
        guard let downloads = requireButton(app, labels: ["查看下载列表"], exact: true, what: "my-downloads") else {
            return
        }
        downloads.tap()
        let episodeText = waitForLabel(app, timeout: 60) { $0.contains("第23集 已下载") }
        guard episodeText != nil else {
            fail("我的下载页没有第23集的真实队列状态", "single-not-enqueued", app)
            return
        }
        guard let mineBack = requireButton(app, labels: ["返回下载页"], exact: true, what: "my-downloads-back") else { return }
        mineBack.tap()
        guard let downloadBack = requireButton(app, labels: ["返回"], exact: true, what: "download-page-back") else { return }
        downloadBack.tap()

        // 03 站点自己的三档画面模式：REG-020 后由站点改 video.style.objectFit，
        // 注入层不能再提供第二套控件。每次都等站点按钮回显实际档位。
        guard chooseFit(app, mode: "裁剪") else {
            fail("站点播放器的画面裁剪档没有生效", "fit-not-cover", app)
            return
        }
        attachScreenshot("04-site-fit-cover")
        guard chooseFit(app, mode: "拉伸") else {
            fail("站点播放器的画面拉伸档没有生效", "fit-not-fill", app)
            return
        }
        attachScreenshot("05-site-fit-fill")

        // 04 真实全屏：REG-024 把它改道到系统原生视频播放器，必须看到界面转横屏；
        // 再用系统原生手势退出，确认回到竖屏和原页面。
        guard enterNativeVideoFullscreen(app, what: "toolbar-fullscreen") else { return }
        attachScreenshot("03-native-fullscreen")
        guard exitNativeVideoFullscreen(app) else {
            fail("系统原生全屏无法通过完成或下滑退出", "native-fullscreen-exit", app)
            return
        }
        guard webButton(app, labels: ["画面模式"], timeout: 20) != nil else {
            fail("退出系统全屏后原页面控制栏没有恢复", "fullscreen-not-restored", app)
            return
        }

        // 06 设置显示账号状态；下载列表独立存在「我的下载」页。
        let settings = requireButton(app, labels: ["设置"], exact: true, what: "settings-entry")
        guard settings != nil else { return }
        settings!.tap()
        let account = waitForLabel(app, timeout: 15) { $0.contains("即将上线") }
        let settingsLabels = labelTexts(app)
        guard account != nil,
              settingsLabels.contains(where: { $0.contains("个人资料") }),
              settingsLabels.contains(where: { $0.contains("账号安全") }) else {
            fail("设置账号行没有显示即将上线状态", "settings-account-status", app)
            return
        }
        attachScreenshot("06-settings-account-status")
    }

    // MARK: - 站点画面档位由站点自己记住：杀进程重进仍然是裁剪

    func testTheChosenFitModeSurvivesARelaunch() {
        var app = launchApp()
        let play = requireButton(app, labels: ["开始播放测试片"], exact: true,
                                 what: "fixture-play", timeout: 60)
        guard play != nil else { return }
        play!.tap()
        if waitForLabel(app, timeout: 30, { $0.range(of: #"\b00:0[0-9] / 00:0[0-9]\b"#, options: .regularExpression) != nil && !$0.contains("00:00 /") }) == nil {
            fail("视频没有开始播放", "relaunch-playing", app)
            return
        }
        // 同样先暂停，避免受控短片播完把站点控制栏状态翻到另一面。
        if let pause = webButton(app, labels: ["播放 / 暂停"], exact: true, timeout: 10) { pause.tap() }

        // 站点自己的画面模式选择裁剪档，确认重进前的真实操作已经回显。
        guard chooseFit(app, mode: "裁剪") else {
            fail("切到裁剪失败", "relaunch-cover", app)
            return
        }
        attachScreenshot("07-fit-cover-before-relaunch")

        app.terminate()
        app = launchApp()
        if !app.webViews.firstMatch.waitForExistence(timeout: 60) {
            fail("重进之后页面没加载", "relaunch-page", app)
            return
        }
        let rememberedFit = requireButton(app, labels: ["画面模式 裁剪"], exact: true,
                                          what: "fit-button-after-relaunch", timeout: 60)
        guard let fitButton = rememberedFit else { return }
        let label = [fitButton.label, fitButton.value as? String ?? "", fitButton.identifier].joined(separator: " ")
        if !label.contains("裁剪") {
            fail("重进 App 之后忘了上次选的画面档位：\(label)", "relaunch-not-remembered", app)
            return
        }
        attachScreenshot("08-fit-remembered-after-relaunch")
    }
}
