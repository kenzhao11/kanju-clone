package org.dpdns.zhuiju

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class TvPremiumDesignTest {
    @Test fun sharedSpecPaletteAndTvTypeScaleAreApplied() {
        assertEquals(Color(0xFF0B0B0F), TvHboTheme.Background)
        assertEquals(Color(0xFF16161C), TvHboTheme.Surface)
        assertEquals(Color(0xFF202028), TvHboTheme.SurfaceElevated)
        assertEquals(Color(0xFF9B5CFF), TvHboTheme.Accent)
        assertEquals(58.dp, TvHboTheme.ScreenPaddingHorizontal)
        assertEquals(28.dp, TvHboTheme.ScreenPaddingVertical)
        listOf(TvHboTheme.MetaSmall, TvHboTheme.Caption, TvHboTheme.ButtonCompact, TvHboTheme.PlayerMeta)
            .forEach { assertTrue("TV text must be >= 20sp", it.fontSize.value >= 20f) }
        assertEquals(200, TvHboTheme.FocusAnimationMs)
        assertEquals(1.08f, TvHboTheme.CardFocusScale, 0.001f)
    }

    @Test fun primaryNavigationIsExactlyHomeLibraryHistoryAndWatchlist() {
        val source = java.io.File("src/tv/java/org/dpdns/zhuiju/TvHboComponents.kt").readText()
        val entries = source.substringAfter("val entries = remember {").substringBefore("\n    }")
        assertTrue(entries.contains("HboNavEntry(\"首页\""))
        assertTrue(entries.contains("HboNavEntry(\"片库\""))
        assertTrue(entries.contains("HboNavEntry(\"历史\", \"历史\""))
        assertTrue(entries.contains("HboNavEntry(\"片单\""))
        val secondary = source.substringAfter("val secondaryEntries = remember {").substringBefore("\n    }")
        assertTrue(secondary.contains("HboNavEntry(\"搜索\""))
        assertTrue(secondary.contains("HboNavEntry(\"设置\""))
        assertTrue(secondary.contains("HboNavEntry(\"登录账号\""))
    }

    @Test fun playerControlsKeepOnlyFiveIconActionsAndHideTechnicalLineName() {
        val source = java.io.File("src/tv/java/org/dpdns/zhuiju/TvPlayerPage.kt").readText()
        assertTrue(source.contains("HboPlayerActionButton(\"选集\""))
        assertTrue(source.contains("HboPlayerActionButton(\"设置\""))
        assertTrue(!source.contains("Text(\"播放中\""))
        assertTrue(!source.contains("state.line.ifBlank"))
        assertTrue(source.contains("player-episode"))
    }

    @Test fun playbackSettingsExposeSpeedAndLineWhileDetailMoreDoesNotOpenLines() {
        val dialogs = java.io.File("src/tv/java/org/dpdns/zhuiju/TvDialogHost.kt").readText()
        val detail = java.io.File("src/tv/java/org/dpdns/zhuiju/TvDetailPage.kt").readText()
        assertTrue(dialogs.contains("settings-speed"))
        assertTrue(dialogs.contains("settings-source"))
        assertTrue(dialogs.contains("播放源"))
        assertTrue(dialogs.contains("OpenLinePickerFromMenu"))
        val player = java.io.File("src/tv/java/org/dpdns/zhuiju/TvPlayerPage.kt").readText()
        assertTrue(player.contains("0.75f, 1.0f, 1.25f, 1.5f, 2.0f"))
        assertTrue(player.contains("removeSuffix(\".0\")"))
        assertTrue(!detail.contains("DetailAction.OpenLineDialog)"))
        assertTrue(detail.contains("DetailAction.OpenMoreMenu"))
    }

    @Test fun detailWatchlistHasAWorkingActionAndHeroMatchesFiveAtEightSeconds() {
        val detail = java.io.File("src/tv/java/org/dpdns/zhuiju/TvDetailPage.kt").readText()
        val activity = java.io.File("src/tv/java/org/dpdns/zhuiju/TvComposeActivity.kt").readText()
        assertTrue(detail.contains("DetailAction.AddToWatchlist"))
        assertTrue(detail.contains("detail-watchlist"))
        assertTrue(activity.contains("take(5)"))
        assertTrue(activity.contains("delay(8_000L)"))
    }

    @Test fun tvTextWeightsStayWithinTheApprovedRange() {
        val source = java.io.File("src/tv/java/org/dpdns/zhuiju/TvHboComponents.kt").readText()
        assertTrue(!source.contains("FontWeight.Bold"))
        assertTrue(!source.contains("16.sp"))
        assertTrue(!source.contains("18.sp"))
    }
}
