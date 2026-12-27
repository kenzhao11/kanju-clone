package org.dpdns.zhuiju

import android.content.Context
import android.util.Log
import androidx.compose.runtime.mutableStateOf
import androidx.media3.common.Player
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal enum class PlaybackPhase { IDLE, LOADING, PLAYING, ERROR, ENDED }

/** 播放页可观察数据快照：绝不持有 TvPlayer 或监听器。 */
internal data class PlaybackUiState(
    val phase: PlaybackPhase = PlaybackPhase.IDLE,
    val show: TvShow? = null,
    val episodeIndex: Int = -1,
    val episode: TvEpisode? = null,
    val episodeLabel: String = "",
    val line: String = "",
    val lineKey: String = "",
    val hasPlayer: Boolean = false,
    val isPlaying: Boolean = false,
    val playerGeneration: Int = 0,
    val firstFrameRendered: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val error: String = "",
    val notice: String = "",
    val softwareDecoding: Boolean = false,
    val temporarySoftwareDecoding: Boolean = false,
    val failureReturnToLinePicker: Boolean = false,
)

/** Activity 只提供当前页面/详情/回调，播放器与任务全部由 PlaybackCoordinator 私有持有。 */
internal interface PlaybackHost {
    fun currentShow(): TvShow?
    fun currentDetail(): TvShowDetail?
    fun isPlaybackPage(): Boolean
    fun onPlaybackScreen()
    fun onControlsShown()
    fun onSelectedLineChanged(lineName: String)
    fun onStatusChanged(message: String)
    fun onToast(message: String)
    fun onAccountSessionInvalidated() {}
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
internal class PlaybackCoordinator(
    private val scope: CoroutineScope,
    private val context: Context,
    private val data: TvDataSource,
    private val host: PlaybackHost,
    private val speedProvider: () -> Float,
    private val startupTimeoutMs: Long = 10_000L,
    private val firstFrameTimeoutMs: Long = 5_000L,
    private val syncIntervalMs: Long = 5_000L,
    private val account: TvAccountService,
    private val accountSyncIntervalMs: Long = TvProgress.SYNC_INTERVAL_MS,
) {
    private val _uiState = mutableStateOf(PlaybackUiState(softwareDecoding = data.softwareDecoding()))
    val uiState: PlaybackUiState get() = _uiState.value

    private var player: TvPlayer? = null
    private var listener: Player.Listener? = null
    private var startupJob: Job? = null
    private var firstFrameJob: Job? = null
    private var syncJob: Job? = null
    private var accountSyncJob: Job? = null
    private var noticeJob: Job? = null
    private var failoverJob: Job? = null
    private val episodeLinesJobs = mutableMapOf<String, Job>()
    private val episodeLinesCache = mutableMapOf<Int, List<TvLine>>()
    private val prefetchRequested = mutableSetOf<String>()

    private var currentAttempt: PlaybackAttempt? = null
    private var failedPlaybackLines: Set<String> = emptySet()
    private var manualLineSelectionKey: String? = null
    private var progressiveRetryUrls: Set<String> = emptySet()
    private var tempSoftwareFor: String? = null
    private var resumeOnStart = false
    private var inForeground = true
    private var softwareDecoding = data.softwareDecoding()
    private var generation = 0
    private var uploadErrorNotified = false
    private var backgroundUploaded = false

    private fun update(transform: (PlaybackUiState) -> PlaybackUiState) {
        _uiState.value = transform(_uiState.value)
    }

    private fun updatePositionFrom(active: TvPlayer) {
        update { it.copy(positionMs = active.currentPosition.coerceAtLeast(0L), durationMs = active.duration.coerceAtLeast(0L)) }
    }

    private fun setNotice(message: String) {
        noticeJob?.cancel()
        update { it.copy(notice = message) }
        if (message.isBlank()) return
        if (message == "正在加载…" && player != null && !uiState.firstFrameRendered) return
        noticeJob = scope.launch {
            delay(3_000L)
            if (_uiState.value.notice.isNotBlank()) update { it.copy(notice = "") }
        }
    }

    private fun setError(message: String) {
        update { it.copy(error = message, phase = if (message.isBlank()) it.phase else PlaybackPhase.ERROR) }
        host.onStatusChanged(message)
    }

    private fun cancelPlayerJobs() {
        startupJob?.cancel(); startupJob = null
        firstFrameJob?.cancel(); firstFrameJob = null
        syncJob?.cancel(); syncJob = null
        accountSyncJob?.cancel(); accountSyncJob = null
        noticeJob?.cancel(); noticeJob = null
    }

    private fun detachPlayer(release: Boolean) {
        listener = null
        val active = player
        player = null
        if (release) active?.release()
        update { it.copy(hasPlayer = false, isPlaying = false) }
    }

    fun reportProgress() {
        val active = player ?: return
        if (active.playbackState == Player.STATE_ENDED) return
        progressSnapshot()?.let { data.saveProgress(it) }
    }

    private fun accountSnapshot(active: TvPlayer): TvProgress.Snapshot? {
        if (!account.isLoggedIn()) return null
        val token = account.bearerToken()?.takeIf { it.isNotBlank() } ?: return null
        if (active.playbackState == Player.STATE_ENDED) return null
        val show = uiState.show ?: host.currentShow() ?: return null
        val idx = uiState.episodeIndex
        if (idx < 0) return null
        val position = active.currentPosition.coerceAtLeast(0L)
        return TvProgress.Snapshot(show.id, idx, position, active.duration.coerceAtLeast(0L), token)
    }

    private fun notifyUploadErrorOnce(error: Exception) {
        if (error is TvApiClient.ApiException && error.status == 401) host.onAccountSessionInvalidated()
        if (uploadErrorNotified) return
        uploadErrorNotified = true
        host.onToast("进度同步失败，不影响播放")
    }

    /** 在暂停、换集、退出播放页、切后台时立即补报一次账号进度；未登录时不发任何请求。 */
    private fun uploadAccountProgress(active: TvPlayer? = player) {
        if (!account.isLoggedIn()) return
        val target = active ?: return
        val snapshot = accountSnapshot(target) ?: return
        account.uploadSnapshot(snapshot) { notifyUploadErrorOnce(it) }
    }

    private fun startAccountSyncLoop(active: TvPlayer) {
        accountSyncJob?.cancel()
        accountSyncJob = null
        if (!account.isLoggedIn() || !active.isPlaying) return
        accountSyncJob = scope.launch {
            TvProgress.syncLoop(accountSyncIntervalMs, {
                if (player !== active || !active.isPlaying || !account.isLoggedIn()) null
                else accountSnapshot(active)
            }) { snapshot ->
                account.uploadSnapshot(snapshot) { notifyUploadErrorOnce(it) }
            }
        }
    }

    private fun progressSnapshot(): TvWatchRecord? {
        val active = player ?: return null
        val show = uiState.show ?: host.currentShow() ?: return null
        val idx = uiState.episodeIndex
        if (idx < 0) return null
        val position = progressPosition(active.currentPosition) ?: return null
        return TvWatchRecord(
            showId = show.id, title = show.title, poster = show.poster,
            line = uiState.line, episodeIndex = idx, episodeLabel = uiState.episodeLabel,
            positionMs = position, durationMs = active.duration, updatedAt = System.currentTimeMillis(),
        )
    }

    fun resetForDetail() {
        tempSoftwareFor = null
        update {
            it.copy(
                phase = PlaybackPhase.IDLE, show = null, episodeIndex = -1, episode = null,
                episodeLabel = "", line = "", lineKey = "", firstFrameRendered = false,
                positionMs = 0L, durationMs = 0L, error = "", notice = "",
                temporarySoftwareDecoding = false, failureReturnToLinePicker = false,
            )
        }
        episodeLinesCache.clear()
    }

    private fun detailEpisodeLabel(idx: Int): String =
        host.currentDetail()?.lines.orEmpty().flatMap { it.episodes }.firstOrNull { it.index == idx }?.label ?: "第${idx + 1}集"

    fun linesForEpisode(epIdx: Int): List<TvLine> {
        episodeLinesCache[epIdx]?.takeIf { it.isNotEmpty() }?.let { return it }
        return host.currentDetail()?.lines.orEmpty().filter { line -> line.episodes.any { it.index == epIdx } }
    }

    private fun convertRemoteLines(options: List<TvLineOption>, epIdx: Int): List<TvLine> {
        val label = detailEpisodeLabel(epIdx)
        return options.map { opt -> TvLine(opt.label, listOf(TvEpisode(epIdx, label, opt.playUrl)), lineKey = opt.lineKey, originDefault = opt.originDefault) }
    }

    private fun cacheRemoteLines(options: List<TvLineOption>, epIdx: Int): List<TvLine> {
        if (options.isEmpty()) return emptyList()
        val converted = convertRemoteLines(options, epIdx)
        episodeLinesCache[epIdx] = converted
        return converted
    }

    suspend fun loadRemoteLines(showId: String, epIdx: Int): List<TvLine> {
        val options = withContext(Dispatchers.IO) { data.lines(showId, epIdx) }
        if (options.isEmpty()) return emptyList()
        val converted = convertRemoteLines(options, epIdx)
        episodeLinesCache[epIdx] = converted
        return converted
    }

    private fun episodeLinesKey(showId: String, epIdx: Int): String = "$showId#$epIdx"

    private fun prefetchEpisodeLines(epIdx: Int) {
        val show = host.currentShow() ?: return
        val key = episodeLinesKey(show.id, epIdx)
        if (!episodeLinesCache[epIdx].isNullOrEmpty()) return
        if (episodeLinesJobs[key]?.isActive == true) return
        var job: Job? = null
        job = scope.launch {
            try {
                val options = withContext(Dispatchers.IO) { data.lines(show.id, epIdx) }
                if (host.currentShow()?.id == show.id) cacheRemoteLines(options, epIdx)
            } catch (_: Exception) { } finally {
                if (episodeLinesJobs[key] === job) episodeLinesJobs.remove(key)
            }
        }
        episodeLinesJobs[key] = job
    }

    fun prefetchUrl(url: String, key: String = url) {
        if (url.isBlank()) return
        val added = synchronized(prefetchRequested) {
            if (prefetchRequested.contains(key)) false else {
                prefetchRequested.add(key)
                true
            }
        }
        if (!added) return
        scope.launch(Dispatchers.IO) {
            try { data.prefetch(url) } catch (_: Exception) { }
        }
    }

    fun currentEpisodeObject(): TvEpisode? {
        val state = uiState
        return state.episode?.takeIf { it.index == state.episodeIndex }
            ?: host.currentDetail()?.lines?.firstOrNull { it.name == state.line }?.episodes?.firstOrNull { it.index == state.episodeIndex }
    }

    private fun adjacentEpisode(offset: Int): Pair<TvEpisode, String>? {
        val detail = host.currentDetail()
        val state = uiState
        val line = detail?.lines.orEmpty().firstOrNull { it.name == state.line } ?: detail?.lines.orEmpty().firstOrNull() ?: return null
        val ep = adjacentTvEpisode(line.episodes, state.episodeIndex, offset) ?: return null
        return ep to line.name
    }

    fun episodeAt(offset: Int): TvEpisode? {
        val detail = host.currentDetail()
        val state = uiState
        val line = detail?.lines.orEmpty().firstOrNull { it.name == state.line } ?: detail?.lines.orEmpty().firstOrNull() ?: return null
        return adjacentTvEpisode(line.episodes, state.episodeIndex, offset)
    }

    fun switchDecodeMode(next: Boolean) {
        if (softwareDecoding == next) return
        softwareDecoding = next
        update { it.copy(softwareDecoding = next) }
        data.saveSoftwareDecoding(next)
        tempSoftwareFor = null
        val ep = currentEpisodeObject()
        if (ep != null && (player != null || uiState.error.isNotBlank())) {
            val resume = player?.currentPosition ?: 0L
            failedPlaybackLines = emptySet()
            startEpisode(ep, uiState.line, resume, autoFailover = false)
        }
    }

    fun selectDecodeMode(next: Boolean) = switchDecodeMode(next)

    private fun scheduleTimeouts(active: TvPlayer, attempt: PlaybackAttempt, decode: DecodeAttempt) {
        startupJob?.cancel()
        firstFrameJob?.cancel()
        startupJob = scope.launch {
            if (!inForeground) return@launch
            val state = uiState
            val selectedLineTimeout = firstFrameTimeoutForLine(state.line, firstFrameTimeoutMs,
                userSelected = manualLineSelectionKey == tempSoftwareKey(state.line, state.episodeIndex))
            val startupDelay = maxOf(startupTimeoutMs, selectedLineTimeout + 1_000L)
            delay(startupDelay)
            if (!inForeground || player !== active) return@launch
            if (active.playbackState == Player.STATE_READY && uiState.firstFrameRendered) return@launch
            val show = host.currentShow() ?: return@launch
            val episode = currentEpisodeObject() ?: return@launch
            val resume = active.currentPosition.coerceAtLeast(0L)
            data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, uiState.line, episode.index, episode.label, resume, active.duration.coerceAtLeast(0L), System.currentTimeMillis()))
            detachPlayer(release = false)
            host.onControlsShown()
            failoverFrom(show, episode, uiState.line, resume, active)
        }
        firstFrameJob = scope.launch {
            if (!inForeground) return@launch
            val state = uiState
            val line = state.line
            val idx = state.episodeIndex
            val tempKey = tempSoftwareKey(line, idx)
            val timeoutMs = firstFrameTimeoutForLine(line, firstFrameTimeoutMs,
                userSelected = manualLineSelectionKey == tempKey)
            delay(timeoutMs)
            if (!inForeground || player !== active || uiState.firstFrameRendered) return@launch
            val ep = currentEpisodeObject() ?: return@launch
            val resume = active.currentPosition.coerceAtLeast(0L)
            attempt.logToLogcat("timeout")
            if (firstFrameTimeoutAction(decode.software) == FirstFrameTimeoutAction.RETRY_WITH_SOFTWARE) {
                tempSoftwareFor = tempKey
                update { it.copy(temporarySoftwareDecoding = true) }
                setNotice("本集临时使用软件解码")
                startEpisode(ep, line, resume, autoFailover = true)
            } else {
                val show = host.currentShow() ?: return@launch
                detachPlayer(release = false)
                host.onControlsShown()
                failoverFrom(show, ep, line, resume, active)
            }
        }
    }

    private fun startSyncLoop(active: TvPlayer) {
        syncJob?.cancel()
        syncJob = scope.launch {
            while (isActive) {
                delay(syncIntervalMs)
                if (player !== active) break
                updatePositionFrom(active)
                reportProgress()
                val dur = active.duration
                if (dur > 0L && active.currentPosition >= dur * 0.8) {
                    val state = uiState
                    val eps = host.currentDetail()?.lines?.firstOrNull { it.name == state.line }?.episodes.orEmpty()
                    val at = eps.indexOfFirst { it.index == state.episodeIndex }
                    val next = if (at >= 0) eps.getOrNull(at + 1) else null
                    if (next != null) prefetchUrl(next.url, "next:${next.index}:${state.line}")
                }
            }
        }
    }

    private fun failoverFrom(
        show: TvShow, episode: TvEpisode, lineName: String, resumeMs: Long,
        failedPlayer: TvPlayer?,
    ) {
        failedPlaybackLines = failedPlaybackLines + lineName
        if (failedPlayer != null) failedPlayer.release()
        if (player === failedPlayer) {
            listener = null
            player = null
            update { it.copy(hasPlayer = false, isPlaying = false) }
        }
        val attemptAtFailure = currentAttempt
        val pendingLines = episodeLinesJobs[episodeLinesKey(show.id, episode.index)]
        val awaitRemoteLines = pendingLines != null && pendingLines.isActive && episodeLinesCache[episode.index].isNullOrEmpty()

        fun switchToFallback() {
            val failedNow = failedPlaybackLines
            val candidates = linesForEpisode(episode.index).filter {
                it.name !in failedNow && it.episodes.any { ep -> ep.index == episode.index }
            }
            val fallback = chooseFallbackLine(candidates.map { it.name }, failedNow, failedCount = failedNow.size)
                ?.let { name -> candidates.firstOrNull { it.name == name } }
            if (fallback != null) {
                manualLineSelectionKey = null
                tempSoftwareFor = null
                setNotice("正在换线路…")
                startEpisode(fallback.episodes.first { it.index == episode.index }, fallback.name, resumeMs, autoFailover = true)
                setNotice("正在换线路…")
                if (uiState.error.isBlank()) {
                    host.onToast("线路播放失败，已自动切换到：${fallback.name}")
                }
            } else {
                setNotice("")
                setError(exhaustedPlaybackStatus())
                update { it.copy(failureReturnToLinePicker = true) }
            }
        }
        if (awaitRemoteLines) {
            setNotice("正在换线路…")
            failoverJob?.cancel()
            failoverJob = scope.launch {
                withTimeoutOrNull(6_000L) { pendingLines?.join() }
                val state = uiState
                if (currentAttempt !== attemptAtFailure || player != null || !host.isPlaybackPage() || host.currentShow()?.id != show.id || state.episodeIndex != episode.index) return@launch
                switchToFallback()
            }
        } else {
            switchToFallback()
        }
    }

    fun startEpisode(episode: TvEpisode, lineName: String, resumeAtMs: Long? = null, autoFailover: Boolean = false) {
        val show = host.currentShow()
        if (show != null && lineName.isNotBlank()) {
            data.saveLastLine(show.id, lineName)
            host.onSelectedLineChanged(lineName)
            val manualSelection = manualLineSelectionKey == tempSoftwareKey(lineName, episode.index)
            update { it.copy(failureReturnToLinePicker = false) }
            if (!autoFailover) {
                failedPlaybackLines = emptySet()
                setNotice(if (manualSelection) "正在加载…" else "")
                tempSoftwareFor = null
                update { it.copy(temporarySoftwareDecoding = false) }
                progressiveRetryUrls = emptySet()
            }
            val decode = decodeAttempt(lineName, episode.index, softwareDecoding, tempSoftwareFor)
            val attempt = PlaybackAttempt(lineName, decode.software, decode.reason, show.id, episode.index)
            currentAttempt = attempt
            val previousPlayer = player
            val previousEpisodeIndex = uiState.episodeIndex
            reportProgress()
            if (previousPlayer != null && previousEpisodeIndex >= 0 && previousEpisodeIndex != episode.index) {
                uploadAccountProgress(previousPlayer)
            }
            startupJob?.cancel(); firstFrameJob?.cancel(); syncJob?.cancel(); accountSyncJob?.cancel(); failoverJob?.cancel()
            detachPlayer(release = true)
            host.onPlaybackScreen()
            generation += 1
            val initialSeekTargetMs = clampResumePosition(resumeAtMs, data.progressFor(show.id, lineName, episode.index))
            var initialSeekPending = initialSeekTargetMs > 0L
            update {
                it.copy(
                    phase = PlaybackPhase.LOADING,
                    show = show,
                    episodeIndex = episode.index,
                    episode = episode,
                    episodeLabel = episode.label,
                    line = lineName,
                    lineKey = linesForEpisode(episode.index).firstOrNull { it.name == lineName }?.lineKey ?: lineName,
                    hasPlayer = false,
                    isPlaying = false,
                    playerGeneration = generation,
                    firstFrameRendered = false,
                    positionMs = initialSeekTargetMs,
                    durationMs = 0L,
                    error = "",
                    temporarySoftwareDecoding = tempSoftwareFor == tempSoftwareKey(lineName, episode.index),
                    failureReturnToLinePicker = false,
                )
            }
            host.onStatusChanged("")
            prefetchEpisodeLines(episode.index)
            val url = try {
                TvMaccmsParser.validatePlayUrl(episode.url)
            } catch (e: Exception) {
                attempt.logToLogcat("error")
                failoverFrom(show, episode, lineName, resumeAtMs ?: 0L, null)
                return
            }
            try {
                val p = newTvPlayer(context, decode.software)
                p.prepare(url, TvMaccmsParser.isHls(url) && url !in progressiveRetryUrls)
                p.setSpeed(speedProvider())
                if (initialSeekTargetMs > 0L) p.seekTo(initialSeekTargetMs)
                p.setPlayWhenReady(true)
                player = p
                update { it.copy(hasPlayer = true, isPlaying = p.isPlaying, phase = PlaybackPhase.LOADING) }
                val newListener = object : Player.Listener {
                    override fun onRenderedFirstFrame() {
                        if (player === p) {
                            update { it.copy(firstFrameRendered = true, notice = "", phase = PlaybackPhase.PLAYING) }
                            setNotice("")
                            attempt.logToLogcat("firstFrame")
                        }
                    }

                    override fun onVideoSizeChanged(videoSize: androidx.media3.common.VideoSize) {
                        if (player === p) {
                            Log.i("TvPlayback", "video line=$lineName width=${videoSize.width} height=${videoSize.height}")
                        }
                    }

                    override fun onTracksChanged(tracks: androidx.media3.common.Tracks) {
                        if (player !== p) return
                        val formats = tracks.groups.filter { it.type == androidx.media3.common.C.TRACK_TYPE_VIDEO }
                            .flatMap { group -> (0 until group.length).map { i -> group.getTrackFormat(i) } }
                            .map { f -> "${f.sampleMimeType ?: "?"} codecs=${f.codecs ?: "?"} ${f.width}x${f.height}" }
                        if (formats.isNotEmpty()) Log.i("TvPlayback", "format line=$lineName ${formats.joinToString("; ")}")
                    }

                    override fun onIsPlayingChanged(isPlaying: Boolean) {
                        if (player !== p) return
                        update { it.copy(isPlaying = isPlaying) }
                        if (isPlaying) {
                            startAccountSyncLoop(p)
                            progressSnapshot()?.let { data.saveProgress(it) }
                        } else {
                            accountSyncJob?.cancel(); accountSyncJob = null
                            reportProgress()
                        }
                    }

                    override fun onPlaybackStateChanged(state: Int) {
                        if (player !== p) return
                        if (state == Player.STATE_READY && initialSeekPending) {
                            initialSeekPending = false
                            // 兜底起播 seek 被播放器/HLS 窗口丢弃或截断的情况，保证与保存位置相差不超过 2 秒。
                            if (kotlin.math.abs(p.currentPosition - initialSeekTargetMs) > 2_000L) {
                                p.seekTo(initialSeekTargetMs)
                            }
                        }
                        updatePositionFrom(p)
                        update { it.copy(isPlaying = p.isPlaying) }
                        if (state == Player.STATE_ENDED) {
                            if (player === p) {
                                listener = null
                                player = null
                                update { it.copy(hasPlayer = false, isPlaying = false) }
                            }
                            p.release()
                            data.clearProgress(show.id, lineName, episode.index)
                            val next = adjacentEpisode(1)
                            if (next != null) {
                                data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, next.second, next.first.index, next.first.label,
                                    0L, 0L, System.currentTimeMillis()))
                                startEpisode(next.first, next.second)
                            } else {
                                data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, lineName, episode.index, episode.label,
                                    p.currentPosition.coerceAtLeast(0L), p.duration.coerceAtLeast(0L), System.currentTimeMillis(), completed = true))
                                data.clearProgress(show.id, lineName, episode.index)
                                host.onControlsShown()
                                setError("已播放完最后一集")
                                update { it.copy(phase = PlaybackPhase.ENDED) }
                            }
                        }
                    }

                    override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                        if (player !== p) return
                        val resume = p.currentPosition.coerceAtLeast(0L)
                        if (isMalformedHlsError(error) && TvMaccmsParser.isHls(url) && url !in progressiveRetryUrls) {
                            progressiveRetryUrls = progressiveRetryUrls + url
                            Log.i("TvPlayback", "retry line=$lineName mode=progressive")
                            startEpisode(episode, lineName, resume, autoFailover = true)
                            return
                        }
                        attempt.logToLogcat("error")
                        data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, lineName, episode.index, episode.label, resume, p.duration.coerceAtLeast(0L), System.currentTimeMillis()))
                        failoverFrom(show, episode, lineName, resume, p)
                    }
                }
                listener = newListener
                p.addListener(newListener)
                if (uiState.notice == "正在加载…" && !uiState.firstFrameRendered) {
                    noticeJob?.cancel(); noticeJob = null
                }
                startSyncLoop(p)
                if (p.isPlaying) startAccountSyncLoop(p)
                scheduleTimeouts(p, attempt, decode)
            } catch (e: Exception) {
                attempt.logToLogcat("error")
                detachPlayer(release = false)
                setNotice("")
                setError("无法播放：${e.message ?: "片源校验失败"}")
            }
        }
    }

    fun selectManualLine(name: String, dialogLines: List<TvLine>, fallbackEpisodeIdx: Int): Boolean {
        val line = dialogLines.firstOrNull { it.name == name }
            ?: host.currentDetail()?.lines?.firstOrNull { it.name == name } ?: return false
        host.onSelectedLineChanged(line.name)
        val idx = uiState.episodeIndex.takeIf { it >= 0 } ?: fallbackEpisodeIdx
        val episode = line.episodes.firstOrNull { it.index == idx } ?: line.episodes.firstOrNull()
        if (episode == null) {
            host.onStatusChanged("该线路暂无剧集")
            return false
        }
        manualLineSelectionKey = tempSoftwareKey(line.name, episode.index)
        update { it.copy(failureReturnToLinePicker = false) }
        val resume = player?.currentPosition?.takeIf { it > 0L }
        startEpisode(episode, line.name, resume)
        return true
    }

    fun retryCurrent(): Boolean {
        val ep = currentEpisodeObject() ?: return false
        startEpisode(ep, uiState.line)
        return true
    }

    fun exitPlayback() {
        reportProgress()
        uploadAccountProgress()
        tempSoftwareFor = null
        cancelPlayerJobs()
        failoverJob?.cancel(); failoverJob = null
        listener = null
        val active = player
        player = null
        active?.release()
        update { it.copy(hasPlayer = false, isPlaying = false, temporarySoftwareDecoding = false) }
    }

    fun release() {
        reportProgress()
        cancelPlayerJobs()
        failoverJob?.cancel(); failoverJob = null
        episodeLinesJobs.values.forEach { it.cancel() }
        episodeLinesJobs.clear()
        listener = null
        val active = player
        player = null
        active?.release()
        update { it.copy(hasPlayer = false, isPlaying = false) }
    }

    fun createPlayerView(context: android.content.Context): android.view.View? = player?.createView(context)

    fun togglePlayPause() {
        val p = player ?: return
        if (p.isPlaying) {
            p.pause()
            reportProgress()
            uploadAccountProgress(p)
        } else {
            p.play()
            startAccountSyncLoop(p)
        }
        update { it.copy(isPlaying = p.isPlaying) }
    }

    fun pauseAndReport() {
        val p = player ?: return
        if (p.isPlaying) {
            p.pause()
            reportProgress()
            uploadAccountProgress(p)
            update { it.copy(isPlaying = p.isPlaying) }
        }
    }

    fun play() {
        player?.play()
        player?.let { startAccountSyncLoop(it) }
        update { it.copy(isPlaying = player?.isPlaying == true) }
    }

    fun pause() {
        val p = player
        val wasPlaying = p?.isPlaying == true
        p?.pause()
        if (wasPlaying) uploadAccountProgress(p)
        update { it.copy(isPlaying = player?.isPlaying == true) }
    }

    fun seekBack() {
        val p = player ?: return
        p.seekTo((p.currentPosition - 10_000L).coerceAtLeast(0L))
        updatePositionFrom(p)
    }

    fun seekForward() {
        val p = player ?: return
        val target = p.currentPosition + 10_000L
        p.seekTo(if (p.duration > 0L) target.coerceAtMost(p.duration) else target)
        updatePositionFrom(p)
    }

    fun seekTo(positionMs: Long) {
        player?.seekTo(positionMs)
        update { it.copy(positionMs = positionMs) }
    }

    fun setSpeed(speed: Float) { player?.setSpeed(speed) }

    fun onLifecyclePause() = reportProgress()

    fun onLifecycleStop() {
        inForeground = false
        startupJob?.cancel(); startupJob = null
        firstFrameJob?.cancel(); firstFrameJob = null
        accountSyncJob?.cancel(); accountSyncJob = null
        reportProgress()
        if (!backgroundUploaded) {
            uploadAccountProgress()
            backgroundUploaded = true
        }
        val p = player
        if (p != null && p.isPlaying) resumeOnStart = true
        p?.pause()
        update { it.copy(isPlaying = false) }
    }

    fun onLifecycleStart() {
        inForeground = true
        backgroundUploaded = false
        if (resumeOnStart) {
            player?.play()
            resumeOnStart = false
        }
        update { it.copy(isPlaying = player?.isPlaying == true) }
        val active = player
        val attempt = currentAttempt
        if (active != null && active.isPlaying) startAccountSyncLoop(active)
        if (active != null && attempt != null && !uiState.firstFrameRendered && uiState.line.isNotBlank() && uiState.episodeIndex >= 0) {
            val decode = decodeAttempt(uiState.line, uiState.episodeIndex, softwareDecoding, tempSoftwareFor)
            scheduleTimeouts(active, attempt, decode)
        }
    }

    fun onLifecycleResume() { inForeground = true }
}

private fun PlaybackAttempt.logToLogcat(result: String) {
    log(result)?.let { Log.i("TvPlayback", it) }
}
