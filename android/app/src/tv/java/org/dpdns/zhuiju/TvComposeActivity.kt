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
import androidx.compose.animation.animateColorAsState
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Density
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

private val Night = TvHboTheme.Background
private val Panel = TvHboTheme.Surface
private val Gold = TvHboTheme.Accent
private val GreenAccent = TvHboTheme.Accent
private val Ink = TvHboTheme.TextPrimary
private val Muted = TvHboTheme.TextSecondary

private val SPEED_OPTIONS = listOf(1.0f, 1.25f, 1.5f, 2.0f, 2.5f, 3.0f)
private val CATEGORY_LABELS = listOf("电视剧" to 1, "电影" to 2, "动漫" to 3, "综艺" to 4)

/** 全新 Compose for TV 客户端界面；数据全部走 TvDataSource（苹果CMS v10 兼容接口 + 本地续播）。 */
class TvComposeActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // TV 遥控器输入：禁止系统软键盘弹出（搜索使用屏幕软键盘按钮）。
        window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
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

internal fun exhaustedPlaybackStatus(): String = "本集线路都在失败"
private fun isOfficialLine(name: String): Boolean = name.contains("官方", ignoreCase = true)

/** /tv/<key>/lines 的 playUrl 固定以 .m3u8 结尾，但部分官方线路实际返回 MP4；识别 HLS 解析失败以便同线路改用渐进式重试。 */
private fun isMalformedHlsError(error: Throwable): Boolean =
    generateSequence(error) { it.cause }.any { cause ->
        cause.message?.contains("EXTM3U", ignoreCase = true) == true ||
            cause.message?.contains("UnrecognizedInputFormatException", ignoreCase = true) == true
    }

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
    val outerDensity = LocalDensity.current
    val outerConfiguration = LocalConfiguration.current
    val widthPx = outerConfiguration.screenWidthDp * outerDensity.density
    val designDensity = if (outerConfiguration.screenWidthDp >= 600) {
        (widthPx / 1920f).coerceAtLeast(0.4f)
    } else {
        outerDensity.density
    }
    val compactUi = (widthPx / designDensity) < 600f
    CompositionLocalProvider(LocalDensity provides Density(designDensity, outerDensity.fontScale)) {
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
    var continueProgress by remember { mutableStateOf<Map<String, Float>>(emptyMap()) }
    var synopsisOpen by remember { mutableStateOf(false) }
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
    var manualLineSelectionKey by remember { mutableStateOf<String?>(null) }
    var failureReturnToLinePicker by remember { mutableStateOf(false) }
    var progressiveRetryUrls by remember { mutableStateOf<Set<String>>(emptySet()) }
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
    val linePickerFocus = remember { FocusRequester() }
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
        val history = data.history()
        continueShows = history.map { it.asShow() }
        continueProgress = history.associate { record ->
            record.showId to if (record.durationMs > 0L) (record.positionMs.toFloat() / record.durationMs) else 0f
        }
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
            val failedNow = failedPlaybackLines
            val candidates = linesForEpisode(episode.index).filter {
                it.name !in failedNow && it.episodes.any { ep -> ep.index == episode.index }
            }
            // 自动换线最多试 5 条（含已失败的当前线路），官方线路优先；不要在后台继续轮询所有线路。
            val fallback = playbackFallbackCandidates(candidates.map { it.name }, failedNow, maximum = 5 - failedNow.size)
                .firstOrNull()?.let { name -> candidates.firstOrNull { it.name == name } }
            if (fallback != null) {
                manualLineSelectionKey = null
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
                status = exhaustedPlaybackStatus()
                failureReturnToLinePicker = true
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
            val manualSelection = manualLineSelectionKey == "$lineName|${episode.index}"
            failureReturnToLinePicker = false
            if (!autoFailover) {
                failedPlaybackLines = emptySet()
                playbackNotice = if (manualSelection) "正在加载…" else ""
                tempSoftwareFor = null
                progressiveRetryUrls = emptySet()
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
                p.prepare(url, TvMaccmsParser.isHls(url) && url !in progressiveRetryUrls)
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
                        val resume = p.currentPosition.coerceAtLeast(0L)
                        if (isMalformedHlsError(error) && TvMaccmsParser.isHls(url) && url !in progressiveRetryUrls) {
                            progressiveRetryUrls = progressiveRetryUrls + url
                            Log.i("TvPlayback", "retry line=$lineName mode=progressive")
                            startEpisode(episode, lineName, resume, autoFailover = true)
                            return
                        }
                        attempt.log("error")
                        data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, lineName, episode.index, episode.label, resume, p.duration.coerceAtLeast(0L), System.currentTimeMillis()))
                        failoverFrom(show, episode, lineName, resume, p, "所有线路播放失败，请稍后重试或手动选择线路", showToast = true)
                    }
                })
            } catch (e: Exception) {
                attempt.log("error")
                player = null
                playing = false
                playbackNotice = ""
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
        manualLineSelectionKey = "${line.name}|${episode.index}"
        failureReturnToLinePicker = false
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
    LaunchedEffect(player, startupTimeoutMs, firstFrameTimeoutMs, inForeground, manualLineSelectionKey) {
        val active = player ?: return@LaunchedEffect
        if (!inForeground) return@LaunchedEffect
        if (active.playbackState == androidx.media3.common.Player.STATE_READY && firstFrameRendered) {
            playbackNotice = ""
            return@LaunchedEffect
        }
        // 启动兜底必须晚于该线路的首帧超时（用户手选 15 秒 / 4K 12 秒），避免抢先换线。
        val selectedLineTimeout = firstFrameTimeoutForLine(currentLine, firstFrameTimeoutMs,
            userSelected = manualLineSelectionKey == "$currentLine|$currentEpisodeIdx")
        val startupDelay = maxOf(startupTimeoutMs, selectedLineTimeout + 1_000L)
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
    LaunchedEffect(player, softwareDecoding, tempSoftwareFor, firstFrameTimeoutMs, inForeground, manualLineSelectionKey) {
        val active = player ?: return@LaunchedEffect
        if (!inForeground) return@LaunchedEffect
        val line = currentLine
        val tempKey = "$line|$currentEpisodeIdx"
        val attemptIsTemp = tempSoftwareFor == tempKey
        val attemptSoftware = softwareDecoding || attemptIsTemp
        val timeoutMs = firstFrameTimeoutForLine(line, firstFrameTimeoutMs,
            userSelected = manualLineSelectionKey == "$line|$currentEpisodeIdx")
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
    LaunchedEffect(playbackNotice, player, firstFrameRendered) {
        if (playbackNotice.isBlank()) return@LaunchedEffect
        // 手选线路等待首帧期间持续显示「正在加载…」，不要 3 秒后自己消失。
        if (playbackNotice == "正在加载…" && player != null && !firstFrameRendered) return@LaunchedEffect
        delay(3_000L)
        if (playbackNotice.isNotBlank()) playbackNotice = ""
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
    LaunchedEffect(page, controlsVisible, player, status, failureReturnToLinePicker) {
        if (page != "播放") return@LaunchedEffect
        when {
            status == exhaustedPlaybackStatus() && failureReturnToLinePicker -> {
                delay(80)
                linePickerFocus.requestFocusWithRetry()
            }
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

    val showNav = page != "播放" || !fullScreen
    val navWidth = if (compactUi) {
        if (expanded) TvHboTheme.CompactNavExpandedWidth else TvHboTheme.CompactNavCollapsedWidth
    } else {
        if (expanded) TvHboTheme.NavExpandedWidth else TvHboTheme.NavCollapsedWidth
    }
    Box(Modifier.fillMaxSize().background(TvHboTheme.Background)) {
        Box(Modifier.fillMaxSize().padding(start = if (showNav) navWidth else 0.dp)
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
                    Box(Modifier.fillMaxSize().background(Color.Black).testTag("player-screen").focusRequester(playerScreenFocus).focusable().pointerInput(player, controlsVisible) {
                        // 控制层可见时由进度条自己处理指针拖动，避免父层抢走手势造成双重跳转。
                        if (!controlsVisible) detectHorizontalDragGestures(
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
                            if (status.isNotBlank()) Column(
                                Modifier.align(Alignment.Center).widthIn(max = TvHboTheme.ErrorMaxWidth)
                                    .shadow(28.dp, RoundedCornerShape(TvHboTheme.RadiusLg))
                                    .background(TvHboTheme.ErrorBackground, RoundedCornerShape(TvHboTheme.RadiusLg))
                                    .border(TvHboTheme.BorderThin, TvHboTheme.GlassBorder, RoundedCornerShape(TvHboTheme.RadiusLg))
                                    .padding(TvHboTheme.SpaceLg).testTag("playback-error"),
                                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd)
                            ) {
                                Text(status, color = TvHboTheme.TextPrimary, style = TvHboTheme.Body, modifier = Modifier.testTag("playback-error-text"))
                                if (player == null) HboFocusButton("重试本集", Modifier.focusRequester(retryFocus), HboButtonStyle.Primary) {
                                    val ep = currentEpisodeObject()
                                    if (ep != null) startEpisode(ep, currentLine) else status = "请重新选择剧集"
                                }
                            }
                            if (player != null && status.isBlank() && firstFrameRendered) Text("播放中", color = TvHboTheme.TextPrimary, style = TvHboTheme.Caption,
                                modifier = Modifier.align(Alignment.TopEnd).padding(TvHboTheme.SpaceMd).background(TvHboTheme.SurfaceGlass, RoundedCornerShape(TvHboTheme.RadiusPill)).padding(horizontal = TvHboTheme.SpaceSm, vertical = TvHboTheme.SpaceXxs))
                            else if (player != null && status.isBlank() && !firstFrameRendered) Text("正在加载画面…", color = TvHboTheme.TextSecondary, style = TvHboTheme.Caption,
                                modifier = Modifier.align(Alignment.TopEnd).padding(TvHboTheme.SpaceMd).background(TvHboTheme.SurfaceGlass, RoundedCornerShape(TvHboTheme.RadiusPill)).padding(horizontal = TvHboTheme.SpaceSm, vertical = TvHboTheme.SpaceXxs))
                            if (playbackNotice.isNotBlank()) Text(playbackNotice, color = TvHboTheme.TextPrimary, style = TvHboTheme.MetaSmall,
                                modifier = Modifier.align(Alignment.TopCenter).padding(top = TvHboTheme.SpaceMd)
                                    .background(TvHboTheme.SurfaceGlass, RoundedCornerShape(TvHboTheme.RadiusPill))
                                    .border(TvHboTheme.BorderThin, TvHboTheme.GlassBorder, RoundedCornerShape(TvHboTheme.RadiusPill))
                                    .padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceXs).testTag("playback-notice"))
                        }
                        if (controlsVisible) Box(
                            Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                                .background(Brush.verticalGradient(listOf(Color.Transparent, TvHboTheme.Background.copy(alpha = .72f), TvHboTheme.Background.copy(alpha = .97f))))
                                .padding(start = TvHboTheme.SpaceXxl, end = TvHboTheme.SpaceXxl, top = TvHboTheme.SpaceXxl * 2, bottom = TvHboTheme.SpaceLg)
                                .testTag("player-controls")
                        ) {
                            Column {
                                HboSeekBar(
                                    progress = if (durationMs > 0L) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f,
                                    focused = progressFocused,
                                    onValueChange = { f ->
                                        if (durationMs > 0L) {
                                            positionMs = (durationMs * f).toLong()
                                            player?.seekTo(positionMs)
                                            reportProgress()
                                        }
                                    },
                                    modifier = Modifier.fillMaxWidth().testTag("player-progress").onFocusChanged { progressFocused = it.isFocused }.focusable(),
                                )
                                Spacer(Modifier.height(TvHboTheme.SpaceSm))
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f).padding(end = TvHboTheme.SpaceMd)) {
                                        Text(selected?.title ?: "播放", color = TvHboTheme.TextPrimary, style = TvHboTheme.PlayerTitle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag("player-title"))
                                        Text("$currentEpisodeLabel · ${currentLine.ifBlank { "默认" }}", color = TvHboTheme.TextSecondary, style = TvHboTheme.PlayerMeta, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag("player-episode"))
                                    }
                                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), verticalAlignment = Alignment.CenterVertically) {
                                        HboPlayerActionButton("返回详情", HboControlGlyphKind.BACK, showIcon = !compactUi) { exitPlayback() }
                                        HboPlayerActionButton(if (player?.isPlaying == true) "暂停" else "播放", if (player?.isPlaying == true) HboControlGlyphKind.PAUSE else HboControlGlyphKind.PLAY, Modifier.focusRequester(playPauseFocus), showIcon = !compactUi) {
                                            player?.let { if (it.isPlaying) { it.pause(); reportProgress() } else it.play() }
                                        }
                                        HboPlayerActionButton("上一集", HboControlGlyphKind.PREV, showIcon = !compactUi) { episodeAt(-1)?.let { startEpisode(it, currentLine) } }
                                        HboPlayerActionButton("下一集", HboControlGlyphKind.NEXT, showIcon = !compactUi) { episodeAt(1)?.let { startEpisode(it, currentLine) } }
                                        HboPlayerActionButton("线路", HboControlGlyphKind.LIST, Modifier.focusRequester(linePickerFocus).testTag("line-picker"), showIcon = !compactUi) { openLineDialog() }
                                        HboPlayerActionButton("倍速 ${formatSpeed(speed)}", HboControlGlyphKind.SPEED, showIcon = !compactUi) {
                                            val idx = SPEED_OPTIONS.indexOf(speed); val next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.size]
                                            speed = next; data.saveSpeed(next); player?.setSpeed(next)
                                        }
                                        HboPlayerActionButton("播放菜单", HboControlGlyphKind.MENU, Modifier.focusRequester(playbackMenuFocus).testTag("playback-menu-button"), showIcon = !compactUi) { showPlaybackMenu = true; playbackMenuReturnPending = false }
                                        HboPlayerActionButton(if (fullScreen) "退出全屏" else "全屏", HboControlGlyphKind.FULLSCREEN, Modifier.testTag("player-fullscreen-toggle"), showIcon = !compactUi) { fullScreen = !fullScreen }
                                    }
                                }
                                Text("${formatTime(positionMs)} / ${formatTime(durationMs)}", color = TvHboTheme.TextSecondary, style = TvHboTheme.Caption, modifier = Modifier.padding(top = TvHboTheme.SpaceXxs).testTag("player-clock"))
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
                        Box(Modifier.fillMaxSize().testTag("detail-backdrop")) {
                            if (heroImage.isNotBlank()) AsyncImage(model = tvPosterRequest(context, heroImage), contentDescription = null, contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize().background(TvHboTheme.Background).blur(if (wideImage.isBlank()) 22.dp else 0.dp))
                            Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(TvHboTheme.Background.copy(alpha = .96f), TvHboTheme.Background.copy(alpha = .8f), TvHboTheme.Background.copy(alpha = .28f), Color.Transparent))))
                            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(TvHboTheme.Background.copy(alpha = .25f), Color.Transparent, TvHboTheme.Background.copy(alpha = .9f)))))
                            if (wideImage.isBlank() && poster.isNotBlank()) AsyncImage(model = tvPosterRequest(context, poster), contentDescription = null, contentScale = ContentScale.Fit,
                                modifier = Modifier.align(Alignment.CenterEnd).padding(end = TvHboTheme.SpaceXxl).width(180.dp).height(260.dp).clip(RoundedCornerShape(TvHboTheme.RadiusLg)).border(TvHboTheme.BorderThin, TvHboTheme.Outline, RoundedCornerShape(TvHboTheme.RadiusLg)))
                            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = TvHboTheme.ScreenPaddingHorizontal, end = TvHboTheme.ScreenPaddingHorizontal, top = TvHboTheme.SpaceXxl, bottom = TvHboTheme.SpaceXl)) {
                                Text(s.title, color = TvHboTheme.TextPrimary, style = TvHboTheme.DetailTitle, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.widthIn(max = 880.dp).testTag("detail-title"))
                                Row(Modifier.padding(top = TvHboTheme.SpaceSm), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                                    if (s.remarks.isNotBlank()) HboBadge(s.remarks)
                                    Text(listOf(s.year, s.category, s.raw.optString("vod_area").trim()).filter { it.isNotBlank() }.joinToString(" · "), color = TvHboTheme.TextSecondary, style = TvHboTheme.Meta)
                                }
                                val actor = s.raw.optString("vod_actor").trim()
                                val director = s.raw.optString("vod_director").trim()
                                Text("主演：${actor.ifBlank { "暂无" }}  ·  导演：${director.ifBlank { "暂无" }}", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall,
                                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = TvHboTheme.SpaceXs).widthIn(max = 860.dp).testTag("detail-cast"))
                                Box(Modifier.padding(top = TvHboTheme.SpaceSm).widthIn(max = 780.dp).focusable().clickable { synopsisOpen = true }.testTag("detail-synopsis")) {
                                    Text("${s.synopsis.ifBlank { "暂无剧情简介" }}${if (s.synopsis.isNotBlank()) "  更多" else ""}", color = TvHboTheme.TextSecondary, style = TvHboTheme.Synopsis, maxLines = 3, overflow = TextOverflow.Ellipsis)
                                }
                                Row(Modifier.padding(top = TvHboTheme.SpaceMd), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                                    HboFocusButton("开始播放", Modifier.focusRequester(detailStartFocus).testTag("detail-start"), HboButtonStyle.Primary) {
                                        val line = detail?.lines?.firstOrNull { it.name == selectedLine } ?: detail?.lines?.firstOrNull()
                                        val ep = line?.episodes?.firstOrNull()
                                        if (line != null && ep != null) startEpisode(ep, line.name) else status = "暂无可播放线路"
                                    }
                                    val historyRecord = data.history().firstOrNull { it.showId == s.id }
                                    val continueLabel = "继续观看${historyRecord?.episodeLabel?.takeIf { it.isNotBlank() } ?: "第1集"}"
                                    HboFocusButton(continueLabel, Modifier, HboButtonStyle.Secondary) {
                                        if (historyRecord != null) {
                                            val line = detail?.lines?.firstOrNull { it.name == historyRecord.line } ?: detail?.lines?.firstOrNull()
                                            val ep = line?.episodes?.firstOrNull { it.index == historyRecord.episodeIndex }
                                                ?: line?.episodes?.firstOrNull { it.label == historyRecord.episodeLabel }
                                                ?: line?.episodes?.firstOrNull()
                                            if (line != null && ep != null) startEpisode(ep, line.name, historyRecord.positionMs)
                                            else status = "暂无可播放线路"
                                        } else {
                                            val line = detail?.lines?.firstOrNull { it.name == selectedLine } ?: detail?.lines?.firstOrNull()
                                            val ep = line?.episodes?.firstOrNull()
                                            if (line != null && ep != null) startEpisode(ep, line.name) else status = "暂无可播放线路"
                                        }
                                    }
                                    HboFocusButton("选线路", Modifier, HboButtonStyle.Secondary) { openLineDialog() }
                                }
                                val lines = detail?.lines.orEmpty()
                                if (lines.isNotEmpty()) {
                                    Text("播放线路", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceLg))
                                    LazyRow(horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), modifier = Modifier.padding(top = TvHboTheme.SpaceSm).testTag("detail-lines")
                                        .then(if (lineDialogOpen) Modifier.clearAndSetSemantics { } else Modifier)) {
                                        items(lines) { line ->
                                            HboFocusButton(line.name, Modifier.widthIn(min = 96.dp), HboButtonStyle.Category, selected = line.name == selectedLine, compact = true, textStyle = TvHboTheme.ButtonCompact) {
                                                selectedLine = line.name
                                            }
                                        }
                                    }
                                }
                                Text("选择剧集", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceLg))
                                val eps = lines.firstOrNull { it.name == selectedLine }?.episodes ?: lines.firstOrNull()?.episodes.orEmpty()
                                if (eps.isEmpty()) Text(if (status.isBlank()) "暂无剧集" else status, color = TvHboTheme.TextSecondary, modifier = Modifier.padding(top = TvHboTheme.SpaceSm))
                                else {
                                    val historyIdx = data.history().firstOrNull { it.showId == s.id }?.episodeIndex
                                    val activeIdx = if (currentEpisodeIdx >= 0 && currentLine.isNotBlank()) currentEpisodeIdx else historyIdx ?: 0
                                    val groups = if (eps.size > 30) eps.chunked(30) else listOf(eps)
                                    var segment by remember(selectedLine, eps.size, activeIdx) {
                                        mutableIntStateOf((activeIdx / 30).coerceIn(0, groups.lastIndex))
                                    }
                                    if (eps.size > 30) {
                                        LazyRow(horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), modifier = Modifier.padding(top = TvHboTheme.SpaceSm).testTag("episode-segments")) {
                                            items(groups.size) { gi ->
                                                val first = groups[gi].first().index + 1
                                                val last = groups[gi].last().index + 1
                                                HboFocusButton("$first–$last 集", Modifier.testTag("episode-segment-$gi"), HboButtonStyle.Category, selected = gi == segment, compact = true, textStyle = TvHboTheme.ButtonCompact) { segment = gi }
                                            }
                                        }
                                    }
                                    val shownEps = groups.getOrElse(segment) { groups.first() }
                                    LazyRow(horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), modifier = Modifier.padding(top = TvHboTheme.SpaceSm).testTag("episode-list")) {
                                        items(shownEps) { ep ->
                                            HboFocusButton(ep.label, Modifier.widthIn(min = 96.dp).testTag("detail-ep-${ep.index}").semantics { this.selected = ep.index == activeIdx }, HboButtonStyle.Category, selected = ep.index == activeIdx, compact = true, textStyle = TvHboTheme.ButtonCompact) {
                                                startEpisode(ep, selectedLine)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                page == "搜索" -> Row(Modifier.fillMaxSize().padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceMd), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd)) {
                    Column(Modifier.width(TvHboTheme.SearchColumnWidth).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs)) {
                        Text("搜索影视", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceSm))
                        OutlinedTextField(
                            value = query,
                            onValueChange = { query = it },
                            placeholder = { Text("输入片名或拼音首字母", color = TvHboTheme.TextTertiary) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().focusRequester(searchInputFocus).background(TvHboTheme.SurfaceElevated, RoundedCornerShape(TvHboTheme.RadiusMd))
                                .onGloballyPositioned { coords -> searchControlY["input"] = coords.positionInRoot().y + coords.size.height / 2f }
                                .onFocusChanged { searchInputFocused = it.isFocused }
                                .testTag("search-input")
                        )
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                            listOf("QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM").forEach { keys ->
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                                    keys.forEach { key ->
                                        // 只有每行最右边的字母键（P、L）按右才进结果；Z 行最右是「清空」。
                                        val entersResults = key == keys.last() && !keys.startsWith("Z")
                                        val controlId = "key-$key"
                                        var keyModifier = Modifier.weight(1f).height(TvHboTheme.SearchKeyHeight).testTag("search-key-$key")
                                        if (keys.startsWith("Q") && key == 'Q') keyModifier = keyModifier.focusRequester(searchKeyboardFocus)
                                        if (entersResults) keyModifier = keyModifier
                                            .onGloballyPositioned { coords -> searchControlY[controlId] = coords.positionInRoot().y + coords.size.height / 2f }
                                            .onPreviewKeyEvent { e ->
                                                if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                                    enterSearchResultsFrom(controlId); true
                                                } else false
                                            }
                                        HboFocusButton(key.toString(), keyModifier, HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKey, contentPadding = PaddingValues(horizontal = TvHboTheme.SpaceXxs, vertical = TvHboTheme.SpaceXxs)) { query += key.lowercase() }
                                    }
                                    if (keys.startsWith("Z")) {
                                        HboFocusButton("⌫", Modifier.weight(1.2f).height(TvHboTheme.SearchKeyHeight)
                                            .onGloballyPositioned { coords -> searchControlY["backspace"] = coords.positionInRoot().y + coords.size.height / 2f },
                                            HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKeySmall) { query = query.dropLast(1) }
                                        HboFocusButton("清空", Modifier.weight(1.7f).height(TvHboTheme.SearchKeyHeight)
                                            .onGloballyPositioned { coords -> searchControlY["clear"] = coords.positionInRoot().y + coords.size.height / 2f }
                                            .onPreviewKeyEvent { e ->
                                                if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                                    enterSearchResultsFrom("clear"); true
                                                } else false
                                            }, HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKeySmall) { query = ""; shows = emptyList(); status = "" }
                                    }
                                }
                            }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                                listOf("热门" to null, "电视剧" to 1, "电影" to 2, "动漫" to 3, "综艺" to 4).forEachIndexed { categoryIndex, (label, typeId) ->
                                    val isSelected = searchCategory == typeId
                                    var categoryModifier = Modifier.weight(1f).testTag("search-cat-$label").semantics { this.selected = isSelected }
                                    if (categoryIndex == 4) categoryModifier = categoryModifier.onPreviewKeyEvent { e ->
                                        if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                            enterSearchResultsFrom("category-综艺"); true
                                        } else false
                                    }
                                    HboFocusButton(label, categoryModifier, HboButtonStyle.Category, selected = isSelected, compact = true, textStyle = TvHboTheme.SearchKeySmall) {
                                        searchCategory = typeId
                                        if (typeId == null) query = ""
                                        runSearch()
                                    }
                                }
                            }
                            HboFocusButton("搜索", Modifier.fillMaxWidth().height(TvHboTheme.SearchKeyHeight + TvHboTheme.SpaceXxs).testTag("search-submit")
                                .onGloballyPositioned { coords -> searchControlY["submit"] = coords.positionInRoot().y + coords.size.height / 2f }
                                .onPreviewKeyEvent { e ->
                                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                        enterSearchResultsFrom("submit"); true
                                    } else false
                                }, HboButtonStyle.Secondary, compact = true, textStyle = TvHboTheme.ButtonCompact) { runSearch() }
                        }
                    }
                    Box(Modifier.weight(1f).fillMaxHeight().padding(top = TvHboTheme.SearchGridTopPadding)) {
                        HboShelfGrid(shows, status, { show, key -> openShowWithFocus(show, key) }, { key -> focusRequesterFor(key) }, focusRevealRegistry, "search",
                            loadMore = { runSearch(true) },
                            columns = 4,
                            focusFirstPending = searchFocusPending,
                            onFirstFocused = { searchFocusPending = false; searchFocusInResults = true; searchFocusedColumn = 0 },
                            focusIndex = searchPendingFocusIndex,
                            onFocusIndexFocused = {
                                searchPendingFocusIndex?.let { idx -> searchFocusInResults = true; searchFocusedColumn = idx % 4 }
                                searchPendingFocusIndex = null
                            },
                            enterFromY = searchEnterY,
                            enterSeq = searchEnterSeq,
                            onEnterHandled = { searchFocusPending = false },
                            onResultFocused = { _, column -> searchFocusInResults = true; searchFocusedColumn = column },
                            onLeftFromFirstColumn = {
                                searchFocusInResults = false
                                searchFocusedColumn = -1
                                try { searchKeyboardFocus.requestFocus() } catch (_: Exception) { }
                            })
                    }
                }
                page == "片库" -> Column(Modifier.fillMaxSize().padding(top = TvHboTheme.SpaceLg)) {
                    val activeName = categories.firstOrNull { it.id == activeType }?.name ?: "全部"
                    Text("片库 · $activeName", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(horizontal = TvHboTheme.SpaceLg).testTag("library-title"))
                    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = TvHboTheme.SpaceLg, vertical = TvHboTheme.SpaceSm), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs)) {
                        HboFocusButton("全部", Modifier.testTag("library-cat-all").semantics { this.selected = activeType == null }, HboButtonStyle.Category, selected = activeType == null, compact = true, textStyle = TvHboTheme.ButtonCompact) { loadShelf(null) }
                        categories.forEach { cat ->
                            HboFocusButton(cat.name, Modifier.testTag("library-cat-${cat.id}").semantics { this.selected = activeType == cat.id }, HboButtonStyle.Category, selected = activeType == cat.id, compact = true, textStyle = TvHboTheme.ButtonCompact) { loadShelf(cat.id) }
                        }
                    }
                    Box(Modifier.weight(1f).fillMaxWidth()) {
                        HboShelfGrid(shows, status, { show, key -> openShowWithFocus(show, key) }, { key -> focusRequesterFor(key) }, focusRevealRegistry, "shelf-${activeType ?: "all"}",
                            loadMore = { loadShelf(activeType, "", true) },
                            columns = 6,
                            focusFirstPending = shelfFocusPending,
                            onFirstFocused = { shelfFocusPending = false })
                    }
                }
                page == "设置" -> Column(Modifier.fillMaxSize().padding(TvHboTheme.ScreenPaddingHorizontal), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd)) {
                    Text("设置", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceLg))
                    HboFocusButton("接口地址与密钥", Modifier, HboButtonStyle.Secondary) { addressField = data.address(); keyField = data.apiKeyField(); settingsError = ""; settingsOpen = true }
                    Text("当前接口：${data.address()}", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall)
                    Text("关于阿噗影视 TV", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall)
                    Text("界面改编自 Google JetStreamCompose，Apache-2.0 许可。播放器：Media3 ExoPlayer；图片：Coil。", color = TvHboTheme.TextTertiary, style = TvHboTheme.Caption)
                }
                else -> HomeScreen(
                    shows, featured, featuredShows, featuredIndex, continueShows, continueProgress, recentShows,
                    categoryShelves, status, { show, key -> openShowWithFocus(show, key) },
                    { key -> focusRequesterFor(key) }, homeWatchFocus, libraryFocus, navHomeFocus, focusRevealRegistry,
                    ::openLibrary, ::switchFeatured, { carouselPaused = it }, compactUi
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
            if (status.isNotBlank() && !playing && page != "详情" && page != "片库" && page != "搜索" && page != "播放") Text(status, color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall,
                modifier = Modifier.align(Alignment.BottomStart).padding(TvHboTheme.SpaceMd).background(TvHboTheme.SurfaceGlass, RoundedCornerShape(TvHboTheme.RadiusMd)).padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceXs))
        }
        if (showNav) HboNavRail(
            expanded = expanded,
            onExpandedChange = { expanded = it },
            page = page,
            homeFocusRequester = navHomeFocus,
            compact = compactUi,
            onSelect = { label ->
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
                        // 进搜索页焦点先落屏幕软键盘 Q 键，绝不让输入框抢焦触发系统输入法。
                        scope.launch { retryFocusRequest(40) { searchKeyboardFocus.requestFocus() } }
                        runSearch(autoFocusResult = false)
                    }
                    "首页" -> loadHome()
                    "电视剧", "电影", "动漫", "综艺" -> { page = "片库"; loadShelf(CATEGORY_LABELS.first { it.first == label }.second) }
                    else -> { page = label; addressField = data.address(); keyField = data.apiKeyField(); settingsError = ""; settingsOpen = true }
                }
            },
            modifier = Modifier.align(Alignment.CenterStart),
        )
        if (page != "播放") HboBrandTopRight(Modifier.align(Alignment.TopEnd).padding(top = TvHboTheme.BrandTopPadding, end = TvHboTheme.BrandEndPadding))
    }

    if (synopsisOpen && selected != null) HboGlassDialog(onDismiss = { synopsisOpen = false }, title = "简介全文") {
        Column(Modifier.fillMaxWidth()) {
            Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                Text(selected?.synopsis?.ifBlank { "暂无剧情简介" } ?: "", color = TvHboTheme.TextPrimary, style = TvHboTheme.Body)
            }
            Row(Modifier.fillMaxWidth().padding(top = TvHboTheme.SpaceMd), horizontalArrangement = Arrangement.End) {
                HboFocusButton("关闭", Modifier.testTag("synopsis-close"), HboButtonStyle.Secondary) { synopsisOpen = false }
            }
        }
    }

    if (showPlaybackMenu) HboGlassDialog(onDismiss = { closePlaybackMenu() }, title = "播放菜单") {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
            HboFocusButton("选集", Modifier.fillMaxWidth().focusRequester(playbackMenuFocusForDialog).testTag("playback-menu-first"), HboButtonStyle.DialogOption) {
                closePlaybackMenu(false); exitPlayback()
            }
            HboFocusButton("切换线路", Modifier.fillMaxWidth(), HboButtonStyle.DialogOption) {
                closePlaybackMenu(false); openLineDialog()
            }
            HboFocusButton("解码：${if (softwareDecoding) "软解" else "硬解"}", Modifier.fillMaxWidth(), HboButtonStyle.DialogOption) {
                closePlaybackMenu(); switchDecodeMode(!softwareDecoding)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                HboFocusButton("关闭", Modifier, HboButtonStyle.Secondary) { closePlaybackMenu() }
            }
        }
    }

    if (lineDialogOpen) HboGlassDialog(onDismiss = { lineDialogOpen = false; lineDialogLoading = false }, title = "选择线路") {
        Column(Modifier.fillMaxWidth()) {
            if (lineDialogLoading) Text("正在获取线路…", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall, modifier = Modifier.padding(bottom = TvHboTheme.SpaceXs).testTag("line-loading"))
            if (lineDialogLines.isEmpty() && !lineDialogLoading) Text("暂无可选线路", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall)
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = TvHboTheme.LineListMaxHeight).testTag("line-options"), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                items(lineDialogLines) { line ->
                    val option = line.name
                    val isCurrent = when {
                        currentLine.isNotBlank() -> option == currentLine ||
                            (currentLineKey.isNotBlank() && line.lineKey == currentLineKey && option == currentLine)
                        selectedLine.isNotBlank() -> if (selectedLine == "默认") line.originDefault || option == "默认" else option == selectedLine
                        else -> false
                    }
                    HboFocusButton(
                        label = if (isCurrent) "✓  $option（当前）" else option,
                        modifier = Modifier.fillMaxWidth().focusRequester(lineRequesterFor(option)).testTag("line-option-$option"),
                        style = HboButtonStyle.DialogOption,
                        selected = isCurrent,
                        textStyle = TvHboTheme.LineOption,
                        contentPadding = PaddingValues(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceXs),
                    ) { chooseLine(option) }
                }
            }
        }
    }

    if (settingsOpen) HboGlassDialog(onDismiss = { settingsOpen = false }, title = "接口设置") {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
            OutlinedTextField(addressField, { addressField = it }, label = { Text("苹果CMS 接口地址") }, singleLine = true)
            OutlinedTextField(keyField, { keyField = it }, label = { Text("密钥") }, singleLine = true,
                placeholder = { Text(BUILT_IN_KEY_LABEL) },
                visualTransformation = if (keyField == BUILT_IN_KEY_LABEL && data.usingBuiltInKey()) VisualTransformation.None else PasswordVisualTransformation())
            Text("默认地址：${TvMaccmsParser.DEFAULT_ADDRESS}", color = TvHboTheme.TextTertiary, style = TvHboTheme.Caption)
            if (settingsError.isNotBlank()) Text("保存失败：$settingsError", color = TvHboTheme.Accent, style = TvHboTheme.Caption)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                HboFocusButton("取消", Modifier, HboButtonStyle.Secondary) { settingsOpen = false; settingsError = "" }
                Spacer(Modifier.width(TvHboTheme.SpaceSm))
                HboFocusButton("保存并检查", Modifier, HboButtonStyle.Primary) {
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
                }
            }
        }
    }
    }
}

/**
 * 行卡片获得焦点时，除原有逻辑外，显式把整行（含下方片名/集数）滚进父级竖向视口。
 * 真机遥控器 DPAD 只保证焦点项本身可见，嵌套 LazyRow 时父 Column 不会上滚，
 * 导致整行被屏幕底边裁切；这里按实测矩形直接滚动，避免 bringIntoView 在 LazyRow 上不生效。
 */
/** 未裁剪的 root 坐标矩形：boundsInRoot 会被视口裁剪，滚动计算必须用 positionInRoot + size。 */
private fun androidx.compose.ui.layout.LayoutCoordinates.fullBoundsInRoot(): androidx.compose.ui.geometry.Rect {
    val p = positionInRoot()
    return androidx.compose.ui.geometry.Rect(p.x, p.y, p.x + size.width, p.y + size.height)
}

@Composable private fun rememberRowFocus(
    choose: (TvShow) -> Unit,
    rowBounds: () -> androidx.compose.ui.geometry.Rect,
    viewport: () -> androidx.compose.ui.geometry.Rect,
    scrollState: androidx.compose.foundation.ScrollState,
    margin: Float = -1f,
): (TvShow) -> Unit {
    val latestChoose by rememberUpdatedState(choose)
    val latestRowBounds by rememberUpdatedState(rowBounds)
    val latestViewport by rememberUpdatedState(viewport)
    val marginPx = if (margin >= 0f) margin else with(LocalDensity.current) { 56.dp.toPx() }
    var revealTick by remember { mutableIntStateOf(0) }
    LaunchedEffect(revealTick) {
        if (revealTick == 0) return@LaunchedEffect
        // 等 Compose 焦点系统默认 bringIntoView 完成（它会取消并发滚动），再把整行滚进视口。
        delay(80)
        try {
            val b = latestRowBounds()
            val vp = latestViewport()
            if (vp.height > 0f && b.height > 0f) {
                val bottomOverflow = b.bottom - vp.bottom
                val topOverflow = vp.top - b.top
                if (bottomOverflow > 0f) {
                    scrollState.animateScrollTo((scrollState.value + bottomOverflow + marginPx).toInt())
                } else if (topOverflow > 0f) {
                    scrollState.animateScrollTo((scrollState.value - topOverflow - marginPx).toInt().coerceAtLeast(0))
                }
            }
        } catch (_: Exception) { }
    }
    return remember(choose) {
        { show: TvShow ->
            latestChoose(show)
            revealTick += 1
        }
    }
}

@Composable private fun HomeScreen(
    shows: List<TvShow>, selected: TvShow?, featuredShows: List<TvShow>, featuredIndex: Int,
    continueShows: List<TvShow>, continueProgress: Map<String, Float>, recentShows: List<TvShow>, shelves: Map<Int, List<TvShow>>, status: String,
    openWithFocus: (TvShow, String) -> Unit, focusRequesterFor: (String) -> FocusRequester,
    watchFocus: FocusRequester, libraryFocus: FocusRequester, navHomeFocus: FocusRequester, focusRevealRegistry: FocusRevealRegistry,
    openLibrary: () -> Unit, switchFeatured: (Int) -> Unit,
    onCarouselPause: (Boolean) -> Unit, compact: Boolean = false, choose: (TvShow) -> Unit
) {
    val context = LocalContext.current
    val homeScrollState = rememberScrollState()
    RegisterFocusReveal(focusRevealRegistry, listOf("home-hero-watch")) { homeScrollState.scrollTo(0) }
    var watchFocused by remember { mutableStateOf(false) }
    var libraryFocused by remember { mutableStateOf(false) }
    var heroFocused by remember { mutableStateOf(false) }
    val darken by animateFloatAsState(if (homeScrollState.value > 16) 0.5f else 0f, animationSpec = tween(TvHboTheme.FocusAnimationMs), label = "homeDarken")
    // 首页卡片按左：焦点应回到当前页侧栏入口（首页），而非交给焦点系统按位置落到「电视剧」。
    val navLeftModifier = Modifier.onPreviewKeyEvent { e ->
        if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
            try { navHomeFocus.requestFocus() } catch (_: Exception) { }
            true
        } else false
    }
    LaunchedEffect(watchFocused, libraryFocused) { onCarouselPause(watchFocused || libraryFocused) }
    LaunchedEffect(heroFocused, watchFocused) { if (heroFocused || watchFocused) homeScrollState.scrollTo(0) }
    var displayedHeroId by remember { mutableStateOf(selected?.id) }
    SideEffect { displayedHeroId = selected?.id }
    val openDisplayedHero = {
        val id = displayedHeroId
        val show = featuredShows.firstOrNull { it.id == id } ?: selected
        show?.let { openWithFocus(it, "home-hero-watch") }
        Unit
    }
    var homeViewport by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
    Box(Modifier.fillMaxSize().background(TvHboTheme.Background).onGloballyPositioned { homeViewport = it.fullBoundsInRoot() }) {
        Crossfade(targetState = selected, animationSpec = tween(durationMillis = TvHboTheme.HomeHeroFadeMs), label = "heroFade") { hero ->
            val wide = hero?.backdrop.orEmpty()
            val poster = hero?.poster?.ifBlank { hero.raw.optString("vod_pic") }.orEmpty()
            val url = wide.ifBlank { poster }
            if (url.isNotBlank()) AsyncImage(model = tvPosterRequest(context, url), contentDescription = null, contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().graphicsLayer {
                    scaleX = 1.06f
                    scaleY = 1.06f
                    translationY = -homeScrollState.value * 0.22f
                }.blur(if (wide.isBlank()) 22.dp else 0.dp))
        }
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(
            TvHboTheme.Background.copy(alpha = .96f), TvHboTheme.Background.copy(alpha = .72f),
            TvHboTheme.Background.copy(alpha = .2f), Color.Transparent,
        ))))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(
            TvHboTheme.Background.copy(alpha = .42f), Color.Transparent, TvHboTheme.Background.copy(alpha = .58f), TvHboTheme.Background.copy(alpha = .98f),
        ))))
        Box(Modifier.fillMaxSize().background(TvHboTheme.Background.copy(alpha = darken)))
        selected?.let { hero ->
            val wide = hero.backdrop
            val poster = hero.poster.ifBlank { hero.raw.optString("vod_pic") }
            if (wide.isBlank() && poster.isNotBlank()) AsyncImage(model = tvPosterRequest(context, poster), contentDescription = null, contentScale = ContentScale.Fit,
                modifier = Modifier.align(Alignment.CenterEnd).padding(end = TvHboTheme.SpaceXxl).width(176.dp).height(254.dp).clip(RoundedCornerShape(TvHboTheme.RadiusLg)).border(TvHboTheme.BorderThin, TvHboTheme.Outline, RoundedCornerShape(TvHboTheme.RadiusLg)))
        }
        val homeHorizontalPad = if (compact) TvHboTheme.CompactScreenPadding else TvHboTheme.SpaceHeroLeft
        val homeTopPad = if (compact) TvHboTheme.SpaceSm else TvHboTheme.SpaceHeroTop
        Column(Modifier.fillMaxSize().verticalScroll(homeScrollState)
            .padding(start = homeHorizontalPad, end = homeHorizontalPad, top = homeTopPad, bottom = TvHboTheme.SpaceXxl * 2)) {
            Column(Modifier.testTag("home-hero").onFocusChanged { heroFocused = it.isFocused }.clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) {
                openDisplayedHero()
            }.onPreviewKeyEvent { e ->
                if (e.nativeKeyEvent.action != KeyEvent.ACTION_DOWN) false
                else when (e.nativeKeyEvent.keyCode) {
                    KeyEvent.KEYCODE_DPAD_LEFT -> { switchFeatured(-1); true }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> { switchFeatured(1); true }
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> { openDisplayedHero(); true }
                    else -> false
                }
            }.padding(TvHboTheme.SpaceXxs)) {
                Text("为你精选", color = TvHboTheme.Accent, style = TvHboTheme.Meta, fontWeight = FontWeight.Bold, modifier = Modifier.testTag("home-hero-label"))
                val heroTitle = selected?.title ?: "欢迎来到阿噗影视"
                val titleStyle = if (compact) TvHboTheme.CompactHeroTitle else when {
                    heroTitle.length > 12 -> TvHboTheme.HeroTitleXLong
                    heroTitle.length > 7 -> TvHboTheme.HeroTitleLong
                    else -> TvHboTheme.HeroTitle
                }
                Text(heroTitle, color = TvHboTheme.TextPrimary, style = titleStyle, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 820.dp).padding(top = TvHboTheme.SpaceXxs).testTag("home-hero-title"))
                Row(Modifier.padding(top = TvHboTheme.SpaceSm), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                    if (selected?.remarks?.isNotBlank() == true) HboBadge(selected!!.remarks, Modifier.testTag("home-hero-badge"))
                    Text(selected?.let { listOf(it.year, it.category).filter(String::isNotBlank).joinToString(" · ") } ?: "精选影视 · 大屏畅看", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall)
                }
                Text(selected?.synopsis.orEmpty(), color = TvHboTheme.TextSecondary, style = TvHboTheme.Synopsis, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 760.dp).padding(top = TvHboTheme.SpaceLg).testTag("home-hero-synopsis"))
            }
            Row(Modifier.padding(top = TvHboTheme.SpaceLg), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceLg), verticalAlignment = Alignment.CenterVertically) {
                HboFocusButton("立即观看", Modifier.focusRequester(watchFocus).onFocusChanged { watchFocused = it.isFocused }.onPreviewKeyEvent { e ->
                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                        try { navHomeFocus.requestFocus() } catch (_: Exception) { }
                        true
                    } else false
                }, HboButtonStyle.Primary, leading = { HboPlayGlyph() }) { openDisplayedHero() }
                HboFocusButton("热门片库", Modifier.focusRequester(libraryFocus).onFocusChanged { libraryFocused = it.isFocused }.onPreviewKeyEvent { e ->
                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                        try { navHomeFocus.requestFocus() } catch (_: Exception) { }
                        true
                    } else false
                }, HboButtonStyle.Secondary) { openLibrary() }
            }
            if (featuredShows.size > 1) Row(Modifier.padding(top = TvHboTheme.SpaceLg).testTag("hero-dots"), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), verticalAlignment = Alignment.CenterVertically) {
                featuredShows.indices.forEach { i ->
                    Box(Modifier.width(if (i == featuredIndex) TvHboTheme.DotActiveWidth else TvHboTheme.DotInactiveWidth).height(TvHboTheme.DotHeight)
                        .clip(RoundedCornerShape(TvHboTheme.RadiusPill))
                        .background(if (i == featuredIndex) TvHboTheme.TextPrimary else TvHboTheme.TextTertiary.copy(alpha = .6f))
                        .testTag("hero-dot-$i"))
                }
            }
            if (continueShows.isNotEmpty()) {
                val continueKeys = continueShows.map { "home-continue-${it.id}" }
                val continueListState = rememberLazyListState()
                val continueBring = remember { BringIntoViewRequester() }
                var continueRowBounds by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
                val continueOnFocus = rememberRowFocus(choose, { continueRowBounds }, { homeViewport }, homeScrollState)
                RegisterFocusReveal(focusRevealRegistry, continueKeys) { key ->
                    val index = continueKeys.indexOf(key)
                    if (index >= 0) { continueListState.scrollToItem(index); continueBring.bringIntoView() }
                }
                Text("继续观看", color = TvHboTheme.TextPrimary, style = if (compact) TvHboTheme.CompactSectionTitle else TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceXl))
                LazyRow(state = continueListState, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
                    modifier = Modifier.padding(top = TvHboTheme.SpaceXs).height(if (compact) TvHboTheme.CompactContinueRowHeight else TvHboTheme.ContinueRowHeight).testTag("home-continue-row").onGloballyPositioned { continueRowBounds = it.fullBoundsInRoot() }.bringIntoViewRequester(continueBring)) {
                    items(continueShows) { item ->
                        val key = "home-continue-${item.id}"
                        HboContinueCard(item, continueProgress[item.id] ?: 0f, if (compact) TvHboTheme.CompactContinueCardWidth else TvHboTheme.ContinueCardWidth, "poster-$key",
                            onFocus = continueOnFocus, onClick = { openWithFocus(item, key) }, focusRequester = focusRequesterFor(key), modifier = navLeftModifier)
                    }
                }
            }
            val recentVisible = recentShows.take(20)
            val recentKeys = recentVisible.map { "home-recent-${it.id}" }
            val recentListState = rememberLazyListState()
            val recentBring = remember { BringIntoViewRequester() }
            var recentRowBounds by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
            val recentOnFocus = rememberRowFocus(choose, { recentRowBounds }, { homeViewport }, homeScrollState)
            RegisterFocusReveal(focusRevealRegistry, recentKeys) { key ->
                val index = recentKeys.indexOf(key)
                if (index >= 0) { recentListState.scrollToItem(index); recentBring.bringIntoView() }
            }
            Text(if (status.isNotBlank()) status else "热门影视", color = TvHboTheme.TextPrimary, style = if (compact) TvHboTheme.CompactSectionTitle else TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceMd))
            LazyRow(state = recentListState, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
                modifier = Modifier.padding(top = TvHboTheme.SpaceSm).height(if (compact) TvHboTheme.CompactRecentRowHeight else TvHboTheme.RecentRowHeight).onGloballyPositioned { recentRowBounds = it.fullBoundsInRoot() }.bringIntoViewRequester(recentBring)) {
                items(recentVisible) { item ->
                    val key = "home-recent-${item.id}"
                    HboPosterCard(item, if (compact) TvHboTheme.CompactPosterWidth else TvHboTheme.RecentPosterWidth, "poster-$key", onFocus = recentOnFocus, onClick = { openWithFocus(item, key) },
                        focusRequester = focusRequesterFor(key), meta = item.remarks.ifBlank { item.year }, modifier = navLeftModifier)
                }
            }
            listOf(1 to "电视剧", 2 to "电影", 3 to "动漫", 4 to "综艺").forEach { (type, title) ->
                val group = shelves[type].orEmpty()
                if (group.isNotEmpty()) key(type) {
                    HomeShelfRow(type, title, group, focusRevealRegistry, focusRequesterFor, openWithFocus, choose, compact, navLeftModifier, homeScrollState, { homeViewport })
                }
            }
        }
    }
}

@Composable private fun HomeShelfRow(
    type: Int, title: String, group: List<TvShow>, focusRevealRegistry: FocusRevealRegistry,
    focusRequesterFor: (String) -> FocusRequester, openWithFocus: (TvShow, String) -> Unit, choose: (TvShow) -> Unit, compact: Boolean = false,
    cardModifier: Modifier = Modifier,
    homeScrollState: androidx.compose.foundation.ScrollState? = null,
    viewport: () -> androidx.compose.ui.geometry.Rect = { androidx.compose.ui.geometry.Rect.Zero },
) {
    val visible = group.take(12)
    val rowKeys = visible.map { "home-shelf-$type-${it.id}" }
    val listState = rememberLazyListState()
    val bring = remember { BringIntoViewRequester() }
    var rowBounds by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
    val shelfOnFocus = if (homeScrollState != null) rememberRowFocus(choose, { rowBounds }, viewport, homeScrollState) else choose
    RegisterFocusReveal(focusRevealRegistry, rowKeys) { key ->
        val index = rowKeys.indexOf(key)
        if (index >= 0) { listState.scrollToItem(index); bring.bringIntoView() }
    }
    Text(title, color = TvHboTheme.TextPrimary, style = if (compact) TvHboTheme.CompactSectionTitle else TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceMd))
    LazyRow(state = listState, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
        modifier = Modifier.padding(top = TvHboTheme.SpaceSm).height(if (compact) TvHboTheme.CompactShelfRowHeight else TvHboTheme.ShelfRowHeight).onGloballyPositioned { rowBounds = it.fullBoundsInRoot() }.bringIntoViewRequester(bring)) {
        items(visible) { item ->
            val key = "home-shelf-$type-${item.id}"
            HboPosterCard(item, if (compact) TvHboTheme.CompactPosterWidth else TvHboTheme.ShelfPosterWidth, "poster-$key", onFocus = shelfOnFocus, onClick = { openWithFocus(item, key) },
                focusRequester = focusRequesterFor(key), meta = item.remarks.ifBlank { item.year }, modifier = cardModifier)
        }
    }
}

@Composable private fun HboShelfGrid(
    shows: List<TvShow>, status: String, openWithFocus: (TvShow, String) -> Unit,
    focusRequesterFor: (String) -> FocusRequester, focusRevealRegistry: FocusRevealRegistry,
    focusPrefix: String, loadMore: () -> Unit, columns: Int = 4,
    focusFirstPending: Boolean = false, onFirstFocused: () -> Unit = {},
    focusIndex: Int? = null, onFocusIndexFocused: () -> Unit = {},
    enterFromY: Float = 0f, enterSeq: Int = 0, onEnterHandled: () -> Unit = {},
    onResultFocused: (Int, Int) -> Unit = { _, _ -> },
    onLeftFromFirstColumn: (() -> Unit)? = null,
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
        val horizontalPadding = TvHboTheme.SpaceXs
        val gap = TvHboTheme.SpaceSm
        val cellWidth = (maxWidth - horizontalPadding * 2 - TvHboTheme.FocusClipPadding - gap * (columns - 1)) / columns.toFloat()
        LaunchedEffect(enterSeq) {
            if (enterSeq <= 0) return@LaunchedEffect
            if (shows.isNotEmpty()) {
                // 从屏幕键盘任意一行按右进入结果：统一落到第 1 张（index 0）。
                // 旧实现按 enterFromY 找纵向最近项，会落到第一行最右一张并被裁切。
                val target = 0
                gridState.scrollToItem(target)
                if (focusRequesterFor(gridKeys[target]).requestFocusWithRetry(40)) onResultFocused(target, target % columns)
            }
            onEnterHandled()
        }
        Column(Modifier.fillMaxSize()) {
            if (status.isNotBlank()) Text(status, color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall, modifier = Modifier.padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceXs))
            LazyVerticalGrid(state = gridState, columns = GridCells.Fixed(columns),
                contentPadding = PaddingValues(
                    start = horizontalPadding,
                    end = horizontalPadding + TvHboTheme.FocusClipPadding,
                    top = TvHboTheme.SpaceSm,
                    bottom = TvHboTheme.SpaceSm,
                ),
                horizontalArrangement = Arrangement.spacedBy(gap), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd),
                modifier = Modifier.fillMaxSize().testTag("shelf-grid-$focusPrefix").onGloballyPositioned { gridTop = it.positionInRoot().y }) {
                itemsIndexed(shows) { index, show ->
                    val key = "$focusPrefix-${show.id}"
                    val cardModifier = if (onLeftFromFirstColumn != null && index % columns == 0) Modifier.onPreviewKeyEvent { e ->
                        if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                            onLeftFromFirstColumn(); true
                        } else false
                    } else Modifier
                    HboPosterCard(show, cellWidth, "poster-$key", onFocus = { onResultFocused(index, index % columns) },
                        onClick = { openWithFocus(show, key) }, focusRequester = focusRequesterFor(key), meta = show.remarks.ifBlank { show.year }, modifier = cardModifier)
                }
                item(span = { GridItemSpan(maxLineSpan) }) {
                    if (shows.isNotEmpty()) HboFocusButton("加载更多", Modifier.fillMaxWidth().onFocusChanged { if (it.isFocused) onResultFocused(-1, -1) }, HboButtonStyle.Secondary, compact = true) { loadMore() }
                }
                if (shows.isEmpty() && status.isBlank()) item { Text("暂无内容", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall) }
            }
        }
    }
}
