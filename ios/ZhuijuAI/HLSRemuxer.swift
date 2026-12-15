import AVFoundation
import Foundation

/// HLS 整集离线文件的转封装（0.1.21 build32，REG-040）。
///
/// 选型结论（Hark 审核要点）：
/// - 不引入第三方库：ffmpeg-kit 官方已停更，且其二进制体积会涨数十 MB；本文件只用系统
///   AVFoundation（AVAssetReader / AVAssetWriter），包体积不增加（代码数百行量级）。
/// - 不重新编码：音视频轨道用 passthrough 直通拷贝（`outputSettings: nil` + 源格式提示），
///   画质和体积与源一致，只是换容器并把时间戳接成连续。
/// - TS 解复用不自己手写：AVAssetReader 能直接读 MPEG-TS 与 fMP4 拼接文件，
///   把样本喂给 AVAssetWriter（普通 MP4、moov 在文件头）。手写 TS 解复用还要处理
///   Annex B → AVCC 转换、SPS/PPS/HVCC 组装，风险远高于此且无法在本机构建上验证。
/// - 时间戳连续化：分片接缝（尤其 EXT-X-DISCONTINUITY）处 PTS 可能回跳或前跳，
///   每条轨道用自己的 `RemuxTimestampNormalizer` 把接缝收敛到本轨上一片结束处，
///   再统一映射到全局原点（各轨最小呈现时间的最小值）。不能共用一个归一化器：
///   音轨晚开始超过前跳阈值、或接缝处两轨跳变幅度不同时，共用状态机会拿另一轨的
///   `lastEnd` 校正本轨，把真实音画起始偏移压掉（REG-040 返工）。
///   解码时间与呈现时间的差（B 帧重排）保持不变，会话起点取全部样本里最小的解码时间。
/// - 失败不丢数据：转封装任何一步失败都由调用方保留拼接文件（见 HLSDownloader.finalize）。
/// 时间线连续化状态机：一条样本进、一个连续的呈现时刻出。
/// 每条轨道一个实例，只看本轨的上一片结束处（`lastEnd`）；实例间只共享构造时的
/// 全局原点（统一时间线起点），这样本轨首样相对原点的偏移（如音轨晚开始）原样保留，
/// 接缝跳变也只在本轨内收敛。无种子（globalOrigin 为 nil）时保持旧行为：首样即原点。
struct RemuxTimestampNormalizer {
    /// 跳变判定阈值：音视频交错的正常间隔远小于此。
    static let backwardTolerance = 0.25
    static let forwardTolerance = 2.0

    private var origin: Double?
    private let seeded: Bool
    private var hasFirstSample = false
    private var shift = 0.0
    private var lastEnd = 0.0
    /// 按 DTS（解码顺序）判接缝的状态：B 帧重排时 PTS 会回退，但 DTS 始终单调递增。
    private var lastDTS = 0.0
    private var lastDTSDuration = 0.04

    init(globalOrigin: Double? = nil) {
        origin = globalOrigin
        seeded = globalOrigin != nil
    }

    /// 全局原点：各轨最小呈现时间里的最小值（有限值才算，全非有限/空返回 nil）。
    static func unifiedOrigin(_ times: [Double]) -> Double? {
        times.filter { $0.isFinite }.min()
    }

    mutating func adjust(pts: Double, duration: Double) -> (start: Double, duration: Double) {
        let safeDuration = duration.isFinite && duration > 0 ? duration : 0.04
        guard let originValue = origin else {
            origin = pts.isFinite ? pts : 0
            hasFirstSample = true
            shift = 0
            lastEnd = safeDuration
            return (0, safeDuration)
        }
        if seeded && !hasFirstSample {
            // 本轨第一条样本：相对全局原点的偏移是真实的音画起始差，原样保留，
            // 不拿（尚不存在的）本轨 lastEnd 去判定接缝跳变。
            hasFirstSample = true
            let start = max(0, (pts.isFinite ? pts : originValue) - originValue)
            lastEnd = start + safeDuration
            return (start, safeDuration)
        }
        hasFirstSample = true
        var candidate = pts - originValue + shift
        if candidate < lastEnd - Self.backwardTolerance {
            shift += lastEnd - candidate
            candidate = lastEnd
        } else if candidate > lastEnd + Self.forwardTolerance {
            shift -= candidate - lastEnd
            candidate = lastEnd
        }
        if candidate < 0 { candidate = 0 }
        lastEnd = max(lastEnd, candidate + safeDuration)
        return (candidate, safeDuration)
    }

    /// build34（REG-042）：按 DTS 判接缝的归一化。
    /// PTS 在 B 帧重排时会按解码顺序回退（例如 P 帧 0.40 后面跟着 PTS 0.08 的 B 帧），
    /// 拿 PTS 判「回跳超过 0.25s 就是接缝」会把正常重排误判成接缝、把整条时间线推歪；
    /// DTS 在解码顺序里单调递增，只在真实接缝（DTS 回跳或前跳超过 2s）时平移本轨。
    /// PTS 与 DTS 的差（B 帧重排量）保持不变。
    mutating func adjust(pts: Double, dts: Double, duration: Double) -> (pts: Double, dts: Double, duration: Double) {
        let safeDuration = duration.isFinite && duration > 0 ? duration : 0.04
        let rawPTS = pts.isFinite ? pts : (dts.isFinite ? dts : 0)
        let rawDTS = dts.isFinite ? dts : rawPTS
        guard let originValue = origin else {
            origin = rawPTS
            hasFirstSample = true
            shift = 0
            lastDTS = 0
            lastDTSDuration = safeDuration
            lastEnd = safeDuration
            return (0, 0, safeDuration)
        }
        if seeded && !hasFirstSample {
            hasFirstSample = true
            let p = rawPTS - originValue
            let d = rawDTS - originValue
            lastDTS = d
            lastDTSDuration = safeDuration
            lastEnd = max(0, p) + safeDuration
            return (max(0, p), d, safeDuration)
        }
        hasFirstSample = true
        var candidatePTS = rawPTS - originValue + shift
        var candidateDTS = rawDTS - originValue + shift
        let expectedDTS = lastDTS + lastDTSDuration
        /* DTS 必须单调递增；只容忍浮点抖动（0.5ms）。 */
        if candidateDTS < lastDTS - 0.0005 {
            shift += expectedDTS - candidateDTS
            candidateDTS = expectedDTS
            candidatePTS = rawPTS - originValue + shift
        } else if candidateDTS > expectedDTS + Self.forwardTolerance {
            shift -= candidateDTS - expectedDTS
            candidateDTS = expectedDTS
            candidatePTS = rawPTS - originValue + shift
        }
        if candidatePTS < 0 { candidatePTS = 0 }
        lastDTS = candidateDTS
        lastDTSDuration = safeDuration
        lastEnd = max(lastEnd, candidatePTS + safeDuration)
        return (candidatePTS, candidateDTS, safeDuration)
    }
}

/// 文件头分类与转封装准入（纯逻辑，可单元测试）。
enum RemuxPolicy {
    enum Classification: Equatable {
        case standardMP4
        case fragmentedMP4
        case mpegTS
        case unknown
    }

    /// 按文件头前若干字节分类：TS 看 0x47 同步字节（0/188/376 三处都对上才认），
    /// MP4 看 4..<8 的 "ftyp"；带 ftyp 但含 fMP4 的 mvex 盒的归为 fragmented。
    static func classify(prefix: [UInt8], hasFragmentedBox: Bool) -> Classification {
        if prefix.count >= 8, prefix[4] == 0x66, prefix[5] == 0x74, prefix[6] == 0x79, prefix[7] == 0x70 {
            return hasFragmentedBox ? .fragmentedMP4 : .standardMP4
        }
        func isSync(_ offset: Int) -> Bool {
            offset < prefix.count && prefix[offset] == 0x47
        }
        if isSync(0), isSync(188), isSync(376) {
            return .mpegTS
        }
        if isSync(0), prefix.count < 189 {
            return .mpegTS
        }
        return .unknown
    }

    /// 转封装需要再放一份与其等大的输出文件：空间不足就跳过，保留拼接文件。
    /// 额外留 64MB 余量给容器结构与临时文件。
    static func shouldRemux(fileSize: Int64, freeBytes: Int64) -> Bool {
        guard fileSize > 0 else { return false }
        let margin: Int64 = 64_000_000
        let (needed, overflow) = fileSize.addingReportingOverflow(margin)
        guard !overflow else { return false }
        return freeBytes >= needed
    }

    /// 读文件头并判断是否 fMP4：mvex 出现在 ftyp 后不久的 moov 里，前 256KB 足够。
    static func classify(fileAt url: URL) -> Classification {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return .unknown }
        defer { try? handle.close() }
        let head = (try? handle.read(upToCount: 262_144)) ?? Data()
        let hasMvex = head.range(of: Data("mvex".utf8)) != nil
        return classify(prefix: [UInt8](head.prefix(1024)), hasFragmentedBox: hasMvex)
    }
}

enum HLSRemuxer {
    /// 转封装入口：后台线程干活，完成回调回主线程。失败（success=false）时输出文件会被删掉。
    static func remux(input: URL, output: URL, completion: @escaping (Bool) -> Void) {
        DispatchQueue.global(qos: .utility).async {
            let ok = performRemux(input: input, output: output)
            DispatchQueue.main.async { completion(ok) }
        }
    }

    /// 把 NSError 展开成一行可读日志：domain/code/description + 全部 underlying error。
    /// build35（REG-043）：之前失败只打短码 reason，拿不到 writer 真实报错，无从定位。
    static func describeError(_ error: Error?) -> String {
        guard let error = error else { return "nil" }
        let nsError = error as NSError
        var parts = ["\(nsError.domain) code=\(nsError.code) \(nsError.localizedDescription)"]
        var underlying = nsError.userInfo[NSUnderlyingErrorKey] as? NSError
        var depth = 0
        while let current = underlying, depth < 5 {
            parts.append("underlying[\(depth)]=\(current.domain) code=\(current.code) \(current.localizedDescription)")
            underlying = current.userInfo[NSUnderlyingErrorKey] as? NSError
            depth += 1
        }
        return parts.joined(separator: " | ")
    }

    /// fourcc 可读形式（HEVC/hvc1/hev1/mp4a…），排查 HEVC passthrough 时用。
    static func fourCC(_ value: FourCharCode) -> String {
        var result = ""
        for shift in [24, 16, 8, 0] {
            let byte = UInt8((value >> shift) & 0xFF)
            result += (byte >= 0x20 && byte < 0x7F) ? String(Character(UnicodeScalar(byte))) : "?"
        }
        return result
    }

    /// 同步等 AVURLAsset 把 keys 加载完（30s 超时按失败）。
    /// REG-043 模拟器证据：新 SDK 下 asset.tracks(withMediaType:) 同步调用直接返回空，
    /// 转封装在第一步就以 no-tracks 失败——必须先 loadValuesAsynchronously 再取 tracks。
    private static func loadAssetValues(_ asset: AVAsset, keys: [String]) -> Bool {
        let semaphore = DispatchSemaphore(value: 0)
        var loadError: NSError?
        asset.loadValuesAsynchronously(forKeys: keys) {
            _ = asset.statusOfValue(forKey: keys.first ?? "tracks", error: &loadError)
            semaphore.signal()
        }
        guard semaphore.wait(timeout: .now() + 30) == .success else {
            NSLog("[HLSRemuxer] fail reason=load-timeout keys=%@", keys.joined(separator: ","))
            return false
        }
        if let loadError = loadError {
            NSLog("[HLSRemuxer] fail reason=load-values error=%@", describeError(loadError))
            return false
        }
        return true
    }

    private static func performRemux(input: URL, output: URL) -> Bool {
        try? FileManager.default.removeItem(at: output)
        // build35（REG-043）：裸 TS 在 iOS 上 AVURLAsset 打不开（实测 -11828），
        // 走自写 TS 解复用；fMP4/MP4 输入保留 AVAssetReader 路。
        if RemuxPolicy.classify(fileAt: input) == .mpegTS {
            let (ok, reason) = TSRemuxer.remuxSync(input: input, output: output)
            if !ok {
                NSLog("[HLSRemuxer] fail reason=ts-demux detail=%@ input=%@", reason, input.lastPathComponent)
            }
            return ok
        }
        let asset = AVURLAsset(url: input)
        guard loadAssetValues(asset, keys: ["tracks"]) else {
            NSLog("[HLSRemuxer] fail reason=load-tracks input=%@", input.lastPathComponent)
            return false
        }
        let tracks = asset.tracks(withMediaType: .video) + asset.tracks(withMediaType: .audio)
        guard !tracks.isEmpty else {
            NSLog("[HLSRemuxer] fail reason=no-tracks input=%@ playable=%@", input.lastPathComponent, asset.isPlayable ? "yes" : "no")
            return false
        }
        for (trackIndex, track) in tracks.enumerated() {
            let subtypes = track.formatDescriptions.map { fourCC(CMFormatDescriptionGetMediaSubType($0 as! CMFormatDescription)) }
            NSLog("[HLSRemuxer] trackFormat[%ld] media=%@ subtype=%@ size=%.0fx%.0f fps=%.2f", trackIndex, String(describing: track.mediaType), subtypes.joined(separator: ","), track.naturalSize.width, track.naturalSize.height, track.nominalFrameRate)
        }

        // 第一遍：按轨扫最小呈现时间，算全局原点与本次转封装的会话位移。
        // 位移必须是本次调用的局部值：两集并发 finalize 时不能共用一个静态变量（REG-041）。
        guard let scan = scanTimeline(asset: asset, tracks: tracks) else {
            NSLog("[HLSRemuxer] fail reason=scan input=%@ tracks=%ld", input.lastPathComponent, tracks.count)
            return false
        }
        let globalOrigin = scan.origin
        let sessionShift = scan.sessionShift

        guard let reader = try? AVAssetReader(asset: asset),
              let writer = try? AVAssetWriter(outputURL: output, fileType: .mp4) else {
            NSLog("[HLSRemuxer] fail reason=reader-writer-init input=%@", input.lastPathComponent)
            return false
        }
        writer.movieTimeScale = 600

        struct Lane {
            var track: AVAssetTrack
            var output: AVAssetReaderTrackOutput
            var input: AVAssetWriterInput
            var normalizer: RemuxTimestampNormalizer
            var finished = false
        }
        var lanes: [Lane] = []
        for track in tracks {
            let readerOutput = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
            guard reader.canAdd(readerOutput) else { return false }
            reader.add(readerOutput)
            /* formatDescriptions 在当前 SDK 里元素是 Any 桥接过来的 CMFormatDescription。 */
            var hint: CMFormatDescription?
            if let first = track.formatDescriptions.first {
                hint = first as! CMFormatDescription
            }
            let writerInput = AVAssetWriterInput(
                mediaType: track.mediaType,
                outputSettings: nil,
                sourceFormatHint: hint
            )
            guard writer.canAdd(writerInput) else { return false }
            writer.add(writerInput)
            lanes.append(Lane(track: track, output: readerOutput, input: writerInput,
                              normalizer: RemuxTimestampNormalizer(globalOrigin: globalOrigin)))
        }

        guard reader.startReading(), writer.startWriting() else {
            NSLog("[HLSRemuxer] fail reason=start input=%@ reader=%ld writerError=%@ readerError=%@",
                  input.lastPathComponent, reader.status.rawValue, describeError(writer.error), describeError(reader.error))
            try? FileManager.default.removeItem(at: output)
            return false
        }
        writer.startSession(atSourceTime: CMTime.zero)

        var failed = false
        while reader.status == .reading, !failed {
            var madeProgress = false
            for index in lanes.indices where !lanes[index].finished {
                let lane = lanes[index]
                guard lane.input.isReadyForMoreMediaData else { continue }
                guard let sample = lane.output.copyNextSampleBuffer() else {
                    lanes[index].finished = true
                    lane.input.markAsFinished()
                    continue
                }
                madeProgress = true
                // 每轨自己的归一化器：接缝只在本轨内收敛，跨轨不串扰（REG-040 返工）。
                var laneNormalizer = lanes[index].normalizer
                let sampleTiming = timing(of: sample)
                let sampleDTS = sampleTiming.decodeTimeStamp != CMTime.invalid
                    ? sampleTiming.decodeTimeStamp.seconds
                    : CMSampleBufferGetPresentationTimeStamp(sample).seconds
                guard let adjusted = adjustedSample(
                    sample,
                    dts: sampleDTS,
                    normalizer: &laneNormalizer,
                    sessionShift: sessionShift
                ) else {
                    NSLog("[HLSRemuxer] fail reason=adjust-sample track=%ld sample=pts=%.3f dts=%.3f writerError=%@", index, CMSampleBufferGetPresentationTimeStamp(sample).seconds, sampleDTS, describeError(writer.error))
                    failed = true
                    break
                }
                lanes[index].normalizer = laneNormalizer
                if !lane.input.append(adjusted) {
                    let adjustedTiming = timing(of: adjusted)
                    NSLog("[HLSRemuxer] fail reason=append track=%ld sample=pts=%.3f dts=%.3f dur=%.3f writerStatus=%ld writerError=%@", index, adjustedTiming.presentationTimeStamp.seconds, adjustedTiming.decodeTimeStamp.seconds, adjustedTiming.duration.seconds, writer.status.rawValue, describeError(writer.error))
                    failed = true
                    break
                }
            }
            if lanes.allSatisfy({ $0.finished }) { break }
            if !madeProgress {
                // 输入暂时都忙不过来：等一拍再看，不能死转。
                Thread.sleep(forTimeInterval: 0.002)
            }
        }
        let readerOK = reader.status == .completed || lanes.allSatisfy({ $0.finished })
        if failed || !readerOK {
            NSLog("[HLSRemuxer] fail reason=read-loop failed=%@ readerStatus=%ld", failed ? "yes" : "no", reader.status.rawValue)
            reader.cancelReading()
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: output)
            return false
        }
        for lane in lanes where !lane.finished {
            lane.input.markAsFinished()
        }
        let writeDone = DispatchSemaphore(value: 0)
        writer.finishWriting {
            writeDone.signal()
        }
        writeDone.wait()
        guard writer.status == .completed else {
            NSLog("[HLSRemuxer] fail reason=finish-writer status=%ld error=%@", writer.status.rawValue, describeError(writer.error))
            try? FileManager.default.removeItem(at: output)
            return false
        }
        // 成功也要有真数据：空文件不算完成。
        let size = (try? FileManager.default.attributesOfItem(atPath: output.path)[.size] as? NSNumber)?.int64Value ?? 0
        if size <= 0 {
            NSLog("[HLSRemuxer] fail reason=empty-output")
            try? FileManager.default.removeItem(at: output)
            return false
        }
        NSLog("[HLSRemuxer] done tracks=%ld origin=%.3f sessionShift=%.3f size=%lld", tracks.count, globalOrigin, sessionShift, size)
        return true
    }

    /// 取一条样本的时间信息（新 SDK 的 CMSampleBufferGetSampleTimingInfo 需要样本序号与出参）。
    private static func timing(of sample: CMSampleBuffer) -> CMSampleTimingInfo {
        var timing = CMSampleTimingInfo(duration: CMTime.invalid, presentationTimeStamp: CMTime.invalid, decodeTimeStamp: CMTime.invalid)
        _ = CMSampleBufferGetSampleTimingInfo(sample, at: 0, timingInfoOut: &timing)
        return timing
    }

    /// 把一条样本的呈现/解码时间换到连续化时间线上，DTS 与 PTS 的差原样保留。
    private static func adjustedSample(
        _ sample: CMSampleBuffer,
        dts: Double,
        normalizer: inout RemuxTimestampNormalizer,
        sessionShift: Double
    ) -> CMSampleBuffer? {
        let timing = timing(of: sample)
        let pts = CMSampleBufferGetPresentationTimeStamp(sample).seconds
        guard pts.isFinite else { return nil }
        let rawDuration = timing.duration.seconds
        let duration = rawDuration.isFinite && rawDuration > 0 ? rawDuration : 0.04
        let adjusted = normalizer.adjust(pts: pts, dts: dts, duration: duration)
        let presentation = CMTime(seconds: adjusted.pts + sessionShift,
                                  preferredTimescale: 600)
        let decodeSeconds = max(0, adjusted.dts + sessionShift)
        var newTiming = timing
        newTiming.duration = CMTime(seconds: adjusted.duration, preferredTimescale: 600)
        newTiming.presentationTimeStamp = presentation
        newTiming.decodeTimeStamp = CMTime(seconds: decodeSeconds, preferredTimescale: 600)
        var copy: CMSampleBuffer?
        let status: OSStatus = withUnsafePointer(to: newTiming) { pointer in
            CMSampleBufferCreateCopyWithNewTiming(
                allocator: kCFAllocatorDefault,
                sampleBuffer: sample,
                sampleTimingEntryCount: 1,
                sampleTimingArray: pointer,
                sampleBufferOut: &copy
            )
        }
        guard status == noErr, let copy = copy else { return nil }
        return copy
    }

    /// 第一遍扫描：按轨收集最小呈现时间（统一原点）与 B 帧重排量（会话位移）。
    /// 连续化本身不在扫描里做：第二遍每轨独立归一化、共用这里算出的全局原点，
    /// 才能保住音轨晚开始这类真实跨轨偏移。
    private static func scanTimeline(asset: AVAsset, tracks: [AVAssetTrack]) -> (origin: Double, sessionShift: Double)? {
        guard let reader = try? AVAssetReader(asset: asset) else { return nil }
        var outputs: [AVAssetReaderTrackOutput] = []
        for track in tracks {
            let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
            guard reader.canAdd(output) else { return nil }
            reader.add(output)
            outputs.append(output)
        }
        guard reader.startReading() else { return nil }
        var perTrackMinPTS: [Double] = Array(repeating: .infinity, count: outputs.count)
        var minDelta = 0.0   // 最负的 (DTS-PTS)：B 帧重排量
        var sawAny = false
        while reader.status == .reading {
            var progressed = false
            for (index, output) in outputs.enumerated() {
                guard let sample = output.copyNextSampleBuffer() else { continue }
                progressed = true
                sawAny = true
                let timing = timing(of: sample)
                let pts = CMSampleBufferGetPresentationTimeStamp(sample).seconds
                if pts.isFinite {
                    perTrackMinPTS[index] = min(perTrackMinPTS[index], pts)
                }
                if timing.decodeTimeStamp != CMTime.invalid, pts.isFinite {
                    let delta = timing.decodeTimeStamp.seconds - pts
                    minDelta = min(minDelta, delta)
                }
            }
            if !progressed { break }
        }
        guard sawAny,
              let origin = RemuxTimestampNormalizer.unifiedOrigin(perTrackMinPTS) else { return nil }
        /* 多留 0.5s 起点余量：B 帧重排下最早 DTS 可能比全局最小 PTS 还早，
           保证所有输出 DTS 严格 >= 0，避免 AVAssetWriter 因负/重复 DTS 拒绝样本。 */
        let sessionShift = max(0, -minDelta) + 0.5
        // 会话起点固定为 0：连续化后时间线从全局原点起（各轨偏移已含在时间戳里）。
        return (origin: origin, sessionShift: sessionShift)
    }
}
