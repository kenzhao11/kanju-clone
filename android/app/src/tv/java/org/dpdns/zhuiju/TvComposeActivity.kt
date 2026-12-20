@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
package org.dpdns.zhuiju

import android.annotation.SuppressLint
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.AlertDialog
import androidx.compose.material.Button
import androidx.compose.material.ButtonDefaults
import androidx.compose.material.CircularProgressIndicator
import androidx.compose.material.OutlinedTextField
import androidx.compose.material.Text
import androidx.compose.material.TextButton
import androidx.compose.material.Slider
import androidx.compose.material.SliderDefaults
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import coil.compose.AsyncImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private val Night = Color(0xFF090D14)
private val Panel = Color(0xFF151D2A)
private val Gold = Color(0xFF145A3B)
private val GreenAccent = Color(0xFF72D6A0)
private val Ink = Color(0xFFF3F5F8)
private val Muted = Color(0xFFADB7C7)

private val SPEED_OPTIONS = listOf(1.0f, 1.25f, 1.5f, 2.0f, 2.5f, 3.0f)
private val CATEGORY_LABELS = listOf("电视剧" to 1, "电影" to 2, "动漫" to 3, "综艺" to 4)

/** 全新 Compose for TV 客户端界面；数据全部走 TvDataSource（苹果CMS v10 兼容接口 + 本地续播）。 */
class TvComposeActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        window.decorView.systemUiVisibility = (4 or 1024 or 4096 or 512 or 256 or 2)
        val prefs = getSharedPreferences("TvComposeActivity", MODE_PRIVATE)
        val data = dataSourceOverride ?: TvRepository(prefs, builtInKey = BuildConfig.TVBOX_KEY)
        setContent { TvApp(data) }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) window.decorView.systemUiVisibility = (4 or 1024 or 4096 or 512 or 256 or 2)
    }

    companion object {
        /** 仅供单元测试注入离线假数据层，生产环境保持 null。 */
        @Volatile internal var dataSourceOverride: TvDataSource? = null
    }
}

private fun formatTime(positionMs: Long): String {
    if (positionMs <= 0L) return "00:00"
    val total = positionMs / 1000L
    val hours = total / 3600L
    val minutes = (total % 3600L) / 60L
    val seconds = total % 60L
    return if (hours > 0) "%d:%02d:%02d".format(hours, minutes, seconds) else "%02d:%02d".format(minutes, seconds)
}

private fun formatSpeed(speed: Float): String {
    val tenths = (speed * 10f).toInt()
    val value = if (kotlin.math.abs(speed * 10f - tenths) < 0.001f) "${tenths / 10}.${tenths % 10}"
        else speed.toString().trimEnd('0').trimEnd('.')
    return "$value×"
}

private class FocusRevealEntry(
    val keys: List<String>,
    val reveal: suspend (String) -> Unit,
)

private class FocusRevealRegistry {
    private val entries = mutableListOf<FocusRevealEntry>()
    fun register(entry: FocusRevealEntry) { entries.add(entry) }
    fun unregister(entry: FocusRevealEntry) { entries.remove(entry) }
    suspend fun reveal(key: String): Boolean {
        val entry = entries.firstOrNull { key in it.keys } ?: return false
        entry.reveal(key)
        return true
    }
}

@Composable
private fun RegisterFocusReveal(registry: FocusRevealRegistry, keys: List<String>, reveal: suspend (String) -> Unit) {
    val latestReveal by rememberUpdatedState(reveal)
    DisposableEffect(registry, keys) {
        val entry = FocusRevealEntry(keys) { key -> latestReveal(key) }
        registry.register(entry)
        onDispose { registry.unregister(entry) }
    }
}

internal suspend fun retryFocusRequest(attempts: Int = 30, delayMs: Long = 25L, request: () -> Boolean): Boolean {
    repeat(attempts) {
        val granted = try {
            request()
        } catch (_: Exception) {
            false
        }
        if (granted) return true
        delay(delayMs)
    }
    return false
}

private suspend fun FocusRequester.requestFocusWithRetry(attempts: Int = 30, delayMs: Long = 25L): Boolean =
    retryFocusRequest(attempts, delayMs) { requestFocus() }

internal enum class TvKeyAction { SEEK_BACK, SEEK_FORWARD, OPEN_PLAYBACK_MENU, TOGGLE_PLAY_PAUSE, NONE }

internal fun isFourKLine(lineName: String): Boolean = lineName.contains("4K", ignoreCase = true)

internal fun tvAttemptLog(line: String, software: Boolean, reason: String, result: String): String =
    "attempt line=$line decode=${if (software) "software" else "hardware"} reason=$reason result=$result"

/** 每次尝试只记录一次结果：firstFrame / timeout / error 三者之一。 */
private class PlaybackAttempt(val line: String, val software: Boolean, val reason: String) {
    private var logged = false
    fun log(result: String) {
        if (logged) return
        logged = true
        Log.i("TvPlayback", tvAttemptLog(line, software, reason, result))
    }
}

/** 4K 线路首帧超时放宽到 12 秒（普通线路仍用默认 5 秒）。 */
internal fun firstFrameTimeoutForLine(lineName: String, configuredMs: Long): Long =
    if (isFourKLine(lineName)) maxOf(configuredMs, 12_000L) else configuredMs

/** 未播放时不要把左键全局吞掉做侧栏展开；侧栏由焦点进出控制展开，左键交回 Compose 焦点系统。 */
internal fun tvKeyAction(keyCode: Int, playing: Boolean, expanded: Boolean, controlsVisible: Boolean = false, progressFocused: Boolean = false, onPlaybackScreen: Boolean = false): TvKeyAction = when (keyCode) {
    KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_PROG_RED -> if (playing || onPlaybackScreen) TvKeyAction.OPEN_PLAYBACK_MENU else TvKeyAction.NONE
    KeyEvent.KEYCODE_DPAD_LEFT -> if (playing && (!controlsVisible || progressFocused)) TvKeyAction.SEEK_BACK else TvKeyAction.NONE
    KeyEvent.KEYCODE_DPAD_RIGHT -> if (playing && (!controlsVisible || progressFocused)) TvKeyAction.SEEK_FORWARD else TvKeyAction.NONE
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> TvKeyAction.TOGGLE_PLAY_PAUSE
    else -> TvKeyAction.NONE
}

@SuppressLint("UnsafeOptInUsageError")
@Composable internal fun TvApp(data: TvDataSource, syncIntervalMs: Long = 5_000L, controlsAutoHideMs: Long = 5_000L, startupTimeoutMs: Long = 10_000L, firstFrameTimeoutMs: Long = 5_000L) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var inForeground by remember { mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) }
    val preferences = remember { context.getSharedPreferences("TvComposeActivity", android.content.Context.MODE_PRIVATE) }

    var page by remember { mutableStateOf("首页") }
    var detailReturnPage by remember { mutableStateOf("首页") }
    var expanded by remember { mutableStateOf(false) }
    var activeType by remember { mutableStateOf<Int?>(null) }
    var categories by remember {
        mutableStateOf(CATEGORY_LABELS.map { TvCategory(it.second, it.first) })
    }
    var shows by remember { mutableStateOf(emptyList<TvShow>()) }
    var featured by remember { mutableStateOf<TvShow?>(null) }
    var featuredShows by remember { mutableStateOf(emptyList<TvShow>()) }
    var featuredIndex by remember { mutableIntStateOf(0) }
    var carouselPaused by remember { mutableStateOf(false) }
    var recentShows by remember { mutableStateOf(emptyList<TvShow>()) }
    var continueShows by remember { mutableStateOf(emptyList<TvShow>()) }
    var categoryShelves by remember { mutableStateOf<Map<Int, List<TvShow>>>(emptyMap()) }
    var selected by remember { mutableStateOf<TvShow?>(null) }
    var query by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("") }
    var detail by remember { mutableStateOf<TvShowDetail?>(null) }
    var selectedLine by remember { mutableStateOf("") }
    var player by remember { mutableStateOf<TvPlayer?>(null) }
    var playing by remember { mutableStateOf(false) }
    var showPlaybackMenu by remember { mutableStateOf(false) }
    var lineOptions by remember { mutableStateOf(emptyList<String>()) }
    var lineDialogOpen by remember { mutableStateOf(false) }
    var lineDialogLoading by remember { mutableStateOf(false) }
    var lineDialogLines by remember { mutableStateOf(emptyList<TvLine>()) }
    var lineDialogEpisodeIdx by remember { mutableIntStateOf(-1) }
    val episodeLinesCache = remember { mutableStateMapOf<Int, List<TvLine>>() }
    val episodeLinesJobs = remember { mutableMapOf<String, Job>() }
    val lineOptionRequesters = remember { mutableMapOf<String, FocusRequester>() }
    fun lineRequesterFor(name: String): FocusRequester = lineOptionRequesters.getOrPut(name) { FocusRequester() }
    var currentEpisodeIdx by remember { mutableIntStateOf(-1) }
    var currentEpisodeState by remember { mutableStateOf<TvEpisode?>(null) }
    var currentLineKey by remember { mutableStateOf("") }
    var currentEpisodeLabel by remember { mutableStateOf("") }
    var currentLine by remember { mutableStateOf("") }
    var failedPlaybackLines by remember { mutableStateOf<Set<String>>(emptySet()) }
    var controlsVisible by remember { mutableStateOf(true) }
    var fullScreen by remember { mutableStateOf(true) }
    var positionMs by remember { mutableLongStateOf(0L) }
    var durationMs by remember { mutableLongStateOf(0L) }
    var progressFocused by remember { mutableStateOf(false) }
    var playbackNotice by remember { mutableStateOf("") }
    var softwareDecoding by remember { mutableStateOf(data.softwareDecoding()) }
    // 自动回退到软解只对当前这一集这一条线路生效，不写用户偏好。
    var tempSoftwareFor by remember { mutableStateOf<String?>(null) }
    var currentAttempt by remember { mutableStateOf<PlaybackAttempt?>(null) }
    var firstFrameRendered by remember { mutableStateOf(false) }
    var resumeOnStart by remember { mutableStateOf(false) }
    var controlInteractionTick by remember { mutableIntStateOf(0) }
    var homeStartFocusPending by remember { mutableStateOf(true) }
    var homeConfirmAfterBack by remember { mutableStateOf(false) }
    var focusRestoreKey by remember { mutableStateOf<String?>(null) }
    var playbackMenuReturnPending by remember { mutableStateOf(false) }
    var searchCategory by remember { mutableStateOf<Int?>(null) }
    var searchFocusPending by remember { mutableStateOf(false) }
    var searchFocusInResults by remember { mutableStateOf(false) }
    var searchFocusedColumn by remember { mutableIntStateOf(-1) }
    var searchInputFocused by remember { mutableStateOf(false) }
    var searchPendingFocusIndex by remember { mutableStateOf<Int?>(null) }
    var searchRequestSeq by remember { mutableIntStateOf(0) }
    var searchEnterY by remember { mutableFloatStateOf(0f) }
    var searchEnterSeq by remember { mutableIntStateOf(0) }
    val searchControlY = remember { mutableMapOf<String, Float>() }
    var shelfFocusPending by remember { mutableStateOf(false) }
    var libraryFocusBackPending by remember { mutableStateOf(false) }
    val detailStartFocus = remember { FocusRequester() }
    val playerScreenFocus = remember { FocusRequester() }
    val homeWatchFocus = remember { FocusRequester() }
    val libraryFocus = remember { FocusRequester() }
    val searchKeyboardFocus = remember { FocusRequester() }
    val searchInputFocus = remember { FocusRequester() }
    val navHomeFocus = remember { FocusRequester() }
    val playPauseFocus = remember { FocusRequester() }
    val playbackMenuFocus = remember { FocusRequester() }
    val playbackMenuFocusForDialog = remember { FocusRequester() }
    val retryFocus = remember { FocusRequester() }
    val cardFocusRequesters = remember { mutableMapOf<String, FocusRequester>("home-hero-watch" to homeWatchFocus) }
    fun focusRequesterFor(key: String): FocusRequester = cardFocusRequesters.getOrPut(key) { FocusRequester() }
    val focusRevealRegistry = remember { FocusRevealRegistry() }
    var lastHomeBackAt by remember { mutableLongStateOf(0L) }
    val prefetchRequested = remember { mutableSetOf<String>() }
    var speed by remember { mutableStateOf(data.speed()) }
    var settingsOpen by remember { mutableStateOf(false) }
    var settingsError by remember { mutableStateOf("") }
    var addressField by remember { mutableStateOf(data.address()) }
    var keyField by remember { mutableStateOf(data.apiKeyField()) }
    var pageNumber by remember { mutableIntStateOf(1) }
    var pageCount by remember { mutableIntStateOf(0) }

    fun progressSnapshot(): TvWatchRecord? {
        val p = player ?: return null
        val show = selected ?: return null
        val idx = currentEpisodeIdx
        if (idx < 0) return null
        val position = p.currentPosition
        if (position <= 0L) return null
        if (p.playbackState != androidx.media3.common.Player.STATE_READY && position <= 0L) return null
        return TvWatchRecord(
            showId = show.id, title = show.title, poster = show.poster,
            line = currentLine, episodeIndex = idx, episodeLabel = currentEpisodeLabel,
            positionMs = position, durationMs = p.duration, updatedAt = System.currentTimeMillis(),
        )
    }

    fun reportProgress() {
        val p = player
        if (p?.playbackState == androidx.media3.common.Player.STATE_ENDED) return
        progressSnapshot()?.let { data.saveProgress(it) }
    }

    fun exitPlayback() {
        reportProgress()
        tempSoftwareFor = null
        player?.release()
        player = null
        playing = false
        page = "详情"
    }

    fun refreshHistory() {
        continueShows = data.history().map { it.asShow() }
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

    fun switchFeatured(delta: Int) {
        if (featuredShows.isEmpty()) return
        val size = featuredShows.size
        val next = ((featuredIndex + delta) % size + size) % size
        featuredIndex = next
        featured = featuredShows[next]
    }

    fun loadHome() {
        page = "首页"
        activeType = null
        refreshHistory()
        status = "正在加载…"
        scope.launch {
            try {
                val (first, loaded) = withContext(Dispatchers.IO) {
                    val firstDeferred = async { data.list(null, 1, "") }
                    val shelfDeferred = listOf(1, 2, 3, 4).map { type ->
                        async {
                            type to try { data.list(type, 1, "").shows } catch (_: Exception) { emptyList() }
                        }
                    }
                    firstDeferred.await() to shelfDeferred.map { it.await() }.toMap()
                }
                shows = first.shows
                recentShows = first.shows
                if (first.categories.isNotEmpty()) categories = first.categories
                status = if (first.shows.isEmpty()) "未获取到内容，请检查接口地址与密钥" else ""
                categoryShelves = loaded
                val hero = (loaded[1].orEmpty() + loaded[2].orEmpty()).distinctBy { it.id }
                    .sortedByDescending { if (it.backdrop.isNotBlank()) 1 else 0 }
                    .take(10).ifEmpty { first.shows.take(10) }
                featuredShows = hero
                featuredIndex = 0
                featured = hero.firstOrNull()
            } catch (e: Exception) {
                status = "加载失败：${e.message ?: "网络连接异常"}，请重试或检查网络设置"
            }
        }
    }

    fun loadShelf(typeId: Int?, q: String = "", nextPage: Boolean = false) {
        activeType = typeId
        if (nextPage) {
            if (pageCount > 0 && pageNumber >= pageCount) { status = "已加载全部"; return }
            pageNumber += 1
        } else {
            pageNumber = 1
        }
        val targetPage = pageNumber
        status = "正在加载…"
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { if (q.isNotBlank()) data.search(q, targetPage) else data.list(typeId, targetPage, q) }
                if (result.categories.isNotEmpty()) categories = result.categories
                pageCount = result.pageCount
                shows = if (nextPage) shows + result.shows else result.shows
                status = when {
                    shows.isEmpty() && q.isNotBlank() -> "未找到相关影视"
                    shows.isEmpty() -> "暂无内容"
                    else -> ""
                }
            } catch (e: Exception) {
                status = "加载失败：${e.message ?: "网络连接异常"}，请重试或检查网络设置"
            }
        }
    }

    fun openLibrary() {
        page = "片库"
        activeType = null
        shows = emptyList()
        status = "正在加载…"
        shelfFocusPending = true
        loadShelf(null, "")
    }

    fun runSearch(nextPage: Boolean = false, autoFocusResult: Boolean = true) {
        if (nextPage) {
            if (pageCount > 0 && pageNumber >= pageCount) { status = "已加载全部"; return }
            pageNumber += 1
        } else {
            pageNumber = 1
            searchFocusPending = false
            searchPendingFocusIndex = null
            searchFocusInResults = false
            searchFocusedColumn = -1
        }
        val targetPage = pageNumber
        val q = query.trim()
        val typeId = searchCategory
        val requestId = ++searchRequestSeq
        status = "正在加载…"
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { data.search(q, targetPage, typeId) }
                if (requestId != searchRequestSeq || page != "搜索") return@launch
                if (result.categories.isNotEmpty()) categories = result.categories
                pageCount = result.pageCount
                val previousSize = shows.size
                val appended = nextPage && result.shows.isNotEmpty()
                shows = if (nextPage) shows + result.shows else result.shows
                status = if (shows.isEmpty()) "未找到相关影视" else ""
                if (!nextPage) {
                    if (autoFocusResult && shows.isNotEmpty()) searchFocusPending = true
                    if (shows.isEmpty()) searchFocusInResults = false
                } else if (appended) {
                    searchPendingFocusIndex = previousSize
                }
            } catch (e: Exception) {
                if (requestId != searchRequestSeq || page != "搜索") return@launch
                status = "加载失败：${e.message ?: "网络连接异常"}，请重试或检查网络设置"
            }
        }
    }

    fun openShowInternal(show: TvShow) {
        detailReturnPage = if (page == "首页" || page == "片库" || page == "搜索") page else "首页"
        selected = show
        detail = null
        page = "详情"
        selectedLine = ""
        currentEpisodeIdx = -1
        currentEpisodeLabel = ""
        currentLine = ""
        currentLineKey = ""
        currentEpisodeState = null
        episodeLinesCache.clear()
        lineDialogLines = emptyList()
        lineDialogLoading = false
        lineDialogEpisodeIdx = -1
        tempSoftwareFor = null
        status = ""
        scope.launch {
            try {
                val loaded = withContext(Dispatchers.IO) { data.detail(show.id) }
                detail = loaded
                selected = loaded.show
                selectedLine = loaded.lines.firstOrNull()?.name.orEmpty()
                status = if (loaded.lines.isEmpty()) "暂无可播放线路" else ""
                val defaultLine = loaded.lines.firstOrNull { it.name == "默认" } ?: loaded.lines.firstOrNull()
                val historyIdx = data.history().firstOrNull { it.showId == show.id }?.episodeIndex
                val currentEp = defaultLine?.episodes?.firstOrNull { it.index == historyIdx } ?: defaultLine?.episodes?.firstOrNull()
                if (currentEp != null) prefetchUrl(currentEp.url)
            } catch (e: Exception) {
                status = "加载失败：${e.message ?: "网络连接异常"}"
            }
        }
    }

    fun openShow(show: TvShow) {
        focusRestoreKey = null
        openShowInternal(show)
    }

    fun openShowWithFocus(show: TvShow, focusKey: String) {
        focusRestoreKey = focusKey
        openShowInternal(show)
    }

    lateinit var startEpisodeImpl: (TvEpisode, String, Long?, Boolean) -> Unit
    fun startEpisode(episode: TvEpisode, lineName: String, resumeAtMs: Long? = null, autoFailover: Boolean = false) {
        startEpisodeImpl(episode, lineName, resumeAtMs, autoFailover)
    }

    fun currentEpisodeObject(): TvEpisode? =
        currentEpisodeState?.takeIf { it.index == currentEpisodeIdx }
            ?: detail?.lines?.firstOrNull { it.name == currentLine }?.episodes?.firstOrNull { it.index == currentEpisodeIdx }

    fun detailEpisodeLabel(idx: Int): String =
        detail?.lines.orEmpty().flatMap { it.episodes }.firstOrNull { it.index == idx }?.label ?: "第${idx + 1}集"

    fun linesForEpisode(epIdx: Int): List<TvLine> {
        episodeLinesCache[epIdx]?.takeIf { it.isNotEmpty() }?.let { return it }
        return detail?.lines.orEmpty().filter { line -> line.episodes.any { it.index == epIdx } }
    }

    fun convertRemoteLines(options: List<TvLineOption>, epIdx: Int): List<TvLine> {
        val label = detailEpisodeLabel(epIdx)
        return options.map { opt -> TvLine(opt.label, listOf(TvEpisode(epIdx, label, opt.playUrl)), lineKey = opt.lineKey, originDefault = opt.originDefault) }
    }

    fun cacheRemoteLines(options: List<TvLineOption>, epIdx: Int): List<TvLine> {
        if (options.isEmpty()) return emptyList()
        val converted = convertRemoteLines(options, epIdx)
        episodeLinesCache[epIdx] = converted
        return converted
    }

    fun episodeLinesKey(showId: String, epIdx: Int): String = "$showId#$epIdx"

    fun prefetchEpisodeLines(epIdx: Int) {
        val show = selected ?: return
        val key = episodeLinesKey(show.id, epIdx)
        if (!episodeLinesCache[epIdx].isNullOrEmpty()) return
        if (episodeLinesJobs[key]?.isActive == true) return
        var job: Job? = null
        job = scope.launch {
            try {
                val options = withContext(Dispatchers.IO) { data.lines(show.id, epIdx) }
                if (selected?.id == show.id) cacheRemoteLines(options, epIdx)
            } catch (_: Exception) { } finally {
                if (episodeLinesJobs[key] === job) episodeLinesJobs.remove(key)
            }
        }
        episodeLinesJobs[key] = job
    }

    fun adjacentEpisode(offset: Int): Pair<TvEpisode, String>? {
        val line = detail?.lines.orEmpty().firstOrNull { it.name == currentLine } ?: detail?.lines.orEmpty().firstOrNull() ?: return null
        val pos = line.episodes.indexOfFirst { it.index == currentEpisodeIdx }
        if (pos < 0) return null
        val ep = line.episodes.getOrNull(pos + offset) ?: return null
        return ep to line.name
    }

    fun switchDecodeMode(next: Boolean) {
        if (softwareDecoding == next) return
        softwareDecoding = next
        // 只有用户在播放菜单里手动选择解码方式才写入全局偏好。
        data.saveSoftwareDecoding(next)
        tempSoftwareFor = null
        val ep = currentEpisodeObject()
        if (ep != null && (player != null || status.isNotBlank())) {
            val resume = player?.currentPosition ?: 0L
            failedPlaybackLines = emptySet()
            startEpisode(ep, currentLine, resume, autoFailover = false)
        }
    }

    fun failoverFrom(
        show: TvShow, episode: TvEpisode, lineName: String, resumeMs: Long,
        failedPlayer: TvPlayer?, noFallbackStatus: String, showToast: Boolean = false
    ) {
        failedPlaybackLines = failedPlaybackLines + lineName
        failedPlayer?.release()
        if (player === failedPlayer) player = null
        playing = false
        controlsVisible = true
        val attemptAtFailure = currentAttempt
        val pendingLines = episodeLinesJobs[episodeLinesKey(show.id, episode.index)]
        val awaitRemoteLines = pendingLines != null && pendingLines.isActive && episodeLinesCache[episode.index].isNullOrEmpty()
        fun switchToFallback() {
            val candidates = linesForEpisode(episode.index).filter {
                it.name !in failedPlaybackLines && it.episodes.any { ep -> ep.index == episode.index }
            }
            // 自动换线时把 4K 线路排到最后尝试（保持其余线路原有顺序）。
            val fallback = (candidates.filter { !isFourKLine(it.name) } + candidates.filter { isFourKLine(it.name) }).firstOrNull()
            if (fallback != null) {
                // 换线后恢复用户选择的解码方式；临时软解不得跟随到新线路。
                tempSoftwareFor = null
                playbackNotice = "正在换线路…"
                startEpisode(fallback.episodes.first { it.index == episode.index }, fallback.name, resumeMs, autoFailover = true)
                playbackNotice = "正在换线路…"
                if (showToast && status.isBlank()) {
                    val toast = "线路播放失败，已自动切换到：${fallback.name}"
                    if (Looper.myLooper() == Looper.getMainLooper()) {
                        Toast.makeText(context, toast, Toast.LENGTH_SHORT).show()
                    } else {
                        Handler(Looper.getMainLooper()).post { Toast.makeText(context, toast, Toast.LENGTH_SHORT).show() }
                    }
                }
            } else {
                playbackNotice = ""
                status = noFallbackStatus
            }
        }
        if (awaitRemoteLines) {
            // 完整线路还在预取：等它返回（有界）后再选下一条，避免抢先用详情里的残缺线路。
            playbackNotice = "正在换线路…"
            scope.launch {
                withTimeoutOrNull(6_000L) { pendingLines.join() }
                if (currentAttempt !== attemptAtFailure || player != null || page != "播放" || selected?.id != show.id || currentEpisodeIdx != episode.index) return@launch
                switchToFallback()
            }
        } else {
            switchToFallback()
        }
    }

    startEpisodeImpl = startEpisode@ { episode, lineName, resumeAtMs, autoFailover ->
        val show = selected
        if (show != null && lineName.isNotBlank()) {
            if (!autoFailover) {
                failedPlaybackLines = emptySet()
                playbackNotice = ""
                tempSoftwareFor = null
            }
            val tempKey = "$lineName|${episode.index}"
            val attemptIsTemp = tempSoftwareFor == tempKey
            val attemptSoftware = softwareDecoding || attemptIsTemp
            val attemptReason = if (attemptIsTemp) "fallback" else "user"
            val attempt = PlaybackAttempt(lineName, attemptSoftware, attemptReason)
            currentAttempt = attempt
            reportProgress()
            player?.release()
            player = null
            playing = true
            page = "播放"
            controlsVisible = true
            fullScreen = true
            positionMs = resumeAtMs ?: 0L
            durationMs = 0L
            firstFrameRendered = false
            currentLine = lineName
            currentLineKey = linesForEpisode(episode.index).firstOrNull { it.name == lineName }?.lineKey ?: lineName
            currentEpisodeIdx = episode.index
            currentEpisodeLabel = episode.label
            currentEpisodeState = episode
            status = ""
            prefetchEpisodeLines(episode.index)
            val url = try {
                TvMaccmsParser.validatePlayUrl(episode.url)
            } catch (e: Exception) {
                attempt.log("error")
                failoverFrom(show, episode, lineName, resumeAtMs ?: 0L, null, "无法播放：${e.message ?: "片源校验失败"}")
                return@startEpisode
            }
            try {
                val p = newTvPlayer(context, attemptSoftware)
                p.prepare(url, TvMaccmsParser.isHls(url))
                p.setSpeed(speed)
                val savedMs = (resumeAtMs?.takeIf { it > 0L }
                    ?: data.progressFor(show.id, lineName, episode.index))
                    .coerceIn(0L, TvProgress.MAX_POSITION_SECONDS * 1000L)
                if (savedMs > 0L) p.seekTo(savedMs)
                p.setPlayWhenReady(true)
                player = p
                p.addListener(object : androidx.media3.common.Player.Listener {
                    override fun onRenderedFirstFrame() {
                        if (player === p) {
                            firstFrameRendered = true
                            playbackNotice = ""
                            attempt.log("firstFrame")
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
                        if (isPlaying) {
                            progressSnapshot()?.let { data.saveProgress(it) }
                        }
                    }

                    override fun onPlaybackStateChanged(state: Int) {
                        positionMs = p.currentPosition.coerceAtLeast(0L)
                        durationMs = p.duration.coerceAtLeast(0L)
                        if (state == androidx.media3.common.Player.STATE_ENDED) {
                            if (player === p) player = null
                            p.release()
                            data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, lineName, episode.index, episode.label,
                                p.currentPosition.coerceAtLeast(0L), p.duration.coerceAtLeast(0L), System.currentTimeMillis()))
                            data.clearProgress(show.id, lineName, episode.index)
                            val next = adjacentEpisode(1)
                            if (next != null) startEpisode(next.first, next.second) else status = "已播放完最后一集"
                        }
                    }

                    override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                        if (player !== p) return
                        attempt.log("error")
                        val resume = p.currentPosition.coerceAtLeast(0L)
                        data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, lineName, episode.index, episode.label, resume, p.duration.coerceAtLeast(0L), System.currentTimeMillis()))
                        failoverFrom(show, episode, lineName, resume, p, "所有线路播放失败，请稍后重试或手动选择线路", showToast = true)
                    }
                })
            } catch (e: Exception) {
                attempt.log("error")
                player = null
                playing = false
                status = "无法播放：${e.message ?: "片源校验失败"}"
            }
        }
    }

    fun episodeAt(offset: Int): TvEpisode? {
        val line = detail?.lines.orEmpty().firstOrNull { it.name == currentLine } ?: detail?.lines.orEmpty().firstOrNull() ?: return null
        val pos = line.episodes.indexOfFirst { it.index == currentEpisodeIdx }
        if (pos < 0) return null
        return line.episodes.getOrNull((pos + offset).coerceIn(0, line.episodes.lastIndex))
    }

    fun closePlaybackMenu(returnFocus: Boolean = true) {
        showPlaybackMenu = false
        playbackMenuReturnPending = returnFocus
    }

    fun openLineDialog() {
        val show = selected ?: return
        val epIdx = if (currentEpisodeIdx >= 0) currentEpisodeIdx else data.history().firstOrNull { it.showId == show.id }?.episodeIndex ?: 0
        val fallback = detail?.lines.orEmpty().filter { it.episodes.any { ep -> ep.index == epIdx } }.ifEmpty { detail?.lines.orEmpty() }
        val initial = episodeLinesCache[epIdx]?.takeIf { it.isNotEmpty() } ?: fallback
        lineDialogEpisodeIdx = epIdx
        lineDialogLines = initial
        lineOptions = initial.map { it.name }
        lineDialogLoading = true
        lineDialogOpen = true
        scope.launch {
            try {
                val options = withContext(Dispatchers.IO) { data.lines(show.id, epIdx) }
                val converted = if (options.isNotEmpty()) cacheRemoteLines(options, epIdx) else emptyList()
                if (lineDialogOpen && lineDialogEpisodeIdx == epIdx) {
                    if (converted.isNotEmpty()) {
                        lineDialogLines = converted
                        lineOptions = converted.map { it.name }
                    }
                    lineDialogLoading = false
                }
            } catch (_: Exception) {
                if (lineDialogOpen && lineDialogEpisodeIdx == epIdx) lineDialogLoading = false
            }
        }
    }

    fun chooseLine(name: String) {
        lineDialogOpen = false
        lineDialogLoading = false
        val line = lineDialogLines.firstOrNull { it.name == name }
            ?: detail?.lines?.firstOrNull { it.name == name } ?: return
        selectedLine = line.name
        val idx = currentEpisodeIdx.takeIf { it >= 0 } ?: lineDialogEpisodeIdx
        val episode = line.episodes.firstOrNull { it.index == idx } ?: line.episodes.firstOrNull()
        if (episode == null) { status = "该线路暂无剧集"; return }
        val resume = player?.currentPosition?.takeIf { it > 0L }
        startEpisode(episode, line.name, resume)
    }

    fun enterSearchResultsFrom(control: String) {
        if (page != "搜索" || shows.isEmpty()) return
        searchEnterY = searchControlY[control] ?: 0f
        searchEnterSeq += 1
    }

    LaunchedEffect(Unit) { loadHome() }
    LaunchedEffect(page, featuredShows, carouselPaused) {
        if (page != "首页" || carouselPaused || featuredShows.size <= 1) return@LaunchedEffect
        while (true) {
            delay(6_000L)
            if (page == "首页" && featuredShows.isNotEmpty()) {
                val next = (featuredIndex + 1) % featuredShows.size
                featuredIndex = next
                featured = featuredShows[next]
            }
        }
    }
    LaunchedEffect(player, startupTimeoutMs, firstFrameTimeoutMs, inForeground) {
        val active = player ?: return@LaunchedEffect
        if (!inForeground) return@LaunchedEffect
        if (active.playbackState == androidx.media3.common.Player.STATE_READY && firstFrameRendered) {
            playbackNotice = ""
            return@LaunchedEffect
        }
        // 4K 线路首帧放宽到 12 秒，启动兜底必须晚于它，避免抢先换线。
        val startupDelay = if (isFourKLine(currentLine))
            maxOf(startupTimeoutMs, firstFrameTimeoutForLine(currentLine, firstFrameTimeoutMs) + 1_000L)
        else startupTimeoutMs
        delay(startupDelay)
        if (!inForeground || player !== active) return@LaunchedEffect
        if (active.playbackState == androidx.media3.common.Player.STATE_READY && firstFrameRendered) return@LaunchedEffect
        val show = selected ?: return@LaunchedEffect
        val episode = currentEpisodeObject() ?: return@LaunchedEffect
        val resume = active.currentPosition.coerceAtLeast(0L)
        data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, currentLine, episode.index, episode.label, resume, active.duration.coerceAtLeast(0L), System.currentTimeMillis()))
        player = null
        playing = false
        controlsVisible = true
        failoverFrom(show, episode, currentLine, resume, active, "所有线路播放失败，请稍后重试或手动选择线路")
    }
    LaunchedEffect(player, softwareDecoding, tempSoftwareFor, firstFrameTimeoutMs, inForeground) {
        val active = player ?: return@LaunchedEffect
        if (!inForeground) return@LaunchedEffect
        val line = currentLine
        val tempKey = "$line|$currentEpisodeIdx"
        val attemptIsTemp = tempSoftwareFor == tempKey
        val attemptSoftware = softwareDecoding || attemptIsTemp
        val timeoutMs = firstFrameTimeoutForLine(line, firstFrameTimeoutMs)
        val attempt = currentAttempt
        delay(timeoutMs)
        if (!inForeground || player !== active || firstFrameRendered) return@LaunchedEffect
        val ep = currentEpisodeObject() ?: return@LaunchedEffect
        val resume = active.currentPosition.coerceAtLeast(0L)
        attempt?.log("timeout")
        if (!attemptSoftware) {
            // 同线路临时试一次软解：不写全局设置，只对本集本线路生效。
            tempSoftwareFor = tempKey
            playbackNotice = "本集临时使用软件解码"
            startEpisode(ep, line, resume, autoFailover = true)
        } else {
            val show = selected ?: return@LaunchedEffect
            player = null
            playing = false
            controlsVisible = true
            failoverFrom(show, ep, line, resume, active, "所有线路播放失败，请稍后重试或手动选择线路")
        }
    }
    LaunchedEffect(playbackNotice) {
        if (playbackNotice.isNotBlank()) {
            delay(3_000L)
            if (playbackNotice.isNotBlank()) playbackNotice = ""
        }
    }
    LaunchedEffect(page, featured?.id, featuredShows.size, homeStartFocusPending) {
        if (page == "首页" && homeStartFocusPending && featured != null) {
            if (homeWatchFocus.requestFocusWithRetry()) {
                homeStartFocusPending = false
                homeConfirmAfterBack = false
            }
        }
    }
    LaunchedEffect(page, libraryFocusBackPending) {
        if (page == "首页" && libraryFocusBackPending) {
            delay(60)
            if (libraryFocus.requestFocusWithRetry()) libraryFocusBackPending = false
        }
    }
    LaunchedEffect(page, controlsVisible, player, status) {
        if (page != "播放") return@LaunchedEffect
        when {
            player == null && status.isNotBlank() -> {
                delay(60)
                retryFocus.requestFocusWithRetry()
            }
            controlsVisible -> playPauseFocus.requestFocusWithRetry()
            player != null -> playerScreenFocus.requestFocusWithRetry()
        }
    }
    LaunchedEffect(page, detail?.show?.id) {
        if (page == "详情" && detail != null) {
            delay(40)
            detailStartFocus.requestFocusWithRetry()
        }
    }
    LaunchedEffect(showPlaybackMenu) {
        if (showPlaybackMenu) {
            delay(60)
            playbackMenuFocusForDialog.requestFocusWithRetry()
        } else if (playbackMenuReturnPending) {
            delay(80)
            if (page == "播放" && controlsVisible) playbackMenuFocus.requestFocusWithRetry()
            playbackMenuReturnPending = false
        }
    }
    LaunchedEffect(lineDialogOpen, lineDialogLoading, lineDialogLines) {
        if (!lineDialogOpen || lineDialogLoading || lineDialogLines.isEmpty()) return@LaunchedEffect
        val defaultActive = currentLine == "默认" || currentLineKey == "默认"
        val defaultKey = lineDialogLines.firstOrNull { it.originDefault }?.lineKey
        val target = lineDialogLines.firstOrNull {
            it.name == currentLine || (currentLineKey.isNotBlank() && it.lineKey == currentLineKey)
        }?.name ?: (if (defaultActive && defaultKey != null) lineDialogLines.firstOrNull { it.lineKey == defaultKey }?.name else null)
            ?: lineDialogLines.firstOrNull { it.name == selectedLine }?.name ?: lineDialogLines.first().name
        delay(60)
        lineRequesterFor(target).requestFocusWithRetry()
    }
    LaunchedEffect(playing, player, controlsVisible, controlInteractionTick, showPlaybackMenu, lineDialogOpen, settingsOpen) {
        if (!playing || player == null || !controlsVisible || controlsAutoHideMs <= 0L) return@LaunchedEffect
        if (showPlaybackMenu || lineDialogOpen || settingsOpen) return@LaunchedEffect
        delay(controlsAutoHideMs)
        if (player?.isPlaying == true && controlsVisible && !showPlaybackMenu && !lineDialogOpen && !settingsOpen) {
            controlsVisible = false
            fullScreen = true
        }
    }
    LaunchedEffect(playing, player) {
        val active = player
        if (!playing || active == null) return@LaunchedEffect
        while (true) {
            delay(syncIntervalMs)
            positionMs = active.currentPosition.coerceAtLeast(0L)
            durationMs = active.duration.coerceAtLeast(0L)
            progressSnapshot()?.let { data.saveProgress(it) }
            val dur = active.duration
            if (dur > 0L && active.currentPosition >= dur * 0.8) {
                val eps = detail?.lines?.firstOrNull { it.name == currentLine }?.episodes.orEmpty()
                val at = eps.indexOfFirst { it.index == currentEpisodeIdx }
                val next = if (at >= 0) eps.getOrNull(at + 1) else null
                if (next != null) prefetchUrl(next.url, "next:${next.index}:${currentLine}")
            }
        }
    }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE -> reportProgress()
                Lifecycle.Event.ON_STOP -> {
                    inForeground = false
                    reportProgress()
                    val p = player
                    if (p != null && p.isPlaying) resumeOnStart = true
                    p?.pause()
                }
                Lifecycle.Event.ON_START -> {
                    inForeground = true
                    if (resumeOnStart) {
                        player?.play()
                        resumeOnStart = false
                    }
                }
                Lifecycle.Event.ON_RESUME -> inForeground = true
                else -> { }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    DisposableEffect(Unit) { onDispose { reportProgress(); player?.release() } }

    fun navigateBack() {
        when {
            settingsOpen -> { settingsOpen = false; settingsError = "" }
            lineDialogOpen -> lineDialogOpen = false
            showPlaybackMenu -> closePlaybackMenu()
            page == "播放" -> {
                if (controlsVisible) controlsVisible = false else exitPlayback()
            }
            page == "详情" -> {
                val restorePage = detailReturnPage
                val restoreKey = focusRestoreKey
                page = restorePage
                status = ""
                if (restoreKey != null) {
                    scope.launch {
                        var revealed = false
                        repeat(120) {
                            if (page != restorePage) return@launch
                            if (!revealed) {
                                revealed = try { focusRevealRegistry.reveal(restoreKey) } catch (_: Exception) { false }
                            }
                            if (revealed) {
                                val req = cardFocusRequesters[restoreKey]
                                if (req != null && req.requestFocusWithRetry()) return@launch
                            }
                            delay(25)
                        }
                    }
                }
            }
            page == "搜索" -> {
                if (searchFocusInResults) {
                    searchFocusInResults = false
                    searchFocusedColumn = -1
                    try { searchKeyboardFocus.requestFocus() } catch (_: Exception) { }
                } else {
                    searchInputFocused = false
                    searchFocusInResults = false
                    searchFocusedColumn = -1
                    page = "首页"
                    status = ""
                    homeStartFocusPending = true
                    homeConfirmAfterBack = true
                }
            }
            page == "片库" -> {
                page = "首页"
                status = ""
                libraryFocusBackPending = true
            }
            page == "首页" -> {
                val activity = context as? android.app.Activity
                val now = System.currentTimeMillis()
                if (now - lastHomeBackAt <= 2_000L) activity?.finish()
                else {
                    lastHomeBackAt = now
                    Toast.makeText(context, "再按一次退出", Toast.LENGTH_SHORT).show()
                }
            }
            else -> { page = "首页"; status = "" }
        }
    }
    BackHandler(enabled = !settingsOpen && !lineDialogOpen && !showPlaybackMenu) { navigateBack() }

    Row(Modifier.fillMaxSize().background(Night)) {
        if (page != "播放" || !fullScreen) Column(Modifier.width(if (expanded) 206.dp else 82.dp).fillMaxHeight().background(Color(0xFF0D131E)).animateContentSize().onFocusChanged { expanded = it.hasFocus }.padding(10.dp)) {
            Text("阿噗影视", color = GreenAccent, fontSize = 22.sp, fontWeight = FontWeight.Black, modifier = Modifier.padding(10.dp))
            LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("nav")) {
                items(listOf("搜索", "首页", "电视剧", "电影", "动漫", "综艺", "设置")) { label ->
                    val navModifier = Modifier.fillMaxWidth().padding(vertical = 3.dp)
                        .then(if (label == "首页") Modifier.focusRequester(navHomeFocus) else Modifier)
                        .testTag("nav-$label")
                    FocusButton(if (expanded) label else when (label) { "电视剧" -> "剧集"; "电影" -> "电影"; "设置" -> "设置"; else -> label.take(2) }, navModifier, selected = page == label) {
                        when (label) {
                            "搜索" -> {
                                page = label
                                query = ""
                                shows = emptyList()
                                status = ""
                                searchCategory = null
                                searchFocusPending = false
                                searchPendingFocusIndex = null
                                searchFocusInResults = false
                                searchFocusedColumn = -1
                                searchInputFocused = false
                                runSearch(autoFocusResult = false)
                            }
                            "首页" -> loadHome()
                            "电视剧", "电影", "动漫", "综艺" -> {
                                page = "片库"
                                loadShelf(CATEGORY_LABELS.first { it.first == label }.second)
                            }
                            else -> { page = label; addressField = data.address(); keyField = data.apiKeyField(); settingsError = ""; settingsOpen = true }
                        }
                    }
                }
            }
        }

        Box(Modifier.fillMaxSize().then(if (page == "播放" && fullScreen) Modifier else Modifier.padding(horizontal = 24.dp, vertical = 18.dp))
            .onPreviewKeyEvent { event ->
                val key = event.nativeKeyEvent.keyCode
                if (event.nativeKeyEvent.action != KeyEvent.ACTION_DOWN) false
                else {
                    if (page == "播放" && controlsVisible) controlInteractionTick += 1
                    if (key == KeyEvent.KEYCODE_ESCAPE || key == KeyEvent.KEYCODE_BACK) { navigateBack(); true }
                    else if (page == "首页" && homeConfirmAfterBack && key in setOf(
                            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER
                        )) {
                        homeConfirmAfterBack = false
                        val show = featured ?: featuredShows.firstOrNull()
                        if (show != null) { openShowWithFocus(show, "home-hero-watch"); true } else false
                    }
                    else if (page == "搜索" && searchInputFocused && (key == KeyEvent.KEYCODE_DPAD_UP || key == KeyEvent.KEYCODE_DPAD_DOWN)) {
                        try { searchKeyboardFocus.requestFocus() } catch (_: Exception) { }
                        true
                    }
                    else if (page == "搜索" && searchInputFocused && key == KeyEvent.KEYCODE_DPAD_RIGHT) {
                        enterSearchResultsFrom("input")
                        true
                    }
                    else if (page == "搜索" && searchFocusInResults && searchFocusedColumn == 0 && key == KeyEvent.KEYCODE_DPAD_LEFT) {
                        searchFocusInResults = false
                        searchFocusedColumn = -1
                        try { searchKeyboardFocus.requestFocus() } catch (_: Exception) { }
                        true
                    }
                    else if (page == "播放" && !controlsVisible && key in setOf(
                            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN,
                            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER
                        )) { controlsVisible = true; fullScreen = true; true }
                    else when (tvKeyAction(key, playing, expanded, controlsVisible, progressFocused, onPlaybackScreen = page == "播放")) {
                        TvKeyAction.OPEN_PLAYBACK_MENU -> { showPlaybackMenu = true; playbackMenuReturnPending = false; true }
                        TvKeyAction.SEEK_BACK -> { player?.seekBack(); positionMs = player?.currentPosition ?: positionMs; true }
                        TvKeyAction.SEEK_FORWARD -> { player?.seekForward(); positionMs = player?.currentPosition ?: positionMs; true }
                        TvKeyAction.TOGGLE_PLAY_PAUSE -> {
                            player?.let { if (it.isPlaying) { it.pause(); reportProgress() } else it.play() }
                            controlsVisible = true
                            true
                        }
                        TvKeyAction.NONE -> false
                    }
                }
            }) {
            when {
                page == "播放" -> {
                    var dragTotal by remember { mutableFloatStateOf(0f) }
                    Box(Modifier.fillMaxSize().background(Color.Black).testTag("player-screen").focusRequester(playerScreenFocus).focusable().pointerInput(player) {
                        detectHorizontalDragGestures(
                            onDragStart = { dragTotal = 0f },
                            onHorizontalDrag = { change, amount -> change.consume(); dragTotal += amount },
                            onDragEnd = {
                                if (dragTotal > 60f) { player?.seekForward(); controlsVisible = true }
                                else if (dragTotal < -60f) { player?.seekBack(); controlsVisible = true }
                                positionMs = player?.currentPosition ?: positionMs
                                dragTotal = 0f
                            })
                    }) {
                    Box(Modifier.fillMaxSize().testTag("player-controls-toggle").clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) { controlsVisible = !controlsVisible }) {
                        if (player != null) key(player) {
                            AndroidView(factory = { p -> player?.createView(p) ?: android.view.View(p) }, modifier = Modifier.fillMaxSize())
                        }
                        else if (status.isBlank()) CircularProgressIndicator(color = Gold, modifier = Modifier.align(Alignment.Center))
                        if (status.isNotBlank()) Column(Modifier.align(Alignment.Center).background(Panel, RoundedCornerShape(8.dp)).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(status, color = Ink, fontSize = 18.sp, modifier = Modifier.testTag("playback-error"))
                            if (player == null) FocusButton("重试本集", Modifier.focusRequester(retryFocus), false) {
                                val ep = currentEpisodeObject()
                                if (ep != null) startEpisode(ep, currentLine) else status = "请重新选择剧集"
                            }
                        }
                        if (player != null && status.isBlank() && firstFrameRendered) Text("播放中", color = GreenAccent, fontSize = 14.sp, modifier = Modifier.align(Alignment.TopEnd).padding(18.dp).background(Color(0xAA000000), RoundedCornerShape(6.dp)).padding(8.dp))
                        else if (player != null && status.isBlank() && !firstFrameRendered) Text("正在加载画面…", color = Muted, fontSize = 14.sp, modifier = Modifier.align(Alignment.TopEnd).padding(18.dp).background(Color(0xAA000000), RoundedCornerShape(6.dp)).padding(8.dp))
                        if (playbackNotice.isNotBlank()) Text(playbackNotice, color = Ink, fontSize = 16.sp, modifier = Modifier.align(Alignment.TopCenter).padding(top = 18.dp).background(Color(0xCC000000), RoundedCornerShape(8.dp)).padding(horizontal = 14.dp, vertical = 8.dp).testTag("playback-notice"))
                    }
                    if (controlsVisible) Column(Modifier.fillMaxSize().background(Color(0xAA090D14)).padding(horizontal = 28.dp, vertical = 18.dp).testTag("player-controls"), verticalArrangement = Arrangement.SpaceBetween) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            FocusButton("返回详情", Modifier, false) { exitPlayback() }
                            Text("${selected?.title ?: "播放"} · $currentEpisodeLabel", color = Ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FocusButton("播放菜单", Modifier.focusRequester(playbackMenuFocus).testTag("playback-menu-button"), false) { showPlaybackMenu = true; playbackMenuReturnPending = false }
                                FocusButton(if (fullScreen) "退出全屏" else "全屏", Modifier.testTag("player-fullscreen-toggle"), false) { fullScreen = !fullScreen }
                            }
                        }
                        Column(Modifier.fillMaxWidth().background(Panel.copy(alpha = .96f), RoundedCornerShape(12.dp)).padding(12.dp)) {
                            Slider(value = if (durationMs > 0L) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f,
                                onValueChange = { f -> if (durationMs > 0L) { positionMs = (durationMs * f).toLong(); player?.seekTo(positionMs); reportProgress() } },
                                enabled = durationMs > 0L, modifier = Modifier.fillMaxWidth().testTag("player-progress").onFocusChanged { progressFocused = it.isFocused },
                                colors = SliderDefaults.colors(thumbColor = GreenAccent, activeTrackColor = GreenAccent, inactiveTrackColor = Muted))
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                                Text("${formatTime(positionMs)} / ${formatTime(durationMs)}", color = Ink, fontSize = 15.sp, modifier = Modifier.testTag("player-clock"))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                                    FocusButton(if (player?.isPlaying == true) "暂停" else "播放", Modifier.focusRequester(playPauseFocus), false) { player?.let { if (it.isPlaying) { it.pause(); reportProgress() } else it.play() } }
                                    FocusButton("上一集", Modifier, false) { episodeAt(-1)?.let { startEpisode(it, currentLine) } }
                                    FocusButton("下一集", Modifier, false) { episodeAt(1)?.let { startEpisode(it, currentLine) } }
                                    FocusButton("线路", Modifier, false) { openLineDialog() }
                                    FocusButton("倍速 ${formatSpeed(speed)}", Modifier, false) {
                                        val idx = SPEED_OPTIONS.indexOf(speed); val next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.size]
                                        speed = next; data.saveSpeed(next); player?.setSpeed(next)
                                    }
                                }
                            }
                        }
                    }
                    }
                }
                page == "详情" -> {
                    val s = selected
                    if (s != null) {
                        val wideImage = s.backdrop
                        val poster = s.poster.ifBlank { s.raw.optString("vod_pic") }
                        val heroImage = wideImage.ifBlank { poster }
                        if (heroImage.isNotBlank()) AsyncImage(model = tvPosterRequest(context, heroImage), contentDescription = null, contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize().padding(start = 4.dp).background(Night).blur(if (wideImage.isBlank()) 22.dp else 0.dp))
                        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(Night, Night.copy(alpha = .82f), Color.Transparent))))
                        if (wideImage.isBlank() && poster.isNotBlank()) {
                            AsyncImage(model = tvPosterRequest(context, poster), contentDescription = null, contentScale = ContentScale.Fit,
                                modifier = Modifier.align(Alignment.CenterEnd).padding(end = 48.dp).width(180.dp).height(260.dp)
                                    .clip(RoundedCornerShape(12.dp)).border(BorderStroke(1.dp, Color(0x66FFFFFF)), RoundedCornerShape(12.dp)))
                        }
                        Column(Modifier.fillMaxSize().padding(28.dp).verticalScroll(rememberScrollState())) {
                            Text(s.title, color = Ink, fontSize = 38.sp, fontWeight = FontWeight.Bold)
                            Text(listOf(s.year, s.category, s.remarks).filter { it.isNotBlank() }.joinToString(" · "), color = GreenAccent, fontSize = 18.sp, modifier = Modifier.padding(top = 8.dp))
                            Text(s.synopsis.ifBlank { "暂无剧情简介" }, color = Ink, fontSize = 17.sp, lineHeight = 26.sp, modifier = Modifier.widthIn(max = 660.dp).padding(top = 12.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.padding(top = 16.dp)) {
                                FocusButton("开始播放", Modifier.focusRequester(detailStartFocus), false) {
                                    val line = detail?.lines?.firstOrNull { it.name == selectedLine } ?: detail?.lines?.firstOrNull()
                                    val ep = line?.episodes?.firstOrNull()
                                    if (line != null && ep != null) startEpisode(ep, line.name) else status = "暂无可播放线路"
                                }
                                FocusButton("继续观看", Modifier, false) {
                                    val record = data.history().firstOrNull { it.showId == s.id }
                                    if (record != null) {
                                        val line = detail?.lines?.firstOrNull { it.name == record.line } ?: detail?.lines?.firstOrNull()
                                        val ep = line?.episodes?.firstOrNull { it.index == record.episodeIndex }
                                            ?: line?.episodes?.firstOrNull { it.label == record.episodeLabel }
                                            ?: line?.episodes?.firstOrNull()
                                        if (line != null && ep != null) startEpisode(ep, line.name, record.positionMs)
                                        else status = "暂无可播放线路"
                                    } else {
                                        val line = detail?.lines?.firstOrNull { it.name == selectedLine } ?: detail?.lines?.firstOrNull()
                                        val ep = line?.episodes?.firstOrNull()
                                        if (line != null && ep != null) startEpisode(ep, line.name) else status = "暂无可播放线路"
                                    }
                                }
                                FocusButton("选线路", Modifier, false) { openLineDialog() }
                            }
                            val lines = detail?.lines.orEmpty()
                            if (lines.isNotEmpty()) {
                                Text("播放线路", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 14.dp))
                                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 4.dp).testTag("detail-lines")) {
                                    items(lines) { line ->
                                        FocusButton(line.name, Modifier.widthIn(min = 104.dp), selected = line.name == selectedLine) {
                                            selectedLine = line.name
                                        }
                                    }
                                }
                            }
                            Text("选择剧集", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 14.dp))
                            val eps = lines.firstOrNull { it.name == selectedLine }?.episodes
                                ?: lines.firstOrNull()?.episodes.orEmpty()
                            if (eps.isEmpty()) Text(if (status.isBlank()) "暂无剧集" else status, color = Muted, modifier = Modifier.padding(top = 6.dp))
                            else if (eps.size > 50) eps.chunked(50).forEachIndexed { n, group ->
                                Text("${n * 50 + 1}–${n * 50 + group.size} 集", color = GreenAccent, modifier = Modifier.padding(top = 4.dp))
                                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    items(group) { ep ->
                                        FocusButton(ep.label, Modifier.widthIn(min = 104.dp), false) {
                                            startEpisode(ep, selectedLine)
                                        }
                                    }
                                }
                            } else LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 4.dp)) {
                                items(eps) { ep ->
                                    FocusButton(ep.label, Modifier.widthIn(min = 104.dp), false) {
                                        startEpisode(ep, selectedLine)
                                    }
                                }
                            }
                        }
                    }
                }
                page == "搜索" -> Row(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.width(260.dp).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("搜索影视", color = Ink, fontSize = 26.sp, fontWeight = FontWeight.Bold)
                        OutlinedTextField(
                            value = query,
                            onValueChange = { query = it },
                            placeholder = { Text("输入片名或拼音首字母") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().focusRequester(searchInputFocus)
                                .onGloballyPositioned { coords -> searchControlY["input"] = coords.positionInRoot().y + coords.size.height / 2f }
                                .onFocusChanged { searchInputFocused = it.isFocused }
                                .testTag("search-input")
                        )
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            listOf("QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM").forEach { keys ->
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                                    keys.forEach { key ->
                                        val rowEdge = !keys.startsWith("Z") && key == keys.last()
                                        val controlId = "key-$key"
                                        val keyModifier = Modifier.weight(1f).then(
                                            if (keys.startsWith("Q") && key == 'Q') Modifier.focusRequester(searchKeyboardFocus) else Modifier
                                        ).then(
                                            if (rowEdge) Modifier
                                                .onGloballyPositioned { coords -> searchControlY[controlId] = coords.positionInRoot().y + coords.size.height / 2f }
                                                .onPreviewKeyEvent { e ->
                                                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                                        enterSearchResultsFrom(controlId)
                                                        true
                                                    } else false
                                                }
                                            else Modifier
                                        )
                                        FocusButton(key.toString(), keyModifier, false, compact = true) { query += key.lowercase() }
                                    }
                                    if (keys.startsWith("Z")) {
                                        FocusButton("⌫", Modifier.weight(1.2f), false, compact = true) { query = query.dropLast(1) }
                                        FocusButton("清空", Modifier.weight(1.7f)
                                            .onGloballyPositioned { coords -> searchControlY["clear"] = coords.positionInRoot().y + coords.size.height / 2f }
                                            .onPreviewKeyEvent { e ->
                                                if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                                    enterSearchResultsFrom("clear")
                                                    true
                                                } else false
                                            }, false, compact = true) { query = ""; shows = emptyList(); status = "" }
                                    }
                                }
                            }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                listOf("热门" to null, "电视剧" to 1, "电影" to 2, "动漫" to 3, "综艺" to 4).forEach { (label, typeId) ->
                                    val isSelected = searchCategory == typeId
                                    FocusButton(label, Modifier.weight(1f).testTag("search-cat-$label").semantics { this.selected = isSelected }, isSelected, compact = true) {
                                        searchCategory = typeId
                                        if (typeId == null) query = ""
                                        runSearch()
                                    }
                                }
                            }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                FocusButton("搜索", Modifier.weight(1f).testTag("search-submit")
                                    .onGloballyPositioned { coords -> searchControlY["submit"] = coords.positionInRoot().y + coords.size.height / 2f }
                                    .onPreviewKeyEvent { e ->
                                        if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                            enterSearchResultsFrom("submit")
                                            true
                                        } else false
                                    }, false) { runSearch() }
                            }
                        }
                    }
                    Box(Modifier.weight(1f).fillMaxHeight()) {
                        ShelfGrid(shows, status, { show, key -> openShowWithFocus(show, key) }, { key -> focusRequesterFor(key) }, focusRevealRegistry, "search",
                            loadMore = { runSearch(true) },
                            minCellWidth = 120.dp,
                            focusFirstPending = searchFocusPending,
                            onFirstFocused = { searchFocusPending = false; searchFocusInResults = true; searchFocusedColumn = 0 },
                            focusIndex = searchPendingFocusIndex,
                            onFocusIndexFocused = { searchPendingFocusIndex = null; searchFocusInResults = true },
                            enterFromY = searchEnterY,
                            enterSeq = searchEnterSeq,
                            onEnterHandled = { searchFocusPending = false },
                            onResultFocused = { _, column ->
                                searchFocusInResults = true
                                searchFocusedColumn = column
                            })
                    }
                }
                page == "片库" -> Column(Modifier.fillMaxSize()) {
                    val activeName = categories.firstOrNull { it.id == activeType }?.name ?: "全部"
                    Text("片库 · $activeName", color = Ink, fontSize = 30.sp, fontWeight = FontWeight.Bold)
                    Row {
                        FocusButton("全部", Modifier.padding(4.dp), activeType == null) { loadShelf(null) }
                        categories.forEach { cat ->
                            FocusButton(cat.name, Modifier.padding(4.dp), activeType == cat.id) { loadShelf(cat.id) }
                        }
                    }
                    ShelfGrid(shows, status, { show, key -> openShowWithFocus(show, key) }, { key -> focusRequesterFor(key) }, focusRevealRegistry, "shelf-${activeType ?: "all"}",
                        loadMore = { loadShelf(activeType, "", true) },
                        focusFirstPending = shelfFocusPending,
                        onFirstFocused = { shelfFocusPending = false })
                }
                page == "设置" -> Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("设置", color = Ink, fontSize = 32.sp, fontWeight = FontWeight.Bold)
                    FocusButton("接口地址与密钥", Modifier, true) { addressField = data.address(); keyField = data.apiKeyField(); settingsError = ""; settingsOpen = true }
                    Text("当前接口：${data.address()}", color = Muted)
                    Text("关于阿噗影视 TV", color = Muted)
                    Text("界面改编自 Google JetStreamCompose，Apache-2.0 许可。播放器：Media3 ExoPlayer；图片：Coil。", color = Muted)
                }
                else -> HomeScreen(
                    shows, featured, featuredShows, featuredIndex, continueShows, recentShows,
                    categoryShelves, status, { show, key -> openShowWithFocus(show, key) },
                    { key -> focusRequesterFor(key) }, homeWatchFocus, libraryFocus, navHomeFocus, focusRevealRegistry,
                    ::openLibrary, ::switchFeatured, { carouselPaused = it }
                ) { item ->
                    featured = item
                    val idx = featuredShows.indexOfFirst { it.id == item.id }
                    if (idx >= 0) featuredIndex = idx
                    scope.launch {
                        try {
                            val loaded = withContext(Dispatchers.IO) { data.detail(item.id) }
                            featured = loaded.show
                        } catch (_: Exception) { }
                    }
                }
            }
            if (status.isNotBlank() && !playing && page != "详情" && page != "片库" && page != "搜索") Text(status, color = GreenAccent, modifier = Modifier.align(Alignment.BottomStart).background(Panel).padding(12.dp))
        }
    }

    if (showPlaybackMenu) AlertDialog(onDismissRequest = { closePlaybackMenu() }, title = { Text("播放菜单") },
        text = { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { closePlaybackMenu(false); exitPlayback() }, modifier = Modifier.focusRequester(playbackMenuFocusForDialog).testTag("playback-menu-first")) { Text("选集") }
            TextButton(onClick = {
                closePlaybackMenu(false)
                openLineDialog()
            }) { Text("切换线路") }
            TextButton(onClick = {
                closePlaybackMenu()
                switchDecodeMode(!softwareDecoding)
            }) { Text("解码：${if (softwareDecoding) "软解" else "硬解"}") }
        } }, confirmButton = { TextButton(onClick = { closePlaybackMenu() }) { Text("关闭") } })

    if (lineDialogOpen) TvDarkDialog(onDismiss = { lineDialogOpen = false; lineDialogLoading = false }, title = "选择线路") {
        Column(Modifier.fillMaxWidth()) {
            if (lineDialogLoading) Text("正在获取线路…", color = Muted, fontSize = 14.sp, modifier = Modifier.padding(bottom = 6.dp).testTag("line-loading"))
            if (lineDialogLines.isEmpty() && !lineDialogLoading) Text("暂无可选线路", color = Muted, fontSize = 15.sp)
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 400.dp).testTag("line-options")) {
                items(lineDialogLines) { line ->
                    val option = line.name
                    val defaultActive = currentLine == "默认" || currentLineKey == "默认"
                    val isCurrent = option == currentLine || option == selectedLine ||
                        (currentLineKey.isNotBlank() && line.lineKey == currentLineKey) ||
                        (defaultActive && line.originDefault)
                    TextButton(onClick = { chooseLine(option) },
                        modifier = Modifier.fillMaxWidth().focusRequester(lineRequesterFor(option)).testTag("line-option-$option"),
                        colors = ButtonDefaults.textButtonColors(contentColor = if (isCurrent) GreenAccent else Ink)) {
                        Text(if (isCurrent) "✓  $option（当前）" else option)
                    }
                }
            }
        }
    }

    if (settingsOpen) AlertDialog(onDismissRequest = { settingsOpen = false }, title = { Text("接口设置") },
        text = { Column {
            OutlinedTextField(addressField, { addressField = it }, label = { Text("苹果CMS 接口地址") }, singleLine = true)
            OutlinedTextField(keyField, { keyField = it }, label = { Text("密钥") }, singleLine = true,
                placeholder = { Text(BUILT_IN_KEY_LABEL) },
                visualTransformation = if (keyField == BUILT_IN_KEY_LABEL && data.usingBuiltInKey()) VisualTransformation.None else PasswordVisualTransformation())
            Text("默认地址：${TvMaccmsParser.DEFAULT_ADDRESS}", color = Muted, fontSize = 12.sp)
            if (settingsError.isNotBlank()) Text("保存失败：$settingsError", color = GreenAccent, fontSize = 13.sp)
        } },
        confirmButton = { TextButton(onClick = {
            scope.launch {
                try {
                    val submittedKey = if (data.usingBuiltInKey() && keyField == BUILT_IN_KEY_LABEL) data.apiKey() else keyField
                    val result = withContext(Dispatchers.IO) { data.configure(addressField, submittedKey) }
                    addressField = data.address()
                    keyField = data.apiKeyField()
                    settingsError = ""
                    settingsOpen = false
                    status = "连接成功，共 ${result.total} 部影视"
                    loadHome()
                } catch (e: Exception) {
                    settingsError = e.message ?: "连接失败"
                }
            }
        }) { Text("保存并检查") } }, dismissButton = { TextButton(onClick = { settingsOpen = false; settingsError = "" }) { Text("取消") } })

}

@Composable private fun TvDarkDialog(onDismiss: () -> Unit, title: String, content: @Composable ColumnScope.() -> Unit) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color(0x99000000)), contentAlignment = Alignment.Center) {
            Column(Modifier.width(520.dp).heightIn(max = 480.dp).background(Panel, RoundedCornerShape(12.dp))
                .border(1.dp, Gold, RoundedCornerShape(12.dp)).padding(20.dp).testTag("tv-dark-dialog")) {
                Text(title, color = Ink, fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(bottom = 10.dp))
                content()
            }
        }
    }
}

@Composable private fun HomeScreen(
    shows: List<TvShow>, selected: TvShow?, featuredShows: List<TvShow>, featuredIndex: Int,
    continueShows: List<TvShow>, recentShows: List<TvShow>, shelves: Map<Int, List<TvShow>>, status: String,
    openWithFocus: (TvShow, String) -> Unit, focusRequesterFor: (String) -> FocusRequester,
    watchFocus: FocusRequester, libraryFocus: FocusRequester, navHomeFocus: FocusRequester, focusRevealRegistry: FocusRevealRegistry,
    openLibrary: () -> Unit, switchFeatured: (Int) -> Unit,
    onCarouselPause: (Boolean) -> Unit, choose: (TvShow) -> Unit
) {
    val context = LocalContext.current
    val homeScrollState = rememberScrollState()
    RegisterFocusReveal(focusRevealRegistry, listOf("home-hero-watch")) { homeScrollState.scrollTo(0) }
    var watchFocused by remember { mutableStateOf(false) }
    var libraryFocused by remember { mutableStateOf(false) }
    var heroFocused by remember { mutableStateOf(false) }
    LaunchedEffect(watchFocused, libraryFocused) {
        onCarouselPause(watchFocused || libraryFocused)
    }
    LaunchedEffect(heroFocused, watchFocused) {
        if (heroFocused || watchFocused) homeScrollState.scrollTo(0)
    }
    // 按下确认时按“已经显示在屏幕上的那一部”的 id 打开，不依赖下一次切换后的 index。
    var displayedHeroId by remember { mutableStateOf(selected?.id) }
    SideEffect { displayedHeroId = selected?.id }
    val openDisplayedHero = {
        val id = displayedHeroId
        val show = featuredShows.firstOrNull { it.id == id } ?: selected
        show?.let { openWithFocus(it, "home-hero-watch") }
        Unit
    }
    Box(Modifier.fillMaxSize()) {
        Crossfade(targetState = selected, animationSpec = tween(durationMillis = 700), label = "heroFade") { hero ->
            val wide = hero?.backdrop.orEmpty()
            val poster = hero?.poster?.ifBlank { hero.raw.optString("vod_pic") }.orEmpty()
            val url = wide.ifBlank { poster }
            if (url.isNotBlank()) AsyncImage(model = tvPosterRequest(context, url), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().blur(if (wide.isBlank()) 22.dp else 0.dp))
        }
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Night.copy(alpha = .1f), Night.copy(alpha = .35f), Night))))
        selected?.let { hero ->
            val wide = hero.backdrop
            val poster = hero.poster.ifBlank { hero.raw.optString("vod_pic") }
            if (wide.isBlank() && poster.isNotBlank()) AsyncImage(model = tvPosterRequest(context, poster), contentDescription = null, contentScale = ContentScale.Fit,
                modifier = Modifier.align(Alignment.CenterEnd).padding(end = 42.dp).width(176.dp).height(254.dp).clip(RoundedCornerShape(12.dp)).border(BorderStroke(1.dp, Color(0x66FFFFFF)), RoundedCornerShape(12.dp)))
        }
        Column(Modifier.fillMaxSize().verticalScroll(homeScrollState).padding(20.dp)) {
            Column(Modifier.testTag("home-hero").onFocusChanged { heroFocused = it.isFocused }.clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) {
                openDisplayedHero()
            }
                .onPreviewKeyEvent { e ->
                    if (e.nativeKeyEvent.action != KeyEvent.ACTION_DOWN) false
                    else when (e.nativeKeyEvent.keyCode) {
                        KeyEvent.KEYCODE_DPAD_LEFT -> { switchFeatured(-1); true }
                        KeyEvent.KEYCODE_DPAD_RIGHT -> { switchFeatured(1); true }
                        KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                            openDisplayedHero()
                            true
                        }
                        else -> false
                    }
                }.padding(4.dp)) {
                Text("为你精选", color = GreenAccent, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                Text(selected?.title ?: "欢迎来到阿噗影视", color = Ink, fontSize = 36.sp, fontWeight = FontWeight.Bold)
                Text(selected?.let { listOf(it.year, it.category, it.remarks).filter(String::isNotBlank).joinToString(" · ") } ?: "精选影视 · 大屏畅看", color = GreenAccent, fontSize = 17.sp)
                Text(selected?.synopsis ?: "", color = Ink, fontSize = 16.sp, maxLines = 2, modifier = Modifier.widthIn(max = 660.dp).padding(top = 6.dp))
                if (featuredShows.size > 1) {
                    Row(Modifier.padding(top = 8.dp).testTag("hero-dots"), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        featuredShows.indices.forEach { i ->
                            Box(Modifier.size(8.dp).background(if (i == featuredIndex) GreenAccent else Muted, RoundedCornerShape(50)).testTag("hero-dot-$i"))
                        }
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                FocusButton("立即观看", Modifier.focusRequester(watchFocus).onFocusChanged { watchFocused = it.isFocused }.onPreviewKeyEvent { e ->
                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                        try { navHomeFocus.requestFocus() } catch (_: Exception) { }
                        true
                    } else false
                }, true) {
                    openDisplayedHero()
                }
                FocusButton("热门片库", Modifier.focusRequester(libraryFocus).onFocusChanged { libraryFocused = it.isFocused }.onPreviewKeyEvent { e ->
                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                        try { navHomeFocus.requestFocus() } catch (_: Exception) { }
                        true
                    } else false
                }, false) { openLibrary() }
            }
            if (continueShows.isNotEmpty()) {
                val continueKeys = continueShows.map { "home-continue-${it.id}" }
                val continueListState = rememberLazyListState()
                val continueBring = remember { BringIntoViewRequester() }
                RegisterFocusReveal(focusRevealRegistry, continueKeys) { key ->
                    val index = continueKeys.indexOf(key)
                    if (index >= 0) {
                        continueListState.scrollToItem(index)
                        continueBring.bringIntoView()
                    }
                }
                Text("继续观看", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
                LazyRow(state = continueListState, horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.height(150.dp).testTag("home-continue-row").bringIntoViewRequester(continueBring)) {
                    items(continueShows) { item ->
                        val key = "home-continue-${item.id}"
                        PosterCard(item, Modifier.width(100.dp).testTag("poster-$key"), onFocus = choose,
                            onClick = { openWithFocus(item, key) }, focusRequester = focusRequesterFor(key))
                    }
                }
            }
            val recentVisible = recentShows.take(20)
            val recentKeys = recentVisible.map { "home-recent-${it.id}" }
            val recentListState = rememberLazyListState()
            val recentBring = remember { BringIntoViewRequester() }
            RegisterFocusReveal(focusRevealRegistry, recentKeys) { key ->
                val index = recentKeys.indexOf(key)
                if (index >= 0) {
                    recentListState.scrollToItem(index)
                    recentBring.bringIntoView()
                }
            }
            Text(if (status.isNotBlank()) status else "热门影视", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
            LazyRow(state = recentListState, horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.height(174.dp).bringIntoViewRequester(recentBring)) {
                items(recentVisible) { item ->
                    val key = "home-recent-${item.id}"
                    PosterCard(item, Modifier.width(112.dp).testTag("poster-$key"), onFocus = choose,
                        onClick = { openWithFocus(item, key) }, focusRequester = focusRequesterFor(key))
                }
            }
            listOf(1 to "电视剧", 2 to "电影", 3 to "动漫", 4 to "综艺").forEach { (type, title) ->
                val group = shelves[type].orEmpty()
                if (group.isNotEmpty()) {
                    key(type) {
                        HomeShelfRow(type, title, group, focusRevealRegistry, focusRequesterFor, openWithFocus, choose)
                    }
                }
            }
        }
    }
}

@Composable private fun HomeShelfRow(
    type: Int, title: String, group: List<TvShow>, focusRevealRegistry: FocusRevealRegistry,
    focusRequesterFor: (String) -> FocusRequester, openWithFocus: (TvShow, String) -> Unit, choose: (TvShow) -> Unit
) {
    val visible = group.take(12)
    val rowKeys = visible.map { "home-shelf-$type-${it.id}" }
    val listState = rememberLazyListState()
    val bring = remember { BringIntoViewRequester() }
    RegisterFocusReveal(focusRevealRegistry, rowKeys) { key ->
        val index = rowKeys.indexOf(key)
        if (index >= 0) {
            listState.scrollToItem(index)
            bring.bringIntoView()
        }
    }
    Text(title, color = Ink, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 6.dp))
    LazyRow(state = listState, horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.height(142.dp).bringIntoViewRequester(bring)) {
        items(visible) { item ->
            val key = "home-shelf-$type-${item.id}"
            PosterCard(item, Modifier.width(88.dp).testTag("poster-$key"), onFocus = choose,
                onClick = { openWithFocus(item, key) }, focusRequester = focusRequesterFor(key))
        }
    }
}

@Composable private fun ShelfGrid(
    shows: List<TvShow>, status: String, openWithFocus: (TvShow, String) -> Unit,
    focusRequesterFor: (String) -> FocusRequester, focusRevealRegistry: FocusRevealRegistry,
    focusPrefix: String, loadMore: () -> Unit,
    columns: Int = 6,
    minCellWidth: Dp? = null,
    focusFirstPending: Boolean = false,
    onFirstFocused: () -> Unit = {},
    focusIndex: Int? = null,
    onFocusIndexFocused: () -> Unit = {},
    enterFromY: Float = 0f,
    enterSeq: Int = 0,
    onEnterHandled: () -> Unit = {},
    onResultFocused: (Int, Int) -> Unit = { _, _ -> }
) {
    val gridKeys = shows.map { "$focusPrefix-${it.id}" }
    val gridState = rememberLazyGridState()
    LaunchedEffect(shows, focusFirstPending, focusIndex) {
        if (focusFirstPending && shows.isNotEmpty()) {
            gridState.scrollToItem(0)
            if (focusRequesterFor(gridKeys.first()).requestFocusWithRetry(40)) onFirstFocused()
        } else if (focusIndex != null && focusIndex in shows.indices) {
            gridState.scrollToItem(focusIndex)
            if (focusRequesterFor(gridKeys[focusIndex]).requestFocusWithRetry(40)) onFocusIndexFocused()
        }
    }
    RegisterFocusReveal(focusRevealRegistry, gridKeys) { key ->
        val index = gridKeys.indexOf(key)
        if (index >= 0) gridState.scrollToItem(index)
    }
    var gridTop by remember { mutableFloatStateOf(0f) }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val columnCount = if (minCellWidth != null) {
            val usable = maxWidth - 16.dp
            maxOf(1, ((usable + 12.dp) / (minCellWidth + 12.dp)).toInt())
        } else columns
        LaunchedEffect(enterSeq) {
            if (enterSeq <= 0) return@LaunchedEffect
            if (shows.isNotEmpty()) {
                val visible = gridState.layoutInfo.visibleItemsInfo.filter { it.index in shows.indices }
                val target = visible.minByOrNull { kotlin.math.abs(gridTop + it.offset.y + it.size.height / 2f - enterFromY) }?.index ?: 0
                if (gridState.layoutInfo.visibleItemsInfo.none { it.index == target }) gridState.scrollToItem(target)
                if (focusRequesterFor(gridKeys[target]).requestFocusWithRetry(40)) {
                    onResultFocused(target, target % columnCount)
                }
            }
            onEnterHandled()
        }
        Column(Modifier.fillMaxSize()) {
            if (status.isNotBlank()) Text(status, color = GreenAccent, modifier = Modifier.padding(8.dp))
            LazyVerticalGrid(state = gridState, columns = GridCells.Fixed(columnCount), contentPadding = PaddingValues(8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxSize().testTag("shelf-grid-$focusPrefix").onGloballyPositioned { gridTop = it.positionInRoot().y }) {
                itemsIndexed(shows) { index, show ->
                    val key = "$focusPrefix-${show.id}"
                    PosterCard(show, Modifier.fillMaxWidth().testTag("poster-$key"), onFocus = { onResultFocused(index, index % columnCount) },
                        onClick = { openWithFocus(show, key) }, focusRequester = focusRequesterFor(key))
                }
                item(span = { GridItemSpan(maxLineSpan) }) {
                    if (shows.isNotEmpty()) FocusButton("加载更多", Modifier.fillMaxWidth().onFocusChanged { if (it.isFocused) onResultFocused(-1, -1) }, false, action = loadMore)
                }
                if (shows.isEmpty() && status.isBlank()) item { Text("暂无内容", color = Muted) }
            }
        }
    }
}

@Composable private fun PosterCard(
    show: TvShow, modifier: Modifier, onFocus: (TvShow) -> Unit, onClick: (TvShow) -> Unit,
    focusRequester: FocusRequester? = null
) {
    val context = LocalContext.current
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(if (focused) 1.08f else 1f, label = "posterFocus")
    val focusModifier = if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier
    Column(modifier.then(focusModifier).scale(scale).onFocusChanged { focused = it.isFocused; if (it.isFocused) onFocus(show) }
        .border(if (focused) BorderStroke(3.dp, Color.White) else BorderStroke(1.dp, Color(0xFF384252)), RoundedCornerShape(8.dp))
        .background(Panel, RoundedCornerShape(8.dp)).clickable { onClick(show) }) {
        AsyncImage(model = tvPosterRequest(context, show.poster.ifBlank { show.raw.optString("vod_pic") }), contentDescription = show.title, contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxWidth().height(116.dp).background(Panel))
        Text(show.title, color = Ink, fontSize = 13.sp, maxLines = 1, modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp))
        Text(show.remarks.ifBlank { show.year }, color = Muted, fontSize = 11.sp, maxLines = 1, modifier = Modifier.padding(start = 7.dp, bottom = 6.dp))
    }
}

@Composable private fun FocusButton(label: String, modifier: Modifier, selected: Boolean, compact: Boolean = false, action: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(if (focused) 1.06f else 1f, label = "focusScale")
    Button(onClick = action, modifier = modifier.defaultMinSize(minWidth = 0.dp, minHeight = 0.dp).scale(scale).onFocusChanged { focused = it.isFocused },
        colors = ButtonDefaults.buttonColors(
            backgroundColor = if (focused) Color(0xFF1F6B54) else if (selected) Gold else Panel,
            contentColor = if (focused) Color.White else Ink
        ),
        border = if (focused) BorderStroke(3.dp, GreenAccent)
            else if (selected) BorderStroke(1.dp, GreenAccent.copy(alpha = 0.55f)) else null,
        shape = RoundedCornerShape(9.dp),
        contentPadding = PaddingValues(horizontal = if (compact) 0.dp else 14.dp, vertical = if (compact) 5.dp else 8.dp)) {
        Text(label, fontWeight = if (focused || selected) FontWeight.Bold else FontWeight.Medium,
            fontSize = if (compact) 12.sp else 15.sp, maxLines = 1, color = if (focused) Color.White else Ink)
    }
}
