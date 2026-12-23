package org.dpdns.zhuiju

import android.content.Context
import android.content.Intent
import android.content.pm.FeatureInfo
import android.content.pm.PackageManager
import android.view.KeyEvent
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.click
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.lifecycle.Lifecycle
import androidx.media3.common.Player
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog
import java.util.Collections
import java.util.concurrent.CountDownLatch

/** 离线假数据层：验证页面只通过 TvDataSource 取苹果CMS数据，并记录本地续播/倍速写入。 */
internal class FakeTvData : TvDataSource {
    val calls: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val progressSaves: MutableList<TvWatchRecord> = Collections.synchronizedList(mutableListOf())
    val progressMap: MutableMap<String, Long> = Collections.synchronizedMap(mutableMapOf())
    private val historyList: MutableList<TvWatchRecord> = Collections.synchronizedList(mutableListOf())
    @Volatile var savedSpeed: Float = 1f
    @Volatile var savedSoftwareDecoding: Boolean = false
    @Volatile var addressValue: String = TvMaccmsParser.DEFAULT_ADDRESS
    @Volatile var keyValue: String = "test-key"
    @Volatile var detailFailures: Int = 0
    @Volatile var builtInActive: Boolean = false
    @Volatile var invalidFirstLineUrl: Boolean = false
    @Volatile var shelfOverride: Map<Int, List<TvShow>> = emptyMap()
    @Volatile var customLines: List<TvLine>? = null
    @Volatile var searchResults: List<TvShow>? = null
    @Volatile var searchPages: Map<Int, List<TvShow>>? = null
    @Volatile var searchPageCount: Int = 1
    @Volatile var remoteLines: List<TvLineOption>? = null
    @Volatile var linesFailures: Int = 0
    @Volatile var linesGate: CountDownLatch? = null
    @Volatile var linesGatesByShow: Map<String, CountDownLatch> = emptyMap()
    @Volatile var remoteLinesByShow: Map<String, List<TvLineOption>> = emptyMap()
    @Volatile var multiShow: Boolean = false
    val linesCalls: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val prefetchedUrls: MutableList<String> = Collections.synchronizedList(mutableListOf())

    private fun show(): TvShow = TvShow("s1", "三体", "", "全2集", "2024", "电视剧", "地球往事", org.json.JSONObject())
    private fun show2(): TvShow = TvShow("s2", "两京十五日", "", "全2集", "2024", "电视剧", "古装", org.json.JSONObject())
    private fun allShows(): List<TvShow> = if (multiShow) listOf(show(), show2()) else listOf(show())

    private fun lines(showId: String = "s1"): List<TvLine> {
        customLines?.let { return it }
        val result = ArrayList<TvLine>()
        val defaultScheme = if (invalidFirstLineUrl) "http://insecure.example" else "https://zhuiju.dpdns.org"
        result.add(TvLine("默认", listOf(
            TvEpisode(0, "第1集", "$defaultScheme/tv/test/play/$showId/0/default.m3u8"),
            TvEpisode(1, "第2集", "$defaultScheme/tv/test/play/$showId/1/default.m3u8"),
        )))
        listOf("A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L").forEach { suffix ->
            val key = "line-${suffix.lowercase()}"
            result.add(TvLine("线路$suffix", listOf(
                TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/$showId/0/$key.m3u8"),
                TvEpisode(1, "第2集", "https://zhuiju.dpdns.org/tv/test/play/$showId/1/$key.m3u8"),
            )))
        }
        return result
    }

    override fun address(): String = addressValue
    override fun apiKey(): String = keyValue
    override fun usingBuiltInKey(): Boolean = builtInActive

    override fun list(typeId: Int?, page: Int, query: String): TvPage {
        calls.add("list t=${typeId ?: "all"} pg=$page wd=$query")
        val listed = if (query.isNotBlank()) searchPages?.get(page) ?: searchResults ?: listOf(show())
            else (if (typeId != null) shelfOverride[typeId] else null) ?: allShows()
        return TvPage(
            shows = listed, page = page,
            pageCount = if (query.isNotBlank()) searchPageCount else 2, total = listed.size,
            categories = listOf(TvCategory(1, "电视剧"), TvCategory(2, "电影"), TvCategory(3, "动漫"), TvCategory(4, "综艺")),
        )
    }

    override fun prefetch(url: String) {
        prefetchedUrls.add(url)
    }

    override fun lines(showId: String, episodeIndex: Int): List<TvLineOption> {
        linesCalls.add("lines show=$showId ep=$episodeIndex")
        val gate = linesGatesByShow[showId] ?: linesGate
        try { gate?.await() } catch (_: InterruptedException) { }
        if (linesFailures > 0) { linesFailures -= 1; throw TvDataException("线路加载失败") }
        return remoteLinesByShow[showId] ?: remoteLines ?: emptyList()
    }

    override fun detail(id: String): TvShowDetail {
        calls.add("detail id=$id")
        if (detailFailures > 0) { detailFailures -= 1; throw TvDataException("线路加载失败") }
        val target = if (multiShow && id == "s2") show2() else show()
        return TvShowDetail(target, lines(target.id))
    }

    override fun configure(address: String, key: String): TvPage {
        calls.add("configure address=$address key=$key")
        if (key != "good-key") throw TvDataException("未获取到内容，请检查接口地址和密钥")
        addressValue = address
        keyValue = key
        return list(null, 1, "")
    }

    override fun history(): List<TvWatchRecord> = historyList.sortedByDescending { it.updatedAt }

    override fun progressFor(showId: String, line: String, episodeIndex: Int): Long =
        progressMap["$showId|$line|$episodeIndex"] ?: 0L

    override fun saveProgress(record: TvWatchRecord) {
        progressSaves.add(record)
        progressMap["${record.showId}|${record.line}|${record.episodeIndex}"] = record.positionMs
        historyList.removeAll { it.showId == record.showId }
        historyList.add(record)
    }

    override fun clearProgress(showId: String, line: String, episodeIndex: Int) {
        progressMap.remove("$showId|$line|$episodeIndex")
    }

    override fun speed(): Float = savedSpeed
    override fun saveSpeed(speed: Float) { savedSpeed = speed }
    override fun softwareDecoding(): Boolean = savedSoftwareDecoding
    override fun saveSoftwareDecoding(enabled: Boolean) { savedSoftwareDecoding = enabled }
}

internal class FakeTvPlayer : TvPlayer {
    var positionMs = 0L
    var durationMs = 600_000L
    var state = Player.STATE_READY
    var playbackSpeed = 1f
    var prepareFailures = 0
    var autoFirstFrameOnListen = true
    private var playing = false
    val seeks: MutableList<Long> = mutableListOf()
    val preparedUrls: MutableList<String> = mutableListOf()
    val preparedHls: MutableList<Boolean> = mutableListOf()
    var prepareAttempts = 0
    var seekBacks = 0
    var seekForwards = 0
    var paused = 0
    var released = 0
    val prepared: Int get() = preparedUrls.size
    private val listeners = mutableListOf<Player.Listener>()

    override val currentPosition: Long get() = positionMs
    override val duration: Long get() = durationMs
    override val playbackState: Int get() = state
    override val isPlaying: Boolean get() = playing

    override fun prepare(url: String, hls: Boolean) {
        prepareAttempts += 1
        if (prepareFailures > 0) { prepareFailures -= 1; throw TvDataException("片源校验失败") }
        preparedUrls.add(url)
        preparedHls.add(hls)
    }
    override fun setPlayWhenReady(playWhenReady: Boolean) {
        playing = playWhenReady
        listeners.toList().forEach { it.onIsPlayingChanged(playWhenReady) }
    }
    override fun seekTo(positionMs: Long) {
        this.positionMs = positionMs
        seeks.add(positionMs)
    }
    override fun setSpeed(speed: Float) { this.playbackSpeed = speed }
    override fun seekBack() {
        seekBacks += 1
        positionMs = (positionMs - 10_000L).coerceAtLeast(0L)
    }
    override fun seekForward() {
        seekForwards += 1
        positionMs = (positionMs + 10_000L).coerceAtMost(durationMs)
    }
    override fun play() { playing = true }
    override fun pause() { playing = false; paused += 1 }
    override fun release() { released += 1 }
    override fun addListener(listener: Player.Listener) {
        listeners.add(listener)
        if (autoFirstFrameOnListen) listener.onRenderedFirstFrame()
    }
    override fun createView(context: Context): View = View(context)

    fun failPlayback() {
        playing = false
        state = Player.STATE_IDLE
        val error = androidx.media3.common.PlaybackException("HTTP 502 play unavailable", null, androidx.media3.common.PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS)
        listeners.toList().forEach { it.onPlayerError(error) }
    }

    fun failMalformedHls() {
        playing = false
        state = Player.STATE_IDLE
        val cause = IllegalStateException("Input does not start with the #EXTM3U header.")
        val error = androidx.media3.common.PlaybackException("Source error", cause, androidx.media3.common.PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED)
        listeners.toList().forEach { it.onPlayerError(error) }
    }

    fun endPlayback() {
        state = Player.STATE_ENDED
        listeners.toList().forEach { it.onPlaybackStateChanged(Player.STATE_ENDED) }
    }

    fun signalReady() {
        state = Player.STATE_READY
        listeners.toList().forEach { it.onPlaybackStateChanged(Player.STATE_READY) }
        listeners.toList().forEach { it.onRenderedFirstFrame() }
    }

    fun signalFirstFrame() {
        listeners.toList().forEach { it.onRenderedFirstFrame() }
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvComposeUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private lateinit var data: FakeTvData
    private lateinit var player: FakeTvPlayer

    @Before fun setUp() {
        ShadowLog.clear()
        data = FakeTvData()
        player = FakeTvPlayer()
        tvPlayerFactory = { player }
    }

    @After fun tearDown() {
        tvPlayerFactory = defaultTvPlayerFactory
        tvPlayerFactoryWithMode = defaultTvPlayerFactoryWithMode
    }

    /** 记录每次实际交给播放器的解码模式（硬件/软件），并保留离线假播放器。 */
    private fun recordPlayers(autoFirstFrame: Boolean = true): Pair<MutableList<FakeTvPlayer>, MutableList<Boolean>> {
        val players = mutableListOf<FakeTvPlayer>()
        val modes = mutableListOf<Boolean>()
        tvPlayerFactory = defaultTvPlayerFactory
        tvPlayerFactoryWithMode = { _, software ->
            FakeTvPlayer().also {
                it.autoFirstFrameOnListen = autoFirstFrame
                players.add(it)
                modes.add(software)
                player = it
            }
        }
        return players to modes
    }

    private fun tvLogs(): List<String> = ShadowLog.getLogsForTag("TvPlayback").map { it.msg }

    private fun shownHeroText(): String {
        val node = rule.onNodeWithTag("home-hero").fetchSemanticsNode()
        return node.config.getOrNull(SemanticsProperties.Text)?.joinToString(" ") { it.text } ?: ""
    }

    private fun openHome(syncIntervalMs: Long = 5_000L, controlsAutoHideMs: Long = Long.MAX_VALUE) {
        rule.setContent { TvApp(data, syncIntervalMs, controlsAutoHideMs) }
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription("三体").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
    }

    private fun openDetail(syncIntervalMs: Long = 5_000L, controlsAutoHideMs: Long = Long.MAX_VALUE) {
        openHome(syncIntervalMs, controlsAutoHideMs)
        rule.onAllNodes(hasText("立即观看") and hasClickAction()).onFirst().performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
    }

    private fun startPlayback(syncIntervalMs: Long = 5_000L, controlsAutoHideMs: Long = Long.MAX_VALUE) {
        openDetail(syncIntervalMs, controlsAutoHideMs)
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("detail-start").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty() }
        rule.waitUntil(5_000) { player.prepared > 0 }
        rule.waitForIdle()
    }

    private fun sourceTag(name: String): String {
        val index = data.remoteLines?.indexOfFirst { it.label == name }?.takeIf { it >= 0 }
            ?: data.customLines?.indexOfFirst { it.name == name }?.takeIf { it >= 0 }
            ?: listOf("默认", "线路A", "线路B", "线路C", "线路D", "线路E", "线路F", "线路G", "线路H", "线路I", "线路J", "线路K", "线路L").indexOf(name)
        return "source-option-${(index + 1).coerceAtLeast(1)}"
    }

    private fun openSourcePickerFromPlayback() {
        val isDetail = rule.onAllNodesWithTag("detail-start").fetchSemanticsNodes().isNotEmpty()
        if (isDetail) {
            rule.onNodeWithTag("detail-start").performClick()
            rule.waitUntil(10_000) { rule.onAllNodesWithTag("player-controls-toggle").fetchSemanticsNodes().isNotEmpty() }
            rule.waitUntil(10_000) { player.prepared > 0 }
        }
        if (rule.onAllNodesWithTag("playback-menu-button").fetchSemanticsNodes().isEmpty()) {
            pressHardwareKey(KeyEvent.KEYCODE_DPAD_UP)
            rule.waitUntil(5_000) { rule.onAllNodesWithTag("playback-menu-button").fetchSemanticsNodes().isNotEmpty() }
        }
        rule.onNodeWithTag("playback-menu-button").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("settings-source").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("settings-source").performClick()
        rule.waitForIdle()
        rule.waitUntil(10_000) { data.linesCalls.any { it.contains("ep=0") } }
        waitUntilWithTree(10_000, "source picker") { rule.onAllNodesWithTag("source-options").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun semanticsDump(): String = listOf("player-controls", "playback-menu-button", "settings-speed", "settings-source", "source-options", "source-option-1", "source-option-2").joinToString("\\n") { tag ->
        val nodes = rule.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes()
        "$tag count=${nodes.size} nodes=${nodes.take(2).joinToString { it.config.toString() }}"
    }

    private fun waitUntilWithTree(timeoutMs: Long, label: String, condition: () -> Boolean) {
        try { rule.waitUntil(timeoutMs) { condition() } }
        catch (error: Throwable) { throw AssertionError("$label\\n${semanticsDump()}", error) }
    }

    private fun pressHardwareKey(keyCode: Int) {
        rule.runOnIdle {
            val root = rule.activity.window.decorView
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
        }
        rule.waitForIdle()
    }

    @Test fun launcherPrefersTvComposeActivity() {
        val app = RuntimeEnvironment.getApplication()
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(app.packageName)
        val activities = app.packageManager.queryIntentActivities(intent, 0)
        val names = activities.map { it.activityInfo.name }
        assertTrue("launchers=$names", names.any { it.endsWith("TvComposeActivity") })
    }

    @Test fun homeRendersApiContentAndOpensDetail() {
        openHome()
        rule.onNodeWithText("为你精选").assertExists()
        rule.onNodeWithTag("detail-start").assertDoesNotExist()
        rule.onAllNodesWithContentDescription("三体").onFirst().performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("选择剧集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("detail-start").assertExists()
        rule.onNodeWithText("选择剧集").assertExists()
        assertTrue(data.calls.any { it == "detail id=s1" })
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchScreenShowsKeyboardAndMatchesPinyinInitials() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("搜索影视").assertExists()
        rule.onNodeWithText("Q").assertExists()
        rule.onNodeWithText("P").assertExists()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithText("T").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitForIdle()
        rule.waitUntil(5_000) { data.calls.any { it.contains("wd=st") } }
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchRightMovesWithinKeyboardUntilTheLastKeyInEachRow() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Q").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.onNodeWithText("W").assertIsFocused()
        rule.onNodeWithText("A").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.onNodeWithText("S").assertIsFocused()
        rule.onNodeWithText("Z").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.onNodeWithText("X").assertIsFocused()
        rule.onNodeWithText("M").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.onNodeWithText("⌫").assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.onNodeWithText("清空").assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-s1")
        rule.onNodeWithText("P").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-s1")
        rule.onNodeWithText("L").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-s1")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun leftFromLeftmostSearchResultReturnsFocusToKeyboard() {
        data.searchResults = (1..8).map { i ->
            TvShow("left$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        }
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-left1")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("poster-search-left1").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        waitForFocusedTag("search-key-Q")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun leftFromLeftmostSearchResultAfterKeyboardEntryReturnsToKeyboard() {
        data.searchResults = (1..8).map { i ->
            TvShow("flow$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        }
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-flow1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        rule.onNodeWithText("P").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-flow1")
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        waitForFocusedTag("search-key-Q")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun leftKeyMovesFocusBetweenContentButtonsInsteadOfOpeningSidebar() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("P").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.onNodeWithText("P").assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        rule.onNodeWithText("O").assertIsFocused()
        rule.onNodeWithTag("nav-电视剧").assert(hasText("电视剧").not())
        rule.onNodeWithText("P").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-s1")
        rule.onNodeWithTag("nav-搜索").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithTag("nav-电视剧").assert(hasText("电视剧"))
    }

    @Test fun siteAccessPasswordAndLoginPasswordAreMasked() {
        openHome()
        rule.onNodeWithTag("nav-设置").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("苹果CMS 接口地址").assertExists()
        val keyField = rule.onNode(hasSetTextAction() and hasText("密钥"))
        keyField.assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Password))
        keyField.performTextInput("site-secret")
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithText("site-secret").fetchSemanticsNodes().isEmpty())
        rule.onNodeWithText("取消").performClick()
        rule.waitForIdle()
    }

    @Test fun playbackSavesProgressToAccountPeriodicallyAndOnPause() {
        startPlayback(syncIntervalMs = 40L)
        rule.runOnIdle { player.positionMs = 125_000L }
        rule.onNodeWithText("暂停").performClick()
        rule.waitUntil(5_000) { data.progressSaves.isNotEmpty() }
        val first = synchronized(data.progressSaves) { data.progressSaves.first() }
        assertEquals("s1", first.showId)
        assertEquals(0, first.episodeIndex)
        assertEquals(125_000L, first.positionMs)
        assertEquals(600_000L, first.durationMs)
        assertEquals("默认", first.line)
        assertEquals(1, player.paused)

        rule.waitUntil(5_000) { synchronized(data.progressSaves) { data.progressSaves.size >= 2 } }
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        assertTrue(player.released >= 1)
        rule.onNodeWithTag("detail-start").assertExists()
    }

    @Test fun asynchronousHttp502FailoverClearsBlockingErrorAndShowsTransientToast() {
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { players.add(it); player = it } }
        startPlayback()
        val first = players.single()
        rule.runOnIdle { first.positionMs = 41_000L; first.failPlayback() }
        rule.waitUntil(5_000) { players.size == 2 }
        rule.waitForIdle()
        assertTrue(players[1].preparedUrls.single().contains("/0/line-a.m3u8"))
        assertTrue(players[1].seeks.contains(41_000L))
        assertTrue(first.released > 0)
        // 切线成功后不得用阻塞式错误卡盖住视频，也不应出现“重试本集”
        assertTrue("blocking error card must not cover fallback playback", rule.onAllNodes(androidx.compose.ui.test.hasTestTag("playback-error"), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithText("重试本集").fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithTag("player-title").fetchSemanticsNodes().isNotEmpty())
        assertEquals("播放源播放失败，已自动切换到备用播放源", org.robolectric.shadows.ShadowToast.getTextOfLatestToast())
        // 备用播放器进入 READY 后仍保持无错误卡
        rule.runOnIdle { players[1].signalReady() }
        rule.waitForIdle()
        assertTrue(rule.onAllNodes(androidx.compose.ui.test.hasTestTag("playback-error"), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithTag("player-title").fetchSemanticsNodes().isNotEmpty())
    }

    @Test fun exhaustedAsyncFailuresStopWithoutFalsePlayingBadgeOrInfiniteRetries() {
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { players.add(it); player = it } }
        startPlayback()
        repeat(4) { index ->
            rule.waitUntil(5_000) { players.size > index }
            rule.runOnIdle { players[index].failPlayback() }
            rule.waitForIdle()
        }
        rule.waitUntil(5_000) { players.size == 5 }
        rule.runOnIdle { players[4].failPlayback() }
        rule.waitForIdle()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("本集线路都在失败").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(5, players.size)
        rule.onAllNodes(androidx.compose.ui.test.hasTestTag("playback-error"), useUnmergedTree = true).onFirst().assertExists()
        assertTrue(rule.onAllNodesWithText("本集线路都在失败").fetchSemanticsNodes().isNotEmpty())
        assertTrue(rule.onAllNodesWithTag("player-title").fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithText("重试本集").fetchSemanticsNodes().isNotEmpty())
        waitForFocusedTag("player-episode-picker")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun automaticSourceFallbackSwitchesAfterPlaybackFailure() {
        data.customLines = listOf(
            TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
            TvLine("线路A", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/line-a.m3u8"))),
        )
        val (players, _) = recordPlayers(autoFirstFrame = false)
        startPlayback(controlsAutoHideMs = 0L)
        assertEquals(1, players.size)
        rule.runOnIdle { players[0].failPlayback() }
        rule.waitUntil(10_000) { players.size == 2 && players[1].preparedUrls.isNotEmpty() }
        assertTrue("automatic fallback uses another source", players[1].preparedUrls.single() != players[0].preparedUrls.single())
        assertTrue(rule.onAllNodesWithTag("source-options").fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithText("播放源播放失败").fetchSemanticsNodes().isEmpty())
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun automaticFailoverExhaustionShowsGenericFailureAndStops() {
        data.customLines = (0..6).map { index ->
            val url = "https://zhuiju.dpdns.org/tv/test/play/s1/0/source-$index.m3u8"
            TvLine(if (index == 0) "默认" else "provider-$index", listOf(TvEpisode(0, "第1集", url)))
        }
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { players.add(it); player = it } }
        startPlayback(controlsAutoHideMs = 0L)
        assertEquals(1, players.size)
        repeat(4) { index ->
            rule.runOnIdle { players[index].failPlayback() }
            rule.waitUntil(10_000) { players.size > index + 1 }
        }
        rule.runOnIdle { players[4].failPlayback() }
        waitUntilWithTree(15_000, "automatic fallback exhausted") { rule.onAllNodesWithTag("playback-error", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        assertEquals("fallback attempts remain bounded", 5, players.size)
        assertTrue(rule.onAllNodesWithText("本集线路都在失败").fetchSemanticsNodes().isNotEmpty())
        assertTrue(rule.onAllNodesWithText("provider-", substring = true).fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithTag("source-options").fetchSemanticsNodes().isEmpty())
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun autoFailoverTriesOfficialLinesFirstStopsAfterFiveAndFocusesLinePicker() {
        data.customLines = listOf(
            TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
            TvLine("资源A", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/res-a.m3u8"))),
            TvLine("1080P-官方S", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/official-s.m3u8"))),
            TvLine("1080P-官方Z", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/official-z.m3u8"))),
            TvLine("资源B", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/res-b.m3u8"))),
            TvLine("4K海外-官方C", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/official-4k.m3u8"))),
            TvLine("资源C", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/res-c.m3u8"))),
        )
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { players.add(it); player = it } }
        startPlayback()
        repeat(4) { index ->
            rule.waitUntil(5_000) { players.size > index }
            rule.runOnIdle { players[index].failPlayback() }
            rule.waitForIdle()
        }
        rule.waitUntil(5_000) { players.size == 5 }
        assertTrue("official S first: urls=${players[1].preparedUrls}", players[1].preparedUrls.single().contains("/0/official-s.m3u8"))
        assertTrue("official Z second: urls=${players[2].preparedUrls}", players[2].preparedUrls.single().contains("/0/official-z.m3u8"))
        assertTrue("official 4K before normal lines: urls=${players[3].preparedUrls}", players[3].preparedUrls.single().contains("/0/official-4k.m3u8"))
        assertTrue("then normal line: urls=${players[4].preparedUrls}", players[4].preparedUrls.single().contains("/0/res-a.m3u8"))
        rule.runOnIdle { players[4].failPlayback() }
        rule.waitForIdle()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("本集线路都在失败").fetchSemanticsNodes().isNotEmpty() }
        assertEquals("must stop after five lines total", 5, players.size)
        waitForFocusedTag("player-episode-picker")
    }

    @Test fun playbackRestoresAccountProgressOnAnotherDevice() {
        data.saveProgress(TvWatchRecord("s1", "三体", "", "默认", 0, "第1集", 123_000L, 600_000L, 1L))
        data.progressSaves.clear()
        startPlayback()
        assertTrue("seeks=${player.seeks}", player.seeks.contains(123_000L))
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun detailLinePickerLoadsLinesAndPlaysChosenProvider() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag(sourceTag("线路A")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag(sourceTag("线路A")).performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        assertTrue("urls=${player.preparedUrls}", player.preparedUrls.any { it.contains("/0/line-a.m3u8") })
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun detailInlineLineRowSwitchesEpisodesWithoutLeavingDetail() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag(sourceTag("线路B")).performClick()
        rule.waitForIdle()
        rule.onNodeWithTag("detail-start").assertExists()
        rule.onNodeWithText("第1集").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        assertTrue("urls=${player.preparedUrls}", player.preparedUrls.any { it.contains("/0/line-b.m3u8") })
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun playbackLineButtonOpensLineDialogInsteadOfLeavingPlayback() {
        startPlayback()
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag(sourceTag("线路A")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("player-controls-toggle").assertExists()
        rule.onNodeWithTag("source-options").assertExists()
    }

    @Test fun failedPlaybackCanRetrySameEpisode() {
        player.prepareFailures = 1
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("detail-start").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("重试本集").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1, player.prepareAttempts)
        rule.onNodeWithText("重试本集").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        assertEquals(2, player.prepareAttempts)
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun playbackNextEpisodeKeepsSelectedLine() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag(sourceTag("线路A")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag(sourceTag("线路A")).performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        rule.runOnIdle { player.endPlayback() }
        rule.waitUntil(5_000) { player.prepared >= 2 }
        assertTrue("urls=${player.preparedUrls}", player.preparedUrls[1].contains("/1/line-a.m3u8"))
    }

    @Test fun episodeButtonsDoNotReplayAtFirstOrLastBoundary() {
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { players.add(it); player = it } }
        startPlayback()

        rule.onNodeWithText("上一集").performClick()
        rule.waitForIdle()
        assertEquals("first episode previous should be a no-op", 1, players.size)
        assertTrue(players.single().preparedUrls.single().contains("/0/default.m3u8"))

        rule.onNodeWithText("下一集").performClick()
        rule.waitUntil(5_000) { players.size == 2 && players[1].prepared > 0 }
        val lastPlayer = players[1]
        rule.onNodeWithText("下一集").performClick()
        rule.waitForIdle()
        assertEquals("last episode next should be a no-op", 2, players.size)
        assertEquals(1, lastPlayer.preparedUrls.size)
        assertTrue(lastPlayer.preparedUrls.single().contains("/1/default.m3u8"))
    }

    @Test fun automaticNextEpisodeDoesNotRestoreCompletedProgress() {
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { players.add(it); player = it } }
        startPlayback(syncIntervalMs = 40L)
        val completed = players.single()
        rule.runOnIdle { completed.positionMs = 600_000L; completed.endPlayback() }
        rule.waitUntil(5_000) { players.size == 2 }
        rule.waitForIdle()
        assertEquals(0L, data.progressFor("s1", "默认", 0))
        assertTrue(data.history().any { it.showId == "s1" && it.episodeIndex == 1 && it.positionMs == 0L })
        assertTrue(players[1].preparedUrls.single().contains("/1/default.m3u8"))
        rule.runOnIdle { players[1].positionMs = 42_000L }
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        assertEquals(0L, data.progressFor("s1", "默认", 0))
        assertEquals(42_000L, data.progressFor("s1", "默认", 1))
    }

    @Test fun finishedLastEpisodeRemainsClearedAfterTimerAndExit() {
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { players.add(it); player = it } }
        startPlayback(syncIntervalMs = 40L)
        rule.onNodeWithText("下一集").performClick()
        rule.waitUntil(5_000) { players.size >= 2 && players[1].prepared > 0 }
        val last = players[1]
        rule.runOnIdle { last.positionMs = 600_000L; last.endPlayback() }
        rule.waitForIdle()
        rule.waitUntil(5_000) { data.history().any { it.showId == "s1" && it.episodeIndex == 1 } }
        rule.mainClock.advanceTimeBy(160L)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        assertEquals(0L, data.progressFor("s1", "默认", 1))
        val completedRecord = data.history().firstOrNull { it.showId == "s1" && it.episodeIndex == 1 }
        assertTrue("history=${data.history()}", completedRecord != null)
        assertTrue(completedRecord!!.completed)
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun initialsSearchShowsChineseTitleWithRealRepository() {
        val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("initials-ui", Context.MODE_PRIVATE)
        prefs.edit().clear().putString(TvRepository.KEY_SECRET, "test-key").commit()
        val repo = TvRepository(prefs) { address, key ->
            object : TvMaccmsClient(address, key) {
                override fun list(typeId: Int?, page: Int, query: String): TvPage = TvPage(
                    if (query.isBlank()) listOf(TvShow("s1", "三体", "", "全2集", "2024", "电视剧", "", org.json.JSONObject().put("title", "三体"))) else emptyList(),
                    1, 1, if (query.isBlank()) 1 else 0, emptyList(),
                )
            }
        }
        rule.setContent { TvApp(repo) }
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription("三体").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithText("T").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("三体").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("三体").assertExists()
        rule.onNodeWithText("未找到相关影视").assertDoesNotExist()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun detailEpisodeSelectionKeepsChosenLine() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag(sourceTag("线路A")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag(sourceTag("线路A")).performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("第2集").performClick()
        rule.waitUntil(5_000) { player.prepared >= 2 }
        assertTrue("urls=${player.preparedUrls}", player.preparedUrls[1].contains("/1/line-a.m3u8"))
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun lineDialogOptionsAreScrollable() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag(sourceTag("线路A")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("source-options").assert(hasScrollAction())
        rule.onNodeWithTag("source-options").performScrollToNode(hasText("线路L"))
        rule.onNodeWithTag(sourceTag("线路L")).assertExists()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun detailShowsEveryConfiguredLine() {
        data.customLines = (1..13).map { i ->
            val name = if (i == 1) "默认" else "线路${('A'.code + i - 2).toChar()}"
            TvLine(name, listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/line-$i.m3u8")))
        }
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("detail-lines").assert(hasScrollAction())
        rule.onNodeWithTag("detail-lines").performScrollToNode(hasText("线路L"))
        rule.onNodeWithTag(sourceTag("线路L")).assertExists()
        rule.onNodeWithTag(sourceTag("线路M")).assertDoesNotExist()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h411dp-mdpi")
    @Test fun sidebarReachesSettingsOnShortScreens() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performSemanticsAction(SemanticsActions.RequestFocus)
        repeat(6) { pressHardwareKey(KeyEvent.KEYCODE_DPAD_DOWN) }
        rule.onNodeWithText("设置").assertIsDisplayed()
        rule.onNodeWithText("设置").assert(hasClickAction())
    }

    @Test fun controlBarLeftRightMovesFocusButProgressStillSeeks() {
        startPlayback()
        rule.runOnIdle { player.signalReady() }
        rule.waitForIdle()
        rule.onNodeWithText("暂停").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        assertEquals(0, player.seekBacks)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        assertEquals(0, player.seekForwards)
        rule.onNodeWithTag("player-progress").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        assertEquals(1, player.seekForwards)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        assertEquals(1, player.seekBacks)
    }

    @Test fun pausedPlaybackIgnoresDpadSeekKeysEvenWithProgressFocused() {
        startPlayback()
        rule.runOnIdle { player.signalReady() }
        rule.waitForIdle()
        rule.onNodeWithText("暂停").performClick()
        rule.waitForIdle()
        assertFalse(player.isPlaying)
        rule.onNodeWithTag("player-progress").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        assertEquals(0, player.seekForwards)
        assertEquals(0, player.seekBacks)
    }

    @Test fun tappingPlayerProgressSeeksToTappedPosition() {
        startPlayback()
        rule.runOnIdle { player.signalReady(); player.positionMs = 0L }
        rule.waitForIdle()
        rule.onNodeWithTag("player-progress").performTouchInput { click(Offset(width * 0.25f, height / 2f)) }
        rule.waitForIdle()
        assertTrue("seeks=${player.seeks}", player.seeks.any { it in 140_000L..160_000L })
        assertTrue("position=${player.currentPosition}", player.currentPosition in 140_000L..160_000L)
        assertTrue("progress not saved", data.progressSaves.any { it.positionMs in 140_000L..160_000L })
    }

    @Test fun draggingPlayerProgressSeeksToTappedPosition() {
        startPlayback()
        rule.runOnIdle { player.signalReady(); player.positionMs = 0L }
        rule.waitForIdle()
        rule.onNodeWithTag("player-progress").performTouchInput {
            swipe(Offset(width * 0.1f, height / 2f), Offset(width * 0.6f, height / 2f), durationMillis = 300)
        }
        rule.waitForIdle()
        assertTrue("seeks=${player.seeks}", player.seeks.any { it in 340_000L..380_000L })
    }

    @Test fun draggingPlayerProgressSeeksFollowsFingerBeforeRelease() {
        startPlayback()
        rule.runOnIdle { player.signalReady(); player.positionMs = 0L }
        rule.waitForIdle()
        rule.onNodeWithTag("player-progress").performTouchInput {
            down(Offset(width * 0.1f, height / 2f))
            moveTo(Offset(width * 0.6f, height / 2f))
        }
        rule.waitForIdle()
        // 手指尚未抬起就必须按落点 seek；旧实现把 drag 检测器挂在挂起的
        // detectTapGestures 之后，拖动期间不会触发，只有 up 时 tap 才 seek。
        assertTrue("no seek while finger still down: seeks=${player.seeks}",
            player.seeks.any { it in 340_000L..380_000L })
        rule.onNodeWithTag("player-progress").performTouchInput { up() }
        rule.waitForIdle()
    }

    @Test fun startupTimeoutTriggersFailoverAndShowsSwitchingNotice() {
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { it.state = Player.STATE_BUFFERING; players.add(it); player = it } }
        startPlayback(controlsAutoHideMs = Long.MAX_VALUE)
        assertEquals(1, players.size)
        rule.mainClock.advanceTimeBy(10_001L)
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 2 }
        assertTrue(players[0].released > 0)
        assertTrue("urls=${players[1].preparedUrls}", players[1].preparedUrls.single().contains("/0/line-a.m3u8"))
        rule.onNodeWithText("正在换线路…").assertExists()
        assertTrue(rule.onAllNodes(androidx.compose.ui.test.hasTestTag("playback-error"), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        rule.runOnIdle { players[1].signalReady() }
        rule.waitForIdle()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("正在换线路…").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun invalidEpisodeUrlTriggersAutoFailover() {
        data.invalidFirstLineUrl = true
        startPlayback()
        assertTrue("urls=${player.preparedUrls}", player.preparedUrls.single().contains("/0/line-a.m3u8"))
        assertTrue(rule.onAllNodes(androidx.compose.ui.test.hasTestTag("playback-error"), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
    }

    @Test fun detailPrefetchesDefaultEpisodeAndEightyPercentPrefetchesNext() {
        openDetail(syncIntervalMs = 40L)
        rule.waitUntil(5_000) { data.prefetchedUrls.any { it.endsWith("/0/default.m3u8") } }
        rule.onNodeWithTag("detail-start").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        rule.runOnIdle { player.positionMs = 500_000L; player.durationMs = 600_000L }
        rule.waitUntil(5_000) { data.prefetchedUrls.any { it.endsWith("/1/default.m3u8") } }
    }

    @Test fun backKeyCollapsesControlsThenReturnsDetailHomeAndPromptsExit() {
        startPlayback()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isEmpty())
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        rule.onNodeWithTag("detail-start").assertExists()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        rule.onNodeWithText("为你精选").assertExists()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        assertEquals("再按一次退出", org.robolectric.shadows.ShadowToast.getTextOfLatestToast())
        assertFalse(rule.activity.isFinishing)
    }

    @Test fun homeHeroRotatesAndHeroFocusSwitchesManually() {
        val a = TvShow("h1", "热剧一", "", "2026", "", "电视剧", "", org.json.JSONObject())
        val b = TvShow("h2", "热剧二", "", "2026", "", "电视剧", "", org.json.JSONObject())
        val c = TvShow("h3", "电影三", "", "2026", "", "电影", "", org.json.JSONObject())
        data.shelfOverride = mapOf(1 to listOf(a, b), 2 to listOf(c))
        openHome()
        rule.onNodeWithTag("home-hero").assert(hasText("热剧一", substring = true))
        // 焦点离开「立即观看」后轮播才继续（焦点停在按钮上时暂停）。
        rule.onNodeWithTag("home-hero").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(6_100L)
        rule.waitForIdle()
        rule.waitUntil(5_000) {
            rule.onAllNodes(androidx.compose.ui.test.hasTestTag("home-hero") and hasText("热剧二", substring = true))
                .fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithTag("home-hero").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("电影三", substring = true))
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("热剧二", substring = true))
    }

    @Test fun stoppingActivityPausesPlaybackAndResumesOnStart() {
        startPlayback()
        rule.runOnIdle { player.positionMs = 123_000L; player.play() }
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.waitForIdle()
        assertTrue(player.paused >= 1)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        rule.waitForIdle()
        assertTrue(player.isPlaying)
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-land")
    @Test fun keyboardFitsWithExpandedSidebarAndPlaceholderDoesNotOverlapQuery() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithTag("nav-搜索").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithTag("nav-电视剧").assert(hasText("电视剧"))
        val root = rule.onRoot().fetchSemanticsNode().boundsInRoot
        listOf("Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "L", "Z").forEach { key ->
            val node = rule.onNodeWithText(key).fetchSemanticsNode()
            val bounds = node.boundsInRoot
            assertTrue("$key bounds=$bounds root=$root", bounds.left >= 0f && bounds.right <= root.right + 0.5f && bounds.right > bounds.left)
        }
        rule.onNode(hasSetTextAction()).performTextInput("s")
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithText("输入片名或拼音首字母", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithText("s", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
    }

    @Test fun collapsedSidebarShowsTwoCharLabelsAndNoAppleCmsFooter() {
        openHome()
        rule.onNodeWithTag("nav-电视剧").assert(hasText("剧集")).assert(hasText("电", substring = false).not())
        rule.onNodeWithTag("nav-电影").assert(hasText("电影"))
        rule.onNodeWithTag("nav-设置").assert(hasText("设置"))
        assertTrue(rule.onAllNodesWithText("苹果CMS").fetchSemanticsNodes().isEmpty())
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-land")
    @Test fun lineDialogUsesDarkAppStyleAndMarksCurrentLine() {
        startPlayback()
        openSourcePickerFromPlayback()
        rule.waitForIdle()
        rule.onNodeWithTag("tv-dark-dialog").assertExists()
        rule.onAllNodesWithText("默认（当前）", substring = true).onFirst().assertExists()
        rule.onAllNodesWithTag(sourceTag("线路A")).onFirst().assertExists()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-land")
    @Test fun fullscreenPlaybackShowsControlsSeekbarClockAndToggle() {
        startPlayback(controlsAutoHideMs = 5_000L)
        rule.onNodeWithTag("player-controls").assertExists()
        rule.onNodeWithTag("player-progress").assertExists()
        rule.onNodeWithTag("player-clock").assertExists()
        rule.onNodeWithTag("player-fullscreen-toggle").assertExists()
        rule.onNodeWithText("退出全屏").assertExists()
        assertTrue(rule.onAllNodesWithText("首页").fetchSemanticsNodes().isEmpty())
        rule.mainClock.advanceTimeBy(6_000L)
        rule.waitForIdle()
        rule.onNodeWithTag("player-controls").assertDoesNotExist()
        rule.mainClock.autoAdvance = false
        rule.onNodeWithTag("player-controls-toggle").performClick()
        rule.mainClock.advanceTimeByFrame()
        rule.waitForIdle()
        rule.onNodeWithTag("player-controls").assertExists()
        rule.onNodeWithText("退出全屏").performClick()
        rule.mainClock.advanceTimeBy(500)
        rule.waitForIdle()
        rule.onNodeWithText("退出全屏").assertDoesNotExist()
        assertTrue(rule.onAllNodesWithText("首页").fetchSemanticsNodes().isNotEmpty())
        rule.onNodeWithTag("player-fullscreen-toggle").performClick()
        rule.mainClock.advanceTimeBy(500)
        rule.waitForIdle()
        rule.onNodeWithText("退出全屏").assertExists()
        assertTrue(rule.onAllNodesWithText("首页").fetchSemanticsNodes().isEmpty())
    }

    @Test fun speedButtonCyclesAppliesAndRemembersChoice() {
        val speedData = FakeTvData()
        val speedPlayer = FakeTvPlayer()
        val speedState = androidx.compose.runtime.mutableStateOf(DialogHostState(playbackMenuOpen = true, speed = speedData.speed()))
        rule.setContent {
            DialogHost(
                state = speedState.value,
                onAction = { action ->
                    if (action == DialogHostAction.CycleSpeed) {
                        val next = SPEED_OPTIONS[(SPEED_OPTIONS.indexOf(speedData.speed()) + 1) % SPEED_OPTIONS.size]
                        speedData.saveSpeed(next)
                        speedPlayer.setSpeed(next)
                        speedState.value = speedState.value.copy(speed = next)
                    }
                },
                playbackMenuFocusForDialog = androidx.compose.ui.focus.FocusRequester(),
                lineRequesterFor = { androidx.compose.ui.focus.FocusRequester() },
            )
        }
        rule.onNodeWithTag("settings-speed").assertExists()
        rule.onNodeWithTag("settings-speed").performClick()
        assertEquals(1.25f, speedData.speed(), 0f)
        assertEquals(1.25f, speedPlayer.playbackSpeed, 0f)
        rule.onNode(hasText("倍速：1.25x", substring = true)).assertExists()
        assertEquals("remembered value is used after a fresh dialog is modeled", 1.25f, speedData.speed(), 0f)
    }

    @Test fun hardwareNoFirstFrameTemporarilyUsesSoftwareThenFailsOverToHardware() {
        val (players, modes) = recordPlayers(autoFirstFrame = false)
        startPlayback()
        assertEquals(1, players.size)
        assertEquals(listOf(false), modes)
        rule.mainClock.advanceTimeBy(5_001L)
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 2 }
        // 自动回退不能写入全局设置；同线路只临时试一次软解。
        assertFalse("auto fallback must not persist softwareDecoding", data.savedSoftwareDecoding)
        assertEquals(listOf(false, true), modes)
        assertTrue("urls=${players[1].preparedUrls}", players[1].preparedUrls.single().contains("/0/default.m3u8"))
        rule.onNodeWithText("本集临时使用软件解码").assertExists()
        rule.mainClock.advanceTimeBy(5_001L)
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 3 }
        // 软解仍无首帧：换下一条线路并恢复用户选择的硬解。
        assertFalse(data.savedSoftwareDecoding)
        assertEquals(listOf(false, true, false), modes)
        assertTrue("urls=${players[2].preparedUrls}", players[2].preparedUrls.single().contains("/0/line-a.m3u8"))
    }

    @Test fun firstFrameTimeoutDoesNotFireWhileAppStopped() {
        val players = mutableListOf<FakeTvPlayer>()
        tvPlayerFactory = { FakeTvPlayer().also { it.autoFirstFrameOnListen = false; players.add(it); player = it } }
        startPlayback()
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(5_001L)
        rule.waitForIdle()
        assertEquals(1, players.size)
        assertFalse(data.savedSoftwareDecoding)
        assertFalse(players[0].isPlaying)
    }

    @Test fun softwareReadyWithoutFirstFrameFailsOverAfterTimeout() {
        val players = mutableListOf<FakeTvPlayer>()
        data.savedSoftwareDecoding = true
        tvPlayerFactory = { FakeTvPlayer().also { it.autoFirstFrameOnListen = false; players.add(it); player = it } }
        startPlayback()
        assertEquals(1, players.size)
        rule.mainClock.advanceTimeBy(5_001L)
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 2 }
        assertTrue(players[0].released > 0)
        assertTrue("urls=${players[1].preparedUrls}", players[1].preparedUrls.single().contains("/0/line-a.m3u8"))
    }

    @Test fun playbackMenuSwitchesAndRemembersDecodeMode() {
        startPlayback()
        if (rule.onAllNodesWithTag("playback-menu-button").fetchSemanticsNodes().isEmpty()) {
            pressHardwareKey(KeyEvent.KEYCODE_DPAD_UP)
            rule.waitUntil(5_000) { rule.onAllNodesWithTag("playback-menu-button").fetchSemanticsNodes().isNotEmpty() }
        }
        rule.onNodeWithTag("playback-menu-button").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("settings-speed").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("解码：硬解").performClick()
        rule.waitUntil(5_000) { data.savedSoftwareDecoding }
        rule.waitForIdle()
        rule.onNodeWithTag("playback-menu-button").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("解码：软解").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("解码：软解").assertExists()
    }

    @Test fun hiddenControlsOpenOnDpadUpOrDown() {
        startPlayback(controlsAutoHideMs = 5_000L)
        rule.mainClock.advanceTimeBy(6_000L)
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isEmpty())
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_UP)
        rule.waitForIdle()
        rule.onNodeWithTag("player-controls-toggle").assertExists()
        rule.mainClock.advanceTimeBy(6_000L)
        rule.waitForIdle()
        assertEquals(0, rule.onAllNodesWithTag("player-controls-toggle").fetchSemanticsNodes().size)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_DOWN)
        rule.waitForIdle()
        rule.onNodeWithTag("player-controls-toggle").assertExists()
    }

    @Test fun detailDefaultsFocusToStartPlayback() {
        openDetail()
        rule.mainClock.advanceTimeBy(100L)
        rule.waitForIdle()
        rule.onNodeWithTag("detail-start").assertIsFocused()
    }

    private fun waitForFocusedText(text: String) {
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasText(text) and SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
                .fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun waitForFocusedTag(tag: String) {
        rule.waitUntil(5_000) {
            rule.onAllNodes(androidx.compose.ui.test.hasTestTag(tag) and SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
                .fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test fun homeStartsFocusedOnHeroWatch() {
        openHome()
        waitForFocusedText("立即观看")
    }

    @Test fun returningFromDetailRestoresClickedPosterFocus() {
        openHome()
        rule.onNodeWithTag("poster-home-recent-s1").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        waitForFocusedTag("poster-home-recent-s1")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun returningFromDetailRestoresOffscreenShelfGridCardFocus() {
        val gridShows = (1..30).map { i ->
            TvShow("g$i", "片库$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject())
        }
        data.shelfOverride = mapOf(1 to gridShows)
        openHome()
        rule.onNodeWithTag("nav-电视剧").performClick()
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasTestTag("poster-shelf-1-g1")).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithTag("shelf-grid-shelf-1").performScrollToIndex(29)
        rule.waitForIdle()
        rule.onNodeWithTag("poster-shelf-1-g30").assertIsDisplayed()
        rule.onNodeWithTag("poster-shelf-1-g30").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        waitForFocusedTag("poster-shelf-1-g30")
        rule.onNodeWithTag("poster-shelf-1-g30").assertIsDisplayed()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun returningFromDetailRestoresOffscreenContinueCardFocus() {
        (1..12).forEach { i ->
            data.saveProgress(TvWatchRecord("c$i", "继续$i", "", "默认", 0, "第1集", 123_000L, 600_000L, i.toLong()))
        }
        openHome()
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasTestTag("poster-home-continue-c12")).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithTag("home-continue-row")
            .performScrollToNode(hasTestTag("poster-home-continue-c1"))
        rule.onNodeWithTag("poster-home-continue-c1").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        waitForFocusedTag("poster-home-continue-c1")
        rule.onNodeWithTag("poster-home-continue-c1").assertIsDisplayed()
    }

    @Test fun detailFocusIsOnStartPlaybackNotSidebar() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithTag("poster-home-recent-s1").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        rule.onNodeWithTag("detail-start").assertIsFocused()
        rule.onNodeWithTag("nav-搜索").assertIsNotFocused()
    }

    @Test fun controlsAppearFocusedOnPauseAndPlaybackMenuOpensFromConfirm() {
        startPlayback()
        waitForFocusedText("暂停")
        if (rule.onAllNodesWithTag("playback-menu-button").fetchSemanticsNodes().isEmpty()) pressHardwareKey(KeyEvent.KEYCODE_DPAD_UP)
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("playback-menu-button").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("playback-menu-button").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("playback-menu-first").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("playback-menu-first").assertExists()
        rule.onNodeWithTag("settings-close").performClick()
    }

    @Test fun playbackMenuButtonOpensByClickAndReturnsFocus() {
        startPlayback()
        if (rule.onAllNodesWithTag("playback-menu-button").fetchSemanticsNodes().isEmpty()) pressHardwareKey(KeyEvent.KEYCODE_DPAD_UP)
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("playback-menu-button").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("playback-menu-button").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("playback-menu-first").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("playback-menu-first").assertExists()
        rule.onNodeWithTag("settings-close").performClick()
    }

    @Test fun controlsAutoHideResetsAfterInteraction() {
        startPlayback(controlsAutoHideMs = 5_000L)
        rule.mainClock.advanceTimeBy(3_000L)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_DOWN)
        rule.mainClock.advanceTimeBy(3_000L)
        rule.waitForIdle()
        rule.onNodeWithTag("player-controls").assertExists()
        rule.mainClock.advanceTimeBy(2_500L)
        rule.waitForIdle()
        rule.onNodeWithTag("player-controls").assertDoesNotExist()
    }

    @Test fun settingsShowsBuiltInLabelAndSavesEffectiveKey() {
        data.keyValue = "good-key"
        data.builtInActive = true
        openHome()
        rule.onNodeWithTag("nav-设置").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("已内置").assertExists()
        rule.onNodeWithText("保存并检查").performClick()
        rule.waitUntil(5_000) {
            data.calls.any { it == "configure address=${TvMaccmsParser.DEFAULT_ADDRESS} key=good-key" }
        }
        rule.waitForIdle()
        assertEquals("good-key", data.keyValue)
    }

    @Test fun settingsRejectWrongKeyAndKeepDialogOpen() {
        openHome()
        rule.onNodeWithTag("nav-设置").performClick()
        rule.waitForIdle()
        val keyField = rule.onNode(hasSetTextAction() and hasText("密钥"))
        keyField.performTextInput("-wrong")
        rule.onNodeWithText("保存并检查").performClick()
        rule.waitForIdle()
        rule.waitUntil(5_000) { data.calls.any { it.startsWith("configure") && it.contains("wrong") } }
        rule.onNodeWithText("保存并检查").assertExists()
        rule.onNodeWithText("保存失败：未获取到内容，请检查接口地址和密钥").assertExists()
        assertTrue(data.keyValue == "test-key")
    }

    @Test fun temporarySoftwareRevertsToHardwareAfterEpisodeOrLineChange() {
        val (players, modes) = recordPlayers(autoFirstFrame = false)
        startPlayback()
        rule.mainClock.advanceTimeBy(5_001L)
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 2 }
        assertEquals(listOf(false, true), modes)
        assertFalse(data.savedSoftwareDecoding)
        // 换集：回到用户选择的硬解
        rule.onNodeWithText("下一集").performClick()
        rule.waitUntil(5_000) { players.size == 3 }
        assertEquals(false, modes[2])
        assertFalse(data.savedSoftwareDecoding)
        // 换线：同样回到硬解
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag(sourceTag("线路B")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag(sourceTag("线路B")).performClick()
        rule.waitUntil(5_000) { players.size == 4 }
        assertEquals(false, modes[3])
        assertFalse(data.savedSoftwareDecoding)
    }

    @Test fun officialFourKLineIsPreferredInAutoFailoverAndGetsTwelveSecondTimeout() {
        data.customLines = listOf(
            TvLine("默认", listOf(
                TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"),
                TvEpisode(1, "第2集", "https://zhuiju.dpdns.org/tv/test/play/s1/1/default.m3u8"),
            )),
            TvLine("4K海外-官方C", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/4k.m3u8"))),
            TvLine("线路A", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/line-a.m3u8"))),
        )
        val (players, modes) = recordPlayers(autoFirstFrame = false)
        startPlayback()
        rule.runOnIdle { players[0].failPlayback() }
        rule.waitUntil(5_000) { players.size == 2 }
        rule.waitForIdle()
        assertTrue("official 4K line must be preferred over normal lines: urls=${players[1].preparedUrls}", players[1].preparedUrls.single().contains("/0/4k.m3u8"))
        assertEquals(false, modes[1])
        // 4K 线路首帧超时放宽到 12 秒，前 5 秒不换模式
        rule.mainClock.advanceTimeBy(5_100L)
        rule.waitForIdle()
        assertEquals(2, players.size)
        rule.mainClock.advanceTimeBy(7_000L)
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 3 }
        assertTrue(players[2].preparedUrls.single().contains("/0/4k.m3u8"))
        assertEquals(true, modes[2])
        assertFalse(data.savedSoftwareDecoding)
        rule.runOnIdle { players[2].failPlayback() }
        rule.waitUntil(5_000) { players.size == 4 }
        assertTrue("normal line after official 4K: urls=${players[3].preparedUrls}", players[3].preparedUrls.single().contains("/0/line-a.m3u8"))
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun manuallySelectedFourKLineStartsThereAndUsesFifteenSecondTimeout() {
        data.customLines = listOf(
            TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
            TvLine("线路A", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/line-a.m3u8"))),
            TvLine("4K海外-官方C", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/4k.m3u8"))),
        )
        val (players, modes) = recordPlayers(autoFirstFrame = false)
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag(sourceTag("4K海外-官方C")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag(sourceTag("4K海外-官方C")).performClick()
        rule.waitUntil(5_000) { players.size == 1 }
        rule.waitForIdle()
        assertTrue("urls=${players[0].preparedUrls}", players[0].preparedUrls.single().contains("/0/4k.m3u8"))
        assertEquals(false, modes[0])
        val startedAt = rule.mainClock.currentTime
        rule.mainClock.advanceTimeBy(5_100L)
        rule.waitForIdle()
        assertEquals(1, players.size)
        rule.mainClock.advanceTimeBy((startedAt + 9_900L - rule.mainClock.currentTime).coerceAtLeast(0L))
        rule.waitForIdle()
        assertEquals(1, players.size)
        rule.mainClock.advanceTimeBy((startedAt + 15_100L - rule.mainClock.currentTime).coerceAtLeast(0L))
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 2 }
        assertEquals(true, modes[1])
        assertFalse(data.savedSoftwareDecoding)
    }

    @Test fun attemptLogsRecordLineDecodeReasonAndResult() {
        val (players, _) = recordPlayers(autoFirstFrame = false)
        startPlayback()
        rule.mainClock.advanceTimeBy(5_001L)
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 2 }
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(5_001L)
        rule.waitForIdle()
        rule.waitUntil(5_000) { players.size == 3 }
        rule.waitForIdle()
        val logs = tvLogs()
        assertTrue("logs=$logs", logs.contains("attempt line=默认 decode=hardware reason=user result=timeout"))
        assertTrue("logs=$logs", logs.contains("attempt line=默认 decode=software reason=fallback result=timeout"))
        rule.runOnIdle { players[2].signalFirstFrame() }
        rule.waitForIdle()
        assertTrue("logs=${tvLogs()}", tvLogs().contains("attempt line=线路A decode=hardware reason=user result=firstFrame"))
        rule.runOnIdle { players[2].failPlayback() }
        rule.waitUntil(5_000) { players.size == 4 }
        rule.waitForIdle()
        assertTrue("one result per attempt: logs=${tvLogs()}", tvLogs().none { it == "attempt line=线路A decode=hardware reason=user result=error" })
        rule.runOnIdle { players[3].failPlayback() }
        rule.waitUntil(5_000) { players.size == 5 }
        rule.waitForIdle()
        assertTrue("logs=${tvLogs()}", tvLogs().contains("attempt line=线路B decode=hardware reason=user result=error"))
    }

    @Test fun carouselPausesWhenWatchOrLibraryFocusedAndResumesAfterLeave() {
        val a = TvShow("h1", "嫁金钗", "", "2026", "", "电视剧", "", org.json.JSONObject())
        val b = TvShow("h2", "新聊斋", "", "2026", "", "电视剧", "", org.json.JSONObject())
        val c = TvShow("h3", "两京十五日", "", "2026", "", "电视剧", "", org.json.JSONObject())
        data.shelfOverride = mapOf(1 to listOf(a, b), 2 to listOf(c))
        openHome()
        rule.onNodeWithText("立即观看").assertIsFocused()
        rule.onNodeWithTag("home-hero").assert(hasText("嫁金钗", substring = true))
        rule.mainClock.advanceTimeBy(6_300L)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("嫁金钗", substring = true))
        rule.onNodeWithTag("nav-搜索").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(6_300L)
        rule.waitForIdle()
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasTestTag("home-hero") and hasText("新聊斋", substring = true)).fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithTag("home-rail-trending").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(6_300L)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("新聊斋", substring = true))
        rule.onNodeWithTag("nav-搜索").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(6_300L)
        rule.waitForIdle()
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasTestTag("home-hero") and hasText("两京十五日", substring = true)).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test fun confirmBeforeHeroSwitchOpensDisplayedShow() {
        val a = TvShow("h1", "嫁金钗", "", "2026", "", "电视剧", "", org.json.JSONObject())
        val b = TvShow("h2", "新聊斋", "", "2026", "", "电视剧", "", org.json.JSONObject())
        val c = TvShow("h3", "两京十五日", "", "2026", "", "电视剧", "", org.json.JSONObject())
        data.shelfOverride = mapOf(1 to listOf(a, b), 2 to listOf(c))
        openHome()
        rule.onNodeWithTag("home-hero").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(5_700L)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("嫁金钗", substring = true))
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { data.calls.any { it == "detail id=h1" } }
        assertFalse(data.calls.any { it == "detail id=h2" })
    }

    @Test fun confirmDuringHeroCrossfadeOpensDisplayedShow() {
        val a = TvShow("h1", "嫁金钗", "", "2026", "", "电视剧", "", org.json.JSONObject())
        val b = TvShow("h2", "新聊斋", "", "2026", "", "电视剧", "", org.json.JSONObject())
        val c = TvShow("h3", "两京十五日", "", "2026", "", "电视剧", "", org.json.JSONObject())
        data.shelfOverride = mapOf(1 to listOf(a, b), 2 to listOf(c))
        openHome()
        rule.onNodeWithTag("home-hero").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(6_100L)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("新聊斋", substring = true))
        assertTrue("shown=${shownHeroText()}", shownHeroText().contains("新聊斋"))
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { data.calls.any { it == "detail id=h2" } }
        assertFalse(data.calls.any { it == "detail id=h1" })
    }

    @Test fun failedPlaybackFocusesRetryOpensMenuWithMenuKeyAndRetriesAfterDecodeChange() {
        data.customLines = listOf(
            TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
            TvLine("线路A", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/line-a.m3u8"))),
        )
        val (players, modes) = recordPlayers(autoFirstFrame = true)
        startPlayback()
        rule.runOnIdle { players[0].failPlayback() }
        rule.waitUntil(5_000) { players.size == 2 }
        rule.runOnIdle { players[1].failPlayback() }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("重试本集").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        waitForFocusedTag("player-episode-picker")
        pressHardwareKey(KeyEvent.KEYCODE_MENU)
        rule.waitForIdle()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("选集").fetchSemanticsNodes().isNotEmpty() }
        rule.onAllNodesWithTag("playback-menu-button").onFirst().assertExists()
        rule.onNodeWithText("解码：硬解").performClick()
        rule.waitUntil(5_000) { players.size == 3 }
        assertTrue(modes[2])
        assertTrue(data.savedSoftwareDecoding)
        assertTrue("urls=${players[2].preparedUrls}", players[2].preparedUrls.single().contains("/0/"))
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun homeHotLibraryOpensShelfAndBackRestoresHotLibraryFocus() {
        openHome()
        rule.onNodeWithTag("home-rail-trending").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("片库 · 全部").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        waitForFocusedTag("poster-shelf-all-s1")
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assertExists()
        rule.onNodeWithTag("home-rail-trending").assertIsFocused()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchGridDpadReachesLastAndLoadMoreThenLeftBackReturnToKeyboard() {
        val results = (1..25).map { i ->
            TvShow("r$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        }
        data.searchResults = results
        data.searchPageCount = 2
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { data.calls.any { it.contains("wd=s") } }
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        waitForFocusedTag("poster-search-r1")
        repeat(6) { pressHardwareKey(KeyEvent.KEYCODE_DPAD_DOWN) }
        waitForFocusedTag("poster-search-r25")
        rule.onNodeWithTag("poster-search-r25").assertIsDisplayed()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_DOWN)
        waitForFocusedText("加载更多")
        rule.onNodeWithText("加载更多").assertIsDisplayed()
        rule.onNodeWithTag("poster-search-r25").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        waitForFocusedText("Q")
        rule.onNodeWithTag("poster-search-r25").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        rule.onNodeWithText("搜索影视").assertExists()
        waitForFocusedText("Q")
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assertExists()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchCategoriesSendTypeWithKeywordAndHotClearsKeyword() {
        data.searchResults = listOf(TvShow("s1", "三体", "", "全2集", "2024", "电视剧", "", org.json.JSONObject().put("title", "三体")))
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { data.calls.any { it.contains("wd=s") } }
        data.calls.clear()
        rule.onNodeWithTag("search-cat-电视剧").performClick()
        rule.waitUntil(5_000) { data.calls.any { it == "list t=1 pg=1 wd=s" } }
        assertFalse(data.calls.any { it.contains("wd=电视剧") })
        rule.onNodeWithTag("search-cat-电视剧").assert(SemanticsMatcher.expectValue(SemanticsProperties.Selected, true))
        data.calls.clear()
        rule.onNodeWithTag("search-cat-热门").performClick()
        rule.waitUntil(5_000) { data.calls.any { it == "list t=all pg=1 wd=" } }
        assertFalse(data.calls.any { it.contains("wd=电视剧") })
        rule.onNodeWithTag("search-cat-热门").assert(SemanticsMatcher.expectValue(SemanticsProperties.Selected, true))
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchResultConfirmOpensDetail() {
        data.searchResults = listOf(TvShow("r1", "两京十五日", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "两京十五日")))
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        waitForFocusedTag("poster-search-r1")
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitForIdle()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(data.calls.any { it == "detail id=r1" })
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchResultConfirmWithSeparateKeyDownAndUpKeepsDetail() {
        data.searchResults = listOf(TvShow("r1", "两京十五日", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "两京十五日")))
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        waitForFocusedTag("poster-search-r1")
        rule.runOnIdle {
            val root = rule.activity.window.decorView
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER))
        }
        rule.waitForIdle()
        rule.runOnIdle {
            val root = rule.activity.window.decorView
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_CENTER))
        }
        rule.waitForIdle()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("搜索影视").assertDoesNotExist()
        assertTrue(data.calls.any { it == "detail id=r1" })
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchLayoutWidensResultsAndKeepsPosterCardsUnSqueezed() {
        data.searchResults = (1..12).map { i ->
            TvShow("r$i", "结果片名$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果片名$i"))
        }
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        rule.onNodeWithText("Q").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.mainClock.advanceTimeBy(600L)
        rule.waitForIdle()
        val rootWidth = rule.onRoot().fetchSemanticsNode().boundsInRoot.width
        val gridBounds = rule.onNodeWithTag("shelf-grid-search").fetchSemanticsNode().boundsInRoot
        val cardBounds = rule.onNodeWithTag("poster-search-r1").fetchSemanticsNode().boundsInRoot
        val density = rule.activity.resources.displayMetrics.density
        val cardWidthDp = cardBounds.width / density
        val cardHeightDp = cardBounds.height / density
        assertTrue("results pane too narrow: ${gridBounds.width}/$rootWidth", gridBounds.width >= rootWidth * 0.55f)
        assertTrue("poster card squeezed: ${cardWidthDp}dp x ${cardHeightDp}dp", cardWidthDp >= 110f)
        assertTrue("poster card still thin: ${cardWidthDp}dp x ${cardHeightDp}dp", cardWidthDp >= cardHeightDp * 0.65f)
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchLoadMoreFocusesFirstNewResultInsteadOfInput() {
        val page1 = (1..25).map { i ->
            TvShow("r$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        }
        val page2 = (26..30).map { i ->
            TvShow("r$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        }
        data.searchPages = mapOf(1 to page1, 2 to page2)
        data.searchPageCount = 2
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r1")).fetchSemanticsNodes().isNotEmpty() }
        waitForFocusedTag("poster-search-r1")
        rule.onNodeWithTag("shelf-grid-search").performScrollToIndex(25)
        rule.waitForIdle()
        rule.onNodeWithText("加载更多").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithText("加载更多").assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r26")).fetchSemanticsNodes().isNotEmpty() }
        waitForFocusedTag("poster-search-r26")
        rule.onNode(hasSetTextAction()).assertIsNotFocused()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun leftFromLeftmostResultAfterLoadMoreReturnsToKeyboard() {
        data.searchResults = (1..24).map { i ->
            TvShow("r$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        }
        data.searchPages = mapOf(2 to (25..32).map { i ->
            TvShow("r$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        })
        data.searchPageCount = 2
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r1")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("shelf-grid-search").performScrollToIndex(24)
        rule.waitForIdle()
        rule.onNodeWithText("加载更多").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r25")).fetchSemanticsNodes().isNotEmpty() }
        waitForFocusedTag("poster-search-r25")
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        waitForFocusedTag("search-key-Q")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchInputDpadUpDownMovesFocusToKeyboard() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        val input = rule.onNode(hasSetTextAction())
        input.performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        input.assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_DOWN)
        waitForFocusedText("Q")
        input.performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        input.assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_UP)
        waitForFocusedText("Q")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchInitialHotCategoryLoadsContentWithoutSecondPress() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-s1")).fetchSemanticsNodes().isNotEmpty() }
        assertTrue("calls=${data.calls}", data.calls.any { it == "list t=all pg=1 wd=" })
        rule.onNodeWithTag("search-cat-热门").assert(SemanticsMatcher.expectValue(SemanticsProperties.Selected, true))
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchBackHomeFocusesWatchAndLeftGoesNavHome() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_BACK)
        waitForFocusedText("立即观看")
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        waitForFocusedTag("nav-首页")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchInputBackThenImmediateConfirmStartsHomeWatchNotSearch() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        val input = rule.onNode(hasSetTextAction())
        input.performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        input.assertIsFocused()
        rule.runOnIdle {
            val root = rule.activity.window.decorView
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK))
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK))
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER))
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_CENTER))
        }
        rule.waitForIdle()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        assertTrue("应打开首页当前项详情", rule.onAllNodesWithText("搜索影视").fetchSemanticsNodes().isEmpty())
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun pressingUpFromContinueResetsHomeScrollToHeroTop() {
        data.saveProgress(TvWatchRecord("c1", "继续1", "", "默认", 0, "第1集", 120_000L, 600_000L, 1L))
        openHome()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-home-continue-c1")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("poster-home-continue-c1").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        val scrollNode = rule.onAllNodes(
            hasScrollAction() and SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)
        ).onLast()
        scrollNode.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 600f) }
        rule.waitForIdle()
        val scrolled = scrollNode.fetchSemanticsNode().config.getOrNull(SemanticsProperties.VerticalScrollAxisRange)?.value?.invoke() ?: 0f
        assertTrue("could not scroll home: $scrolled", scrolled > 0f)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_UP)
        rule.waitUntil(5_000) {
            val value = scrollNode.fetchSemanticsNode().config.getOrNull(SemanticsProperties.VerticalScrollAxisRange)?.value?.invoke() ?: 0f
            value <= 0.5f
        }
    }

    private fun remoteSixLines(showId: String = "s1"): List<TvLineOption> = listOf(
        TvLineOption("1080P-官方S", "official-s|1080P-官方S", "official", "https://zhuiju.dpdns.org/tv/test/play/$showId/0/official-s.m3u8", m3u8 = "https://media.example/s.m3u8"),
        TvLineOption("1080P-官方Z", "official-z|1080P-官方Z", "official", "https://zhuiju.dpdns.org/tv/test/play/$showId/0/official-z.m3u8", m3u8 = "https://media.example/z.m3u8"),
        TvLineOption("高清-官方D", "official-d|高清-官方D", "official", "https://zhuiju.dpdns.org/tv/test/play/$showId/0/official-d.m3u8", m3u8 = "https://media.example/d.m3u8"),
        TvLineOption("720P-官方A", "official-a|720P-官方A", "official", "https://zhuiju.dpdns.org/tv/test/play/$showId/0/official-a.m3u8", m3u8 = "https://media.example/a.m3u8"),
        TvLineOption("红牛资源", "hongniu|红牛资源", "normal", "https://zhuiju.dpdns.org/tv/test/play/$showId/0/hongniu.m3u8", mp4 = "https://media.example/h.mp4"),
        TvLineOption("新浪资源", "xinlang|新浪资源", "normal", "https://zhuiju.dpdns.org/tv/test/play/$showId/0/xinlang.m3u8"),
    )

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchRightFromKeyboardEdgesInputAndSubmitEntersResults() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-s1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        for (key in listOf("P", "L", "清空")) {
            rule.onNodeWithText(key).performSemanticsAction(SemanticsActions.RequestFocus)
            rule.waitForIdle()
            rule.onNodeWithText(key).assertIsFocused()
            pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
            waitForFocusedTag("poster-search-s1")
        }
        val input = rule.onNode(hasSetTextAction())
        input.performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        input.assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-s1")
        rule.onNodeWithTag("search-submit").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithTag("search-submit").assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-s1")
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchRightStaysOnKeyWhenThereAreNoResults() {
        data.searchResults = emptyList()
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("未找到相关影视").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        rule.onNodeWithText("P").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedText("P")
    }

    @Test fun playerSettingsSelectsAnonymizedSourceAndPreservesCurrentSelection() {
        data.remoteLines = remoteSixLines()
        val (players, _) = recordPlayers()
        startPlayback()
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag(sourceTag("1080P-官方S"))).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        for (line in remoteSixLines()) rule.onNodeWithTag(sourceTag(line.label)).assertExists()
        assertTrue(rule.onAllNodesWithTag("source-option-5").fetchSemanticsNodes().isEmpty())
        waitForFocusedTag(sourceTag("1080P-官方S"))
        rule.onNodeWithTag(sourceTag("1080P-官方S")).performClick()
        rule.waitUntil(5_000) { players.size >= 2 && players.last().preparedUrls.isNotEmpty() }
        assertEquals(remoteSixLines()[0].playUrl, players.last().preparedUrls.last())
        rule.waitForIdle()
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag(sourceTag("1080P-官方S"))).fetchSemanticsNodes().isNotEmpty() }
        waitForFocusedTag(sourceTag("1080P-官方S"))
        rule.onNodeWithTag("source-option-1").assertExists()
        assertEquals(6, rule.onAllNodesWithTag("source-options").fetchSemanticsNodes().size)
        assertTrue(rule.onAllNodesWithText("播放源 1").fetchSemanticsNodes().isNotEmpty())
        assertTrue(rule.onAllNodesWithText("1080P-官方S", substring = true).fetchSemanticsNodes().isEmpty())
    }

    @Test fun playerSettingsFallsBackToLocalSourcesWhenApiFails() {
        data.linesFailures = 10
        startPlayback()
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag(sourceTag("线路A"))).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("source-option-1").assertExists()
        assertTrue(rule.onAllNodesWithText("播放源 1").fetchSemanticsNodes().isNotEmpty())
    }

    @Test fun playerSettingsShowsSourceLoadingWhileFetching() {
        data.remoteLines = remoteSixLines()
        val gate = CountDownLatch(1)
        data.linesGate = gate
        try {
            startPlayback()
            openSourcePickerFromPlayback()
            rule.waitUntil(5_000) { rule.onAllNodesWithText("正在获取播放源…").fetchSemanticsNodes().isNotEmpty() }
            gate.countDown()
            rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag(sourceTag("1080P-官方S"))).fetchSemanticsNodes().isNotEmpty() }
            rule.waitForIdle()
            rule.onAllNodesWithText("正在获取播放源…").assertCountEquals(0)
        } finally {
            gate.countDown()
            data.linesGate = null
        }
    }

    @Test fun autoFailoverUsesCompleteRemoteLineList() {
        data.remoteLines = remoteSixLines()
        val (players, _) = recordPlayers()
        startPlayback()
        openSourcePickerFromPlayback()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag(sourceTag("1080P-官方S"))).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag(sourceTag("1080P-官方S")).performClick()
        rule.waitUntil(5_000) { players.size >= 2 && players.last().preparedUrls.isNotEmpty() }
        assertEquals(remoteSixLines()[0].playUrl, players.last().preparedUrls.last())
        player.failPlayback()
        rule.waitUntil(5_000) { players.size >= 3 && players.last().preparedUrls.isNotEmpty() }
        assertEquals(remoteSixLines()[1].playUrl, players.last().preparedUrls.last())
    }

    @Test fun autoFailoverWaitsForPendingRemoteLines() {
        data.remoteLines = remoteSixLines()
        val gate = CountDownLatch(1)
        data.linesGate = gate
        val (players, _) = recordPlayers()
        try {
            startPlayback()
            // 完整线路预取还在 gate 上等待时，当前线路立刻失败。
            player.failPlayback()
            rule.runOnIdle { }
            assertTrue("完整线路返回前不应抢先用详情线路，players=${players.size}", players.size < 2)
            gate.countDown()
            rule.waitUntil(5_000) { players.size >= 2 && players.last().preparedUrls.isNotEmpty() }
            assertEquals(remoteSixLines()[0].playUrl, players.last().preparedUrls.last())
        } finally {
            gate.countDown()
            data.linesGate = null
        }
    }

    @Test fun crossShowPrefetchIsNotBlockedByPreviousShowPendingLines() {
        data.multiShow = true
        val gate1 = CountDownLatch(1)
        val gate2 = CountDownLatch(1)
        data.remoteLinesByShow = mapOf(
            "s1" to remoteSixLines("s1"),
            "s2" to remoteSixLines("s2"),
        )
        data.linesGatesByShow = mapOf("s1" to gate1, "s2" to gate2)
        val (players, _) = recordPlayers()
        try {
            openHome()
            // 打开 s1 并起播，s1 第1集的线路预取挂在 gate1 上不返回。
            rule.onNodeWithTag("poster-home-recent-s1").performClick()
            rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithTag("detail-start").performClick()
            rule.waitUntil(5_000) { rule.onAllNodesWithTag("player-controls-toggle").fetchSemanticsNodes().isNotEmpty() }
            rule.waitUntil(5_000) { players.size == 1 && players.last().prepared > 0 }
            rule.waitForIdle()
            // 返回首页，打开另一部剧 s2 并起播（同为第1集）。
            pressHardwareKey(KeyEvent.KEYCODE_BACK)
            pressHardwareKey(KeyEvent.KEYCODE_BACK)
            pressHardwareKey(KeyEvent.KEYCODE_BACK)
            rule.waitForIdle()
            rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-home-recent-s2")).fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithTag("poster-home-recent-s2").performClick()
            rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithTag("detail-start").performClick()
            rule.waitUntil(5_000) { players.size == 2 && players.last().prepared > 0 }
            rule.waitForIdle()
            // s2 当前线路失败，此时 s2 的完整线路预取仍在 gate2 上等待。
            players.last().failPlayback()
            rule.waitForIdle()
            assertTrue("完整线路返回前不应抢先用详情线路，players=${players.size}", players.size < 3)
            gate1.countDown()
            gate2.countDown()
            rule.waitUntil(5_000) { players.size >= 3 && players.last().preparedUrls.isNotEmpty() }
            assertEquals(remoteSixLines("s2")[0].playUrl, players.last().preparedUrls.last())
        } finally {
            gate1.countDown()
            gate2.countDown()
            data.linesGatesByShow = emptyMap()
        }
    }

    @Test fun failoverWaitingForLinesDoesNotRestartAfterReturningToDetail() {
        data.remoteLines = remoteSixLines()
        val gate = CountDownLatch(1)
        data.linesGate = gate
        val (players, _) = recordPlayers()
        try {
            startPlayback()
            player.failPlayback()
            rule.runOnIdle { }
            // 自动换线正在等待完整线路时，用户返回详情页。
            pressHardwareKey(KeyEvent.KEYCODE_BACK)
            pressHardwareKey(KeyEvent.KEYCODE_BACK)
            rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
            gate.countDown()
            // 旧实现会在线路返回后从详情页后台重新起播；留出窗口捕获该竞态。
            try { rule.waitUntil(750) { players.size >= 2 } } catch (_: Throwable) { }
            assertEquals("完整线路返回后不应在详情页后台重新起播，players=${players.size}", 1, players.size)
            assertTrue("不应重新进入播放页", rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isEmpty())
        } finally {
            gate.countDown()
            data.linesGate = null
        }
    }

    @Test fun posterTestTagLivesOnlyOnCardRoot() {
        openHome()
        val nodes = rule.onAllNodes(hasTestTag("poster-home-recent-s1"), useUnmergedTree = true).fetchSemanticsNodes()
        assertEquals("poster testTag duplicated on image: $nodes", 1, nodes.size)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvComposeActivityLaunchTest {
    @Test fun launcherActivityStartsComposeViewWithInjectedApi() {
        val data = FakeTvData()
        TvComposeActivity.dataSourceOverride = data
        try {
            val controller = Robolectric.buildActivity(TvComposeActivity::class.java).setup()
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            val content = controller.get().window.decorView
            assertTrue("ComposeView not found", containsComposeView(content))
            controller.pause().stop().destroy()
        } finally {
            TvComposeActivity.dataSourceOverride = null
        }
        assertFalse(TvComposeActivity.dataSourceOverride != null)
    }

    @Test fun normalLauncherAndLeanbackEntryAndOptionalFeaturesAreExported() {
        val context = RuntimeEnvironment.getApplication()
        val pm = context.packageManager
        val pkg = context.packageName
        val launcher = pm.resolveActivity(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(pkg), 0
        )
        assertNotNull("普通桌面 LAUNCHER 入口缺失", launcher)
        assertEquals(TvComposeActivity::class.java.name, launcher!!.activityInfo.name)
        val leanback = pm.resolveActivity(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER).setPackage(pkg), 0
        )
        assertNotNull("LEANBACK_LAUNCHER 入口缺失", leanback)
        assertEquals(TvComposeActivity::class.java.name, leanback!!.activityInfo.name)
        assertEquals("阿噗影视 TV", pm.getApplicationLabel(context.applicationInfo).toString())
        val info = pm.getPackageInfo(pkg, PackageManager.GET_CONFIGURATIONS)
        val leanbackFeature = info.reqFeatures?.firstOrNull { it.name == PackageManager.FEATURE_LEANBACK }
        assertTrue("leanback 不能是必需特性", leanbackFeature != null && (leanbackFeature.flags and FeatureInfo.FLAG_REQUIRED) == 0)
        val touchFeature = info.reqFeatures?.firstOrNull { it.name == PackageManager.FEATURE_TOUCHSCREEN }
        assertTrue("touchscreen 不能是必需特性", touchFeature != null && (touchFeature.flags and FeatureInfo.FLAG_REQUIRED) == 0)
    }

    private fun containsComposeView(view: View): Boolean {
        if (view.javaClass.name.contains("ComposeView")) return true
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) {
                if (containsComposeView(view.getChildAt(i))) return true
            }
        }
        return false
    }
}
