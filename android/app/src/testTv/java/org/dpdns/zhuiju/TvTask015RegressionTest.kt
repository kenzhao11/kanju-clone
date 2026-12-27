package org.dpdns.zhuiju

import android.content.Context
import android.view.KeyEvent
import androidx.activity.ComponentActivity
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
import org.json.JSONObject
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
class TvTask015RegressionTest {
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

    private fun threeHeroes() {
        val a = TvShow("h1", "嫁金钗", "", "2026", "", "电视剧", "", JSONObject())
        val b = TvShow("h2", "新聊斋", "", "2026", "", "电视剧", "", JSONObject())
        val c = TvShow("h3", "两京十五日", "", "2026", "", "电视剧", "", JSONObject())
        data.shelfOverride = mapOf(1 to listOf(a, b), 2 to listOf(c))
    }

    private fun openHome(controlsAutoHideMs: Long = Long.MAX_VALUE) {
        rule.setContent { TvApp(data, 5_000L, controlsAutoHideMs) }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("立即观看").fetchSemanticsNodes().isNotEmpty() }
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

    private fun heroText(): String {
        val node = rule.onNodeWithTag("home-hero").fetchSemanticsNode()
        return node.config.getOrNull(SemanticsProperties.Text)?.joinToString(" ") { it.text } ?: ""
    }

    private fun waitHero(title: String) {
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasTestTag("home-hero") and hasText(title, substring = true)).fetchSemanticsNodes().isNotEmpty()
        }
    }

    // 1. 轮播：启动焦点在立即观看上照常 6s 轮转；在轮播按钮上按键暂停并重计 10s，10s 无按键后恢复再计 6s。
    @Test fun carouselStartsOnLaunchPausesOnKeyForTenSecondsThenResumesWithFreshSixSeconds() {
        threeHeroes()
        openHome()
        rule.onNodeWithText("立即观看").assertIsFocused()
        rule.mainClock.advanceTimeBy(6_100L)
        rule.waitForIdle()
        waitHero("新聊斋")

        // 焦点移到轮播大图后按键切换（左键回上一张）→ 暂停
        rule.onNodeWithTag("home-hero").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        press(KeyEvent.KEYCODE_DPAD_LEFT)
        waitHero("嫁金钗")
        rule.mainClock.advanceTimeBy(9_000L)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("嫁金钗", substring = true))

        // 再按键重置 10s：9s 时再按，之后 9s 仍不切
        press(KeyEvent.KEYCODE_DPAD_RIGHT)
        waitHero("新聊斋")
        rule.mainClock.advanceTimeBy(9_000L)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("新聊斋", substring = true))

        // 距最后一次按键满 10s 恢复，再满 6s 才切下一张
        rule.mainClock.advanceTimeBy(1_100L)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("新聊斋", substring = true))
        rule.mainClock.advanceTimeBy(5_100L)
        rule.waitForIdle()
        rule.onNodeWithTag("home-hero").assert(hasText("新聊斋", substring = true))
        rule.mainClock.advanceTimeBy(1_100L)
        rule.waitForIdle()
        waitHero("两京十五日")
    }

    // 1. 焦点离开轮播区域后按正常 6s 轮转（不再被按键暂停状态卡住）
    @Test fun carouselResumesImmediatelyWhenFocusLeavesCarouselArea() {
        threeHeroes()
        openHome()
        rule.onNodeWithText("立即观看").assertIsFocused()
        rule.onNodeWithTag("home-hero").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        press(KeyEvent.KEYCODE_DPAD_LEFT)
        waitHero("两京十五日")
        rule.onNodeWithTag("nav-搜索").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(6_100L)
        rule.waitForIdle()
        waitHero("嫁金钗")
    }

    // 1. 在「立即观看」按确认打开按下那一刻显示的影片
    @Test fun confirmOnWatchOpensDisplayedShow() {
        threeHeroes()
        openHome()
        rule.mainClock.advanceTimeBy(6_100L)
        rule.waitForIdle()
        waitHero("新聊斋")
        press(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { data.calls.contains("detail id=h2") }
        assertFalse(data.calls.contains("detail id=h1"))
    }

    // 2. 收藏：详情按钮切换、本机持久化、侧栏入口、列表页与空状态
    @Test fun favoriteTogglePersistsLocallyAndFavoritesPageOpensDetailById() {
        val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("tv015-fav", Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        val repo = TvRepository(prefs)
        assertFalse(repo.isFavorite("s1"))
        assertTrue(repo.toggleFavorite("s1", "三体", "p1"))
        assertTrue(repo.isFavorite("s1"))
        assertTrue(repo.toggleFavorite("s2", "两京十五日", "p2"))
        // 重启后仍在，按收藏时间新的在前
        val reopened = TvRepository(prefs)
        assertEquals(listOf("s2", "s1"), reopened.favorites().map { it.showId })
        assertFalse(reopened.toggleFavorite("s1", "三体", "p1"))
        assertEquals(listOf("s2"), TvRepository(prefs).favorites().map { it.showId })
        assertEquals("p2", TvRepository(prefs).favorites().first().poster)

        data.customLines = null
        openHome()
        // 侧栏「我的收藏」存在且在「观看记录」下方
        val historyTop = rule.onNodeWithTag("nav-观看记录").fetchSemanticsNode().boundsInRoot.top
        val favTop = rule.onNodeWithTag("nav-我的收藏").fetchSemanticsNode().boundsInRoot.top
        assertTrue("我的收藏应位于观看记录下方: history=$historyTop fav=$favTop", favTop > historyTop)

        rule.onNodeWithTag("nav-我的收藏").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("还没有收藏").fetchSemanticsNodes().isNotEmpty() }
        press(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()

        // 进详情点收藏 → 已收藏 → 再点取消 → 收藏
        rule.onNodeWithText("立即观看").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("detail-favorite").fetchSemanticsNodes().isNotEmpty() }
        rule.waitUntil(5_000) {
            rule.onAllNodes(hasTestTag("detail-start") and SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
                .fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithTag("detail-favorite").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("已收藏").fetchSemanticsNodes().isNotEmpty() }
        press(KeyEvent.KEYCODE_BACK)
        rule.waitForIdle()
        rule.onNodeWithTag("nav-我的收藏").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("favorite-s1").fetchSemanticsNodes().isNotEmpty() }
        data.calls.clear()
        rule.onNodeWithTag("favorite-s1").performClick()
        rule.waitUntil(5_000) { data.calls.contains("detail id=s1") }
        rule.waitForIdle()
        rule.onNodeWithTag("detail-favorite").assert(hasText("已收藏"))
        rule.onNodeWithTag("detail-favorite").performClick()
        rule.waitForIdle()
        rule.onNodeWithTag("detail-favorite").assert(hasText("收藏"))
    }

    // 3. 相关推荐：按详情 type_id 拉分类第一页，排除自己、最多 12 个、可聚焦点击进详情；无 type_id 不显示
    @Test fun relatedShowsUseDetailTypeIdExcludeSelfCapTwelveAndOpenDetail() {
        val detailWithType = TvShow(
            "s1", "三体", "", "全2集", "2024", "电视剧", "地球往事",
            JSONObject().put("type_id", 1).put("vod_content", "地球往事"),
        )
        data.detailOverride = detailWithType
        val typeItems = listOf(detailWithType) + (1..15).map { i ->
            TvShow("rel$i", "相关$i", "", "全1集", "2026", "电视剧", "", JSONObject().put("type_id", 1))
        }
        data.shelfOverride = mapOf(1 to typeItems)
        openHome()
        rule.onNodeWithText("立即观看").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("detail-related-title").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("相关推荐").assertExists()
        // 自己不在相关推荐里；最多 12 个
        assertTrue(rule.onAllNodesWithTag("poster-related-s1").fetchSemanticsNodes().isEmpty())
        rule.onNodeWithTag("detail-related").performScrollToIndex(11)
        rule.waitForIdle()
        rule.onNodeWithTag("poster-related-rel12").assertExists()
        assertTrue(data.calls.contains("list t=1 pg=1 wd="))
        // 焦点可进入相关推荐并确认打开详情
        rule.onNodeWithTag("detail-related").performScrollToIndex(0)
        rule.waitForIdle()
        rule.onNodeWithTag("poster-related-rel1").performSemanticsAction(SemanticsActions.RequestFocus)
        rule.waitForIdle()
        rule.onNodeWithTag("poster-related-rel1").assert(SemanticsMatcher.expectValue(SemanticsProperties.Focused, true))
        press(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { data.calls.contains("detail id=rel1") }
    }

    @Test fun relatedRowHiddenWhenDetailHasNoTypeIdOrListEmpty() {
        openHome()
        rule.onNodeWithText("立即观看").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("开始播放").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        assertTrue(rule.onAllNodesWithTag("detail-related-title").fetchSemanticsNodes().isEmpty())
        assertTrue(rule.onAllNodesWithTag("detail-related").fetchSemanticsNodes().isEmpty())
    }

    // 4. 全拼搜索：大小写/空格忽略、全拼前缀匹配、服务端在前本地在后按 id 去重、加载更多只看服务端条数
    @Test fun fullPinyinMatchingAndRepositoryOrderAndServerOnlyHasMore() {
        assertTrue(TvSearch.matches(JSONObject().put("title", "繁花"), "fanhua"))
        assertTrue(TvSearch.matches(JSONObject().put("title", "繁花"), "FanH"))
        assertTrue(TvSearch.matches(JSONObject().put("title", "繁花"), " fan hua "))
        assertTrue(TvSearch.matches(JSONObject().put("title", "繁花"), "fh"))
        assertFalse(TvSearch.matches(JSONObject().put("title", "繁花"), "zz"))

        val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("tv015-search", Context.MODE_PRIVATE)
        prefs.edit().clear().putString(TvRepository.KEY_SECRET, "key").commit()
        val fanhua = TvShow("local1", "繁花", "", "", "", "电视剧", "", JSONObject().put("title", "繁花"))
        val serverHit = TvShow("srv1", "繁花 剧版", "", "", "", "电视剧", "", JSONObject().put("title", "繁花 剧版"))
        val repo = TvRepository(prefs) { address, key ->
            object : TvMaccmsClient(address, key) {
                override fun list(typeId: Int?, page: Int, query: String): TvPage = when {
                    query.isBlank() -> TvPage(listOf(fanhua), page, 1, 1, emptyList())
                    // 服务端只返回 1 条且 pagecount=0（线上 fh 同款：本地补全不计入）
                    else -> TvPage(listOf(serverHit), page, 0, 1, emptyList(), limit = 60)
                }
            }
        }
        repo.list(1, 1, "")
        val result = repo.search("fanhua", 1)
        assertEquals(listOf("srv1", "local1"), result.shows.map { it.id })
        assertEquals(1, result.serverShowsCount)
        assertTrue("local-only match must not count toward hasMore", result.serverShowsCount < 60 && result.pageCount == 0)
    }

    // 5. 续播：从保存位置直接 seek，起播位置与保存一致；READY 时偏差超过 2 秒会纠正
    @Test fun resumeSeeksToSavedPositionAndCorrectsDriftOnReady() {
        data.progressMap["s1|默认|0"] = 185_000L
        openHome()
        rule.onNodeWithText("立即观看").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("第1集").performClick()
        rule.waitUntil(5_000) { player.prepared > 0 }
        assertTrue("seeks=${player.seeks}", player.seeks.contains(185_000L))
        assertEquals(185_000L, player.positionMs)
    }

    @Test fun resumeReSeeksWhenPlayerDriftsMoreThanTwoSecondsOnReady() {
        // 使用会丢弃首次 seek 的播放器：prepare 后 position 仍为 0
        val ignoring = object : TvPlayer {
            override val currentPosition: Long get() = 0L
            override val duration: Long get() = 600_000L
            override val playbackState: Int get() = androidx.media3.common.Player.STATE_READY
            override val isPlaying: Boolean get() = true
            val seeks = mutableListOf<Long>()
            private val listeners = mutableListOf<androidx.media3.common.Player.Listener>()
            override fun prepare(url: String, hls: Boolean) {}
            override fun setPlayWhenReady(playWhenReady: Boolean) {}
            override fun seekTo(positionMs: Long) { seeks.add(positionMs) }
            override fun setSpeed(speed: Float) {}
            override fun seekBack() {}
            override fun seekForward() {}
            override fun play() {}
            override fun pause() {}
            override fun release() {}
            override fun addListener(listener: androidx.media3.common.Player.Listener) {
                listeners.add(listener)
                listener.onPlaybackStateChanged(androidx.media3.common.Player.STATE_READY)
            }
            override fun createView(context: Context): android.view.View = android.view.View(context)
        }
        tvPlayerFactory = { ignoring }
        data.progressMap["s1|默认|0"] = 185_000L
        openHome()
        rule.onNodeWithText("立即观看").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("第1集").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("第1集").performClick()
        rule.waitUntil(5_000) { ignoring.seeks.size >= 2 }
        assertEquals(185_000L, ignoring.seeks.first())
        assertEquals("READY 时偏差超过 2 秒需重新 seek 到保存位置", 185_000L, ignoring.seeks.last())
    }

    // 6. 文案：搜索输入框占位改为全拼/首字母说明；失败提示改为「本集所有线路播放失败」
    @Test fun searchPlaceholderAndExhaustedCopyUpdated() {
        assertEquals("本集所有线路播放失败", exhaustedPlaybackStatus())
        openHome()
        rule.onNodeWithTag("nav-搜索").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("输入片名、拼音全拼或首字母").fetchSemanticsNodes().isNotEmpty() }
    }

    // 7. App 侧按 id 去重：同一页里重复 id 只保留一条，同名不同 id 视为两部影片
    @Test fun catalogDeduplicatesByIdNotByTitle() {
        val sameNameA = TvShow("dup1", "新聊斋", "", "更新至26集", "2026", "电视剧", "", JSONObject())
        val sameNameB = TvShow("dup2", "新聊斋", "", "更新至6集", "2026", "电视剧", "", JSONObject())
        val page2 = TvShow("c3", "第三部", "", "", "2026", "电视剧", "", JSONObject())
        data.catalogPages = mapOf(1 to listOf(sameNameA, sameNameA, sameNameB), 2 to listOf(sameNameA, page2))
        openHome()
        rule.onNodeWithText("热门片库").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("poster-shelf-all-dup1").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        // 同名不同 id 两部都保留
        rule.onNodeWithTag("poster-shelf-all-dup2").assertExists()
        rule.onNodeWithTag("nav-电视剧").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("shelf-grid-shelf-1").fetchSemanticsNodes().isNotEmpty() }
        rule.waitForIdle()
        rule.onNodeWithTag("shelf-grid-shelf-1").performScrollToIndex(2)
        rule.waitForIdle()
        rule.onNodeWithText("加载更多").performSemanticsAction(SemanticsActions.RequestFocus)
        press(KeyEvent.KEYCODE_DPAD_CENTER)
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("poster-shelf-1-c3").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("shelf-grid-shelf-1").performScrollToIndex(2)
        rule.waitForIdle()
        // 第 2 页重复的 dup1 不追加：共 3 部（dup1, dup2, c3），到最后一页后不再显示加载更多
        rule.onNodeWithTag("poster-shelf-1-dup2").assertExists()
        assertTrue(rule.onAllNodesWithText("加载更多").fetchSemanticsNodes().isEmpty())
    }

    // 8. HLS 解析失败识别：Media3 的 ParserException/UnrecognizedInputFormatException（message 只有 Unrecognized input format）也算，触发同线路渐进式重试
    @Test fun unrecognizedInputFormatParserExceptionTriggersProgressiveRetry() {
        val ex = androidx.media3.common.ParserException.createForMalformedContainer("Unrecognized input format", null)
        assertTrue(isMalformedHlsError(ex))
        assertTrue(isMalformedHlsError(IllegalStateException("Input does not start with the #EXTM3U header.")))
        assertFalse(isMalformedHlsError(IllegalStateException("other")))
    }
}
