package org.dpdns.zhuiju

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage

internal data class TvNetflixPageState(
    val region: String = "GLOBAL",
    val type: String = "tv",
    val periodLabel: String = "",
    val items: List<TvNetflixItem> = emptyList(),
    val status: String = "",
)

internal sealed interface NetflixPageAction {
    data class SelectRegion(val code: String) : NetflixPageAction
    data class SelectType(val type: String) : NetflixPageAction
    data class OpenShow(val show: TvShow, val focusKey: String) : NetflixPageAction
    data class Unavailable(val rank: Int) : NetflixPageAction
}

@Composable
internal fun TvNetflixPage(state: TvNetflixPageState, onAction: (NetflixPageAction) -> Unit) {
    val regions = listOf("GLOBAL" to "全球", "HK" to "香港", "TW" to "台湾", "SG" to "新加坡", "KR" to "韩国", "US" to "美国")
    val types = listOf("tv" to "剧集", "movie" to "电影")
    Column(Modifier.fillMaxSize().padding(top = TvHboTheme.SpaceLg)) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = TvHboTheme.SpaceLg),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceMd),
        ) {
            Text("Netflix 周榜", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle, modifier = Modifier.testTag("nf-page-title"))
            if (state.periodLabel.isNotBlank()) {
                Text("周期：${state.periodLabel}", color = TvHboTheme.TextSecondary, style = TvHboTheme.MetaSmall, modifier = Modifier.testTag("nf-period"))
            }
        }
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = TvHboTheme.SpaceLg, vertical = TvHboTheme.SpaceSm),
            horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs),
        ) {
            regions.forEach { (code, label) ->
                HboFocusButton(
                    label,
                    Modifier.testTag("nf-region-$code").semantics { this.selected = state.region == code },
                    HboButtonStyle.Category,
                    selected = state.region == code,
                    compact = true,
                    textStyle = TvHboTheme.ButtonCompact,
                ) { onAction(NetflixPageAction.SelectRegion(code)) }
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = TvHboTheme.SpaceLg, vertical = TvHboTheme.SpaceXs),
            horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceXs),
        ) {
            types.forEach { (code, label) ->
                HboFocusButton(
                    label,
                    Modifier.testTag("nf-type-$code").semantics { this.selected = state.type == code },
                    HboButtonStyle.Category,
                    selected = state.type == code,
                    compact = true,
                    textStyle = TvHboTheme.ButtonCompact,
                ) { onAction(NetflixPageAction.SelectType(code)) }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (state.items.isEmpty()) {
                Text(
                    if (state.status.isNotBlank()) state.status else "本周暂无该榜单",
                    color = TvHboTheme.TextSecondary,
                    style = TvHboTheme.Meta,
                    modifier = Modifier.padding(TvHboTheme.SpaceLg).testTag("nf-empty"),
                )
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(5),
                    modifier = Modifier.fillMaxSize().padding(horizontal = TvHboTheme.SpaceLg, vertical = TvHboTheme.SpaceSm).testTag("nf-grid"),
                    horizontalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
                    verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm),
                ) {
                    items(state.items, key = { "nf-${it.rank}" }) { item ->
                        TvNetflixRankCard(item) {
                            val show = item.toShowOrNull()
                            if (show != null) onAction(NetflixPageAction.OpenShow(show, "nf-rank-${item.rank}"))
                            else onAction(NetflixPageAction.Unavailable(item.rank))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvNetflixRankCard(item: TvNetflixItem, onClick: () -> Unit) {
    val context = LocalContext.current
    val gray = remember { ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0f) }) }
    val shape = RoundedCornerShape(TvHboTheme.RadiusMd)
    Column(Modifier.widthIn(min = 120.dp).testTag("nf-card-${item.rank}")) {
        Box(
            Modifier.fillMaxWidth().aspectRatio(TvHboTheme.PosterAspect).clip(shape).background(TvHboTheme.PosterPlaceholder)
                .clickable { onClick() }.testTag(if (item.inLibrary) "nf-open-${item.rank}" else "nf-unavailable-${item.rank}"),
        ) {
            if (item.poster.isNotBlank()) {
                AsyncImage(
                    model = tvPosterRequest(context, item.poster),
                    contentDescription = item.title,
                    contentScale = ContentScale.Crop,
                    colorFilter = if (item.inLibrary) null else gray,
                    modifier = Modifier.fillMaxSize(),
                )
            }
            Box(Modifier.align(Alignment.TopStart).padding(TvHboTheme.SpaceXxs).clip(RoundedCornerShape(4.dp)).background(Color.Black.copy(alpha = .78f)).padding(horizontal = 5.dp, vertical = 2.dp)) {
                Text("#${item.rank}", color = Color.White, style = TvHboTheme.Caption, fontWeight = FontWeight.Bold)
            }
            if (item.inLibrary && (item.netflixRegions.isNotEmpty() || item.netflixOriginal)) {
                TvNetflixBadgeTag(if (item.netflixOriginal) "N 自制" else "N", Modifier.align(Alignment.TopEnd).padding(TvHboTheme.SpaceXxs))
            }
            if (!item.inLibrary) {
                Box(Modifier.matchParentSize().background(Color(0x660B0B10)), contentAlignment = Alignment.Center) {
                    Text("暂无片源", color = Color(0xFFD4D4DC), style = TvHboTheme.MetaSmall, fontWeight = FontWeight.Bold)
                }
            }
        }
        Text(item.title, color = if (item.inLibrary) TvHboTheme.TextPrimary else TvHboTheme.TextSecondary, style = TvHboTheme.CardTitle,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = TvHboTheme.SpaceXxs))
        Text(if (item.inLibrary) "第 ${item.rank} 名" else "第 ${item.rank} 名 · 暂无片源", color = TvHboTheme.TextTertiary, style = TvHboTheme.Caption, maxLines = 1)
    }
}
