package org.dpdns.zhuiju

import android.view.KeyEvent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.Text
import androidx.compose.material.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/** 搜索页不可变快照；不持有播放器或可变状态。 */
internal data class SearchUiState(
    val query: String = "",
    val category: Int? = null,
    val shows: List<TvShow> = emptyList(),
    val status: String = "",
    val focusFirstPending: Boolean = false,
    val focusInResults: Boolean = false,
    val focusedColumn: Int = -1,
    val inputFocused: Boolean = false,
    val pendingFocusIndex: Int? = null,
    val enterY: Float = 0f,
    val enterSeq: Int = 0,
    val hasMore: Boolean = true,
)

internal sealed interface SearchAction {
    data class UpdateQuery(val query: String) : SearchAction
    data class Append(val text: String) : SearchAction
    data object Backspace : SearchAction
    data object Clear : SearchAction
    data class SelectCategory(val typeId: Int?) : SearchAction
    data object Submit : SearchAction
    data object LoadMore : SearchAction
    data class EnterResults(val y: Float) : SearchAction
    data class InputFocusChanged(val focused: Boolean) : SearchAction
    data class OpenShow(val show: TvShow, val focusKey: String) : SearchAction
    data object FirstFocused : SearchAction
    data object PendingIndexFocused : SearchAction
    data object EnterHandled : SearchAction
    data class ResultFocused(val column: Int) : SearchAction
    data object LeftFromFirstColumn : SearchAction
}

@Composable
internal fun SearchPage(
    state: SearchUiState,
    onAction: (SearchAction) -> Unit,
    focusRequesterFor: (String) -> FocusRequester,
    focusRevealRegistry: FocusRevealRegistry,
    keyboardFocus: FocusRequester,
    inputFocus: FocusRequester,
) {
    val searchControlY = remember { mutableMapOf<String, Float>() }
    val density = LocalDensity.current
    val imeVisible = WindowInsets.ime.getBottom(density) > 0
    val keyboardController = LocalSoftwareKeyboardController.current
    fun enterResultsFrom(control: String) {
        if (state.shows.isEmpty()) return
        onAction(SearchAction.EnterResults(searchControlY[control] ?: 0f))
    }
    Row(Modifier.fillMaxSize().padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceMd), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd)) {
        Column(Modifier.width(TvHboTheme.SearchColumnWidth).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs)) {
            Text("搜索影视", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceSm))
            TextField(
                value = state.query,
                onValueChange = { onAction(SearchAction.UpdateQuery(it)) },
                placeholder = { Text("输入片名、拼音全拼或首字母", color = TvHboTheme.TextTertiary) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().focusRequester(inputFocus).background(TvHboTheme.SurfaceElevated, RoundedCornerShape(TvHboTheme.RadiusMd))
                    .onPreviewKeyEvent { e ->
                        if (e.nativeKeyEvent.action != KeyEvent.ACTION_DOWN) false
                        else when (tvTextFieldKeyAction(e.nativeKeyEvent.keyCode, imeVisible)) {
                            TvTextFieldKeyAction.MOVE_UP, TvTextFieldKeyAction.MOVE_DOWN -> {
                                try { keyboardFocus.requestFocus() } catch (_: Exception) { }
                                true
                            }
                            TvTextFieldKeyAction.SHOW_KEYBOARD -> { keyboardController?.show(); true }
                            TvTextFieldKeyAction.HIDE_KEYBOARD -> { keyboardController?.hide(); true }
                            TvTextFieldKeyAction.NONE -> when (e.nativeKeyEvent.keyCode) {
                                KeyEvent.KEYCODE_DPAD_RIGHT -> { enterResultsFrom("input"); true }
                                else -> false
                            }
                        }
                    }
                    .onGloballyPositioned { coords -> searchControlY["input"] = coords.positionInRoot().y + coords.size.height / 2f }
                    .onFocusChanged { onAction(SearchAction.InputFocusChanged(it.isFocused)) }
                    .testTag("search-input")
            )
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                listOf("QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM").forEach { keys ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                        keys.forEach { key ->
                            // 只有每行最右边的字母键（P、L）按右才进结果；Z 行最右是「清空」。
                            val entersResults = key == keys.last() && !keys.startsWith("Z")
                            val controlId = "key-$key"
                            var keyModifier = Modifier.weight(1f).height(TvHboTheme.SearchKeyHeight).testTag("search-key-$key")
                            if (keys.startsWith("Q") && key == 'Q') keyModifier = keyModifier.focusRequester(keyboardFocus)
                            if (entersResults) keyModifier = keyModifier
                                .onGloballyPositioned { coords -> searchControlY[controlId] = coords.positionInRoot().y + coords.size.height / 2f }
                                .onPreviewKeyEvent { e ->
                                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                        enterResultsFrom(controlId); true
                                    } else false
                                }
                            HboFocusButton(key.toString(), keyModifier, HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKey, contentPadding = PaddingValues(horizontal = TvHboTheme.SpaceXxs, vertical = TvHboTheme.SpaceXxs)) { onAction(SearchAction.Append(key.toString().lowercase())) }
                        }
                        if (keys.startsWith("Z")) {
                            HboFocusButton("⌫", Modifier.weight(1.2f).height(TvHboTheme.SearchKeyHeight)
                                .onGloballyPositioned { coords -> searchControlY["backspace"] = coords.positionInRoot().y + coords.size.height / 2f },
                                HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKeySmall) { onAction(SearchAction.Backspace) }
                            HboFocusButton("清空", Modifier.weight(1.7f).height(TvHboTheme.SearchKeyHeight)
                                .onGloballyPositioned { coords -> searchControlY["clear"] = coords.positionInRoot().y + coords.size.height / 2f }
                                .onPreviewKeyEvent { e ->
                                    if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                        enterResultsFrom("clear"); true
                                    } else false
                                }, HboButtonStyle.Key, compact = true, textStyle = TvHboTheme.SearchKeySmall) { onAction(SearchAction.Clear) }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXxs)) {
                    listOf("热门" to null, "电视剧" to 1, "电影" to 2, "动漫" to 3, "综艺" to 4).forEachIndexed { categoryIndex, (label, typeId) ->
                        val isSelected = state.category == typeId
                        var categoryModifier = Modifier.weight(1f).testTag("search-cat-$label").semantics { this.selected = isSelected }
                        if (categoryIndex == 4) categoryModifier = categoryModifier.onPreviewKeyEvent { e ->
                            if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                                enterResultsFrom("category-综艺"); true
                            } else false
                        }
                        HboFocusButton(label, categoryModifier, HboButtonStyle.Category, selected = isSelected, compact = true, textStyle = TvHboTheme.SearchKeySmall) {
                            onAction(SearchAction.SelectCategory(typeId))
                        }
                    }
                }
                HboFocusButton("搜索", Modifier.fillMaxWidth().height(TvHboTheme.SearchKeyHeight + TvHboTheme.SpaceXxs).testTag("search-submit")
                    .onGloballyPositioned { coords -> searchControlY["submit"] = coords.positionInRoot().y + coords.size.height / 2f }
                    .onPreviewKeyEvent { e ->
                        if (e.nativeKeyEvent.action == KeyEvent.ACTION_DOWN && e.nativeKeyEvent.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                            enterResultsFrom("submit"); true
                        } else false
                    }, HboButtonStyle.Secondary, compact = true, textStyle = TvHboTheme.ButtonCompact) { onAction(SearchAction.Submit) }
            }
        }
        Box(Modifier.weight(1f).fillMaxHeight().padding(top = TvHboTheme.SearchGridTopPadding)) {
            HboShelfGrid(
                state.shows, state.status,
                { show, key -> onAction(SearchAction.OpenShow(show, key)) },
                focusRequesterFor, focusRevealRegistry, "search",
                loadMore = { onAction(SearchAction.LoadMore) },
                columns = 4,
                focusFirstPending = state.focusFirstPending,
                onFirstFocused = { onAction(SearchAction.FirstFocused) },
                focusIndex = state.pendingFocusIndex,
                onFocusIndexFocused = { onAction(SearchAction.PendingIndexFocused) },
                enterFromY = state.enterY,
                enterSeq = state.enterSeq,
                onEnterHandled = { onAction(SearchAction.EnterHandled) },
                onResultFocused = { _, column -> onAction(SearchAction.ResultFocused(column)) },
                onLeftFromFirstColumn = { onAction(SearchAction.LeftFromFirstColumn) },
                hasMore = state.hasMore,
            )
        }
    }
}
