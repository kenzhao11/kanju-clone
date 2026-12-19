import Darwin
import Foundation
import Network
import UIKit

/// 本机 Wi-Fi 的 IPv4 与子网掩码（单播扫描范围）。优先 en0，排除回环/链路本地。
enum LANAddress {
    static func localIPv4WithNetmask() -> (ip: String, netmask: String)? {
        var candidates: [(name: String, ip: String, mask: String)] = []
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
        defer { freeifaddrs(ifaddr) }
        for ptr in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let interface = ptr.pointee
            guard interface.ifa_addr.pointee.sa_family == sa_family_t(AF_INET) else { continue }
            let name = String(cString: interface.ifa_name)
            guard name.hasPrefix("en") || name.hasPrefix("bridge") else { continue }
            func text(_ raw: UnsafeRawPointer?) -> String? {
                guard let raw else { return nil }
                let address = raw.assumingMemoryBound(to: sockaddr_in.self).pointee.sin_addr
                var host = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                let converted = withUnsafePointer(to: address) { pointer in inet_ntop(AF_INET, pointer, &host, socklen_t(host.count)) }
                return converted != nil ? String(cString: host) : nil
            }
            guard let ip = text(UnsafeRawPointer(interface.ifa_addr)), !ip.hasPrefix("169.254."), !ip.hasPrefix("127.") else { continue }
            let mask = interface.ifa_netmask.map { text(UnsafeRawPointer($0)) } ?? nil
            candidates.append((name, ip, mask ?? "255.255.255.0"))
        }
        if let en0 = candidates.first(where: { $0.name == "en0" }) { return (en0.ip, en0.mask) }
        guard let first = candidates.first else { return nil }
        return (first.ip, first.mask)
    }
}

/// DLNA/UPnP 投屏会话。网络工作全部在后台队列执行，UI 只负责展示设备和遥控按钮。
final class DLNACastController {
    private let queue = DispatchQueue(label: "org.dpdns.zhuiju.dlna")
    private var browsers: [NWBrowser] = []
    private var multicastGroup: NWConnectionGroup?
    private var udpSocket: Int32 = -1
    private var discoveryGeneration = 0
    private var session: URLSession?
    private(set) var device: DLNADevice?
    private(set) var currentURL: URL?
    private(set) var title = ""
    var onDevices: (([DLNADevice]) -> Void)?
    /// 边搜边报：每发现一台（描述已拉到）就回调一次，列表可以逐台长出来。
    var onDeviceFound: ((DLNADevice) -> Void)?
    /// Bonjour 补到的 AirPlay 接收端名字（只能走系统 AirPlay，不能当 DLNA 控）。
    var onAirPlayName: ((String) -> Void)?
    /// 搜索结束：参数是（全部设备，失败时的中文提示）。有设备时提示为 nil。
    var onDiscoveryFinished: (([DLNADevice], String?) -> Void)?
    var onMessage: ((String) -> Void)?
    var onConnected: (() -> Void)?
    /// 电视端自己停播（连着几轮轮询都是 STOPPED）时通知播放器收尾关保活。
    var onPosition: ((Int64, Int64) -> Void)?
    /// 电视端自己停播（连着几轮轮询都是 STOPPED）时通知播放器收尾关保活。
    var onRemoteStopped: (() -> Void)?
    private var positionTimer: DispatchSourceTimer?
    /// 电视端停播检测只服务离线投屏保活收尾（build38 REG-046 审核返工）：默认关闭，
    /// 在线投屏共用本控制器和位置轮询，不开这个开关就不查 GetTransportInfo、绝不自停。
    private(set) var monitorsRemoteStop = false
    private var remoteStoppedPolls = 0
    private var remoteStopHandled = false
    private var devices: [DLNADevice] = []
    private var discoveryDeadline: DispatchWorkItem?

    /// 在线投屏发现（build36 原行为，不动）：SSDP 组播 239.255.255.250，5 秒窗口、每 3 秒重发，
    /// 描述拉到就回调 `onDevices`。WebViewController 两处在线/本地文件投屏仍走这条。
    func discover() {
        stopDiscovery()
        devices = []
        let deadline = DispatchWorkItem { [weak self] in
            self?.multicastGroup?.cancel()
            self?.multicastGroup = nil
            self?.finishDiscoveryOnline()
        }
        discoveryDeadline = deadline
        queue.asyncAfter(deadline: .now() + 5, execute: deadline)
        let content = DLNAProtocol.searchRequest()
        guard let port = NWEndpoint.Port(rawValue: 1900),
              let group = try? NWMulticastGroup(for: [.hostPort(host: NWEndpoint.Host("239.255.255.250"), port: port)]),
              let connection = try? NWConnectionGroup(with: group, using: .udp) else { finishDiscoveryOnline(); return }
        multicastGroup = connection
        connection.setReceiveHandler(maximumMessageSize: 65535, rejectOversizedMessages: true) { [weak self] _, content, _ in
            guard let self, let content, let raw = String(data: content, encoding: .utf8),
                  let response = DLNAProtocol.parseSSDP(raw, address: "") else { return }
            self.fetchDescription(response.location)
        }
        connection.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            if case .ready = state { self.sendSearch(connection, content: content) }
            if case .failed = state { self.finishDiscoveryOnline() }
        }
        connection.start(queue: queue)
    }

    private func sendSearch(_ connection: NWConnectionGroup, content: Data) {
        connection.send(content: content, to: nil) { [weak self] _ in
            guard let self else { return }
            self.queue.asyncAfter(deadline: .now() + 3) { self.sendSearch(connection, content: content) }
        }
    }

    private func finishDiscoveryOnline() { DispatchQueue.main.async { [weak self] in self?.onDevices?(self?.devices ?? []) } }

    /// 离线投屏发现（build37 新增，只供离线播放器）：主路单播扫同网段，Bonjour 补 AirPlay 名字。
    /// 不用组播（侧载包没有 multicast entitlement）；每步写 `[CastDiscovery]` 日志。
    func discoverOffline() {
        stopDiscovery()
        devices = []
        discoveryGeneration += 1
        let generation = discoveryGeneration
        startBonjourBrowsers(generation: generation)
        queue.async { [weak self] in self?.unicastSweep(generation: generation) }
    }

    private func stopDiscovery() {
        discoveryGeneration += 1 // 让在途的扫网循环与描述拉取作废
        discoveryDeadline?.cancel(); discoveryDeadline = nil
        multicastGroup?.cancel(); multicastGroup = nil
        for browser in browsers { browser.cancel() }
        browsers = []
        if udpSocket >= 0 { close(udpSocket); udpSocket = -1 }
    }

    private func startBonjourBrowsers(generation: Int) {
        // _airplay._tcp / _raop._tcp：名字上报给列表，点选走系统 AirPlay。
        for type in ["_airplay._tcp", "_raop._tcp"] {
            let browser = NWBrowser(for: .bonjour(type: type, domain: nil), using: NWParameters.tcp)
            browser.browseResultsChangedHandler = { [weak self] results, _ in
                guard let self, generation == self.discoveryGeneration else { return }
                let names = results.compactMap { result -> String? in
                    if case .service(let name, _, _, _) = result.endpoint { return name }
                    return nil
                }.sorted()
                for name in names {
                    NSLog("[CastDiscovery] bonjour %@ found %@", type, name)
                    DispatchQueue.main.async { self.onAirPlayName?(name) }
                }
            }
            browser.stateUpdateHandler = { state in
                if case .failed(let error) = state {
                    NSLog("[CastDiscovery] bonjour %@ failed %@", type, error.localizedDescription)
                }
            }
            browsers.append(browser)
            browser.start(queue: queue)
        }
    }

    private func unicastSweep(generation: Int) {
        guard let local = LANAddress.localIPv4WithNetmask() else {
            NSLog("[CastDiscovery] no LAN IPv4 address (Wi-Fi not connected?)")
            finishDiscovery(generation: generation, hint: "没有拿到本机 Wi-Fi 地址，请确认手机已连上与电视同一个 Wi-Fi 后重试。若本地网络被关，请到设置 > 阿噗影视 > 本地网络 打开。")
            return
        }
        let targets = DLNAProtocol.subnetAddresses(localIP: local.ip, netmask: local.netmask)
        NSLog("[CastDiscovery] local=%@ mask=%@ targets=%d", local.ip, local.netmask, targets.count)
        guard !targets.isEmpty else {
            finishDiscovery(generation: generation, hint: "无法确定同一网段的设备地址，请确认 Wi-Fi 已连接后重试。若本地网络被关，请到设置 > 阿噗影视 > 本地网络 打开。")
            return
        }
        let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else {
            NSLog("[CastDiscovery] UDP socket failed errno=%d", errno)
            finishDiscovery(generation: generation, hint: "无法在本机网络上搜索设备。若本地网络被关，请到设置 > 阿噗影视 > 本地网络 打开后重试。")
            return
        }
        udpSocket = fd
        var sent = 0
        var lastError: Int32 = 0
        for host in targets {
            guard generation == discoveryGeneration else { close(fd); if udpSocket == fd { udpSocket = -1 }; return }
            for st in [DLNAProtocol.mediaRenderer, "ssdp:all"] {
                let packet = DLNAProtocol.unicastSearchRequest(searchTarget: st, destinationHost: host)
                var addr = sockaddr_in()
                addr.sin_family = sa_family_t(AF_INET)
                addr.sin_port = UInt16(1900).bigEndian
                if inet_pton(AF_INET, host, &addr.sin_addr) == 1 {
                    let bytes = [UInt8](packet.utf8)
                    let result = bytes.withUnsafeBufferPointer { buf in
                        sendto(fd, UnsafeRawPointer(buf.baseAddress), buf.count, 0, UnsafeRawPointer(&addr).assumingMemoryBound(to: sockaddr.self), socklen_t(MemoryLayout<sockaddr_in>.size))
                    }
                    if result >= 0 { sent += 1 } else { lastError = errno }
                }
            }
        }
        NSLog("[CastDiscovery] unicast M-SEARCH sent=%d lastError=%d targets=%d", sent, lastError, targets.count)
        var locations: [URL] = []
        let deadline = Date().addingTimeInterval(3)
        var buffer = [UInt8](repeating: 0, count: 65535)
        while Date() < deadline, generation == discoveryGeneration {
            var pfd = pollfd(); pfd.fd = fd; pfd.events = Int16(POLLIN); pfd.revents = 0
            let ready = poll(&pfd, 1, 250)
            if ready <= 0 { continue }
            var from = sockaddr_in()
            var fromLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let received = recvfrom(fd, &buffer, buffer.count, 0, UnsafeMutableRawPointer(&from).assumingMemoryBound(to: sockaddr.self), &fromLen)
            guard received > 0 else { continue }
            var senderHost = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            _ = inet_ntop(AF_INET, &from.sin_addr, &senderHost, socklen_t(senderHost.count))
            let sender = String(cString: senderHost)
            let raw = String(bytes: buffer[0..<received], encoding: .utf8) ?? ""
            guard let parsed = DLNAProtocol.parseSSDP(raw, address: sender) else {
                NSLog("[CastDiscovery] unicast response from %@ ignored (not a valid LAN SSDP 200)", sender)
                continue
            }
            NSLog("[CastDiscovery] unicast response from %@ LOCATION=%@ ST=%@", sender, parsed.location.absoluteString, parsed.searchTarget)
            if !locations.contains(parsed.location) {
                locations.append(parsed.location)
                fetchDescription(parsed.location, generation: generation)
            }
        }
        if udpSocket == fd { close(fd); udpSocket = -1 }
        guard generation == discoveryGeneration else { return }
        NSLog("[CastDiscovery] sweep done responses=%d sent=%d", locations.count, sent)
        queue.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self, generation == self.discoveryGeneration else { return }
            let hint = self.devices.isEmpty
                ? "没有找到设备。请确认手机和电视在同一个 Wi-Fi、接收端已开启；Macast 请保持运行。若本地网络被关，请到设置 > 阿噗影视 > 本地网络 打开。也可以用底部手动 IP 添加。"
                : nil
            self.finishDiscovery(generation: generation, hint: hint)
        }
    }

    func stop() {
        positionTimer?.cancel(); positionTimer = nil
        stopDiscovery()
        session?.invalidateAndCancel(); session = nil
        device = nil; currentURL = nil
        monitorsRemoteStop = false; remoteStoppedPolls = 0; remoteStopHandled = false
    }

    func cast(device: DLNADevice, url: URL, title: String, position: Int64 = 0, mime: String = "video/mp4", monitorsRemoteStop: Bool = false) {
        self.device = device; self.currentURL = url; self.title = title
        self.monitorsRemoteStop = monitorsRemoteStop
        remoteStoppedPolls = 0; remoteStopHandled = false
        post(device.avTransportURL, service: device.avTransportServiceType.isEmpty ? DLNAProtocol.avTransport : device.avTransportServiceType, action: "SetAVTransportURI", body: DLNAProtocol.setAVTransportURI(uri: url.absoluteString, metadata: DLNAProtocol.videoMetadata(title: title, mime: mime, uri: url.absoluteString))) { [weak self] error in
            if let error { self?.onMessage?("设备不接受这一集的地址，请换线路试试") ; return }
            self?.play()
            if position > 0 { self?.seek(milliseconds: position) }
            self?.startPositionPolling()
            self?.onConnected?()
        }
    }

    func play() { guard let device else { return }; post(device.avTransportURL, service: device.avTransportServiceType, action: "Play", body: DLNAProtocol.play(), completion: nil) }
    func pause() { guard let device else { return }; post(device.avTransportURL, service: device.avTransportServiceType, action: "Pause", body: DLNAProtocol.pause(), completion: nil) }
    func stopPlayback() { guard let device else { return }; post(device.avTransportURL, service: device.avTransportServiceType, action: "Stop", body: DLNAProtocol.stop(), completion: nil); stop() }
    func seek(milliseconds: Int64) { guard let device else { return }; post(device.avTransportURL, service: device.avTransportServiceType, action: "Seek", body: DLNAProtocol.seek(milliseconds: milliseconds), completion: nil) }
    func setVolume(_ value: Int) { guard let device, let url = device.renderingControlURL else { return }; post(url, service: device.renderingControlServiceType.isEmpty ? DLNAProtocol.renderingControl : device.renderingControlServiceType, action: "SetVolume", body: DLNAProtocol.setVolume(value), completion: nil) }

    private func startPositionPolling() {
        positionTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 2)
        timer.setEventHandler { [weak self] in self?.pollPosition() }
        positionTimer = timer
        timer.resume()
    }

    private func pollPosition() {
        getPosition { [weak self] position, duration in self?.onPosition?(position, duration) }
        // 仅离线投屏会话查电视端状态并自动收尾；在线投屏保持原行为（只报位置，不自停）。
        guard monitorsRemoteStop else { return }
        getTransportInfo { [weak self] state in
            guard let self else { return }
            // 刚点播时接收端可能先回一两轮 STOPPED（过渡态），连满 3 轮（约 6 秒）才算电视端真停。
            if state == "STOPPED" {
                self.remoteStoppedPolls += 1
                if self.remoteStoppedPolls >= 3, !self.remoteStopHandled {
                    self.remoteStopHandled = true
                    NSLog("[OfflineCast] receiver reported STOPPED for %d polls, closing cast session", self.remoteStoppedPolls)
                    self.stop()
                    self.onRemoteStopped?()
                }
            } else if state != nil {
                self.remoteStoppedPolls = 0
            }
        }
    }

    private func getTransportInfo(completion: @escaping (String?) -> Void) {
        guard let device else { completion(nil); return }
        var request = URLRequest(url: device.avTransportURL); request.httpMethod = "POST"
        request.setValue("text/xml; charset=\"utf-8\"", forHTTPHeaderField: "Content-Type")
        request.setValue(DLNAProtocol.soapAction(device.avTransportServiceType, "GetTransportInfo"), forHTTPHeaderField: "SOAPACTION")
        request.httpBody = Data(DLNAProtocol.getTransportInfo().utf8)
        URLSession(configuration: .ephemeral).dataTask(with: request) { data, _, _ in
            let xml = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            completion(DLNAProtocol.transportState(xml))
        }.resume()
    }

    private func getPosition(completion: @escaping (Int64, Int64) -> Void) {
        guard let device else { completion(0, 0); return }
        var request = URLRequest(url: device.avTransportURL); request.httpMethod = "POST"
        request.setValue("text/xml; charset=\"utf-8\"", forHTTPHeaderField: "Content-Type")
        request.setValue(DLNAProtocol.soapAction(device.avTransportServiceType, "GetPositionInfo"), forHTTPHeaderField: "SOAPACTION")
        request.httpBody = Data(DLNAProtocol.getPositionInfo().utf8)
        URLSession(configuration: .ephemeral).dataTask(with: request) { data, _, _ in
            let xml = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            completion(DLNAProtocol.timeMilliseconds(DLNAProtocol.tag(xml, "RelTime")), DLNAProtocol.timeMilliseconds(DLNAProtocol.tag(xml, "TrackDuration")))
        }.resume()
    }

    func probe(host: String, port: Int, completion: @escaping (DLNADevice?) -> Void) {
        probePorts(host: host, ports: [port], completion: completion)
    }

    func probePorts(host: String, ports: [Int] = [12211, 49152, 80, 1400], completion: @escaping (DLNADevice?) -> Void) {
        probePorts(host: host, ports: ports, index: 0, completion: completion)
    }

    private func probePorts(host: String, ports: [Int], index: Int, completion: @escaping (DLNADevice?) -> Void) {
        guard index < ports.count, let url = URL(string: "http://\(host):\(ports[index])/" ) else { completion(nil); return }
        let paths = ["/rootDesc.xml", "/description.xml", "/dd.xml", "/"]
        probe(host: host, base: url, paths: paths) { [weak self] device in
            if let device { completion(device) }
            else if let self { self.probePorts(host: host, ports: ports, index: index + 1, completion: completion) }
            else { completion(nil) }
        }
    }

    private func probe(host: String, base: URL, paths: [String], completion: @escaping (DLNADevice?) -> Void) {
        guard let path = paths.first else { completion(nil); return }
        let url = URL(string: path, relativeTo: base)!.absoluteURL
        var request = URLRequest(url: url); request.timeoutInterval = 1.5
        URLSession(configuration: .ephemeral).dataTask(with: request) { [weak self] data, response, _ in
            if let data, (response as? HTTPURLResponse)?.statusCode == 200,
               let xml = String(data: data, encoding: .utf8),
               let device = DLNAProtocol.parseDescription(xml, location: url) {
                DispatchQueue.main.async { completion(device) }; return
            }
            self?.probe(host: host, base: base, paths: Array(paths.dropFirst()), completion: completion)
        }.resume()
    }

    private func fetchDescription(_ location: URL) {
        var request = URLRequest(url: location); request.timeoutInterval = 3
        let task = URLSession(configuration: .ephemeral).dataTask(with: request) { [weak self] data, _, _ in
            guard let self, let data, let xml = String(data: data, encoding: .utf8), let info = DLNAProtocol.parseDescription(xml, location: location) else { return }
            self.queue.async {
                if !self.devices.contains(where: { $0.location == info.location }) { self.devices.append(info); DispatchQueue.main.async { self.onDevices?(self.devices) } }
            }
        }
        task.resume()
    }

    private func fetchDescription(_ location: URL, generation: Int) {
        var request = URLRequest(url: location); request.timeoutInterval = 3
        let task = URLSession(configuration: .ephemeral).dataTask(with: request) { [weak self] data, _, error in
            guard let self else { return }
            guard let data, let xml = String(data: data, encoding: .utf8), let info = DLNAProtocol.parseDescription(xml, location: location) else {
                if let error { NSLog("[CastDiscovery] description fetch failed %@ error=%@", location.absoluteString, error.localizedDescription) }
                return
            }
            NSLog("[CastDiscovery] device found name=%@ location=%@ avTransport=%@", info.name, info.location.absoluteString, info.avTransportURL.absoluteString)
            self.queue.async {
                guard generation == self.discoveryGeneration else { return }
                if !self.devices.contains(where: { $0.location == info.location }) {
                    self.devices.append(info)
                    DispatchQueue.main.async { self.onDeviceFound?(info) }
                }
            }
        }
        task.resume()
    }

    private func finishDiscovery(generation: Int, hint: String?) {
        guard generation == discoveryGeneration else { return }
        for browser in browsers { browser.cancel() }
        browsers = []
        let found = devices
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.onDevices?(found)
            self.onDiscoveryFinished?(found, found.isEmpty ? (hint ?? "没有找到设备，请确认同一 Wi-Fi 并开启接收端。") : nil)
        }
    }

    private func post(_ url: URL, service: String, action: String, body: String, completion: ((Error?) -> Void)?) {
        var request = URLRequest(url: url); request.httpMethod = "POST"; request.timeoutInterval = 8
        request.setValue("text/xml; charset=\"utf-8\"", forHTTPHeaderField: "Content-Type")
        request.setValue(DLNAProtocol.soapAction(service, action), forHTTPHeaderField: "SOAPACTION")
        request.httpBody = Data(body.utf8)
        let task = URLSession(configuration: .ephemeral).dataTask(with: request) { [weak self] _, response, error in
            var failed = error
            if failed == nil, let status = (response as? HTTPURLResponse)?.statusCode, status >= 400 {
                failed = NSError(domain: "DLNA", code: status)
            }
            DispatchQueue.main.async { completion?(failed); if failed != nil { self?.onMessage?("设备没有接受这个操作，请确认同一 Wi‑Fi") } }
        }
        task.resume()
    }
}
