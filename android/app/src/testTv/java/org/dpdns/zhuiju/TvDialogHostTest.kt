package org.dpdns.zhuiju

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class TvDialogHostTest {
    @Test fun dialogHostStateIsImmutableAndCarriesNoPlayer() {
        assertFalse(DialogHostState::class.java.declaredFields.any { it.type == TvPlayer::class.java })
        val state = DialogHostState(
            synopsisOpen = true,
            synopsis = "剧情",
            lineDialogOpen = true,
            lineDialogLines = listOf(TvLine("默认", listOf(TvEpisode(0, "第1集", "https://zhuiju.dpdns.org/tv/test/play/s1/0/default.m3u8")))),
            currentLine = "默认",
            settingsOpen = true,
            settingsError = "err",
            addressField = "https://zhuiju.dpdns.org/tv/test/api.php/provide/vod",
            keyField = "masked",
        )
        val copy = state.copy(settingsOpen = false)
        assertEquals(true, state.settingsOpen)
        assertEquals(false, copy.settingsOpen)
        assertEquals("默认", state.currentLine)
        assertEquals(1, state.lineDialogLines.size)
    }
}
