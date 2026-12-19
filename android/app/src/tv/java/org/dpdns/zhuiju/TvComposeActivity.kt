package org.dpdns.zhuiju

import android.os.Bundle
import android.view.KeyEvent
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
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
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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

internal enum class TvKeyAction { SEEK_BACK, SEEK_FORWARD, OPEN_PLAYBACK_MENU, TOGGLE_PLAY_PAUSE, NONE }

/** 未播放时不要把左键全局吞掉做侧栏展开；侧栏由焦点进出控制展开，左键交回 Compose 焦点系统。 */
internal fun tvKeyAction(keyCode: Int, playing: Boolean, expanded: Boolean): TvKeyAction = when (keyCode) {
    KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_PROG_RED -> if (playing) TvKeyAction.OPEN_PLAYBACK_MENU else TvKeyAction.NONE
    KeyEvent.KEYCODE_DPAD_LEFT -> if (playing) TvKeyAction.SEEK_BACK else TvKeyAction.NONE
    KeyEvent.KEYCODE_DPAD_RIGHT -> if (playing) TvKeyAction.SEEK_FORWARD else TvKeyAction.NONE
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> TvKeyAction.TOGGLE_PLAY_PAUSE
    else -> TvKeyAction.NONE
}

@Composable internal fun TvApp(data: TvDataSource, syncIntervalMs: Long = 5_000L, controlsAutoHideMs: Long = 5_000L) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val preferences = remember { context.getSharedPreferences("TvComposeActivity", android.content.Context.MODE_PRIVATE) }

    var page by remember { mutableStateOf("首页") }
    var expanded by remember { mutableStateOf(false) }
    var activeType by remember { mutableStateOf<Int?>(null) }
    var categories by remember {
        mutableStateOf(CATEGORY_LABELS.map { TvCategory(it.second, it.first) })
    }
    var shows by remember { mutableStateOf(emptyList<TvShow>()) }
    var featured by remember { mutableStateOf<TvShow?>(null) }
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
    var currentEpisodeIdx by remember { mutableIntStateOf(-1) }
    var currentEpisodeLabel by remember { mutableStateOf("") }
    var currentLine by remember { mutableStateOf("") }
    var failedPlaybackLines by remember { mutableStateOf<Set<String>>(emptySet()) }
    var controlsVisible by remember { mutableStateOf(true) }
    var fullScreen by remember { mutableStateOf(true) }
    var positionMs by remember { mutableLongStateOf(0L) }
    var durationMs by remember { mutableLongStateOf(0L) }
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
        player?.release()
        player = null
        playing = false
        page = "详情"
    }

    fun refreshHistory() {
        continueShows = data.history().map { it.asShow() }
    }

    fun loadHome() {
        page = "首页"
        activeType = null
        refreshHistory()
        status = "正在加载…"
        scope.launch {
            try {
                val first = withContext(Dispatchers.IO) { data.list(null, 1, "") }
                shows = first.shows
                featured = first.shows.firstOrNull()
                recentShows = first.shows
                if (first.categories.isNotEmpty()) categories = first.categories
                status = if (first.shows.isEmpty()) "未获取到内容，请检查接口地址与密钥" else ""
                val loaded = mutableMapOf<Int, List<TvShow>>()
                listOf(1, 2, 3, 4).forEach { type ->
                    try {
                        val shelf = withContext(Dispatchers.IO) { data.list(type, 1, "") }
                        loaded[type] = shelf.shows
                    } catch (_: Exception) { }
                }
                categoryShelves = loaded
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

    fun openShow(show: TvShow) {
        selected = show
        detail = null
        page = "详情"
        selectedLine = ""
        currentEpisodeIdx = -1
        currentEpisodeLabel = ""
        currentLine = ""
        status = ""
        scope.launch {
            try {
                val loaded = withContext(Dispatchers.IO) { data.detail(show.id) }
                detail = loaded
                selected = loaded.show
                selectedLine = loaded.lines.firstOrNull()?.name.orEmpty()
                status = if (loaded.lines.isEmpty()) "暂无可播放线路" else ""
            } catch (e: Exception) {
                status = "加载失败：${e.message ?: "网络连接异常"}"
            }
        }
    }

    fun startEpisode(episode: TvEpisode, lineName: String, resumeAtMs: Long? = null, autoFailover: Boolean = false) {
        val show = selected ?: return
        if (lineName.isBlank()) return
        if (!autoFailover) failedPlaybackLines = emptySet()
        reportProgress()
        player?.release()
        player = null
        playing = true
        page = "播放"
        controlsVisible = true
        fullScreen = true
        positionMs = resumeAtMs ?: 0L
        durationMs = 0L
        currentLine = lineName
        currentEpisodeIdx = episode.index
        currentEpisodeLabel = episode.label
        status = ""
        try {
            val url = TvMaccmsParser.validatePlayUrl(episode.url)
            val p = tvPlayerFactory(context)
            p.prepare(url, TvMaccmsParser.isHls(url))
            p.setSpeed(speed)
            val savedMs = (resumeAtMs?.takeIf { it > 0L }
                ?: data.progressFor(show.id, lineName, episode.index))
                .coerceIn(0L, TvProgress.MAX_POSITION_SECONDS * 1000L)
            if (savedMs > 0L) p.seekTo(savedMs)
            p.setPlayWhenReady(true)
            player = p
            p.addListener(object : androidx.media3.common.Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    if (isPlaying) progressSnapshot()?.let { data.saveProgress(it) }
                }

                override fun onPlaybackStateChanged(state: Int) {
                    positionMs = p.currentPosition.coerceAtLeast(0L)
                    durationMs = p.duration.coerceAtLeast(0L)
                    if (state == androidx.media3.common.Player.STATE_ENDED) {
                        if (player === p) player = null
                        p.release()
                        data.clearProgress(show.id, lineName, episode.index)
                        val eps = detail?.lines?.firstOrNull { it.name == lineName }?.episodes.orEmpty()
                        val pos = eps.indexOfFirst { it.index == episode.index }
                        val next = if (pos >= 0) eps.getOrNull(pos + 1) else null
                        if (next != null) startEpisode(next, lineName) else status = "已播放完最后一集"
                    }
                }

                override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                    if (player !== p) return
                    val resume = p.currentPosition.coerceAtLeast(0L)
                    data.saveProgress(TvWatchRecord(show.id, show.title, show.poster, lineName, episode.index, episode.label, resume, p.duration.coerceAtLeast(0L), System.currentTimeMillis()))
                    failedPlaybackLines = failedPlaybackLines + lineName
                    p.release()
                    player = null
                    playing = false
                    controlsVisible = true
                    val fallback = detail?.lines.orEmpty().firstOrNull { it.name !in failedPlaybackLines && it.episodes.any { ep -> ep.index == episode.index } }
                    if (fallback != null) {
                        startEpisode(fallback.episodes.first { it.index == episode.index }, fallback.name, resume, autoFailover = true)
                        // 成功起播时只给不遮挡画面的短暂提示；阻塞式错误卡只留给真正失败/全部线路失败
                        if (status.isBlank()) Toast.makeText(context, "线路播放失败，已自动切换到：${fallback.name}", Toast.LENGTH_SHORT).show()
                    } else {
                        status = "所有线路播放失败，请稍后重试或手动选择线路"
                    }
                }

            })
        } catch (e: Exception) {
            status = "无法播放：${e.message ?: "片源校验失败"}"
        }
    }

    fun episodeAt(offset: Int): TvEpisode? {
        val eps = detail?.lines?.firstOrNull { it.name == currentLine }?.episodes ?: return null
        val pos = eps.indexOfFirst { it.index == currentEpisodeIdx }
        if (pos < 0) return null
        return eps.getOrNull((pos + offset).coerceIn(0, eps.lastIndex))
    }

    fun openLineDialog() {
        val lines = detail?.lines.orEmpty()
        if (lines.isEmpty()) { Toast.makeText(context, "暂无可选线路", Toast.LENGTH_SHORT).show(); return }
        lineOptions = lines.map { it.name }
        lineDialogOpen = true
    }

    fun chooseLine(name: String) {
        lineDialogOpen = false
        val line = detail?.lines?.firstOrNull { it.name == name } ?: return
        selectedLine = line.name
        val idx = currentEpisodeIdx
        val episode = line.episodes.firstOrNull { it.index == idx } ?: line.episodes.firstOrNull()
        if (episode == null) { status = "该线路暂无剧集"; return }
        val resume = player?.currentPosition?.takeIf { it > 0L }
        startEpisode(episode, line.name, resume)
    }

    LaunchedEffect(Unit) { loadHome() }
    LaunchedEffect(playing, player, controlsVisible) {
        if (!playing || player == null || !controlsVisible || controlsAutoHideMs <= 0L) return@LaunchedEffect
        delay(controlsAutoHideMs)
        if (player?.isPlaying == true) { controlsVisible = false; fullScreen = true }
    }
    LaunchedEffect(playing, player) {
        val active = player
        if (!playing || active == null) return@LaunchedEffect
        while (true) {
            delay(syncIntervalMs)
            positionMs = active.currentPosition.coerceAtLeast(0L)
            durationMs = active.duration.coerceAtLeast(0L)
            progressSnapshot()?.let { data.saveProgress(it) }
        }
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) reportProgress()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    DisposableEffect(Unit) { onDispose { reportProgress(); player?.release() } }

    Row(Modifier.fillMaxSize().background(Night)) {
        if (page != "播放" || !fullScreen) Column(Modifier.width(if (expanded) 206.dp else 82.dp).fillMaxHeight().background(Color(0xFF0D131E)).animateContentSize().onFocusChanged { expanded = it.hasFocus }.padding(10.dp)) {
            Text("阿噗影视", color = GreenAccent, fontSize = 22.sp, fontWeight = FontWeight.Black, modifier = Modifier.padding(10.dp))
            LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("nav")) {
                items(listOf("搜索", "首页", "电视剧", "电影", "动漫", "综艺", "设置")) { label ->
                    FocusButton(if (expanded) label else when (label) { "电视剧" -> "剧集"; "电影" -> "电影"; "设置" -> "设置"; else -> label.take(2) }, Modifier.fillMaxWidth().padding(vertical = 3.dp).testTag("nav-$label"), selected = page == label) {
                        when (label) {
                            "搜索" -> { page = label; query = ""; shows = emptyList(); status = "" }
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
                if (event.nativeKeyEvent.action != KeyEvent.ACTION_DOWN) false
                else if (page == "播放" && !controlsVisible && event.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_CENTER && player != null) { controlsVisible = true; fullScreen = true; true }
                else when (tvKeyAction(event.nativeKeyEvent.keyCode, playing, expanded)) {
                    TvKeyAction.OPEN_PLAYBACK_MENU -> { showPlaybackMenu = true; true }
                    TvKeyAction.SEEK_BACK -> { player?.seekBack(); positionMs = player?.currentPosition ?: positionMs; controlsVisible = true; true }
                    TvKeyAction.SEEK_FORWARD -> { player?.seekForward(); positionMs = player?.currentPosition ?: positionMs; controlsVisible = true; true }
                    TvKeyAction.TOGGLE_PLAY_PAUSE -> {
                        player?.let { if (it.isPlaying) { it.pause(); reportProgress() } else it.play() }
                        controlsVisible = true
                        true
                    }
                    TvKeyAction.NONE -> false
                }
            }) {
            when {
                page == "播放" -> {
                    var dragTotal by remember { mutableFloatStateOf(0f) }
                    Box(Modifier.fillMaxSize().background(Color.Black).testTag("player-screen").pointerInput(player) {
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
                        if (player != null) AndroidView(factory = { p -> player?.createView(p) ?: android.view.View(p) }, modifier = Modifier.fillMaxSize())
                        else if (status.isBlank()) CircularProgressIndicator(color = Gold, modifier = Modifier.align(Alignment.Center))
                        if (status.isNotBlank()) Column(Modifier.align(Alignment.Center).background(Panel, RoundedCornerShape(8.dp)).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(status, color = Ink, fontSize = 18.sp, modifier = Modifier.testTag("playback-error"))
                            if (player == null) FocusButton("重试本集", Modifier, false) {
                                val ep = detail?.lines?.firstOrNull { it.name == currentLine }?.episodes?.firstOrNull { it.index == currentEpisodeIdx }
                                if (ep != null) startEpisode(ep, currentLine) else status = "请重新选择剧集"
                            }
                        }
                        if (player != null && status.isBlank()) Text("播放中", color = GreenAccent, fontSize = 14.sp, modifier = Modifier.align(Alignment.TopEnd).padding(18.dp).background(Color(0xAA000000), RoundedCornerShape(6.dp)).padding(8.dp))
                    }
                    if (controlsVisible) Column(Modifier.fillMaxSize().background(Color(0xAA090D14)).padding(horizontal = 28.dp, vertical = 18.dp).testTag("player-controls"), verticalArrangement = Arrangement.SpaceBetween) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            FocusButton("返回详情", Modifier, false) { exitPlayback() }
                            Text("${selected?.title ?: "播放"} · $currentEpisodeLabel", color = Ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FocusButton("播放菜单", Modifier, false) { showPlaybackMenu = true }
                                FocusButton(if (fullScreen) "退出全屏" else "全屏", Modifier.testTag("player-fullscreen-toggle"), false) { fullScreen = !fullScreen }
                            }
                        }
                        Column(Modifier.fillMaxWidth().background(Panel.copy(alpha = .96f), RoundedCornerShape(12.dp)).padding(12.dp)) {
                            Slider(value = if (durationMs > 0L) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f,
                                onValueChange = { f -> if (durationMs > 0L) { positionMs = (durationMs * f).toLong(); player?.seekTo(positionMs); reportProgress() } },
                                enabled = durationMs > 0L, modifier = Modifier.fillMaxWidth().testTag("player-progress"),
                                colors = SliderDefaults.colors(thumbColor = GreenAccent, activeTrackColor = GreenAccent, inactiveTrackColor = Muted))
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                                Text("${formatTime(positionMs)} / ${formatTime(durationMs)}", color = Ink, fontSize = 15.sp, modifier = Modifier.testTag("player-clock"))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                                    FocusButton(if (player?.isPlaying == true) "暂停" else "播放", Modifier, false) { player?.let { if (it.isPlaying) { it.pause(); reportProgress() } else it.play() } }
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
                        val backdropUrl = s.poster.ifBlank { s.raw.optString("vod_pic") }
                        if (backdropUrl.isNotBlank()) AsyncImage(model = tvPosterRequest(context, backdropUrl), contentDescription = null, contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize().padding(start = 4.dp).background(Night))
                        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(Night, Night.copy(alpha = .82f), Color.Transparent))))
                        Column(Modifier.fillMaxSize().padding(28.dp).verticalScroll(rememberScrollState())) {
                            Text(s.title, color = Ink, fontSize = 38.sp, fontWeight = FontWeight.Bold)
                            Text(listOf(s.year, s.category, s.remarks).filter { it.isNotBlank() }.joinToString(" · "), color = GreenAccent, fontSize = 18.sp, modifier = Modifier.padding(top = 8.dp))
                            Text(s.synopsis.ifBlank { "暂无剧情简介" }, color = Ink, fontSize = 17.sp, lineHeight = 26.sp, modifier = Modifier.widthIn(max = 660.dp).padding(top = 12.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.padding(top = 16.dp)) {
                                FocusButton("开始播放", Modifier, true) {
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
                page == "搜索" -> Column(Modifier.fillMaxSize()) {
                    Text("搜索影视", color = Ink, fontSize = 30.sp, fontWeight = FontWeight.Bold)
                    OutlinedTextField(value = query, onValueChange = { query = it }, placeholder = { Text("输入片名或拼音首字母") }, singleLine = true)
                    Column(Modifier.fillMaxWidth().padding(end = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        listOf("QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM").forEach { keys ->
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                                keys.forEach { key -> FocusButton(key.toString(), Modifier.weight(1f), false, compact = true) { query += key.lowercase() } }
                                if (keys.startsWith("Z")) {
                                    FocusButton("⌫", Modifier.weight(1.2f), false, compact = true) { query = query.dropLast(1) }
                                    FocusButton("清空", Modifier.weight(1.7f), false, compact = true) { query = ""; shows = emptyList(); status = "" }
                                }
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            listOf("热门", "电视剧", "电影", "动漫", "综艺", "搜索").forEach { label ->
                                FocusButton(label, Modifier.padding(2.dp).then(if (label == "搜索") Modifier.testTag("search-submit") else Modifier), false) {
                                    if (label == "搜索") { loadShelf(null, query) } else { query = label; loadShelf(null, label) }
                                }
                            }
                        }
                    }
                    ShelfGrid(shows, status, ::openShow) { loadShelf(null, query, true) }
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
                    ShelfGrid(shows, status, ::openShow) { loadShelf(activeType, "", true) }
                }
                page == "设置" -> Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("设置", color = Ink, fontSize = 32.sp, fontWeight = FontWeight.Bold)
                    FocusButton("接口地址与密钥", Modifier, true) { addressField = data.address(); keyField = data.apiKeyField(); settingsError = ""; settingsOpen = true }
                    Text("当前接口：${data.address()}", color = Muted)
                    Text("关于阿噗影视 TV", color = Muted)
                    Text("界面改编自 Google JetStreamCompose，Apache-2.0 许可。播放器：Media3 ExoPlayer；图片：Coil。", color = Muted)
                }
                else -> HomeScreen(shows, featured, continueShows, recentShows, categoryShelves, status, ::openShow, ::loadShelf) { item ->
                    featured = item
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

    if (showPlaybackMenu) AlertDialog(onDismissRequest = { showPlaybackMenu = false }, title = { Text("播放菜单") },
        text = { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { showPlaybackMenu = false; exitPlayback() }) { Text("选集") }
            TextButton(onClick = {
                showPlaybackMenu = false
                openLineDialog()
            }) { Text("切换线路") }
        } }, confirmButton = { TextButton(onClick = { showPlaybackMenu = false }) { Text("关闭") } })

    if (lineDialogOpen) TvDarkDialog(onDismiss = { lineDialogOpen = false }, title = "选择线路") {
        LazyColumn(Modifier.heightIn(max = 420.dp).testTag("line-options")) {
            items(detail?.lines.orEmpty().filter { currentEpisodeIdx < 0 || it.episodes.any { ep -> ep.index == currentEpisodeIdx } }) { line ->
                val option = line.name
                TextButton(onClick = { chooseLine(option) }, modifier = Modifier.fillMaxWidth().testTag("line-option-$option"), colors = ButtonDefaults.textButtonColors(contentColor = if (option == currentLine || option == selectedLine) GreenAccent else Ink)) {
                    Text(if (option == currentLine || option == selectedLine) "✓  $option（当前）" else option)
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

@Composable private fun HomeScreen(shows: List<TvShow>, selected: TvShow?, continueShows: List<TvShow>, recentShows: List<TvShow>,
                                    shelves: Map<Int, List<TvShow>>, status: String, open: (TvShow) -> Unit,
                                    load: (Int?, String) -> Unit, choose: (TvShow) -> Unit) {
    val context = LocalContext.current
    Box(Modifier.fillMaxSize()) {
        selected?.let {
            val url = it.poster.ifBlank { it.raw.optString("vod_pic") }
            if (url.isNotBlank()) AsyncImage(model = tvPosterRequest(context, url), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Night.copy(alpha = .1f), Night.copy(alpha = .35f), Night))))
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text("为你精选", color = GreenAccent, fontSize = 15.sp, fontWeight = FontWeight.Bold)
            Text(selected?.title ?: "欢迎来到阿噗影视", color = Ink, fontSize = 36.sp, fontWeight = FontWeight.Bold)
            Text(selected?.let { listOf(it.year, it.category, it.remarks).filter(String::isNotBlank).joinToString(" · ") } ?: "精选影视 · 大屏畅看", color = GreenAccent, fontSize = 17.sp)
            Text(selected?.synopsis ?: "", color = Ink, fontSize = 16.sp, maxLines = 2, modifier = Modifier.widthIn(max = 660.dp).padding(top = 6.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                FocusButton("继续观看", Modifier, true) { selected?.let(open) }
                FocusButton("热门片库", Modifier, false) { load(null, "") }
            }
            if (continueShows.isNotEmpty()) {
                Text("继续观看", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.height(150.dp)) {
                    items(continueShows) { item -> PosterCard(item, Modifier.width(100.dp), onFocus = choose, onClick = open) }
                }
            }
            Text(if (status.isNotBlank()) status else "热门影视", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
            LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.height(174.dp)) {
                items(recentShows.take(20)) { item -> PosterCard(item, Modifier.width(112.dp), onFocus = choose, onClick = open) }
            }
            listOf(1 to "电视剧", 2 to "电影", 3 to "动漫", 4 to "综艺").forEach { (type, title) ->
                val group = shelves[type].orEmpty()
                if (group.isNotEmpty()) {
                    Text(title, color = Ink, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 6.dp))
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.height(142.dp)) {
                        items(group.take(12)) { item -> PosterCard(item, Modifier.width(88.dp), onFocus = choose, onClick = open) }
                    }
                }
            }
        }
    }
}

@Composable private fun ShelfGrid(shows: List<TvShow>, status: String, open: (TvShow) -> Unit, loadMore: () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        if (status.isNotBlank()) Text(status, color = GreenAccent, modifier = Modifier.padding(8.dp))
        LazyVerticalGrid(columns = GridCells.Fixed(6), contentPadding = PaddingValues(8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            items(shows) { show -> PosterCard(show, Modifier.fillMaxWidth(), onFocus = {}, onClick = open) }
            item { if (shows.isNotEmpty()) FocusButton("加载更多", Modifier, false, action = loadMore) }
            if (shows.isEmpty() && status.isBlank()) item { Text("暂无内容", color = Muted) }
        }
    }
}

@Composable private fun PosterCard(show: TvShow, modifier: Modifier, onFocus: (TvShow) -> Unit, onClick: (TvShow) -> Unit) {
    val context = LocalContext.current
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(if (focused) 1.08f else 1f, label = "posterFocus")
    Column(modifier.scale(scale).onFocusChanged { focused = it.isFocused; if (it.isFocused) onFocus(show) }
        .border(if (focused) BorderStroke(3.dp, Color.White) else BorderStroke(1.dp, Color(0xFF384252)), RoundedCornerShape(8.dp))
        .background(Panel, RoundedCornerShape(8.dp)).clickable { onClick(show) }.onPreviewKeyEvent { e -> if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_CENTER) { onClick(show); true } else false }) {
        AsyncImage(model = tvPosterRequest(context, show.poster.ifBlank { show.raw.optString("vod_pic") }), contentDescription = show.title, contentScale = ContentScale.Crop,
            modifier = modifier.height(116.dp).background(Panel))
        Text(show.title, color = Ink, fontSize = 13.sp, maxLines = 1, modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp))
        Text(show.remarks.ifBlank { show.year }, color = Muted, fontSize = 11.sp, maxLines = 1, modifier = Modifier.padding(start = 7.dp, bottom = 6.dp))
    }
}

@Composable private fun FocusButton(label: String, modifier: Modifier, selected: Boolean, compact: Boolean = false, action: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(if (focused) 1.06f else 1f, label = "focusScale")
    Button(onClick = action, modifier = modifier.defaultMinSize(minWidth = 0.dp, minHeight = 0.dp).scale(scale).onFocusChanged { focused = it.isFocused },
        colors = ButtonDefaults.buttonColors(backgroundColor = if (focused || selected) Gold else Panel, contentColor = Ink),
        border = if (focused) BorderStroke(3.dp, Gold) else null, shape = RoundedCornerShape(9.dp), contentPadding = PaddingValues(horizontal = if (compact) 0.dp else 14.dp, vertical = if (compact) 5.dp else 8.dp)) {
        Text(label, fontWeight = if (focused || selected) FontWeight.Bold else FontWeight.Medium, fontSize = if (compact) 12.sp else 15.sp, maxLines = 1, color = Ink)
    }
}
