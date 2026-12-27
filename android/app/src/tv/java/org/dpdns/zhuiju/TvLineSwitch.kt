package org.dpdns.zhuiju

import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.upstream.DefaultAllocator

/**
 * TV 0.1.17：倍速缓冲参数换算、动态 LoadControl 与自动线路切换纯状态机。
 * 纯函数/状态机不依赖 Android 时钟与协程，单测直接传入 nowMs 假时钟推进。
 */
internal const val AUTO_FIRST_FRAME_TIMEOUT_MS = 8_000L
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

internal enum class LineSwitchDecisionType {
    STAY,
    RETRY_SAME_LINE_5XX,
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
)

/**
 * 一次（剧、集）的线路尝试会话：
 * - 自动模式严格按 orderedAutoLineNames 顺序逐条尝试，每条线路只排一次队、不循环；
 * - 开播从请求线路起算 8 秒没出首帧即切（含 /play 跳转时间），5xx 在原 8 秒窗口内同线路重试一次；
 * - 播放出首帧后连续缓冲 8 秒才切（暂停不算卡住）；手动选线后本集不再自动切线。
 */
internal class LineSwitchSession(
    candidates: List<String>,
    manual: Boolean = false,
    private val startTimeoutMs: Long = AUTO_FIRST_FRAME_TIMEOUT_MS,
    private val stallTimeoutMs: Long = AUTO_STALL_TIMEOUT_MS,
) {
    private var queue: MutableList<String> = candidates.map { it.trim() }.filter { it.isNotEmpty() }.distinct().toMutableList()
    private val triedSet = LinkedHashSet<String>()

    val candidatesCount: Int get() = queue.size

    /** 本次自动尝试实际开始过的线路顺序（不含同线路 5xx 原地重试），供核对不重复排队。 */
    val triedLines: List<String> get() = triedOrder.toList()
    private val triedOrder = mutableListOf<String>()

    var manual: Boolean = manual
        private set
    var currentLine: String = ""
        private set
    var lineStartMs: Long = 0L
        private set
    var firstFrameMs: Long? = null
        private set
    var retried5xx: Boolean = false
        private set
    var stallStartMs: Long? = null
        private set
    var lastPositionMs: Long = 0L
        private set
    var finished: Boolean = false
        private set
    var manualFailed: Boolean = false
        private set

    fun hasFirstFrame(): Boolean = firstFrameMs != null

    /** 补充后来才加载到的远端线路：已尝试过的线路不会重新进入候选，未尝试的新线路并入优先顺序。 */
    fun refreshCandidates(ordered: List<String>) {
        val merged = LinkedHashSet<String>()
        ordered.map { it.trim() }.filter { it.isNotEmpty() }.forEach { merged.add(it) }
        queue.forEach { merged.add(it) }
        queue = merged.toMutableList()
    }

    fun start(line: String, nowMs: Long, resumePositionMs: Long = 0L) {
        beginAttempt(line.trim(), nowMs, resumePositionMs, markTried = true, freshLineBudget = true)
    }

    fun restartCurrentLineForDecodeChange(nowMs: Long, resumePositionMs: Long) {
        beginAttempt(currentLine, nowMs, resumePositionMs, markTried = false, freshLineBudget = true)
    }

    private fun beginAttempt(line: String, nowMs: Long, resumePositionMs: Long, markTried: Boolean, freshLineBudget: Boolean) {
        if (markTried && triedSet.add(line)) triedOrder.add(line)
        currentLine = line
        if (freshLineBudget) lineStartMs = nowMs
        firstFrameMs = null
        retried5xx = false
        stallStartMs = null
        lastPositionMs = resumePositionMs.coerceAtLeast(0L)
        finished = false
        manualFailed = false
    }

    fun beginManual(line: String, nowMs: Long, resumePositionMs: Long = 0L) {
        manual = true
        beginAttempt(line.trim(), nowMs, resumePositionMs, markTried = false, freshLineBudget = true)
    }

    /** 返回 true 表示这是本条线路首次出首帧（调用方只在此刻写线路缓存）。 */
    fun onFirstFrame(nowMs: Long): Boolean {
        if (firstFrameMs != null || finished || manualFailed) return false
        firstFrameMs = nowMs
        stallStartMs = null
        return true
    }

    fun updatePosition(positionMs: Long) {
        if (positionMs >= 0L) lastPositionMs = positionMs
    }

    fun onStall(buffering: Boolean, playWhenReady: Boolean, nowMs: Long) {
        if (firstFrameMs == null || finished) return
        if (buffering && playWhenReady) {
            if (stallStartMs == null) stallStartMs = nowMs
        } else {
            stallStartMs = null
        }
    }

    fun remainingStartTimeoutMs(nowMs: Long): Long =
        (startTimeoutMs - (nowMs - lineStartMs)).coerceAtLeast(0L)

    fun stallDeadlineMs(): Long? = stallStartMs?.plus(stallTimeoutMs)

    private fun nextUntried(): String? = queue.firstOrNull { it !in triedSet }

    private fun failCurrentAndNext(reason: String, nowMs: Long): LineSwitchDecision {
        val resume = lastPositionMs
        val waited = (nowMs - lineStartMs).coerceAtLeast(0L)
        val hadRetried = retried5xx
        val prevLine = currentLine
        val next = nextUntried()
        if (next == null) {
            finished = true
            return LineSwitchDecision(LineSwitchDecisionType.ALL_FAILED, reason = reason, resumeMs = resume, waitedMs = waited, previousLineRetried5xx = hadRetried, previousLine = prevLine)
        }
        // 切到下一新线路：新线路有自己的 8 秒首帧窗口，resume 用切线时的当前进度。
        beginAttempt(next, nowMs, resume, markTried = true, freshLineBudget = true)
        return LineSwitchDecision(LineSwitchDecisionType.SWITCH_LINE, nextLine = next, resumeMs = resume, reason = reason, waitedMs = waited, previousLineRetried5xx = hadRetried, previousLine = prevLine)
    }

    private fun manualFail(reason: String, nowMs: Long): LineSwitchDecision {
        manualFailed = true
        return LineSwitchDecision(LineSwitchDecisionType.MANUAL_LINE_FAILED, reason = reason, resumeMs = lastPositionMs, waitedMs = (nowMs - lineStartMs).coerceAtLeast(0L))
    }

    fun tick(nowMs: Long): LineSwitchDecision {
        if (finished || manualFailed) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "already_stopped")
        if (manual) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "manual_selected")
        if (firstFrameMs == null) {
            return if (nowMs - lineStartMs >= startTimeoutMs) {
                failCurrentAndNext("首帧超过${startTimeoutMs}ms未出现", nowMs)
            } else LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "within_start_budget")
        }
        val start = stallStartMs
        return if (start != null && nowMs - start >= stallTimeoutMs) {
            failCurrentAndNext("连续缓冲超过${stallTimeoutMs}ms", nowMs)
        } else LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "no_stall_threshold")
    }

    /** 协调器首帧定时器 delay 完成事件（避免与 Robolectric/测试时钟的 SystemClock 差源）；假时钟纯测试用 tick(nowMs)。 */
    fun onStartupTimerExpired(elapsedMs: Long = startTimeoutMs): LineSwitchDecision {
        if (manual || finished || manualFailed || firstFrameMs != null) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "timer_noop")
        return failCurrentAndNext("首帧超过${startTimeoutMs}ms未出现", lineStartMs + elapsedMs)
    }

    /** 协调器卡顿定时器 delay 完成事件；外层先 updatePosition 更新当前播放进度。 */
    fun onStallTimerExpired(elapsedMs: Long = stallTimeoutMs): LineSwitchDecision {
        if (manual || finished || manualFailed || firstFrameMs == null || stallStartMs == null) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "stall_timer_noop")
        val start = stallStartMs!!
        return failCurrentAndNext("连续缓冲超过${stallTimeoutMs}ms", start + elapsedMs)
    }

    fun onHttpError(statusCode: Int, nowMs: Long): LineSwitchDecision {
        if (finished || manualFailed) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "already_stopped")
        if (manual) return manualFail("手动线路HTTP ${statusCode}失败", nowMs)
        if (statusCode in 500..599) {
            // 只在开播 8 秒预算内重试一次；重试不延长 lineStartMs。
            if (!retried5xx && nowMs - lineStartMs < startTimeoutMs) {
                retried5xx = true
                stallStartMs = null
                return LineSwitchDecision(LineSwitchDecisionType.RETRY_SAME_LINE_5XX, resumeMs = lastPositionMs, reason = "HTTP $statusCode retry once", waitedMs = (nowMs - lineStartMs).coerceAtLeast(0L))
            }
            return failCurrentAndNext("HTTP ${statusCode}重试后仍失败", nowMs)
        }
        return failCurrentAndNext("HTTP ${statusCode}不重试", nowMs)
    }

    /** 解码/格式报错或其它无 HTTP 5xx 的失败：不重试，立即切下一条；手动线路只报错不自动切。 */
    fun onImmediateFailure(reason: String, nowMs: Long): LineSwitchDecision {
        if (finished || manualFailed) return LineSwitchDecision(LineSwitchDecisionType.STAY, reason = "already_stopped")
        if (manual) return manualFail(reason, nowMs)
        return failCurrentAndNext(reason, nowMs)
    }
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
