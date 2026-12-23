package org.dpdns.zhuiju

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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

@Composable
internal fun TvWatchlistPage(
    shows: List<TvShow>,
    onOpen: (TvShow) -> Unit,
) {
    Column(Modifier.fillMaxSize().padding(horizontal = TvHboTheme.ScreenPaddingHorizontal, vertical = TvHboTheme.ScreenPaddingVertical).testTag("watchlist-page")) {
        Text("片单", color = TvHboTheme.TextPrimary, style = TvHboTheme.SectionTitle)
        Spacer(Modifier.height(TvHboTheme.SpaceMd))
        if (shows.isEmpty()) {
            Text("片单还是空的，去详情页添加影视吧", color = TvHboTheme.TextSecondary, style = TvHboTheme.Body)
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(TvHboTheme.SpaceSm)) {
                items(shows, key = { it.id }) { show ->
                    HboFocusButton(show.title, Modifier.fillMaxWidth().testTag("watchlist-${show.id}"), HboButtonStyle.Secondary) { onOpen(show) }
                }
            }
        }
    }
}
