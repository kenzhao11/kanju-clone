package org.dpdns.zhuiju

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/** 片库页不可变快照；不持有播放器或可变状态。 */
internal data class CatalogUiState(
    val activeType: Int? = null,
    val categories: List<TvCategory> = emptyList(),
    val shows: List<TvShow> = emptyList(),
    val status: String = "",
    val focusFirstPending: Boolean = false,
    val hasMore: Boolean = true,
    val pendingFocusIndex: Int? = null,
) {
    val title: String get() = "片库 · ${categories.firstOrNull { it.id == activeType }?.name ?: "全部"}"
}

internal sealed interface CatalogAction {
    data class SelectCategory(val typeId: Int?) : CatalogAction
    data class OpenShow(val show: TvShow, val focusKey: String) : CatalogAction
    data object LoadMore : CatalogAction
    data object FirstFocused : CatalogAction
    data object PendingIndexFocused : CatalogAction
}

@Composable
internal fun CatalogPage(
    state: CatalogUiState,
    onAction: (CatalogAction) -> Unit,
    focusRequesterFor: (String) -> FocusRequester,
    focusRevealRegistry: FocusRevealRegistry,
) {
    Column(Modifier.fillMaxSize().padding(top = TvHboTheme.SpaceLg)) {
        Text(state.title, color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(horizontal = TvHboTheme.SpaceLg).testTag("library-title"))
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = TvHboTheme.SpaceLg, vertical = TvHboTheme.SpaceSm), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(TvHboTheme.SpaceXs)) {
            HboFocusButton("全部", Modifier.testTag("library-cat-all").semantics { this.selected = state.activeType == null }, HboButtonStyle.Category, selected = state.activeType == null, compact = true, textStyle = TvHboTheme.ButtonCompact) { onAction(CatalogAction.SelectCategory(null)) }
            state.categories.forEach { cat ->
                HboFocusButton(cat.name, Modifier.testTag("library-cat-${cat.id}").semantics { this.selected = state.activeType == cat.id }, HboButtonStyle.Category, selected = state.activeType == cat.id, compact = true, textStyle = TvHboTheme.ButtonCompact) { onAction(CatalogAction.SelectCategory(cat.id)) }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            HboShelfGrid(
                state.shows, state.status,
                { show, key -> onAction(CatalogAction.OpenShow(show, key)) },
                focusRequesterFor, focusRevealRegistry, "shelf-${state.activeType ?: "all"}",
                loadMore = { onAction(CatalogAction.LoadMore) },
                columns = 6,
                focusFirstPending = state.focusFirstPending,
                onFirstFocused = { onAction(CatalogAction.FirstFocused) },
                focusIndex = state.pendingFocusIndex,
                onFocusIndexFocused = { onAction(CatalogAction.PendingIndexFocused) },
                hasMore = state.hasMore,
            )
        }
    }
}
