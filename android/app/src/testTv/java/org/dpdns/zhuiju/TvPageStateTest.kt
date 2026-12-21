package org.dpdns.zhuiju

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class TvPageStateTest {
    private fun assertNoPlayer(type: Class<*>) {
        assertFalse("${type.simpleName} must not hold a TvPlayer", type.declaredFields.any { it.type == TvPlayer::class.java })
    }

    @Test fun catalogSearchDetailStatesAreImmutableSnapshotsWithoutPlayer() {
        assertNoPlayer(CatalogUiState::class.java)
        assertNoPlayer(SearchUiState::class.java)
        assertNoPlayer(DetailUiState::class.java)
        val show = TvShow("s1", "三体", "", "全2集", "2024", "电视剧", "简介")
        val catalog = CatalogUiState(shows = listOf(show), categories = listOf(TvCategory(1, "电视剧")), activeType = 1)
        assertEquals("片库 · 电视剧", catalog.title)
        val copy = catalog.copy(status = "ok")
        assertEquals("", catalog.status)
        assertEquals("ok", copy.status)
        val search = SearchUiState(query = "s", shows = listOf(show), focusedColumn = 1)
        assertEquals("s", search.copy(query = "st").let { search.query })
        assertEquals(1, search.copy(focusInResults = true).focusedColumn)
        val detail = DetailUiState(show = show, selectedLine = "默认", currentEpisodeIdx = 0, currentLine = "默认")
        assertEquals("默认", detail.copy(selectedLine = "线路A").let { detail.selectedLine })
        val actions: List<Any> = listOf(
            CatalogAction.SelectCategory(1), CatalogAction.OpenShow(show, "k"), CatalogAction.LoadMore, CatalogAction.FirstFocused,
            SearchAction.UpdateQuery("q"), SearchAction.Append("a"), SearchAction.Backspace, SearchAction.Clear,
            SearchAction.SelectCategory(null), SearchAction.Submit, SearchAction.LoadMore, SearchAction.EnterResults(1f),
            SearchAction.InputFocusChanged(true), SearchAction.OpenShow(show, "k"), SearchAction.FirstFocused,
            SearchAction.PendingIndexFocused, SearchAction.EnterHandled, SearchAction.ResultFocused(0), SearchAction.LeftFromFirstColumn,
            DetailAction.StartPrimary, DetailAction.ContinueWatching, DetailAction.SelectLine("默认"), DetailAction.SelectEpisode(TvEpisode(0, "第1集", "https://e/1.m3u8")),
            DetailAction.OpenSynopsis, DetailAction.OpenLineDialog,
        )
        assertEquals(25, actions.size)
    }
}
