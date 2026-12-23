package org.dpdns.zhuiju

import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.math.abs

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvHboStyleUiTest {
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
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("home-hero-watch")).fetchSemanticsNodes().isNotEmpty() || rule.onAllNodesWithText("立即观看").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
    }

    private fun startPlayback() {
        rule.onNodeWithText("立即观看").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("detail-start").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("player-controls-toggle").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun navRailExpandsOnFocusAndBrandSitsTopRight() {
        openHome()
        rule.onNodeWithTag("brand-top-right").assertExists()
        rule.onNodeWithTag("brand-top-right").assert(hasText("阿噗影视"))
        val root = rule.onRoot().fetchSemanticsNode().boundsInRoot
        val brand = rule.onNodeWithTag("brand-top-right").fetchSemanticsNode().boundsInRoot
        assertTrue("brand should sit on top right: $brand root=$root", brand.right > root.right * 0.78f && brand.top < root.bottom * 0.25f)
        rule.onNodeWithTag("nav-rail-collapsed").assertExists()
        rule.onNodeWithTag("nav-active-dot-首页", useUnmergedTree = true).assertExists()
        rule.onNodeWithTag("nav-搜索").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithTag("nav-rail-expanded").assertExists()
        rule.onNodeWithTag("nav-电视剧").assert(hasText("电视剧"))
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun homeHeroAndContinueFollowHboLayoutAndKeepContinueRowOnFirstScreen() {
        data.multiShow = true
        data.saveProgress(TvWatchRecord("c1", "继续1", "", "默认", 0, "第1集", 300_000L, 600_000L, 1L))
        openHome()
        rule.onNodeWithTag("home-hero-label", useUnmergedTree = true).assert(hasText("为你精选"))
        rule.onNodeWithTag("home-hero-title", useUnmergedTree = true).assert(hasText("三体"))
        rule.onNodeWithTag("home-hero-badge", useUnmergedTree = true).assertExists()
        rule.onNodeWithTag("hero-dots").assertExists()
        rule.onNodeWithTag("poster-home-continue-c1").assertExists()
        val thumb = rule.onNodeWithTag("poster-home-continue-c1").fetchSemanticsNode().boundsInRoot
        val ratio = thumb.width / thumb.height
        assertTrue("continue card must be 16:9, ratio=$ratio", abs(ratio - 16f / 9f) < 0.12f)
        val progressNode = rule.onNodeWithTag("continue-progress-c1", useUnmergedTree = true).fetchSemanticsNode()
        val info = progressNode.config.getOrNull(SemanticsProperties.ProgressBarRangeInfo)
        assertNotNull("continue progress semantics missing", info)
        assertEquals(0.5f, info!!.current, 0.06f)
        val root = rule.onRoot().fetchSemanticsNode().boundsInRoot
        val row = rule.onNodeWithTag("home-continue-row").fetchSemanticsNode().boundsInRoot
        assertTrue("continue row must be fully visible on first screen: row=$row root=$root", row.bottom <= root.bottom + 1f)
        val poster = rule.onNodeWithTag("poster-home-recent-s1").fetchSemanticsNode()
        assertTrue("home shelf poster must be portrait: ${poster.size}", poster.size.height > poster.size.width * 1.35f)
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun detailHasCastSynopsisPanelAndEpisodeSegments() {
        data.customLines = listOf(
            TvLine("默认", (0 until 65).map { i ->
                TvEpisode(i, "第${i + 1}集", "https://zhuiju.dpdns.org/tv/test/play/s1/$i/ep.m3u8")
            })
        )
        openHome()
        rule.onNodeWithText("立即观看").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-start")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        rule.onNodeWithTag("detail-backdrop").assertExists()
        rule.onNodeWithTag("detail-title").assert(hasText("三体"))
        rule.onNodeWithTag("detail-cast").assertExists()
        rule.onNodeWithTag("detail-synopsis").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("简介全文").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("tv-dark-dialog").assertExists()
        rule.onNodeWithTag("dialog-glass").assertExists()
        rule.onNodeWithTag("synopsis-close").performClick()
        rule.waitForIdle()
        rule.onNodeWithTag("episode-segment-0").assertExists()
        rule.onNodeWithTag("episode-segment-1").assertExists()
        rule.onNodeWithTag("episode-segment-2").assertExists()
        val first = rule.onNodeWithTag("detail-ep-0").fetchSemanticsNode()
        assertEquals(true, first.config.getOrNull(SemanticsProperties.Selected))
        rule.onNodeWithTag("episode-segment-1").performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("detail-ep-30")).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("detail-ep-30").assertExists()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun searchUsesFourPortraitColumnsAndLibraryUsesPortraitGrid() {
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
        val firstRow = (1..4).map { rule.onNodeWithTag("poster-search-r$it").fetchSemanticsNode().boundsInRoot }
        firstRow.forEach { assertTrue("search poster must be portrait: $it", it.height > it.width * 1.3f) }
        // 首张结果自动聚焦会放大到 1.08 倍，其余三列顶边对齐即证明四列。
        (2..3).forEach { assertEquals(firstRow[1].top, firstRow[it].top, 2f) }
        val fifth = rule.onNodeWithTag("poster-search-r5").fetchSemanticsNode().boundsInRoot
        assertTrue("fifth result must start on the next row: ${firstRow[0]} / $fifth", fifth.top > firstRow[0].bottom)
        rule.onNodeWithTag("search-cat-热门").assertExists()
        rule.onNodeWithTag("nav-电视剧").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("片库 · 电视剧").fetchSemanticsNodes().isNotEmpty() }
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("poster-shelf-1-s1")).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        val libraryPoster = rule.onNodeWithTag("poster-shelf-1-s1").fetchSemanticsNode().boundsInRoot
        assertTrue("library poster must be portrait: $libraryPoster", libraryPoster.height > libraryPoster.width * 1.3f)
        rule.onNodeWithTag("library-cat-1").assertExists()
        rule.onNodeWithTag("library-cat-1").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithTag("library-cat-1").assertIsDisplayed()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun playerControlsAndGlassMenusMatchHboStyle() {
        openHome()
        startPlayback()
        rule.onNodeWithTag("player-controls").assertExists()
        rule.onNodeWithTag("player-title").assert(hasText("三体"))
        rule.onNodeWithTag("player-episode").assertExists()
        rule.onNodeWithTag("player-progress").assertExists()
        rule.onNodeWithTag("player-clock").assertExists()
        rule.onNodeWithTag("playback-menu-button").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("playback-menu-first").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("dialog-glass").assertExists()
        rule.onNodeWithTag("tv-dark-dialog").assertExists()
        rule.onNodeWithTag("settings-source").assertExists()
        rule.onNodeWithText("解码：硬解").assertExists()
        rule.onNodeWithTag("settings-source").performClick()
        rule.waitUntil(10_000) { rule.onAllNodesWithTag("source-options").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("dialog-glass").assertExists()
        rule.onNodeWithTag("tv-dark-dialog").assertExists()
    }

    @Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
    @Test fun playerErrorIsShownOnlyOnceInDarkPanelWithoutTruncation() {
        data.customLines = listOf(
            TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8"))),
        )
        openHome()
        startPlayback()
        rule.runOnIdle { player.failPlayback() }
        rule.waitUntil(5_000) { rule.onAllNodes(hasTestTag("playback-error"), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        val message = "本集线路都在失败"
        assertEquals(1, rule.onAllNodes(hasTestTag("playback-error"), useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals(1, rule.onAllNodes(hasTestTag("playback-error-text"), useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals(1, rule.onAllNodes(hasText(message), useUnmergedTree = true).fetchSemanticsNodes().size)
        rule.onNodeWithTag("playback-error", useUnmergedTree = true).assertIsDisplayed()
    }
}
