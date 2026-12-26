package org.dpdns.zhuiju

import androidx.activity.ComponentActivity
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
class TvScoreDisplayTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun scoreParserAcceptsOnlyPositiveNumbers() {
        assertEquals("评分 8.5", tvScoreText(JSONObject("{\"vod_score\":\"8.5\"}")))
        assertEquals("评分 8.0", tvScoreText(JSONObject("{\"vod_score\":\"8.0\"}")))
        assertEquals("评分 8.5", tvScoreText(JSONObject("{\"vod_score\":8.5}")))
        assertEquals("评分 8.5", tvScoreText(JSONObject("{\"vod_score\":\" 8.5 \"}")))
        assertEquals("", tvScoreText(JSONObject("{\"vod_score\":\"\"}")))
        assertEquals("", tvScoreText(JSONObject("{\"vod_score\":\"0\"}")))
        assertEquals("", tvScoreText(JSONObject("{\"vod_score\":\"0.0\"}")))
        assertEquals("", tvScoreText(JSONObject("{\"vod_score\":\"-3\"}")))
        assertEquals("", tvScoreText(JSONObject("{\"vod_score\":\"暂无\"}")))
        assertEquals("", tvScoreText(JSONObject("{\"vod_score\":\"NaN\"}")))
        assertEquals("", tvScoreText(JSONObject("{\"vod_score\":null}")))
        assertEquals("", tvScoreText(JSONObject("{}"))
        )
    }

    private fun renderDetail(show: TvShow) {
        rule.setContent {
            DetailPage(
                state = DetailUiState(show = show, detail = TvShowDetail(show, emptyList())),
                onAction = {},
                detailStartFocus = FocusRequester(),
            )
        }
        rule.waitForIdle()
    }

    @Test fun detailShowsScoreBelowTitleWhenPositive() {
        val raw = JSONObject("{\"vod_id\":\"s1\",\"vod_name\":\"繁花\",\"vod_score\":\"8.5\"}")
        renderDetail(TvShow("s1", "繁花", "", "", "2023", "电视剧", "", raw))
        rule.onNodeWithTag("detail-title").assert(hasText("繁花"))
        rule.onNodeWithTag("detail-score").assertIsDisplayed().assert(hasText("评分 8.5"))
        // 位置在标题下方：top 不小于标题 bottom
        val titleNode = rule.onNodeWithTag("detail-title").fetchSemanticsNode()
        val scoreNode = rule.onNodeWithTag("detail-score").fetchSemanticsNode()
        val titleBottom = titleNode.positionInRoot.y + titleNode.size.height
        assert(titleBottom <= scoreNode.positionInRoot.y + 1)
    }

    private fun assertScoreRowHidden(json: String) {
        val raw = JSONObject(json).put("vod_name", "繁花")
        renderDetail(TvShow("s1", "繁花", "", "", "2023", "电视剧", "", raw))
        rule.onNodeWithTag("detail-title").assertIsDisplayed()
        assert(rule.onAllNodesWithTag("detail-score").fetchSemanticsNodes().isEmpty())
    }

    @Test fun detailHidesScoreWhenFieldMissing() = assertScoreRowHidden("{}")

    @Test fun detailHidesScoreWhenEmptyString() = assertScoreRowHidden("{\"vod_score\":\"\"}")

    @Test fun detailHidesScoreWhenZero() = assertScoreRowHidden("{\"vod_score\":\"0\"}")

    @Test fun detailHidesScoreWhenNonNumeric() = assertScoreRowHidden("{\"vod_score\":\"abc\"}")
}
