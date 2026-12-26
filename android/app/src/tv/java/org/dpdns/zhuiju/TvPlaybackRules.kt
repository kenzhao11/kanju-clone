package org.dpdns.zhuiju

/**
 * TV 播放纯规则：不依赖 Android / Compose，全部可脱离界面单测。
 * 行为与拆分前 TvComposeActivity.kt 中的内联逻辑保持一致。
 */
internal enum class TvKeyAction { SEEK_BACK, SEEK_FORWARD, OPEN_PLAYBACK_MENU, TOGGLE_PLAY_PAUSE, NONE }

internal enum class FirstFrameTimeoutAction { RETRY_WITH_SOFTWARE, FAILOVER }

/** 下一集按稳定的集索引选择，避免 API 返回顺序或集名字符串排序把第10集排到第2集前。 */
internal fun adjacentTvEpisode(episodes: List<TvEpisode>, currentIndex: Int, offset: Int): TvEpisode? {
    val ordered = episodes.sortedBy { it.index }
    val position = ordered.indexOfFirst { it.index == currentIndex }
    if (position < 0) return null
    return ordered.getOrNull(position + offset)
}

internal data class DecodeAttempt(val software: Boolean, val reason: String, val temporary: Boolean)

internal data class PlaybackAttemptIdentity(
    val showId: String,
    val episodeIndex: Int,
    val line: String,
    val software: Boolean,
    val reason: String,
) {
    val logKey: String
        get() = "$showId#$episodeIndex#$line#${if (software) "software" else "hardware"}#$reason"
}

/** 一次播放尝试的身份与结果；结果只记录一次（firstFrame / timeout / error）。 */
internal class PlaybackAttempt(
    val line: String,
    val software: Boolean,
    val reason: String,
    val showId: String = "",
    val episodeIndex: Int = -1,
) {
    val identity = PlaybackAttemptIdentity(showId, episodeIndex, line, software, reason)
    var result: String? = null
        private set

    fun log(result: String): String? {
        if (this.result != null) return null
        this.result = result
        return tvAttemptLog(line, software, reason, result)
    }
}

private const val KEYCODE_DPAD_LEFT = 21
private const val KEYCODE_DPAD_RIGHT = 22
private const val KEYCODE_BACK = 4
private const val KEYCODE_DPAD_UP = 19
private const val KEYCODE_DPAD_DOWN = 20
private const val KEYCODE_DPAD_CENTER = 23
private const val KEYCODE_ENTER = 66
private const val KEYCODE_NUMPAD_ENTER = 160
private const val KEYCODE_MENU = 82
private const val KEYCODE_MEDIA_PLAY_PAUSE = 85
private const val KEYCODE_PROG_RED = 183

/** 进度位置边界：只有正数位置才允许生成/保存进度记录。 */
internal fun progressPosition(positionMs: Long): Long? = positionMs.takeIf { it > 0L }

/** 续播位置边界：显式续播位置（>0）优先，否则退回账号/本地进度，并限制在 [0, 24h]。 */
internal fun clampResumePosition(resumeAtMs: Long?, savedMs: Long, maxMs: Long = 86_400_000L): Long =
    (resumeAtMs?.takeIf { it > 0L } ?: savedMs).coerceIn(0L, maxMs)

internal fun isFourKLine(lineName: String): Boolean = lineName.contains("4K", ignoreCase = true)

internal fun tvAttemptLog(line: String, software: Boolean, reason: String, result: String): String =
    "attempt line=$line decode=${if (software) "software" else "hardware"} reason=$reason result=$result"

/** 用户手动选线时至少等 15 秒；自动换线沿用配置超时，4K 至少 12 秒。 */
internal fun firstFrameTimeoutForLine(lineName: String, configuredMs: Long, userSelected: Boolean = false): Long {
    val base = if (isFourKLine(lineName)) maxOf(configuredMs, 12_000L) else configuredMs
    return if (userSelected) maxOf(base, 15_000L) else base
}

/** 自动换线候选：官方线路优先（官方 4K 也排在普通线路之前），最多返回 maximum 条。 */
internal fun playbackFallbackCandidates(lines: List<String>, failed: Set<String>, maximum: Int = 5): List<String> =
    (lines.filter { it !in failed && isOfficialLine(it) && !isFourKLine(it) } +
        lines.filter { it !in failed && isOfficialLine(it) && isFourKLine(it) } +
        lines.filter { it !in failed && !isOfficialLine(it) && !isFourKLine(it) } +
        lines.filter { it !in failed && !isOfficialLine(it) && isFourKLine(it) })
        .distinct().take(maximum.coerceAtLeast(0))

/** 失败回退：在已失败线路之外按优先级选下一条，总尝试上限默认 5 条（含已失败）。 */
internal fun chooseFallbackLine(
    candidates: List<String>,
    failed: Set<String>,
    failedCount: Int = failed.size,
    maxAttempts: Int = 5,
): String? = playbackFallbackCandidates(candidates, failed, maximum = (maxAttempts - failedCount).coerceAtLeast(0)).firstOrNull()

internal fun exhaustedPlaybackStatus(): String = "本集所有线路播放失败"

private fun isOfficialLine(name: String): Boolean = name.contains("官方", ignoreCase = true)

/** 临时软解只对当前一集这一条线路生效，不写用户偏好。 */
internal fun tempSoftwareKey(lineName: String, episodeIndex: Int): String = "$lineName|$episodeIndex"

/** 解码选择：临时软解优先于偏好；临时软解不得跟随到新线路。 */
internal fun decodeAttempt(
    lineName: String,
    episodeIndex: Int,
    softwarePreference: Boolean,
    tempSoftwareFor: String?,
): DecodeAttempt {
    val temporary = tempSoftwareFor == tempSoftwareKey(lineName, episodeIndex)
    return if (temporary) DecodeAttempt(true, "fallback", true)
    else DecodeAttempt(softwarePreference, "user", false)
}

/** 首帧超时：硬解先同线路临时切软解；已经软解仍无首帧则换线。 */
internal fun firstFrameTimeoutAction(attemptSoftware: Boolean): FirstFrameTimeoutAction =
    if (!attemptSoftware) FirstFrameTimeoutAction.RETRY_WITH_SOFTWARE else FirstFrameTimeoutAction.FAILOVER

/** /tv/<key>/lines 的 playUrl 固定以 .m3u8 结尾，但部分官方线路实际返回 MP4；识别 HLS 解析失败以便同线路改用渐进式重试。 */
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
internal fun isMalformedHlsError(error: Throwable): Boolean =
    generateSequence(error) { it.cause }.any { cause ->
        // Media3 对「URL 是 .m3u8 但实际返回 MP4」常抛 UnrecognizedInputFormatException（message 只有 "Unrecognized input format"）
        // 或 HlsParserException（ParserException 子类）；类名/类型识别比只看 message 更可靠，触发同线路渐进式重试。
        cause is androidx.media3.common.ParserException ||
            cause is androidx.media3.exoplayer.source.UnrecognizedInputFormatException ||
            cause.javaClass.simpleName.contains("UnrecognizedInputFormat") ||
            cause.message?.contains("EXTM3U", ignoreCase = true) == true ||
            cause.message?.contains("Unrecognized input format", ignoreCase = true) == true ||
            cause.message?.contains("UnrecognizedInputFormatException", ignoreCase = true) == true
    }

/** 未播放时不要把左键全局吞掉做侧栏展开；侧栏由焦点进出控制展开，左键交回 Compose 焦点系统。 */
internal fun tvKeyAction(keyCode: Int, playing: Boolean, expanded: Boolean, controlsVisible: Boolean = false, progressFocused: Boolean = false, onPlaybackScreen: Boolean = false): TvKeyAction = when (keyCode) {
    KEYCODE_MENU, KEYCODE_PROG_RED -> if (playing || onPlaybackScreen) TvKeyAction.OPEN_PLAYBACK_MENU else TvKeyAction.NONE
    KEYCODE_DPAD_LEFT -> if ((if (onPlaybackScreen) true else playing) && (!controlsVisible || progressFocused)) TvKeyAction.SEEK_BACK else TvKeyAction.NONE
    KEYCODE_DPAD_RIGHT -> if ((if (onPlaybackScreen) true else playing) && (!controlsVisible || progressFocused)) TvKeyAction.SEEK_FORWARD else TvKeyAction.NONE
    KEYCODE_MEDIA_PLAY_PAUSE -> TvKeyAction.TOGGLE_PLAY_PAUSE
    else -> TvKeyAction.NONE
}

internal enum class TvTextFieldKeyAction { MOVE_UP, MOVE_DOWN, SHOW_KEYBOARD, HIDE_KEYBOARD, NONE }

/** TV 输入框按键规则：未弹键盘时上/下移动焦点、确认弹键盘；键盘弹出时返回只收键盘。 */
internal fun tvTextFieldKeyAction(keyCode: Int, imeVisible: Boolean): TvTextFieldKeyAction = when (keyCode) {
    KEYCODE_BACK -> if (imeVisible) TvTextFieldKeyAction.HIDE_KEYBOARD else TvTextFieldKeyAction.NONE
    KEYCODE_DPAD_UP -> if (!imeVisible) TvTextFieldKeyAction.MOVE_UP else TvTextFieldKeyAction.NONE
    KEYCODE_DPAD_DOWN -> if (!imeVisible) TvTextFieldKeyAction.MOVE_DOWN else TvTextFieldKeyAction.NONE
    KEYCODE_DPAD_CENTER, KEYCODE_ENTER, KEYCODE_NUMPAD_ENTER -> if (!imeVisible) TvTextFieldKeyAction.SHOW_KEYBOARD else TvTextFieldKeyAction.NONE
    else -> TvTextFieldKeyAction.NONE
}
