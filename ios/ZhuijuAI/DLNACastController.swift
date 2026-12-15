import Foundation
import Network
import UIKit

/// DLNA/UPnP 投屏会话。网络工作全部在后台队列执行，UI 只负责展示设备和遥控按钮。
final class DLNACastController {
    private let queue = DispatchQueue(label: "org.dpdns.zhuiju.dlna")
    private var multicastGroup: NWConnectionGroup?
    private var session: URLSession?
    private(set) var device: DLNADevice?
    private(set) var currentURL: URL?
    private(set) var title = ""
    var onDevices: (([DLNADevice]) -> Void)?
    var onMessage: ((String) -> Void)?
    var onConnected: (() -> Void)?
    var onPosition: ((Int64, Int64) -> Void)?
    private var positionTimer: DispatchSourceTimer?
    private var devices: [DLNADevice] = []
    private var discoveryDeadline: DispatchWorkItem?

    func discover() {
        devices = []
        discoveryDeadline?.cancel()
        let deadline = DispatchWorkItem { [weak self] in
            self?.multicastGroup?.cancel()
            self?.multicastGroup = nil
            self?.finishDiscovery()
        }
        discoveryDeadline = deadline
        queue.asyncAfter(deadline: .now() + 5, execute: deadline)
        let content = DLNAProtocol.searchRequest()
        guard let port = NWEndpoint.Port(rawValue: 1900),
              let group = try? NWMulticastGroup(for: [.hostPort(host: NWEndpoint.Host("239.255.255.250"), port: port)]),
              let connection = try? NWConnectionGroup(with: group, using: .udp) else { finishDiscovery(); return }
        multicastGroup = connection
        connection.setReceiveHandler(maximumMessageSize: 65535, rejectOversizedMessages: true) { [weak self] _, content, _, _ in
            guard let self, let content, let raw = String(data: content, encoding: .utf8),
                  let response = DLNAProtocol.parseSSDP(raw, address: "") else { return }
            self.fetchDescription(response.location)
        }
        connection.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            if case .ready = state { self.sendSearch(connection, content: content) }
            if case .failed = state { self.finishDiscovery() }
        }
        connection.start(queue: queue)
    }

    func stop() {
        positionTimer?.cancel(); positionTimer = nil
        discoveryDeadline?.cancel(); discoveryDeadline = nil
        multicastGroup?.cancel(); multicastGroup = nil
        session?.invalidateAndCancel(); session = nil
        device = nil; currentURL = nil
    }

    func cast(device: DLNADevice, url: URL, title: String, position: Int64 = 0, mime: String = "video/mp4") {
        self.device = device; self.currentURL = url; self.title = title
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

    private func sendSearch(_ connection: NWConnectionGroup, content: Data) {
        connection.send(content: content, to: nil, completion: .contentProcessed { [weak self] _ in
            guard let self else { return }
            self.queue.asyncAfter(deadline: .now() + 3) { self.sendSearch(connection, content: content) }
        })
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

    private func receive(_ connection: NWConnection) {
        connection.receiveMessage { [weak self] data, _, _, error in
            guard let self else { return }
            if let data, let raw = String(data: data, encoding: .utf8), let parsed = DLNAProtocol.parseSSDP(raw, address: "") {
                self.fetchDescription(parsed.location)
            }
            if error == nil { self.receive(connection) } else { self.finishDiscovery() }
        }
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

    private func finishDiscovery() { DispatchQueue.main.async { [weak self] in self?.onDevices?(self?.devices ?? []) } }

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
