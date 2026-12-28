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
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private val Night = TvHboTheme.Background
private val Panel = TvHboTheme.Surface
private val Gold = TvHboTheme.Accent
private val GreenAccent = TvHboTheme.Accent
private val Ink = TvHboTheme.TextPrimary
private val Muted = TvHboTheme.TextSecondary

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
        TvRepository.migrateSoftwareDecodingToHardwareByDefault(prefs)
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

private fun PlaybackAttempt.logToLogcat(result: String) {
    log(result)?.let { Log.i("TvPlayback", it) }
}

@SuppressLint("UnsafeOptInUsageError")
@Composable internal fun TvApp(
    data: TvDataSource,
    syncIntervalMs: Long = 5_000L,
    controlsAutoHideMs: Long = 5_000L,
    startupTimeoutMs: Long = 10_000L,
    firstFrameTimeoutMs: Long = 5_000L,
    account: TvAccountService? = null,
    accountSyncIntervalMs: Long = TvProgress.SYNC_INTERVAL_MS,
) {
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
    val preferences = remember { context.getSharedPreferences("TvComposeActivity", android.content.Context.MODE_PRIVATE) }
    val accountService = remember(account, preferences) {
        account ?: TvAccountManager(preferences) { TvApiClient(tvApiBaseFromAddress(data.address()), data.apiKey()) }
    }
    val softwareKeyboard = LocalSoftwareKeyboardController.current
    val imeVisible = WindowInsets.ime.getBottom(outerDensity) > 0

    var accountUser by remember { mutableStateOf(accountService.currentUser()) }
    var accountUsername by remember { mutableStateOf("") }
    var accountPassword by remember { mutableStateOf("") }
    var accountField by remember { mutableStateOf(AccountField.USERNAME) }
    var accountShift by remember { mutableStateOf(false) }
    var accountLoading by remember { mutableStateOf(false) }
    var accountError by remember { mutableStateOf("") }
    val accountSessionInvalidationCallback: () -> Unit = remember(accountService) {
        {
            val update = { accountUser = accountService.currentUser() }
            if (Looper.myLooper() == Looper.getMainLooper()) update()
            else Handler(Looper.getMainLooper()).post(update)
            Unit
        }
    }
    DisposableEffect(accountService, accountSessionInvalidationCallback) {
        accountService.setSessionInvalidatedListener(accountSessionInvalidationCallback)
        onDispose { accountService.setSessionInvalidatedListener { } }
    }
    val accountUsernameFocus = remember { FocusRequester() }
    val accountPasswordFocus = remember { FocusRequester() }
    val accountLoginFocus = remember { FocusRequester() }

    var page by remember { mutableStateOf("首页") }
    var netflixRegion by remember { mutableStateOf("GLOBAL") }
    var netflixType by remember { mutableStateOf("tv") }
    var netflixData by remember { mutableStateOf<TvNetflixTop10?>(null) }
    var netflixStatus by remember { mutableStateOf("") }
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
    var detailProgress by remember { mutableStateOf<TvResolvedProgress?>(null) }
    var selectedLine by remember { mutableStateOf("") }
    var userPickedDetailLine by remember { mutableStateOf(false) }
    var showPlaybackMenu by remember { mutableStateOf(false) }
    var lineOptions by remember { mutableStateOf(emptyList<String>()) }
    var lineDialogOpen by remember { mutableStateOf(false) }
    var lineDialogLoading by remember { mutableStateOf(false) }
    var lineDialogLines by remember { mutableStateOf(emptyList<TvLine>()) }
    var lineDialogEpisodeIdx by remember { mutableIntStateOf(-1) }
    var controlsVisible by remember { mutableStateOf(true) }
    var fullScreen by remember { mutableStateOf(true) }
    var progressFocused by remember { mutableStateOf(false) }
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
    val focus = remember { FocusCoordinator() }
    focus.registerHeroRequester("home-hero-watch", homeWatchFocus)
    var lastHomeBackAt by remember { mutableLongStateOf(0L) }
    var speed by remember { mutableStateOf(data.speed()) }
    var settingsOpen by remember { mutableStateOf(false) }
    var settingsError by remember { mutableStateOf("") }
    var addressField by remember { mutableStateOf(data.address()) }
    var keyField by remember { mutableStateOf(data.apiKeyField()) }
    var pageNumber by remember { mutableIntStateOf(1) }
    var pageCount by remember { mutableIntStateOf(0) }
    var searchHasMore by remember { mutableStateOf(false) }
    var searchLoadingMore by remember { mutableStateOf(false) }
    var catalogHasMore by remember { mutableStateOf(true) }
    var catalogLoadingMore by remember { mutableStateOf(false) }
    var catalogPendingFocusIndex by remember { mutableStateOf<Int?>(null) }
    var lastPlayerControlKey by remember { mutableStateOf<String?>(null) }
    var carouselAreaFocused by remember { mutableStateOf(false) }
    var carouselKeyTick by remember { mutableIntStateOf(0) }
    var favoriteIds by remember { mutableStateOf(data.favorites().map { it.showId }.toSet()) }
    var relatedShows by remember { mutableStateOf(emptyList<TvShow>()) }

    val playback = remember(data) {
        val host = object : PlaybackHost {
            override fun currentShow(): TvShow? = selected
            override fun currentDetail(): TvShowDetail? = detail
            override fun isPlaybackPage(): Boolean = page == "播放"
            override fun onPlaybackScreen() {
                if (page != "播放") lastPlayerControlKey = null
                page = "播放"; controlsVisible = true; fullScreen = true
            }
            override fun onControlsShown() { controlsVisible = true }
            override fun onSelectedLineChanged(lineName: String) { selectedLine = lineName }
            override fun onStatusChanged(message: String) { status = message }
            override fun onToast(message: String) {
                if (Looper.myLooper() == Looper.getMainLooper()) Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
                else Handler(Looper.getMainLooper()).post { Toast.makeText(context, message, Toast.LENGTH_SHORT).show() }
            }
            override fun onAccountSessionInvalidated() { accountSessionInvalidationCallback() }
        }
        PlaybackCoordinator(
            scope = scope, context = context, data = data, host = host,
            speedProvider = { speed }, startupTimeoutMs = startupTimeoutMs,
            firstFrameTimeoutMs = firstFrameTimeoutMs, syncIntervalMs = syncIntervalMs,
            account = accountService, accountSyncIntervalMs = accountSyncIntervalMs,
        )
    }
    val playbackUi = playback.uiState

    fun reportProgress() = playback.reportProgress()
    fun exitPlayback() {
        playback.exitPlayback()
        lastPlayerControlKey = null
        selected?.let { s -> detailProgress = TvAccountRules.resolveProgress(data.history().firstOrNull { it.showId == s.id }, null) }
        page = "详情"
    }

    fun refreshHistory() {
        val history = data.history()
        continueShows = history.map { it.asShow() }
        continueProgress = history.associate { record ->
            record.showId to if (record.durationMs > 0L) (record.positionMs.toFloat() / record.durationMs) else 0f
        }
    }

    fun switchFeatured(delta: Int) {
        if (featuredShows.isEmpty()) return
        val size = featuredShows.size
        val next = ((featuredIndex + delta) % size + size) % size
        featuredIndex = next
        featured = featuredShows[next]
    }

    fun loadNetflixTop10() {
        netflixStatus = "正在加载…"
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { data.netflixTop10() }
                netflixData = result
                netflixStatus = if (result.available) "" else "本周榜单暂未同步"
            } catch (e: Exception) {
                netflixStatus = "周榜加载失败：${e.message ?: "网络异常"}"
            }
        }
    }

    LaunchedEffect(page) {
        if (page == "Netflix 周榜" && netflixData == null) loadNetflixTop10()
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
                val firstDedup = first.shows.distinctBy { it.id }
                val shelvesDedup = loaded.mapValues { (_, list) -> list.distinctBy { it.id } }
                shows = firstDedup
                recentShows = firstDedup
                if (first.categories.isNotEmpty()) categories = first.categories
                status = if (firstDedup.isEmpty()) "未获取到内容，请检查接口地址与密钥" else ""
                categoryShelves = shelvesDedup
                val hero = (loaded[1].orEmpty() + loaded[2].orEmpty()).distinctBy { it.id }
                    .sortedByDescending { if (it.backdrop.isNotBlank()) 1 else 0 }
                    .take(10).ifEmpty { firstDedup.take(10) }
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
        if (nextPage && (!catalogHasMore || catalogLoadingMore)) return
        val targetPage = if (nextPage) pageNumber + 1 else 1
        if (!nextPage) {
            catalogPendingFocusIndex = null
            catalogHasMore = true
        } else {
            catalogLoadingMore = true
        }
        status = "正在加载…"
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { if (q.isNotBlank()) data.search(q, targetPage) else data.list(typeId, targetPage, q) }
                if (result.categories.isNotEmpty()) categories = result.categories
                val previous = shows
                val previousIds = previous.map { it.id }.toHashSet()
                val freshItems = result.shows.filter { it.id !in previousIds }
                shows = if (nextPage) previous + freshItems else result.shows.distinctBy { it.id }
                pageNumber = targetPage
                pageCount = result.pageCount
                catalogHasMore = when {
                    !nextPage && result.shows.isEmpty() -> false
                    nextPage && freshItems.isEmpty() -> catalogHasMore
                    result.pageCount > 0 -> targetPage < result.pageCount
                    else -> result.shows.size >= (result.limit.takeIf { it > 0 } ?: 20)
                }
                status = when {
                    shows.isEmpty() && q.isNotBlank() -> "未找到相关影视"
                    shows.isEmpty() -> "暂无内容"
                    else -> ""
                }
                if (nextPage && freshItems.isNotEmpty()) catalogPendingFocusIndex = previous.size
            } catch (e: Exception) {
                status = "加载失败：${e.message ?: "网络连接异常"}，请重试或检查网络设置"
            } finally {
                catalogLoadingMore = false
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
        if (nextPage && (!searchHasMore || searchLoadingMore)) return
        val targetPage = if (nextPage) pageNumber + 1 else 1
        if (!nextPage) {
            searchFocusPending = false
            searchPendingFocusIndex = null
            searchFocusInResults = false
            searchFocusedColumn = -1
        } else {
            searchLoadingMore = true
        }
        val q = query.trim()
        val typeId = searchCategory
        val requestId = ++searchRequestSeq
        status = "正在加载…"
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { data.search(q, targetPage, typeId) }
                if (requestId != searchRequestSeq || page != "搜索") return@launch
                if (result.categories.isNotEmpty()) categories = result.categories
                val previous = shows
                val previousSize = previous.size
                val previousIds = previous.map { it.id }.toHashSet()
                val freshItems = result.shows.filter { it.id !in previousIds }
                shows = if (nextPage) previous + freshItems else result.shows
                pageNumber = targetPage
                pageCount = result.pageCount
                val serverCount = result.serverShowsCount
                searchHasMore = when {
                    result.pageCount > 0 -> targetPage < result.pageCount && serverCount > 0
                    else -> serverCount > 0 && serverCount >= (result.limit.takeIf { it > 0 } ?: 20)
                }
                status = if (shows.isEmpty()) "未找到相关影视" else ""
                if (!nextPage) {
                    if (autoFocusResult && shows.isNotEmpty()) searchFocusPending = true
                    if (shows.isEmpty()) searchFocusInResults = false
                } else if (freshItems.isNotEmpty()) {
                    searchPendingFocusIndex = previousSize
                }
            } catch (e: Exception) {
                if (requestId != searchRequestSeq || page != "搜索") return@launch
                status = "加载失败：${e.message ?: "网络连接异常"}，请重试或检查网络设置"
            } finally {
                if (requestId == searchRequestSeq) searchLoadingMore = false
            }
        }
    }

    fun openShowInternal(show: TvShow) {
        detailReturnPage = when {
            page == "详情" -> detailReturnPage
            page in listOf("首页", "片库", "搜索", "Netflix 周榜", "观看记录", "我的收藏") -> page
            else -> "首页"
        }
        selected = show
        detail = null
        relatedShows = emptyList()
        favoriteIds = data.favorites().map { it.showId }.toSet()
        detailProgress = TvAccountRules.resolveProgress(data.history().firstOrNull { it.showId == show.id }, null)
        page = "详情"
        selectedLine = ""
        userPickedDetailLine = false
        playback.resetForDetail()
        lineDialogLines = emptyList()
        lineDialogLoading = false
        lineDialogEpisodeIdx = -1
        status = ""
        scope.launch {
            try {
                val loaded = withContext(Dispatchers.IO) { data.detail(show.id) }
                if (page != "详情" || selected?.id != show.id) return@launch
                detail = loaded
                selected = loaded.show
                val localRecord = data.history().firstOrNull { it.showId == show.id }
                val lastPlayedLine = data.lastLine(show.id) ?: localRecord?.line
                selectedLine = loaded.lines.firstOrNull { it.name == lastPlayedLine }?.name
                    ?: (loaded.lines.firstOrNull { it.name == "默认" } ?: loaded.lines.firstOrNull())?.name.orEmpty()
                status = if (loaded.lines.isEmpty()) "暂无可播放线路" else ""
                val remoteRecord = if (accountService.isLoggedIn()) {
                    val fetched = withContext(Dispatchers.IO) {
                        runCatching { accountService.fetchProgress(show.id) }
                    }
                    // 进度接口返回 401 时，服务层会静默清 token；同步清掉页面状态，
                    // 否则账号页仍显示旧用户名，用户必须重启应用才能重新登录。
                    if (accountService.currentUser() == null) {
                        accountUser = null
                        accountUsername = ""
                        accountPassword = ""
                    }
                    fetched.getOrNull()
                } else null
                // 远端请求耗时期间本地进度可能已更新，重新读取最新本地记录再合并。
                val latestLocal = data.history().firstOrNull { it.showId == show.id }
                val resolved = TvAccountRules.resolveProgress(latestLocal, remoteRecord)
                if (selected?.id == show.id) detailProgress = resolved
                val detailTypeId = loaded.show.raw.optInt("type_id", 0)
                val related = if (detailTypeId > 0) {
                    try {
                        withContext(Dispatchers.IO) { data.list(detailTypeId, 1, "") }.shows
                            .filter { it.id != loaded.show.id }
                            .distinctBy { it.id }
                            .take(12)
                    } catch (_: Exception) { emptyList() }
                } else emptyList()
                if (selected?.id == show.id && page == "详情") relatedShows = related
                val defaultLine = loaded.lines.firstOrNull { it.name == "默认" } ?: loaded.lines.firstOrNull()
                val historyIdx = localRecord?.episodeIndex
                val currentEp = defaultLine?.episodes?.firstOrNull { it.index == historyIdx } ?: defaultLine?.episodes?.firstOrNull()
                if (currentEp != null) playback.prefetchUrl(currentEp.url)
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

    fun startEpisode(episode: TvEpisode, lineName: String, resumeAtMs: Long? = null, autoFailover: Boolean = false, manualLine: Boolean = false) =
        playback.startEpisode(episode, lineName, resumeAtMs, autoFailover, manualLine)

    fun handleAccountAction(action: AccountAction) {
        when (action) {
            is AccountAction.Append -> if (!accountLoading && accountUser == null) {
                if (accountField == AccountField.USERNAME) {
                    if (accountUsername.length < 64) accountUsername += action.text
                } else if (accountPassword.length < 128) {
                    accountPassword += action.text
                }
            }
            AccountAction.Backspace -> {
                if (accountField == AccountField.USERNAME) accountUsername = accountUsername.dropLast(1)
                else accountPassword = accountPassword.dropLast(1)
            }
            AccountAction.ClearField -> {
                if (accountField == AccountField.USERNAME) accountUsername = ""
                else accountPassword = ""
            }
            is AccountAction.SelectField -> {
                accountField = action.field
                accountError = ""
            }
            AccountAction.ToggleShift -> accountShift = !accountShift
            AccountAction.Submit -> {
                if (!accountLoading) {
                    val submittedUser = accountUsername.trim()
                    val submittedPassword = accountPassword
                    if (submittedUser.isEmpty() || submittedPassword.isEmpty()) {
                        accountError = "请输入账号和密码"
                    } else {
                        accountPassword = ""
                        accountLoading = true
                        accountError = ""
                        scope.launch {
                            try {
                                val logged = withContext(Dispatchers.IO) { accountService.login(submittedUser, submittedPassword) }
                                accountUser = logged
                                accountError = ""
                            } catch (e: TvAuthException) {
                                accountError = e.message ?: "登录失败，请稍后重试"
                            } catch (_: Exception) {
                                accountError = "登录失败，请稍后重试"
                            } finally {
                                accountLoading = false
                            }
                        }
                    }
                }
            }
            AccountAction.Logout -> if (!accountLoading) {
                accountLoading = true
                accountError = ""
                scope.launch {
                    withContext(Dispatchers.IO) { accountService.logout() }
                    accountUser = null
                    accountUsername = ""
                    accountPassword = ""
                    accountLoading = false
                    accountError = ""
                }
            }
        }
    }

    fun episodeAt(offset: Int): TvEpisode? = playback.episodeAt(offset)

    fun closePlaybackMenu(returnFocus: Boolean = true) {
        showPlaybackMenu = false
        playbackMenuReturnPending = returnFocus
    }

    fun openLineDialog() {
        val show = selected ?: return
        val epIdx = if (playback.uiState.episodeIndex >= 0) playback.uiState.episodeIndex else data.history().firstOrNull { it.showId == show.id }?.episodeIndex ?: 0
        val fallback = detail?.lines.orEmpty().filter { it.episodes.any { ep -> ep.index == epIdx } }.ifEmpty { detail?.lines.orEmpty() }
        val initial = playback.linesForEpisode(epIdx).ifEmpty { fallback }
        lineDialogEpisodeIdx = epIdx
        lineDialogLines = initial
        lineOptions = initial.map { it.name }
        lineDialogLoading = true
        lineDialogOpen = true
        scope.launch {
            try {
                val converted = playback.loadRemoteLines(show.id, epIdx)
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
        playback.selectManualLine(name, lineDialogLines, lineDialogEpisodeIdx)
    }

    fun switchDecodeMode(next: Boolean) = playback.selectDecodeMode(next)

    LaunchedEffect(Unit) { loadHome() }
    LaunchedEffect(accountService) {
        if (accountService.isLoggedIn()) {
            val restored = withContext(Dispatchers.IO) { accountService.restoreSession() }
            accountUser = restored
            if (restored == null) {
                accountUsername = ""
                accountPassword = ""
            }
        }
    }
    LaunchedEffect(page) {
        if (page == "登录账号") {
            delay(60)
            if (accountUser == null) runCatching { accountUsernameFocus.requestFocus() }
        }
    }
    // 轮播计时：启动自动聚焦不算按键照常 6s；焦点在轮播区域内每按一次键暂停并重计 10s，
    // 连续 10s 无按键恢复后再从 0 计 6s 切下一张；焦点离开轮播区域立即恢复 6s 计时。
    LaunchedEffect(page, featuredShows) {
        if (page != "首页" || featuredShows.size <= 1) return@LaunchedEffect
        var pausedByKey = false
        var lastKeyTick = carouselKeyTick
        while (true) {
            if (pausedByKey) {
                if (!carouselAreaFocused) {
                    pausedByKey = false
                    continue
                }
                val resumed = withTimeoutOrNull(10_000L) {
                    snapshotFlow { carouselKeyTick to carouselAreaFocused }.first { (tick, focused) -> !focused || tick != lastKeyTick }
                }
                if (resumed == null) {
                    pausedByKey = false
                    continue
                }
                if (resumed.second) {
                    // 用户又按键了：保持暂停并重新计 10s。
                    lastKeyTick = resumed.first
                    continue
                }
                pausedByKey = false
                continue
            }
            val pressed = withTimeoutOrNull(6_000L) {
                snapshotFlow { carouselKeyTick to carouselAreaFocused }.first { (tick, focused) -> focused && tick != lastKeyTick }
            }
            if (pressed != null) {
                lastKeyTick = pressed.first
                pausedByKey = true
                continue
            }
            if (page == "首页" && featuredShows.isNotEmpty()) {
                val next = (featuredIndex + 1) % featuredShows.size
                featuredIndex = next
                featured = featuredShows[next]
            }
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
    LaunchedEffect(page, controlsVisible, playbackUi.hasPlayer, playbackUi.error, playbackUi.failureReturnToLinePicker) {
        if (page != "播放") return@LaunchedEffect
        val st = playback.uiState
        when {
            st.error == exhaustedPlaybackStatus() && st.failureReturnToLinePicker -> {
                delay(80)
                linePickerFocus.requestFocusWithRetry()
            }
            !st.hasPlayer && st.error.isNotBlank() -> {
                delay(60)
                retryFocus.requestFocusWithRetry()
            }
            controlsVisible -> {
                val targetReq = when (lastPlayerControlKey) {
                    null, "play-pause" -> playPauseFocus
                    "lines" -> linePickerFocus
                    "menu" -> playbackMenuFocus
                    else -> focus.requesterFor("player-control-$lastPlayerControlKey")
                }
                if (!targetReq.requestFocusWithRetry(attempts = 12)) playPauseFocus.requestFocusWithRetry()
            }
            st.hasPlayer -> playerScreenFocus.requestFocusWithRetry()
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
        val playbackLine = playback.uiState.line
        val playbackLineKey = playback.uiState.lineKey
        val defaultActive = playbackLine == "默认" || playbackLineKey == "默认"
        val defaultKey = lineDialogLines.firstOrNull { it.originDefault }?.lineKey
        val target = lineDialogLines.firstOrNull {
            it.name == playbackLine || (playbackLineKey.isNotBlank() && it.lineKey == playbackLineKey)
        }?.name ?: (if (defaultActive && defaultKey != null) lineDialogLines.firstOrNull { it.lineKey == defaultKey }?.name else null)
            ?: lineDialogLines.firstOrNull { it.name == selectedLine }?.name ?: lineDialogLines.first().name
        delay(60)
        focus.lineRequesterFor(target).requestFocusWithRetry()
    }
    LaunchedEffect(playbackUi.hasPlayer, playbackUi.isPlaying, controlsVisible, controlInteractionTick, showPlaybackMenu, lineDialogOpen, settingsOpen) {
        val st = playback.uiState
        if (!st.hasPlayer || !st.isPlaying || !controlsVisible || controlsAutoHideMs <= 0L) return@LaunchedEffect
        if (showPlaybackMenu || lineDialogOpen || settingsOpen) return@LaunchedEffect
        delay(controlsAutoHideMs)
        if (playback.uiState.isPlaying && controlsVisible && !showPlaybackMenu && !lineDialogOpen && !settingsOpen) {
            controlsVisible = false
            fullScreen = true
        }
    }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE -> playback.onLifecyclePause()
                Lifecycle.Event.ON_STOP -> playback.onLifecycleStop()
                Lifecycle.Event.ON_START -> playback.onLifecycleStart()
                Lifecycle.Event.ON_RESUME -> playback.onLifecycleResume()
                else -> { }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    DisposableEffect(Unit) { onDispose { playback.release() } }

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
                    scope.launch { focus.restoreFocus(restoreKey, { page == restorePage }) }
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
                    when {
                        key == KeyEvent.KEYCODE_BACK && page == "搜索" && searchInputFocused && imeVisible -> {
                            softwareKeyboard?.hide(); true
                        }
                        key == KeyEvent.KEYCODE_ESCAPE || key == KeyEvent.KEYCODE_BACK -> { navigateBack(); true }
                        page == "播放" && !controlsVisible -> when (key) {
                            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
                            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> { playback.togglePlayPause(); controlsVisible = true; fullScreen = true; true }
                            KeyEvent.KEYCODE_DPAD_LEFT -> {
                                playback.seekBack(); playback.reportProgress(); controlsVisible = true; fullScreen = true; true
                            }
                            KeyEvent.KEYCODE_DPAD_RIGHT -> {
                                playback.seekForward(); playback.reportProgress(); controlsVisible = true; fullScreen = true; true
                            }
                            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MENU -> {
                                controlsVisible = true; fullScreen = true; true
                            }
                            else -> false
                        }
                        page == "首页" && homeConfirmAfterBack && key in setOf(
                            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER
                        ) -> {
                            homeConfirmAfterBack = false
                            val show = featured ?: featuredShows.firstOrNull()
                            if (show != null) { openShowWithFocus(show, "home-hero-watch"); true } else false
                        }
                        else -> when (tvKeyAction(key, playbackUi.isPlaying, expanded, controlsVisible, progressFocused, onPlaybackScreen = page == "播放")) {
                            TvKeyAction.OPEN_PLAYBACK_MENU -> { showPlaybackMenu = true; playbackMenuReturnPending = false; true }
                            TvKeyAction.SEEK_BACK -> { playback.seekBack(); playback.reportProgress(); true }
                            TvKeyAction.SEEK_FORWARD -> { playback.seekForward(); playback.reportProgress(); true }
                            TvKeyAction.TOGGLE_PLAY_PAUSE -> {
                                playback.togglePlayPause()
                                controlsVisible = true
                                true
                            }
                            TvKeyAction.NONE -> false
                        }
                    }
                }
            }) {
            when {
                page == "播放" -> PlayerPage(
                    ui = PlayerUiState(
                        playback = playbackUi,
                        controlsVisible = controlsVisible,
                        fullScreen = fullScreen,
                        progressFocused = progressFocused,
                        speed = speed,
                        compactUi = compactUi,
                        title = selected?.title ?: "播放",
                    ),
                    onAction = { action ->
                        when (action) {
                            PlayerAction.Exit -> exitPlayback()
                            PlayerAction.TogglePlayPause -> if (playbackUi.isPlaying) playback.pauseAndReport() else playback.play()
                            PlayerAction.PreviousEpisode -> playback.episodeAt(-1)?.let { startEpisode(it, playbackUi.line) }
                            PlayerAction.NextEpisode -> playback.episodeAt(1)?.let { startEpisode(it, playbackUi.line) }
                            PlayerAction.OpenLines -> openLineDialog()
                            PlayerAction.CycleSpeed -> {
                                val idx = SPEED_OPTIONS.indexOf(speed)
                                val next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.size]
                                speed = next; data.saveSpeed(next); playback.setSpeed(next)
                            }
                            PlayerAction.OpenMenu -> { showPlaybackMenu = true; playbackMenuReturnPending = false }
                            PlayerAction.ToggleFullscreen -> fullScreen = !fullScreen
                            is PlayerAction.SeekToFraction -> {
                                if (playbackUi.durationMs > 0L) {
                                    val target = (playbackUi.durationMs * action.fraction).toLong()
                                    playback.seekTo(target)
                                    playback.reportProgress()
                                }
                            }
                            PlayerAction.SeekBackGesture -> { playback.seekBack(); controlsVisible = true }
                            PlayerAction.SeekForwardGesture -> { playback.seekForward(); controlsVisible = true }
                            is PlayerAction.ControlsVisible -> controlsVisible = action.visible
                            is PlayerAction.ProgressFocusChanged -> progressFocused = action.focused
                            PlayerAction.Retry -> if (!playback.retryCurrent()) status = "请重新选择剧集"
                        }
                    },
                    playerScreenFocus = playerScreenFocus,
                    playPauseFocus = playPauseFocus,
                    linePickerFocus = linePickerFocus,
                    playbackMenuFocus = playbackMenuFocus,
                    retryFocus = retryFocus,
                    playerViewFactory = { p -> playback.createPlayerView(p) },
                    controlFocusRequester = { key ->
                        when (key) {
                            "play-pause" -> playPauseFocus
                            "lines" -> linePickerFocus
                            "menu" -> playbackMenuFocus
                            else -> focus.requesterFor("player-control-$key")
                        }
                    },
                    onControlFocused = { key -> lastPlayerControlKey = key; controlInteractionTick += 1 },
                )
                page == "观看记录" -> TvWatchHistoryPage(
                    records = data.history(),
                    onContinue = { record -> openShow(record.asShow()) },
                )
                page == "我的收藏" -> TvFavoritesPage(
                    records = data.favorites(),
                    onOpen = { fav ->
                        openShow(TvShow(fav.showId, fav.title, fav.poster, "", "", "", "", org.json.JSONObject()))
                    },
                )
                page == "详情" -> DetailPage(
                    state = DetailUiState(
                        show = selected,
                        detail = detail,
                        selectedLine = selectedLine,
                        currentEpisodeIdx = playbackUi.episodeIndex,
                        currentLine = playbackUi.line,
                        status = status,
                        lineDialogOpen = lineDialogOpen,
                        historyRecord = selected?.let { s -> data.history().firstOrNull { it.showId == s.id } },
                        resolvedProgress = detailProgress,
                        isFavorite = selected?.let { s -> favoriteIds.contains(s.id) } ?: false,
                        relatedShows = relatedShows,
                    ),
                    onAction = { action ->
                        when (action) {
                            DetailAction.StartPrimary -> {
                                val line = detail?.lines?.firstOrNull { it.name == selectedLine } ?: detail?.lines?.firstOrNull()
                                val ep = line?.episodes?.firstOrNull()
                                if (line != null && ep != null) startEpisode(ep, line.name, manualLine = userPickedDetailLine) else status = "暂无可播放线路"
                            }
                            DetailAction.ContinueWatching -> {
                                val s = selected
                                val historyRecord = s?.let { st -> data.history().firstOrNull { it.showId == st.id } }
                                // 退出播放器后本地可能刚保存了新进度，优先采用最新本地进度而非旧快照。
                                val resolved = if (historyRecord != null && (detailProgress == null || historyRecord.updatedAt >= detailProgress!!.updatedAtMs)) {
                                    TvAccountRules.resolveProgress(historyRecord, null)
                                } else detailProgress
                                val lineByLocalRule = detail?.lines?.firstOrNull { it.name == historyRecord?.line }
                                    ?: detail?.lines?.firstOrNull { it.name == selectedLine }
                                    ?: detail?.lines?.firstOrNull()
                                if (resolved != null && lineByLocalRule != null) {
                                    val ep = lineByLocalRule.episodes.firstOrNull { it.index == resolved.idx }
                                        ?: lineByLocalRule.episodes.firstOrNull { it.label == historyRecord?.episodeLabel }
                                        ?: lineByLocalRule.episodes.firstOrNull()
                                    if (ep != null) startEpisode(ep, lineByLocalRule.name, resolved.positionMs)
                                    else status = "暂无可播放线路"
                                } else if (historyRecord != null) {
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
                            is DetailAction.SelectLine -> { userPickedDetailLine = true; selectedLine = action.lineName }
                            is DetailAction.SelectEpisode -> startEpisode(action.episode, selectedLine, manualLine = userPickedDetailLine)
                            DetailAction.OpenSynopsis -> synopsisOpen = true
                            DetailAction.OpenLineDialog -> openLineDialog()
                            DetailAction.ToggleFavorite -> {
                                val target = detail?.show ?: selected
                                if (target != null) {
                                    data.toggleFavorite(target.id, target.title, target.poster)
                                    favoriteIds = data.favorites().map { it.showId }.toSet()
                                }
                            }
                            is DetailAction.OpenRelated -> openShow(action.show)
                        }
                    },
                    detailStartFocus = detailStartFocus,
                    relatedFocusRequester = { id -> focus.requesterFor("detail-related-focus-$id") },
                )
                page == "Netflix 周榜" -> TvNetflixPage(
                    state = TvNetflixPageState(
                        region = netflixRegion,
                        type = netflixType,
                        periodLabel = netflixData?.periodLabel.orEmpty(),
                        items = netflixData?.items(netflixRegion, netflixType).orEmpty(),
                        status = netflixStatus,
                    ),
                    onAction = { action ->
                        when (action) {
                            is NetflixPageAction.SelectRegion -> netflixRegion = action.code
                            is NetflixPageAction.SelectType -> netflixType = action.type
                            is NetflixPageAction.OpenShow -> openShowWithFocus(action.show, action.focusKey)
                            is NetflixPageAction.Unavailable -> Toast.makeText(context, "该片暂无阿噗片源", Toast.LENGTH_SHORT).show()
                        }
                    },
                )
                page == "搜索" -> SearchPage(
                    state = SearchUiState(
                        query = query,
                        category = searchCategory,
                        shows = shows,
                        status = status,
                        focusFirstPending = searchFocusPending,
                        focusInResults = searchFocusInResults,
                        focusedColumn = searchFocusedColumn,
                        inputFocused = searchInputFocused,
                        pendingFocusIndex = searchPendingFocusIndex,
                        enterY = searchEnterY,
                        enterSeq = searchEnterSeq,
                        hasMore = searchHasMore,
                    ),
                    onAction = { action ->
                        when (action) {
                            is SearchAction.UpdateQuery -> query = action.query
                            is SearchAction.Append -> query += action.text
                            SearchAction.Backspace -> query = query.dropLast(1)
                            SearchAction.Clear -> { query = ""; shows = emptyList(); status = "" }
                            is SearchAction.SelectCategory -> {
                                searchCategory = action.typeId
                                if (action.typeId == null) query = ""
                                runSearch()
                            }
                            SearchAction.Submit -> runSearch()
                            SearchAction.LoadMore -> runSearch(true)
                            is SearchAction.EnterResults -> { searchEnterY = action.y; searchEnterSeq += 1 }
                            is SearchAction.InputFocusChanged -> searchInputFocused = action.focused
                            is SearchAction.OpenShow -> openShowWithFocus(action.show, action.focusKey)
                            SearchAction.FirstFocused -> { searchFocusPending = false; searchFocusInResults = true; searchFocusedColumn = 0 }
                            SearchAction.PendingIndexFocused -> {
                                searchPendingFocusIndex?.let { idx -> searchFocusInResults = true; searchFocusedColumn = idx % 4 }
                                searchPendingFocusIndex = null
                            }
                            SearchAction.EnterHandled -> searchFocusPending = false
                            is SearchAction.ResultFocused -> { searchFocusInResults = true; searchFocusedColumn = action.column }
                            SearchAction.LeftFromFirstColumn -> {
                                searchFocusInResults = false
                                searchFocusedColumn = -1
                                try { searchKeyboardFocus.requestFocus() } catch (_: Exception) { }
                            }
                        }
                    },
                    focusRequesterFor = { key -> focus.requesterFor(key) },
                    focusRevealRegistry = focus.revealRegistry,
                    keyboardFocus = searchKeyboardFocus,
                    inputFocus = searchInputFocus,
                )
                page == "片库" -> CatalogPage(
                    state = CatalogUiState(
                        activeType = activeType,
                        categories = categories,
                        shows = shows,
                        status = status,
                        focusFirstPending = shelfFocusPending,
                        hasMore = catalogHasMore,
                        pendingFocusIndex = catalogPendingFocusIndex,
                    ),
                    onAction = { action ->
                        when (action) {
                            is CatalogAction.SelectCategory -> loadShelf(action.typeId)
                            is CatalogAction.OpenShow -> openShowWithFocus(action.show, action.focusKey)
                            CatalogAction.LoadMore -> loadShelf(activeType, "", true)
                            CatalogAction.FirstFocused -> shelfFocusPending = false
                            CatalogAction.PendingIndexFocused -> catalogPendingFocusIndex = null
                        }
                    },
                    focusRequesterFor = { key -> focus.requesterFor(key) },
                    focusRevealRegistry = focus.revealRegistry,
                )
                page == "登录账号" -> AccountPage(
                    state = AccountUiState(
                        user = accountUser,
                        username = accountUsername,
                        password = accountPassword,
                        activeField = accountField,
                        shift = accountShift,
                        loading = accountLoading,
                        error = accountError,
                    ),
                    onAction = ::handleAccountAction,
                    usernameFocus = accountUsernameFocus,
                    passwordFocus = accountPasswordFocus,
                    loginFocus = accountLoginFocus,
                )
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
                    { key -> focus.requesterFor(key) }, homeWatchFocus, libraryFocus, navHomeFocus, focus.revealRegistry,
                    ::openLibrary, ::switchFeatured, { carouselPaused = it }, compactUi,
                    openNetflix = { page = "Netflix 周榜"; netflixStatus = "" },
                    onCarouselAreaFocusChanged = { carouselAreaFocused = it },
                    onCarouselKeyPress = { carouselKeyTick += 1 },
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
            if (status.isNotBlank() && !playbackUi.hasPlayer && page != "详情" && page != "片库" && page != "搜索" && page != "播放") Text(status, color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall,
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
                        scope.launch { focus.requestSearchKeyboard(searchKeyboardFocus) }
                        runSearch(autoFocusResult = false)
                    }
                    "首页" -> loadHome()
                    "Netflix 周榜" -> page = label
                    "观看记录" -> page = label
                    "我的收藏" -> { page = label; status = ""; favoriteIds = data.favorites().map { it.showId }.toSet() }
                    "登录账号" -> { page = label; accountUser = accountService.currentUser(); accountError = "" }
                    "电视剧", "电影", "动漫", "综艺" -> { page = "片库"; loadShelf(CATEGORY_LABELS.first { it.first == label }.second) }
                    else -> { page = label; addressField = data.address(); keyField = data.apiKeyField(); settingsError = ""; settingsOpen = true }
                }
            },
            modifier = Modifier.align(Alignment.CenterStart),
        )
        if (page != "播放") HboBrandTopRight(Modifier.align(Alignment.TopEnd).padding(top = TvHboTheme.BrandTopPadding, end = TvHboTheme.BrandEndPadding))
    }

    DialogHost(
        state = DialogHostState(
            synopsisOpen = synopsisOpen && selected != null,
            synopsis = (detail?.show?.synopsis?.takeIf { it.isNotBlank() } ?: selected?.synopsis)?.ifBlank { "暂无剧情简介" } ?: "暂无剧情简介",
            playbackMenuOpen = showPlaybackMenu,
            softwareDecoding = playbackUi.softwareDecoding,
            lineDialogOpen = lineDialogOpen,
            lineDialogLoading = lineDialogLoading,
            lineDialogLines = lineDialogLines,
            currentLine = playbackUi.line,
            currentLineKey = playbackUi.lineKey,
            selectedLine = selectedLine,
            settingsOpen = settingsOpen,
            settingsError = settingsError,
            addressField = addressField,
            keyField = keyField,
            usingBuiltInKey = data.usingBuiltInKey(),
        ),
        onAction = { action ->
            when (action) {
                DialogHostAction.DismissSynopsis -> synopsisOpen = false
                DialogHostAction.DismissPlaybackMenu -> closePlaybackMenu()
                DialogHostAction.OpenEpisodePicker -> { closePlaybackMenu(false); exitPlayback() }
                DialogHostAction.OpenLinePickerFromMenu -> { closePlaybackMenu(false); openLineDialog() }
                is DialogHostAction.ToggleDecode -> { closePlaybackMenu(); switchDecodeMode(action.software) }
                DialogHostAction.DismissLineDialog -> { lineDialogOpen = false; lineDialogLoading = false }
                is DialogHostAction.ChooseLine -> chooseLine(action.lineName)
                DialogHostAction.DismissSettings -> { settingsOpen = false }
                DialogHostAction.CancelSettings -> { settingsOpen = false; settingsError = "" }
                is DialogHostAction.UpdateAddress -> addressField = action.value
                is DialogHostAction.UpdateKey -> keyField = action.value
                DialogHostAction.SaveSettings -> {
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
        },
        playbackMenuFocusForDialog = playbackMenuFocusForDialog,
        lineRequesterFor = { name -> focus.lineRequesterFor(name) },
    )
    }
}
