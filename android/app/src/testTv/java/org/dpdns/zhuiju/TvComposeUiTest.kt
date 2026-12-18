package org.dpdns.zhuiju

import android.content.Context
import android.content.Intent
import android.view.KeyEvent
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.media3.common.Player
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
import java.util.Collections

internal class FakeTvApi : TvApiClient(DEFAULT_BASE, "") {
    val paths: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val progressPuts: MutableList<JSONObject> = Collections.synchronizedList(mutableListOf())
    val calls: MutableList<String> = Collections.synchronizedList(mutableListOf())

    @Volatile var remoteProgress: JSONObject? = null
    @Volatile var playFailures: Int = 0

    private fun show(): JSONObject = JSONObject()
        .put("id", "s1").put("title", "三体").put("cat", "tv")
        .put("poster", "").put("backdrop", "").put("year", "2024").put("remarks", "全1集")

    override fun request(path: String, method: String, body: JSONObject?, token: String): JSONObject {
        paths.add("$method $path")
        calls.add(path)
        if (path.startsWith("/api/user/progress") && method == "PUT") {
            progressPuts.add(JSONObject(body?.toString() ?: "{}").put("_token", token))
            return JSONObject().put("ok", true)
        }
        if (path.startsWith("/api/user/progress")) {
            val items = JSONArray()
            remoteProgress?.let { items.put(JSONObject(it.toString())) }
            return JSONObject().put("items", items)
        }
        if (path.startsWith("/api/list")) {
            return JSONObject().put("items", JSONArray().put(show()))
        }
        if (path.startsWith("/api/show")) {
            return show().put("episodes", JSONArray()
                .put(JSONObject().put("idx", 0).put("label", "第1集"))
                .put(JSONObject().put("idx", 1).put("label", "第2集")))
        }
        if (path.startsWith("/api/play?")) {
            if (playFailures > 0) {
                playFailures -= 1
                throw ApiException(502, "线路探测超时，请稍后重试", false)
            }
            val idx = Regex("(?:[?&])ep=(\\d+)").find(path)?.groupValues?.get(1)?.toInt() ?: 0
            return JSONObject().put("showId", "s1").put("idx", idx).put("verified", true)
                .put("url", "https://example.test/video.mp4").put("kind", "mp4").put("episodeNumber", idx + 1)
        }
        if (path.startsWith("/api/lines")) {
            val options = JSONArray()
            listOf("A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L").forEach { suffix ->
                options.put(JSONObject().put("provider", "line-${suffix.lowercase()}").put("label", "线路$suffix"))
            }
            return JSONObject().put("options", options)
        }
        return JSONObject()
    }
}

internal class FakeTvPlayer : TvPlayer {
    var positionMs = 0L
    var durationMs = 600_000L
    var state = Player.STATE_READY
    private var playing = false
    val seeks: MutableList<Long> = mutableListOf()
    var seekBacks = 0
    var seekForwards = 0
    var paused = 0
    var released = 0
    var prepared = 0
    private val listeners = mutableListOf<Player.Listener>()

    override val currentPosition: Long get() = positionMs
    override val duration: Long get() = durationMs
    override val playbackState: Int get() = state
    override val isPlaying: Boolean get() = playing

    override fun prepare(url: String, hls: Boolean) { prepared += 1 }
    override fun setPlayWhenReady(playWhenReady: Boolean) {
        playing = playWhenReady
        listeners.toList().forEach { it.onIsPlayingChanged(playWhenReady) }
    }
    override fun seekTo(positionMs: Long) {
        this.positionMs = positionMs
        seeks.add(positionMs)
    }
    override fun seekBack() {
        seekBacks += 1
        positionMs = (positionMs - 10_000L).coerceAtLeast(0L)
    }
    override fun seekForward() {
        seekForwards += 1
        positionMs += 10_000L
    }
    override fun play() { playing = true }
    override fun pause() { playing = false; paused += 1 }
    override fun release() { released += 1 }
    override fun addListener(listener: Player.Listener) { listeners.add(listener) }
    override fun createView(context: Context): View = View(context)

    fun endPlayback() {
        state = Player.STATE_ENDED
        listeners.toList().forEach { it.onPlaybackStateChanged(Player.STATE_ENDED) }
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvComposeUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private lateinit var api: FakeTvApi
    private lateinit var player: FakeTvPlayer

    @Before fun setUp() {
        api = FakeTvApi()
        player = FakeTvPlayer()
        tvPlayerFactory = { player }
    }

    @After fun tearDown() {
        tvPlayerFactory = defaultTvPlayerFactory
    }

    private fun openHome(token: String = "", syncIntervalMs: Long = TvProgress.SYNC_INTERVAL_MS) {
        rule.setContent { TvApp(api, token, syncIntervalMs) }
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription("三体").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
    }

    private fun openDetail(token: String = "", syncIntervalMs: Long = TvProgress.SYNC_INTERVAL_MS) {
        openHome(token, syncIntervalMs)
        rule.onAllNodesWithText("继续观看").onFirst().performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("开始播放").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
    }

    private fun startPlayback(token: String = "", syncIntervalMs: Long = TvProgress.SYNC_INTERVAL_MS) {
        openDetail(token, syncIntervalMs)
        rule.onNodeWithText("开始播放").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("返回详情").fetchSemanticsNodes().isNotEmpty() }
        rule.waitUntil(5_000) { player.prepared > 0 }
        rule.waitForIdle()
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
        rule.onNodeWithText("开始播放").assertDoesNotExist()
        rule.onAllNodesWithContentDescription("三体").onFirst().performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("开始播放").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("开始播放").assertExists()
        rule.onNodeWithText("选择剧集").assertExists()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchScreenShowsKeyboardAndMatchesPinyinInitials() {
        openHome()
        rule.onNodeWithText("搜").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("搜索影视").assertExists()
        rule.onNodeWithText("Q").assertExists()
        rule.onNodeWithText("P").assertExists()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithText("T").performClick()
        rule.onNodeWithText("搜索").performClick()
        rule.waitForIdle()
        rule.waitUntil(5_000) { api.calls.any { it.contains("/api/list?limit=60&page=1&q=st") } }
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun leftKeyMovesFocusBetweenContentButtonsInsteadOfOpeningSidebar() {
        openHome()
        rule.onNodeWithText("搜").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("P").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.onNodeWithText("P").assertIsFocused()
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        rule.onNodeWithText("O").assertIsFocused()
        rule.onNodeWithText("首页").assertDoesNotExist()
        rule.onNodeWithText("P").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.onNodeWithText("P").assertIsFocused()
        rule.onNodeWithText("搜").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithText("首页").assertExists()
    }

    @Test fun siteAccessPasswordAndLoginPasswordAreMasked() {
        openHome()
        rule.onNodeWithText("设").performClick()
        rule.waitForIdle()
        val siteField = rule.onNode(hasSetTextAction() and hasText("网站访问密码"))
        siteField.assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Password))
        siteField.performTextInput("site-secret")
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithText("site-secret").fetchSemanticsNodes().isEmpty())
        rule.onNodeWithText("取消").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("账号登录").performClick()
        rule.waitForIdle()
        val loginField = rule.onNode(hasSetTextAction() and hasText("密码"))
        loginField.assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Password))
        loginField.performTextInput("user-secret")
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithText("user-secret").fetchSemanticsNodes().isEmpty())
    }

    @Test fun playbackSavesProgressToAccountPeriodicallyAndOnPause() {
        startPlayback("token-1", syncIntervalMs = 40L)
        rule.runOnIdle { player.positionMs = 125_000L }
        rule.onNodeWithText("播放 / 暂停").performClick()
        rule.waitUntil(5_000) { api.progressPuts.isNotEmpty() }
        val first = synchronized(api.progressPuts) { JSONObject(api.progressPuts[0].toString()) }
        assertEquals("s1", first.getString("showId"))
        assertEquals(0, first.getInt("idx"))
        assertEquals(125L, first.getLong("position"))
        assertEquals(600L, first.getLong("duration"))
        assertEquals("token-1", first.getString("_token"))
        assertEquals(1, player.paused)

        rule.waitUntil(5_000) { synchronized(api.progressPuts) { api.progressPuts.size >= 2 } }
        rule.onNodeWithText("返回详情").performClick()
        rule.waitForIdle()
        assertTrue(player.released >= 1)
        rule.onNodeWithText("开始播放").assertExists()
    }

    @Test fun playbackRestoresAccountProgressOnAnotherDevice() {
        api.remoteProgress = JSONObject().put("showId", "s1").put("idx", 0)
            .put("position", 123L).put("duration", 600L)
        startPlayback("token-1")
        assertTrue("seeks=${player.seeks}", player.seeks.contains(123_000L))
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun detailLinePickerLoadsLinesAndPlaysChosenProvider() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("选线路").performClick()
        rule.waitUntil(5_000) { api.paths.any { it.contains("/api/lines?") } }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("线路A").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("线路A").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        assertTrue("paths=${api.paths}", api.paths.any { it.contains("/api/play?") && it.contains("&line=line-a") })
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun playbackLineButtonOpensLineDialogInsteadOfLeavingPlayback() {
        startPlayback()
        rule.onNodeWithText("线路").performClick()
        rule.waitUntil(5_000) { api.paths.any { it.contains("/api/lines?") && it.contains("ep=0") } }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("线路A").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("返回详情").assertExists()
        assertTrue("paths=${api.paths}", api.paths.any { it.contains("/api/lines?") && it.contains("ep=0") })
    }

    @Test fun failedPlaybackCanRetrySameEpisode() {
        api.playFailures = 1
        openDetail()
        rule.onNodeWithText("开始播放").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("重试本集").fetchSemanticsNodes().isNotEmpty() }
        val firstPlays = api.paths.count { it.contains("/api/play?") }
        assertEquals(1, firstPlays)
        rule.onNodeWithText("重试本集").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        assertEquals(2, api.paths.count { it.contains("/api/play?") })
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun playbackNextEpisodeKeepsSelectedLine() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("选线路").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("线路A").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("线路A").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        rule.runOnIdle { player.endPlayback() }
        rule.waitUntil(5_000) { api.paths.any { it.contains("/api/play?") && it.contains("ep=1") && it.contains("&line=line-a") } }
        rule.waitUntil(5_000) { player.prepared >= 2 }
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun detailEpisodeSelectionKeepsChosenLine() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("选线路").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("线路A").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("线路A").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        rule.onNodeWithText("返回详情").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("第2集").performClick()
        rule.waitUntil(5_000) { api.paths.any { it.contains("/api/play?") && it.contains("ep=1") && it.contains("&line=line-a") } }
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun lineDialogOptionsAreScrollable() {
        openDetail()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("选线路").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("线路A").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("line-options").assert(hasScrollAction())
        rule.onNodeWithTag("line-options").performScrollToNode(hasText("线路L"))
        rule.onNodeWithText("线路L").assertExists()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h411dp-mdpi")
    @Test fun sidebarReachesSettingsOnShortScreens() {
        openHome()
        rule.onNodeWithText("搜").performSemanticsAction(SemanticsActions.RequestFocus)
        repeat(6) { pressHardwareKey(KeyEvent.KEYCODE_DPAD_DOWN) }
        rule.onNodeWithText("设置").assertIsDisplayed()
        rule.onNodeWithText("设置").assert(hasClickAction())
    }

    @Test fun playbackLeftAndRightSeekInsteadOfMovingFocus() {
        startPlayback("token-1")
        rule.onNodeWithText("播放 / 暂停").performSemanticsAction(SemanticsActions.RequestFocus)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_LEFT)
        assertEquals(1, player.seekBacks)
        pressHardwareKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        assertEquals(1, player.seekForwards)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvComposeActivityLaunchTest {
    @Test fun launcherActivityStartsComposeViewWithInjectedApi() {
        val api = FakeTvApi()
        TvComposeActivity.apiClientOverride = api
        try {
            val controller = Robolectric.buildActivity(TvComposeActivity::class.java).setup()
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            val content = controller.get().window.decorView
            assertTrue("ComposeView not found", containsComposeView(content))
            controller.pause().stop().destroy()
        } finally {
            TvComposeActivity.apiClientOverride = null
        }
        assertFalse(TvComposeActivity.apiClientOverride != null)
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
