package org.dpdns.zhuiju

import android.content.Context
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvDataLayerTest {
    private fun prefs() = RuntimeEnvironment.getApplication()
        .getSharedPreferences("tv-data-test-${System.nanoTime()}", Context.MODE_PRIVATE)

    @Test fun defaultAddressBuildsProductionAppleCmsEndpoint() {
        assertEquals(
            "https://zhuiju.dpdns.org/tv/test-key/api.php/provide/vod",
            TvMaccmsParser.buildApiUrl(TvMaccmsParser.DEFAULT_ADDRESS, "test-key"),
        )
        assertEquals(
            "https://zhuiju.dpdns.org/tv/a%20b/api.php/provide/vod",
            TvMaccmsParser.buildApiUrl(TvMaccmsParser.DEFAULT_ADDRESS, "a b"),
        )
        assertEquals(
            "https://zhuiju.dpdns.org/tv/k1/api.php/provide/vod",
            TvMaccmsParser.buildApiUrl("https://zhuiju.dpdns.org", "k1"),
        )
        assertEquals(
            "https://zhuiju.dpdns.org/tv/k2/api.php/provide/vod",
            TvMaccmsParser.buildApiUrl("https://zhuiju.dpdns.org/tv", "k2"),
        )
        assertEquals(
            "https://zhuiju.dpdns.org/tv/k3/api.php/provide/vod",
            TvMaccmsParser.buildApiUrl("https://zhuiju.dpdns.org/api.php/provide/vod", "k3"),
        )
        assertEquals(
            "https://cdn.example/api.php/provide/vod",
            TvMaccmsParser.buildApiUrl("https://cdn.example/api.php/provide/vod", ""),
        )
    }

    @Test fun rejectsInsecureMalformedOrKeylessAddresses() {
        val bad = listOf(
            "http://zhuiju.dpdns.org/tv/{key}/api.php/provide/vod",
            "https://user:pass@zhuiju.dpdns.org/tv/{key}/api.php/provide/vod",
            "https://zhuiju.dpdns.org/tv/{key}/api.php/provide/vod?x=1",
            "https://zhuiju.dpdns.org/tv/{key}/api.php/provide/vod#frag",
            "https://zhuiju.dpdns.org:8443/tv/{key}/api.php/provide/vod",
            "https://zhuiju.dpdns.org/wrong",
            "",
        )
        for (value in bad) {
            try { TvMaccmsParser.buildApiUrl(value, "key"); fail(value) } catch (_: IllegalArgumentException) { }
        }
        try { TvMaccmsParser.buildApiUrl(TvMaccmsParser.DEFAULT_ADDRESS, ""); fail("empty key") }
        catch (_: IllegalArgumentException) { }
    }

    @Test fun parsesMultiLineMultiEpisodeDetail() {
        val raw = JSONObject(
            """{"code":1,"list":[{"vod_id":"s1","vod_name":"三体","vod_pic":"https://img.example/p.jpg","vod_remarks":"全2集","vod_year":"2024","type_id":1,"type_name":"电视剧","vod_content":"简介","vod_play_from":"默认${'$'}${'$'}${'$'}1080P-官方Z${'$'}${'$'}${'$'}线路三","vod_play_url":"第1集${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/0/default.m3u8#第2集${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/1/default.m3u8${'$'}${'$'}${'$'}第1集${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/0/z.mp4#第2集${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/1/z.mp4${'$'}${'$'}${'$'}第1集${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/0/a.m3u8"}]}"""
        )
        val detail = TvMaccmsParser.parseDetail(raw, "s1")!!
        assertEquals("三体", detail.show.title)
        assertEquals("电视剧", detail.show.category)
        assertEquals("https://img.example/p.jpg", detail.show.poster)
        assertEquals(3, detail.lines.size)
        assertEquals(listOf("默认", "1080P-官方Z", "线路三"), detail.lines.map { it.name })
        assertEquals(listOf(2, 2, 1), detail.lines.map { it.episodes.size })
        assertEquals("第1集", detail.lines[0].episodes[0].label)
        assertEquals("https://zhuiju.dpdns.org/tv/k/play/s1/1/default.m3u8", detail.lines[0].episodes[1].url)
        assertEquals(1, detail.lines[1].episodes[1].index)
        assertTrue(TvMaccmsParser.isHls(detail.lines[0].episodes[0].url))
        assertFalse(TvMaccmsParser.isHls(detail.lines[1].episodes[0].url))
        assertEquals("https://zhuiju.dpdns.org/tv/k/play/s1/0/a.m3u8", TvMaccmsParser.validatePlayUrl(detail.lines[2].episodes[0].url))
    }

    @Test fun parsesNonSequentialEpisodeIdsFromApiPlaybackUrls() {
        val lines = TvMaccmsParser.parseLines(
            "默认${'$'}${'$'}${'$'}稀疏线路",
            "回顾${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/0/default.m3u8#第19集${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/18/default.m3u8" +
                "${'$'}${'$'}${'$'}" + "回顾${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/0/line-a.m3u8#第19集${'$'}https://zhuiju.dpdns.org/tv/k/play/s1/18/line-a.m3u8",
        )
        assertEquals(listOf(0, 18), lines[0].episodes.map { it.index })
        assertEquals(listOf(0, 18), lines[1].episodes.map { it.index })
    }

    @Test fun skipsMalformedEpisodeEntriesAndHandlesMissingLines() {
        val lines = TvMaccmsParser.parseLines("默认\$\$\$空线路", "坏条目#第1集\$https://x.example/0.m3u8##第2集\$#第3集\$https://x.example/2.m3u8")
        assertEquals(1, lines.size)
        assertEquals("默认", lines[0].name)
        assertEquals(listOf("第1集", "第3集"), lines[0].episodes.map { it.label })
        assertEquals(listOf(0, 1), lines[0].episodes.map { it.index })
        assertTrue(TvMaccmsParser.parseLines("", "").isEmpty())
        val noLines = TvMaccmsParser.parseDetail(
            JSONObject("""{"code":1,"list":[{"vod_id":"s1","vod_name":"空线路","vod_play_from":"","vod_play_url":""}]}"""), "s1"
        )!!
        assertTrue(noLines.lines.isEmpty())
        assertNull(TvMaccmsParser.parseDetail(JSONObject("""{"code":1,"list":[]}"""), "missing"))
    }

    @Test fun emptyResultAndWrongKeyAreHandledByParserAndRepository() {
        val empty = TvMaccmsParser.parsePage(JSONObject("""{"code":1,"msg":"数据列表","page":1,"pagecount":0,"total":0,"list":[],"class":[]}"""))
        assertTrue(empty.shows.isEmpty())
        assertTrue(empty.categories.isEmpty())
        assertEquals(0, empty.total)
        assertEquals(1, empty.page)

        val prefs = prefs()
        val repo = TvRepository(prefs) { address, key ->
            object : TvMaccmsClient(address, key) {
                override fun list(typeId: Int?, page: Int, query: String): TvPage =
                    if (key == "good-key") TvMaccmsParser.parsePage(JSONObject(
                        """{"code":1,"page":1,"pagecount":2,"total":1,"class":[{"type_id":1,"type_name":"电视剧"}],"list":[{"vod_id":"s1","vod_name":"三体","vod_pic":"","vod_remarks":"全2集","vod_year":"2024","type_id":1,"type_name":"电视剧","vod_content":"简介"}]}"""
                    )) else empty
                override fun detail(id: String): TvShowDetail = TvShowDetail(
                    TvShow("s1", "三体", "", "全2集", "2024", "电视剧", "简介"),
                    listOf(TvLine("默认", listOf(TvEpisode(0, "第1集", "https://x.example/0.m3u8")))),
                )
            }
        }
        try {
            repo.configure(TvMaccmsParser.DEFAULT_ADDRESS, "bad-key")
            fail("wrong key accepted")
        } catch (e: TvDataException) {
            assertTrue(e.message!!.contains("接口地址和密钥"))
        }
        assertEquals("", repo.apiKey())
        assertFalse(prefs.contains(TvRepository.KEY_SECRET))

        val page = repo.configure(TvMaccmsParser.DEFAULT_ADDRESS, "good-key")
        assertEquals(1, page.shows.size)
        assertEquals("good-key", repo.apiKey())
        assertEquals("good-key", prefs.getString(TvRepository.KEY_SECRET, ""))
        assertEquals("https://zhuiju.dpdns.org/tv/{key}/api.php/provide/vod", repo.address())
        assertEquals("三体", repo.list(null, 1, "").shows[0].title)
        assertEquals("三体", repo.detail("s1").show.title)
    }

    @Test fun clientBuildsListDetailAndSearchQueriesAndRejectsBadPayloads() {
        var requested: String = ""
        val client = object : TvMaccmsClient(TvMaccmsParser.DEFAULT_ADDRESS, "k1") {
            override fun openConnection(url: URL): HttpURLConnection {
                requested = url.toString()
                return FakeConnection(
                    200,
                    """{"code":1,"page":2,"pagecount":3,"total":120,"list":[],"class":[{"type_id":1,"type_name":"电视剧"}]}"""
                )
            }
        }
        val page = client.list(1, 2, "三 体")
        assertEquals(2, page.page)
        assertEquals(3, page.pageCount)
        assertEquals(120, page.total)
        assertEquals("电视剧", page.categories[0].name)
        assertTrue(requested, requested.startsWith("https://zhuiju.dpdns.org/tv/k1/api.php/provide/vod?"))
        assertTrue(requested, requested.contains("ac=list"))
        assertTrue(requested, requested.contains("pg=2"))
        assertTrue(requested, requested.contains("t=1"))
        assertTrue(requested, requested.contains("wd="))

        val htmlClient = object : TvMaccmsClient(TvMaccmsParser.DEFAULT_ADDRESS, "k1") {
            override fun openConnection(url: URL): HttpURLConnection = FakeConnection(200, "<html>login</html>")
        }
        try { htmlClient.list(null, 1, ""); fail() } catch (e: TvDataException) {
            assertTrue(e.message!!.contains("未返回影视数据"))
        }

        val errorClient = object : TvMaccmsClient(TvMaccmsParser.DEFAULT_ADDRESS, "k1") {
            override fun openConnection(url: URL): HttpURLConnection = FakeConnection(200, """{"code":0,"msg":"密钥错误"}""")
        }
        try { errorClient.list(null, 1, ""); fail() } catch (e: TvDataException) {
            assertEquals("密钥错误", e.message)
        }

        val redirectClient = object : TvMaccmsClient(TvMaccmsParser.DEFAULT_ADDRESS, "k1") {
            override fun openConnection(url: URL): HttpURLConnection = FakeConnection(302, "")
        }
        try { redirectClient.list(null, 1, ""); fail() } catch (e: TvDataException) {
            assertTrue(e.message!!.contains("跳转"))
        }
    }

    @Test fun clientBuildsPerEpisodeLinesRequestAndParsesFullOptions() {
        var requested = ""
        val client = object : TvMaccmsClient(TvMaccmsParser.DEFAULT_ADDRESS, "k1") {
            override fun openConnection(url: URL): HttpURLConnection {
                requested = url.toString()
                return FakeConnection(200, """{"object":"lines","showId":"s 1","idx":3,"episodeNumber":4,"options":[
                    {"provider":"official-a","label":"1080P-官方S","lineKey":"official-a|1080P-官方S","group":"official","m3u8":"https://media.example/a.m3u8","playUrl":"https://zhuiju.dpdns.org/tv/k1/play/s%201/3/official-a%7C1080P-%E5%AE%98%E6%96%B9S.m3u8","originDefault":true},
                    {"provider":"hongniu","label":"红牛资源","lineKey":"hongniu|红牛资源","group":"normal","mp4":"https://media.example/b.mp4","playUrl":"https://zhuiju.dpdns.org/tv/k1/play/s%201/3/hongniu%7C%E7%BA%A2%E7%89%9B%E8%B5%84%E6%BA%90.mp4"},
                    {"provider":"bad","label":"坏线路","lineKey":"bad|坏线路","group":"normal","playUrl":"http://insecure.example/x.m3u8"}
                ]}""")
            }
        }
        val options = client.lines("s 1", 3)
        assertTrue(requested, requested.startsWith("https://zhuiju.dpdns.org/tv/k1/lines?show=s%201&ep=3"))
        assertEquals(2, options.size)
        assertEquals("1080P-官方S", options[0].label)
        assertEquals("official-a|1080P-官方S", options[0].lineKey)
        assertEquals("https://media.example/a.m3u8", options[0].m3u8)
        assertTrue(options[0].originDefault)
        assertEquals("https://media.example/b.mp4", options[1].mp4)
        assertFalse(options[1].originDefault)
    }

    @Test fun repositoryKeepsLocalHistoryProgressAndSpeedMemory() {
        val repo = TvRepository(prefs())
        assertEquals(TvMaccmsParser.DEFAULT_ADDRESS, repo.address())
        assertEquals("", repo.apiKey())
        try { repo.list(null, 1, ""); fail("missing key should fail") } catch (e: TvDataException) {
            assertTrue(e.message!!.contains("设置"))
        }

        val first = TvWatchRecord("s1", "三体", "https://img/p.jpg", "默认", 0, "第1集", 61_000L, 600_000L, 100L)
        repo.saveProgress(first)
        assertEquals(61_000L, repo.progressFor("s1", "默认", 0))
        assertEquals(1, repo.history().size)
        val updated = first.copy(line = "线路A", episodeIndex = 1, episodeLabel = "第2集", positionMs = 125_000L, updatedAt = 200L)
        repo.saveProgress(updated)
        assertEquals(1, repo.history().size)
        assertEquals("线路A", repo.history()[0].line)
        assertEquals(125_000L, repo.progressFor("s1", "线路A", 1))
        repo.saveProgress(updated.copy(showId = "s2", title = "其他", updatedAt = 300L))
        assertEquals(listOf("s2", "s1"), repo.history().map { it.showId })

        repo.clearProgress("s1", "线路A", 1)
        assertEquals(0L, repo.progressFor("s1", "线路A", 1))
        assertEquals(listOf("s2", "s1"), repo.history().map { it.showId })

        assertEquals(1f, repo.speed(), 0f)
        repo.saveSpeed(2.5f)
        assertEquals(2.5f, repo.speed(), 0f)
        repo.saveSpeed(9f)
        assertEquals(3f, repo.speed(), 0f)
        repo.saveSpeed(0.1f)
        assertEquals(1f, repo.speed(), 0f)
    }

    @Test fun progressMovesAcrossLineRenameAndMigratesOnlyMatchingLegacyKey() {
        val prefs = prefs()
        prefs.edit()
            .putString(TvRepository.KEY_HISTORY, """[{"showId":"s1","title":"三体","line":"当前线路","episodeIndex":2}]""")
            .putLong("progress:s1:当前线路:2", 177_000L)
            .putLong("progress:s1:其他线路:2", 299_000L)
            .commit()
        val repo = TvRepository(prefs)

        assertEquals(177_000L, repo.progressFor("s1", "已改名线路", 2))
        assertEquals(177_000L, prefs.getLong("progress:s1:2", -1L))
        assertFalse(prefs.contains("progress:s1:当前线路:2"))
        assertEquals(299_000L, prefs.getLong("progress:s1:其他线路:2", -1L))
    }

    @Test fun progressMigrationFallsBackToRequestedLineWhenHistoryLineKeyIsMissing() {
        val prefs = prefs()
        prefs.edit()
            .putString(TvRepository.KEY_HISTORY, """[{"showId":"s1","title":"三体","line":"历史线路","episodeIndex":2}]""")
            .putLong("progress:s1:调用方线路:2", 188_000L)
            .commit()
        val repo = TvRepository(prefs)

        assertEquals(188_000L, repo.progressFor("s1", "调用方线路", 2))
        assertEquals(188_000L, prefs.getLong("progress:s1:2", -1L))
        assertFalse(prefs.contains("progress:s1:调用方线路:2"))
    }

    @Test fun missingHistoryDoesNotGuessBetweenLegacyLineKeys() {
        val prefs = prefs()
        val repo = TvRepository(prefs)
        prefs.edit()
            .putLong("progress:s1:线路A:2", 177_000L)
            .putLong("progress:s1:线路B:2", 299_000L)
            .commit()

        assertEquals(0L, repo.progressFor("s1", "当前线路", 2))
        assertFalse(prefs.contains("progress:s1:2"))
        assertTrue(prefs.contains("progress:s1:线路A:2"))
        assertTrue(prefs.contains("progress:s1:线路B:2"))
    }

    @Test fun historyEvictsOldestOnFiftyFirstShowButKeepsRecentlyCompletedShow() {
        val repo = TvRepository(prefs())
        repeat(50) { index ->
            repo.saveProgress(TvWatchRecord("s$index", "剧$index", "", "线路", 0, "第1集", 1L, 2L, index.toLong()))
        }
        repo.saveProgress(TvWatchRecord("s0", "剧0", "", "线路", 1, "第2集", 2L, 2L, 100L, completed = true))

        repo.saveProgress(TvWatchRecord("s50", "新剧", "", "线路", 0, "第1集", 1L, 2L, 101L))

        val history = repo.history()
        assertEquals(50, history.size)
        assertFalse(history.any { it.showId == "s1" })
        assertTrue(history.any { it.showId == "s0" && it.completed })
        assertTrue(history.any { it.showId == "s50" })
    }

    @Test fun corruptedHistoryIsSafelyIgnored() {
        val prefs = prefs()
        prefs.edit().putString(TvRepository.KEY_HISTORY, "{bad").commit()
        assertTrue(TvRepository(prefs).history().isEmpty())
    }

    @Test fun repositoryMergesLoadedChineseInitialMatchesWithRemoteResultsAndClearsOnConfigure() {
        val prefs = prefs()
        prefs.edit().putString(TvRepository.KEY_SECRET, "key").commit()
        val calls = mutableListOf<String>()
        val sanTi = TvShow("s1", "三体", "", "", "", "电视剧", "", JSONObject().put("title", "三体"))
        val other = sanTi.copy(id = "s2", title = "ST特辑")
        val repo = TvRepository(prefs) { address, key ->
            object : TvMaccmsClient(address, key) {
                override fun list(typeId: Int?, page: Int, query: String): TvPage {
                    calls.add("$typeId/$page/$query")
                    val shows = when {
                        key == "new-key" -> listOf(other)
                        query.isBlank() -> listOf(sanTi)
                        else -> listOf(other)
                    }
                    return TvPage(shows, page, 2, 2, emptyList())
                }
            }
        }
        repo.list(1, 1, "")
        val first = repo.search("st", 1)
        assertEquals(listOf("s2", "s1"), first.shows.map { it.id })
        assertTrue(calls.contains("null/1/st"))
        assertEquals(listOf("s2"), repo.search("st", 2).shows.map { it.id })
        assertEquals(listOf("s2"), repo.search("不存在", 1).shows.map { it.id })
        repo.configure(TvMaccmsParser.DEFAULT_ADDRESS, "new-key")
        assertEquals(listOf("s2"), repo.search("st", 1).shows.map { it.id })
    }

    @Test fun builtInKeyLoadsCatalogWithoutManualSetup() {
        val prefs = prefs()
        val seen = mutableListOf<String>()
        val repo = TvRepository(prefs, builtInKey = "ab23cd45") { address, key ->
            seen.add(key)
            object : TvMaccmsClient(address, key) {
                override fun list(typeId: Int?, page: Int, query: String): TvPage = TvMaccmsParser.parsePage(
                    JSONObject("""{"code":1,"page":1,"pagecount":1,"total":1,"class":[{"type_id":1,"type_name":"电视剧"}],"list":[{"vod_id":"s1","vod_name":"三体","type_id":1,"type_name":"电视剧"}]}""")
                )
            }
        }
        val page = repo.list(null, 1, "")
        assertEquals("三体", page.shows[0].title)
        assertEquals(listOf("ab23cd45"), seen)
        assertEquals("ab23cd45", repo.apiKey())
        assertTrue(repo.usingBuiltInKey())
        assertEquals("已内置", repo.apiKeyField())
    }

    @Test fun softwareDecodingPreferenceIsRemembered() {
        val prefs = prefs()
        val repo = TvRepository(prefs)
        assertFalse(repo.softwareDecoding())
        repo.saveSoftwareDecoding(true)
        assertTrue(repo.softwareDecoding())
        val reopened = TvRepository(prefs)
        assertTrue(reopened.softwareDecoding())
        reopened.saveSoftwareDecoding(false)
        assertFalse(TvRepository(prefs).softwareDecoding())
    }

    @Test fun builtInKeyPreservesUppercaseHyphenAndUnderscoreWithoutMutation() {
        val prefs = prefs()
        val key = charArrayOf(65.toChar(), 98.toChar(), 45.toChar(), 67.toChar(), 95.toChar(), 100.toChar(), 95.toChar(), 69.toChar(), 57.toChar()).concatToString()
        val seen = mutableListOf<String>()
        val repo = TvRepository(prefs, builtInKey = key) { address, passedKey ->
            seen.add(passedKey)
            object : TvMaccmsClient(address, passedKey) { }
        }
        assertEquals(key, repo.apiKey())
        assertTrue(repo.usingBuiltInKey())
        assertEquals("已内置", repo.apiKeyField())
        assertEquals(listOf(key), seen)
    }

    @Test fun oldStoredKeyFallsBackToBuiltInAndCustomKeyCanOverrideIt() {
        val prefs = prefs()
        prefs.edit().putString(TvRepository.KEY_SECRET, "old-stored-key").commit()
        val fallback = TvRepository(prefs, builtInKey = "ab23cd45") { address, key ->
            object : TvMaccmsClient(address, key) { }
        }
        assertEquals("ab23cd45", fallback.apiKey())
        assertTrue(fallback.usingBuiltInKey())
        assertEquals("已内置", fallback.apiKeyField())

        val custom = TvRepository(prefs, builtInKey = "ab23cd45") { address, key ->
            object : TvMaccmsClient(address, key) {
                override fun list(typeId: Int?, page: Int, query: String): TvPage = TvMaccmsParser.parsePage(
                    JSONObject("""{"code":1,"page":1,"pagecount":1,"total":1,"class":[],"list":[{"vod_id":"s1","vod_name":"三体"}]}""")
                )
            }
        }
        custom.configure(TvMaccmsParser.DEFAULT_ADDRESS, "custom99")
        assertEquals("custom99", custom.apiKey())
        assertFalse(custom.usingBuiltInKey())
        assertEquals("custom99", custom.apiKeyField())
        assertEquals("custom99", prefs.getString(TvRepository.KEY_SECRET, ""))

        val reopened = TvRepository(prefs, builtInKey = "ab23cd45") { address, key ->
            object : TvMaccmsClient(address, key) { }
        }
        assertEquals("custom99", reopened.apiKey())
        assertFalse(reopened.usingBuiltInKey())
        assertEquals("custom99", reopened.apiKeyField())
    }

    @Test fun watchlistPersistsUniqueShowIdsAcrossRepositoryInstances() {
        val prefs = prefs()
        val repo = TvRepository(prefs)
        repo.saveWatchlist(listOf("show-a", "show-b", "show-a"))
        assertEquals(listOf("show-a", "show-b"), repo.watchlist())
        assertEquals(listOf("show-a", "show-b"), TvRepository(prefs).watchlist())
        repo.saveWatchlist(listOf("show-b"))
        assertEquals(listOf("show-b"), repo.watchlist())
    }

    @Test fun searchRanksExactPrefixInitialsAndDeduplicatesById() {
        val prefs = prefs()
        prefs.edit().putString(TvRepository.KEY_SECRET, "key").commit()
        val sanTi = TvShow("s1", "三体", "", "", "", "电视剧", "", JSONObject().put("title", "三体"))
        val sanTiPrefix = TvShow("s2", "三体前传", "", "", "", "电视剧", "", JSONObject().put("title", "三体前传"))
        val ljswr = TvShow("s3", "两京十五日", "", "", "", "电视剧", "", JSONObject().put("title", "两京十五日"))
        val other = TvShow("s4", "无关剧", "", "", "", "电视剧", "", JSONObject().put("title", "无关剧"))
        val repo = TvRepository(prefs) { address, key ->
            object : TvMaccmsClient(address, key) {
                override fun list(typeId: Int?, page: Int, query: String): TvPage = when {
                    query.isBlank() -> TvPage(listOf(sanTi, sanTiPrefix, ljswr), page, 1, 3, emptyList())
                    query == "三体" -> TvPage(listOf(other, sanTi, sanTiPrefix), page, 1, 3, emptyList())
                    else -> TvPage(listOf(other), page, 1, 1, emptyList())
                }
            }
        }
        repo.list(1, 1, "")
        val exact = repo.search("三体", 1)
        assertEquals(listOf("s1", "s2", "s4"), exact.shows.map { it.id })
        assertEquals(1, exact.shows.count { it.id == "s1" })
        assertEquals("两京十五日", repo.search("两京", 1).shows.first().title)
        assertEquals("两京十五日", repo.search("ljsw", 1).shows.first().title)
    }

    private class FakeConnection(private val status: Int, body: String) : HttpURLConnection(URL("https://zhuiju.dpdns.org/tv/k1/api.php/provide/vod")) {
        private val response = body.toByteArray(StandardCharsets.UTF_8)
        override fun getResponseCode(): Int = status
        override fun getInputStream(): InputStream = ByteArrayInputStream(response)
        override fun getErrorStream(): InputStream = ByteArrayInputStream(response)
        override fun disconnect() { }
        override fun usingProxy(): Boolean = false
        override fun connect() { }
    }
}
