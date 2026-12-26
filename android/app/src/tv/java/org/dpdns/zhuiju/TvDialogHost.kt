package org.dpdns.zhuiju

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.Text
import androidx.compose.material.TextField
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation

/** 弹窗层不可变快照；不持有播放器或任何可变 UI 状态。 */
internal data class DialogHostState(
    val synopsisOpen: Boolean = false,
    val synopsis: String = "",
    val playbackMenuOpen: Boolean = false,
    val softwareDecoding: Boolean = false,
    val lineDialogOpen: Boolean = false,
    val lineDialogLoading: Boolean = false,
    val lineDialogLines: List<TvLine> = emptyList(),
    val currentLine: String = "",
    val currentLineKey: String = "",
    val selectedLine: String = "",
    val settingsOpen: Boolean = false,
    val settingsError: String = "",
    val addressField: String = "",
    val keyField: String = "",
    val usingBuiltInKey: Boolean = false,
)

internal sealed interface DialogHostAction {
    data object DismissSynopsis : DialogHostAction
    data object DismissPlaybackMenu : DialogHostAction
    data object OpenEpisodePicker : DialogHostAction
    data object OpenLinePickerFromMenu : DialogHostAction
    data class ToggleDecode(val software: Boolean) : DialogHostAction
    data object DismissLineDialog : DialogHostAction
    data class ChooseLine(val lineName: String) : DialogHostAction
    data object DismissSettings : DialogHostAction
    data object CancelSettings : DialogHostAction
    data class UpdateAddress(val value: String) : DialogHostAction
    data class UpdateKey(val value: String) : DialogHostAction
    data object SaveSettings : DialogHostAction
}

@Composable
internal fun DialogHost(
    state: DialogHostState,
    onAction: (DialogHostAction) -> Unit,
    playbackMenuFocusForDialog: FocusRequester,
    lineRequesterFor: (String) -> FocusRequester,
) {
    if (state.synopsisOpen) HboGlassDialog(onDismiss = { onAction(DialogHostAction.DismissSynopsis) }, title = "简介全文") {
        Column(Modifier.fillMaxWidth()) {
            Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                Text(state.synopsis, color = TvHboTheme.TextPrimary, style = TvHboTheme.Body)
            }
            Row(Modifier.fillMaxWidth().padding(top = TvHboTheme.SpaceMd), horizontalArrangement = Arrangement.End) {
                HboFocusButton("关闭", Modifier.testTag("synopsis-close"), HboButtonStyle.Secondary) { onAction(DialogHostAction.DismissSynopsis) }
            }
        }
    }

    if (state.playbackMenuOpen) HboGlassDialog(onDismiss = { onAction(DialogHostAction.DismissPlaybackMenu) }, title = "播放菜单") {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
            HboFocusButton("选集", Modifier.fillMaxWidth().focusRequester(playbackMenuFocusForDialog).testTag("playback-menu-first"), HboButtonStyle.DialogOption) {
                onAction(DialogHostAction.OpenEpisodePicker)
            }
            HboFocusButton("切换线路", Modifier.fillMaxWidth(), HboButtonStyle.DialogOption) {
                onAction(DialogHostAction.OpenLinePickerFromMenu)
            }
            HboFocusButton("解码：${if (state.softwareDecoding) "软解" else "硬解"}", Modifier.fillMaxWidth(), HboButtonStyle.DialogOption) {
                onAction(DialogHostAction.ToggleDecode(!state.softwareDecoding))
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                HboFocusButton("关闭", Modifier, HboButtonStyle.Secondary) { onAction(DialogHostAction.DismissPlaybackMenu) }
            }
        }
    }

    if (state.lineDialogOpen) HboGlassDialog(onDismiss = { onAction(DialogHostAction.DismissLineDialog) }, title = "选择线路") {
        Column(Modifier.fillMaxWidth()) {
            if (state.lineDialogLoading) Text("正在获取线路…", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall, modifier = Modifier.padding(bottom = TvHboTheme.SpaceXs).testTag("line-loading"))
            if (state.lineDialogLines.isEmpty() && !state.lineDialogLoading) Text("暂无可选线路", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall)
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = TvHboTheme.LineListMaxHeight).testTag("line-options"), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                items(state.lineDialogLines) { line ->
                    val option = line.name
                    val isCurrent = when {
                        state.currentLine.isNotBlank() -> option == state.currentLine ||
                            (state.currentLineKey.isNotBlank() && line.lineKey == state.currentLineKey && option == state.currentLine)
                        state.selectedLine.isNotBlank() -> if (state.selectedLine == "默认") line.originDefault || option == "默认" else option == state.selectedLine
                        else -> false
                    }
                    HboFocusButton(
                        label = if (isCurrent) "✓  $option（当前）" else option,
                        modifier = Modifier.fillMaxWidth().focusRequester(lineRequesterFor(option)).testTag("line-option-$option"),
                        style = HboButtonStyle.DialogOption,
                        selected = isCurrent,
                        textStyle = TvHboTheme.LineOption,
                        contentPadding = PaddingValues(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceXs),
                    ) { onAction(DialogHostAction.ChooseLine(option)) }
                }
            }
        }
    }

    if (state.settingsOpen) HboGlassDialog(onDismiss = { onAction(DialogHostAction.DismissSettings) }, title = "接口设置") {
        val density = LocalDensity.current
        val imeVisible = WindowInsets.ime.getBottom(density) > 0
        val focusManager = LocalFocusManager.current
        val keyboardController = LocalSoftwareKeyboardController.current
        val addressFieldFocus = androidx.compose.runtime.remember { FocusRequester() }
        val keyFieldFocus = androidx.compose.runtime.remember { FocusRequester() }
        fun inputKeys(tag: String, requester: FocusRequester, up: () -> Unit, down: () -> Unit): androidx.compose.ui.Modifier =
            androidx.compose.ui.Modifier.focusRequester(requester).onPreviewKeyEvent { e ->
                if (e.nativeKeyEvent.action != android.view.KeyEvent.ACTION_DOWN) false
                else when (tvTextFieldKeyAction(e.nativeKeyEvent.keyCode, imeVisible)) {
                    TvTextFieldKeyAction.MOVE_UP -> { up(); true }
                    TvTextFieldKeyAction.MOVE_DOWN -> { down(); true }
                    TvTextFieldKeyAction.SHOW_KEYBOARD -> { keyboardController?.show(); true }
                    TvTextFieldKeyAction.HIDE_KEYBOARD -> { keyboardController?.hide(); true }
                    TvTextFieldKeyAction.NONE -> false
                }
            }.testTag(tag)
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
            TextField(state.addressField, { onAction(DialogHostAction.UpdateAddress(it)) }, label = { Text("苹果CMS 接口地址") }, singleLine = true,
                modifier = inputKeys("settings-address-input", addressFieldFocus,
                    up = { focusManager.moveFocus(FocusDirection.Up) },
                    down = { keyFieldFocus.requestFocus() }))
            TextField(state.keyField, { onAction(DialogHostAction.UpdateKey(it)) }, label = { Text("密钥") }, singleLine = true,
                modifier = inputKeys("settings-key-input", keyFieldFocus,
                    up = { addressFieldFocus.requestFocus() },
                    down = { focusManager.moveFocus(FocusDirection.Down) }),
                placeholder = { Text(BUILT_IN_KEY_LABEL) },
                visualTransformation = if (state.keyField == BUILT_IN_KEY_LABEL && state.usingBuiltInKey) VisualTransformation.None else PasswordVisualTransformation())
            Text("默认地址：${TvMaccmsParser.DEFAULT_ADDRESS}", color = TvHboTheme.TextTertiary, style = TvHboTheme.Caption)
            if (state.settingsError.isNotBlank()) Text("保存失败：${state.settingsError}", color = TvHboTheme.Accent, style = TvHboTheme.Caption)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                HboFocusButton("取消", Modifier, HboButtonStyle.Secondary) { onAction(DialogHostAction.CancelSettings) }
                Spacer(Modifier.width(TvHboTheme.SpaceSm))
                HboFocusButton("保存并检查", Modifier, HboButtonStyle.Primary) { onAction(DialogHostAction.SaveSettings) }
            }
        }
    }
}
