package org.dpdns.zhuiju

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** HBO Max 风格视觉常量；仅界面外观，不承载业务逻辑。 */
internal object TvHboTheme {
    val Background = Color(0xFF08080C)
    val Surface = Color(0xFF121218)
    val SurfaceElevated = Color(0xFF1B1B23)
    val SurfaceGlass = Color(0xEB14141B)
    val GlassBorder = Color(0x2EFFFFFF)
    val Scrim = Color(0xB8000000)
    val TextPrimary = Color.White
    val TextSecondary = Color(0xFFC8C8CD)
    val TextTertiary = Color(0xFF96969E)
    val Accent = Color(0xFFFFD678)
    val Outline = Color(0x38FFFFFF)
    val FocusedBackground = Color.White
    val FocusedText = Color(0xFF08080C)
    val ButtonRestBackground = Color(0x33FFFFFF)
    val ButtonRestText = Color.White
    val ErrorBackground = Color(0xEB14141B)
    val PosterPlaceholder = Color(0xFF17171E)
    val Divider = Color(0x24FFFFFF)

    const val FocusScale = 1.08f
    const val ButtonFocusScale = 1.06f
    const val CardFocusScale = 1.08f
    const val FocusAnimationMs = 150
    const val HomeHeroFadeMs = 500
    const val NavExpandMs = 200

    val ScreenPaddingHorizontal: Dp = 56.dp
    val ScreenPaddingVertical: Dp = 36.dp
    val ScreenPaddingCompact: Dp = 28.dp
    val NavCollapsedWidth: Dp = 96.dp
    val NavExpandedWidth: Dp = 264.dp
    val NavRailPadding: Dp = 18.dp
    val NavItemSize: Dp = 60.dp
    val NavItemSpacing: Dp = 10.dp
    val NavIconSize: Dp = 28.dp
    val NavDotSize: Dp = 6.dp

    val SpaceXxs: Dp = 4.dp
    val SpaceXs: Dp = 8.dp
    val SpaceSm: Dp = 12.dp
    val SpaceMd: Dp = 16.dp
    val SpaceLg: Dp = 24.dp
    val SpaceXl: Dp = 32.dp
    val SpaceXxl: Dp = 44.dp
    val SpaceHeroTop: Dp = 40.dp
    val SpaceHeroLeft: Dp = 48.dp

    val RadiusSm: Dp = 6.dp
    val RadiusMd: Dp = 10.dp
    val RadiusLg: Dp = 16.dp
    val RadiusXl: Dp = 24.dp
    val RadiusPill: Dp = 999.dp

    val BorderThin: Dp = 1.dp
    val BorderFocus: Dp = 2.dp
    val ProgressHeight: Dp = 4.dp
    val ProgressHeightFocused: Dp = 8.dp
    val ContinueCardWidth: Dp = 164.dp
    val ContinueCardAspect: Float = 16f / 9f
    val PosterAspect: Float = 2f / 3f
    val ShelfPosterWidth: Dp = 118.dp
    val RecentPosterWidth: Dp = 122.dp
    val SearchColumnWidth: Dp = 296.dp
    val SearchKeyHeight: Dp = 40.dp
    val DialogWidth: Dp = 640.dp
    val DialogMaxHeight: Dp = 452.dp
    val DialogPadding: Dp = 24.dp
    val ErrorMaxWidth: Dp = 704.dp

    val HeroTitle = TextStyle(fontSize = 80.sp, fontWeight = FontWeight.Bold, lineHeight = 86.sp)
    val HeroTitleLong = TextStyle(fontSize = 60.sp, fontWeight = FontWeight.Bold, lineHeight = 66.sp)
    val HeroTitleXLong = TextStyle(fontSize = 46.sp, fontWeight = FontWeight.Bold, lineHeight = 52.sp)
    val DetailTitle = TextStyle(fontSize = 54.sp, fontWeight = FontWeight.Bold, lineHeight = 60.sp)
    val SectionTitle = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.Bold)
    val DialogTitle = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.Bold)
    val Body = TextStyle(fontSize = 20.sp, lineHeight = 28.sp)
    val Synopsis = TextStyle(fontSize = 18.sp, lineHeight = 25.sp)
    val Meta = TextStyle(fontSize = 18.sp)
    val MetaSmall = TextStyle(fontSize = 15.sp)
    val Caption = TextStyle(fontSize = 13.sp)
    val CardTitle = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.Medium)
    val Button = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Bold)
    val ButtonCompact = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.Bold)
    val NavLabel = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.Medium)
    val SearchKey = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.Bold)
    val SearchKeySmall = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.Bold)
    val LineOption = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.Medium)
    val PlayerTitle = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Bold)
    val PlayerMeta = TextStyle(fontSize = 16.sp)
}
