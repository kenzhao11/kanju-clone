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
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import coil.compose.AsyncImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder

private val Night = Color(0xFF090D14)
private val Panel = Color(0xFF151D2A)
private val Gold = Color(0xFFFFD166)
private val Ink = Color(0xFFF3F5F8)
private val Muted = Color(0xFFADB7C7)

/** 已修改：全新 Compose for TV 客户端界面；保留既有 API 契约与包名。 */
class TvComposeActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.decorView.systemUiVisibility = (4 or 1024 or 4096 or 512 or 256 or 2)
        val prefs = getSharedPreferences("TvComposeActivity", MODE_PRIVATE)
        val client = apiClientOverride ?: try {
            TvApiClient(prefs.getString("apiBase", TvApiClient.DEFAULT_BASE)!!, prefs.getString("siteCookie", "")!!)
        } catch (_: Exception) { TvApiClient(TvApiClient.DEFAULT_BASE, "") }
        setContent { TvApp(client, prefs.getString("token", "") ?: "") }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) window.decorView.systemUiVisibility = (4 or 1024 or 4096 or 512 or 256 or 2)
    }

    companion object {
        /** 仅供单元测试注入离线假客户端，生产环境保持 null。 */
        @Volatile internal var apiClientOverride: TvApiClient? = null
    }
}

private data class Show(val id: String, val title: String, val poster: String, val backdrop: String,
                        val year: String, val category: String, val remarks: String, val synopsis: String,
                        val raw: JSONObject)
private fun showFrom(j: JSONObject): Show = Show(
    j.optString("id", j.optString("showId")), j.optString("title", "未命名影视"),
    j.optString("poster"), j.optString("backdrop", j.optString("poster")),
    j.optString("year"), categoryKey(j.optString("cat", j.optString("kind", j.optString("category")))),
    j.optString("remarks", j.optString("remarks_cn")), j.optString("synopsis", j.optString("synopsis_cn")), j)
private fun enc(v: String) = URLEncoder.encode(v, "UTF-8")
private fun preferencesBase(context: android.content.Context): String = context.getSharedPreferences("TvComposeActivity", android.content.Context.MODE_PRIVATE).getString("apiBase", TvApiClient.DEFAULT_BASE) ?: TvApiClient.DEFAULT_BASE
private fun episodeLabel(ep: JSONObject): String = ep.optString("label").ifBlank { "第" + (ep.optInt("idx") + 1) + "集" }

internal enum class TvKeyAction { SEEK_BACK, SEEK_FORWARD, OPEN_PLAYBACK_MENU, TOGGLE_PLAY_PAUSE, NONE }

/** 已修改：未播放时不要把左键全局吞掉做侧栏展开；侧栏由焦点进出控制展开，左键交回 Compose 焦点系统。 */
internal fun tvKeyAction(keyCode: Int, playing: Boolean, expanded: Boolean): TvKeyAction = when (keyCode) {
    KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_PROG_RED -> if (playing) TvKeyAction.OPEN_PLAYBACK_MENU else TvKeyAction.NONE
    KeyEvent.KEYCODE_DPAD_LEFT -> if (playing) TvKeyAction.SEEK_BACK else TvKeyAction.NONE
    KeyEvent.KEYCODE_DPAD_RIGHT -> if (playing) TvKeyAction.SEEK_FORWARD else TvKeyAction.NONE
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> TvKeyAction.TOGGLE_PLAY_PAUSE
    else -> TvKeyAction.NONE
}

@Composable internal fun TvApp(api: TvApiClient, initialToken: String, syncIntervalMs: Long = TvProgress.SYNC_INTERVAL_MS) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var token by remember { mutableStateOf(initialToken) }
    var page by remember { mutableStateOf("首页") }
    var expanded by remember { mutableStateOf(false) }
    var activeCategory by remember { mutableStateOf("all") }
    var shows by remember { mutableStateOf(emptyList<Show>()) }
    var featured by remember { mutableStateOf<Show?>(null) }
    var recentShows by remember { mutableStateOf(emptyList<Show>()) }
    var continueShows by remember { mutableStateOf(emptyList<Show>()) }
    var categoryShelves by remember { mutableStateOf<Map<String, List<Show>>>(emptyMap()) }
    var selected by remember { mutableStateOf<Show?>(null) }
    var query by remember { mutableStateOf("") }
    var localSearch by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var details by remember { mutableStateOf<JSONObject?>(null) }
    var player by remember { mutableStateOf<TvPlayer?>(null) }
    var playing by remember { mutableStateOf(false) }
    var accountProgress by remember { mutableStateOf<Map<String, Long>>(emptyMap()) }
    var showPlaybackMenu by remember { mutableStateOf(false) }
    var lineOptions by remember { mutableStateOf(emptyList<JSONObject>()) }
    var lineDialogOpen by remember { mutableStateOf(false) }
    var currentEpisodeIdx by remember { mutableIntStateOf(-1) }
    var currentLine by remember { mutableStateOf("") }
    var resumeSeconds by remember { mutableLongStateOf(0L) }
    var loginOpen by remember { mutableStateOf(false) }
    var settingsOpen by remember { mutableStateOf(false) }
    var user by remember { mutableStateOf("") }
    var userSecret by remember { mutableStateOf("") }
    var service by remember { mutableStateOf(preferencesBase(context)) }
    var sitePassword by remember { mutableStateOf("") }
    var pageOffset by remember { mutableIntStateOf(0) }
    var appendPage by remember { mutableStateOf(false) }
    var apiClient by remember { mutableStateOf(api) }
    var reloadShelf by remember { mutableStateOf<(() -> Unit)?>(null) }
    val preferences = remember { context.getSharedPreferences("TvComposeActivity", android.content.Context.MODE_PRIVATE) }

    fun progressSnapshot(): TvProgress.Snapshot? {
        val p = player ?: return null
        val showId = selected?.id ?: return null
        val idx = currentEpisodeIdx
        if (idx < 0) return null
        val position = p.currentPosition
        if (p.playbackState != androidx.media3.common.Player.STATE_READY && position <= 0L) return null
        val tokenSnapshot = token
        if (tokenSnapshot.isBlank()) return null
        return TvProgress.Snapshot(showId, idx, position, p.duration, tokenSnapshot)
    }
    fun reportProgress() {
        val snapshot = progressSnapshot() ?: return
        val clientSnapshot = apiClient
        launchProgressSave(clientSnapshot, snapshot) {
            scope.launch { status = "观看进度同步失败，请检查网络或重新登录" }
        }
    }
    fun exitPlayback() {
        reportProgress()
        player?.release()
        player = null
        playing = false
        page = "详情"
    }

    fun request(path: String, onResult: (JSONObject) -> Unit) {
        status = "正在加载…"
        scope.launch {
            try {
                val data = withContext(Dispatchers.IO) { apiClient.request(path, "GET", null, token) }
                onResult(data); status = ""
            } catch (e: Exception) { status = "加载失败：${e.message ?: "网络连接异常"}，请重试或检查网络设置" }
        }
    }
    fun loadShelf(category: String = "all", q: String = "", nextPage: Boolean = false) {
        activeCategory = category
        if (!nextPage) pageOffset = 0 else pageOffset += 60
        appendPage = nextPage
        val pageNumber = pageOffset / 60 + 1
        val path = if (q.isNotBlank()) "/api/list?limit=60&page=$pageNumber&q=${enc(q)}" else
            "/api/list?limit=60&page=$pageNumber&sort=heat" + if (category == "all") "" else "&cat=${enc(category)}"
        reloadShelf = { loadShelf(category, q, false) }
        request(path) { data ->
            val pageItems = data.optJSONArray("items").asShows()
            shows = if (appendPage) shows + pageItems else pageItems
            if (!appendPage) {
                featured = shows.firstOrNull()
                if (q.isBlank() && category == "all") recentShows = shows
            }
        }
    }
    fun loadHome() {
        page = "首页"
        loadShelf()
        scope.launch {
            if (token.isNotBlank()) try {
                val data = withContext(Dispatchers.IO) { apiClient.request("/api/user/progress?limit=12", "GET", null, token) }
                continueShows = data.optJSONArray("items").asShows()
            } catch (_: Exception) { continueShows = emptyList() }
            val shelves = mutableMapOf<String, List<Show>>()
            listOf("tv", "movie", "anime", "variety").forEach { cat -> try {
                val data = withContext(Dispatchers.IO) { apiClient.request("/api/list?cat=$cat&sort=heat&limit=12&page=1", "GET", null, token) }
                shelves[cat] = data.optJSONArray("items").asShows()
            } catch (_: Exception) { } }
            categoryShelves = shelves
        }
    }
    fun openShow(show: Show) {
        selected = show; details = null; page = "详情"
        currentEpisodeIdx = -1; currentLine = ""
        request("/api/show?id=${enc(show.id)}") { details = it }
        if (token.isNotBlank()) scope.launch {
            try {
                val data = withContext(Dispatchers.IO) { apiClient.request("/api/user/progress?limit=1&show=${enc(show.id)}", "GET", null, token) }
                data.optJSONArray("items")?.optJSONObject(0)?.let { row ->
                    val seconds = row.optDouble("position", 0.0).let { if (it.isFinite() && it > 0) it.toLong() else 0L }
                    val episodeIdx = row.optInt("idx", -1)
                    if (seconds > 0L && episodeIdx >= 0) accountProgress = accountProgress + ("${show.id}:$episodeIdx" to seconds)
                }
            } catch (_: Exception) { }
        }
    }
    fun startEpisode(item: JSONObject, line: String = "", resumeAtSeconds: Long? = null) {
        reportProgress()
        val show = selected ?: return
        val idx = item.optInt("idx", -1)
        if (idx < 0) { status = "剧集信息不完整，无法播放"; return }
        player?.release(); player = null; playing = true; page = "播放"; currentEpisodeIdx = idx; currentLine = line
        request("/api/play?show=${enc(show.id)}&ep=$idx" + if (line.isBlank()) "" else "&line=${enc(line)}") { data ->
            try {
                TvPlaybackValidation.validate(data, show.id, item)
                val url = data.optString("url")
                if (!url.startsWith("https://")) error("片源地址不安全")
                val p = tvPlayerFactory(context)
                p.prepare(url, data.optString("kind") == "hls" || url.contains(".m3u8"))
                val savedLocal = preferences.getLong("progress:${show.id}:$idx", 0L)
                val savedSeconds = (resumeAtSeconds?.takeIf { it > 0L } ?: savedLocal.takeIf { it > 0L }
                    ?: accountProgress["${show.id}:$idx"] ?: 0L).coerceIn(0L, TvProgress.MAX_POSITION_SECONDS)
                if (savedSeconds > 0L) p.seekTo(savedSeconds * 1000L)
                p.setPlayWhenReady(true); player = p
                p.addListener(object : androidx.media3.common.Player.Listener {
                    override fun onIsPlayingChanged(isPlaying: Boolean) {
                        if (p.currentPosition > 0) preferences.edit().putLong("progress:${show.id}:$idx", p.currentPosition / 1000L).apply()
                    }
                    override fun onPlaybackStateChanged(state: Int) {
                        if (state == androidx.media3.common.Player.STATE_ENDED) {
                            preferences.edit().remove("progress:${show.id}:$idx").apply()
                            val eps = details?.optJSONArray("episodes")?.asJsonList().orEmpty()
                            val next = eps.indexOfFirst { it.optInt("idx") == idx } + 1
                            if (next in eps.indices) startEpisode(eps[next], currentLine) else status = "已播放完最后一集"
                        }
                    }
                })
            } catch (e: Exception) { status = "无法播放：${e.message ?: "片源校验失败"}" }
        }
    }

    fun episodeAt(offset: Int): JSONObject? {
        val eps = details?.optJSONArray("episodes")?.asJsonList() ?: return null
        val index = eps.indexOfFirst { it.optInt("idx") == currentEpisodeIdx }
        return eps.getOrNull((index + offset).coerceIn(0, eps.lastIndex))
    }

    fun openLineDialog() {
        val show = selected ?: return
        val idx = currentEpisodeIdx
        if (idx < 0) { status = "请先选择剧集"; return }
        request("/api/lines?show=${enc(show.id)}&ep=$idx") { data ->
            lineOptions = data.optJSONArray("options").asJsonList()
            lineDialogOpen = lineOptions.isNotEmpty()
            if (lineOptions.isEmpty()) Toast.makeText(context, "暂无可用线路", Toast.LENGTH_SHORT).show()
        }
    }

    LaunchedEffect(Unit) { loadHome() }
    LaunchedEffect(playing, player) {
        val active = player
        if (!playing || active == null) return@LaunchedEffect
        TvProgress.syncLoop(syncIntervalMs, { progressSnapshot() }) { snapshot ->
            try {
                withContext(Dispatchers.IO) { TvProgress.save(apiClient, snapshot) }
            } catch (_: Exception) {
                status = "观看进度同步失败，请检查网络或重新登录"
            }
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
        Column(Modifier.width(if (expanded) 206.dp else 82.dp).fillMaxHeight().background(Color(0xFF0D131E)).animateContentSize().onFocusChanged { expanded = it.hasFocus }.padding(10.dp)) {
            Text("阿噗影视", color = Gold, fontSize = 22.sp, fontWeight = FontWeight.Black, modifier = Modifier.padding(10.dp))
            LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("nav")) {
                items(listOf("搜索", "首页", "电视剧", "电影", "动漫", "综艺", "设置")) { label ->
                    FocusButton(if (expanded) label else label.take(1), Modifier.fillMaxWidth().padding(vertical = 3.dp), selected = page == label) {
                        when (label) {
                            "搜索" -> { page = label; query = ""; shows = emptyList() }
                            "首页" -> loadHome()
                            "电视剧", "电影", "动漫", "综艺" -> { page = "片库"; loadShelf(mapOf("电视剧" to "tv", "电影" to "movie", "动漫" to "anime", "综艺" to "variety")[label] ?: "all") }
                            else -> { page = label; settingsOpen = true }
                        }
                    }
                }
            }
            Text(if (token.isBlank()) "未登录" else "已登录", color = Muted, fontSize = 13.sp)
        }

        Box(Modifier.fillMaxSize().padding(horizontal = 24.dp, vertical = 18.dp)
            .onPreviewKeyEvent { event ->
                if (event.nativeKeyEvent.action != KeyEvent.ACTION_DOWN) false
                else when (tvKeyAction(event.nativeKeyEvent.keyCode, playing, expanded)) {
                    TvKeyAction.OPEN_PLAYBACK_MENU -> { showPlaybackMenu = true; true }
                    TvKeyAction.SEEK_BACK -> { player?.seekBack(); true }
                    TvKeyAction.SEEK_FORWARD -> { player?.seekForward(); true }
                    TvKeyAction.TOGGLE_PLAY_PAUSE -> {
                        player?.let { if (it.isPlaying) { it.pause(); reportProgress() } else it.play() }
                        true
                    }
                    TvKeyAction.NONE -> false
                }
            }) {
            when {
                playing -> Column(Modifier.fillMaxSize()) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        FocusButton("返回详情", Modifier, false) { exitPlayback() }
                        Text(selected?.title ?: "播放中", color = Ink, fontSize = 20.sp)
                        FocusButton("选集 / 线路", Modifier, false) { showPlaybackMenu = true }
                    }
                    Box(Modifier.weight(1f).fillMaxWidth().padding(top = 8.dp).background(Color.Black), contentAlignment = Alignment.Center) {
                        if (player != null) AndroidView(factory = { p -> player?.createView(p) ?: android.view.View(p) }, modifier = Modifier.fillMaxSize())
                        else if (status.isBlank()) CircularProgressIndicator(color = Gold)
                        Text(status, color = Color.White, modifier = Modifier.align(Alignment.BottomStart).background(Color(0x99000000)).padding(12.dp))
                        if (player != null) Text("播放中", color = Gold, fontSize = 14.sp, modifier = Modifier.align(Alignment.TopEnd).background(Color(0xAA000000), RoundedCornerShape(6.dp)).padding(8.dp))
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        FocusButton(if (player == null) "重试本集" else "播放 / 暂停", Modifier, false) {
                            val active = player
                            if (active == null) {
                                val idx = currentEpisodeIdx
                                details?.optJSONArray("episodes")?.asJsonList()?.firstOrNull { it.optInt("idx") == idx }?.let { startEpisode(it, currentLine) }
                            } else if (active.isPlaying) { active.pause(); reportProgress() } else active.play()
                        }
                        FocusButton("上一集", Modifier, false) { episodeAt(-1)?.let { startEpisode(it, currentLine) } }
                        FocusButton("下一集", Modifier, false) { episodeAt(1)?.let { startEpisode(it, currentLine) } }
                        FocusButton("线路", Modifier, false) { openLineDialog() }
                    }
                }
                page == "详情" -> {
                    val s = selected
                    if (s != null) {
                        AsyncImage(model = s.backdrop.ifBlank { s.poster }, contentDescription = null, contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize().padding(start = 4.dp).background(Night))
                        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(Night, Night.copy(alpha = .82f), Color.Transparent))))
                        Column(Modifier.fillMaxSize().padding(28.dp)) {
                            Text(s.title, color = Ink, fontSize = 38.sp, fontWeight = FontWeight.Bold)
                            Text(listOf(s.year, categoryName(s.category), s.remarks).filter { it.isNotBlank() }.joinToString(" · "), color = Gold, fontSize = 18.sp, modifier = Modifier.padding(top = 8.dp))
                            Text(s.synopsis.ifBlank { "暂无剧情简介" }, color = Ink, fontSize = 17.sp, lineHeight = 26.sp, modifier = Modifier.widthIn(max = 660.dp).padding(top = 12.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.padding(top = 16.dp)) {
                                FocusButton("开始播放", Modifier, true) { details?.optJSONArray("episodes")?.optJSONObject(0)?.let { startEpisode(it, currentLine) } }
                                FocusButton("继续观看", Modifier, false) { if (token.isBlank()) loginOpen = true else request("/api/user/progress?limit=1&show=${enc(s.id)}") { d -> d.optJSONArray("items")?.optJSONObject(0)?.let { row -> details?.optJSONArray("episodes")?.asShowsEpisodes()?.firstOrNull { it.optInt("idx") == row.optInt("idx") }?.let { ep -> startEpisode(ep, currentLine, row.optDouble("position", 0.0).let { if (it.isFinite() && it > 0) it.toLong() else 0L }) } } } }
                                FocusButton("选线路", Modifier, false) {
                                    val eps = details?.optJSONArray("episodes")?.asJsonList().orEmpty()
                                    if (eps.isEmpty()) { status = "暂无可选剧集" } else {
                                        if (currentEpisodeIdx < 0 || eps.none { it.optInt("idx") == currentEpisodeIdx }) currentEpisodeIdx = eps[0].optInt("idx")
                                        openLineDialog()
                                    }
                                }
                            }
                            Text("选择剧集", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 14.dp))
                            val eps = details?.optJSONArray("episodes")?.asJsonList().orEmpty()
                            if (eps.size > 50) eps.chunked(50).forEachIndexed { n, group ->
                                Text("${n * 50 + 1}–${n * 50 + group.size} 集", color = Gold, modifier = Modifier.padding(top = 4.dp))
                                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { items(group) { ep -> FocusButton(episodeLabel(ep), Modifier.widthIn(min = 104.dp), false) { startEpisode(ep, currentLine) } } }
                            } else LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { items(eps) { ep -> FocusButton(episodeLabel(ep), Modifier.widthIn(min = 104.dp), false) { startEpisode(ep, currentLine) } } }
                        }
                    }
                }
                page == "搜索" -> Column(Modifier.fillMaxSize()) {
                    Text("搜索影视", color = Ink, fontSize = 30.sp, fontWeight = FontWeight.Bold)
                    OutlinedTextField(value = query, onValueChange = { query = it }, label = { Text("输入片名或拼音首字母") }, singleLine = true)
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        listOf("QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM").forEach { keys ->
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                keys.forEach { key -> FocusButton(key.toString(), Modifier, false) { query += key.lowercase() } }
                                if (keys.startsWith("Z")) {
                                    FocusButton("⌫", Modifier, false) { query = query.dropLast(1) }
                                    FocusButton("清空", Modifier, false) { query = ""; localSearch = false; loadShelf(q = "") }
                                }
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            listOf("热门", "电视剧", "电影", "动漫", "综艺", "搜索").forEach { label -> FocusButton(label, Modifier.padding(2.dp), false) { if (label == "搜索") { loadShelf(q = query); localSearch = query.all { it.isLetter() && it.code < 128 } } else { query = label; loadShelf(q = label); localSearch = false } } }
                        }
                    }
                    ShelfGrid(if (localSearch) recentShows.filter { TvSearch.matches(it.raw, query) } else shows, status, ::openShow) { loadShelf(activeCategory, query, true) }
                }
                page == "片库" -> Column(Modifier.fillMaxSize()) {
                    Text("片库 · ${categoryName(activeCategory)}", color = Ink, fontSize = 30.sp, fontWeight = FontWeight.Bold)
                    Row { listOf("全部" to "all", "电视剧" to "tv", "电影" to "movie", "动漫" to "anime", "综艺" to "variety").forEach { (label, cat) -> FocusButton(label, Modifier.padding(4.dp), activeCategory == cat) { loadShelf(cat) } } }
                    ShelfGrid(shows, status, ::openShow) { loadShelf(activeCategory, "", true) }
                }
                page == "设置" -> Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("设置", color = Ink, fontSize = 32.sp, fontWeight = FontWeight.Bold)
                    FocusButton("服务器与访问密码", Modifier, true) { settingsOpen = true }
                    FocusButton(if (token.isBlank()) "账号登录" else "退出账号", Modifier, false) { if (token.isBlank()) loginOpen = true else { token = ""; preferences.edit().remove("token").apply(); Toast.makeText(context, "已退出账号", Toast.LENGTH_SHORT).show() } }
                    Text("关于阿噗影视 TV", color = Muted)
                    Text("界面改编自 Google JetStreamCompose，Apache-2.0 许可。播放器：Media3 ExoPlayer；图片：Coil。", color = Muted)
                }
                else -> HomeScreen(shows, featured, continueShows, recentShows, categoryShelves, status, ::openShow, ::loadShelf) { item ->
                    featured = item
                    scope.launch { try {
                        val detail = withContext(Dispatchers.IO) { apiClient.request("/api/show?id=${enc(item.id)}", "GET", null, token) }
                        featured = showFrom(detail)
                    } catch (_: Exception) { } }
                }
            }
            if (status.isNotBlank() && !playing && page != "详情" && page != "片库" && page != "搜索") Text(status, color = Gold, modifier = Modifier.align(Alignment.BottomStart).background(Panel).padding(12.dp))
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

    if (lineDialogOpen) AlertDialog(onDismissRequest = { lineDialogOpen = false }, title = { Text("选择线路") },
        text = { LazyColumn(Modifier.heightIn(max = 420.dp).testTag("line-options")) { items(lineOptions) { option -> TextButton(onClick = {
            val idx = currentEpisodeIdx
            val episodeItem = details?.optJSONArray("episodes")?.asJsonList()?.firstOrNull { it.optInt("idx") == idx }
            val resume = player?.currentPosition?.takeIf { it > 0L }?.div(1000L)
            lineDialogOpen = false
            if (episodeItem != null) startEpisode(episodeItem, option.optString("provider"), resume)
        }) { Text(option.optString("label", option.optString("provider"))) } } } },
        confirmButton = { TextButton(onClick = { lineDialogOpen = false }) { Text("关闭") } })

    if (loginOpen) AlertDialog(onDismissRequest = { loginOpen = false }, title = { Text("账号登录") },
        text = { Column { OutlinedTextField(user, { user = it }, label = { Text("账号") }); OutlinedTextField(userSecret, { userSecret = it }, label = { Text("密码") }, visualTransformation = PasswordVisualTransformation()) } },
        confirmButton = { TextButton(onClick = { loginOpen = false; scope.launch { try { val result = withContext(Dispatchers.IO) { apiClient.request("/api/auth/login", "POST", JSONObject().put("username", user).put("password", userSecret), "") }; token = result.optString("token"); preferences.edit().putString("token", token).apply(); Toast.makeText(context, "登录成功", Toast.LENGTH_SHORT).show() } catch (e: Exception) { Toast.makeText(context, "登录失败：${e.message}", Toast.LENGTH_LONG).show() } } }) { Text("登录") } }, dismissButton = { TextButton(onClick = { loginOpen = false }) { Text("取消") } })
    if (settingsOpen) AlertDialog(onDismissRequest = { settingsOpen = false }, title = { Text("网络设置") },
        text = { Column { OutlinedTextField(service, { service = it }, label = { Text("HTTPS 服务地址") }); OutlinedTextField(sitePassword, { sitePassword = it }, label = { Text("网站访问密码") }, visualTransformation = PasswordVisualTransformation()) } },
        confirmButton = { TextButton(onClick = { scope.launch {
            try {
                val normalized = withContext(Dispatchers.IO) { TvApiClient.normalizeBase(service) }
                if (normalized != TvApiClient.normalizeBase(preferences.getString("apiBase", TvApiClient.DEFAULT_BASE) ?: TvApiClient.DEFAULT_BASE) && token.isNotBlank()) error("切换服务器前请先退出账号")
                val cookie = withContext(Dispatchers.IO) { if (sitePassword.isBlank()) preferences.getString("siteCookie", "") ?: "" else TvApiClient(normalized, "").unlockSite(sitePassword) }
                val client = withContext(Dispatchers.IO) { TvApiClient(normalized, cookie).also { it.request("/api/health", "GET", null, "") } }
                preferences.edit().putString("apiBase", normalized).putString("siteCookie", cookie).apply()
                apiClient = client; service = normalized; preferences.edit().putString("apiBase", normalized).putString("siteCookie", cookie).apply(); sitePassword = ""; settingsOpen = false; reloadShelf?.invoke()
                Toast.makeText(context, "服务器连接成功", Toast.LENGTH_SHORT).show()
            } catch (e: Exception) { Toast.makeText(context, "保存失败：${e.message ?: "连接失败"}", Toast.LENGTH_LONG).show() }
        } }) { Text("保存并检查") } }, dismissButton = { TextButton(onClick = { settingsOpen = false }) { Text("取消") } })

}

@Composable private fun HomeScreen(shows: List<Show>, selected: Show?, continueShows: List<Show>, recentShows: List<Show>,
                                    shelves: Map<String, List<Show>>, status: String, open: (Show) -> Unit,
                                    load: (String, String) -> Unit, choose: (Show) -> Unit) {
    Box(Modifier.fillMaxSize()) {
        AsyncImage(model = selected?.backdrop?.ifBlank { selected.poster }, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Night.copy(alpha = .1f), Night.copy(alpha = .35f), Night))))
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text("为你精选", color = Gold, fontSize = 15.sp, fontWeight = FontWeight.Bold)
            Text(selected?.title ?: "欢迎来到阿噗影视", color = Ink, fontSize = 36.sp, fontWeight = FontWeight.Bold)
            Text(selected?.let { listOf(it.year, categoryName(it.category), it.remarks).filter(String::isNotBlank).joinToString(" · ") } ?: "精选影视 · 大屏畅看", color = Gold, fontSize = 17.sp)
            Text(selected?.synopsis ?: "", color = Ink, fontSize = 16.sp, maxLines = 2, modifier = Modifier.widthIn(max = 660.dp).padding(top = 6.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                FocusButton("继续观看", Modifier, true) { selected?.let(open) }
                FocusButton("热门片库", Modifier, false) { load("all", "") }
            }
            if (continueShows.isNotEmpty()) {
                Text("继续观看", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.height(150.dp)) { items(continueShows) { item -> PosterCard(item, Modifier.width(100.dp), onFocus = choose, onClick = open) } }
            }
            Text(if (status.isNotBlank()) status else "热门影视", color = Ink, fontSize = 19.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
            LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.height(174.dp)) { items(recentShows.take(20)) { item -> PosterCard(item, Modifier.width(112.dp), onFocus = choose, onClick = open) } }
            listOf("tv" to "电视剧", "movie" to "电影", "anime" to "动漫", "variety" to "综艺").forEach { (cat, title) ->
                val group = shelves[cat].orEmpty()
                if (group.isNotEmpty()) {
                    Text(title, color = Ink, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 6.dp))
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.height(142.dp)) { items(group.take(12)) { item -> PosterCard(item, Modifier.width(88.dp), onFocus = choose, onClick = open) } }
                }
            }
        }
    }
}

@Composable private fun ShelfGrid(shows: List<Show>, status: String, open: (Show) -> Unit, loadMore: () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        if (status.isNotBlank()) Text(status, color = Gold, modifier = Modifier.padding(8.dp))
        LazyVerticalGrid(columns = GridCells.Fixed(6), contentPadding = PaddingValues(8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            items(shows) { show -> PosterCard(show, Modifier.fillMaxWidth(), onFocus = {}, onClick = open) }
            item { if (shows.isNotEmpty()) FocusButton("加载更多", Modifier, false, loadMore) }
            if (shows.isEmpty() && status.isBlank()) item { Text("暂无内容", color = Muted) }
        }
    }
}

@Composable private fun PosterCard(show: Show, modifier: Modifier, onFocus: (Show) -> Unit, onClick: (Show) -> Unit) {
    val context = LocalContext.current
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(if (focused) 1.08f else 1f, label = "posterFocus")
    Column(modifier.scale(scale).onFocusChanged { focused = it.isFocused; if (it.isFocused) onFocus(show) }
        .border(if (focused) BorderStroke(3.dp, Color.White) else BorderStroke(1.dp, Color(0xFF384252)), RoundedCornerShape(8.dp))
        .background(Panel, RoundedCornerShape(8.dp)).clickable { onClick(show) }.onPreviewKeyEvent { e -> if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_CENTER) { onClick(show); true } else false }) {
        AsyncImage(model = tvPosterRequest(context, show.poster.ifBlank { show.backdrop }), contentDescription = show.title, contentScale = ContentScale.Crop,
            modifier = modifier.height(116.dp).background(Panel))
        Text(show.title, color = Ink, fontSize = 13.sp, maxLines = 1, modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp))
        Text(show.remarks.ifBlank { show.year }, color = Muted, fontSize = 11.sp, maxLines = 1, modifier = Modifier.padding(start = 7.dp, bottom = 6.dp))
    }
}

@Composable private fun FocusButton(label: String, modifier: Modifier, selected: Boolean, action: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(if (focused) 1.06f else 1f, label = "focusScale")
    Button(onClick = action, modifier = modifier.scale(scale).onFocusChanged { focused = it.isFocused },
        colors = ButtonDefaults.buttonColors(backgroundColor = if (focused || selected) Gold else Panel, contentColor = if (focused || selected) Night else Ink),
        border = if (focused) BorderStroke(2.dp, Color.White) else null, shape = RoundedCornerShape(9.dp), contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)) {
        Text(label, fontWeight = if (focused || selected) FontWeight.Bold else FontWeight.Medium, fontSize = 15.sp, maxLines = 1)
    }
}

private fun JSONArray?.asShows(): List<Show> = this?.asJsonList()?.map(::showFrom).orEmpty()
private fun JSONArray?.asJsonList(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
private fun JSONArray?.asShowsEpisodes(): List<JSONObject> = this.asJsonList()
internal fun categoryKey(c: String): String = when (c.lowercase()) { "tv", "series", "short_drama" -> "tv"; "movie" -> "movie"; "anime", "animation" -> "anime"; "variety", "documentary" -> "variety"; else -> c }
private fun categoryName(c: String): String = when (categoryKey(c)) { "tv" -> "电视剧"; "movie" -> "电影"; "anime" -> "动漫"; "variety" -> "综艺"; "all" -> "全部"; else -> c.ifBlank { "影视" } }
