package org.dpdns.zhuiju

import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performSemanticsAction
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * TV 0.1.12 / code13 真机回归：4 项焦点问题，先红测后修。
 * 1) 继续观看行聚焦时整行含片名必须完整在屏幕内；
 * 2) 进搜索页焦点落软键盘 Q，输入框不获焦（不弹系统输入法）；
 * 3) 键盘任意行按右落结果第 1 张且最右列不被裁；
 * 4) 首页按左展开侧栏，焦点落当前页入口（首页）。
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvCode13FocusTest {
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

    private fun openHome() {
        rule.setContent { TvApp(data, 5_000L, Long.MAX_VALUE) }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("立即观看").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
    }

    private fun pressKey(code: Int) {
        rule.runOnIdle {
            val root = rule.activity.window.decorView
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
            root.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
        }
        rule.waitForIdle()
    }

    private fun waitForFocusedTag(tag: String) {
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasTestTag(tag) and SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
                .fetchSemanticsNodes().isNotEmpty()
        }
    }

    // 问题 1：焦点落到「继续观看」行时，整行（含下方片名）必须完整在屏幕内。
    @Config(sdk = [35], qualifiers = "w960dp-h540dp")
    @Test fun continueRowFocusBringsWholeRowIntoView() {
        data.saveProgress(TvWatchRecord("c1", "继续1", "", "默认", 0, "第1集", 300_000L, 600_000L, 1L))
        openHome()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-home-continue-c1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        // 先把首页滚到底，让继续观看行离开视口
        val scrollNode = rule.onAllNodes(hasScrollAction() and SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)).onLast()
        scrollNode.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 3000f) }
        rule.waitForIdle()
        val beforeScroll = scrollNode.fetchSemanticsNode().config.getOrNull(SemanticsProperties.VerticalScrollAxisRange)?.value?.invoke() ?: 0f
        val beforeRow = rule.onNodeWithTag("home-continue-row", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        // 焦点落到继续观看卡片：应触发整行 bringIntoView（含片名），使行和片名完整在视口内
        rule.onNodeWithTag("poster-home-continue-c1").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        val afterScroll = scrollNode.fetchSemanticsNode().config.getOrNull(SemanticsProperties.VerticalScrollAxisRange)?.value?.invoke() ?: 0f
        val root = rule.onRoot().fetchSemanticsNode().boundsInRoot
        val row = rule.onNodeWithTag("home-continue-row", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val title = rule.onAllNodes(hasText("继续1"), useUnmergedTree = true).fetchSemanticsNodes()
            .firstOrNull()?.boundsInRoot
        val caption = rule.onAllNodes(hasText("第1集"), useUnmergedTree = true).fetchSemanticsNodes()
            .firstOrNull()?.boundsInRoot
        val msg = "row=$row title=$title caption=$caption root=$root beforeRow=$beforeRow beforeScroll=$beforeScroll afterScroll=$afterScroll"
        println("CODE13_DIAG $msg")
        assertTrue("continue row must be fully visible: $msg", row.top >= -1f && row.bottom <= root.bottom + 1f)
        assertTrue("continue card title must be fully visible: $msg",
            title != null && title.top >= -1f && title.bottom <= root.bottom + 1f)
        assertTrue("continue card episode caption must be inside the row and fully visible with bottom margin: $msg",
            caption != null && caption.top >= row.top - 1f && caption.bottom <= row.bottom + 1f && caption.bottom <= root.bottom - 24f)
    }

    // 问题 2：进搜索页焦点落软键盘 Q，输入框不获焦。
    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun enteringSearchFocusesQAndLeavesInputUnfocused() {
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        waitForFocusedText("Q")
        rule.onNode(hasSetTextAction()).assertIsNotFocused()
    }

    private fun waitForFocusedText(text: String) {
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasText(text) and SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
                .fetchSemanticsNodes().isNotEmpty()
        }
    }

    // 问题 3：键盘内左右逐个移动；只有每行最右的 P/L/清空、综艺、搜索按钮按右进结果第 1 张。
    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun rightFromKeyboardRowsFocusesFirstResult() {
        data.searchResults = (1..12).map { i ->
            TvShow("r$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        }
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        rule.onNodeWithText("A").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.onNodeWithText("S").assertIsFocused()
        rule.onNodeWithText("⌫").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        rule.onNodeWithText("清空").assertIsFocused()
        for (key in listOf("P", "L", "清空")) {
            rule.onNodeWithText(key).performSemanticsAction(SemanticsActions.RequestFocus)
            rule.waitForIdle()
            pressKey(KeyEvent.KEYCODE_DPAD_RIGHT)
            waitForFocusedTag("poster-search-r1")
        }
        rule.onNodeWithTag("search-cat-综艺").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-r1")
        rule.onNodeWithTag("search-submit").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressKey(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitForFocusedTag("poster-search-r1")
    }

    // 问题 3b：最右列放大后不得被屏幕右边界裁切，且不得压到右上角品牌字。
    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun rightmostResultFocusStaysInsideScreen() {
        data.searchResults = (1..12).map { i ->
            TvShow("r$i", "结果$i", "", "全1集", "2026", "电视剧", "", org.json.JSONObject().put("title", "结果$i"))
        }
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("S").performClick()
        rule.onNodeWithTag("search-submit").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("shelf-grid-search")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        rule.onNodeWithTag("shelf-grid-search").performScrollToIndex(11)
        rule.waitForIdle()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-search-r12")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("poster-search-r12").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        val card = rule.onNodeWithTag("poster-search-r12").fetchSemanticsNode().boundsInRoot
        val root = rule.onRoot().fetchSemanticsNode().boundsInRoot
        assertTrue("rightmost focused card must stay inside screen: card=$card root=$root", card.right <= root.right + 1f)
    }

    // 问题 4：首页按左展开侧栏，焦点落当前页入口（首页），不是电视剧。
    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun expandingNavRailFromHomeFocusesHomeEntry() {
        data.saveProgress(TvWatchRecord("c1", "继续1", "", "默认", 0, "第1集", 300_000L, 600_000L, 1L))
        openHome()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-home-continue-c1")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("poster-home-continue-c1").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        pressKey(KeyEvent.KEYCODE_DPAD_LEFT)
        waitForFocusedTag("nav-首页")
    }
}
