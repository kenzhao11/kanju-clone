package org.dpdns.zhuiju

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class TvHboStyleFitTest {
    @Test fun themeUsesHboMaxPaletteAndTokens() {
        assertEquals(Color(0xFF08080C), TvHboTheme.Background)
        assertEquals(Color.White, TvHboTheme.TextPrimary)
        assertEquals(Color(0xFFC8C8CD), TvHboTheme.TextSecondary)
        assertEquals(Color(0xFF96969E), TvHboTheme.TextTertiary)
        assertEquals(Color(0xFFFFD678), TvHboTheme.Accent)
        assertEquals(1.08f, TvHboTheme.FocusScale, 0.001f)
        assertEquals(150, TvHboTheme.FocusAnimationMs)
        assertTrue(TvHboTheme.NavCollapsedWidth >= 90.dp)
        assertTrue(TvHboTheme.ScreenPaddingHorizontal > 24.dp)
        assertTrue(TvHboTheme.HeroTitle.fontSize.value > TvHboTheme.DetailTitle.fontSize.value)
        assertTrue(TvHboTheme.RadiusPill > 0.dp)
    }
}
