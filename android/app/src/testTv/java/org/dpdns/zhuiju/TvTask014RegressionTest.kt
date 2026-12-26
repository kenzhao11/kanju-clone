package org.dpdns.zhuiju

import android.content.Context
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.compose.runtime.remember
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.TextLayoutResult
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
class TvTask014RegressionTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private lateinit var data: FakeTvData
    private lateinit var player: FakeTvPlayer

    @Before fun setUp() {
        data = FakeTvData()
        player = FakeTvPlayer()
        tvPlayerFactory = { player }
    }

    @After fun tearDown() {
        tvPlayerFactory = defaultTvPlayerFactory
        tvPlayerFactoryWithMode = defaultTvPlayerFactoryWithMode
    }

    private fun setApp(syncIntervalMs: Long = 5_000L, controlsAutoHideMs: Long = 5_000L) {
        rule.setContent { TvApp(data, syncIntervalMs, controlsAutoHideMs) }
        rule.waitUntil(5_000) { data.calls.any { it.startsWith("list") } }
        rule.waitForIdle()
    }

    private fun startPlayback(syncIntervalMs: Long = 5_000L, controlsAutoHideMs: Long = 5_000L) {
        setApp(syncIntervalMs, controlsAutoHideMs)
        rule.waitUntil(5_000) { rule.onAllNodesWithText("立即观看").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("立即观看").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("开始播放").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("开始播放").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        rule.runOnIdle { player.signalReady() }
        rule.waitForIdle()
    }

    private fun pressInDialog(keyCode: Int) {
        rule.runOnIdle {
            val dialog = org.robolectric.shadows.ShadowDialog.getLatestDialog()
            val target = dialog?.window?.decorView ?: rule.activity.window.decorView
            target.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
            target.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
        }
        rule.waitForIdle()
    }

    private fun press(keyCode: Int) {
        rule.runOnIdle {
            val root = rule.activity.window.decorView
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
        }
        rule.waitForIdle()
    }

    private fun waitFocusedTag(tag: String) {
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasTestTag(tag) and SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
                .fetchSemanticsNodes().isNotEmpty()
        }
    }

    // 1. 内置密钥与内置地址逻辑
    @Test fun builtInKeyAndAddressUsedUntilCustomKeySaved() {
        val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("tv014-key-test", Context.MODE_PRIVATE)
        prefs.edit().clear()
            .putString(TvRepository.KEY_ADDRESS, "https://custom.example.com/tv/old/api.php/provide/vod")
            .putBoolean(TvRepository.KEY_CUSTOM, false)
            .putString(TvRepository.KEY_SECRET, "")
            .commit()
        val builtIn = TvRepository(prefs, builtInKey = "k1234567") { a, k -> TvMaccmsClient(a, k) }
        assertEquals(TvMaccmsParser.DEFAULT_ADDRESS, builtIn.address())
        assertEquals("k1234567", builtIn.apiKey())
        assertTrue(builtIn.usingBuiltInKey())
        assertEquals("https://zhuiju.dpdns.org", tvApiBaseFromAddress(builtIn.address()))

        prefs.edit().putBoolean(TvRepository.KEY_CUSTOM, true).putString(TvRepository.KEY_SECRET, "custom99").commit()
        val custom = TvRepository(prefs, builtInKey = "k1234567") { a, k -> TvMaccmsClient(a, k) }
        assertEquals("custom99", custom.apiKey())
        assertEquals("https://custom.example.com/tv/old/api.php/provide/vod", custom.address())
        assertFalse(custom.usingBuiltInKey())
    }

    // 2. 遥控器：隐藏时左右快退快进并唤出、确认暂停/继续、菜单只唤出、暂停不自动隐藏
    @Test fun hiddenControlsRemoteKeysFollowSpecAndPauseStaysVisible() {
        startPlayback()
        rule.runOnIdle { player.positionMs = 60_000L }
        press(KeyEvent.KEYCODE_BACK)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isEmpty())

        press(KeyEvent.KEYCODE_DPAD_LEFT)
        assertEquals(50_000L, player.positionMs)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty())

        press(KeyEvent.KEYCODE_BACK)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isEmpty())
        press(KeyEvent.KEYCODE_DPAD_RIGHT)
        assertEquals(60_000L, player.positionMs)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty())

        press(KeyEvent.KEYCODE_BACK)
        press(KeyEvent.KEYCODE_MENU)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty())
        assertTrue(rule.onAllNodesWithTag("playback-menu-first").fetchSemanticsNodes().isEmpty())

        press(KeyEvent.KEYCODE_BACK)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isEmpty())
        press(KeyEvent.KEYCODE_DPAD_CENTER)
        assertFalse("CENTER when hidden must toggle pause", player.isPlaying)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty())
        rule.mainClock.advanceTimeBy(20_000L)
        rule.waitForIdle()
        assertTrue("paused controls must not auto-hide", rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty())
    }

    // 2. 再次显示控制条恢复上次控件焦点，首次显示默认播放/暂停
    @Test fun controlsRestoreLastFocusedControlOnReopen() {
        startPlayback(controlsAutoHideMs = Long.MAX_VALUE)
        waitFocusedText("暂停")
        rule.onNodeWithTag("line-picker").performSemanticsAction(SemanticsActions.RequestFocus)
        waitFocusedTag("line-picker")
        press(KeyEvent.KEYCODE_BACK)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isEmpty())
        press(KeyEvent.KEYCODE_DPAD_UP)
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty())
        waitFocusedTag("line-picker")
    }

    private fun waitFocusedText(text: String) {
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasText(text) and SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
                .fetchSemanticsNodes().isNotEmpty()
        }
    }

    // 2. 每 5 秒保存、暂停与退出立即保存、续播恢复
    @Test fun progressSavedPeriodicallyOnPauseOnExitAndResumed() {
        startPlayback(syncIntervalMs = 5_000L, controlsAutoHideMs = Long.MAX_VALUE)
        rule.runOnIdle { player.positionMs = 12_345L }
        rule.mainClock.advanceTimeBy(5_100L)
        rule.waitForIdle()
        assertTrue("expected 5s periodic save: ${data.progressSaves.size}", data.progressSaves.any { it.positionMs == 12_345L })

        data.progressSaves.clear()
        rule.onNodeWithText("暂停").performClick()
        rule.waitForIdle()
        assertTrue("pause must save immediately", data.progressSaves.any { it.positionMs == 12_345L })

        rule.runOnIdle { player.positionMs = 23_456L }
        data.progressSaves.clear()
        press(KeyEvent.KEYCODE_BACK)
        press(KeyEvent.KEYCODE_BACK)
        rule.waitUntil(5_000) { rule.onAllNodesWithText("开始播放").fetchSemanticsNodes().isNotEmpty() }
        assertTrue("exit must save immediately", data.progressSaves.any { it.positionMs == 23_456L })
    }

    // 2. 最后一集播完停在结束画面并显示控制条
    @Test fun lastEpisodeEndedShowsControls() {
        startPlayback(controlsAutoHideMs = 5_000L)
        rule.onNodeWithText("下一集").performClick()
        rule.waitUntil(5_000) { player.prepared >= 2 }
        rule.runOnIdle { player.positionMs = 600_000L; player.endPlayback() }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("已播放完最后一集").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty())
    }

    // 3 & 7. 观看记录进详情拉完整详情，线路选中记忆最后一次播放线路
    @Test fun historyOpensFullDetailAndRemembersLastPlayedLine() {
        data.saveProgress(
            TvWatchRecord("s1", "本地缓存旧片名", "", "线路A", 1, "第2集", 30_000L, 600_000L, System.currentTimeMillis())
        )
        setApp()
        rule.onNodeWithTag("nav-观看记录").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("watch-history-s1").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("watch-history-s1").performClick()
        rule.waitUntil(5_000) { data.calls.contains("detail id=s1") && rule.onAllNodesWithTag("detail-ep-1").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("detail-title").assert(hasText("三体", substring = true))
        val titleText = rule.onNodeWithTag("detail-title").fetchSemanticsNode().config.getOrNull(SemanticsProperties.Text)?.joinToString("") { it.text }.orEmpty()
        assertFalse("detail must not show local cache title: $titleText", titleText.contains("本地缓存旧片名"))
        rule.onNodeWithTag("detail-synopsis").assert(hasText("地球往事", substring = true))
        rule.onNodeWithTag("detail-line-线路A").assert(SemanticsMatcher.expectValue(SemanticsProperties.Selected, true))

        // 切到线路B 播放第1集，返回详情后线路B 选中
        rule.onNodeWithTag("detail-line-线路B").performClick()
        rule.onNodeWithTag("detail-ep-0").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("player-controls").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("返回详情").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("开始播放").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("detail-line-线路B").assert(SemanticsMatcher.expectValue(SemanticsProperties.Selected, true))
    }

    // 4. 搜索最后一页/未满一页不显示加载更多；分页后追加并隐藏
    @Test fun searchLoadMoreAppendsNextPageAndHidesOnLastPage() {
        val page1 = (1..4).map { i -> TvShow("fh$i", "FH剧$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject()) }
        data.searchPages = mapOf(1 to page1)
        // 线上「fh」实测：服务端 pagecount=0、limit=60，4 条来自本地拼音首字母补全。
        data.searchPageCount = 0
        data.searchLimit = 60
        setApp()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("F").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("poster-search-fh4").fetchSemanticsNodes().isNotEmpty() }
        assertTrue("pageCount=1 must hide load more", rule.onAllNodesWithText("加载更多").fetchSemanticsNodes().isEmpty())

        val p1 = (1..24).map { i -> TvShow("q$i", "Q剧$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject()) }
        val p2 = (25..28).map { i -> TvShow("q$i", "Q剧$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject()) }
        data.searchPages = mapOf(1 to p1, 2 to p2)
        data.searchPageCount = 2
        rule.onNodeWithText("Q").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("poster-search-q1").fetchSemanticsNodes().isNotEmpty() && rule.onAllNodesWithTag("poster-search-fh4").fetchSemanticsNodes().isEmpty() }
        rule.onNodeWithTag("shelf-grid-search").performScrollToNode(hasText("加载更多"))
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithText("加载更多").fetchSemanticsNodes().isNotEmpty())
        rule.onNodeWithText("加载更多").performSemanticsAction(SemanticsActions.RequestFocus)
        press(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("poster-search-q28").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(data.calls.contains("list t=all pg=2 wd=fq") || data.calls.any { it.contains("pg=2") })
        assertTrue("after reaching pageCount=2 load more must hide", rule.onAllNodesWithText("加载更多").fetchSemanticsNodes().isEmpty())
    }

    // 5. 设置弹窗输入框方向键切换焦点 + 纯规则覆盖键盘弹出返回
    @Test fun textFieldKeyRulesAndSettingsFocusMove() {
        assertEquals(TvTextFieldKeyAction.MOVE_UP, tvTextFieldKeyAction(KeyEvent.KEYCODE_DPAD_UP, imeVisible = false))
        assertEquals(TvTextFieldKeyAction.MOVE_DOWN, tvTextFieldKeyAction(KeyEvent.KEYCODE_DPAD_DOWN, imeVisible = false))
        assertEquals(TvTextFieldKeyAction.SHOW_KEYBOARD, tvTextFieldKeyAction(KeyEvent.KEYCODE_DPAD_CENTER, imeVisible = false))
        assertEquals(TvTextFieldKeyAction.HIDE_KEYBOARD, tvTextFieldKeyAction(KeyEvent.KEYCODE_BACK, imeVisible = true))
        assertEquals(TvTextFieldKeyAction.NONE, tvTextFieldKeyAction(KeyEvent.KEYCODE_BACK, imeVisible = false))
        assertEquals(TvTextFieldKeyAction.NONE, tvTextFieldKeyAction(KeyEvent.KEYCODE_DPAD_DOWN, imeVisible = true))

        setApp()
        rule.onNodeWithTag("nav-设置").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("settings-address-input").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("settings-address-input").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.onNodeWithTag("settings-address-input").assertIsFocused()
        pressInDialog(KeyEvent.KEYCODE_DPAD_DOWN)
        rule.onNodeWithTag("settings-key-input").assertIsFocused()
        pressInDialog(KeyEvent.KEYCODE_DPAD_UP)
        rule.onNodeWithTag("settings-address-input").assertIsFocused()
        assertTrue(rule.onAllNodesWithTag("dialog-glass").fetchSemanticsNodes().isNotEmpty())
    }

    // 6. 分类加载更多后焦点到新加载第一张；无新内容时焦点留在加载更多
    @Test fun catalogLoadMoreFocusesFirstNewPosterOrStaysWhenEmpty() {
        val p1 = (1..20).map { i -> TvShow("c$i", "分类$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject()) }
        val p2 = (21..25).map { i -> TvShow("c$i", "分类$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject()) }
        data.catalogPages = mapOf(1 to p1, 2 to p2)
        setApp()
        rule.onNodeWithText("热门片库").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("poster-shelf-all-c1").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("shelf-grid-shelf-all").performScrollToIndex(20)
        rule.waitForIdle()
        rule.onNodeWithText("加载更多").performSemanticsAction(SemanticsActions.RequestFocus)
        press(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("poster-shelf-all-c25").fetchSemanticsNodes().isNotEmpty() }
        waitFocusedTag("poster-shelf-all-c21")

        // 无新内容（服务端返回重复条目）时按钮保留且焦点不动
        data.catalogPages = mapOf(1 to p1, 2 to p1.take(5))
        rule.onNodeWithTag("nav-电视剧").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("shelf-grid-shelf-1").fetchSemanticsNodes().isNotEmpty() && data.calls.any { it == "list t=1 pg=1 wd=" } }
        rule.waitForIdle()
        rule.onNodeWithTag("shelf-grid-shelf-1").performScrollToIndex(20)
        rule.onNodeWithText("加载更多").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.onNodeWithText("加载更多").assertIsFocused()
        press(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitForIdle()
        rule.onNodeWithText("加载更多").assertIsFocused()
    }

    // 10. 海报片名 1 行、详情标题最多 2 行省略（组件 maxLines 直接引用这两个常量）
    @Test fun posterAndDetailTitleLineLimits() {
        assertEquals(1, TV_POSTER_TITLE_MAX_LINES)
        assertEquals(2, TV_DETAIL_TITLE_MAX_LINES)
    }
}
