package org.dpdns.zhuiju

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.Button
import androidx.compose.material.ButtonDefaults
import androidx.compose.material.LinearProgressIndicator
import androidx.compose.material.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage

internal enum class HboButtonStyle { Primary, Secondary, Key, DialogOption, Category }

@Composable
internal fun HboFocusButton(
    label: String,
    modifier: Modifier = Modifier,
    style: HboButtonStyle = HboButtonStyle.Secondary,
    selected: Boolean = false,
    compact: Boolean = false,
    textStyle: TextStyle? = null,
    leading: (@Composable () -> Unit)? = null,
    contentPadding: PaddingValues? = null,
    hideLabel: Boolean = false,
    action: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (focused) TvHboTheme.ButtonFocusScale else 1f,
        animationSpec = tween(TvHboTheme.FocusAnimationMs),
        label = "hboButtonScale",
    )
    val background = when {
        focused -> TvHboTheme.FocusedBackground
        style == HboButtonStyle.Primary || selected -> TvHboTheme.FocusedBackground
        style == HboButtonStyle.Key -> TvHboTheme.SurfaceElevated
        style == HboButtonStyle.DialogOption -> TvHboTheme.SurfaceElevated.copy(alpha = 0.72f)
        else -> TvHboTheme.ButtonRestBackground
    }
    val foreground = if (focused || style == HboButtonStyle.Primary || selected) TvHboTheme.FocusedText else TvHboTheme.ButtonRestText
    val borderColor = when {
        focused -> TvHboTheme.TextPrimary
        style == HboButtonStyle.Primary || selected -> Color.Transparent
        else -> TvHboTheme.Outline
    }
    val shape = if (style == HboButtonStyle.Primary || style == HboButtonStyle.Category) {
        RoundedCornerShape(TvHboTheme.RadiusPill)
    } else {
        RoundedCornerShape(if (compact) TvHboTheme.RadiusSm else TvHboTheme.RadiusMd)
    }
    val resolvedPadding = contentPadding ?: when {
        style == HboButtonStyle.Primary -> PaddingValues(horizontal = TvHboTheme.PrimaryButtonPaddingH, vertical = TvHboTheme.ButtonPaddingVertical)
        compact -> PaddingValues(horizontal = TvHboTheme.SpaceXs, vertical = TvHboTheme.SpaceXxs)
        else -> PaddingValues(horizontal = TvHboTheme.ButtonPaddingHorizontal, vertical = TvHboTheme.ButtonPaddingVertical)
    }
    val interaction = remember { MutableInteractionSource() }
    Box(
        modifier = modifier
            .defaultMinSize(minWidth = 0.dp, minHeight = 0.dp)
            .scale(scale)
            .shadow(if (focused) 12.dp else 0.dp, shape)
            .clip(shape)
            .background(background, shape)
            .border(if (focused) TvHboTheme.BorderFocus else TvHboTheme.BorderThin, borderColor, shape)
            .onFocusChanged { focused = it.isFocused }
            .clickable(interactionSource = interaction, indication = null, onClick = action)
            .padding(resolvedPadding),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
            if (leading != null) {
                leading()
                Spacer(Modifier.width(TvHboTheme.SpaceXs))
            }
            Text(
                text = label,
                color = if (hideLabel) Color.Transparent else foreground,
                style = textStyle ?: if (compact) TvHboTheme.ButtonCompact else TvHboTheme.Button,
                modifier = if (hideLabel) Modifier.semantics { contentDescription = label } else Modifier,
                fontWeight = if (focused || selected || style == HboButtonStyle.Primary) FontWeight.SemiBold else FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

internal enum class HboIconKind { SEARCH, HOME, TV, MOVIE, ANIME, VARIETY, SETTINGS, ACCOUNT, HISTORY }

@Composable
internal fun HboLineIcon(kind: HboIconKind, active: Boolean, modifier: Modifier = Modifier, tint: Color = TvHboTheme.TextPrimary) {
    Canvas(modifier) {
        val stroke = Stroke(width = size.minDimension * 0.085f, cap = StrokeCap.Round)
        val c = if (active) tint else tint.copy(alpha = 0.78f)
        val w = size.width
        val h = size.height
        when (kind) {
            HboIconKind.SEARCH -> {
                if (active) {
                    drawCircle(c, radius = w * 0.27f, center = Offset(w * 0.43f, h * 0.42f))
                } else {
                    drawCircle(c, radius = w * 0.28f, center = Offset(w * 0.43f, h * 0.42f), style = stroke)
                }
                drawLine(c, Offset(w * 0.63f, h * 0.62f), Offset(w * 0.84f, h * 0.83f), strokeWidth = if (active) stroke.width * 1.5f else stroke.width, cap = StrokeCap.Round)
            }
            HboIconKind.HOME -> {
                val roof = Path().apply {
                    moveTo(w * 0.12f, h * 0.48f)
                    lineTo(w * 0.5f, h * 0.14f)
                    lineTo(w * 0.88f, h * 0.48f)
                }
                if (active) {
                    val body = Path().apply {
                        moveTo(w * 0.2f, h * 0.45f)
                        lineTo(w * 0.5f, h * 0.19f)
                        lineTo(w * 0.8f, h * 0.45f)
                        lineTo(w * 0.8f, h * 0.86f)
                        lineTo(w * 0.2f, h * 0.86f)
                        close()
                    }
                    drawPath(body, c)
                } else {
                    drawPath(roof, c, style = stroke)
                    drawLine(c, Offset(w * 0.22f, h * 0.46f), Offset(w * 0.22f, h * 0.85f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                    drawLine(c, Offset(w * 0.78f, h * 0.46f), Offset(w * 0.78f, h * 0.85f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                    drawLine(c, Offset(w * 0.22f, h * 0.85f), Offset(w * 0.78f, h * 0.85f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                }
            }
            HboIconKind.TV -> {
                drawRoundRect(c, topLeft = Offset(w * 0.12f, h * 0.24f), size = Size(w * 0.76f, h * 0.52f), cornerRadius = CornerRadius(w * 0.08f), style = if (active) androidx.compose.ui.graphics.drawscope.Fill else stroke)
                if (!active) drawLine(c, Offset(w * 0.34f, h * 0.86f), Offset(w * 0.66f, h * 0.86f), strokeWidth = stroke.width, cap = StrokeCap.Round)
            }
            HboIconKind.MOVIE -> {
                drawRoundRect(c, topLeft = Offset(w * 0.13f, h * 0.22f), size = Size(w * 0.74f, h * 0.56f), cornerRadius = CornerRadius(w * 0.08f), style = if (active) androidx.compose.ui.graphics.drawscope.Fill else stroke)
                if (!active) {
                    for (x in listOf(0.26f, 0.5f, 0.74f)) {
                        drawCircle(c, radius = w * 0.035f, center = Offset(w * x, h * 0.34f))
                        drawCircle(c, radius = w * 0.035f, center = Offset(w * x, h * 0.66f))
                    }
                }
            }
            HboIconKind.ANIME -> {
                val path = starPath(w, h)
                if (active) drawPath(path, c) else drawPath(path, c, style = stroke)
            }
            HboIconKind.VARIETY -> {
                drawRoundRect(c, topLeft = Offset(w * 0.37f, h * 0.12f), size = Size(w * 0.26f, h * 0.42f), cornerRadius = CornerRadius(w * 0.13f), style = if (active) androidx.compose.ui.graphics.drawscope.Fill else stroke)
                if (active) drawArc(c, 0f, 180f, false, Offset(w * 0.22f, h * 0.36f), Size(w * 0.56f, h * 0.46f))
                else drawArc(c, 0f, 180f, false, topLeft = Offset(w * 0.24f, h * 0.36f), size = Size(w * 0.52f, h * 0.44f), style = stroke)
                drawLine(c, Offset(w * 0.5f, h * 0.78f), Offset(w * 0.5f, h * 0.88f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                drawLine(c, Offset(w * 0.34f, h * 0.88f), Offset(w * 0.66f, h * 0.88f), strokeWidth = stroke.width, cap = StrokeCap.Round)
            }
            HboIconKind.SETTINGS -> {
                drawCircle(c, radius = w * 0.2f, center = Offset(w * 0.5f, h * 0.5f), style = if (active) androidx.compose.ui.graphics.drawscope.Fill else stroke)
                if (!active) drawCircle(c, radius = w * 0.34f, center = Offset(w * 0.5f, h * 0.5f), style = stroke)
                for (i in 0 until 8) {
                    val angle = i * Math.PI.toFloat() * 2f / 8f
                    val r1 = w * 0.34f
                    val r2 = w * 0.44f
                    drawLine(c, Offset(w * 0.5f + kotlin.math.cos(angle) * r1, h * 0.5f + kotlin.math.sin(angle) * r1), Offset(w * 0.5f + kotlin.math.cos(angle) * r2, h * 0.5f + kotlin.math.sin(angle) * r2), strokeWidth = stroke.width, cap = StrokeCap.Round)
                }
            }
            HboIconKind.ACCOUNT -> {
                drawCircle(c, radius = w * 0.18f, center = Offset(w * 0.5f, h * 0.32f), style = if (active) androidx.compose.ui.graphics.drawscope.Fill else stroke)
                drawArc(c, startAngle = 200f, sweepAngle = 140f, useCenter = false, topLeft = Offset(w * 0.18f, h * 0.5f), size = Size(w * 0.64f, h * 0.46f), style = if (active) androidx.compose.ui.graphics.drawscope.Fill else stroke)
            }
            HboIconKind.HISTORY -> {
                drawCircle(c, radius = w * 0.36f, center = Offset(w * 0.5f, h * 0.5f), style = stroke)
                drawLine(c, Offset(w * 0.5f, h * 0.28f), Offset(w * 0.5f, h * 0.52f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                drawLine(c, Offset(w * 0.5f, h * 0.52f), Offset(w * 0.68f, h * 0.62f), strokeWidth = stroke.width, cap = StrokeCap.Round)
            }
        }
    }
}

private fun starPath(w: Float, h: Float): Path {
    val path = Path()
    val cx = w * 0.5f
    val cy = h * 0.5f
    val outer = w * 0.4f
    val inner = outer * 0.45f
    for (i in 0 until 10) {
        val r = if (i % 2 == 0) outer else inner
        val angle = -Math.PI.toFloat() / 2f + i * Math.PI.toFloat() / 5f
        val x = cx + kotlin.math.cos(angle) * r
        val y = cy + kotlin.math.sin(angle) * r
        if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    path.close()
    return path
}

internal data class HboNavEntry(val label: String, val shortLabel: String, val icon: HboIconKind)

@Composable
internal fun HboNavRail(
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    page: String,
    homeFocusRequester: FocusRequester,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    val width by animateDpAsState(
        if (compact) {
            if (expanded) TvHboTheme.CompactNavExpandedWidth else TvHboTheme.CompactNavCollapsedWidth
        } else {
            if (expanded) TvHboTheme.NavExpandedWidth else TvHboTheme.NavCollapsedWidth
        },
        animationSpec = tween(TvHboTheme.NavExpandMs),
        label = "hboNavWidth",
    )
    val railPadding = if (compact) TvHboTheme.CompactNavPadding else TvHboTheme.NavRailPadding
    val itemSize = if (compact) TvHboTheme.CompactNavItemSize else TvHboTheme.NavItemSize
    val itemGap = if (compact) TvHboTheme.SpaceXxs else TvHboTheme.NavItemSpacing
    val iconSize = if (compact) TvHboTheme.CompactNavIconSize else TvHboTheme.NavIconSize
    val entries = remember {
        listOf(
            HboNavEntry("首页", "首页", HboIconKind.HOME),
            HboNavEntry("片库", "片库", HboIconKind.MOVIE),
            HboNavEntry("历史", "历史", HboIconKind.HISTORY),
            HboNavEntry("片单", "片单", HboIconKind.TV),
        )
    }
    val secondaryEntries = remember {
        listOf(
            HboNavEntry("搜索", "搜索", HboIconKind.SEARCH),
            HboNavEntry("设置", "设置", HboIconKind.SETTINGS),
            HboNavEntry("登录账号", "账号", HboIconKind.ACCOUNT),
        )
    }
    Column(
        modifier
            .width(width)
            .fillMaxHeight()
            .background(
                Brush.horizontalGradient(
                    listOf(
                        TvHboTheme.Background.copy(alpha = 0.96f),
                        TvHboTheme.Background.copy(alpha = 0.82f),
                        Color.Transparent,
                    )
                )
            )
            .onFocusChanged { onExpandedChange(it.hasFocus) }
            .padding(horizontal = railPadding)
            .padding(top = if (compact) TvHboTheme.SpaceSm else TvHboTheme.NavRailTopPadding, bottom = if (compact) TvHboTheme.SpaceSm else TvHboTheme.SpaceLg)
            .testTag(if (expanded) "nav-rail-expanded" else "nav-rail-collapsed"),
        horizontalAlignment = if (expanded) Alignment.Start else Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(itemGap),
    ) {
        (entries + secondaryEntries).forEachIndexed { index, entry ->
            if (index == entries.size) {
                Spacer(Modifier.fillMaxWidth().padding(vertical = TvHboTheme.SpaceXs).height(TvHboTheme.BorderThin).background(TvHboTheme.Outline))
                if (expanded) Text("更多", color = TvHboTheme.TextTertiary, style = TvHboTheme.Caption, modifier = Modifier.padding(start = TvHboTheme.SpaceSm))
            }
            val active = page == entry.label
            var focused by remember { mutableStateOf(false) }
            val itemShape = RoundedCornerShape(TvHboTheme.RadiusMd)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(itemSize)
                    .then(if (entry.label == "首页") Modifier.focusRequester(homeFocusRequester) else Modifier)
                    .testTag("nav-${entry.label}")
                    .onFocusChanged { focused = it.isFocused }
                    .background(if (focused) Color(0x24FFFFFF) else Color.Transparent, itemShape)
                    .padding(horizontal = if (expanded) TvHboTheme.SpaceSm else TvHboTheme.SpaceXs)
                    .clickable { onSelect(entry.label) },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = if (expanded) Arrangement.spacedBy(TvHboTheme.SpaceMd) else Arrangement.Center,
            ) {
                Box(Modifier.width(itemSize * 0.72f), contentAlignment = Alignment.Center) {
                    HboLineIcon(entry.icon, active, Modifier.size(iconSize), TvHboTheme.TextPrimary)
                    if (active) {
                        Box(
                            Modifier
                                .align(Alignment.BottomCenter)
                                .offset(y = TvHboTheme.SpaceXxs)
                                .size(TvHboTheme.NavDotSize)
                                .background(TvHboTheme.TextPrimary, CircleShape)
                                .testTag("nav-active-dot-${entry.label}")
                        )
                    }
                }
                Text(
                    text = if (expanded) entry.label else entry.shortLabel,
                    color = if (expanded) TvHboTheme.TextPrimary else Color.Transparent,
                    style = if (expanded) TvHboTheme.NavLabel else TvHboTheme.NavLabel.copy(fontSize = 20.sp),
                    fontWeight = if (active || focused) FontWeight.SemiBold else FontWeight.Medium,
                    maxLines = 1,
                    softWrap = false,
                    modifier = if (expanded) Modifier.weight(1f) else Modifier.width(0.dp).height(0.dp),
                )
            }
        }
    }
}

@Composable
internal fun HboPosterCard(
    show: TvShow,
    width: Dp,
    tag: String,
    onFocus: (TvShow) -> Unit,
    onClick: (TvShow) -> Unit,
    focusRequester: FocusRequester? = null,
    meta: String = show.remarks.ifBlank { show.year },
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        if (focused) TvHboTheme.CardFocusScale else 1f,
        animationSpec = tween(TvHboTheme.FocusAnimationMs),
        label = "posterScale",
    )
    val shape = RoundedCornerShape(TvHboTheme.RadiusMd)
    Column(modifier.width(width)) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(TvHboTheme.PosterAspect)
                .then(if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier)
                .testTag(tag)
                .scale(scale)
                .shadow(if (focused) 18.dp else 0.dp, shape)
                .clip(shape)
                .background(TvHboTheme.PosterPlaceholder)
                .border(
                    if (focused) TvHboTheme.BorderFocus else TvHboTheme.BorderThin,
                    if (focused) TvHboTheme.TextPrimary else TvHboTheme.Divider,
                    shape,
                )
                .onFocusChanged { focused = it.isFocused; if (it.isFocused) onFocus(show) }
                .clickable { onClick(show) }
        ) {
            AsyncImage(
                model = tvPosterRequest(context, show.poster.ifBlank { show.raw.optString("vod_pic") }),
                contentDescription = show.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }
        Spacer(Modifier.height(TvHboTheme.SpaceXxs))
        Text(
            show.title,
            color = TvHboTheme.TextPrimary,
            style = TvHboTheme.CardTitle,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth(),
        )
        if (meta.isNotBlank()) {
            Text(
                meta,
                color = TvHboTheme.TextTertiary,
                style = TvHboTheme.Caption,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
internal fun HboContinueCard(
    show: TvShow,
    progress: Float,
    width: Dp,
    tag: String,
    onFocus: (TvShow) -> Unit,
    onClick: (TvShow) -> Unit,
    focusRequester: FocusRequester? = null,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        if (focused) TvHboTheme.CardFocusScale else 1f,
        animationSpec = tween(TvHboTheme.FocusAnimationMs),
        label = "continueScale",
    )
    val shape = RoundedCornerShape(TvHboTheme.RadiusMd)
    val clamped = progress.coerceIn(0f, 1f)
    Column(modifier.width(width)) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(TvHboTheme.ContinueCardAspect)
                .then(if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier)
                .testTag(tag)
                .scale(scale)
                .shadow(if (focused) 18.dp else 0.dp, shape)
                .clip(shape)
                .background(TvHboTheme.PosterPlaceholder)
                .border(
                    if (focused) TvHboTheme.BorderFocus else TvHboTheme.BorderThin,
                    if (focused) TvHboTheme.TextPrimary else TvHboTheme.Divider,
                    shape,
                )
                .onFocusChanged { focused = it.isFocused; if (it.isFocused) onFocus(show) }
                .clickable { onClick(show) }
        ) {
            AsyncImage(
                model = tvPosterRequest(context, show.poster.ifBlank { show.raw.optString("vod_pic") }),
                contentDescription = show.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .height(TvHboTheme.SpaceSm)
                    .background(Color.Black.copy(alpha = 0.55f))
            )
            Box(
                Modifier
                    .align(Alignment.BottomStart)
                    .fillMaxWidth(clamped)
                    .height(TvHboTheme.SpaceXxs)
                    .background(TvHboTheme.TextPrimary)
                    .testTag("continue-progress-${show.id}")
                    .semantics { progressBarRangeInfo = ProgressBarRangeInfo(clamped, 0f..1f) }
            )
        }
        Text(
            show.title,
            color = TvHboTheme.TextPrimary,
            style = TvHboTheme.CardTitle,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth(),
        )
        Text(
            show.remarks.ifBlank { "继续观看" },
            color = TvHboTheme.TextTertiary,
            style = TvHboTheme.Caption,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
internal fun HboGlassDialog(
    onDismiss: () -> Unit,
    title: String,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(
            Modifier.fillMaxSize()
                .background(TvHboTheme.Scrim.copy(alpha = 0.72f))
                .padding(TvHboTheme.SpaceMd)
                .testTag("dialog-glass"),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier
                    .widthIn(max = TvHboTheme.DialogWidth)
                    .fillMaxWidth()
                    .heightIn(max = TvHboTheme.DialogMaxHeight)
                    .shadow(32.dp, RoundedCornerShape(TvHboTheme.RadiusXl))
                    .clip(RoundedCornerShape(TvHboTheme.RadiusXl))
                    .background(TvHboTheme.SurfaceGlass)
                    .border(TvHboTheme.BorderThin, TvHboTheme.GlassBorder, RoundedCornerShape(TvHboTheme.RadiusXl))
                    .padding(TvHboTheme.DialogPadding)
                    .testTag("tv-dark-dialog")
            ) {
                Text(title, color = TvHboTheme.TextPrimary, style = TvHboTheme.DialogTitle)
                Spacer(Modifier.height(TvHboTheme.SpaceMd))
                content()
            }
        }
    }
}

@Composable
internal fun HboSeekBar(
    progress: Float,
    focused: Boolean,
    onValueChange: (Float) -> Unit,
    modifier: Modifier = Modifier,
) {
    val clamped = progress.coerceIn(0f, 1f)
    val valueChange = rememberUpdatedState(onValueChange)
    val height by animateDpAsState(
        if (focused) TvHboTheme.ProgressHeightFocused else TvHboTheme.ProgressHeight,
        animationSpec = tween(TvHboTheme.FocusAnimationMs),
        label = "seekHeight",
    )
    Box(
        modifier
            .fillMaxWidth()
            .height(if (focused) TvHboTheme.SpaceLg else TvHboTheme.SpaceMd)
            .semantics { progressBarRangeInfo = ProgressBarRangeInfo(clamped, 0f..1f) }
            // tap 与 drag 必须是各自独立的 pointerInput：detectTapGestures 是挂起函数，
            // 会在 awaitPointerEventScope 中持续监听直到抬手；若把 detectHorizontalDragGestures
            // 跟在它后面（同一 pointerInput lambda），后者永远不会执行，拖动期间不会 seek。
            // 拆成两个 pointerInput 后两者各得一份事件流：点击走 tap、拖动走 drag，互不抢占。
            .pointerInput(Unit) {
                detectTapGestures { offset ->
                    if (size.width > 0) valueChange.value((offset.x / size.width).coerceIn(0f, 1f))
                }
            }
            .pointerInput(Unit) {
                detectHorizontalDragGestures(
                    onDragStart = { },
                    onHorizontalDrag = { change, _ ->
                        change.consume()
                        if (size.width > 0) valueChange.value((change.position.x / size.width).coerceIn(0f, 1f))
                    },
                    onDragEnd = { },
                )
            },
        contentAlignment = Alignment.CenterStart,
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .height(height)
                .clip(RoundedCornerShape(TvHboTheme.RadiusPill))
                .background(TvHboTheme.TextTertiary.copy(alpha = 0.45f))
        ) {
            Box(
                Modifier
                    .fillMaxWidth(clamped)
                    .fillMaxHeight()
                    .background(if (focused) TvHboTheme.TextPrimary else TvHboTheme.TextSecondary)
            )
        }
        Box(
            Modifier
                .fillMaxWidth(clamped)
                .wrapContentWidth(Alignment.End)
                .size(if (focused) TvHboTheme.SpaceMd else TvHboTheme.SpaceXs)
                .background(if (focused) TvHboTheme.Accent else TvHboTheme.TextPrimary, CircleShape)
        )
    }
}

@Composable
internal fun HboProgressHairline(progress: Float, modifier: Modifier = Modifier) {
    val clamped = progress.coerceIn(0f, 1f)
    Box(
        modifier
            .fillMaxWidth()
            .height(TvHboTheme.ProgressHeight)
            .background(TvHboTheme.TextTertiary.copy(alpha = 0.45f))
    ) {
        Box(Modifier.fillMaxWidth(clamped).fillMaxHeight().background(TvHboTheme.TextPrimary))
    }
}

internal enum class HboControlGlyphKind { BACK, PLAY, PAUSE, PREV, NEXT, LIST, SPEED, MENU, FULLSCREEN }

@Composable
internal fun HboControlGlyph(kind: HboControlGlyphKind, modifier: Modifier = Modifier, tint: Color = TvHboTheme.ButtonRestText) {
    Canvas(modifier.size(TvHboTheme.SpaceMd)) {
        val w = size.width
        val h = size.height
        val sw = size.minDimension * 0.11f
        fun fillTriangle(x0: Float, x1: Float, dir: Float) {
            val p = Path().apply {
                if (dir >= 0f) {
                    moveTo(x0, h * 0.18f); lineTo(x1, h * 0.5f); lineTo(x0, h * 0.82f)
                } else {
                    moveTo(x1, h * 0.18f); lineTo(x0, h * 0.5f); lineTo(x1, h * 0.82f)
                }
                close()
            }
            drawPath(p, tint)
        }
        when (kind) {
            HboControlGlyphKind.BACK -> {
                drawLine(tint, Offset(w * 0.2f, h * 0.5f), Offset(w * 0.82f, h * 0.5f), sw, StrokeCap.Round)
                drawLine(tint, Offset(w * 0.2f, h * 0.5f), Offset(w * 0.44f, h * 0.26f), sw, StrokeCap.Round)
                drawLine(tint, Offset(w * 0.2f, h * 0.5f), Offset(w * 0.44f, h * 0.74f), sw, StrokeCap.Round)
            }
            HboControlGlyphKind.PLAY -> fillTriangle(w * 0.24f, w * 0.78f, 1f)
            HboControlGlyphKind.PAUSE -> {
                drawRoundRect(tint, Offset(w * 0.24f, h * 0.2f), Size(w * 0.17f, h * 0.6f), CornerRadius(sw * 0.4f))
                drawRoundRect(tint, Offset(w * 0.59f, h * 0.2f), Size(w * 0.17f, h * 0.6f), CornerRadius(sw * 0.4f))
            }
            HboControlGlyphKind.PREV -> {
                drawRoundRect(tint, Offset(w * 0.16f, h * 0.22f), Size(w * 0.1f, h * 0.56f), CornerRadius(sw * 0.4f))
                fillTriangle(w * 0.34f, w * 0.74f, -1f)
            }
            HboControlGlyphKind.NEXT -> {
                fillTriangle(w * 0.26f, w * 0.66f, 1f)
                drawRoundRect(tint, Offset(w * 0.74f, h * 0.22f), Size(w * 0.1f, h * 0.56f), CornerRadius(sw * 0.4f))
            }
            HboControlGlyphKind.LIST -> {
                for (i in 0..2) {
                    val y = h * (0.25f + i * 0.25f)
                    drawCircle(tint, sw * 0.62f, Offset(w * 0.2f, y))
                    drawLine(tint, Offset(w * 0.36f, y), Offset(w * 0.84f, y), sw, StrokeCap.Round)
                }
            }
            HboControlGlyphKind.SPEED -> {
                drawArc(tint, 200f, 140f, false, Offset(w * 0.14f, h * 0.2f), Size(w * 0.72f, h * 0.72f), style = Stroke(sw, cap = StrokeCap.Round))
                drawLine(tint, Offset(w * 0.5f, h * 0.58f), Offset(w * 0.72f, h * 0.36f), sw, StrokeCap.Round)
                drawCircle(tint, sw * 0.8f, Offset(w * 0.5f, h * 0.58f))
            }
            HboControlGlyphKind.MENU -> {
                for (i in 0..2) {
                    val y = h * (0.28f + i * 0.22f)
                    drawLine(tint, Offset(w * 0.18f, y), Offset(w * 0.82f, y), sw, StrokeCap.Round)
                }
            }
            HboControlGlyphKind.FULLSCREEN -> {
                val a = w * 0.22f
                val b = w * 0.78f
                drawLine(tint, Offset(a, h * 0.18f), Offset(a, h * 0.42f), sw, StrokeCap.Round)
                drawLine(tint, Offset(a, h * 0.18f), Offset(w * 0.44f, h * 0.18f), sw, StrokeCap.Round)
                drawLine(tint, Offset(b, h * 0.18f), Offset(b, h * 0.42f), sw, StrokeCap.Round)
                drawLine(tint, Offset(b, h * 0.18f), Offset(w * 0.56f, h * 0.18f), sw, StrokeCap.Round)
                drawLine(tint, Offset(a, h * 0.82f), Offset(a, h * 0.58f), sw, StrokeCap.Round)
                drawLine(tint, Offset(a, h * 0.82f), Offset(w * 0.44f, h * 0.82f), sw, StrokeCap.Round)
                drawLine(tint, Offset(b, h * 0.82f), Offset(b, h * 0.58f), sw, StrokeCap.Round)
                drawLine(tint, Offset(b, h * 0.82f), Offset(w * 0.56f, h * 0.82f), sw, StrokeCap.Round)
            }
        }
    }
}

@Composable
internal fun HboPlayerActionButton(
    label: String,
    glyph: HboControlGlyphKind,
    modifier: Modifier = Modifier,
    showIcon: Boolean = true,
    action: () -> Unit,
) {
    HboFocusButton(
        label = label,
        modifier = modifier.height(TvHboTheme.SpaceXxl * 1.5f),
        style = HboButtonStyle.Secondary,
        compact = true,
        textStyle = TvHboTheme.ButtonCompact,
        leading = if (showIcon) ({ HboControlGlyph(glyph) }) else null,
        contentPadding = PaddingValues(horizontal = if (showIcon) TvHboTheme.SpaceSm else TvHboTheme.SpaceXs, vertical = TvHboTheme.SpaceXs),
        hideLabel = showIcon,
        action = action,
    )
}

@Composable
internal fun HboPlayGlyph(color: Color = TvHboTheme.FocusedText, modifier: Modifier = Modifier) {
    Canvas(modifier.size(TvHboTheme.SpaceLg)) {
        val path = Path().apply {
            moveTo(size.width * 0.18f, size.height * 0.1f)
            lineTo(size.width * 0.9f, size.height * 0.5f)
            lineTo(size.width * 0.18f, size.height * 0.9f)
            close()
        }
        drawPath(path, color)
    }
}

@Composable
internal fun HboBadge(label: String, modifier: Modifier = Modifier, accent: Boolean = false) {
    Box(
        modifier
            .border(
                TvHboTheme.BorderThin,
                if (accent) TvHboTheme.Accent else TvHboTheme.TextPrimary.copy(alpha = 0.72f),
                RoundedCornerShape(TvHboTheme.RadiusSm),
            )
            .padding(horizontal = TvHboTheme.SpaceXs, vertical = TvHboTheme.BadgePaddingVertical)
            .semantics(mergeDescendants = true) {}
    ) {
        Text(
            label,
            color = if (accent) TvHboTheme.Accent else TvHboTheme.TextPrimary,
            style = TvHboTheme.MetaSmall,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
        )
    }
}

@Composable
internal fun HboBrandTopRight(modifier: Modifier = Modifier) {
    Row(
        modifier = modifier
            .background(TvHboTheme.Background.copy(alpha = 0.35f), RoundedCornerShape(TvHboTheme.RadiusSm))
            .padding(horizontal = TvHboTheme.SpaceSm, vertical = TvHboTheme.SpaceXxs)
            .testTag("brand-top-right"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs),
    ) {
        Box(Modifier.size(28.dp).clip(RoundedCornerShape(TvHboTheme.RadiusSm)).background(TvHboTheme.TextPrimary.copy(alpha = 0.82f)).testTag("brand-logo-mark").semantics { contentDescription = "阿噗影视 Logo" }, contentAlignment = Alignment.Center) {
            Text("A", color = TvHboTheme.Background, style = TvHboTheme.Meta, fontWeight = FontWeight.SemiBold)
        }
        Text("阿噗影视", color = TvHboTheme.TextPrimary.copy(alpha = 0.58f), style = TvHboTheme.Meta)
    }
}
