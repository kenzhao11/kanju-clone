package org.dpdns.zhuiju

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** 海报片名最多 1 行、详情标题最多 2 行（超出省略号）。 */
internal const val TV_POSTER_TITLE_MAX_LINES = 1
internal const val TV_DETAIL_TITLE_MAX_LINES = 2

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
    val NavExpandedWidth: Dp = 300.dp
    val NavRailPadding: Dp = 16.dp
    val NavRailTopPadding: Dp = 53.dp
    val NavItemSize: Dp = 72.dp
    val NavItemSpacing: Dp = 16.dp
    val NavIconSize: Dp = 30.dp
    val NavDotSize: Dp = 7.dp

    val SpaceXxs: Dp = 4.dp
    /** 焦点放大 1.08x + 阴影时为最右列预留的安全边距，避免聚焦后被屏幕右边界裁切。 */
    val FocusClipPadding: Dp = 18.dp
    val SpaceXs: Dp = 8.dp
    val SpaceSm: Dp = 12.dp
    val SpaceMd: Dp = 16.dp
    val SpaceLg: Dp = 24.dp
    val SpaceXl: Dp = 32.dp
    val SpaceXxl: Dp = 44.dp
    val SpaceHeroTop: Dp = 240.dp
    val SpaceHeroLeft: Dp = 74.dp
    val BrandTopPadding: Dp = 8.dp
    val BrandEndPadding: Dp = 88.dp
    val ButtonPaddingVertical: Dp = 16.dp
    val ButtonPaddingHorizontal: Dp = 50.dp
    val PrimaryButtonPaddingH: Dp = 56.dp
    val BadgePaddingVertical: Dp = 5.dp
    val DotActiveWidth: Dp = 32.dp
    val DotInactiveWidth: Dp = 6.dp
    val DotHeight: Dp = 8.dp
    val SearchGridTopPadding: Dp = 56.dp

    val RadiusSm: Dp = 6.dp
    val RadiusMd: Dp = 10.dp
    val RadiusLg: Dp = 16.dp
    val RadiusXl: Dp = 24.dp
    val RadiusPill: Dp = 999.dp

    val BorderThin: Dp = 1.dp
    val BorderFocus: Dp = 2.dp
    val ProgressHeight: Dp = 4.dp
    val ProgressHeightFocused: Dp = 8.dp
    val ContinueCardWidth: Dp = 278.dp
    val ContinueCardAspect: Float = 16f / 9f
    val PosterAspect: Float = 2f / 3f
    val ShelfPosterWidth: Dp = 174.dp
    val RecentPosterWidth: Dp = 178.dp
    val ContinueRowHeight: Dp = 280.dp
    val RecentRowHeight: Dp = 318.dp
    val ShelfRowHeight: Dp = 310.dp
    val SearchColumnWidth: Dp = 420.dp
    val SearchKeyHeight: Dp = 50.dp
    val DialogWidth: Dp = 920.dp
    val DialogMaxHeight: Dp = 820.dp
    val DialogPadding: Dp = 40.dp
    val LineListMaxHeight: Dp = 680.dp
    val ErrorMaxWidth: Dp = 960.dp

    val HeroTitle = TextStyle(fontSize = 108.sp, fontWeight = FontWeight.Bold, lineHeight = 112.sp)
    val HeroTitleLong = TextStyle(fontSize = 78.sp, fontWeight = FontWeight.Bold, lineHeight = 84.sp)
    val HeroTitleXLong = TextStyle(fontSize = 58.sp, fontWeight = FontWeight.Bold, lineHeight = 64.sp)
    val DetailTitle = TextStyle(fontSize = 68.sp, fontWeight = FontWeight.Bold, lineHeight = 74.sp)
    val SectionTitle = TextStyle(fontSize = 38.sp, fontWeight = FontWeight.Bold)
    val DialogTitle = TextStyle(fontSize = 34.sp, fontWeight = FontWeight.Bold)
    val Body = TextStyle(fontSize = 24.sp, lineHeight = 34.sp)
    val Synopsis = TextStyle(fontSize = 26.sp, lineHeight = 38.sp)
    val Meta = TextStyle(fontSize = 24.sp)
    val MetaSmall = TextStyle(fontSize = 18.sp)
    val Caption = TextStyle(fontSize = 16.sp, lineHeight = 20.sp)
    val CardTitle = TextStyle(fontSize = 20.sp, lineHeight = 24.sp, fontWeight = FontWeight.Medium)
    val Button = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.Bold)
    val ButtonCompact = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.Bold)
    val NavLabel = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Medium)
    val SearchKey = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Bold)
    val SearchKeySmall = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.Bold)
    val LineOption = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Medium)
    val PlayerTitle = TextStyle(fontSize = 26.sp, fontWeight = FontWeight.Bold)
    val PlayerMeta = TextStyle(fontSize = 18.sp)

    val CompactNavCollapsedWidth: Dp = 64.dp
    val CompactNavExpandedWidth: Dp = 120.dp
    val CompactNavItemSize: Dp = 44.dp
    val CompactNavPadding: Dp = 8.dp
    val CompactNavIconSize: Dp = 22.dp
    val CompactScreenPadding: Dp = 8.dp
    val CompactPosterWidth: Dp = 96.dp
    val CompactContinueCardWidth: Dp = 128.dp
    val CompactContinueRowHeight: Dp = 196.dp
    val CompactRecentRowHeight: Dp = 178.dp
    val CompactShelfRowHeight: Dp = 178.dp
    val CompactHeroTitle = TextStyle(fontSize = 36.sp, fontWeight = FontWeight.Bold, lineHeight = 40.sp)
    val CompactSectionTitle = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.Bold)
    val CompactDetailTitle = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.Bold, lineHeight = 34.sp)
}
