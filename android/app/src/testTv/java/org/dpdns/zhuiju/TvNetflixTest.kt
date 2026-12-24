package org.dpdns.zhuiju

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvNetflixTest {
    @Test fun maccmsRowNetflixFieldDrivesBadgeAndDetailLine() {
        val row = JSONObject(
            """{"vod_id":"s1","vod_name":"阿噗怪奇片","vod_pic":"https://img/p.jpg","type_id":1,"type_name":"电视剧",
                "netflix":{"regions":["US","HK","TW","XX"],"original":true}}"""
        )
        val show = TvMaccmsParser.parseShow(row)
        assertEquals("阿噗怪奇片", show.title)
        assertTrue(TvNetflixRules.hasBadge(show))
        assertEquals("N 自制", TvNetflixRules.badgeText(show))
        assertEquals(listOf("HK", "TW", "US"), TvNetflixRules.regions(show))
        assertEquals("Netflix：香港 · 台湾 · 美国", TvNetflixRules.detailLine(show))

        val regionalOnly = TvMaccmsParser.parseShow(JSONObject(
            """{"vod_id":"s2","vod_name":"区域上架片","netflix":{"regions":["KR"],"original":false}}"""
        ))
        assertEquals("N", TvNetflixRules.badgeText(regionalOnly))
        assertEquals("Netflix：韩国", TvNetflixRules.detailLine(regionalOnly))

        val none = TvMaccmsParser.parseShow(JSONObject("""{"vod_id":"s3","vod_name":"未上架片","netflix":{"regions":[],"original":false}}"""))
        assertFalse(TvNetflixRules.hasBadge(none))
        assertEquals("", TvNetflixRules.detailLine(none))
        val legacy = TvMaccmsParser.parseShow(JSONObject("""{"vod_id":"s4","vod_name":"无字段片"}"""))
        assertFalse(TvNetflixRules.hasBadge(legacy))
    }

    @Test fun parseNetflixTop10KeepsLibraryTitlesAndRejectsUnavailableNavigation() {
        val parsed = TvMaccmsParser.parseNetflixTop10(
            JSONObject(
                """{"object":"netflix-top10","available":true,
                    "period":{"weekStart":"2026-12-14","weekEnd":"2026-12-20","label":"2026年12月14日 – 12月20日"},
                    "lists":{"HK":{"tv":[
                      {"rank":1,"inLibrary":true,"showId":"lib-9","title":"阿噗库里剧名","poster":"https://zhuiju.dpdns.org/api/img/tmdb/w500/a12345678.jpg","netflix":{"regions":["HK"],"original":false}},
                      {"rank":2,"inLibrary":false,"showId":null,"title":"外部片","poster":"","netflix":{"regions":[],"original":false}}
                    ],"movie":[]}}}"""
            )
        )
        assertTrue(parsed.available)
        assertEquals("2026年12月14日 – 12月20日", parsed.periodLabel)
        val items = parsed.items("HK", "tv")
        assertEquals(2, items.size)
        val libShow = items[0].toShowOrNull()
        assertEquals("lib-9", libShow?.id)
        assertEquals("榜单卡片必须显示阿噗片库片名", "阿噗库里剧名", libShow?.title)
        assertEquals("N", TvNetflixRules.badgeText(libShow!!))
        assertNull(items[1].toShowOrNull())
    }
}
