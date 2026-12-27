package org.dpdns.zhuiju

import android.content.Context
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.CircularProgressIndicator
import androidx.compose.material.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView

internal val SPEED_OPTIONS = listOf(1.0f, 1.25f, 1.5f, 2.0f, 2.5f, 3.0f)

internal fun formatTime(positionMs: Long): String {
    if (positionMs <= 0L) return "00:00"
    val total = positionMs / 1000L
    val hours = total / 3600L
    val minutes = (total % 3600L) / 60L
    val seconds = total % 60L
    return if (hours > 0) "%d:%02d:%02d".format(hours, minutes, seconds) else "%02d:%02d".format(minutes, seconds)
}

internal fun formatSpeed(speed: Float): String {
    val tenths = (speed * 10f).toInt()
    val value = if (kotlin.math.abs(speed * 10f - tenths) < 0.001f) "${tenths / 10}.${tenths % 10}"
        else speed.toString().trimEnd('0').trimEnd('.')
    return "$value×"
}

/** 播放页不可变 UI 快照；播放器实例与任务在 PlaybackCoordinator 私有持有。 */
internal data class PlayerUiState(
    val playback: PlaybackUiState = PlaybackUiState(),
    val controlsVisible: Boolean = true,
    val fullScreen: Boolean = true,
    val progressFocused: Boolean = false,
    val speed: Float = 1.0f,
    val compactUi: Boolean = false,
    val title: String = "",
)

internal sealed interface PlayerAction {
    data object Exit : PlayerAction
    data object TogglePlayPause : PlayerAction
    data object PreviousEpisode : PlayerAction
    data object NextEpisode : PlayerAction
    data object OpenLines : PlayerAction
    data object CycleSpeed : PlayerAction
    data object OpenMenu : PlayerAction
    data object ToggleFullscreen : PlayerAction
    data class SeekToFraction(val fraction: Float) : PlayerAction
    data object SeekBackGesture : PlayerAction
    data object SeekForwardGesture : PlayerAction
    data class ControlsVisible(val visible: Boolean) : PlayerAction
    data class ProgressFocusChanged(val focused: Boolean) : PlayerAction
    data object Retry : PlayerAction
}

@Composable
internal fun PlayerPage(
    ui: PlayerUiState,
    onAction: (PlayerAction) -> Unit,
    playerScreenFocus: FocusRequester,
    playPauseFocus: FocusRequester,
    linePickerFocus: FocusRequester,
    playbackMenuFocus: FocusRequester,
    retryFocus: FocusRequester,
    playerViewFactory: (Context) -> View?,
    controlFocusRequester: (String) -> FocusRequester = { playPauseFocus },
    onControlFocused: (String) -> Unit = {},
) {
    val state = ui.playback
    var dragTotal by remember { mutableFloatStateOf(0f) }
    fun controlModifier(key: String, base: Modifier = Modifier): Modifier =
        base.focusRequester(controlFocusRequester(key)).onFocusChanged { if (it.isFocused) onControlFocused(key) }
    Box(Modifier.fillMaxSize().background(Color.Black).testTag("player-screen").focusRequester(playerScreenFocus).focusable().pointerInput(state.hasPlayer, state.playerGeneration, ui.controlsVisible) {
        // 控制层可见时由进度条自己处理指针拖动，避免父层抢走手势造成双重跳转。
        if (!ui.controlsVisible) detectHorizontalDragGestures(
            onDragStart = { dragTotal = 0f },
            onHorizontalDrag = { change, amount -> change.consume(); dragTotal += amount },
            onDragEnd = {
                if (dragTotal > 60f) onAction(PlayerAction.SeekForwardGesture)
                else if (dragTotal < -60f) onAction(PlayerAction.SeekBackGesture)
                dragTotal = 0f
            })
    }) {
        Box(Modifier.fillMaxSize().testTag("player-controls-toggle").clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) { onAction(PlayerAction.ControlsVisible(!ui.controlsVisible)) }) {
            if (state.hasPlayer) key(state.playerGeneration) {
                AndroidView(factory = { p -> playerViewFactory(p) ?: View(p) }, modifier = Modifier.fillMaxSize())
            }
            else if (state.error.isBlank()) CircularProgressIndicator(color = TvHboTheme.Accent, modifier = Modifier.align(Alignment.Center))
            if (state.error.isNotBlank()) Column(
                Modifier.align(Alignment.Center).widthIn(max = TvHboTheme.ErrorMaxWidth)
                    .shadow(28.dp, RoundedCornerShape(TvHboTheme.RadiusLg))
                    .background(TvHboTheme.ErrorBackground, RoundedCornerShape(TvHboTheme.RadiusLg))
                    .border(TvHboTheme.BorderThin, TvHboTheme.GlassBorder, RoundedCornerShape(TvHboTheme.RadiusLg))
                    .padding(TvHboTheme.SpaceLg).testTag("playback-error"),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd)
            ) {
                Text(state.error, color = TvHboTheme.TextPrimary, style = TvHboTheme.Body, modifier = Modifier.testTag("playback-error-text"))
                if (!state.hasPlayer) HboFocusButton("重试本集", Modifier.focusRequester(retryFocus), HboButtonStyle.Primary) {
                    onAction(PlayerAction.Retry)
                }
            }
            if (state.hasPlayer && state.error.isBlank() && state.firstFrameRendered) Text("播放中", color = TvHboTheme.TextPrimary, style = TvHboTheme.Caption,
                modifier = Modifier.align(Alignment.TopEnd).padding(TvHboTheme.SpaceMd).background(TvHboTheme.SurfaceGlass, RoundedCornerShape(TvHboTheme.RadiusPill)).padding(horizontal = TvHboTheme.SpaceSm, vertical = TvHboTheme.SpaceXxs))
            else if (state.hasPlayer && state.error.isBlank() && !state.firstFrameRendered) Text("正在加载画面…", color = TvHboTheme.TextSecondary, style = TvHboTheme.Caption,
                modifier = Modifier.align(Alignment.TopEnd).padding(TvHboTheme.SpaceMd).background(TvHboTheme.SurfaceGlass, RoundedCornerShape(TvHboTheme.RadiusPill)).padding(horizontal = TvHboTheme.SpaceSm, vertical = TvHboTheme.SpaceXxs))
            if (state.notice.isNotBlank()) Text(state.notice, color = TvHboTheme.TextPrimary, style = TvHboTheme.MetaSmall,
                modifier = Modifier.align(Alignment.TopCenter).padding(top = TvHboTheme.SpaceMd)
                    .background(TvHboTheme.SurfaceGlass, RoundedCornerShape(TvHboTheme.RadiusPill))
                    .border(TvHboTheme.BorderThin, TvHboTheme.GlassBorder, RoundedCornerShape(TvHboTheme.RadiusPill))
                    .padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceXs).testTag("playback-notice"))
        }
        if (ui.controlsVisible) Box(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                .background(Brush.verticalGradient(listOf(Color.Transparent, TvHboTheme.Background.copy(alpha = .72f), TvHboTheme.Background.copy(alpha = .97f))))
                .padding(start = TvHboTheme.SpaceXxl, end = TvHboTheme.SpaceXxl, top = TvHboTheme.SpaceXxl * 2, bottom = TvHboTheme.SpaceLg)
                .testTag("player-controls")
        ) {
            Column {
                HboSeekBar(
                    progress = if (state.durationMs > 0L) (state.positionMs.toFloat() / state.durationMs).coerceIn(0f, 1f) else 0f,
                    focused = ui.progressFocused,
                    onValueChange = { f -> onAction(PlayerAction.SeekToFraction(f)) },
                    modifier = controlModifier("progress", Modifier.fillMaxWidth().testTag("player-progress")).onFocusChanged { onAction(PlayerAction.ProgressFocusChanged(it.isFocused)) }.focusable(),
                )
                Spacer(Modifier.height(TvHboTheme.SpaceSm))
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = TvHboTheme.SpaceMd)) {
                        Text(ui.title.ifBlank { "播放" }, color = TvHboTheme.TextPrimary, style = TvHboTheme.PlayerTitle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag("player-title"))
                        Text("${state.episodeLabel} · ${state.line.ifBlank { "默认" }}", color = TvHboTheme.TextSecondary, style = TvHboTheme.PlayerMeta, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag("player-episode"))
                    }
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), verticalAlignment = Alignment.CenterVertically) {
                        HboPlayerActionButton("返回详情", HboControlGlyphKind.BACK, controlModifier("back-detail"), showIcon = !ui.compactUi) { onAction(PlayerAction.Exit) }
                        HboPlayerActionButton(if (state.isPlaying) "暂停" else "播放", if (state.isPlaying) HboControlGlyphKind.PAUSE else HboControlGlyphKind.PLAY, controlModifier("play-pause"), showIcon = !ui.compactUi) {
                            onAction(PlayerAction.TogglePlayPause)
                        }
                        HboPlayerActionButton("上一集", HboControlGlyphKind.PREV, controlModifier("prev-ep"), showIcon = !ui.compactUi) { onAction(PlayerAction.PreviousEpisode) }
                        HboPlayerActionButton("下一集", HboControlGlyphKind.NEXT, controlModifier("next-ep"), showIcon = !ui.compactUi) { onAction(PlayerAction.NextEpisode) }
                        HboPlayerActionButton("线路", HboControlGlyphKind.LIST, controlModifier("lines", Modifier.testTag("line-picker")), showIcon = !ui.compactUi) { onAction(PlayerAction.OpenLines) }
                        HboPlayerActionButton("倍速 ${formatSpeed(ui.speed)}", HboControlGlyphKind.SPEED, controlModifier("speed"), showIcon = !ui.compactUi) { onAction(PlayerAction.CycleSpeed) }
                        HboPlayerActionButton("播放菜单", HboControlGlyphKind.MENU, controlModifier("menu", Modifier.testTag("playback-menu-button")), showIcon = !ui.compactUi) { onAction(PlayerAction.OpenMenu) }
                        HboPlayerActionButton(if (ui.fullScreen) "退出全屏" else "全屏", HboControlGlyphKind.FULLSCREEN, controlModifier("fullscreen", Modifier.testTag("player-fullscreen-toggle")), showIcon = !ui.compactUi) { onAction(PlayerAction.ToggleFullscreen) }
                    }
                }
                Text("${formatTime(state.positionMs)} / ${formatTime(state.durationMs)}", color = TvHboTheme.TextSecondary, style = TvHboTheme.Caption, modifier = Modifier.padding(top = TvHboTheme.SpaceXxs).testTag("player-clock"))
            }
        }
    }
}
