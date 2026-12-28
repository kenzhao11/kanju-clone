package org.dpdns.zhuiju

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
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
    startupTimeoutMs: Long = AUTO_FIRST_FRAME_TIMEOUT_MS,
    firstFrameTimeoutMs: Long = AUTO_FIRST_FRAME_TIMEOUT_MS,
    private val syncIntervalMs: Long = 5_000L,
    private val account: TvAccountService,
    private val accountSyncIntervalMs: Long = TvProgress.SYNC_INTERVAL_MS,
) {
    private val _uiState = mutableStateOf(PlaybackUiState(softwareDecoding = data.softwareDecoding()))
    val uiState: PlaybackUiState get() = _uiState.value

    private var player: TvPlayer? = null
    private var listener: Player.Listener? = null
    private var stage1Job: Job? = null
    private var stage2Job: Job? = null
    private var stallJob: Job? = null
    private var syncJob: Job? = null
    private var accountSyncJob: Job? = null
    private var noticeJob: Job? = null
    private var failoverJob: Job? = null
    private val episodeLinesJobs = mutableMapOf<String, Job>()
    private val episodeLinesCache = mutableMapOf<Int, List<TvLine>>()
    private val prefetchRequested = mutableSetOf<String>()

    private var currentAttempt: PlaybackAttempt? = null
    private var session: LineSwitchSession? = null
    private var userPaused = false
    private val mainHandler = Handler(Looper.getMainLooper())
    private val mp4FinalUrls = mutableMapOf<String, String>()
    @Volatile private var activeFinalUrl: String? = null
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
        stage1Job?.cancel(); stage1Job = null
        stage2Job?.cancel(); stage2Job = null
        stallJob?.cancel(); stallJob = null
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
        session = null
        activeFinalUrl = null
        mp4FinalUrls.clear()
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
            val resume = player?.currentPosition?.coerceAtLeast(0L) ?: 0L
            val show = uiState.show ?: host.currentShow() ?: return
            val s = session ?: LineSwitchSession(listOf(uiState.line), manual = true)
            session = s
            val remembered = mp4FinalUrls[episodeLineKey(show.id, ep.index, uiState.line)] != null
            if (s.currentLine != uiState.line) s.start(uiState.line, nowMs(), resume, rememberedMp4 = remembered)
            else s.restartCurrentLineForDecodeChange(nowMs(), resume, rememberedMp4 = remembered)
            launchPlayer(show, ep, uiState.line, resume, s)
        }
    }

    fun selectDecodeMode(next: Boolean) = switchDecodeMode(next)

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

    private fun nowMs(): Long = SystemClock.uptimeMillis()

    private fun logLineAttempt(log: String) {
        if (BuildConfig.DEBUG && log.isNotBlank()) Log.i("ApuPlayStats", log)
    }

    private fun episodeLineKey(showId: String, epIdx: Int, lineName: String): String = "$showId#$epIdx#$lineName"

    private fun orderedCandidates(epIdx: Int, showId: String): List<String> =
        orderedAutoLineNames(linesForEpisode(epIdx).map { it.name }, data.lastLine(showId))

    private fun refreshSessionQueue(s: LineSwitchSession, epIdx: Int, showId: String) {
        s.refreshCandidates(orderedCandidates(epIdx, showId))
    }

    private fun findEpisodeForLine(lineName: String, epIdx: Int, fallback: TvEpisode): TvEpisode =
        linesForEpisode(epIdx).firstOrNull { it.name == lineName }?.episodes?.firstOrNull { it.index == epIdx }
            ?: host.currentDetail()?.lines?.firstOrNull { it.name == lineName }?.episodes?.firstOrNull { it.index == epIdx }
            ?: fallback

    /** 与既有「预取完整 /lines 期间不抢先拿详情残缺的线路表切线」契约一致：最多等 6 秒，离页/手动操作立即取消。 */
    private fun withLinesReadyThen(
        s: LineSwitchSession,
        show: TvShow,
        episode: TvEpisode,
        onFailedBefore: () -> Unit,
        block: () -> Unit,
    ) {
        val key = episodeLinesKey(show.id, episode.index)
        val pending = episodeLinesJobs[key]
        if (!s.manual && pending != null && pending.isActive && episodeLinesCache[episode.index].isNullOrEmpty()) {
            onFailedBefore()
            setNotice("正在换线路…")
            val attemptAtFailure = currentAttempt
            failoverJob?.cancel()
            failoverJob = scope.launch {
                withTimeoutOrNull(6_000L) { pending.join() }
                if (!isActive || player != null || session !== s || s.manual || currentAttempt !== attemptAtFailure) return@launch
                if (!host.isPlaybackPage() || host.currentShow()?.id != show.id || uiState.episodeIndex != episode.index) return@launch
                refreshSessionQueue(s, episode.index, show.id)
                block()
            }
        } else {
            refreshSessionQueue(s, episode.index, show.id)
            block()
        }
    }

    private fun scheduleTimersForSession(active: TvPlayer, s: LineSwitchSession, show: TvShow, episode: TvEpisode, lineName: String) {
        stage1Job?.cancel(); stage1Job = null
        stage2Job?.cancel(); stage2Job = null
        if (s.finished || s.manualFailed) return
        when (s.phase) {
            LinePhase.WAITING_HEADERS -> {
                stage1Job = scope.launch {
                    delay(s.remainingStage1Ms(nowMs()))
                    if (!inForeground || player !== active || session !== s || s.phase != LinePhase.WAITING_HEADERS) return@launch
                    s.updatePosition(active.currentPosition.coerceAtLeast(0L))
                    currentAttempt?.logToLogcat("timeout")
                    withLinesReadyThen(s, show, episode, onFailedBefore = { reportProgress(); detachPlayer(release = true) }) {
                        val d = s.onStage1TimerExpired()
                        executeSessionDecision(d, show, episode, lineName, s, null, active.currentPosition.coerceAtLeast(0L))
                    }
                }
            }
            LinePhase.WAITING_FIRST_FRAME -> {
                stage2Job = scope.launch {
                    delay(s.remainingStage2Ms(nowMs()))
                    if (!inForeground || player !== active || session !== s || s.phase != LinePhase.WAITING_FIRST_FRAME) return@launch
                    s.updatePosition(active.currentPosition.coerceAtLeast(0L))
                    currentAttempt?.logToLogcat("timeout")
                    withLinesReadyThen(s, show, episode, onFailedBefore = { reportProgress(); detachPlayer(release = true) }) {
                        val d = s.onStage2TimerExpired()
                        executeSessionDecision(d, show, episode, lineName, s, null, active.currentPosition.coerceAtLeast(0L))
                    }
                }
            }
            else -> Unit
        }
    }

    private fun scheduleStallTimer(active: TvPlayer, s: LineSwitchSession, show: TvShow, episode: TvEpisode, lineName: String) {
        stallJob?.cancel(); stallJob = null
        if (s.finished || s.manualFailed || !s.hasFirstFrame()) return
        val deadline = s.stallDeadlineMs() ?: return
        stallJob = scope.launch {
            delay((deadline - nowMs()).coerceAtLeast(0L))
            if (!inForeground || player !== active || session !== s || s.finished || !s.hasFirstFrame()) return@launch
            s.updatePosition(active.currentPosition.coerceAtLeast(0L))
            if (s.stallStartMs == null) return@launch
            val d = s.onStallTimerExpired()
            executeSessionDecision(d, show, episode, lineName, s, active, active.currentPosition.coerceAtLeast(0L))
        }
    }

    private fun handleStallStateChanged(active: TvPlayer, s: LineSwitchSession, show: TvShow, episode: TvEpisode, lineName: String) {
        s.updatePosition(active.currentPosition.coerceAtLeast(0L))
        s.onStall(active.playbackState == Player.STATE_BUFFERING, !userPaused, nowMs())
        scheduleStallTimer(active, s, show, episode, lineName)
    }

    private fun executeSessionDecision(
        decision: LineSwitchDecision,
        show: TvShow,
        episode: TvEpisode,
        lineName: String,
        s: LineSwitchSession,
        failedPlayer: TvPlayer?,
        resumeOverrideMs: Long,
    ) {
        when (decision.type) {
            LineSwitchDecisionType.STAY -> Unit
            LineSwitchDecisionType.RETRY_STAGE1_5XX -> {
                Log.i("ApuLineSwitch", "lineSwitch stage1 5xxRetry line=$lineName waitedMs=${decision.waitedMs}")
                launchPlayer(show, episode, lineName, decision.resumeMs, s, launchReason = "stage1_5xx_retry")
            }
            LineSwitchDecisionType.RETRY_STAGE2_5XX -> {
                Log.i("ApuLineSwitch", "lineSwitch stage2 5xxRetry line=$lineName waitedMs=${decision.waitedMs}")
                launchPlayer(show, episode, lineName, decision.resumeMs, s, launchReason = "stage2_5xx_retry")
            }
            LineSwitchDecisionType.MP4_FALLBACK -> {
                val finalUrl = activeFinalUrl
                val originalUrl = runCatching { TvMaccmsParser.validatePlayUrl(episode.url) }.getOrNull()
                if (finalUrl.isNullOrBlank() || finalUrl == originalUrl) {
                    Log.i("ApuLineSwitch", "lineSwitch mp4Fallback unavailable line=$lineName finalUrlAvailable=${!finalUrl.isNullOrBlank()}")
                    val d = s.onImmediateFailure("mp4_fallback_no_final_url", nowMs())
                    executeSessionDecision(d, show, episode, lineName, s, failedPlayer, resumeOverrideMs)
                    return
                }
                mp4FinalUrls[episodeLineKey(show.id, episode.index, lineName)] = finalUrl
                Log.i("ApuLineSwitch", "lineSwitch mp4Fallback line=$lineName finalHost=${android.net.Uri.parse(finalUrl).host ?: "?"}")
                reportProgress()
                if (failedPlayer != null && player === failedPlayer) detachPlayer(release = true) else failedPlayer?.release()
                launchPlayer(show, episode, lineName, decision.resumeMs, s, launchReason = "mp4_fallback")
            }
            LineSwitchDecisionType.SWITCH_LINE -> {
                val next = decision.nextLine ?: return
                reportProgress()
                val softwareFallback = s.softwareFallbackUsed
                logLineAttempt(decision.attemptLog.removeSuffix(" softwareFallback=false").removeSuffix(" softwareFallback=true") + " softwareFallback=$softwareFallback")
                Log.i("ApuLineSwitch", "lineSwitch switch from=$lineName to=$next waitedMs=${decision.waitedMs} retried5xx=${decision.previousLineRetried5xx} reason=${decision.reason} triedCount=${s.triedLines.size}/${s.candidatesCount}")
                stage1Job?.cancel(); stage1Job = null
                stage2Job?.cancel(); stage2Job = null
                stallJob?.cancel(); stallJob = null
                if (failedPlayer != null && player === failedPlayer) detachPlayer(release = true) else failedPlayer?.release()
                val nextEp = findEpisodeForLine(next, episode.index, episode)
                if (mp4FinalUrls[episodeLineKey(show.id, episode.index, next)] != null) s.markRememberedMp4(nowMs())
                launchPlayer(show, nextEp, next, decision.resumeMs, s, launchReason = "switch")
                if (uiState.phase != PlaybackPhase.ERROR) {
                    setNotice("正在换线路…")
                    host.onToast("线路播放失败，已自动切换到：$next")
                }
            }
            LineSwitchDecisionType.ALL_FAILED -> {
                reportProgress()
                val softwareFallback = s.softwareFallbackUsed
                logLineAttempt(decision.attemptLog.removeSuffix(" softwareFallback=false").removeSuffix(" softwareFallback=true") + " softwareFallback=$softwareFallback")
                Log.i("ApuLineSwitch", "lineSwitch allFailed lastLine=$lineName waitedMs=${decision.waitedMs} triedLines=${s.triedLines.joinToString(",")}")
                stage1Job?.cancel(); stage1Job = null
                stage2Job?.cancel(); stage2Job = null
                stallJob?.cancel(); stallJob = null
                detachPlayer(release = true)
                host.onControlsShown()
                setNotice("")
                setError(exhaustedPlaybackStatus())
                update { it.copy(failureReturnToLinePicker = true, phase = PlaybackPhase.ERROR, hasPlayer = false, isPlaying = false, firstFrameRendered = false) }
            }
            LineSwitchDecisionType.MANUAL_LINE_FAILED -> {
                reportProgress()
                val softwareFallback = s.softwareFallbackUsed
                logLineAttempt(decision.attemptLog.removeSuffix(" softwareFallback=false").removeSuffix(" softwareFallback=true") + " softwareFallback=$softwareFallback")
                Log.i("ApuLineSwitch", "lineSwitch manualLineFailed line=$lineName waitedMs=${decision.waitedMs} reason=${decision.reason}")
                stage1Job?.cancel(); stage1Job = null
                stage2Job?.cancel(); stage2Job = null
                stallJob?.cancel(); stallJob = null
                detachPlayer(release = true)
                host.onControlsShown()
                setNotice("")
                setError("当前线路播放失败，请手动换线路")
                update { it.copy(failureReturnToLinePicker = true, phase = PlaybackPhase.ERROR, hasPlayer = false, isPlaying = false) }
            }
        }
    }

    fun startEpisode(
        episode: TvEpisode,
        lineName: String,
        resumeAtMs: Long? = null,
        autoFailover: Boolean = false,
        manualLine: Boolean = false,
        specificLine: Boolean = false,
    ) {
        val show = host.currentShow() ?: return
        val epIdx = episode.index
        if (lineName.isBlank() && !manualLine) return
        if (!autoFailover && (uiState.show?.id != show.id || uiState.episodeIndex != epIdx)) {
            // 线路的「按 MP4 播」记忆只保留在当前这一集内。
            mp4FinalUrls.clear()
        }
        val now = nowMs()
        val s: LineSwitchSession
        val targetLine: String
        val resumeMs: Long
        if (manualLine) {
            s = LineSwitchSession(orderedCandidates(epIdx, show.id), manual = true)
            session = s
            targetLine = lineName
            resumeMs = clampResumePosition(resumeAtMs, data.progressFor(show.id, targetLine, epIdx))
            val remembered = mp4FinalUrls[episodeLineKey(show.id, epIdx, targetLine)] != null
            s.beginManual(targetLine, now, resumeMs, rememberedMp4 = remembered)
        } else if (!autoFailover) {
            refreshCandidatesForStart(epIdx, show.id)
            val ordered = orderedCandidates(epIdx, show.id).ifEmpty { listOf(lineName) }
            val validOrdered = ordered.filter { name -> linesForEpisode(epIdx).any { l -> l.name == name && l.episodes.any { it.index == epIdx } } }
            targetLine = if (specificLine && lineName.isNotBlank()) lineName else (validOrdered.firstOrNull() ?: lineName)
            resumeMs = clampResumePosition(resumeAtMs, data.progressFor(show.id, targetLine, epIdx))
            val startList = if (specificLine && lineName.isNotBlank()) listOf(targetLine) + validOrdered.filter { it != targetLine } else validOrdered
            s = LineSwitchSession(startList.ifEmpty { listOf(targetLine) }, manual = false)
            session = s
            val remembered = mp4FinalUrls[episodeLineKey(show.id, epIdx, targetLine)] != null
            s.start(targetLine, now, resumeMs, rememberedMp4 = remembered)
        } else {
            s = session ?: LineSwitchSession(listOf(lineName), manual = false).also { session = it }
            targetLine = lineName
            resumeMs = clampResumePosition(resumeAtMs, data.progressFor(show.id, targetLine, epIdx))
            val remembered = mp4FinalUrls[episodeLineKey(show.id, epIdx, targetLine)] != null
            if (s.currentLine != targetLine || s.finished) s.start(targetLine, now, resumeMs, rememberedMp4 = remembered)
            else s.restartCurrentLineForDecodeChange(now, resumeMs, rememberedMp4 = remembered)
        }
        update { it.copy(failureReturnToLinePicker = false) }
        val targetEp = findEpisodeForLine(targetLine, epIdx, episode)
        launchPlayer(show, targetEp, targetLine, resumeMs, s, manualFreshStart = manualLine, launchReason = if (manualLine) "manual" else "start")
    }

    private fun refreshCandidatesForStart(epIdx: Int, showId: String) {
        if (episodeLinesCache[epIdx].isNullOrEmpty() && linesForEpisode(epIdx).size <= 1) prefetchEpisodeLines(epIdx)
    }

    private fun launchPlayer(
        show: TvShow,
        episode: TvEpisode,
        lineName: String,
        resumeMs: Long,
        s: LineSwitchSession,
        manualFreshStart: Boolean = false,
        launchReason: String = "",
    ) {
        val epIdx = episode.index
        val decode = decodeAttempt(lineName, epIdx, softwareDecoding, tempSoftwareFor)
        if (decode.temporary) s.markSoftwareFallbackUsed()
        val attempt = PlaybackAttempt(lineName, decode.software, decode.reason, show.id, epIdx)
        currentAttempt = attempt
        val previousPlayer = player
        val previousEpisodeIndex = uiState.episodeIndex
        reportProgress()
        if (previousPlayer != null && previousEpisodeIndex >= 0 && previousEpisodeIndex != epIdx) {
            uploadAccountProgress(previousPlayer)
        }
        cancelPlayerJobs()
        failoverJob?.cancel(); failoverJob = null
        detachPlayer(release = true)
        host.onPlaybackScreen()
        host.onSelectedLineChanged(lineName)
        generation += 1
        val initialSeekTargetMs = clampResumePosition(resumeMs, data.progressFor(show.id, lineName, epIdx))
        var initialSeekPending = initialSeekTargetMs > 0L
        update {
            it.copy(
                phase = PlaybackPhase.LOADING,
                show = show,
                episodeIndex = epIdx,
                episode = episode,
                episodeLabel = episode.label,
                line = lineName,
                lineKey = linesForEpisode(epIdx).firstOrNull { l -> l.name == lineName }?.lineKey ?: lineName,
                hasPlayer = false,
                isPlaying = false,
                playerGeneration = generation,
                firstFrameRendered = false,
                positionMs = initialSeekTargetMs,
                durationMs = 0L,
                error = "",
                temporarySoftwareDecoding = false,
                failureReturnToLinePicker = false,
            )
        }
        host.onStatusChanged("")
        prefetchEpisodeLines(epIdx)

        val key = episodeLineKey(show.id, epIdx, lineName)
        val remembered = mp4FinalUrls[key]
        val originalUrl = try {
            TvMaccmsParser.validatePlayUrl(episode.url)
        } catch (e: Exception) {
            Log.i("ApuLineSwitch", "lineSwitch startRejected line=$lineName reason=invalid_url")
            withLinesReadyThen(s, show, episode, onFailedBefore = {}) {
                val d = s.onImmediateFailure("invalid_url", nowMs())
                executeSessionDecision(d, show, episode, lineName, s, null, resumeMs)
            }
            return
        }
        if (remembered != null && s.phase == LinePhase.WAITING_HEADERS && s.currentLine == lineName) {
            s.markRememberedMp4(nowMs())
        }
        val playUrl = remembered ?: originalUrl
        val hls = if (remembered != null) false else TvMaccmsParser.isHls(playUrl)
        activeFinalUrl = null
        Log.i("ApuLineSwitch", "lineSwitch start line=$lineName reason=$launchReason phase=${s.phase} indexInTried=${s.triedLines.indexOf(lineName) + 1} resumeMs=$initialSeekTargetMs rememberedMp4=${remembered != null} manual=${s.manual}")

        try {
            val p = newTvPlayer(context, decode.software)
            val token = generation
            if (remembered == null) {
                val observer = object : TvNetworkObserver {
                    override fun onPlayResponseHeaders(statusCode: Int, atMs: Long) {
                        val action: () -> Unit = action@{
                            if (token != generation || session !== s) return@action
                            val now = if (atMs > 0L) atMs else nowMs()
                            val d = s.onPlayResponseHeaders(statusCode, now)
                            if (d.type != LineSwitchDecisionType.STAY) {
                                executeSessionDecision(d, show, episode, lineName, s, null, s.lastPositionMs)
                            } else if (s.phase == LinePhase.WAITING_FIRST_FRAME) {
                                scheduleTimersForSession(p, s, show, episode, lineName)
                            }
                        }
                        if (Looper.myLooper() == Looper.getMainLooper()) action() else mainHandler.post(action)
                    }

                    override fun onFinalMediaUrl(url: String) {
                        if (token == generation && session === s) activeFinalUrl = url
                    }
                }
                p.setNetworkObserver(observer)
            }
            p.prepare(playUrl, hls)
            p.setSpeed(speedProvider())
            if (initialSeekTargetMs > 0L) p.seekTo(initialSeekTargetMs)
            p.setPlayWhenReady(true)
            userPaused = false
            player = p
            update { it.copy(hasPlayer = true, isPlaying = p.isPlaying, phase = PlaybackPhase.LOADING) }
            val newListener = object : Player.Listener {
                override fun onRenderedFirstFrame() {
                    if (player !== p) return
                    s.updatePosition(p.currentPosition.coerceAtLeast(0L))
                    val first = s.onFirstFrame(nowMs())
                    if (first) {
                        // 只有真正出了第一帧才写线路缓存（保持原有 SharedPreferences lastLine:<showId> 按剧存储）。
                        data.saveLastLine(show.id, lineName)
                        logLineAttempt(s.attemptLog(softwareFallback = decode.temporary))
                        Log.i("ApuLineSwitch", "lineSwitch firstFrame line=$lineName stage1=${s.headersAtMs?.let { it - s.requestStartMs } ?: -1}ms retried5xx=${s.retried5xx} mp4Fallback=${s.mp4FallbackTried} softwareFallback=${decode.temporary}")
                    }
                    stage1Job?.cancel(); stage1Job = null
                    stage2Job?.cancel(); stage2Job = null
                    update { it.copy(firstFrameRendered = true, notice = "", phase = PlaybackPhase.PLAYING) }
                    setNotice("")
                    attempt.logToLogcat("firstFrame")
                    handleStallStateChanged(p, s, show, episode, lineName)
                }

                override fun onVideoSizeChanged(videoSize: androidx.media3.common.VideoSize) {
                    if (player === p) Log.i("TvPlayback", "video line=$lineName width=${videoSize.width} height=${videoSize.height}")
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
                        if (kotlin.math.abs(p.currentPosition - initialSeekTargetMs) > 2_000L) {
                            p.seekTo(initialSeekTargetMs)
                        }
                    }
                    updatePositionFrom(p)
                    update { it.copy(isPlaying = p.isPlaying) }
                    if (state == Player.STATE_ENDED) {
                        stage1Job?.cancel(); stage1Job = null
                        stage2Job?.cancel(); stage2Job = null
                        stallJob?.cancel(); stallJob = null
                        session = null
                        if (player === p) {
                            listener = null
                            player = null
                            update { it.copy(hasPlayer = false, isPlaying = false) }
                        }
                        p.release()
                        data.clearProgress(show.id, lineName, epIdx)
                        val next = adjacentEpisode(1)
                        if (next != null) {
                            data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, next.second, next.first.index, next.first.label,
                                0L, 0L, System.currentTimeMillis()))
                            startEpisode(next.first, next.second)
                        } else {
                            data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, lineName, epIdx, episode.label,
                                p.currentPosition.coerceAtLeast(0L), p.duration.coerceAtLeast(0L), System.currentTimeMillis(), completed = true))
                            data.clearProgress(show.id, lineName, epIdx)
                            host.onControlsShown()
                            setError("已播放完最后一集")
                            update { it.copy(phase = PlaybackPhase.ENDED) }
                        }
                        return
                    }
                    if (state == Player.STATE_BUFFERING || state == Player.STATE_READY || state == Player.STATE_IDLE) {
                        handleStallStateChanged(p, s, show, episode, lineName)
                    }
                }

                override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                    if (player !== p) return
                    val resume = p.currentPosition.coerceAtLeast(0L)
                    s.updatePosition(resume)
                    attempt.logToLogcat("error")
                    data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, lineName, epIdx, episode.label, resume, p.duration.coerceAtLeast(0L), System.currentTimeMillis()))
                    val status = extractHttpStatusCode(error)
                    Log.i("ApuLineSwitch", "lineSwitch onError line=$lineName httpStatus=${status ?: -1} errorCode=${error.errorCode} phase=${s.phase} elapsedMs=${nowMs() - s.lineStartMs}")
                    withLinesReadyThen(s, show, episode, onFailedBefore = { detachPlayer(release = true) }) {
                        val now = nowMs()
                        val finalUrl = activeFinalUrl
                        val d = when {
                            s.phase == LinePhase.WAITING_HEADERS && status != null -> s.onHttpError(status, now)
                            s.phase == LinePhase.WAITING_HEADERS -> s.onImmediateFailure("stage1_error_${error.errorCode}", now)
                            !s.mp4FallbackTried && !s.usingRememberedMp4 && !s.inMp4Fallback &&
                                isMalformedHlsError(error) && TvMaccmsParser.isHls(originalUrl) &&
                                !finalUrl.isNullOrBlank() && finalUrl != originalUrl -> s.onMp4Fallback("formatError", now)
                            status != null -> s.onHttpError(status, now)
                            isDecodeOrFormatPlaybackError(error) -> s.onImmediateFailure("decode_or_format_error", now)
                            else -> s.onImmediateFailure("player_error_${error.errorCode}", now)
                        }
                        executeSessionDecision(d, show, episode, lineName, s, null, resume)
                    }
                }
            }
            listener = newListener
            p.addListener(newListener)
            startSyncLoop(p)
            if (p.isPlaying) startAccountSyncLoop(p)
            scheduleTimersForSession(p, s, show, episode, lineName)
            if (manualFreshStart || (s.manual && launchReason == "manual")) setNotice("正在加载…")
        } catch (e: Exception) {
            attempt.logToLogcat("error")
            detachPlayer(release = false)
            val d = s.onImmediateFailure("prepare_error_${e.javaClass.simpleName}", nowMs())
            executeSessionDecision(d, show, episode, lineName, s, null, resumeMs)
        }
    }

    fun selectManualLine(name: String, dialogLines: List<TvLine>, fallbackEpisodeIdx: Int): Boolean {
        val line = dialogLines.firstOrNull { it.name == name }
            ?: host.currentDetail()?.lines?.firstOrNull { it.name == name } ?: return false
        val idx = uiState.episodeIndex.takeIf { it >= 0 } ?: fallbackEpisodeIdx
        val episode = line.episodes.firstOrNull { it.index == idx } ?: line.episodes.firstOrNull()
        if (episode == null) {
            host.onStatusChanged("该线路暂无剧集")
            return false
        }
        val resume = player?.currentPosition?.takeIf { it > 0L }
        startEpisode(episode, line.name, resume, autoFailover = false, manualLine = true)
        return true
    }

    fun retryCurrent(): Boolean {
        val ep = currentEpisodeObject() ?: return false
        startEpisode(ep, uiState.line, manualLine = session?.manual == true, specificLine = true)
        return true
    }

    fun exitPlayback() {
        reportProgress()
        uploadAccountProgress()
        tempSoftwareFor = null
        cancelPlayerJobs()
        session = null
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
        session = null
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
            userPaused = true
            stallJob?.cancel(); stallJob = null
            session?.onStall(false, false, nowMs())
            p.pause()
            reportProgress()
            uploadAccountProgress(p)
        } else {
            userPaused = false
            p.play()
            startAccountSyncLoop(p)
            val st = uiState; val se = session
            if (se != null && st.show != null && st.episode != null) handleStallStateChanged(p, se, st.show, st.episode, st.line)
        }
        update { it.copy(isPlaying = p.isPlaying) }
    }

    fun pauseAndReport() {
        val p = player ?: return
        if (p.isPlaying) {
            userPaused = true
            stallJob?.cancel(); stallJob = null
            session?.onStall(false, false, nowMs())
            p.pause()
            reportProgress()
            uploadAccountProgress(p)
            update { it.copy(isPlaying = p.isPlaying) }
        }
    }

    fun play() {
        userPaused = false
        player?.play()
        player?.let { startAccountSyncLoop(it) }
        update { it.copy(isPlaying = player?.isPlaying == true) }
    }

    fun pause() {
        userPaused = true
        stallJob?.cancel(); stallJob = null
        session?.let { s -> s.onStall(false, false, nowMs()) }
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
        stage1Job?.cancel(); stage1Job = null
        stage2Job?.cancel(); stage2Job = null
        stallJob?.cancel(); stallJob = null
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
        val stShow = uiState.show
        val stEp = uiState.episode
        if (active != null && attempt != null && stShow != null && stEp != null) {
            val se = session
            if (se != null && !se.finished && !se.manualFailed) {
                if (!uiState.firstFrameRendered) scheduleTimersForSession(active, se, stShow, stEp, uiState.line)
                else scheduleStallTimer(active, se, stShow, stEp, uiState.line)
            }
        }
    }

    fun onLifecycleResume() { inForeground = true }
}

private fun PlaybackAttempt.logToLogcat(result: String) {
    log(result)?.let { Log.i("TvPlayback", it) }
}
