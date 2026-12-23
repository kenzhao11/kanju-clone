package org.dpdns.zhuiju

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage

/** 详情页不可变快照；不持有播放器或可变状态。 */
internal data class DetailUiState(
    val show: TvShow? = null,
    val detail: TvShowDetail? = null,
    val selectedLine: String = "",
    val currentEpisodeIdx: Int = -1,
    val currentLine: String = "",
    val status: String = "",
    val lineDialogOpen: Boolean = false,
    val historyRecord: TvWatchRecord? = null,
    val resolvedProgress: TvResolvedProgress? = null,
)

internal sealed interface DetailAction {
    data object StartPrimary : DetailAction
    data object ContinueWatching : DetailAction
    data class SelectLine(val lineName: String) : DetailAction
    data class SelectEpisode(val episode: TvEpisode) : DetailAction
    data object OpenSynopsis : DetailAction
    data object AddToWatchlist : DetailAction
    data object OpenMoreMenu : DetailAction
    /** Kept for existing callers; detail no longer exposes line selection. */
    data object OpenLineDialog : DetailAction
}

@Composable
internal fun DetailPage(
    state: DetailUiState,
    onAction: (DetailAction) -> Unit,
    detailStartFocus: FocusRequester,
) {
    val s = state.show ?: return
    val context = LocalContext.current
    val wideImage = s.backdrop
    val poster = s.poster.ifBlank { s.raw.optString("vod_pic") }
    val heroImage = wideImage.ifBlank { poster }
    Box(Modifier.fillMaxSize().testTag("detail-backdrop")) {
        if (heroImage.isNotBlank()) AsyncImage(model = tvPosterRequest(context, heroImage), contentDescription = null, contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize().background(TvHboTheme.Background).blur(if (wideImage.isBlank()) 22.dp else 0.dp))
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(TvHboTheme.Background.copy(alpha = .96f), TvHboTheme.Background.copy(alpha = .8f), TvHboTheme.Background.copy(alpha = .28f), Color.Transparent))))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(TvHboTheme.Background.copy(alpha = .25f), Color.Transparent, TvHboTheme.Background.copy(alpha = .9f)))))
        if (wideImage.isBlank() && poster.isNotBlank()) AsyncImage(model = tvPosterRequest(context, poster), contentDescription = null, contentScale = ContentScale.Fit,
            modifier = Modifier.align(Alignment.CenterEnd).padding(end = TvHboTheme.SpaceXxl).width(180.dp).height(260.dp).clip(RoundedCornerShape(TvHboTheme.RadiusLg)).border(TvHboTheme.BorderThin, TvHboTheme.Outline, RoundedCornerShape(TvHboTheme.RadiusLg)))
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = TvHboTheme.ScreenPaddingHorizontal, end = TvHboTheme.ScreenPaddingHorizontal, top = TvHboTheme.SpaceXxl, bottom = TvHboTheme.SpaceXl)) {
            Text(s.title, color = TvHboTheme.TextPrimary, style = TvHboTheme.DetailTitle, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 880.dp).testTag("detail-title"))
            Row(Modifier.padding(top = TvHboTheme.SpaceSm), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                if (s.remarks.isNotBlank()) HboBadge(s.remarks)
                Text(listOf(s.year, s.category, s.raw.optString("vod_area").trim()).filter { it.isNotBlank() }.joinToString(" · "), color = TvHboTheme.TextSecondary, style = TvHboTheme.Meta)
            }
            Box(Modifier.padding(top = TvHboTheme.SpaceSm).widthIn(max = 780.dp).focusable().clickable { onAction(DetailAction.OpenSynopsis) }.testTag("detail-synopsis")) {
                Text("${s.synopsis.ifBlank { "暂无剧情简介" }}${if (s.synopsis.isNotBlank()) "  更多" else ""}", color = TvHboTheme.TextSecondary, style = TvHboTheme.Synopsis, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Row(Modifier.padding(top = TvHboTheme.SpaceMd), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                val continueLabel = TvAccountRules.continueLabel(state.detail, state.resolvedProgress)
                HboFocusButton(continueLabel ?: "播放", Modifier.focusRequester(detailStartFocus).testTag("detail-start"), HboButtonStyle.Primary) {
                    onAction(if (continueLabel == null) DetailAction.StartPrimary else DetailAction.ContinueWatching)
                }
                HboFocusButton("片单", Modifier.testTag("detail-watchlist"), HboButtonStyle.Secondary) { onAction(DetailAction.AddToWatchlist) }
                HboFocusButton("更多", Modifier.testTag("detail-more"), HboButtonStyle.Secondary) { onAction(DetailAction.OpenMoreMenu) }
            }
            val lines = state.detail?.lines.orEmpty()
            Text("选择剧集", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceLg))
            val eps = lines.firstOrNull { it.name == state.selectedLine }?.episodes ?: lines.firstOrNull()?.episodes.orEmpty()
            if (eps.isEmpty()) Text(if (state.status.isBlank()) "暂无剧集" else state.status, color = TvHboTheme.TextSecondary, modifier = Modifier.padding(top = TvHboTheme.SpaceSm))
            else {
                val historyIdx = state.historyRecord?.episodeIndex
                val activeIdx = if (state.currentEpisodeIdx >= 0 && state.currentLine.isNotBlank()) state.currentEpisodeIdx else historyIdx ?: 0
                val groups = if (eps.size > 30) eps.chunked(30) else listOf(eps)
                var segment by remember(state.selectedLine, eps.size, activeIdx) {
                    mutableIntStateOf((activeIdx / 30).coerceIn(0, groups.lastIndex))
                }
                if (eps.size > 30) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), modifier = Modifier.padding(top = TvHboTheme.SpaceSm).testTag("episode-segments")) {
                        items(groups.size) { gi ->
                            val first = groups[gi].first().index + 1
                            val last = groups[gi].last().index + 1
                            HboFocusButton("$first–$last 集", Modifier.testTag("episode-segment-$gi"), HboButtonStyle.Category, selected = gi == segment, compact = true, textStyle = TvHboTheme.ButtonCompact) { segment = gi }
                        }
                    }
                }
                val shownEps = groups.getOrElse(segment) { groups.first() }
                LazyRow(horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd), modifier = Modifier.padding(top = TvHboTheme.SpaceSm).testTag("episode-list")) {
                    items(shownEps) { ep ->
                        var focused by remember(ep.index) { mutableStateOf(false) }
                        val scale by androidx.compose.animation.core.animateFloatAsState(if (focused) TvHboTheme.CardFocusScale else 1f, animationSpec = androidx.compose.animation.core.tween(TvHboTheme.FocusAnimationMs), label = "episodeCardScale")
                        Column(
                            Modifier.width(240.dp).scale(scale).clip(RoundedCornerShape(TvHboTheme.RadiusSm))
                                .background(TvHboTheme.Surface).border(if (focused) 2.dp else 1.dp, if (focused) TvHboTheme.TextPrimary else TvHboTheme.Outline, RoundedCornerShape(TvHboTheme.RadiusSm))
                                .onFocusChanged { focused = it.isFocused }
                                .clickable { onAction(DetailAction.SelectEpisode(ep)) }
                                .semantics { this.selected = ep.index == activeIdx }
                                .testTag("detail-ep-${ep.index}")
                        ) {
                            Box(Modifier.fillMaxWidth().height(132.dp).background(TvHboTheme.SurfaceElevated), contentAlignment = Alignment.Center) {
                                Text("▶", color = TvHboTheme.TextTertiary, style = TvHboTheme.SectionTitle)
                            }
                            Text(ep.label, color = TvHboTheme.TextPrimary, style = TvHboTheme.CardTitle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceSm))
                        }
                    }
                }
            }
        }
    }
}
