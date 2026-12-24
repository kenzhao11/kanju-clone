package org.dpdns.zhuiju

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w960dp-h540dp-xhdpi")
class TvNetflixUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun regionAndTypeTabsSwitchAndUnavailableNeverOpensOtherShow() {
        val actions = mutableListOf<NetflixPageAction>()
        rule.setContent {
            TvNetflixPage(
                state = TvNetflixPageState(
                    region = "GLOBAL",
                    type = "tv",
                    periodLabel = "2026年12月14日 – 12月20日",
                    items = listOf(
                        TvNetflixItem(1, true, "lib-a", "阿噗上榜剧", "", listOf("HK"), true),
                        TvNetflixItem(2, false, "", "外部无片源片", "", emptyList(), false),
                    ),
                ),
                onAction = { actions.add(it) },
            )
        }
        rule.onNodeWithTag("nf-page-title").assertIsDisplayed()
        rule.onNodeWithTag("nf-region-HK").performClick()
        assertEquals(NetflixPageAction.SelectRegion("HK"), actions.last())

        rule.onNodeWithTag("nf-type-movie").performClick()
        assertEquals(NetflixPageAction.SelectType("movie"), actions.last())

        rule.onNodeWithTag("nf-open-1").performClick()
        assertTrue(actions.last() is NetflixPageAction.OpenShow)

        rule.onNodeWithTag("nf-unavailable-2").performClick()
        assertEquals(NetflixPageAction.Unavailable(2), actions.last())
        assertTrue(actions.none { it is NetflixPageAction.OpenShow && it.show.id != "lib-a" })
        rule.onNodeWithText("暂无片源").assertExists()
        rule.onNodeWithText("上架信息来自 JustWatch").assertDoesNotExist()
    }
}
