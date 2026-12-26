package org.dpdns.zhuiju

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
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
import androidx.compose.ui.text.font.FontWeight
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
    val isFavorite: Boolean = false,
    val relatedShows: List<TvShow> = emptyList(),
)

internal sealed interface DetailAction {
    data object StartPrimary : DetailAction
    data object ContinueWatching : DetailAction
    data class SelectLine(val lineName: String) : DetailAction
    data class SelectEpisode(val episode: TvEpisode) : DetailAction
    data object OpenSynopsis : DetailAction
    data object OpenLineDialog : DetailAction
    data object ToggleFavorite : DetailAction
    data class OpenRelated(val show: TvShow) : DetailAction
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DetailPage(
    state: DetailUiState,
    onAction: (DetailAction) -> Unit,
    detailStartFocus: FocusRequester,
    relatedFocusRequester: (String) -> FocusRequester = { FocusRequester() },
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
            Text(s.title, color = TvHboTheme.TextPrimary, style = TvHboTheme.DetailTitle, maxLines = TV_DETAIL_TITLE_MAX_LINES, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 880.dp).testTag("detail-title"))
            val scoreText = tvScoreText(s.raw)
            if (scoreText.isNotEmpty()) {
                Text(scoreText, color = TvHboTheme.TextPrimary, style = TvHboTheme.Meta,
                    modifier = Modifier.padding(top = TvHboTheme.SpaceXs).testTag("detail-score"))
            }
            Row(Modifier.padding(top = TvHboTheme.SpaceSm), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                if (s.remarks.isNotBlank()) HboBadge(s.remarks)
                Text(listOf(s.year, s.category, s.raw.optString("vod_area").trim()).filter { it.isNotBlank() }.joinToString(" · "), color = TvHboTheme.TextSecondary, style = TvHboTheme.Meta)
            }
            val actor = s.raw.optString("vod_actor").trim()
            val director = s.raw.optString("vod_director").trim()
            Text("主演：${actor.ifBlank { "暂无" }}  ·  导演：${director.ifBlank { "暂无" }}", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = TvHboTheme.SpaceXs).widthIn(max = 860.dp).testTag("detail-cast"))
            if (TvNetflixRules.hasBadge(s)) {
                Column(Modifier.padding(top = TvHboTheme.SpaceSm).testTag("detail-netflix")) {
                    Text(TvNetflixRules.detailLine(s), color = TvHboTheme.TextPrimary, style = TvHboTheme.MetaSmall, modifier = Modifier.testTag("detail-netflix-line"))
                    if (TvNetflixRules.original(s)) {
                        Text("N 自制", color = Color(0xFFE50914), style = TvHboTheme.Caption, fontWeight = FontWeight.Bold)
                    }
                    Text("上架信息来自 JustWatch", color = TvHboTheme.TextTertiary, style = TvHboTheme.Caption, modifier = Modifier.testTag("detail-netflix-source"))
                }
            }
            Box(Modifier.padding(top = TvHboTheme.SpaceSm).widthIn(max = 780.dp).focusable().clickable { onAction(DetailAction.OpenSynopsis) }.testTag("detail-synopsis")) {
                Text("${s.synopsis.ifBlank { "暂无剧情简介" }}${if (s.synopsis.isNotBlank()) "  更多" else ""}", color = TvHboTheme.TextSecondary, style = TvHboTheme.Synopsis, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
            FlowRow(Modifier.padding(top = TvHboTheme.SpaceMd), horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm), verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                HboFocusButton("开始播放", Modifier.focusRequester(detailStartFocus).testTag("detail-start"), HboButtonStyle.Primary) {
                    onAction(DetailAction.StartPrimary)
                }
                HboFocusButton(if (state.isFavorite) "已收藏" else "收藏", Modifier.testTag("detail-favorite"), HboButtonStyle.Secondary) {
                    onAction(DetailAction.ToggleFavorite)
                }
                val historyRecord = state.historyRecord
                val continueLabel = TvAccountRules.continueLabel(state.detail, state.resolvedProgress) ?: "继续观看"
                HboFocusButton(continueLabel, Modifier.testTag("detail-continue"), HboButtonStyle.Secondary) {
                    onAction(DetailAction.ContinueWatching)
                }
                HboFocusButton("选线路", Modifier, HboButtonStyle.Secondary) { onAction(DetailAction.OpenLineDialog) }
            }
            val lines = state.detail?.lines.orEmpty()
            if (lines.isNotEmpty()) {
                Text("播放线路", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceLg))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), modifier = Modifier.padding(top = TvHboTheme.SpaceSm).testTag("detail-lines")
                    .then(if (state.lineDialogOpen) Modifier.clearAndSetSemantics { } else Modifier)) {
                    items(lines) { line ->
                        HboFocusButton(line.name, Modifier.widthIn(min = 96.dp).testTag("detail-line-${line.name}").semantics { this.selected = line.name == state.selectedLine }, HboButtonStyle.Category, selected = line.name == state.selectedLine, compact = true, textStyle = TvHboTheme.ButtonCompact) {
                            onAction(DetailAction.SelectLine(line.name))
                        }
                    }
                }
            }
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
                LazyRow(horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs), modifier = Modifier.padding(top = TvHboTheme.SpaceSm).testTag("episode-list")) {
                    items(shownEps) { ep ->
                        HboFocusButton(ep.label, Modifier.widthIn(min = 96.dp).testTag("detail-ep-${ep.index}").semantics { this.selected = ep.index == activeIdx }, HboButtonStyle.Category, selected = ep.index == activeIdx, compact = true, textStyle = TvHboTheme.ButtonCompact) {
                            onAction(DetailAction.SelectEpisode(ep))
                        }
                    }
                }
            }
            if (state.relatedShows.isNotEmpty()) {
                Text("相关推荐", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.padding(top = TvHboTheme.SpaceXl).testTag("detail-related-title"))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm), modifier = Modifier.padding(top = TvHboTheme.SpaceSm).testTag("detail-related")) {
                    items(state.relatedShows, key = { "rel-${it.id}" }) { item ->
                        HboPosterCard(
                            item,
                            TvHboTheme.ShelfPosterWidth,
                            "poster-related-${item.id}",
                            onFocus = {},
                            onClick = { onAction(DetailAction.OpenRelated(item)) },
                            focusRequester = relatedFocusRequester(item.id),
                            meta = item.remarks.ifBlank { item.year },
                        )
                    }
                }
            }
        }
    }
}

/**
 * 详情页标题下方评分：仅当 vod_score 能解析为 > 0 的有限数字时返回「评分 x.x」，
 * 字段缺失、空串、0、负数或非数字（服务端未上线/上线前后）一律返回空串不显示该行。
 */
internal fun tvScoreText(raw: org.json.JSONObject): String {
    if (!raw.has("vod_score") || raw.isNull("vod_score")) return ""
    val value = raw.opt("vod_score")
    val text = when (value) {
        is String -> value.trim()
        is Number -> value.toString()
        else -> return ""
    }
    if (text.isEmpty()) return ""
    val number = text.toDoubleOrNull() ?: return ""
    if (!number.isFinite() || number <= 0.0) return ""
    return "评分 $text"
}
