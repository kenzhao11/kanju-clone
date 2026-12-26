@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
package org.dpdns.zhuiju

import android.annotation.SuppressLint
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.AlertDialog
import androidx.compose.material.Button
import androidx.compose.material.ButtonDefaults
import androidx.compose.material.CircularProgressIndicator
import androidx.compose.material.OutlinedTextField
import androidx.compose.material.Text
import androidx.compose.material.TextButton
import androidx.compose.material.Slider
import androidx.compose.material.SliderDefaults
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import coil.compose.AsyncImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * 行卡片获得焦点时，除原有逻辑外，显式把整行（含下方片名/集数）滚进父级竖向视口。
 * 真机遥控器 DPAD 只保证焦点项本身可见，嵌套 LazyRow 时父 Column 不会上滚，
 * 导致整行被屏幕底边裁切；这里按实测矩形直接滚动，避免 bringIntoView 在 LazyRow 上不生效。
 */
@Composable internal fun HomeScreen(
    shows: List<TvShow>, selected: TvShow?, featuredShows: List<TvShow>, featuredIndex: Int,
    continueShows: List<TvShow>, continueProgress: Map<String, Float>, recentShows: List<TvShow>, shelves: Map<Int, List<TvShow>>, status: String,
    openWithFocus: (TvShow, String) -> Unit, focusRequesterFor: (String) -> FocusRequester,
    watchFocus: FocusRequester, libraryFocus: FocusRequester, navHomeFocus: FocusRequester, focusRevealRegistry: FocusRevealRegistry,
    openLibrary: () -> Unit, switchFeatured: (Int) -> Unit,
    onCarouselPause: (Boolean) -> Unit, compact: Boolean = false, openNetflix: () -> Unit = {},
    onCarouselAreaFocusChanged: (Boolean) -> Unit = {}, onCarouselKeyPress: () -> Unit = {},
    choose: (TvShow) -> Unit,
) {
    val context = LocalContext.current
    val homeScrollState = rememberScrollState()
    RegisterFocusReveal(focusRevealRegistry, listOf("home-hero-watch")) { homeScrollState.scrollTo(0) }
    var watchFocused by remember { mutableStateOf(false) }
    var libraryFocused by remember { mutableStateOf(false) }
    var heroFocused by remember { mutableStateOf(false) }
    var netflixFocused by remember { mutableStateOf(false) }
    val carouselAreaFocused = watchFocused || libraryFocused || heroFocused || netflixFocused
    LaunchedEffect(carouselAreaFocused) { onCarouselAreaFocusChanged(carouselAreaFocused) }
    val darken by animateFloatAsState(if (homeScrollState.value > 16) 0.5f else 0f, animationSpec = tween(TvHboTheme.FocusAnimationMs), label = "homeDarken")
    // 首页卡片按左：焦点应回到当前页侧栏入口（首页），而非交给焦点系统按位置落到「电视剧」。
    val navLeftModifier = Modifier.onPreviewKeyEvent { e ->
        if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
            try { navHomeFocus.requestFocus() } catch (_: Exception) { }
            true
        } else false
    }
    LaunchedEffect(watchFocused, libraryFocused) { onCarouselPause(watchFocused || libraryFocused) }
    LaunchedEffect(heroFocused, watchFocused) { if (heroFocused || watchFocused) homeScrollState.scrollTo(0) }
    var displayedHeroId by remember { mutableStateOf(selected?.id) }
    SideEffect { displayedHeroId = selected?.id }
    val openDisplayedHero = {
        val id = displayedHeroId
        val show = featuredShows.firstOrNull { it.id == id } ?: selected
        show?.let { openWithFocus(it, "home-hero-watch") }
        Unit
    }
    var homeViewport by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
    Box(Modifier.fillMaxSize().background(TvHboTheme.Background).onGloballyPositioned { homeViewport = it.fullBoundsInRoot() }
        .onPreviewKeyEvent { e ->
            if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && carouselAreaFocused) onCarouselKeyPress()
            false
        }) {
        Crossfade(targetState = selected, animationSpec = tween(durationMillis = TvHboTheme.HomeHeroFadeMs), label = "heroFade") { hero ->
            val wide = hero?.backdrop.orEmpty()
            val poster = hero?.poster?.ifBlank { hero.raw.optString("vod_pic") }.orEmpty()
            val url = wide.ifBlank { poster }
            if (url.isNotBlank()) AsyncImage(model = tvPosterRequest(context, url), contentDescription = null, contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().graphicsLayer {
                    scaleX = 1.06f
                    scaleY = 1.06f
                    translationY = -homeScrollState.value * 0.22f
                }.blur(if (wide.isBlank()) 22.dp else 0.dp))
        }
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(
            TvHboTheme.Background.copy(alpha = .96f), TvHboTheme.Background.copy(alpha = .72f),
            TvHboTheme.Background.copy(alpha = .2f), Color.Transparent,
        ))))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(
            TvHboTheme.Background.copy(alpha = .42f), Color.Transparent, TvHboTheme.Background.copy(alpha = .58f), TvHboTheme.Background.copy(alpha = .98f),
        ))))
        Box(Modifier.fillMaxSize().background(TvHboTheme.Background.copy(alpha = darken)))
        selected?.let { hero ->
            val wide = hero.backdrop
            val poster = hero.poster.ifBlank { hero.raw.optString("vod_pic") }
            if (wide.isBlank() && poster.isNotBlank()) AsyncImage(model = tvPosterRequest(context, poster), contentDescription = null, contentScale = ContentScale.Fit,
                modifier = Modifier.align(Alignment.CenterEnd).padding(end = TvHboTheme.SpaceXxl).width(176.dp).height(254.dp).clip(RoundedCornerShape(TvHboTheme.RadiusLg)).border(TvHboTheme.BorderThin, TvHboTheme.Outline, RoundedCornerShape(TvHboTheme.RadiusLg)))
        }
        val homeHorizontalPad = if (compact) TvHboTheme.CompactScreenPadding else TvHboTheme.SpaceHeroLeft
        val homeTopPad = if (compact) TvHboTheme.SpaceSm else TvHboTheme.SpaceHeroTop
        Column(Modifier.fillMaxSize().verticalScroll(homeScrollState)
            .padding(start = homeHorizontalPad, end = homeHorizontalPad, top = homeTopPad, bottom = TvHboTheme.SpaceXxl * 2)) {
            Column(Modifier.testTag("home-hero").onFocusChanged { heroFocused = it.isFocused }.clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) {
                openDisplayedHero()
            }.onPreviewKeyEvent { e ->
                if (e.nativeKeyEvent.action != KeyEvent.ACTION_DOWN) false
                else when (e.nativeKeyEvent.keyCode) {
                    KeyEvent.KEYCODE_DPAD_LEFT -> { switchFeatured(-1); true }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> { switchFeatured(1); true }
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> { openDisplayedHero(); true }
                    else -> false
                }
            }.padding(TvHboTheme.SpaceXxs)) {
                Text("为你精选", color = TvHboTheme.Accent, style = TvHboTheme.Meta, fontWeight = FontWeight.Bold, modifier = Modifier.testTag("home-hero-label"))
                val heroTitle = selected?.title ?: "欢迎来到阿噗影视"
                val titleStyle = if (compact) TvHboTheme.CompactHeroTitle else when {
                    heroTitle.length > 12 -> TvHboTheme.HeroTitleXLong
                    heroTitle.length > 7 -> TvHboTheme.HeroTitleLong
                    else -> TvHboTheme.HeroTitle
                }
                Text(heroTitle, color = TvHboTheme.TextPrimary, style = titleStyle, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 820.dp).padding(top = TvHboTheme.SpaceXxs).testTag("home-hero-title"))
                Row(Modifier.padding(top = TvHboTheme.SpaceSm), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                    if (selected?.remarks?.isNotBlank() == true) HboBadge(selected!!.remarks, Modifier.testTag("home-hero-badge"))
                    Text(selected?.let { listOf(it.year, it.category).filter(String::isNotBlank).joinToString(" · ") } ?: "精选影视 · 大屏畅看", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall)
                }
                Text(selected?.synopsis.orEmpty(), color = TvHboTheme.TextSecondary, style = TvHboTheme.Synopsis, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 760.dp).padding(top = TvHboTheme.SpaceLg).testTag("home-hero-synopsis"))
            }
            Row(Modifier.padding(top = TvHboTheme.SpaceLg), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceLg), verticalAlignment = Alignment.CenterVertically) {
                HboFocusButton("立即观看", Modifier.focusRequester(watchFocus).onFocusChanged { watchFocused = it.isFocused }.onPreviewKeyEvent { e ->
                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                        try { navHomeFocus.requestFocus() } catch (_: Exception) { }
                        true
                    } else false
                }, HboButtonStyle.Primary, leading = { HboPlayGlyph() }) { openDisplayedHero() }
                HboFocusButton("热门片库", Modifier.focusRequester(libraryFocus).onFocusChanged { libraryFocused = it.isFocused }.onPreviewKeyEvent { e ->
                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                        try { navHomeFocus.requestFocus() } catch (_: Exception) { }
                        true
                    } else false
                }, HboButtonStyle.Secondary) { openLibrary() }
                HboFocusButton("Netflix 周榜", Modifier.testTag("home-netflix-top10").onFocusChanged { netflixFocused = it.isFocused }.onPreviewKeyEvent { e ->
                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                        try { libraryFocus.requestFocus() } catch (_: Exception) { }
                        true
                    } else false
                }, HboButtonStyle.Secondary) { openNetflix() }
            }
            if (featuredShows.size > 1) Row(Modifier.padding(top = TvHboTheme.SpaceLg).testTag("hero-dots"), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), verticalAlignment = Alignment.CenterVertically) {
                featuredShows.indices.forEach { i ->
                    Box(Modifier.width(if (i == featuredIndex) TvHboTheme.DotActiveWidth else TvHboTheme.DotInactiveWidth).height(TvHboTheme.DotHeight)
                        .clip(RoundedCornerShape(TvHboTheme.RadiusPill))
                        .background(if (i == featuredIndex) TvHboTheme.TextPrimary else TvHboTheme.TextTertiary.copy(alpha = .6f))
                        .testTag("hero-dot-$i"))
                }
            }
            if (continueShows.isNotEmpty()) {
                val continueKeys = continueShows.map { "home-continue-${it.id}" }
                val continueListState = rememberLazyListState()
                val continueBring = remember { BringIntoViewRequester() }
                var continueRowBounds by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
                val continueOnFocus = rememberRowFocus(choose, { continueRowBounds }, { homeViewport }, homeScrollState)
                RegisterFocusReveal(focusRevealRegistry, continueKeys) { key ->
                    val index = continueKeys.indexOf(key)
                    if (index >= 0) { continueListState.scrollToItem(index); continueBring.bringIntoView() }
                }
                Text("继续观看", color = TvHboTheme.TextPrimary, style = if (compact) TvHboTheme.CompactSectionTitle else TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceXl))
                LazyRow(state = continueListState, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
                    modifier = Modifier.padding(top = TvHboTheme.SpaceXs).height(if (compact) TvHboTheme.CompactContinueRowHeight else TvHboTheme.ContinueRowHeight).testTag("home-continue-row").onGloballyPositioned { continueRowBounds = it.fullBoundsInRoot() }.bringIntoViewRequester(continueBring)) {
                    items(continueShows) { item ->
                        val key = "home-continue-${item.id}"
                        HboContinueCard(item, continueProgress[item.id] ?: 0f, if (compact) TvHboTheme.CompactContinueCardWidth else TvHboTheme.ContinueCardWidth, "poster-$key",
                            onFocus = continueOnFocus, onClick = { openWithFocus(item, key) }, focusRequester = focusRequesterFor(key), modifier = navLeftModifier)
                    }
                }
            }
            val recentVisible = recentShows.take(20)
            val recentKeys = recentVisible.map { "home-recent-${it.id}" }
            val recentListState = rememberLazyListState()
            val recentBring = remember { BringIntoViewRequester() }
            var recentRowBounds by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
            val recentOnFocus = rememberRowFocus(choose, { recentRowBounds }, { homeViewport }, homeScrollState)
            RegisterFocusReveal(focusRevealRegistry, recentKeys) { key ->
                val index = recentKeys.indexOf(key)
                if (index >= 0) { recentListState.scrollToItem(index); recentBring.bringIntoView() }
            }
            Text(if (status.isNotBlank()) status else "热门影视", color = TvHboTheme.TextPrimary, style = if (compact) TvHboTheme.CompactSectionTitle else TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceMd))
            LazyRow(state = recentListState, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
                modifier = Modifier.padding(top = TvHboTheme.SpaceSm).height(if (compact) TvHboTheme.CompactRecentRowHeight else TvHboTheme.RecentRowHeight).onGloballyPositioned { recentRowBounds = it.fullBoundsInRoot() }.bringIntoViewRequester(recentBring)) {
                items(recentVisible) { item ->
                    val key = "home-recent-${item.id}"
                    HboPosterCard(item, if (compact) TvHboTheme.CompactPosterWidth else TvHboTheme.RecentPosterWidth, "poster-$key", onFocus = recentOnFocus, onClick = { openWithFocus(item, key) },
                        focusRequester = focusRequesterFor(key), meta = item.remarks.ifBlank { item.year }, modifier = navLeftModifier)
                }
            }
            listOf(1 to "电视剧", 2 to "电影", 3 to "动漫", 4 to "综艺").forEach { (type, title) ->
                val group = shelves[type].orEmpty()
                if (group.isNotEmpty()) key(type) {
                    HomeShelfRow(type, title, group, focusRevealRegistry, focusRequesterFor, openWithFocus, choose, compact, navLeftModifier, homeScrollState, { homeViewport })
                }
            }
        }
    }
}

@Composable private fun HomeShelfRow(
    type: Int, title: String, group: List<TvShow>, focusRevealRegistry: FocusRevealRegistry,
    focusRequesterFor: (String) -> FocusRequester, openWithFocus: (TvShow, String) -> Unit, choose: (TvShow) -> Unit, compact: Boolean = false,
    cardModifier: Modifier = Modifier,
    homeScrollState: androidx.compose.foundation.ScrollState? = null,
    viewport: () -> androidx.compose.ui.geometry.Rect = { androidx.compose.ui.geometry.Rect.Zero },
) {
    val visible = group.take(12)
    val rowKeys = visible.map { "home-shelf-$type-${it.id}" }
    val listState = rememberLazyListState()
    val bring = remember { BringIntoViewRequester() }
    var rowBounds by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
    val shelfOnFocus = if (homeScrollState != null) rememberRowFocus(choose, { rowBounds }, viewport, homeScrollState) else choose
    RegisterFocusReveal(focusRevealRegistry, rowKeys) { key ->
        val index = rowKeys.indexOf(key)
        if (index >= 0) { listState.scrollToItem(index); bring.bringIntoView() }
    }
    Text(title, color = TvHboTheme.TextPrimary, style = if (compact) TvHboTheme.CompactSectionTitle else TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceMd))
    LazyRow(state = listState, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
        modifier = Modifier.padding(top = TvHboTheme.SpaceSm).height(if (compact) TvHboTheme.CompactShelfRowHeight else TvHboTheme.ShelfRowHeight).onGloballyPositioned { rowBounds = it.fullBoundsInRoot() }.bringIntoViewRequester(bring)) {
        items(visible) { item ->
            val key = "home-shelf-$type-${item.id}"
            HboPosterCard(item, if (compact) TvHboTheme.CompactPosterWidth else TvHboTheme.ShelfPosterWidth, "poster-$key", onFocus = shelfOnFocus, onClick = { openWithFocus(item, key) },
                focusRequester = focusRequesterFor(key), meta = item.remarks.ifBlank { item.year }, modifier = cardModifier)
        }
    }
}

