package org.dpdns.zhuiju

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** HBO Max 风格视觉常量；仅界面外观，不承载业务逻辑。 */
internal object TvHboTheme {
    val Background = Color(0xFF0B0B0F)
    val Surface = Color(0xFF16161C)
    val SurfaceElevated = Color(0xFF202028)
    val SurfaceGlass = Color(0xEB14141B)
    val GlassBorder = Color(0x2EFFFFFF)
    val Scrim = Color(0xB8000000)
    val TextPrimary = Color.White
    val TextSecondary = Color(0xADFFFFFF)
    val TextTertiary = Color(0x73FFFFFF)
    val Accent = Color(0xFF9B5CFF)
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
    const val FocusAnimationMs = 200
    const val HomeHeroFadeMs = 600
    const val NavExpandMs = 200

    val ScreenPaddingHorizontal: Dp = 58.dp
    val ScreenPaddingVertical: Dp = 28.dp
    val ScreenPaddingCompact: Dp = 28.dp
    val NavCollapsedWidth: Dp = 96.dp
    val NavExpandedWidth: Dp = 300.dp
    val NavRailPadding: Dp = 16.dp
    val NavRailTopPadding: Dp = 53.dp
    val NavItemSize: Dp = 72.dp
    val NavItemSpacing: Dp = 16.dp
    val NavIconSize: Dp = 30.dp
    val NavDotSize: Dp = 7.dp

    val SpaceXxs: Dp = 8.dp
    /** 焦点放大 1.08x + 阴影时为最右列预留的安全边距，避免聚焦后被屏幕右边界裁切。 */
    val FocusClipPadding: Dp = 18.dp
    val SpaceXs: Dp = 8.dp
    val SpaceSm: Dp = 16.dp
    val SpaceMd: Dp = 16.dp
    val SpaceLg: Dp = 24.dp
    val SpaceXl: Dp = 32.dp
    val SpaceXxl: Dp = 48.dp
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

    val HeroTitle = TextStyle(fontSize = 64.sp, fontWeight = FontWeight.SemiBold, lineHeight = 72.sp)
    val HeroTitleLong = TextStyle(fontSize = 36.sp, fontWeight = FontWeight.SemiBold, lineHeight = 44.sp)
    val HeroTitleXLong = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.SemiBold, lineHeight = 36.sp)
    val DetailTitle = TextStyle(fontSize = 64.sp, fontWeight = FontWeight.SemiBold, lineHeight = 72.sp)
    val SectionTitle = TextStyle(fontSize = 36.sp, fontWeight = FontWeight.SemiBold)
    val DialogTitle = TextStyle(fontSize = 36.sp, fontWeight = FontWeight.SemiBold)
    val Body = TextStyle(fontSize = 24.sp, lineHeight = 36.sp)
    val Synopsis = TextStyle(fontSize = 24.sp, lineHeight = 36.sp)
    val Meta = TextStyle(fontSize = 24.sp)
    val MetaSmall = TextStyle(fontSize = 20.sp)
    val Caption = TextStyle(fontSize = 20.sp, lineHeight = 28.sp)
    val CardTitle = TextStyle(fontSize = 24.sp, lineHeight = 32.sp, fontWeight = FontWeight.Medium)
    val Button = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
    val ButtonCompact = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
    val NavLabel = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.Medium)
    val SearchKey = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
    val SearchKeySmall = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
    val LineOption = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.Medium)
    val PlayerTitle = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.SemiBold)
    val PlayerMeta = TextStyle(fontSize = 20.sp)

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
    val CompactHeroTitle = TextStyle(fontSize = 36.sp, fontWeight = FontWeight.SemiBold, lineHeight = 44.sp)
    val CompactSectionTitle = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
    val CompactDetailTitle = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.SemiBold, lineHeight = 36.sp)
}
