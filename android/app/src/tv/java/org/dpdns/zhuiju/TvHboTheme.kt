package org.dpdns.zhuiju

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** HBO Max 风格视觉常量；仅界面外观，不承载业务逻辑。 */
internal object TvHboTheme {
    val Background = Color(0xFF090D14)
    val Surface = Color(0xFF151D2A)
    val TextPrimary = Color(0xFFF3F5F8)
    val TextSecondary = Color(0xFFADB7C7)
    val TextTertiary = Color(0xFF96969E)
    val Accent = Color(0xFF145A3B)

    const val FocusScale = 1.06f
    const val FocusAnimationMs = 250
    const val HomeHeroFadeMs = 700

    val ScreenPaddingHorizontal: Dp = 24.dp
    val ScreenPaddingVertical: Dp = 20.dp
    val NavCollapsedWidth: Dp = 88.dp
    val NavExpandedWidth: Dp = 220.dp
    val SpaceXs: Dp = 6.dp
    val SpaceSm: Dp = 10.dp
    val SpaceMd: Dp = 16.dp
    val SpaceLg: Dp = 24.dp
    val SpaceXl: Dp = 36.dp

    val RadiusSm: Dp = 8.dp
    val RadiusMd: Dp = 12.dp
    val RadiusLg: Dp = 18.dp
    val RadiusPill: Dp = 999.dp

    val HeroTitle = TextStyle(fontSize = 44.sp, fontWeight = FontWeight.Bold)
    val DetailTitle = TextStyle(fontSize = 38.sp, fontWeight = FontWeight.Bold)
    val SectionTitle = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.Bold)
    val Body = TextStyle(fontSize = 18.sp)
    val Meta = TextStyle(fontSize = 15.sp)
    val Caption = TextStyle(fontSize = 13.sp)
    val Button = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.Bold)
}
