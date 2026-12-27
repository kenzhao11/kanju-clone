package org.dpdns.zhuiju

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage

/** 观看记录与我的收藏共用的深色焦点行：聚焦深色提亮、白色描边、1.06 放大。 */
@Composable
private fun TvDarkListRow(
    tag: String,
    poster: String,
    posterDescription: String,
    onClick: () -> Unit,
    content: @Composable RowScope.() -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (focused) TvHboTheme.ButtonFocusScale else 1f,
        animationSpec = tween(TvHboTheme.FocusAnimationMs),
        label = "darkRowScale",
    )
    val shape = RoundedCornerShape(TvHboTheme.RadiusMd)
    Row(
        Modifier.fillMaxWidth()
            .scale(scale)
            .shadow(if (focused) 12.dp else 0.dp, shape)
            .clip(shape)
            .background(if (focused) TvHboTheme.SurfaceElevated else TvHboTheme.ButtonRestBackground, shape)
            .border(if (focused) TvHboTheme.BorderFocus else TvHboTheme.BorderThin, if (focused) TvHboTheme.TextPrimary else TvHboTheme.Outline, shape)
            .onFocusChanged { focused = it.isFocused }
            .clickable { onClick() }
            .padding(horizontal = TvHboTheme.SpaceMd, vertical = TvHboTheme.SpaceXs)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AsyncImage(model = poster, contentDescription = posterDescription, modifier = Modifier.height(60.dp).width(44.dp))
        Spacer(Modifier.width(TvHboTheme.SpaceMd))
        content()
    }
}

@Composable
internal fun TvWatchHistoryPage(records: List<TvWatchRecord>, onContinue: (TvWatchRecord) -> Unit) {
    Column(Modifier.fillMaxSize().padding(start = 40.dp, end = 28.dp, top = 26.dp, bottom = 20.dp)) {
        Text("观看记录", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle)
        Spacer(Modifier.height(16.dp))
        if (records.isEmpty()) {
            Text("暂无观看记录", color = TvHboTheme.TextSecondary, style = TvHboTheme.Body)
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.testTag("watch-history-list")) {
                items(records.sortedByDescending { it.updatedAt }, key = { it.showId }) { record ->
                    TvDarkListRow(
                        tag = "watch-history-${record.showId}",
                        poster = record.poster,
                        posterDescription = record.title,
                        onClick = { onContinue(record) },
                    ) {
                        Text(
                            "${record.title}　${record.episodeLabel.ifBlank { "第${record.episodeIndex + 1}集" }}　${if (record.completed) "已看完" else "%02d:%02d".format(record.positionMs / 60_000L, (record.positionMs / 1000L) % 60L)}",
                            color = TvHboTheme.TextPrimary,
                            style = TvHboTheme.ButtonCompact,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun TvFavoritesPage(records: List<TvFavorite>, onOpen: (TvFavorite) -> Unit) {
    Column(Modifier.fillMaxSize().padding(start = 40.dp, end = 28.dp, top = 26.dp, bottom = 20.dp)) {
        Text("我的收藏", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle)
        Spacer(Modifier.height(16.dp))
        if (records.isEmpty()) {
            Text("还没有收藏", color = TvHboTheme.TextSecondary, style = TvHboTheme.Body, modifier = Modifier.testTag("favorites-empty"))
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.testTag("favorites-list")) {
                items(records.sortedByDescending { it.savedAt }, key = { it.showId }) { record ->
                    TvDarkListRow(
                        tag = "favorite-${record.showId}",
                        poster = record.poster,
                        posterDescription = record.title,
                        onClick = { onOpen(record) },
                    ) {
                        Text(
                            record.title,
                            color = TvHboTheme.TextPrimary,
                            style = TvHboTheme.ButtonCompact,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}
