import AVFoundation
import Foundation

/// build35（REG-043）：自写 MPEG-TS 解复用 → AVAssetWriter passthrough。
///
/// 为什么不用 AVAssetReader：模拟器实测（run 49470517415）AVURLAsset 对裸 .ts
/// 报 -11828「无法打开」，对本地 m3u8 播放列表 tracks 永远为空、duration 报错、
/// AVAssetReader 建不出来。iOS 只在流式 HLS 里解 TS，不读本地 TS 文件。
/// 所以自己解析 TS：PAT→PMT 找流，PES 组装样本，视频 Annex B 转 AVCC
/// （参数集进 format description，HEVC 用 CMVideoFormatDescriptionCreateFromHEVCParameterSets，
/// 输出 sample entry 由系统写 hvc1），音频 ADTS AAC 去头并构造 esds magic cookie。
/// 时间戳复用 RemuxTimestampNormalizer（按 DTS 判接缝，与 fMP4 路同一套归一化）。
enum TSRemuxer {

    /// 无缓冲进度标记：NSLog（xcodebuild 日志能看到）+ stderr 双写，进程崩溃时已写出的不会丢。
    static func mark(_ text: String) {
        let line = "[TSMARK] " + text
        NSLog("%@", line)
        FileHandle.standardError.write(Data(line.utf8))
    }

    // MARK: - 流信息

    enum VideoCodec {
        case hevc
        case h264
    }

    struct StreamInfo {
        var videoPID: UInt16?
        var audioPID: UInt16?
        var videoCodec: VideoCodec?
        var audioSampleRate: Double = 0
        var audioChannels: UInt32 = 2
        var audioProfile: UInt8 = 1 // AAC LC
        var audioSamplingIndex: UInt8 = 4
        var firstVideoPTS: Double?
        var firstVideoDTS: Double?
        var firstAudioPTS: Double?
        var firstAudioDTS: Double?
        // 首个视频 AU 里找到的参数集
        var vps: [UInt8]?
        var sps: [UInt8]?
        var pps: [UInt8]?
    }

    struct PESHeader {
        var pts: Double
        var dts: Double
        var headerLength: Int // PES 头总长（含可选字段）
    }

    // MARK: - TS 包解析（流式）

    /// TS 包读取：整文件映射（.mappedIfSafe），按偏移逐包取。
    /// 之前用 FileHandle 流式读缓冲在模拟器上死在扫描开头（run 49485961753：
    /// scan start 后 10ms 内进程退出），换映射读绕开 FileHandle 与缓冲状态机。
    private final class TSReader {
        private let data: Data
        private var pos = 0

        init(url: URL) throws {
            data = try Data(contentsOf: url, options: .mappedIfSafe)
        }

        func close() {}

        /// 读下一包，返回 (pid, pusi, payload)。文件错位时重新同步到 0x47。
        func nextPacket() -> (pid: UInt16, pusi: Bool, payload: [UInt8])? {
            while pos + 188 <= data.count {
                if data[pos] != 0x47 {
                    pos += 1
                    continue
                }
                // 同步字节后两包 188 处也应是 0x47，否则是假同步，跳过一字节继续找
                if pos + 376 < data.count && (data[pos + 188] != 0x47 || data[pos + 376] != 0x47) {
                    pos += 1
                    continue
                }
                let packet = [UInt8](data[pos..<(pos + 188)])
                pos += 188
                let pusi = packet[1] & 0x40 != 0
                let pid = UInt16(packet[1] & 0x1F) << 8 | UInt16(packet[2])
                let adaptation = (packet[3] >> 4) & 0x3
                var offset = 4
                if adaptation == 2 || adaptation == 3 {
                    offset += 1 + Int(packet[4])
                }
                if adaptation == 0 || adaptation == 2 { continue }
                guard offset < 188 else { continue }
                return (pid, pusi, Array(packet[offset...]))
            }
            return nil
        }
    }

    /// PAT：找 program_number != 0 的 PMT pid。
    private static func parsePAT(payload: [UInt8]) -> UInt16? {
        guard payload.count >= 12 else { return nil }
        let pointer = Int(payload[0])
        guard 1 + pointer <= payload.count else { return nil }
        let section = Array(payload[(1 + pointer)...])
        guard section.count >= 12, section[0] == 0x00 else { return nil }
        let sectionLength = Int(section[1] & 0x0F) << 8 | Int(section[2])
        let end = min(section.count, 3 + sectionLength - 4)
        var index = 8
        while index + 4 <= end {
            let program = UInt16(section[index]) << 8 | UInt16(section[index + 1])
            let pid = UInt16(section[index + 2] & 0x1F) << 8 | UInt16(section[index + 3])
            if program != 0 { return pid }
            index += 4
        }
        return nil
    }

    /// PMT：解析流表，返回 (streams, pcrPID)。streams 为 (streamType, pid)。
    private static func parsePMT(payload: [UInt8]) -> [(type: UInt8, pid: UInt16)] {
        guard payload.count >= 12 else { return [] }
        let pointer = Int(payload[0])
        guard 1 + pointer <= payload.count else { return [] }
        let section = Array(payload[(1 + pointer)...])
        guard section.count >= 12, section[0] == 0x02 else { return [] }
        let sectionLength = Int(section[1] & 0x0F) << 8 | Int(section[2])
        let programInfoLength = Int(section[10] & 0x0F) << 8 | Int(section[11])
        let end = min(section.count, 3 + sectionLength - 4)
        var result: [(UInt8, UInt16)] = []
        var index = 12 + programInfoLength
        while index + 5 <= end {
            let type = section[index]
            let pid = UInt16(section[index + 1] & 0x1F) << 8 | UInt16(section[index + 2])
            let esInfoLength = Int(section[index + 3] & 0x0F) << 8 | Int(section[index + 4])
            result.append((type, pid))
            index += 5 + esInfoLength
        }
        return result
    }

    private static func streamKind(type: UInt8) -> (video: VideoCodec?, audio: Bool) {
        switch type {
        case 0x24: return (.hevc, false)
        case 0x1B: return (.h264, false)
        case 0x10: return (.h264, false)
        case 0x0F: return (nil, true) // AAC ADTS
        case 0x11: return (nil, true) // AAC LATM（当 ADTS 同样处理，头格式不同则探测失败）
        default: return (nil, false)
        }
    }

    /// PES 头：返回 pts/dts（秒）与头长。解析失败返回 nil。
    private static func parsePESHeader(payload: [UInt8]) -> PESHeader? {
        guard payload.count >= 9, payload[0] == 0, payload[1] == 0, payload[2] == 1 else { return nil }
        let flags = payload[7]
        let ptsDTSFlag = (flags >> 6) & 0x3
        let headerDataLength = Int(payload[8])
        let total = 9 + headerDataLength
        guard payload.count >= total else { return nil }
        func decodeTimestamp(at offset: Int) -> Double {
            let b = payload
            let value = (UInt64(b[offset] & 0x0E) << 29)
                | (UInt64(b[offset + 1]) << 22)
                | (UInt64(b[offset + 2] & 0xFE) << 14)
                | (UInt64(b[offset + 3]) << 7)
                | UInt64(b[offset + 4] >> 1)
            return Double(value) / 90000.0
        }
        var pts = 0.0
        var dts = 0.0
        if ptsDTSFlag == 2 || ptsDTSFlag == 3 {
            guard headerDataLength >= 5 else { return nil }
            pts = decodeTimestamp(at: 9)
            dts = pts
        }
        if ptsDTSFlag == 3 {
            guard headerDataLength >= 10 else { return nil }
            dts = decodeTimestamp(at: 14)
        }
        return PESHeader(pts: pts, dts: dts, headerLength: total)
    }

    // MARK: - Annex B → AVCC

    /// 拆 Annex B：返回 [(nalType, payload)]，payload 不含起始码。
    private static func splitAnnexB(_ data: [UInt8], codec: VideoCodec) -> [(type: Int, payload: ArraySlice<UInt8>)] {
        var starts: [(pos: Int, codeLength: Int)] = []
        var i = 0
        while i + 2 < data.count {
            if data[i] == 0, data[i + 1] == 0, data[i + 2] == 1 {
                starts.append((i, 3))
                i += 3
            } else if i + 3 < data.count, data[i] == 0, data[i + 1] == 0, data[i + 2] == 0, data[i + 3] == 1 {
                starts.append((i, 4))
                i += 4
            } else {
                i += 1
            }
        }
        var result: [(Int, ArraySlice<UInt8>)] = []
        for (index, start) in starts.enumerated() {
            let payloadStart = start.pos + start.codeLength
            let payloadEnd = index + 1 < starts.count ? starts[index + 1].pos : data.count
            guard payloadStart < payloadEnd else { continue }
            let payload = data[payloadStart..<payloadEnd]
            let nalType: Int
            switch codec {
            case .hevc: nalType = payload.count >= 1 ? Int((payload[payload.startIndex] >> 1) & 0x3F) : -1
            case .h264: nalType = payload.count >= 1 ? Int(payload[payload.startIndex] & 0x1F) : -1
            }
            result.append((nalType, payload))
        }
        return result
    }

    private static func isParameterSet(type: Int, codec: VideoCodec) -> Bool {
        switch codec {
        case .hevc: return type == 32 || type == 33 || type == 34
        case .h264: return type == 7 || type == 8
        }
    }

    private static func isSkippableNAL(type: Int, codec: VideoCodec) -> Bool {
        switch codec {
        case .hevc: return type == 35 || type == 39 || type == 40 // AUD, SEI
        case .h264: return type == 9 || type == 6 // AUD, SEI
        }
    }

    /// 把一帧 PES 载荷转 AVCC：剔参数集/AUD/SEI，其余 NAL 写 4 字节长度前缀。
    /// 顺带把参数集回填到 info（只填第一份，与输出 format description 保持一致）。
    private static func convertVideoFrame(payload: [UInt8], codec: VideoCodec, info: inout StreamInfo) -> Data? {
        let nals = splitAnnexB(payload, codec: codec)
        var output = Data()
        for (type, nal) in nals {
            if isParameterSet(type: type, codec: codec) {
                switch codec {
                case .hevc:
                    if type == 32, info.vps == nil { info.vps = Array(nal) }
                    if type == 33, info.sps == nil { info.sps = Array(nal) }
                    if type == 34, info.pps == nil { info.pps = Array(nal) }
                case .h264:
                    if type == 7, info.sps == nil { info.sps = Array(nal) }
                    if type == 8, info.pps == nil { info.pps = Array(nal) }
                }
                continue
            }
            if isSkippableNAL(type: type, codec: codec) { continue }
            guard type >= 0 else { continue }
            let length = UInt32(nal.count)
            output.append(UInt8((length >> 24) & 0xFF))
            output.append(UInt8((length >> 16) & 0xFF))
            output.append(UInt8((length >> 8) & 0xFF))
            output.append(UInt8(length & 0xFF))
            output.append(contentsOf: nal)
        }
        return output.isEmpty ? nil : output
    }

    private static func makeVideoFormatDescription(info: StreamInfo) -> CMFormatDescription? {
        guard let codec = info.videoCodec else { return nil }
        func makeCopies(_ sets: [[UInt8]]) -> [UnsafeMutablePointer<UInt8>] {
            sets.map { src in
                let pointer = UnsafeMutablePointer<UInt8>.allocate(capacity: max(1, src.count))
                pointer.initialize(from: src, count: src.count)
                return pointer
            }
        }
        switch codec {
        case .hevc:
            guard let vps = info.vps, let sps = info.sps, let pps = info.pps else { return nil }
            let sets = [vps, sps, pps]
            let copies = makeCopies(sets)
            defer { copies.forEach { $0.deallocate() } }
            var pointers = copies.map { UnsafePointer($0) }
            var sizes = sets.map { $0.count }
            var formatDescription: CMFormatDescription?
            let status = CMVideoFormatDescriptionCreateFromHEVCParameterSets(
                allocator: kCFAllocatorDefault, parameterSetCount: 3, parameterSetPointers: &pointers, parameterSetSizes: &sizes, nalUnitHeaderLength: 4, extensions: nil, formatDescriptionOut: &formatDescription)
            guard status == noErr else {
                NSLog("[TSRemuxer] fail reason=hevc-format-desc status=%ld", status)
                return nil
            }
            return formatDescription
        case .h264:
            guard let sps = info.sps, let pps = info.pps else { return nil }
            let sets = [sps, pps]
            let copies = makeCopies(sets)
            defer { copies.forEach { $0.deallocate() } }
            var pointers = copies.map { UnsafePointer($0) }
            var sizes = sets.map { $0.count }
            var formatDescription: CMFormatDescription?
            let status = CMVideoFormatDescriptionCreateFromH264ParameterSets(
                allocator: kCFAllocatorDefault, parameterSetCount: 2, parameterSetPointers: &pointers, parameterSetSizes: &sizes, nalUnitHeaderLength: 4, formatDescriptionOut: &formatDescription)
            guard status == noErr else {
                NSLog("[TSRemuxer] fail reason=h264-format-desc status=%ld", status)
                return nil
            }
            return formatDescription
        }
    }

    // MARK: - ADTS AAC

    private static let adtsSampleRates: [Double] = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]

    struct ADTSFrame {
        var payload: ArraySlice<UInt8>
        var profile: UInt8
        var samplingIndex: UInt8
        var channels: UInt8
    }

    /// 拆一个 PES 载荷里的 ADTS 帧序列，解不出返回空。
    private static func splitADTS(_ data: [UInt8]) -> [ADTSFrame] {
        var result: [ADTSFrame] = []
        var offset = 0
        while offset + 7 <= data.count {
            guard data[offset] == 0xFF, data[offset + 1] & 0xF0 == 0xF0 else { break }
            let protectionAbsent = data[offset + 1] & 0x01 != 0
            let profile = (data[offset + 2] >> 6) & 0x3
            let samplingIndex = (data[offset + 2] >> 2) & 0x0F
            let channels = ((data[offset + 2] & 0x01) << 2) | ((data[offset + 3] >> 6) & 0x3)
            let frameLength = Int(data[offset + 3] & 0x03) << 11 | Int(data[offset + 4]) << 3 | Int((data[offset + 5] >> 5) & 0x7)
            let headerLength = protectionAbsent ? 7 : 9
            guard frameLength >= headerLength, offset + frameLength <= data.count else { break }
            result.append(ADTSFrame(payload: data[(offset + headerLength)..<(offset + frameLength)], profile: profile, samplingIndex: samplingIndex, channels: channels))
            offset += frameLength
        }
        return result
    }

    /// AudioSpecificConfig magic cookie：给 CMAudioFormatDescription 的 AAC 输入。
    ///
    /// `CMAudioFormatDescriptionCreate` 的 magicCookie 参数不是完整的 MP4 `esds`
    /// atom，而是 MPEG-4 AudioSpecificConfig 本体。此前把 `[version/flags] +
    /// ES_Descriptor` 塞进这里，系统在创建 writer 音频轨时打印
    /// `MP4AudioESDS::Deserialize: the ES_Descriptor tag is incorrect`，随后 writer
    /// 在追加约 90 帧音频后永久不再消费视频。MP4 容器的 `esds` 由 AVAssetWriter
    /// 根据这个 cookie 自动生成。
    private static func makeAudioMagicCookie(profile: UInt8, samplingIndex: UInt8, channels: UInt8) -> Data {
        // AudioSpecificConfig: audioObjectType(5) samplingFrequencyIndex(4) channelConfiguration(4)
        let objectType = profile + 1
        return Data([
            UInt8(objectType << 3) | UInt8(samplingIndex >> 1),
            UInt8((samplingIndex & 0x1) << 7) | UInt8(channels << 3),
        ])
    }

    private static func makeAudioFormatDescription(info: StreamInfo) -> CMFormatDescription? {
        guard info.audioSampleRate > 0, info.audioSamplingIndex < 15 else { return nil }
        let cookie = makeAudioMagicCookie(profile: info.audioProfile, samplingIndex: info.audioSamplingIndex, channels: UInt8(info.audioChannels))
        var asbd = AudioStreamBasicDescription()
        asbd.mSampleRate = info.audioSampleRate
        asbd.mFormatID = kAudioFormatMPEG4AAC
        asbd.mFormatFlags = 0
        asbd.mBytesPerPacket = 0
        asbd.mFramesPerPacket = 1024
        asbd.mBytesPerFrame = 0
        asbd.mChannelsPerFrame = info.audioChannels
        asbd.mBitsPerChannel = 0
        asbd.mReserved = 0
        var formatDescription: CMFormatDescription?
        // 这个 SDK 里 CMAudioFormatDescriptionCreate 是 ASBD 版签名，且带 magicCookie 参数（编译器错误为准）。
        let status: OSStatus = cookie.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> OSStatus in
            CMAudioFormatDescriptionCreate(
                allocator: kCFAllocatorDefault,
                asbd: &asbd,
                layoutSize: 0,
                layout: nil,
                magicCookieSize: cookie.count,
                magicCookie: raw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                extensions: nil,
                formatDescriptionOut: &formatDescription
            )
        }
        guard status == noErr else {
            NSLog("[TSRemuxer] fail reason=audio-format-desc status=%ld", status)
            return nil
        }
        return formatDescription
    }

    // MARK: - 样本创建

    private static func makeSample(data: Data, formatDescription: CMFormatDescription, timing: CMSampleTimingInfo) -> CMSampleBuffer? {
        guard !data.isEmpty else { return nil }
        var blockBuffer: CMBlockBuffer?
        var status = CMBlockBufferCreateWithMemoryBlock(
            allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: data.count, blockAllocator: kCFAllocatorDefault, customBlockSource: nil, offsetToData: 0, dataLength: data.count, flags: 0, blockBufferOut: &blockBuffer)
        guard status == noErr, let blockBuffer = blockBuffer else { return nil }
        status = data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> OSStatus in
            CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: blockBuffer, offsetIntoDestination: 0, dataLength: data.count)
        }
        guard status == noErr else { return nil }
        var sample: CMSampleBuffer?
        var localTiming = timing
        var sampleSize = data.count
        status = CMSampleBufferCreate(
            allocator: kCFAllocatorDefault, dataBuffer: blockBuffer, dataReady: true, makeDataReadyCallback: nil, refcon: nil,
            formatDescription: formatDescription, sampleCount: 1, sampleTimingEntryCount: 1, sampleTimingArray: &localTiming, sampleSizeEntryCount: 1, sampleSizeArray: &sampleSize, sampleBufferOut: &sample)
        guard status == noErr else { return nil }
        return sample
    }

    // MARK: - 主流程

    /// 同步入口（供 HLSRemuxer.performRemux 在自己线程里直接调）。
    static func remuxSync(input: URL, output: URL) -> (Bool, String) {
        performRemux(input: input, output: output)
    }

    static func remux(input: URL, output: URL, completion: @escaping (Bool, String) -> Void) {
        DispatchQueue.global(qos: .utility).async {
            let (ok, reason) = performRemux(input: input, output: output)
            DispatchQueue.main.async { completion(ok, reason) }
        }
    }

    /// 第一遍：找 PMT/流、首帧参数集与每轨首个 PTS/DTS、音频首帧头。
    private static func scanFirstPass(url: URL) -> StreamInfo? {
        guard let reader = try? TSReader(url: url) else { return nil }
        defer { reader.close() }
        var info = StreamInfo()
        var pmtPID: UInt16?
        var videoPayload = Data()
        var videoStarted = false
        var audioStarted = false
        var audioPayload = Data()
        var audioChecked = false
        var packetCount = 0
        mark("scan start")
        while let packet = reader.nextPacket() {
            packetCount += 1
            if packetCount % 500 == 0 { mark("scan packets " + String(packetCount) + " pmt=" + String(describing: pmtPID) + " vpid=" + String(describing: info.videoPID)) }
            if packet.pid == 0, packet.pusi, pmtPID == nil {
                pmtPID = parsePAT(payload: packet.payload)
                continue
            }
            if let pmt = pmtPID, packet.pid == pmt, packet.pusi {
                for stream in parsePMT(payload: packet.payload) {
                    let kind = streamKind(type: stream.type)
                    if let codec = kind.video, info.videoPID == nil {
                        info.videoPID = stream.pid
                        info.videoCodec = codec
                    } else if kind.audio, info.audioPID == nil {
                        info.audioPID = stream.pid
                    }
                }
                mark("scan pmt found")
                continue
            }
            if packet.pid == info.videoPID {
                if packet.pusi {
                    if videoStarted, !videoPayload.isEmpty, info.videoCodec != nil, info.sps == nil {
                        // 已拿到首帧：扫描参数集。音频信息没采齐之前不退出扫描（REG-043）。
                        _ = convertVideoFrame(payload: [UInt8](videoPayload), codec: info.videoCodec!, info: &info)
                    }
                    videoStarted = true
                    videoPayload.removeAll()
                    if let header = parsePESHeader(payload: packet.payload), info.firstVideoPTS == nil {
                        info.firstVideoPTS = header.pts
                        info.firstVideoDTS = header.dts
                    }
                    if let header = parsePESHeader(payload: packet.payload) {
                        videoPayload.append(contentsOf: packet.payload[header.headerLength...])
                    }
                } else {
                    videoPayload.append(contentsOf: packet.payload)
                }
            }
            if packet.pid == info.audioPID {
                if packet.pusi {
                    // 上一音频 PES 收齐才解析 ADTS 头（首包只有 184 字节，帧不完整）
                    if audioStarted, !audioPayload.isEmpty, info.audioSampleRate == 0,
                       let frame = splitADTS([UInt8](audioPayload)).first {
                        info.audioProfile = frame.profile
                        info.audioSamplingIndex = frame.samplingIndex
                        info.audioChannels = UInt32(max(1, frame.channels))
                        if Int(frame.samplingIndex) < Self.adtsSampleRates.count {
                            info.audioSampleRate = Self.adtsSampleRates[Int(frame.samplingIndex)]
                        }
                        audioChecked = true
                    }
                    audioStarted = true
                    audioPayload.removeAll()
                    if let header = parsePESHeader(payload: packet.payload) {
                        if info.firstAudioPTS == nil {
                            info.firstAudioPTS = header.pts
                            info.firstAudioDTS = header.dts
                        }
                        audioPayload.append(contentsOf: packet.payload[header.headerLength...])
                    }
                } else if audioStarted {
                    audioPayload.append(contentsOf: packet.payload)
                }
            }
            if info.sps != nil, info.firstAudioPTS != nil, info.audioSampleRate > 0 { break }
        }
        guard info.videoPID != nil, info.videoCodec != nil, info.firstVideoPTS != nil else {
            NSLog("[TSRemuxer] fail reason=scan-no-video pid=%@ codec=%@", String(describing: info.videoPID), String(describing: info.videoCodec))
            return nil
        }
        guard info.sps != nil else {
            NSLog("[TSRemuxer] fail reason=scan-no-sps")
            return nil
        }
        NSLog("[TSRemuxer] scan ok videoPid=%d codec=%@ audioPid=%d firstV=%.3f firstA=%.3f rate=%.0f ch=%d", info.videoPID!, info.videoCodec == .hevc ? "hevc" : "h264", info.audioPID ?? 0, info.firstVideoPTS!, info.firstAudioPTS ?? -1, info.audioSampleRate, info.audioChannels)
        return info
    }

    private static func performRemux(input: URL, output: URL) -> (Bool, String) {
        try? FileManager.default.removeItem(at: output)
        mark("performRemux start")
        guard var info = scanFirstPass(url: input) else { mark("scan failed"); return (false, "scan") }
        mark("scan done")
        guard let videoDesc = makeVideoFormatDescription(info: info) else { mark("video format desc failed"); return (false, "video-format-desc") }
        mark("video format desc ok")
        let originCandidates = [info.firstVideoPTS, info.firstAudioPTS].compactMap { $0 }
        guard let origin = originCandidates.min() else { return (false, "no-origin") }
        let firstDelta = (info.firstVideoDTS ?? info.firstVideoPTS!) - info.firstVideoPTS!
        let sessionShift = max(0, -firstDelta) + 0.5

        guard let writer = try? AVAssetWriter(outputURL: output, fileType: .mp4) else { return (false, "writer-init") }
        writer.movieTimeScale = 600
        let videoInput = AVAssetWriterInput(mediaType: .video, outputSettings: nil, sourceFormatHint: videoDesc)
        guard writer.canAdd(videoInput) else {
            NSLog("[TSRemuxer] fail reason=writer-canadd-video")
            return (false, "writer-canadd-video")
        }
        writer.add(videoInput)
        var audioInput: AVAssetWriterInput?
        var audioDescStored: CMFormatDescription?
        if info.audioPID != nil, info.audioSampleRate > 0, let audioDesc = makeAudioFormatDescription(info: info) {
            audioDescStored = audioDesc
            let inputAudio = AVAssetWriterInput(mediaType: .audio, outputSettings: nil, sourceFormatHint: audioDesc)
            if writer.canAdd(inputAudio) {
                writer.add(inputAudio)
                audioInput = inputAudio
            } else {
                NSLog("[TSRemuxer] fail reason=writer-canadd-audio (继续无声)")
            }
        }
        guard writer.startWriting() else {
            NSLog("[TSRemuxer] fail reason=start-writing error=%@", HLSRemuxer.describeError(writer.error))
            try? FileManager.default.removeItem(at: output)
            return (false, "start-writing")
        }
        writer.startSession(atSourceTime: CMTime.zero)
        mark("writer started")
        NSLog("[TSRemuxer] writer started origin=%.3f shift=%.3f audio=%@", origin, sessionShift, audioInput != nil ? "yes" : "no")

        guard let reader = try? TSReader(url: input) else { return (false, "reader-open") }
        defer { reader.close() }

        var videoNormalizer = RemuxTimestampNormalizer(globalOrigin: origin)
        var audioNormalizer = RemuxTimestampNormalizer(globalOrigin: origin)
        var videoBuffer = Data()
        var videoHeader: PESHeader?
        var lastVideoDTS: Double?
        var audioBuffer = Data()
        var audioHeader: PESHeader?
        var failedReason = ""

        // 双轨合并队列：按全局 DTS 顺序追加。AVAssetWriter 会等 DTS 更早的未到音频样本，
        // 单线程直追加视频会死等超时（REG-043 实测 video-not-ready at pts=3.82）。
        struct PendingAudio { var data: Data; var pts: Double; var dts: Double; var duration: Double }
        struct PendingVideo { var data: Data; var pts: Double; var dts: Double; var duration: Double; var rawDTS: Double }
        var pendingAudio: [PendingAudio] = []
        var pendingVideo: [PendingVideo] = []
        var appendedAudioCount = 0
        var appendedVideoCount = 0
        var lastAppendedAudioDTS: Double?
        var lastAppendedVideoDTS: Double?
        var audioInProgressRawDTS: Double?
        func appendAudioHead() -> Bool {
            guard let input = audioInput, let first = pendingAudio.first else { pendingAudio.removeFirst(); return true }
            let timing = CMSampleTimingInfo(
                duration: CMTime(seconds: first.duration, preferredTimescale: 600),
                presentationTimeStamp: CMTime(seconds: first.pts + sessionShift, preferredTimescale: 600),
                decodeTimeStamp: CMTime(seconds: max(0, first.dts + sessionShift), preferredTimescale: 600))
            guard let sample = makeSample(data: first.data, formatDescription: audioDescStored ?? videoDesc, timing: timing) else {
                NSLog("[TSRemuxer] fail reason=make-audio-sample pts=%.3f", first.pts)
                return false
            }
            var spunA = 0
            while !input.isReadyForMoreMediaData {
                Thread.sleep(forTimeInterval: 0.002)
                spunA += 1
                if spunA % 2500 == 0 {
                    NSLog("[TSRemuxer] backpressure track=audio waited=%.1fs sample=%ld pts=%.3f dts=%.3f writerStatus=%ld pendingA=%ld pendingV=%ld writerError=%@", Double(spunA) * 0.002, appendedAudioCount, first.pts + sessionShift, first.dts + sessionShift, writer.status.rawValue, pendingAudio.count, pendingVideo.count, HLSRemuxer.describeError(writer.error))
                }
                // 2160p HEVC software/container writing on CI simulator can take >5s per
                // backpressure window (observed ~1 frame/s on the real fixture). Do not turn
                // writer.status=.writing + error=nil into a false hard failure after 5s.
                if spunA > 60_000 {
                    NSLog("[TSRemuxer] fail reason=audio-not-ready timeout=120s sample=%ld pts=%.6f dts=%.6f pendingA=%ld pendingV=%ld appendedA=%ld appendedV=%ld lastADTS=%.6f lastVDTS=%.6f writerStatus=%ld writerError=%@", appendedAudioCount, first.pts + sessionShift, max(0, first.dts + sessionShift), pendingAudio.count, pendingVideo.count, appendedAudioCount, appendedVideoCount, lastAppendedAudioDTS ?? -1, lastAppendedVideoDTS ?? -1, writer.status.rawValue, HLSRemuxer.describeError(writer.error))
                    return false
                }
            }
            if !input.append(sample) {
                NSLog("[TSRemuxer] fail reason=append-audio pts=%.3f writerError=%@", first.pts, HLSRemuxer.describeError(writer.error))
                return false
            }
            pendingAudio.removeFirst()
            appendedAudioCount += 1
            lastAppendedAudioDTS = first.dts + sessionShift
            return true
        }
        func appendVideoHead() -> Bool {
            guard let first = pendingVideo.first else { return true }
            let timing = CMSampleTimingInfo(
                duration: CMTime(seconds: first.duration, preferredTimescale: 600),
                presentationTimeStamp: CMTime(seconds: first.pts + sessionShift, preferredTimescale: 600),
                decodeTimeStamp: CMTime(seconds: max(0, first.dts + sessionShift), preferredTimescale: 600))
            guard let sample = makeSample(data: first.data, formatDescription: videoDesc, timing: timing) else {
                NSLog("[TSRemuxer] fail reason=make-video-sample pts=%.3f", first.pts)
                return false
            }
            var spun = 0
            while !videoInput.isReadyForMoreMediaData {
                Thread.sleep(forTimeInterval: 0.002)
                spun += 1
                if spun % 2500 == 0 {
                    NSLog("[TSRemuxer] backpressure track=video waited=%.1fs sample=%ld pts=%.3f dts=%.3f writerStatus=%ld pendingA=%ld pendingV=%ld appendedA=%ld appendedV=%ld lastADTS=%.3f lastVDTS=%.3f writerError=%@", Double(spun) * 0.002, appendedVideoCount, first.pts + sessionShift, first.dts + sessionShift, writer.status.rawValue, pendingAudio.count, pendingVideo.count, appendedAudioCount, appendedVideoCount, lastAppendedAudioDTS ?? -1, lastAppendedVideoDTS ?? -1, HLSRemuxer.describeError(writer.error))
                }
                if spun > 60_000 {
                    NSLog("[TSRemuxer] fail reason=video-not-ready timeout=120s sample=%ld pts=%.6f dts=%.6f pendingA=%ld pendingV=%ld appendedA=%ld appendedV=%ld lastADTS=%.6f lastVDTS=%.6f writerStatus=%ld writerError=%@", appendedVideoCount, first.pts + sessionShift, max(0, first.dts + sessionShift), pendingAudio.count, pendingVideo.count, appendedAudioCount, appendedVideoCount, lastAppendedAudioDTS ?? -1, lastAppendedVideoDTS ?? -1, writer.status.rawValue, HLSRemuxer.describeError(writer.error))
                    return false
                }
            }
            if !videoInput.append(sample) {
                NSLog("[TSRemuxer] fail reason=append-video pts=%.3f dts=%.3f writerError=%@", first.pts, first.dts, HLSRemuxer.describeError(writer.error))
                return false
            }
            pendingVideo.removeFirst()
            appendedVideoCount += 1
            lastAppendedVideoDTS = first.dts + sessionShift
            lastVideoDTS = first.rawDTS
            return true
        }
        func flushMerge(force: Bool) -> Bool {
            while true {
                let v = pendingVideo.first
                let a = pendingAudio.first
                if let a = a, let v = v {
                    // AVAssetWriter readiness is governed by presentation/interleave progress as well
                    // as each track's decode order. HEVC B-frame video PTS can be ~0.2s ahead of
                    // its DTS; sorting only by DTS submitted video at 2.54 while AAC with PTS
                    // 2.54+ was pending, and videoInput remained not-ready waiting on that audio.
                    // Keep each track's own DTS monotonic (normalizers do that), but feed the
                    // cross-track multiplex queue by PTS so the audio needed for the pending video
                    // presentation window is appended first.
                    if a.pts <= v.pts {
                        if !appendAudioHead() { return false }
                    } else {
                        if !appendVideoHead() { return false }
                    }
                } else if let v = v {
                    if force || audioInProgressRawDTS == nil || audioInProgressRawDTS! > v.rawDTS {
                        if !appendVideoHead() { return false }
                    } else {
                        break
                    }
                } else if a != nil {
                    if force {
                        if !appendAudioHead() { return false }
                    } else {
                        break
                    }
                } else {
                    break
                }
            }
            return true
        }

        func appendVideo(payload: [UInt8], header: PESHeader, nextDTS: Double?) -> Bool {
            guard let data = convertVideoFrame(payload: payload, codec: info.videoCodec!, info: &info), !data.isEmpty else { return true }
            let duration: Double
            if let nextDTS = nextDTS, nextDTS > header.dts {
                duration = nextDTS - header.dts
            } else if let last = lastVideoDTS, header.dts > last {
                duration = header.dts - last
            } else {
                duration = 0.04
            }
            let adjusted = videoNormalizer.adjust(pts: header.pts, dts: header.dts, duration: duration)
            pendingVideo.append(PendingVideo(data: data, pts: adjusted.pts, dts: adjusted.dts, duration: adjusted.duration, rawDTS: header.dts))
            return flushMerge(force: false)
        }

        func appendAudio(payload: [UInt8], header: PESHeader) -> Bool {
            // 不在这里清 audioInProgressRawDTS：调用方 flush 前须先登记下一 PES 的 DTS，
            // 否则视频会越过尚未入队的 AAC，AVAssetWriter 将 videoInput 永久置为 not-ready。
            guard audioInput != nil else { return true }
            let frames = splitADTS(payload)
            guard !frames.isEmpty else { return true }
            let frameDuration = 1024.0 / max(1, info.audioSampleRate)
            for (frameIndex, frame) in frames.enumerated() {
                let pts = header.pts + Double(frameIndex) * frameDuration
                let dts = header.dts + Double(frameIndex) * frameDuration
                let adjusted = audioNormalizer.adjust(pts: pts, dts: dts, duration: frameDuration)
                pendingAudio.append(PendingAudio(data: Data(frame.payload), pts: adjusted.pts, dts: adjusted.dts, duration: adjusted.duration))
            }
            return flushMerge(force: false)
        }

        var pmtPID: UInt16?
        var ok = true
        while ok, let packet = reader.nextPacket() {
            if packet.pid == 0, packet.pusi, pmtPID == nil {
                pmtPID = parsePAT(payload: packet.payload)
                continue
            }
            if packet.pid == info.videoPID {
                if packet.pusi {
                    if let header = videoHeader, !videoBuffer.isEmpty {
                        let nextHeader = parsePESHeader(payload: packet.payload)
                        ok = appendVideo(payload: [UInt8](videoBuffer), header: header, nextDTS: nextHeader?.dts)
                        if !ok { failedReason = "append-video"; break }
                    }
                    videoBuffer.removeAll()
                    videoHeader = parsePESHeader(payload: packet.payload)
                    if let header = videoHeader {
                        videoBuffer.append(contentsOf: packet.payload[header.headerLength...])
                    }
                } else {
                    videoBuffer.append(contentsOf: packet.payload)
                }
            } else if packet.pid == info.audioPID {
                if packet.pusi {
                    // 登记新 AAC PES 的 DTS 再 flush 前一个 PES，防止视频越过它。
                    let nextAudioHeader = parsePESHeader(payload: packet.payload)
                    audioInProgressRawDTS = nextAudioHeader?.dts
                    if let header = audioHeader, !audioBuffer.isEmpty {
                        ok = appendAudio(payload: [UInt8](audioBuffer), header: header)
                        if !ok { failedReason = "append-audio"; break }
                    }
                    audioBuffer.removeAll()
                    audioHeader = nextAudioHeader
                    if let header = audioHeader {
                        audioBuffer.append(contentsOf: packet.payload[header.headerLength...])
                    }
                } else {
                    audioBuffer.append(contentsOf: packet.payload)
                }
            }
        }
        if ok, let header = videoHeader, !videoBuffer.isEmpty {
            ok = appendVideo(payload: [UInt8](videoBuffer), header: header, nextDTS: nil)
            if !ok { failedReason = "append-video-tail" }
        }
        if ok, let header = audioHeader, !audioBuffer.isEmpty {
            audioInProgressRawDTS = nil // EOF：没有后续 AAC PES
            ok = appendAudio(payload: [UInt8](audioBuffer), header: header)
            if !ok { failedReason = "append-audio-tail" }
        }
        if ok {
            ok = flushMerge(force: true)
            if !ok { failedReason = "append-audio-tail" }
        }
        guard ok else {
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: output)
            return (false, failedReason.isEmpty ? "append" : failedReason)
        }
        videoInput.markAsFinished()
        audioInput?.markAsFinished()
        let done = DispatchSemaphore(value: 0)
        writer.finishWriting { done.signal() }
        done.wait()
        guard writer.status == .completed else {
            NSLog("[TSRemuxer] fail reason=finish-writer status=%ld error=%@", writer.status.rawValue, HLSRemuxer.describeError(writer.error))
            try? FileManager.default.removeItem(at: output)
            return (false, "finish-writer")
        }
        let size = (try? FileManager.default.attributesOfItem(atPath: output.path)[.size] as? NSNumber)?.int64Value ?? 0
        guard size > 0 else {
            NSLog("[TSRemuxer] fail reason=empty-output")
            try? FileManager.default.removeItem(at: output)
            return (false, "empty-output")
        }
        NSLog("[TSRemuxer] done size=%lld codec=%@", size, info.videoCodec == .hevc ? "hevc" : "h264")
        return (true, "")
    }
}
