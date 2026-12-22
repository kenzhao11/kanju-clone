package org.dpdns.zhuiju

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage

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
                    HboFocusButton(
                        "${record.title}　${record.episodeLabel.ifBlank { "第${record.episodeIndex + 1}集" }}　${if (record.completed) "已看完" else "%02d:%02d".format(record.positionMs / 60_000L, (record.positionMs / 1000L) % 60L)}",
                        Modifier.fillMaxWidth().testTag("watch-history-${record.showId}"), HboButtonStyle.Secondary,
                        action = { onContinue(record) },
                        leading = { AsyncImage(model = record.poster, contentDescription = record.title, modifier = Modifier.height(60.dp)) },
                    )
                }
            }
        }
    }
}
