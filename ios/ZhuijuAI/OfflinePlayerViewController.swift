import AVFoundation
import AVKit
import UIKit

/// 离线播放的一集：文件已经解析过，一定是下载目录里的普通文件。
struct OfflineEpisode {
    let showId: String
    let epKey: String
    let epLabel: String
    let fileURL: URL

    /// 播放进度按「剧 + 集」记，换设备内重启、换一次进片库都能续上。
    var progressKey: String { showId + "|" + epKey }
}

/// 一次离线播放的任务单：一部剧**已经下载完成且在本地**的集，按集号排好。
/// 选集、上一集、下一集只允许在这份单子里走，下载中 / 失败的集不会出现在这里。
struct OfflinePlaylist {
    let showTitle: String
    var episodes: [OfflineEpisode]
}

/// 原生离线播放器：和在线播放同一套控件（进度条、倍速、上一集/下一集、选集、
/// 默认/拉伸/平铺、全屏横屏），片源是本机文件，飞行模式下一样能用。
///
/// 方向不在这里硬锁：全屏状态交给 `WebViewController` 统筹（在线播放也走那一套全局掩码），
/// 这样「全屏=横屏」「其他页面=竖屏」「横拿自动横屏」三个结论只在一处判断。
final class OfflinePlayerViewController: UIViewController {
    /// 画面模式：三种，和在线播放的默认 / 拉伸 / 平铺对应。
    /// 三档语义跟着 REG-015/017 走，别按字面猜：
    /// 默认=等比装进容器（留黑边）、拉伸=非等比铺满容器（改比例）、平铺=等比放大填满并裁边。
    enum VideoMode: Int, CaseIterable {
        case fit
        case stretch
        case fill

        var title: String {
            switch self {
            case .fit: return "默认"
            case .stretch: return "拉伸"
            case .fill: return "平铺"
            }
        }

        var gravity: AVLayerVideoGravity {
            switch self {
            case .fit: return .resizeAspect
            case .stretch: return .resize
            case .fill: return .resizeAspectFill
            }
        }

        var next: VideoMode {
            switch self {
            case .fit: return .stretch
            case .stretch: return .fill
            case .fill: return .fit
            }
        }
    }

    /// 和在线播放共用同一份倍速表（AppBootstrap.js 里那九个档位）。
    static let speeds: [Double] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]
    private static let progressStoreKey = "kj-ios-offline-progress"

    /// 全屏状态变化：`explicit` 表示是用户自己点了全屏 / 退出全屏，
    /// 由系统旋转引起的切换不需要再把屏幕方向反向抢一次。
    var onFullscreenChange: ((Bool, Bool) -> Void)?
    /// 用户关掉播放器（全屏里先退出全屏，再关）。
    var onClose: (() -> Void)?
    /// 进度保存时回调（给 WebViewController 同步回在线那份 kj-progress / 服务端进度）。
    var onProgress: ((String, String, Double, Double) -> Void)?
    /// 方向与生命周期由 WebViewController 统一管理（在线播放也走那一套全局掩码）。
    weak var owner: WebViewController?

    private var playlist: OfflinePlaylist
    private var index: Int
    /// 从网页详情页进入时，网页在线进度（kj-progress）里的续播位置；只作用于起始这一集。
    private var resumeHintKey: String?
    private var resumeHintSeconds: Double = 0
    private let player = AVPlayer()
    private let playerLayer = AVPlayerLayer()

    private let stage = UIView()
    private let videoView = UIView()
    private let controls = UIView()
    private let topBar = UIView()
    private let bottomBar = UIView()
    private let backButton = UIButton(type: .system)
    private let titleLabel = UILabel()
    private let modeButton = UIButton(type: .system)
    private let fullscreenButton = UIButton(type: .system)
    private let playButton = UIButton(type: .system)
    private let elapsedLabel = UILabel()
    private let durationLabel = UILabel()
    private let progressSlider = UISlider()
    private let speedButton = UIButton(type: .system)
    private let prevButton = UIButton(type: .system)
    private let nextButton = UIButton(type: .system)
    private let episodesButton = UIButton(type: .system)
    let castButton = UIButton(type: .system)
    private var castController: DLNACastController?
    private var castServer: CastHTTPServer?
    private var castSheet: OfflineCastSheetViewController?
    private var castPanelView: UIView?
    private var castSeekSlider: UISlider?
    private var castPlayPauseButton: UIButton?
    private var isDLNACasting = false
    private var castPositionSeconds: Double = 0
    private var castIsPlaying = false
    private var airPlayPlayer: AVPlayer?
    private var castBackgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var keepAlivePlayer: AVPlayer?
    private var keepAliveEndObserver: NSObjectProtocol?
    private var castHeartbeatTimer: Timer?
    /// 离开播放器页但投屏保活中时，静态数组留住本页，避免页面被释放掐掉本地文件服务。
    private static var retainedCastingPlayers: [OfflinePlayerViewController] = []
    var castKeepAliveActive: Bool { keepAlivePlayer != nil }
    var isPlayerLayerDetachedForCast: Bool { playerLayer.player == nil }
    private let listHeader = UILabel()
    private let listTable = UITableView(frame: .zero, style: .plain)

    private var stageHeight: NSLayoutConstraint?
    private var listConstraints: [NSLayoutConstraint] = []
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var hideTimer: Timer?
    private var saveTimer: Timer?
    private var isFullscreen = false
    /// 每次全屏状态改变都 +1。延时解锁只在「自己那一代还是当前代」时才生效，
    /// 免得上一次退出排的队把新一次全屏（或新一次退出的锁）提前解开。
    private var fullscreenGeneration = 0
    private var isScrubbing = false
    private var didSeekForResume = false
    private var videoMode: VideoMode = .fit
    /// 当前倍速：`AVPlayer.rate` 在暂停时读回来是 0，所以档位自己记一份。
    private var speed: Double = 1

    init(playlist: OfflinePlaylist, startIndex: Int, resumeAt: Double = 0) {
        self.playlist = playlist
        self.index = min(max(0, startIndex), max(0, playlist.episodes.count - 1))
        if resumeAt.isFinite, resumeAt > 0, self.index >= 0, self.index < playlist.episodes.count {
            self.resumeHintKey = playlist.episodes[self.index].progressKey
            self.resumeHintSeconds = resumeAt
        }
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    deinit {
        endCastKeepAlive()
        if timeControlKVOAdded {
            player.removeObserver(self, forKeyPath: "timeControlStatus")
        }
        if let observer = timeObserver {
            player.removeTimeObserver(observer)
        }
        if let observer = endObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        NotificationCenter.default.removeObserver(self)
    }

    override var prefersStatusBarHidden: Bool { isFullscreen }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .allButUpsideDown }

    // MARK: - 生命周期

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = .black
        configureStage()
        configureControls()
        configureList()
        IosAudioSession.playback()

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(appDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(appWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(deviceOrientationChanged),
            name: UIDevice.orientationDidChangeNotification,
            object: nil
        )
        UIDevice.current.beginGeneratingDeviceOrientationNotifications()
        loadCurrentEpisode(autoplay: true)
    }

    override func viewDidDisappear(_ animated: Bool) {
        // DLNA 投屏保活进行中：离开播放器页不掐投屏服务，留住本页继续保活；
        // 只有用户点停止、电视端停播或切集才由 stopCastingServices 收尾（REG-046）。
        let keepsCasting = castKeepAliveActive
        if keepsCasting {
            if !Self.retainedCastingPlayers.contains(where: { $0 === self }) {
                Self.retainedCastingPlayers.append(self)
            }
            NSLog("[OfflineCast] player page disappeared while DLNA casting; cast session and file server kept alive")
        } else {
            stopCastingServices()
        }
        logPlaybackStats(context: "disappear")
        super.viewDidDisappear(animated)
        UIDevice.current.endGeneratingDeviceOrientationNotifications()
        saveProgress()
        if !keepsCasting {
            stopTimers()
            player.pause()
            IosAudioSession.release()
        }
    }

    @objc private func appDidEnterBackground() {
        saveProgress()
        // DLNA 投屏时电视直接拉本机文件服务：静音保活（音频会话占住）+ 后台任务兜底，
        // 免得 App 进后台就被挂起、电视拉不到分片（REG-046，旧的只有约 30 秒后台任务会断流）。
        guard isDLNACasting, let server = castServer else { return }
        beginCastKeepAlive()
        if castBackgroundTask == .invalid {
            castBackgroundTask = UIApplication.shared.beginBackgroundTask(withName: "offline-cast") { [weak self] in
                guard let self, self.castBackgroundTask != .invalid else { return }
                UIApplication.shared.endBackgroundTask(self.castBackgroundTask)
                self.castBackgroundTask = .invalid
            }
        }
        NSLog("[OfflineCast] keepalive app entered background port=%d served=%d keepAliveRate=%.2f", server.port, server.servedRequestCount, keepAlivePlayer?.rate ?? 0)
    }

    @objc private func appWillEnterForeground() {
        if castBackgroundTask != .invalid {
            UIApplication.shared.endBackgroundTask(castBackgroundTask)
            castBackgroundTask = .invalid
        }
    }

    /// DLNA 投屏保活（REG-046）：锁屏/进后台时靠音频模式保活。静音循环音频占住音频会话，
    /// 本地播放器与图层断开后继续静音走进度（保住进度同步与续播点），并禁掉自动锁屏。
    /// 停止投屏（用户点停、电视端停播、切集）时由 endCastKeepAlive 统一恢复。
    func beginCastKeepAlive() {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in self?.beginCastKeepAlive() }
            return
        }
        guard keepAlivePlayer == nil else { return }
        UIApplication.shared.isIdleTimerDisabled = true
        playerLayer.player = nil
        IosAudioSession.playback()
        try? AVAudioSession.sharedInstance().setActive(true)
        let item = AVPlayerItem(url: CastKeepAliveAudio.silentLoopFileURL())
        let keepAlive = AVPlayer(playerItem: item)
        keepAlive.volume = 0
        keepAlive.actionAtItemEnd = .pause
        keepAlivePlayer = keepAlive
        keepAliveEndObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
        ) { [weak keepAlive] _ in
            keepAlive?.seek(to: .zero)
            keepAlive?.play()
        }
        keepAlive.play()
        castHeartbeatTimer?.invalidate()
        castHeartbeatTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            guard let self, let server = self.castServer else { return }
            NSLog("[OfflineCast] keepalive heartbeat port=%d served=%d casting=%d fg=%@ keepAliveRate=%.2f", server.port, server.servedRequestCount, self.isDLNACasting ? 1 : 0, UIApplication.shared.applicationState == .active ? "active" : "background", self.keepAlivePlayer?.rate ?? 0)
        }
        NSLog("[OfflineCast] keepalive started port=%d idleTimerDisabled=true playerDetached=true", castServer?.port ?? 0)
    }

    func endCastKeepAlive() {
        castHeartbeatTimer?.invalidate(); castHeartbeatTimer = nil
        if let observer = keepAliveEndObserver {
            NotificationCenter.default.removeObserver(observer)
            keepAliveEndObserver = nil
        }
        keepAlivePlayer?.pause(); keepAlivePlayer = nil
        UIApplication.shared.isIdleTimerDisabled = false
        if playerLayer.player == nil { playerLayer.player = player }
        Self.retainedCastingPlayers.removeAll { $0 === self }
    }

    /// 设备姿态（不是界面方向）。全屏时界面被锁在横屏，系统不会替我们转回来，
    /// 所以「拿着手机站直了」这条只能在这里判：全屏 + 设备回到竖持 → 主动退出全屏并锁回竖屏。
    /// 非全屏时只做一件事：设备真的回到竖屏了才放开自动旋转，
    /// 否则手还横着会立刻又被判成「横拿」再进一次全屏。
    @objc private func deviceOrientationChanged() {
        let portrait = isDevicePortrait
        if isFullscreen {
            guard portrait else { return }
            /* 标 explicit：让外层按「主动退出全屏」处理（先锁竖屏、再请求竖屏几何），
               否则全屏横屏掩码下界面会停在「非全屏但仍是横屏」的中间态。
               解锁由 setFullscreen 统一安排，这里不再单独补一次。 */
            setFullscreen(false, explicit: true)
            return
        }
        guard WebViewController.offlineRotationLocked, portrait else { return }
        owner?.unlockOfflineRotation()
    }

    /// 设备是不是真的竖持。姿态未知（平放、未开始上报）时退回界面几何判断：
    /// 界面已经是竖的就不会立刻又被判成横拿，此时放开自动旋转是安全的。
    private var isDevicePortrait: Bool {
        switch UIDevice.current.orientation {
        case .portrait, .portraitUpsideDown:
            return true
        case .landscapeLeft, .landscapeRight:
            return false
        default:
            let size = view.bounds.size
            return size.height >= size.width
        }
    }

    // MARK: - 布局

    private func configureStage() {
        stage.backgroundColor = .black
        stage.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stage)

        videoView.backgroundColor = .black
        videoView.translatesAutoresizingMaskIntoConstraints = false
        stage.addSubview(videoView)

        playerLayer.player = player
        playerLayer.videoGravity = videoMode.gravity
        playerLayer.frame = view.bounds
        videoView.layer.addSublayer(playerLayer)

        controls.translatesAutoresizingMaskIntoConstraints = false
        stage.addSubview(controls)

        NSLayoutConstraint.activate([
            stage.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            stage.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stage.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            videoView.leadingAnchor.constraint(equalTo: stage.leadingAnchor),
            videoView.trailingAnchor.constraint(equalTo: stage.trailingAnchor),
            videoView.topAnchor.constraint(equalTo: stage.topAnchor),
            videoView.bottomAnchor.constraint(equalTo: stage.bottomAnchor),
            controls.leadingAnchor.constraint(equalTo: stage.leadingAnchor),
            controls.trailingAnchor.constraint(equalTo: stage.trailingAnchor),
            controls.topAnchor.constraint(equalTo: stage.topAnchor),
            controls.bottomAnchor.constraint(equalTo: stage.bottomAnchor),
        ])
        let height = stage.heightAnchor.constraint(equalToConstant: 200)
        height.isActive = true
        stageHeight = height
        applyLayout()
    }

    /// 竖屏：视频在上（16:9），下面能看到这部剧的已下载集；全屏：视频铺满整块屏幕。
    private func applyLayout() {
        listHeader.isHidden = isFullscreen
        listTable.isHidden = isFullscreen
        /* 全屏时把列表的约束整个抬掉：只隐藏视图不够，
           上下两端都钉死的约束会把列表高度压成负数，系统直接报冲突。 */
        NSLayoutConstraint.deactivate(listConstraints)
        if !isFullscreen {
            NSLayoutConstraint.activate(listConstraints)
        }
        sizeStage()
        view.layoutIfNeeded()
        playerLayer.frame = videoView.bounds
    }

    private func sizeStage() {
        guard let height = stageHeight else { return }
        if isFullscreen {
            height.constant = max(view.bounds.height, UIScreen.main.bounds.height)
        } else {
            let width = view.bounds.width > 0 ? view.bounds.width : UIScreen.main.bounds.width
            height.constant = width * 9.0 / 16.0
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        sizeStage()
        playerLayer.frame = videoView.bounds
    }

    private func configureControls() {
        /* 顶部：返回（全屏里先退出全屏）、剧名 + 集名、画面模式、全屏。 */
        topBar.translatesAutoresizingMaskIntoConstraints = false
        controls.addSubview(topBar)

        configureIconButton(backButton, symbol: "chevron.left", action: #selector(backTapped))
        titleLabel.font = .preferredFont(forTextStyle: .subheadline)
        titleLabel.textColor = .white
        titleLabel.numberOfLines = 1
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        modeButton.titleLabel?.font = .preferredFont(forTextStyle: .footnote)
        modeButton.setTitleColor(.white, for: .normal)
        modeButton.addTarget(self, action: #selector(modeTapped), for: .touchUpInside)
        modeButton.translatesAutoresizingMaskIntoConstraints = false
        configureIconButton(fullscreenButton, symbol: "arrow.up.left.and.arrow.down.right", action: #selector(fullscreenTapped))
        configureIconButton(castButton, symbol: "airplayvideo", action: #selector(castTapped))
        castButton.accessibilityIdentifier = "offlineCastButton"
        castButton.accessibilityLabel = "投屏到电视或电脑"

        topBar.addSubview(backButton)
        topBar.addSubview(titleLabel)
        topBar.addSubview(castButton)
        topBar.addSubview(modeButton)
        topBar.addSubview(fullscreenButton)

        /* 底部：播放/暂停、时间、进度条、时长、倍速、上一集、下一集、选集。 */
        bottomBar.translatesAutoresizingMaskIntoConstraints = false
        controls.addSubview(bottomBar)

        configureIconButton(playButton, symbol: "pause.fill", action: #selector(playTapped))
        for label in [elapsedLabel, durationLabel] {
            label.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
            label.textColor = .white
            label.translatesAutoresizingMaskIntoConstraints = false
            label.text = "00:00"
        }
        progressSlider.minimumTrackTintColor = UIColor(red: 22.0 / 255.0, green: 224.0 / 255.0, blue: 90.0 / 255.0, alpha: 1)
        progressSlider.maximumTrackTintColor = UIColor(white: 1, alpha: 0.3)
        progressSlider.setThumbImage(Self.thumbImage(), for: .normal)
        progressSlider.translatesAutoresizingMaskIntoConstraints = false
        progressSlider.addTarget(self, action: #selector(sliderTouchDown), for: .touchDown)
        progressSlider.addTarget(self, action: #selector(sliderChanged), for: .valueChanged)
        progressSlider.addTarget(self, action: #selector(sliderTouchUp), for: [.touchUpInside, .touchUpOutside, .touchCancel])

        speedButton.titleLabel?.font = .preferredFont(forTextStyle: .footnote)
        speedButton.setTitleColor(.white, for: .normal)
        speedButton.setTitle("倍速", for: .normal)
        speedButton.addTarget(self, action: #selector(speedTapped), for: .touchUpInside)
        speedButton.translatesAutoresizingMaskIntoConstraints = false

        configureIconButton(prevButton, symbol: "backward.end.fill", action: #selector(prevTapped))
        configureIconButton(nextButton, symbol: "forward.end.fill", action: #selector(nextTapped))
        episodesButton.titleLabel?.font = .preferredFont(forTextStyle: .footnote)
        episodesButton.setTitleColor(.white, for: .normal)
        episodesButton.setTitle("选集", for: .normal)
        episodesButton.addTarget(self, action: #selector(episodesTapped), for: .touchUpInside)
        episodesButton.translatesAutoresizingMaskIntoConstraints = false

        for item in [elapsedLabel, playButton, progressSlider, durationLabel, speedButton, prevButton, nextButton, episodesButton] {
            bottomBar.addSubview(item)
        }

        NSLayoutConstraint.activate([
            topBar.leadingAnchor.constraint(equalTo: controls.leadingAnchor),
            topBar.trailingAnchor.constraint(equalTo: controls.trailingAnchor),
            topBar.topAnchor.constraint(equalTo: controls.safeAreaLayoutGuide.topAnchor),
            topBar.heightAnchor.constraint(equalToConstant: 44),

            backButton.leadingAnchor.constraint(equalTo: topBar.leadingAnchor, constant: 8),
            backButton.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),
            backButton.widthAnchor.constraint(equalToConstant: 40),
            backButton.heightAnchor.constraint(equalToConstant: 40),

            titleLabel.leadingAnchor.constraint(equalTo: backButton.trailingAnchor, constant: 4),
            titleLabel.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),

            fullscreenButton.trailingAnchor.constraint(equalTo: topBar.trailingAnchor, constant: -8),
            fullscreenButton.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),
            fullscreenButton.widthAnchor.constraint(equalToConstant: 40),
            fullscreenButton.heightAnchor.constraint(equalToConstant: 40),

            modeButton.trailingAnchor.constraint(equalTo: fullscreenButton.leadingAnchor, constant: -4),
            modeButton.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),
            modeButton.widthAnchor.constraint(equalToConstant: 44),

            castButton.trailingAnchor.constraint(equalTo: modeButton.leadingAnchor, constant: -4),
            castButton.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),
            castButton.widthAnchor.constraint(equalToConstant: 40),
            castButton.heightAnchor.constraint(equalToConstant: 40),
            titleLabel.trailingAnchor.constraint(lessThanOrEqualTo: castButton.leadingAnchor, constant: -6),

            bottomBar.leadingAnchor.constraint(equalTo: controls.leadingAnchor),
            bottomBar.trailingAnchor.constraint(equalTo: controls.trailingAnchor),
            bottomBar.bottomAnchor.constraint(equalTo: controls.safeAreaLayoutGuide.bottomAnchor),
            bottomBar.heightAnchor.constraint(equalToConstant: 76),

            playButton.leadingAnchor.constraint(equalTo: bottomBar.leadingAnchor, constant: 10),
            playButton.bottomAnchor.constraint(equalTo: bottomBar.bottomAnchor, constant: -6),
            playButton.widthAnchor.constraint(equalToConstant: 40),
            playButton.heightAnchor.constraint(equalToConstant: 40),

            elapsedLabel.leadingAnchor.constraint(equalTo: playButton.trailingAnchor, constant: 4),
            elapsedLabel.centerYAnchor.constraint(equalTo: playButton.centerYAnchor),
            elapsedLabel.widthAnchor.constraint(equalToConstant: 44),

            durationLabel.trailingAnchor.constraint(equalTo: bottomBar.trailingAnchor, constant: -10),
            durationLabel.centerYAnchor.constraint(equalTo: playButton.centerYAnchor),
            durationLabel.widthAnchor.constraint(equalToConstant: 44),

            progressSlider.leadingAnchor.constraint(equalTo: elapsedLabel.trailingAnchor, constant: 4),
            progressSlider.trailingAnchor.constraint(equalTo: durationLabel.leadingAnchor, constant: -4),
            progressSlider.centerYAnchor.constraint(equalTo: playButton.centerYAnchor),

            speedButton.leadingAnchor.constraint(equalTo: bottomBar.leadingAnchor, constant: 12),
            speedButton.topAnchor.constraint(equalTo: bottomBar.topAnchor, constant: 2),
            episodesButton.trailingAnchor.constraint(equalTo: bottomBar.trailingAnchor, constant: -12),
            episodesButton.centerYAnchor.constraint(equalTo: speedButton.centerYAnchor),
            nextButton.trailingAnchor.constraint(equalTo: episodesButton.leadingAnchor, constant: -10),
            nextButton.centerYAnchor.constraint(equalTo: speedButton.centerYAnchor),
            nextButton.widthAnchor.constraint(equalToConstant: 36),
            nextButton.heightAnchor.constraint(equalToConstant: 36),
            prevButton.trailingAnchor.constraint(equalTo: nextButton.leadingAnchor, constant: -6),
            prevButton.centerYAnchor.constraint(equalTo: speedButton.centerYAnchor),
            prevButton.widthAnchor.constraint(equalToConstant: 36),
            prevButton.heightAnchor.constraint(equalToConstant: 36),
        ])

        let tap = UITapGestureRecognizer(target: self, action: #selector(toggleControls))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        controls.addGestureRecognizer(tap)
        controls.isUserInteractionEnabled = true
        topBar.backgroundColor = UIColor(white: 0, alpha: 0.45)
        bottomBar.backgroundColor = UIColor(white: 0, alpha: 0.45)
        syncEpisodeChrome()
    }

    private func configureIconButton(_ button: UIButton, symbol: String, action: Selector) {
        let configuration = UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold)
        button.setImage(UIImage(systemName: symbol, withConfiguration: configuration), for: .normal)
        button.tintColor = .white
        button.addTarget(self, action: action, for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
    }

    private static func thumbImage() -> UIImage {
        let size = CGSize(width: 14, height: 14)
        return UIGraphicsImageRenderer(size: size).image { _ in
            UIColor.white.setFill()
            UIBezierPath(ovalIn: CGRect(origin: .zero, size: size)).fill()
        }
    }

    private func configureList() {
        listHeader.font = .preferredFont(forTextStyle: .footnote)
        listHeader.textColor = UIColor.white.withAlphaComponent(0.65)
        listHeader.numberOfLines = 0
        listHeader.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(listHeader)

        listTable.backgroundColor = .black
        listTable.separatorColor = UIColor(white: 0.2, alpha: 1)
        listTable.dataSource = self
        listTable.delegate = self
        listTable.register(UITableViewCell.self, forCellReuseIdentifier: "episode")
        listTable.rowHeight = 52
        listTable.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(listTable)

        guard let height = stageHeight else { return }
        listConstraints = [
            stage.bottomAnchor.constraint(equalTo: listHeader.topAnchor, constant: -10),
            listHeader.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            listHeader.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            listTable.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            listTable.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            listTable.topAnchor.constraint(equalTo: listHeader.bottomAnchor, constant: 6),
            listTable.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ]
        NSLayoutConstraint.activate(listConstraints)
        height.isActive = true
        listHeader.text = "《" + playlist.showTitle + "》已下载 " + String(playlist.episodes.count) + " 集 · 离线可播"
    }

    // MARK: - 播放

    private var current: OfflineEpisode? {
        guard index >= 0, index < playlist.episodes.count else { return nil }
        return playlist.episodes[index]
    }

    /// 当前在播文件路径（给旧下载迁移用：正在播的跳过）。
    var currentFilePath: String? { current?.fileURL.path }

    private var timeControlKVOAdded = false
    /* 0.1.21 build33：正式包也要能量 2.5x/3x 卡顿，统计计数不再只在 DEBUG 编译。
       只记时间戳/次数，开销可忽略；accessLog 汇总只在每 30 秒、切倍速、退出时做。 */
    private var waitStartedAt: Date?
    private var waitCount = 0
    private var waitSeconds: TimeInterval = 0
    private var saveTick = 0

    override func observeValue(forKeyPath keyPath: String?, of object: Any?, change: [NSKeyValueChangeKey: Any]?, context: UnsafeMutableRawPointer?) {
        guard keyPath == "timeControlStatus" else {
            super.observeValue(forKeyPath: keyPath, of: object, change: change, context: context)
            return
        }
        if player.timeControlStatus == .waitingToPlayAtSpecifiedRate {
            if waitStartedAt == nil {
                waitStartedAt = Date()
                waitCount += 1
            }
        } else if let started = waitStartedAt {
            waitSeconds += Date().timeIntervalSince(started)
            waitStartedAt = nil
        }
    }

    /// 离线播放统计（Release 也输出，前缀固定）：每 30 秒、切倍速、退出各一条。
    private func logPlaybackStats(context: String) {
        guard let item = player.currentItem else { return }
        let events = item.accessLog()?.events ?? []
        let dropped = events.reduce(0) { $0 + $1.numberOfDroppedVideoFrames }
        let stalls = events.reduce(0) { $0 + $1.numberOfStalls }
        NSLog("[OfflinePlayerStats] ctx=%@ ep=%@ rate=%.2f status=%ld droppedVideoFrames=%ld stalls=%ld waitingCount=%ld waitingSeconds=%.1f",
              context, current?.epLabel ?? "?", speed, player.timeControlStatus.rawValue,
              dropped, stalls, waitCount, waitSeconds)
    }

    private func loadCurrentEpisode(autoplay: Bool) {
        guard let episode = current else { return }
        if isDLNACasting || castServer != nil { stopCastingServices() }
        didSeekForResume = false
        let item = AVPlayerItem(url: episode.fileURL)
        /* 倍速时保持音高：显式用 timeDomain，避免高倍速下变调/算法回退默认档。
           切倍速只改 player.rate，不重建 item（见 speedTapped）。 */
        item.audioTimePitchAlgorithm = .timeDomain
        player.replaceCurrentItem(with: item)
        if !timeControlKVOAdded {
            timeControlKVOAdded = true
            player.addObserver(self, forKeyPath: "timeControlStatus", options: [.new], context: nil)
        }
        speed = Self.savedSpeed()
        speedButton.setTitle(Self.speedText(speed), for: .normal)
        observePlayback()
        syncEpisodeChrome()
        if autoplay { playWithRate() }
        startTimers()
        updatePlayButton()
    }

    /// `AVPlayer` 没有单独的 playbackRate：率就是 `rate`，设了就等于开始播。
    private func playWithRate() {
        player.play()
        if abs(speed - 1) > 0.001 {
            player.rate = Float(speed)
        }
    }

    private func observePlayback() {
        if let observer = timeObserver {
            player.removeTimeObserver(observer)
        }
        let interval = CMTime(seconds: 0.5, preferredTimescale: 600)
        timeObserver = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            self?.updateProgress(time: time)
        }
        if endObserver == nil {
            /* 一个监听就够：换集后通知里的对象会变，只认当前那一条。 */
            endObserver = NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime,
                object: nil,
                queue: .main
            ) { [weak self] note in
                guard let self = self,
                      let item = note.object as? AVPlayerItem,
                      item === self.player.currentItem else { return }
                self.itemDidFinish()
            }
        }
    }

    @objc private func itemDidFinish() {
        saveProgress(position: 0, key: current?.progressKey)
        if index + 1 < playlist.episodes.count {
            index += 1
            loadCurrentEpisode(autoplay: true)
            listTable.reloadData()
            return
        }
        player.pause()
        updatePlayButton()
        progressSlider.value = 0
    }

    private func updateProgress(time: CMTime) {
        guard !isScrubbing else { return }
        let seconds = time.seconds.isFinite ? time.seconds : 0
        let duration = player.currentItem?.duration.seconds ?? 0
        guard duration.isFinite, duration > 0 else {
            elapsedLabel.text = Self.timeText(seconds)
            return
        }
        /* 时隔很久才换到的时长（HLS/本地文件都可能）只在这里认一次，顺手做续播。 */
        durationLabel.text = Self.timeText(duration)
        progressSlider.maximumValue = Float(duration)
        progressSlider.value = Float(min(max(0, seconds), duration))
        elapsedLabel.text = Self.timeText(seconds)
        if !didSeekForResume, let episode = current {
            didSeekForResume = true
            var saved = Self.savedProgress(for: episode.progressKey)
            /* 从网页详情页点进来时，在线那份进度（kj-progress）也要共用：取两边更新的位置。 */
            if resumeHintKey == episode.progressKey, resumeHintSeconds.isFinite, resumeHintSeconds > saved {
                saved = resumeHintSeconds
            }
            /* 快看完了就不续播，从头开始；否则点开就只剩片尾。 */
            if saved > 5, saved < duration - 10 {
                seek(to: saved)
            }
        }
    }

    private func seek(to seconds: Double) {
        let target = CMTime(seconds: seconds, preferredTimescale: 600)
        player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
    }

    private func syncEpisodeChrome() {
        guard let episode = current else { return }
        titleLabel.text = playlist.showTitle + " · " + episode.epLabel
        if !isDLNACasting { castButton.tintColor = .white }
        modeButton.setTitle(videoMode.title, for: .normal)
        prevButton.isEnabled = index > 0
        nextButton.isEnabled = index + 1 < playlist.episodes.count
        prevButton.alpha = prevButton.isEnabled ? 1 : 0.35
        nextButton.alpha = nextButton.isEnabled ? 1 : 0.35
        listHeader.text = "《" + playlist.showTitle + "》已下载 " + String(playlist.episodes.count) + " 集 · 离线可播"
        listTable.reloadData()
    }

    private func updatePlayButton() {
        let symbol = player.timeControlStatus == .playing ? "pause.fill" : "play.fill"
        let configuration = UIImage.SymbolConfiguration(pointSize: 20, weight: .semibold)
        playButton.setImage(UIImage(systemName: symbol, withConfiguration: configuration), for: .normal)
    }

    // MARK: - 计时与进度保存

    private func startTimers() {
        hideTimer?.invalidate()
        let timer = Timer(timeInterval: 4, repeats: false) { [weak self] _ in
            self?.setControlsHidden(true)
        }
        RunLoop.main.add(timer, forMode: .common)
        hideTimer = timer

        saveTimer?.invalidate()
        let saver = Timer(timeInterval: 5, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            self.saveProgress()
            self.saveTick += 1
            if self.saveTick % 6 == 0 {
                self.logPlaybackStats(context: "periodic30s")
            }
        }
        RunLoop.main.add(saver, forMode: .common)
        saveTimer = saver
    }

    private func stopTimers() {
        hideTimer?.invalidate()
        hideTimer = nil
        saveTimer?.invalidate()
        saveTimer = nil
    }

    private func saveProgress(position: Double? = nil, key: String? = nil) {
        let episode = key.flatMap { wanted in playlist.episodes.first { $0.progressKey == wanted } } ?? current
        guard let episode = episode else { return }
        let seconds = position ?? player.currentTime().seconds
        guard seconds.isFinite, seconds >= 0 else { return }
        var store = Self.readProgressStore()
        store[episode.progressKey] = seconds
        UserDefaults.standard.set(store, forKey: Self.progressStoreKey)
        let rawDuration = player.currentItem?.duration.seconds ?? 0
        let duration = rawDuration.isFinite && rawDuration > 0 ? rawDuration : 0
        onProgress?(episode.showId, episode.epKey, seconds, duration)
    }

    private static func readProgressStore() -> [String: Double] {
        UserDefaults.standard.dictionary(forKey: progressStoreKey) as? [String: Double] ?? [:]
    }

    static func savedProgress(for key: String) -> Double {
        readProgressStore()[key] ?? 0
    }

    static func savedSpeed() -> Double {
        let value = UserDefaults.standard.double(forKey: "kj-speed")
        return speeds.contains(value) ? value : 1
    }

    private func setControlsHidden(_ hidden: Bool) {
        UIView.animate(withDuration: 0.2) {
            self.topBar.alpha = hidden ? 0 : 1
            self.bottomBar.alpha = hidden ? 0 : 1
        }
    }

    // MARK: - 动作

    @objc private func toggleControls() {
        let hidden = topBar.alpha < 0.5
        setControlsHidden(!hidden)
        if hidden { startTimers() }
    }

    @objc private func backTapped() {
        if isFullscreen {
            setFullscreen(false, explicit: true)
            return
        }
        saveProgress()
        dismiss(animated: true) { [weak self] in
            self?.onClose?()
        }
    }

    @objc private func playTapped() {
        if isDLNACasting {
            toggleCastPlayback()
            return
        }
        if player.timeControlStatus == .playing {
            player.pause()
            saveProgress()
        } else {
            playWithRate()
            setControlsHidden(false)
            startTimers()
        }
        updatePlayButton()
    }

    @objc private func sliderTouchDown() {
        isScrubbing = true
        stopTimers()
    }

    @objc private func sliderChanged() {
        elapsedLabel.text = Self.timeText(Double(progressSlider.value))
    }

    @objc private func sliderTouchUp() {
        if isDLNACasting {
            castSeek(toSeconds: Double(progressSlider.value))
            isScrubbing = false
            startTimers()
            return
        }
        seek(to: Double(progressSlider.value))
        isScrubbing = false
        startTimers()
        if player.timeControlStatus != .playing { updatePlayButton() }
    }

    @objc private func speedTapped() {
        let sheet = UIAlertController(title: "播放倍速", message: nil, preferredStyle: .actionSheet)
        let currentSpeed = speed
        for candidate in Self.speeds {
            let mark = abs(currentSpeed - candidate) < 0.01 ? "✓ " : ""
            let title = mark + Self.speedText(candidate)
            sheet.addAction(UIAlertAction(title: title, style: .default) { [weak self] _ in
                guard let self = self else { return }
                self.speed = candidate
                /* 暂停时只记下档位，不把暂停中的片改回播放。 */
                if self.player.timeControlStatus == .playing {
                    self.player.rate = Float(candidate)
                }
                UserDefaults.standard.set(candidate, forKey: "kj-speed")
                self.speedButton.setTitle(Self.speedText(candidate), for: .normal)
                self.logPlaybackStats(context: "speed")
            })
        }
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        presentSheet(sheet)
    }

    @objc private func modeTapped() {
        videoMode = videoMode.next
        playerLayer.videoGravity = videoMode.gravity
        modeButton.setTitle(videoMode.title, for: .normal)
    }

    @objc private func fullscreenTapped() {
        setFullscreen(!isFullscreen, explicit: true)
    }

    @objc private func prevTapped() {
        guard index > 0 else { return }
        saveProgress()
        index -= 1
        loadCurrentEpisode(autoplay: true)
    }

    @objc private func nextTapped() {
        guard index + 1 < playlist.episodes.count else { return }
        saveProgress()
        index += 1
        loadCurrentEpisode(autoplay: true)
    }

    @objc private func episodesTapped() {
        let sheet = UIAlertController(title: "选集（只列已下载的集）", message: nil, preferredStyle: .actionSheet)
        for (offset, episode) in playlist.episodes.enumerated() {
            let label = episode.epLabel.isEmpty ? "第" + String(offset + 1) + "集" : episode.epLabel
            let title = (offset == index ? "✓ " : "") + label
            sheet.addAction(UIAlertAction(title: title, style: .default) { [weak self] _ in
                guard let self = self else { return }
                guard offset != self.index else { return }
                self.saveProgress()
                self.index = offset
                self.loadCurrentEpisode(autoplay: true)
            })
        }
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        presentSheet(sheet)
    }

    /// 全屏状态：先改自己的布局，再让外层更新全局方向掩码。
    /// `explicit` = 用户点的按钮；系统旋转引起的切换不需要反向再抢一次方向。
    private func setFullscreen(_ on: Bool, explicit: Bool = false) {
        guard isFullscreen != on else { return }
        isFullscreen = on
        fullscreenGeneration += 1
        let symbol = on ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
        let configuration = UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold)
        fullscreenButton.setImage(UIImage(systemName: symbol, withConfiguration: configuration), for: .normal)
        applyLayout()
        setNeedsStatusBarAppearanceUpdate()
        onFullscreenChange?(on, explicit)
        setControlsHidden(false)
        startTimers()
        if !on && explicit { scheduleRotationUnlock() }
    }

    /// 主动退出全屏（按钮、返回键、姿态通知都走 setFullscreen）：外层会把界面锁成竖屏，
    /// 而设备本来就竖持时系统不会再发一次方向变更，只靠方向通知解锁就会永远解不开——
    /// 之后再横拿也不会自动进全屏。所以退出这一处统一补一次解锁，并看一眼当前姿态。
    private func scheduleRotationUnlock() {
        let generation = fullscreenGeneration
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            guard let self = self else { return }
            /* 这半秒里又进出过全屏，这次回调就作废，别去解别人上的锁。 */
            guard self.fullscreenGeneration == generation, !self.isFullscreen else { return }
            /* 手还横着就不解：解开会立刻又被判成「横拿」弹回全屏。 */
            guard self.isDevicePortrait else { return }
            self.owner?.unlockOfflineRotation()
        }
    }

    /// 旋转由系统发起（系统未锁方向、手机横拿）：横过来就当全屏，转回竖屏就退出全屏。
    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        let landscape = size.width > size.height
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            guard let self = self else { return }
            if landscape && !self.isFullscreen {
                self.setFullscreen(true)
            } else if !landscape && self.isFullscreen {
                self.setFullscreen(false)
            }
        }
    }

    private func presentSheet(_ sheet: UIAlertController) {
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        }
        present(sheet, animated: true)
    }

    private static func timeText(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "00:00" }
        let total = Int(seconds.rounded())
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let secs = total % 60
        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, secs)
        }
        return String(format: "%02d:%02d", minutes, secs)
    }

    private static func speedText(_ speed: Double) -> String {
        if abs(speed - speed.rounded()) < 0.001 {
            return String(format: "%.0fx", speed)
        }
        return String(format: "%.2fx", speed)
    }


    // MARK: - 离线投屏（build37）

    /// 投屏按钮：竖屏顶栏与横屏全屏是同一套控件，两种布局都看得见。
    /// 已在 DLNA 投屏时再点：把播控面板重新叫出来，不重开搜索。
    @objc private func castTapped() {
        if isDLNACasting {
            castPanelView?.isHidden = false
            setControlsHidden(false)
            return
        }
        guard UserDefaults.standard.bool(forKey: "kj-offline-cast-explained") == false else {
            beginOfflineCast()
            return
        }
        let explain = UIAlertController(title: "投屏需要本地网络", message: "阿噗影视需要搜索同一 Wi‑Fi 内的电视、盒子或电脑 Macast，然后把这集已下载文件发过去播放。继续后系统会询问是否允许访问本地网络；若被关，请到设置 > 阿噗影视 > 本地网络 打开。", preferredStyle: .alert)
        explain.addAction(UIAlertAction(title: "暂不", style: .cancel))
        explain.addAction(UIAlertAction(title: "继续搜索", style: .default) { _ in
            UserDefaults.standard.set(true, forKey: "kj-offline-cast-explained")
            self.beginOfflineCast()
        })
        presentSheet(explain)
    }

    private func beginOfflineCast() {
        guard let episode = current else { return }
        guard FileManager.default.fileExists(atPath: episode.fileURL.path) else {
            showCastMessage("本地视频文件不存在，无法投屏。这一集可能已被删除，请回下载库确认。")
            return
        }
        setControlsHidden(false)
        let server: CastHTTPServer
        do { server = try CastHTTPServer(fileURL: episode.fileURL) }
        catch { showCastMessage("本地视频文件不可读取，无法投屏。"); return }
        castServer?.stop()
        castServer = server
        server.onReady = { [weak self] in self?.beginOfflineCastSearch(server: server) }
        do { try server.start() }
        catch {
            castServer = nil
            showCastMessage("本地投屏服务启动失败。若本地网络被关，请到设置 > 阿噗影视 > 本地网络 打开后重试。")
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak server] in
            guard let self, let server, server.port == 0, self.castServer === server else { return }
            self.showCastMessage("本地网络权限未开启，无法投屏。请到设置 > 阿噗影视 > 本地网络 打开后重试。")
        }
    }

    private func beginOfflineCastSearch(server: CastHTTPServer) {
        guard let episode = current else { return }
        guard let host = LANAddress.localIPv4WithNetmask()?.ip, let url = server.playbackURL(host: host) else {
            server.stop(); castServer = nil
            showCastMessage("无法获取 Wi‑Fi 地址，请确认手机已连接与电视同一个 Wi-Fi 后重试。若本地网络被关，请到设置 > 阿噗影视 > 本地网络 打开。")
            return
        }
        NSLog("[OfflineCast] local file server url=%@ ep=%@", url.absoluteString, episode.epLabel)
        let controller = DLNACastController()
        castController = controller
        let sheet = OfflineCastSheetViewController()
        castSheet = sheet
        controller.onDeviceFound = { [weak sheet] device in sheet?.addDevice(device) }
        controller.onAirPlayName = { [weak sheet] name in sheet?.addAirPlayName(name) }
        controller.onDiscoveryFinished = { [weak sheet] _, hint in sheet?.finishSearch(hint: hint) }
        controller.onMessage = { [weak self] message in self?.showCastMessage(message) }
        sheet.onSelectDevice = { [weak self, weak sheet] device in
            guard let self else { return }
            sheet?.dismiss(animated: true)
            self.startOfflineDLNA(device: device, url: url, fileURL: episode.fileURL)
        }
        sheet.onManualIP = { [weak self, weak sheet] text in
            guard let self else { return }
            let parts = text.split(separator: ":", maxSplits: 1).map(String.init)
            let port = parts.count > 1 ? Int(parts[1]) ?? 80 : 80
            guard let fallback = DLNAProtocol.manualDevice(host: parts[0], port: port) else {
                self.showCastMessage("请输入同一 Wi‑Fi 内的局域网 IP，例如 192.168.1.20:12211。")
                return
            }
            sheet?.dismiss(animated: true)
            controller.probePorts(host: fallback.location.host ?? parts[0], ports: [port, 12211, 49152, 80, 1400]) { [weak self] device in
                guard let self else { return }
                guard let device else {
                    self.showCastMessage("没有读到设备描述，投屏未开始。请确认 Macast 或电视已开机并在同一 Wi-Fi、端口没输错；也可以点列表里的 AirPlay 试试。若本地网络被关，请到设置 > 阿噗影视 > 本地网络 打开。")
                    return
                }
                self.startOfflineDLNA(device: device, url: url, fileURL: episode.fileURL)
            }
        }
        sheet.onAirPlay = { [weak self, weak sheet] in
            guard let self else { return }
            sheet?.dismiss(animated: true)
            self.castServer?.stop(); self.castServer = nil
            self.castController?.stop()
            self.presentAirPlayLocalFile()
        }
        sheet.onCancel = { [weak self] in
            self?.castServer?.stop(); self?.castServer = nil
            self?.castController?.stop()
        }
        present(sheet, animated: true) { controller.discoverOffline() }
    }

    private static func castMimeType(for fileURL: URL) -> String {
        switch fileURL.pathExtension.lowercased() {
        case "m3u8": return "application/vnd.apple.mpegurl"
        case "mkv": return "video/x-matroska"
        case "mov": return "video/quicktime"
        case "m4v": return "video/x-m4v"
        case "ts": return "video/mp2t"
        case "webm": return "video/webm"
        default: return "video/mp4"
        }
    }

    private func startOfflineDLNA(device: DLNADevice, url: URL, fileURL: URL) {
        guard let episode = current else { return }
        let controller = castController ?? DLNACastController()
        castController = controller
        let title = playlist.showTitle + " · " + episode.epLabel
        let positionMs = Int64(player.currentTime().seconds * 1000)
        castPositionSeconds = player.currentTime().seconds
        // 本地播放器静音续播：电视在播自己的副本，手机保持进度同步且进后台不被挂起。
        player.volume = 0
        controller.onMessage = { [weak self] message in self?.showCastMessage(message) }
        controller.onPosition = { [weak self] position, total in
            guard let self else { return }
            self.castPositionSeconds = Double(position) / 1000
            DispatchQueue.main.async {
                guard let slider = self.castSeekSlider else { return }
                if total > 0 { slider.maximumValue = Float(max(1, total) / 1000) }
                if !slider.isTracking { slider.value = Float(position / 1000) }
                self.progressSlider.value = Float(min(self.castPositionSeconds, Double(max(1, slider.maximumValue))))
            }
        }
        controller.onRemoteStopped = { [weak self] in
            NSLog("[OfflineCast] receiver stopped playback; closing cast session")
            self?.stopCastingServices()
        }
        controller.onConnected = { [weak self] in
            guard let self else { return }
            self.isDLNACasting = true
            self.castIsPlaying = true
            self.castButton.tintColor = .systemGreen
            self.playWithRate()
            self.beginCastKeepAlive()
            self.updatePlayButton()
            self.showCastPanel(title: title)
        }
        NSLog("[OfflineCast] SetAVTransportURI device=%@ url=%@ mime=%@", device.name, url.absoluteString, Self.castMimeType(for: fileURL))
        controller.cast(device: device, url: url, title: title, position: positionMs, mime: Self.castMimeType(for: fileURL), monitorsRemoteStop: true)
    }

    private func toggleCastPlayback() {
        guard isDLNACasting else { return }
        if castIsPlaying {
            castController?.pause()
            player.pause()
            castIsPlaying = false
        } else {
            castController?.play()
            playWithRate()
            castIsPlaying = true
        }
        castPlayPauseButton?.setTitle(castIsPlaying ? "暂停" : "播放", for: .normal)
        updatePlayButton()
    }

    private func castSeek(toSeconds seconds: Double) {
        guard isDLNACasting else { return }
        castPositionSeconds = seconds
        castController?.seek(milliseconds: Int64(seconds * 1000))
        seek(to: seconds)
    }

    private func showCastPanel(title: String) {
        castPanelView?.removeFromSuperview()
        let panel = UIView()
        panel.backgroundColor = UIColor(white: 0.08, alpha: 0.97)
        panel.layer.cornerRadius = 14
        panel.translatesAutoresizingMaskIntoConstraints = false
        let label = UILabel()
        label.text = "正在投屏 · " + title
        label.textColor = .white
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.numberOfLines = 1
        let slider = UISlider()
        let duration = player.currentItem?.duration.seconds ?? 0
        slider.minimumValue = 0
        slider.maximumValue = Float(max(1, duration.isFinite ? duration : 1))
        slider.value = Float(min(max(0, castPositionSeconds), Double(slider.maximumValue)))
        slider.accessibilityLabel = "投屏进度"
        slider.addTarget(self, action: #selector(castSliderTouchUp(_:)), for: [.touchUpInside, .touchUpOutside, .touchCancel])
        castSeekSlider = slider
        let playPause = UIButton(type: .system)
        playPause.setTitle(castIsPlaying ? "暂停" : "播放", for: .normal)
        playPause.addTarget(self, action: #selector(castPanelPlayPause), for: .touchUpInside)
        castPlayPauseButton = playPause
        let exit = UIButton(type: .system)
        exit.setTitle("退出投屏", for: .normal)
        exit.tintColor = .systemRed
        exit.addTarget(self, action: #selector(castPanelExit), for: .touchUpInside)
        let row = UIStackView(arrangedSubviews: [playPause, exit])
        row.axis = .horizontal
        row.distribution = .fillEqually
        row.spacing = 12
        let stack = UIStackView(arrangedSubviews: [label, slider, row])
        stack.axis = .vertical
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(stack)
        view.addSubview(panel)
        NSLayoutConstraint.activate([
            panel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            panel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            panel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
            stack.topAnchor.constraint(equalTo: panel.topAnchor, constant: 14),
            stack.bottomAnchor.constraint(equalTo: panel.bottomAnchor, constant: -14),
            stack.leadingAnchor.constraint(equalTo: panel.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -16),
        ])
        castPanelView = panel
        setControlsHidden(false)
    }

    @objc private func castSliderTouchUp(_ slider: UISlider) {
        castSeek(toSeconds: Double(slider.value))
    }

    @objc private func castPanelPlayPause() { toggleCastPlayback() }

    @objc private func castPanelExit() { stopCastingServices(resumeLocal: true) }

    /// 统一收尾：停 DLNA 与本地文件服务、关面板、恢复本机音量。resumeLocal 时从投屏位置续播。
    private func stopCastingServices(resumeLocal: Bool = false) {
        endCastKeepAlive()
        let wasCasting = isDLNACasting
        if wasCasting {
            castController?.onMessage = nil
            castController?.stopPlayback()
        } else {
            castController?.stop()
        }
        castController = nil
        castServer?.stop(); castServer = nil
        castSheet = nil
        castPanelView?.removeFromSuperview(); castPanelView = nil
        castSeekSlider = nil; castPlayPauseButton = nil
        isDLNACasting = false
        castIsPlaying = false
        castButton.tintColor = .white
        if castBackgroundTask != .invalid {
            UIApplication.shared.endBackgroundTask(castBackgroundTask)
            castBackgroundTask = .invalid
        }
        player.volume = 1
        if resumeLocal, wasCasting {
            if castPositionSeconds > 0 { seek(to: castPositionSeconds) }
            playWithRate()
            updatePlayButton()
        }
    }

    private func presentAirPlayLocalFile() {
        guard let episode = current else { return }
        saveProgress()
        let startSeconds = player.currentTime().seconds
        let airPlayer = AVPlayer(url: episode.fileURL)
        airPlayPlayer = airPlayer
        if startSeconds > 0 { airPlayer.seek(to: CMTime(seconds: startSeconds, preferredTimescale: 600)) }
        let controller = AVPlayerViewController()
        controller.player = airPlayer
        controller.delegate = self
        controller.modalPresentationStyle = .fullScreen
        let picker = AVRoutePickerView(frame: .zero)
        picker.tintColor = .white
        picker.activeTintColor = .systemGreen
        picker.prioritizesVideoDevices = true
        picker.translatesAutoresizingMaskIntoConstraints = false
        let shell = UIView()
        shell.backgroundColor = UIColor(white: 0.08, alpha: 0.84)
        shell.layer.cornerRadius = 12
        shell.translatesAutoresizingMaskIntoConstraints = false
        let label = UILabel()
        label.text = "选择 AirPlay 设备"
        label.textColor = .white
        label.font = .preferredFont(forTextStyle: .footnote)
        label.translatesAutoresizingMaskIntoConstraints = false
        shell.addSubview(label)
        shell.addSubview(picker)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: shell.leadingAnchor, constant: 10),
            label.centerYAnchor.constraint(equalTo: shell.centerYAnchor),
            picker.leadingAnchor.constraint(equalTo: label.trailingAnchor, constant: 8),
            picker.trailingAnchor.constraint(equalTo: shell.trailingAnchor, constant: -4),
            picker.centerYAnchor.constraint(equalTo: shell.centerYAnchor),
            picker.widthAnchor.constraint(equalToConstant: 44),
            picker.heightAnchor.constraint(equalToConstant: 44),
            shell.widthAnchor.constraint(equalToConstant: 176),
            shell.heightAnchor.constraint(equalToConstant: 52),
        ])
        if let overlay = controller.contentOverlayView {
            overlay.addSubview(shell)
            NSLayoutConstraint.activate([
                shell.topAnchor.constraint(equalTo: overlay.safeAreaLayoutGuide.topAnchor, constant: 12),
                shell.trailingAnchor.constraint(equalTo: overlay.trailingAnchor, constant: -14),
            ])
        }
        player.pause()
        castButton.tintColor = .systemGreen
        present(controller, animated: true) { airPlayer.play() }
    }

    private func showCastMessage(_ message: String) {
        let alert = UIAlertController(title: "投屏遇到问题", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "知道了", style: .default))
        presentSheet(alert)
    }

    /// 停掉同一个文件的播放（片库删这一集之前会调到这里）。
    func stopIfPlaying(_ fileURL: URL) {
        guard let episode = current,
              episode.fileURL.standardizedFileURL.path == fileURL.standardizedFileURL.path else { return }
        stopCastingServices()
        player.pause()
        saveProgress()
        dismiss(animated: false, completion: nil)
    }
}

// MARK: - 点一下画面：显示 / 隐藏控件（不抢按钮的点击）

extension OfflinePlayerViewController: UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        !(touch.view is UIControl)
    }
}

// MARK: - 选集列表（竖屏时在视频下面）
extension OfflinePlayerViewController: UITableViewDataSource, UITableViewDelegate {
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        playlist.episodes.count
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "episode", for: indexPath)
        let episode = playlist.episodes[indexPath.row]
        var content = cell.defaultContentConfiguration()
        content.text = episode.epLabel
        content.secondaryText = indexPath.row == index ? "正在播放 · 离线文件" : "已下载 · 离线可播"
        content.secondaryTextProperties.color = UIColor.white.withAlphaComponent(0.55)
        content.textProperties.color = .white
        cell.contentConfiguration = content
        cell.backgroundColor = indexPath.row == index ? UIColor(white: 0.16, alpha: 1) : UIColor(white: 0.09, alpha: 1)
        let selected = UIView()
        selected.backgroundColor = UIColor(white: 0.2, alpha: 1)
        cell.selectedBackgroundView = selected
        return cell
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        guard indexPath.row != index else { return }
        saveProgress()
        index = indexPath.row
        loadCurrentEpisode(autoplay: true)
    }
}

// MARK: - AirPlay 本地文件投屏收尾

extension OfflinePlayerViewController: AVPlayerViewControllerDelegate {
    func playerViewController(_ playerViewController: AVPlayerViewController, willEndFullScreenPresentationWithAnimationCoordinator coordinator: UIViewControllerTransitionCoordinator) {
        guard let airPlayer = airPlayPlayer else { return }
        let resumeSeconds = airPlayer.currentTime().seconds
        airPlayPlayer = nil
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            guard let self else { return }
            if resumeSeconds.isFinite, resumeSeconds > 0 { self.seek(to: resumeSeconds) }
            self.player.volume = 1
            self.castButton.tintColor = .white
            self.playWithRate()
            self.updatePlayButton()
        }
    }
}
/// 投屏保活的静音循环音频：本地视频没有音轨时光靠本地播放器进不了音频保活，
/// 用一段无声 WAV 占住音频会话。文件只生成一次，之后复用。
enum CastKeepAliveAudio {
    static func silentLoopFileURL() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("cast-keepalive-silence.wav")
        if FileManager.default.fileExists(atPath: url.path) { return url }
        // 1 秒、8kHz、单声道、16bit 全零采样 WAV（44 字节头 + 16000 字节静音）。
        var data = Data()
        func append16(_ value: UInt16) { var little = value.littleEndian; data.append(Data(bytes: &little, count: 2)) }
        func append32(_ value: UInt32) { var little = value.littleEndian; data.append(Data(bytes: &little, count: 4)) }
        data.append(contentsOf: [UInt8]("RIFF".utf8)); append32(36 + 16000)
        data.append(contentsOf: [UInt8]("WAVE".utf8))
        data.append(contentsOf: [UInt8]("fmt ".utf8)); append32(16); append16(1); append16(1)
        append32(8000); append32(16000); append16(2); append16(16)
        data.append(contentsOf: [UInt8]("data".utf8)); append32(16000)
        data.append(Data(repeating: 0, count: 16000))
        try? data.write(to: url, options: .atomic)
        return url
    }
}
/// 离线播放要出声：静音开关不该把视频变成哑的；退出时把会话还回去，
/// 免得锁屏后再也听不到别的 App。
enum IosAudioSession {
    static func playback() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .moviePlayback, options: [])
        try? session.setActive(true)
    }

    static func release() {
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }
}
