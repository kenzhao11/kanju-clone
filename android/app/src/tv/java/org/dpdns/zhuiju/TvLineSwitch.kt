package org.dpdns.zhuiju

import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.upstream.DefaultAllocator

/**
 * TV 0.1.17：倍速缓冲参数换算、动态 LoadControl 与自动线路切换纯状态机。
 * 纯函数/状态机不依赖 Android 时钟与协程，单测直接传入 nowMs 假时钟推进。
 */
internal const val STAGE1_RESPONSE_TIMEOUT_MS = 15_000L
internal const val STAGE2_FIRST_FRAME_TIMEOUT_MS = 8_000L
// 兼容 0.1.17 测试/常量名：8 秒现在只用于第二段「出画面」与播放中卡顿。
internal const val AUTO_FIRST_FRAME_TIMEOUT_MS = STAGE2_FIRST_FRAME_TIMEOUT_MS
internal const val AUTO_STALL_TIMEOUT_MS = 8_000L
internal const val MAX_BUFFER_MEDIA_MS = 180_000L

internal data class TvBufferDurationsMs(
    val minBufferMs: Long,
    val maxBufferMs: Long,
    val bufferForPlaybackMs: Long,
    val bufferForPlaybackAfterRebufferMs: Long,
)

/**
 * 只放大 minBuffer 与 maxBuffer（媒体时长 = 原参数 × 当前倍速，maxBuffer 上限 180 秒媒体）；
 * bufferForPlayback 与 bufferForPlaybackAfterRebuffer 保持 Media3 原默认 2.5s / 5s，绝不放大。
 */
internal fun tvBufferDurationsForSpeed(speed: Float): TvBufferDurationsMs {
    val s = if (speed.isFinite()) speed.coerceAtLeast(1f) else 1f
    // Media3 1.5.1 DefaultLoadControl 原默认：minBuffer 50s、maxBuffer 50s、bufferForPlayback 2.5s、AfterRebuffer 5s
    val minMedia = (50_000L * s).toLong()
    val maxMedia = (50_000L * s).toLong().coerceAtMost(MAX_BUFFER_MEDIA_MS)
    return TvBufferDurationsMs(
        minBufferMs = minOf(minMedia, maxMedia),
        maxBufferMs = maxMedia,
        bufferForPlaybackMs = 2_500L,
        bufferForPlaybackAfterRebufferMs = 5_000L,
    )
}

/**
 * 动态 LoadControl：默认 DefaultLoadControl 在播放速度 >1 时只把 minBuffer 乘倍速、又封顶在固定 maxBuffer(50s)，
 * 2.5 倍速最多只缓冲 50 秒媒体（只够实际播放 20 秒）。本类用 playbackSpeed 实时算媒体 min/max（上限 180 秒媒体），
 * 不改播放器实例，切倍速后下一次 ExoPlayer 检查立即按新阈值取数据。
 * shouldStartPlayback 直接沿用 super，保持 bufferForPlayback(2.5s)/bufferForPlaybackAfterRebuffer(5s) 原逻辑不动。
 */
@androidx.media3.common.util.UnstableApi
internal class SpeedAwareLoadControl : DefaultLoadControl(
    DefaultAllocator(true, 65_536),
    DefaultLoadControl.DEFAULT_MIN_BUFFER_MS,
    DefaultLoadControl.DEFAULT_MAX_BUFFER_MS,
    DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_MS,
    DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS,
    DefaultLoadControl.DEFAULT_TARGET_BUFFER_BYTES,
    true,
    DefaultLoadControl.DEFAULT_BACK_BUFFER_DURATION_MS,
    DefaultLoadControl.DEFAULT_RETAIN_BACK_BUFFER_FROM_KEYFRAME,
) {
    @Volatile private var latestSpeed: Float = 1f
    @Volatile private var loading: Boolean = true

    fun updateSpeed(speed: Float) {
        if (speed.isFinite() && speed > 0f) latestSpeed = speed
    }

    override fun shouldContinueLoading(parameters: LoadControl.Parameters): Boolean {
        val d = tvBufferDurationsForSpeed(parameters.playbackSpeed.takeIf { it > 0f } ?: latestSpeed)
        val bufferedUs = parameters.bufferedDurationUs
        val minUs = d.minBufferMs * 1_000L
        val maxUs = d.maxBufferMs * 1_000L
        if (bufferedUs < minUs) loading = true
        else if (bufferedUs >= maxUs) loading = false
        return loading
    }
}

internal enum class LinePhase { IDLE, WAITING_HEADERS, WAITING_FIRST_FRAME, PLAYING, FINISHED, MANUAL_FAILED }

internal enum class LineSwitchDecisionType {
    STAY,
    RETRY_STAGE1_5XX,
    RETRY_STAGE2_5XX,
    MP4_FALLBACK,
    SWITCH_LINE,
    ALL_FAILED,
    MANUAL_LINE_FAILED,
}

internal data class LineSwitchDecision(
    val type: LineSwitchDecisionType,
    val nextLine: String? = null,
    val resumeMs: Long = 0L,
    val reason: String = "",
    val waitedMs: Long = 0L,
    val previousLineRetried5xx: Boolean = false,
    val previousLine: String = "",
    val attemptLog: String = "",
)

/**
 * 一次（剧、集）的线路尝试会话（TV 0.1.18 两段计时）：
 * - 第一段「拿地址」：从发出 /play 请求到收到第一个响应头（302/200）上限 15 秒；
 *   /play 5xx 同线路立即重试一次（不重置 15 秒，用剩余时间），4xx 立即切；超时切下一条。
 * - 第二段「出画面」：从收到 /play 响应头到第一帧上限 8 秒（不继承第一段剩余时间）；
 *   阶段内 5xx 同线路重试一次（用剩余 8 秒），4xx/解码格式报错立即切。
 * - .m3u8 实为 MP4：同线路用已拿到的最终地址按 MP4 重试一次，给新的 8 秒窗口，不再请求 /play。
 * - 播放出首帧后连续缓冲 8 秒才切（暂停不算卡住）；手动选线后本集不再自动切线。
 */
internal class LineSwitchSession(
    candidates: List<String>,
    manual: Boolean = false,
    private val stage1TimeoutMs: Long = STAGE1_RESPONSE_TIMEOUT_MS,
    private val stage2TimeoutMs: Long = STAGE2_FIRST_FRAME_TIMEOUT_MS,
    private val stallTimeoutMs: Long = AUTO_STALL_TIMEOUT_MS,
) {
    private var queue: MutableList<String> = candidates.map { it.trim() }.filter { it.isNotEmpty() }.distinct().toMutableList()
    private val triedSet = LinkedHashSet<String>()

    val candidatesCount: Int get() = queue.size

    /** 本次自动尝试实际开始过的线路顺序（不含同线路重试），供核对不重复排队。 */
    val triedLines: List<String> get() = triedOrder.toList()
    private val triedOrder = mutableListOf<String>()

    var manual: Boolean = manual
        private set
    var currentLine: String = ""
        private set
    var phase: LinePhase = LinePhase.IDLE
        private set
    var requestStartMs: Long = 0L
        private set
    val lineStartMs: Long get() = requestStartMs
    var headersAtMs: Long? = null
        private set
    var stage2StartMs: Long? = null
        private set
    var firstFrameMs: Long? = null
        private set
    var stage1Retried5xx: Boolean = false
        private set
    var stage2Retried5xx: Boolean = false
        private set
    val retried5xx: Boolean get() = stage1Retried5xx || stage2Retried5xx
    var mp4FallbackTried: Boolean = false
        private set
    var softwareFallbackUsed: Boolean = false
        private set
    var inMp4Fallback: Boolean = false
        private set
    var usingRememberedMp4: Boolean = false
        private set
    var fallbackStartMs: Long? = null
        private set
    var stallStartMs: Long? = null
        private set
    var lastPositionMs: Long = 0L
        private set
    var finished: Boolean = false
        private set
    var manualFailed: Boolean = false
        private set

    private val stage1Events = mutableListOf<String>()
    private val stage2Events = mutableListOf<String>()

    fun hasFirstFrame(): Boolean = firstFrameMs != null

    /** 补充后来才加载到的远端线路：已尝试过的线路不会重新进入候选，未尝试的新线路并入优先顺序。 */
    fun refreshCandidates(ordered: List<String>) {
        val merged = LinkedHashSet<String>()
        ordered.map { it.trim() }.filter { it.isNotEmpty() }.forEach { merged.add(it) }
        queue.forEach { merged.add(it) }
        queue = merged.toMutableList()
    }

    fun start(line: String, nowMs: Long, resumePositionMs: Long = 0L, rememberedMp4: Boolean = false) {
        beginAttempt(line.trim(), nowMs, resumePositionMs, markTried = true, rememberedMp4 = rememberedMp4)
    }

    fun markSoftwareFallbackUsed() {
        softwareFallbackUsed = true
    }

    fun beginManual(line: String, nowMs: Long, resumePositionMs: Long = 0L, rememberedMp4: Boolean = false) {
        manual = true
        beginAttempt(line.trim(), nowMs, resumePositionMs, markTried = false, rememberedMp4 = rememberedMp4)
    }

    fun restartCurrentLineForDecodeChange(nowMs: Long, resumePositionMs: Long, rememberedMp4: Boolean = false) {
        beginAttempt(currentLine, nowMs, resumePositionMs, markTried = false, rememberedMp4 = rememberedMp4)
    }

    private fun beginAttempt(line: String, nowMs: Long, resumePositionMs: Long, markTried: Boolean, rememberedMp4: Boolean = false) {
        if (markTried && triedSet.add(line)) triedOrder.add(line)
        currentLine = line
        requestStartMs = nowMs
        headersAtMs = null
        stage2StartMs = null
        firstFrameMs = null
        stage1Retried5xx = false
        stage2Retried5xx = false
        mp4FallbackTried = false
        softwareFallbackUsed = false
        inMp4Fallback = false
        usingRememberedMp4 = rememberedMp4
        fallbackStartMs = null
        stallStartMs = null
        lastPositionMs = resumePositionMs.coerceAtLeast(0L)
        finished = false
        manualFailed = false
        stage1Events.clear()
        stage2Events.clear()
        if (rememberedMp4) {
            headersAtMs = nowMs
            stage2StartMs = nowMs
            mp4FallbackTried = true
            inMp4Fallback = true
            stage1Events.add("skipped(rememberedMp4)")
            phase = LinePhase.WAITING_FIRST_FRAME
        } else {
            phase = LinePhase.WAITING_HEADERS
        }
    }

    /** 当前线路在本集内已被验证为「按 MP4 播」：跳过第一段（不再请求 /play），直接进入 8 秒出画面窗口。 */
    fun markRememberedMp4(nowMs: Long) {
        if (phase != LinePhase.WAITING_HEADERS) return
        headersAtMs = nowMs
        stage2StartMs = nowMs
        usingRememberedMp4 = true
        mp4FallbackTried = true
        inMp4Fallback = true
        stage1Events.add("skipped(rememberedMp4)")
        phase = LinePhase.WAITING_FIRST_FRAME
    }

    private fun nextUntried(): String? = queue.firstOrNull { it !in triedSet }

    private fun stage1Elapsed(nowMs: Long): Long = (nowMs - requestStartMs).coerceAtLeast(0L)

    private fun stage2Elapsed(nowMs: Long): Long = stage2StartMs?.let { (nowMs - it).coerceAtLeast(0L) } ?: 0L

    /** 返回 true 表示这是本条线路首次出首帧（调用方只在此刻写线路缓存）。 */
    fun onFirstFrame(nowMs: Long): Boolean {
        if (finished || manualFailed || firstFrameMs != null) return false
        if (phase == LinePhase.WAITING_HEADERS) {
            // 测试/极快首帧情况下响应头回调可能还没送达：视为响应头已到达。
            headersAtMs = nowMs
            stage2StartMs = nowMs
            stage1Events.add("200@${stage1Elapsed(nowMs)}ms")
            phase = LinePhase.WAITING_FIRST_FRAME
        }
        if (phase != LinePhase.WAITING_FIRST_FRAME) return false
        val elapsed = stage2Elapsed(nowMs)
        firstFrameMs = nowMs
        phase = LinePhase.PLAYING
        stallStartMs = null
        if (inMp4Fallback) {
            val fbElapsed = (nowMs - (fallbackStartMs ?: nowMs)).coerceAtLeast(0L)
            stage2Events.add("mp4FallbackFirstFrame@${fbElapsed}ms")
        } else {
            stage2Events.add("firstFrame@${elapsed}ms")
        }
        return true
    }

    fun updatePosition(positionMs: Long) {
        if (positionMs >= 0L) lastPositionMs = positionMs
    }

    fun onStall(buffering: Boolean, playWhenReady: Boolean, nowMs: Long) {
        if (firstFrameMs == null || finished || manualFailed) return
        if (buffering && playWhenReady) {
            if (stallStartMs == null) stallStartMs = nowMs
        } else {
            stallStartMs = null
        }
    }

    fun remainingStage1Ms(nowMs: Long): Long = (stage1TimeoutMs - stage1Elapsed(nowMs)).coerceAtLeast(0L)
    fun remainingStage2Ms(nowMs: Long): Long = (stage2TimeoutMs - stage2Elapsed(nowMs)).coerceAtLeast(0L)
    fun stallDeadlineMs(): Long? = stallStartMs?.plus(stallTimeoutMs)

    private fun snapshotAttemptLog(softwareFallback: Boolean = false): String {
        val s1 = stage1Events.joinToString(";").ifEmpty { "none" }
        val s2 = stage2Events.joinToString(";").ifEmpty { "none" }
        return "lineAttempt line=${currentLine.ifEmpty { "?" }} stage1=$s1 stage2=$s2 mp4Fallback=$mp4FallbackTried softwareFallback=$softwareFallback"
    }

    private fun failCurrentAndNext(reason: String, nowMs: Long): LineSwitchDecision {
        val log = snapshotAttemptLog(softwareFallbackUsed)
        val resume = lastPositionMs
        val waited = (nowMs - requestStartMs).coerceAtLeast(0L)
        val hadRetried = retried5xx
        val prevLine = currentLine
        val next = nextUntried()
        if (next == null) {
            finished = true
            phase = LinePhase.FINISHED
            return LineSwitchDecision(LineSwitchDecisionType.ALL_FAILED, reason = reason, resumeMs = resume, waitedMs = waited, previousLineRetried5xx = hadRetried, previousLine = prevLine, attemptLog = log)
        }
        // 切到下一新线路：新线路从发出 /play 起重新拥有 15 秒第一段与 8 秒第二段。
        beginAttempt(next, nowMs, resume, markTried = true)
        return LineSwitchDecision(LineSwitchDecisionType.SWITCH_LINE, nextLine = next, resumeMs = resume, reason = reason, waitedMs = waited, previousLineRetried5xx = hadRetried, previousLine = prevLine, attemptLog = log)
    }

    private fun manualFail(reason: String, nowMs: Long): LineSwitchDecision {
        val log = snapshotAttemptLog(softwareFallbackUsed)
        manualFailed = true
        phase = LinePhase.MANUAL_FAILED
        return LineSwitchDecision(LineSwitchDecisionType.MANUAL_LINE_FAILED, reason = reason, resumeMs = lastPositionMs, waitedMs = (nowMs - requestStartMs).coerceAtLeast(0L), previousLine = currentLine, attemptLog = log)
    }

    private fun failWithReason(reason: String, nowMs: Long): LineSwitchDecision =
        if (manual) manualFail(reason, nowMs) else failCurrentAndNext(reason, nowMs)

    /**
     * 收到 /play 的第一个响应头（由同一个请求的 DataSource 回调，不额外发请求）：
     * 302/200 进入第二段；5xx 同线路立即重试一次（不重置 15 秒）；4xx 立即切。
     */
    fun onPlayResponseHeaders(statusCode: Int, nowMs: Long): LineSwitchDecision {
        if (finished || manualFailed || phase != LinePhase.WAITING_HEADERS) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "not_waiting_headers")
        val elapsed = stage1Elapsed(nowMs)
        return when {
            statusCode in 200..399 -> {
                headersAtMs = nowMs
                stage2StartMs = nowMs
                stage2Retried5xx = false
                phase = LinePhase.WAITING_FIRST_FRAME
                stage1Events.add("${statusCode}@${elapsed}ms")
                LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "headers_ok", waitedMs = elapsed, previousLine = currentLine)
            }
            statusCode in 500..599 -> {
                if (!stage1Retried5xx && elapsed < stage1TimeoutMs) {
                    stage1Retried5xx = true
                    stage1Events.add("${statusCode}@${elapsed}ms,retry")
                    LineSwitchDecision(LineSwitchDecisionType.RETRY_STAGE1_5XX, resumeMs = lastPositionMs, reason = "HTTP ${statusCode} retry once", waitedMs = elapsed, previousLine = currentLine)
                } else {
                    stage1Events.add("${statusCode}@${elapsed}ms")
                    failWithReason("HTTP ${statusCode}重试后仍失败", nowMs)
                }
            }
            else -> {
                stage1Events.add("${statusCode}@${elapsed}ms")
                failWithReason("HTTP ${statusCode}不重试", nowMs)
            }
        }
    }

    fun tick(nowMs: Long): LineSwitchDecision {
        if (finished || manualFailed) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "already_stopped")
        return when (phase) {
            LinePhase.WAITING_HEADERS -> {
                if (stage1Elapsed(nowMs) >= stage1TimeoutMs) {
                    stage1Events.add("timeout@${stage1Elapsed(nowMs)}ms")
                    failWithReason("第一段15秒未收到响应头", nowMs)
                } else LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "within_stage1")
            }
            LinePhase.WAITING_FIRST_FRAME -> {
                if (stage2Elapsed(nowMs) >= stage2TimeoutMs) {
                    stage2Events.add(if (inMp4Fallback) "mp4FallbackTimeout@${stage2Elapsed(nowMs)}ms" else "timeout@${stage2Elapsed(nowMs)}ms")
                    failWithReason(if (inMp4Fallback) "MP4兜底8秒无首帧" else "第二段8秒无首帧", nowMs)
                } else LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "within_stage2")
            }
            LinePhase.PLAYING -> {
                val start = stallStartMs
                if (start != null && nowMs - start >= stallTimeoutMs) {
                    stage2Events.add("stallTimeout@${nowMs - start}ms")
                    failWithReason("连续缓冲超过${stallTimeoutMs}ms", nowMs)
                } else LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "playing")
            }
            else -> LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "idle")
        }
    }

    /** 协调器第一段定时器 delay 完成事件（假时钟纯测试用 tick(nowMs)）。 */
    fun onStage1TimerExpired(): LineSwitchDecision {
        if (finished || manualFailed || phase != LinePhase.WAITING_HEADERS) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "stage1_timer_noop")
        stage1Events.add("timeout@${stage1TimeoutMs}ms")
        return failWithReason("第一段15秒未收到响应头", requestStartMs + stage1TimeoutMs)
    }

    /** 协调器第二段定时器 delay 完成事件（假时钟纯测试用 tick(nowMs)）。 */
    fun onStage2TimerExpired(): LineSwitchDecision {
        if (finished || manualFailed || phase != LinePhase.WAITING_FIRST_FRAME) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "stage2_timer_noop")
        stage2Events.add(if (inMp4Fallback) "mp4FallbackTimeout@${stage2TimeoutMs}ms" else "timeout@${stage2TimeoutMs}ms")
        return failWithReason(if (inMp4Fallback) "MP4兜底8秒无首帧" else "第二段8秒无首帧", (stage2StartMs ?: requestStartMs) + stage2TimeoutMs)
    }

    /** 协调器卡顿定时器 delay 完成事件；外层先 updatePosition 更新当前播放进度。 */
    fun onStallTimerExpired(): LineSwitchDecision {
        if (finished || manualFailed || phase != LinePhase.PLAYING || stallStartMs == null) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "stall_timer_noop")
        val start = stallStartMs!!
        stage2Events.add("stallTimeout@${stallTimeoutMs}ms")
        return failWithReason("连续缓冲超过${stallTimeoutMs}ms", start + stallTimeoutMs)
    }

    fun onHttpError(statusCode: Int, nowMs: Long): LineSwitchDecision {
        if (finished || manualFailed) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "already_stopped")
        if (phase == LinePhase.WAITING_HEADERS) return onPlayResponseHeaders(statusCode, nowMs)
        if (phase == LinePhase.WAITING_FIRST_FRAME) {
            val elapsed = stage2Elapsed(nowMs)
            if (inMp4Fallback) {
                stage2Events.add("mp4FallbackHTTP${statusCode}@${elapsed}ms")
                return failWithReason("MP4兜底HTTP ${statusCode}失败", nowMs)
            }
            if (statusCode in 500..599 && !stage2Retried5xx && elapsed < stage2TimeoutMs) {
                stage2Retried5xx = true
                stage2Events.add("${statusCode}@${elapsed}ms,retry")
                return LineSwitchDecision(LineSwitchDecisionType.RETRY_STAGE2_5XX, resumeMs = lastPositionMs, reason = "HTTP ${statusCode} retry once", waitedMs = (nowMs - requestStartMs).coerceAtLeast(0L), previousLine = currentLine)
            }
            stage2Events.add("${statusCode}@${elapsed}ms")
            return failWithReason(if (statusCode in 500..599) "HTTP ${statusCode}重试后仍失败" else "HTTP ${statusCode}不重试", nowMs)
        }
        // 已出首帧后的 HTTP 错误：立即切/手动报错，不再重试。
        stage2Events.add("http${statusCode}@${stage2Elapsed(nowMs)}ms")
        return failWithReason("HTTP ${statusCode}播放中失败", nowMs)
    }

    /** 解码/格式报错或其它无 HTTP 状态码的失败：默认立即切；MP4 兜底由 onMp4Fallback 单独处理。 */
    fun onImmediateFailure(reason: String, nowMs: Long): LineSwitchDecision {
        if (finished || manualFailed) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "already_stopped")
        when (phase) {
            LinePhase.WAITING_HEADERS -> stage1Events.add("${reason}@${stage1Elapsed(nowMs)}ms")
            LinePhase.WAITING_FIRST_FRAME -> stage2Events.add(if (inMp4Fallback) "mp4FallbackFailed:${reason}@${(nowMs - (fallbackStartMs ?: nowMs)).coerceAtLeast(0L)}ms" else "${reason}@${stage2Elapsed(nowMs)}ms")
            else -> stage2Events.add("${reason}@${stage2Elapsed(nowMs)}ms")
        }
        return failWithReason(reason, nowMs)
    }

    /** .m3u8 实为 MP4：同线路按普通 MP4 重试一次，给新的 8 秒第二段窗口；只试一次。 */
    fun onMp4Fallback(reason: String, nowMs: Long): LineSwitchDecision {
        if (finished || manualFailed || phase != LinePhase.WAITING_FIRST_FRAME || mp4FallbackTried || inMp4Fallback || usingRememberedMp4) {
            return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "mp4_fallback_not_allowed")
        }
        stage2Events.add("${reason}@${stage2Elapsed(nowMs)}ms")
        mp4FallbackTried = true
        inMp4Fallback = true
        firstFrameMs = null
        stage2StartMs = nowMs
        fallbackStartMs = nowMs
        stage2Retried5xx = false
        stallStartMs = null
        return LineSwitchDecision(LineSwitchDecisionType.MP4_FALLBACK, resumeMs = lastPositionMs, reason = reason, waitedMs = (nowMs - requestStartMs).coerceAtLeast(0L), previousLine = currentLine)
    }

    fun attemptLog(softwareFallback: Boolean = softwareFallbackUsed): String = snapshotAttemptLog(softwareFallback)
}

/** 从 ExoPlayer 异常链提取 HTTP 状态码（/play 网关或 CDN 返回 4xx/5xx），提取不到返回 null。 */
@androidx.media3.common.util.UnstableApi
internal fun extractHttpStatusCode(error: Throwable): Int? {
    var cur: Throwable? = error
    while (cur != null) {
        if (cur is HttpDataSource.InvalidResponseCodeException) return cur.responseCode
        cur = cur.cause
    }
    var msg: Throwable? = error
    while (msg != null) {
        val m = Regex("""HTTP\s+(\d{3})""", RegexOption.IGNORE_CASE).find(msg.message ?: "")
        if (m != null) return m.groupValues[1].toIntOrNull()
        msg = msg.cause
    }
    return null
}

/** 播放器解码/格式错误（含 .m3u8 实为 MP4 的解析失败）：按 0.1.17 规则不重试、立即换线。 */
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
internal fun isDecodeOrFormatPlaybackError(error: androidx.media3.common.PlaybackException): Boolean {
    val code = error.errorCode
    if (code in intArrayOf(
            androidx.media3.common.PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
            androidx.media3.common.PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
            androidx.media3.common.PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
            androidx.media3.common.PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
            androidx.media3.common.PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
            androidx.media3.common.PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
            androidx.media3.common.PlaybackException.ERROR_CODE_DECODING_FAILED,
            androidx.media3.common.PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
            androidx.media3.common.PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
            androidx.media3.common.PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSOR_INIT_FAILED,
            androidx.media3.common.PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSING_FAILED,
        )
    ) return true
    return isMalformedHlsError(error)
}
