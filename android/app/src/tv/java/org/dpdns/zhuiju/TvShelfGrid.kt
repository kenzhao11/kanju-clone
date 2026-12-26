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

@Composable internal fun HboShelfGrid(
    shows: List<TvShow>, status: String, openWithFocus: (TvShow, String) -> Unit,
    focusRequesterFor: (String) -> FocusRequester, focusRevealRegistry: FocusRevealRegistry,
    focusPrefix: String, loadMore: () -> Unit, columns: Int = 4,
    focusFirstPending: Boolean = false, onFirstFocused: () -> Unit = {},
    focusIndex: Int? = null, onFocusIndexFocused: () -> Unit = {},
    enterFromY: Float = 0f, enterSeq: Int = 0, onEnterHandled: () -> Unit = {},
    onResultFocused: (Int, Int) -> Unit = { _, _ -> },
    onLeftFromFirstColumn: (() -> Unit)? = null,
    hasMore: Boolean = true,
) {
    val gridKeys = shows.map { "$focusPrefix-${it.id}" }
    val gridState = rememberLazyGridState()
    LaunchedEffect(shows, focusFirstPending, focusIndex) {
        if (focusFirstPending && shows.isNotEmpty()) {
            gridState.scrollToItem(0)
            if (focusRequesterFor(gridKeys.first()).requestFocusWithRetry(40)) onFirstFocused()
        } else if (focusIndex != null && focusIndex in shows.indices) {
            gridState.scrollToItem(focusIndex)
            if (focusRequesterFor(gridKeys[focusIndex]).requestFocusWithRetry(40)) onFocusIndexFocused()
        }
    }
    RegisterFocusReveal(focusRevealRegistry, gridKeys) { key ->
        val index = gridKeys.indexOf(key)
        if (index >= 0) gridState.scrollToItem(index)
    }
    var gridTop by remember { mutableFloatStateOf(0f) }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val horizontalPadding = TvHboTheme.SpaceXs
        val gap = TvHboTheme.SpaceSm
        val cellWidth = (maxWidth - horizontalPadding * 2 - TvHboTheme.FocusClipPadding - gap * (columns - 1)) / columns.toFloat()
        LaunchedEffect(enterSeq) {
            if (enterSeq <= 0) return@LaunchedEffect
            if (shows.isNotEmpty()) {
                // 从屏幕键盘任意一行按右进入结果：统一落到第 1 张（index 0）。
                // 旧实现按 enterFromY 找纵向最近项，会落到第一行最右一张并被裁切。
                val target = 0
                gridState.scrollToItem(target)
                if (focusRequesterFor(gridKeys[target]).requestFocusWithRetry(40)) onResultFocused(target, target % columns)
            }
            onEnterHandled()
        }
        Column(Modifier.fillMaxSize()) {
            if (status.isNotBlank()) Text(status, color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall, modifier = Modifier.padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceXs))
            LazyVerticalGrid(state = gridState, columns = GridCells.Fixed(columns),
                contentPadding = PaddingValues(
                    start = horizontalPadding,
                    end = horizontalPadding + TvHboTheme.FocusClipPadding,
                    top = TvHboTheme.SpaceSm,
                    bottom = TvHboTheme.SpaceSm,
                ),
                horizontalArrangement = Arrangement.spacedBy(gap), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd),
                modifier = Modifier.fillMaxSize().testTag("shelf-grid-$focusPrefix").onGloballyPositioned { gridTop = it.positionInRoot().y }) {
                itemsIndexed(shows) { index, show ->
                    val key = "$focusPrefix-${show.id}"
                    val cardModifier = if (onLeftFromFirstColumn != null && index % columns == 0) Modifier.onPreviewKeyEvent { e ->
                        if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                            onLeftFromFirstColumn(); true
                        } else false
                    } else Modifier
                    HboPosterCard(show, cellWidth, "poster-$key", onFocus = { onResultFocused(index, index % columns) },
                        onClick = { openWithFocus(show, key) }, focusRequester = focusRequesterFor(key), meta = show.remarks.ifBlank { show.year }, modifier = cardModifier)
                }
                if (shows.isNotEmpty() && hasMore) item(key = "hbo-shelf-load-more", span = { GridItemSpan(maxLineSpan) }) {
                    HboFocusButton("加载更多", Modifier.fillMaxWidth().onFocusChanged { if (it.isFocused) onResultFocused(-1, -1) }, HboButtonStyle.Secondary, compact = true) { loadMore() }
                }
                if (shows.isEmpty() && status.isBlank()) item { Text("暂无内容", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall) }
            }
        }
    }
}
