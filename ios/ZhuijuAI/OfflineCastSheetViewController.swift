import AVKit
import UIKit

/// 离线投屏设备列表（build37）：边搜边显示 friendlyName，手动 IP 固定在底部备用，
/// 顶部放系统 AirPlay 按钮（AVRoutePickerView）。在线投屏不走这里。
final class OfflineCastSheetViewController: UIViewController {

    var onSelectDevice: ((DLNADevice) -> Void)?
    var onManualIP: ((String) -> Void)?
    /// 点 AirPlay 区域：由播放器起 AVPlayerViewController 投本地文件。
    var onAirPlay: (() -> Void)?
    var onCancel: (() -> Void)?

    private(set) var devices: [DLNADevice] = []
    private var airPlayNames: [String] = []
    private var searching = true
    private var finishHint: String?

    var deviceCount: Int { devices.count }

    var statusText: String {
        if !devices.isEmpty { return "找到 \(devices.count) 台设备，点选即可投屏" }
        if searching { return "正在搜索同一 Wi-Fi 内的电视、电脑和 Macast…" }
        if let finishHint { return finishHint }
        return "没有找到设备。若本地网络被关，请到设置 > 阿噗影视 > 本地网络 打开；也可以在底部输入设备 IP。"
    }

    private let titleLabel = UILabel()
    private let statusLabel = UILabel()
    private let closeButton = UIButton(type: .system)
    private let tableView = UITableView(frame: .zero, style: .plain)
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let manualField = UITextField()
    private let manualButton = UIButton(type: .system)
    private let manualHint = UILabel()
    private let airPlayBar = UIView()
    private let airPlayLabel = UILabel()
    private let airPlayPicker = AVRoutePickerView(frame: .zero)

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = UIColor(white: 0.09, alpha: 1)
        modalPresentationStyle = .pageSheet

        titleLabel.text = "投屏到电视或电脑"
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.textColor = .white
        titleLabel.translatesAutoresizingMaskIntoConstraints = false

        closeButton.setTitle("关闭", for: .normal)
        closeButton.tintColor = .white
        closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        closeButton.translatesAutoresizingMaskIntoConstraints = false

        statusLabel.font = .preferredFont(forTextStyle: .footnote)
        statusLabel.textColor = UIColor.white.withAlphaComponent(0.7)
        statusLabel.numberOfLines = 0
        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        refreshStatus()

        spinner.color = .white
        spinner.startAnimating()
        spinner.translatesAutoresizingMaskIntoConstraints = false

        tableView.backgroundColor = .clear
        tableView.separatorColor = UIColor(white: 0.25, alpha: 1)
        tableView.dataSource = self
        tableView.delegate = self
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "airplayName")
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "device")
        tableView.translatesAutoresizingMaskIntoConstraints = false

        // 手动 IP 固定底部（列表底部备用，不随搜索结果滚动走）
        manualField.placeholder = "手动输入设备 IP，如 192.168.1.20:12211"
        manualField.textColor = .white
        manualField.font = .preferredFont(forTextStyle: .subheadline)
        manualField.keyboardType = .decimalPad
        manualField.autocorrectionType = .no
        manualField.autocapitalizationType = .none
        manualField.accessibilityIdentifier = "offlineCastManualIPField"
        manualField.borderStyle = .roundedRect
        manualField.translatesAutoresizingMaskIntoConstraints = false

        manualButton.setTitle("连接", for: .normal)
        manualButton.accessibilityIdentifier = "offlineCastManualConnect"
        manualButton.addTarget(self, action: #selector(manualTapped), for: .touchUpInside)
        manualButton.translatesAutoresizingMaskIntoConstraints = false

        manualHint.text = "搜不到时手动添加（Macast 常用端口 12211）"
        manualHint.font = .preferredFont(forTextStyle: .caption1)
        manualHint.textColor = UIColor.white.withAlphaComponent(0.55)
        manualHint.translatesAutoresizingMaskIntoConstraints = false

        // 系统 AirPlay 按钮固定在列表上方：点按钮本身选路由，点标签行走 AVPlayer 投本地文件。
        airPlayLabel.text = "AirPlay（苹果电视 / Mac）"
        airPlayLabel.font = .preferredFont(forTextStyle: .subheadline)
        airPlayLabel.textColor = .white
        airPlayLabel.translatesAutoresizingMaskIntoConstraints = false
        airPlayPicker.tintColor = .white
        airPlayPicker.activeTintColor = .systemGreen
        airPlayPicker.prioritizesVideoDevices = true
        airPlayPicker.translatesAutoresizingMaskIntoConstraints = false
        airPlayBar.translatesAutoresizingMaskIntoConstraints = false
        airPlayBar.addSubview(airPlayLabel)
        airPlayBar.addSubview(airPlayPicker)

        view.addSubview(airPlayBar)
        view.addSubview(titleLabel)
        view.addSubview(closeButton)
        view.addSubview(statusLabel)
        view.addSubview(spinner)
        view.addSubview(tableView)
        view.addSubview(manualHint)
        view.addSubview(manualField)
        view.addSubview(manualButton)

        NSLayoutConstraint.activate([
            titleLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            titleLabel.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 14),
            closeButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            closeButton.centerYAnchor.constraint(equalTo: titleLabel.centerYAnchor),

            statusLabel.leadingAnchor.constraint(equalTo: titleLabel.leadingAnchor),
            statusLabel.trailingAnchor.constraint(equalTo: spinner.leadingAnchor, constant: -8),
            statusLabel.topAnchor.constraint(equalTo: titleLabel.bottomAnchor, constant: 6),

            spinner.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            spinner.centerYAnchor.constraint(equalTo: statusLabel.centerYAnchor),

            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            airPlayBar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            airPlayBar.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            airPlayBar.topAnchor.constraint(equalTo: statusLabel.bottomAnchor, constant: 8),
            airPlayBar.heightAnchor.constraint(equalToConstant: 48),
            airPlayLabel.leadingAnchor.constraint(equalTo: airPlayBar.leadingAnchor),
            airPlayLabel.centerYAnchor.constraint(equalTo: airPlayBar.centerYAnchor),
            airPlayPicker.trailingAnchor.constraint(equalTo: airPlayBar.trailingAnchor),
            airPlayPicker.centerYAnchor.constraint(equalTo: airPlayBar.centerYAnchor),
            airPlayPicker.widthAnchor.constraint(equalToConstant: 44),
            airPlayPicker.heightAnchor.constraint(equalToConstant: 44),

            tableView.topAnchor.constraint(equalTo: airPlayBar.bottomAnchor, constant: 6),
            tableView.bottomAnchor.constraint(equalTo: manualHint.topAnchor, constant: -8),

            manualHint.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            manualHint.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),

            manualField.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            manualField.topAnchor.constraint(equalTo: manualHint.bottomAnchor, constant: 8),
            manualField.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),

            manualButton.leadingAnchor.constraint(equalTo: manualField.trailingAnchor, constant: 10),
            manualButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            manualButton.centerYAnchor.constraint(equalTo: manualField.centerYAnchor),
            manualButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 56),
        ])
    }

    /// 边搜边显示：新设备到一台长出一行，friendlyName 直接是行标题。
    func addDevice(_ device: DLNADevice) {
        guard !devices.contains(where: { $0.location == device.location }) else { return }
        devices.append(device)
        spinner.stopAnimating()
        refreshStatus()
        tableView.reloadData()
    }

    func addAirPlayName(_ name: String) {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, !airPlayNames.contains(clean) else { return }
        airPlayNames.append(clean)
        tableView.reloadData()
    }

    /// 搜索结束：仍为空时显示调用方给的中文提示（必须包含本地网络设置指引），不静默。
    func finishSearch(hint: String?) {
        searching = false
        spinner.stopAnimating()
        finishHint = hint
        refreshStatus()
        tableView.reloadData()
    }

    private func refreshStatus() {
        guard isViewLoaded else { return }
        statusLabel.text = statusText
    }

    @objc private func closeTapped() {
        onCancel?()
        dismiss(animated: true)
    }

    @objc private func manualTapped() {
        let text = (manualField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            let alert = UIAlertController(title: "还没输入 IP", message: "请输入电视或 Macast 的局域网 IP，例如 192.168.1.20:12211。", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "知道了", style: .default))
            present(alert, animated: true)
            return
        }
        view.endEditing(true)
        onManualIP?(text)
    }
}

extension OfflineCastSheetViewController: UITableViewDataSource, UITableViewDelegate {
    private enum Section: Int, CaseIterable { case airPlayNames, devices }

    func numberOfSections(in tableView: UITableView) -> Int { Section.allCases.count }

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        switch Section(rawValue: section) {
        case .airPlayNames: return airPlayNames.count
        case .devices: return devices.count
        case nil: return 0
        }
    }

    func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        switch Section(rawValue: section) {
        case .airPlayNames: return airPlayNames.isEmpty ? nil : "附近的 AirPlay 设备"
        case .devices: return devices.isEmpty ? nil : "电视 / 电脑（DLNA）"
        case nil: return nil
        }
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        switch Section(rawValue: indexPath.section) {
        case .airPlayNames:
            let cell = tableView.dequeueReusableCell(withIdentifier: "airplayName", for: indexPath)
            cell.backgroundColor = .clear
            var configuration = cell.defaultContentConfiguration()
            configuration.text = airPlayNames[indexPath.row]
            configuration.image = UIImage(systemName: "airplayvideo")
            configuration.textProperties.color = .white
            cell.contentConfiguration = configuration
            cell.accessoryType = .disclosureIndicator
            return cell
        case .devices, nil:
            let cell = tableView.dequeueReusableCell(withIdentifier: "device", for: indexPath)
            cell.backgroundColor = .clear
            let device = devices[indexPath.row]
            var configuration = cell.defaultContentConfiguration()
            configuration.text = device.name.isEmpty ? (device.location.host ?? "电视/电脑") : device.name
            let maker = device.manufacturer.isEmpty ? "" : device.manufacturer + " · "
            configuration.secondaryText = maker + (device.location.host ?? "")
            configuration.image = UIImage(systemName: "tv")
            configuration.textProperties.color = .white
            configuration.secondaryTextProperties.color = UIColor.white.withAlphaComponent(0.6)
            cell.contentConfiguration = configuration
            cell.accessoryType = .disclosureIndicator
            return cell
        }
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch Section(rawValue: indexPath.section) {
        case .airPlayNames:
            onAirPlay?()
        case .devices:
            onSelectDevice?(devices[indexPath.row])
        case nil:
            break
        }
    }
}
