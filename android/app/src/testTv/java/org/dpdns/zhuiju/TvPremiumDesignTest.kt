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

    @Test fun primaryNavigationUsesLibraryHistoryAndWatchlistLabels() {
        val source = java.io.File("src/tv/java/org/dpdns/zhuiju/TvHboComponents.kt").readText()
        assertTrue(source.contains("HboNavEntry(\"片库\""))
        assertTrue(source.contains("HboNavEntry(\"观看记录\", \"历史\""))
        assertTrue(source.contains("HboNavEntry(\"片单\""))
        assertTrue(!source.contains("HboNavEntry(\"短剧\""))
    }

    @Test fun playerControlsKeepOnlyIconActionSetAndHidePlaybackBadge() {
        val source = java.io.File("src/tv/java/org/dpdns/zhuiju/TvPlayerPage.kt").readText()
        assertTrue(source.contains("HboPlayerActionButton(\"选集\""))
        assertTrue(source.contains("HboPlayerActionButton(\"设置\""))
        assertTrue(!source.contains("Text(\"播放中\""))
        assertTrue(!source.contains("HboPlayerActionButton(\"倍速"))
    }
}
