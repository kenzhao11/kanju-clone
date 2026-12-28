package org.dpdns.zhuiju

import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder

internal data class TvCategory(val id: Int, val name: String)

internal data class TvShow(
    val id: String,
    val title: String,
    val poster: String,
    val remarks: String,
    val year: String,
    val category: String,
    val synopsis: String,
    val raw: JSONObject = JSONObject(),
    val backdrop: String = "",
)

internal data class TvEpisode(val index: Int, val label: String, val url: String)

internal data class TvLine(
    val name: String,
    val episodes: List<TvEpisode>,
    val lineKey: String = name,
    val originDefault: Boolean = false,
)

/** Worker /tv/<key>/lines 返回的完整线路（含该集现成播放地址与原始 label 线路标识）。 */
internal data class TvLineOption(
    val label: String,
    val lineKey: String,
    val group: String,
    val playUrl: String,
    val m3u8: String? = null,
    val mp4: String? = null,
    val originDefault: Boolean = false,
)

internal data class TvShowDetail(val show: TvShow, val lines: List<TvLine>)

/** 仅本机持久化的收藏记录（不存账号、不同步）。 */
internal data class TvFavorite(
    val showId: String,
    val title: String,
    val poster: String,
    val savedAt: Long,
)

internal data class TvPage(
    val shows: List<TvShow>,
    val page: Int,
    val pageCount: Int,
    val total: Int,
    val categories: List<TvCategory>,
    val limit: Int = 0,
    /** 服务端原始返回条数（不含本地拼音补全），供「加载更多」显隐判断。 */
    val serverShowsCount: Int = shows.size,
)

internal data class TvWatchRecord(
    val showId: String,
    val title: String,
    val poster: String,
    val line: String,
    val episodeIndex: Int,
    val episodeLabel: String,
    val positionMs: Long,
    val durationMs: Long,
    val updatedAt: Long,
    val completed: Boolean = false,
) {
    fun asShow(): TvShow = TvShow(showId, title, poster, episodeLabel, "", "", episodeLabel)
}

internal class TvDataException(message: String) : Exception(message)

internal const val BUILT_IN_KEY_LABEL = "已内置"

/** 账号/进度同步使用的服务根地址：跟随当前接口地址的 https 源站，非法时回退默认站。 */
internal fun tvApiBaseFromAddress(address: String): String = try {
    val uri = URI(address.trim())
    if (uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrBlank()) "https://${uri.host.lowercase()}"
    else "https://zhuiju.dpdns.org"
} catch (_: Exception) { "https://zhuiju.dpdns.org" }

/** 苹果CMS v10 接口地址、返回内容解析与片源校验；纯逻辑，便于单测。 */
internal object TvMaccmsParser {
    const val DEFAULT_ADDRESS = "https://zhuiju.dpdns.org/tv/{key}/api.php/provide/vod"
    const val API_SUFFIX = "/api.php/provide/vod"

    private fun enc(value: String): String =
        URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    fun buildApiUrl(address: String, key: String): String {
        val raw = address.trim()
        if (raw.isEmpty()) throw IllegalArgumentException("请填写苹果CMS接口地址")
        val placeholder = raw.contains("{key}")
        val secret = key.trim()
        if (placeholder && secret.isEmpty()) throw IllegalArgumentException("请填写密钥")
        val filled = if (placeholder) raw.replace("{key}", enc(secret)) else raw
        val uri = try { URI(filled) } catch (_: Exception) { throw IllegalArgumentException("接口地址格式错误") }
        if (!"https".equals(uri.scheme, ignoreCase = true) || uri.host == null || uri.userInfo != null ||
            uri.rawQuery != null || uri.fragment != null) {
            throw IllegalArgumentException("请输入 HTTPS 苹果CMS接口地址，不含账号、查询参数或片段")
        }
        if (uri.port != -1 && uri.port != 443) throw IllegalArgumentException("接口地址仅支持默认 HTTPS 端口")
        var path = uri.rawPath ?: ""
        val trimmedPath = path.trimEnd('/')
        when {
            trimmedPath.isEmpty() -> {
                if (secret.isEmpty()) throw IllegalArgumentException("请填写密钥")
                path = "/tv/${enc(secret)}$API_SUFFIX"
            }
            trimmedPath.endsWith("/tv") -> {
                if (secret.isEmpty()) throw IllegalArgumentException("请填写密钥")
                path = "$trimmedPath/${enc(secret)}$API_SUFFIX"
            }
            path == API_SUFFIX && secret.isNotEmpty() -> path = "/tv/${enc(secret)}$API_SUFFIX"
            !path.endsWith(API_SUFFIX) -> throw IllegalArgumentException("接口地址需以 $API_SUFFIX 结尾，或使用 {key} 占位")
        }
        return "https://${uri.host.lowercase()}$path"
    }

    fun parseNetflixTop10(json: JSONObject): TvNetflixTop10 {
        val period = json.optJSONObject("period")
        val weekStart = period?.optString("weekStart", "").orEmpty()
        val weekEnd = period?.optString("weekEnd", "").orEmpty()
        val label = period?.optString("label", "").orEmpty().ifBlank {
            if (weekStart.isNotBlank() && weekEnd.isNotBlank()) "$weekStart 至 $weekEnd" else ""
        }
        val root = json.optJSONObject("lists") ?: JSONObject()
        val lists = linkedMapOf<String, Map<String, List<TvNetflixItem>>>()
        for (region in listOf("GLOBAL", "HK", "TW", "SG", "KR", "US")) {
            val rObj = root.optJSONObject(region) ?: JSONObject()
            val byType = linkedMapOf<String, List<TvNetflixItem>>()
            for (mt in listOf("movie", "tv")) {
                val arr = rObj.optJSONArray(mt) ?: JSONArray()
                val items = ArrayList<TvNetflixItem>()
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    var showId = o.optString("showId", "").trim()
                    if (showId == "null") showId = ""
                    var poster = o.optString("poster", "").trim()
                    if (poster == "null") poster = ""
                    val inLib = o.optBoolean("inLibrary", false) && showId.isNotBlank()
                    val nf = o.optJSONObject("netflix")
                    val regionList = ArrayList<String>()
                    nf?.optJSONArray("regions")?.let { ra ->
                        for (j in 0 until ra.length()) regionList.add(ra.optString(j, ""))
                    }
                    items.add(
                        TvNetflixItem(
                            rank = o.optInt("rank", i + 1).let { if (it > 0) it else i + 1 },
                            inLibrary = inLib,
                            showId = if (inLib) showId else "",
                            title = o.optString("title", "").trim().let { t -> if (t == "null") "" else t },
                            poster = poster,
                            netflixRegions = regionList,
                            netflixOriginal = nf?.optBoolean("original", false) == true,
                        )
                    )
                }
                byType[mt] = items
            }
            lists[region] = byType
        }
        return TvNetflixTop10(
            available = json.optBoolean("available", true) && weekStart.isNotBlank(),
            periodLabel = label,
            weekStart = weekStart,
            weekEnd = weekEnd,
            lists = lists,
        )
    }

    fun parseShow(obj: JSONObject): TvShow {
        val typeName = obj.optString("type_name").trim()
        val category = typeName.ifBlank {
            when (obj.optInt("type_id", 0)) {
                1 -> "电视剧"; 2 -> "电影"; 3 -> "动漫"; 4 -> "综艺"; else -> ""
            }
        }
        return TvShow(
            id = obj.optString("vod_id").trim(),
            title = obj.optString("vod_name").trim().ifBlank { "未命名影视" },
            poster = obj.optString("vod_pic").trim(),
            remarks = obj.optString("vod_remarks").trim(),
            year = obj.optString("vod_year").trim(),
            category = category,
            synopsis = obj.optString("vod_content").trim(),
            raw = obj,
            backdrop = obj.optString("vod_pic_slide").trim(),
        )
    }

    fun parsePage(json: JSONObject): TvPage {
        val code = json.optInt("code", 1)
        if (code != 1) throw TvDataException(json.optString("msg").ifBlank { "接口返回错误（code=$code）" })
        val items = json.optJSONArray("list")
        val shows = ArrayList<TvShow>()
        if (items != null) for (i in 0 until items.length()) {
            items.optJSONObject(i)?.let { shows.add(parseShow(it)) }
        }
        val categories = ArrayList<TvCategory>()
        json.optJSONArray("class")?.let { arr ->
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val name = item.optString("type_name").trim()
                if (name.isNotEmpty()) categories.add(TvCategory(item.optInt("type_id", 0), name))
            }
        }
        return TvPage(
            shows = shows,
            page = json.optInt("page", 1).coerceAtLeast(1),
            pageCount = json.optInt("pagecount", 0).coerceAtLeast(0),
            total = json.optInt("total", 0).coerceAtLeast(0),
            categories = categories,
            limit = json.optInt("limit", 0).coerceAtLeast(0),
        )
    }

    /** 线路名按 $$$ 切分，选集按 # 切分，每项用第一个 $ 拆成「集名$地址」。 */
    fun parseLines(playFrom: String, playUrl: String): List<TvLine> {
        if (playUrl.isBlank()) return emptyList()
        val fromParts = if (playFrom.isBlank()) emptyList() else playFrom.split("$$$")
        val urlParts = playUrl.split("$$$")
        val lines = ArrayList<TvLine>()
        urlParts.forEachIndexed { lineIdx, block ->
            val episodes = ArrayList<TvEpisode>()
            block.split("#").forEach { entry ->
                val cut = entry.indexOf('$')
                if (cut <= 0) return@forEach
                val label = entry.substring(0, cut).trim().ifBlank { "第${episodes.size + 1}集" }
                val url = entry.substring(cut + 1).trim()
                if (url.isNotEmpty()) {
                    val fromUrl = Regex("/play/[^/]+/(\\d+)/[^/]+\\.(?:m3u8|mp4)(?:$|[?#])", RegexOption.IGNORE_CASE)
                        .find(url)?.groupValues?.getOrNull(1)?.toIntOrNull()
                    episodes.add(TvEpisode(fromUrl ?: episodes.size, label, url))
                }
            }
            if (episodes.isNotEmpty()) {
                val name = fromParts.getOrNull(lineIdx)?.trim().orEmpty().ifBlank { "线路${lineIdx + 1}" }
                lines.add(TvLine(name, episodes))
            }
        }
        return lines
    }

    fun parseDetail(json: JSONObject, id: String): TvShowDetail? {
        val code = json.optInt("code", 1)
        if (code != 1) throw TvDataException(json.optString("msg").ifBlank { "接口返回错误（code=$code）" })
        val arr = json.optJSONArray("list") ?: return null
        var picked: JSONObject? = null
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            if (picked == null || item.optString("vod_id") == id) picked = item
            if (item.optString("vod_id") == id) break
        }
        val obj = picked ?: return null
        val show = parseShow(obj)
        val lines = parseLines(obj.optString("vod_play_from"), obj.optString("vod_play_url"))
        return TvShowDetail(show, lines)
    }

    fun parseLineOptions(json: JSONObject): List<TvLineOption> {
        val arr = json.optJSONArray("options") ?: return emptyList()
        val out = ArrayList<TvLineOption>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val label = o.optString("label").trim()
            val key = o.optString("lineKey").trim()
            val rawPlayUrl = o.optString("playUrl").trim()
            if (label.isEmpty() || key.isEmpty() || rawPlayUrl.isEmpty()) continue
            val playUrl = try { validatePlayUrl(rawPlayUrl) } catch (_: Exception) { continue }
            out.add(
                TvLineOption(
                    label = label,
                    lineKey = key,
                    group = o.optString("group").trim(),
                    playUrl = playUrl,
                    m3u8 = o.optString("m3u8").trim().takeIf { it.isNotEmpty() },
                    mp4 = o.optString("mp4").trim().takeIf { it.isNotEmpty() },
                    originDefault = o.optBoolean("originDefault", false),
                )
            )
        }
        return out
    }

    fun isHls(url: String): Boolean {
        val path = try { URI(url).path ?: url } catch (_: Exception) { url }
        return path.endsWith(".m3u8", ignoreCase = true)
    }

    /** 校验 vod_play_url 里的播放地址：只接受 HTTPS、无账号信息。 */
    fun validatePlayUrl(url: String): String {
        val uri = try { URI(url.trim()) } catch (_: Exception) { throw TvDataException("片源地址格式错误") }
        if (!"https".equals(uri.scheme, ignoreCase = true) || uri.host == null || uri.userInfo != null) {
            throw TvDataException("片源地址无效或不安全，请换一条线路")
        }
        val path = uri.path.orEmpty()
        if (!path.endsWith(".m3u8", true) && !path.endsWith(".mp4", true)) {
            throw TvDataException("不支持该片源格式，请切换线路")
        }
        return uri.toString()
    }
}

/** 苹果CMS v10 /provide/vod 客户端：ac=list 列表与搜索，ac=detail 详情与线路/选集。 */
internal open class TvMaccmsClient(address: String, key: String) {
    val apiUrl: String = TvMaccmsParser.buildApiUrl(address, key)

    protected open fun openConnection(url: URL): HttpURLConnection =
        (url.openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = 12_000
            readTimeout = 25_000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("User-Agent", "ZhuijuTV/0.2.0")
        }

    private fun encodeParams(params: List<Pair<String, String>>): String =
        params.joinToString("&") { (k, v) ->
            URLEncoder.encode(k, "UTF-8") + "=" + URLEncoder.encode(v, "UTF-8")
        }

    fun request(params: List<Pair<String, String>>): JSONObject =
        requestUrl(URL(apiUrl + "?" + encodeParams(params)))

    internal fun linesEndpoint(showId: String, episodeIndex: Int): String {
        val base = apiUrl.removeSuffix(TvMaccmsParser.API_SUFFIX)
        return "$base/lines?show=${
            URLEncoder.encode(showId, "UTF-8").replace("+", "%20")
        }&ep=$episodeIndex"
    }

    open fun lines(showId: String, episodeIndex: Int): List<TvLineOption> =
        TvMaccmsParser.parseLineOptions(requestUrl(URL(linesEndpoint(showId, episodeIndex))))

    private fun requestUrl(url: URL): JSONObject {
        val connection = openConnection(url)
        try {
            connection.requestMethod = "GET"
            val status = connection.responseCode
            if (status in 300..399) throw TvDataException("接口返回跳转，请检查接口地址")
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val raw = if (stream == null) "" else {
                val bytes = ByteArrayOutputStream()
                stream.use { input ->
                    val buffer = ByteArray(8192)
                    while (true) {
                        val count = input.read(buffer)
                        if (count == -1) break
                        if (bytes.size() + count > 8 * 1024 * 1024) throw TvDataException("接口响应过大，请检查接口地址")
                        bytes.write(buffer, 0, count)
                    }
                }
                bytes.toString("UTF-8")
            }
            val json = try { JSONObject(raw) } catch (_: Exception) {
                throw TvDataException("接口未返回影视数据，请检查接口地址或密钥")
            }
            if (status >= 400) {
                throw TvDataException(json.optString("msg").ifBlank { "请求失败（$status）" })
            }
            val code = json.optInt("code", 1)
            if (code != 1) throw TvDataException(json.optString("msg").ifBlank { "接口返回错误（code=$code）" })
            return json
        } finally {
            connection.disconnect()
        }
    }

    open fun list(typeId: Int?, page: Int, query: String): TvPage {
        val params = ArrayList<Pair<String, String>>()
        params.add("ac" to "list")
        params.add("pg" to page.coerceAtLeast(1).toString())
        if (typeId != null) params.add("t" to typeId.toString())
        if (query.isNotBlank()) params.add("wd" to query.trim())
        return TvMaccmsParser.parsePage(request(params))
    }

    open fun detail(id: String): TvShowDetail {
        val json = request(listOf("ac" to "detail", "ids" to id))
        return TvMaccmsParser.parseDetail(json, id) ?: throw TvDataException("未找到该影视")
    }

    open fun netflixTop10(): TvNetflixTop10 {
        val base = apiUrl.removeSuffix(TvMaccmsParser.API_SUFFIX)
        return TvMaccmsParser.parseNetflixTop10(requestUrl(URL("$base/netflix/top10")))
    }
}

/** 页面只依赖这个数据层接口：远端苹果CMS + 本地续播/历史/倍速记忆。 */
internal interface TvDataSource {
    fun address(): String
    fun apiKey(): String
    /** 当前使用的是否是构建内置密钥（用户未手动保存过自定义密钥）。 */
    fun usingBuiltInKey(): Boolean = false
    /** 设置页密钥框显示内容：使用内置时为「已内置」，不直接回显密钥。 */
    fun apiKeyField(): String = if (usingBuiltInKey()) BUILT_IN_KEY_LABEL else apiKey()
    fun list(typeId: Int?, page: Int, query: String): TvPage
    fun search(query: String, page: Int): TvPage = search(query, page, null)
    fun search(query: String, page: Int, typeId: Int?): TvPage = list(typeId, page, query)
    fun detail(id: String): TvShowDetail
    /** Netflix 官方周榜（后端 D1 缓存，TV 端不直连 TMDB）；旧测试假数据源默认空。 */
    fun netflixTop10(): TvNetflixTop10 = TvNetflixTop10()
    /** 按当前集拉取 Worker 现场解析的完整线路列表；失败抛出由界面退回详情线路。 */
    fun lines(showId: String, episodeIndex: Int): List<TvLineOption> = emptyList()
    /** 后台预热解析该播放地址（默认线路/下一集），结果由服务端缓存；失败不影响界面。 */
    fun prefetch(url: String) {}
    fun configure(address: String, key: String): TvPage
    fun history(): List<TvWatchRecord>
    fun progressFor(showId: String, line: String, episodeIndex: Int): Long
    fun saveProgress(record: TvWatchRecord)
    fun clearProgress(showId: String, line: String, episodeIndex: Int)
    fun speed(): Float
    fun saveSpeed(speed: Float)
    /** 影片最后一次播放所用线路名，用于详情页线路标签同步。 */
    fun lastLine(showId: String): String? = null
    fun saveLastLine(showId: String, line: String) {}
    /** 本机收藏（按收藏时间新的在前）。 */
    fun favorites(): List<TvFavorite> = emptyList()
    fun isFavorite(showId: String): Boolean = false
    /** 切换收藏，返回切换后是否已收藏。 */
    fun toggleFavorite(showId: String, title: String, poster: String): Boolean = false
    /** 软解开关（默认硬解 MediaCodec）。 */
    fun softwareDecoding(): Boolean = false
    fun saveSoftwareDecoding(enabled: Boolean) {}
}

internal class TvRepository(
    private val prefs: SharedPreferences,
    builtInKey: String = "",
    private val clientFactory: (String, String) -> TvMaccmsClient = { address, key -> TvMaccmsClient(address, key) },
) : TvDataSource {
    private val lock = Any()
    private val catalogLock = Any()
    private val catalog = LinkedHashMap<String, TvShow>()
    private val builtIn: String = builtInKey.trim()
    private val storedKey: String = prefs.getString(KEY_SECRET, "")?.trim().orEmpty()
    private val customSaved: Boolean = prefs.getBoolean(KEY_CUSTOM, false)

    @Volatile private var usingBuiltIn: Boolean = builtIn.isNotEmpty() && (!customSaved || storedKey.isEmpty())

    @Volatile private var addressValue: String =
        if (usingBuiltIn) TvMaccmsParser.DEFAULT_ADDRESS
        else (prefs.getString(KEY_ADDRESS, TvMaccmsParser.DEFAULT_ADDRESS) ?: TvMaccmsParser.DEFAULT_ADDRESS)

    @Volatile private var keyValue: String = if (usingBuiltIn) builtIn else storedKey

    @Volatile private var client: TvMaccmsClient? = try {
        if (keyValue.isBlank()) null else clientFactory(addressValue, keyValue)
    } catch (_: Exception) { null }

    override fun address(): String = addressValue
    override fun apiKey(): String = keyValue
    override fun usingBuiltInKey(): Boolean = usingBuiltIn

    private fun requireClient(): TvMaccmsClient =
        client ?: throw TvDataException("请先在设置中填写接口地址和密钥")

    override fun list(typeId: Int?, page: Int, query: String): TvPage = requireClient().list(typeId, page, query).also { result ->
        if (query.isBlank()) synchronized(catalogLock) {
            result.shows.forEach { catalog[it.id] = it }
        }
    }

    override fun search(query: String, page: Int, typeId: Int?): TvPage {
        val q = query.trim()
        val remote = requireClient().list(typeId, page, q)
        if (q.isBlank()) return remote
        val localMatches = synchronized(catalogLock) {
            catalog.values.filter { show ->
                (typeId == null || matchesType(show, typeId)) && TvSearch.matches(show.raw, q)
            }
        }
        // 顺序契约：服务端结果在前（保持服务端顺序），本地匹配在后，按 id 去重。
        val combined = LinkedHashMap<String, TvShow>()
        remote.shows.forEach { if (!combined.containsKey(it.id)) combined[it.id] = it }
        if (page == 1) localMatches.forEach { if (!combined.containsKey(it.id)) combined[it.id] = it }
        return remote.copy(shows = combined.values.toList(), serverShowsCount = remote.shows.size)
    }

    private fun matchesType(show: TvShow, typeId: Int): Boolean {
        val rawId = show.raw.optInt("type_id", -1)
        if (rawId > 0) return rawId == typeId
        return when (typeId) {
            1 -> show.category == "电视剧"
            2 -> show.category == "电影"
            3 -> show.category == "动漫"
            4 -> show.category == "综艺"
            else -> true
        }
    }

    override fun detail(id: String): TvShowDetail = requireClient().detail(id).also {
        synchronized(catalogLock) { catalog[id] = it.show }
    }

    override fun netflixTop10(): TvNetflixTop10 = requireClient().netflixTop10()

    override fun lines(showId: String, episodeIndex: Int): List<TvLineOption> =
        requireClient().lines(showId, episodeIndex)

    override fun prefetch(url: String) {
        try {
            val target = TvMaccmsParser.validatePlayUrl(url)
            val connection = URL(target).openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = true
                connection.connectTimeout = 12_000
                connection.readTimeout = 15_000
                connection.setRequestProperty("User-Agent", "ZhuijuTV/0.2.0")
                connection.requestMethod = "GET"
                connection.connect()
                val stream = if (connection.responseCode in 200..399) connection.inputStream else connection.errorStream
                stream?.use { it.read() }
            } finally {
                connection.disconnect()
            }
        } catch (_: Exception) { }
    }

    override fun configure(address: String, key: String): TvPage {
        val cleanAddress = address.trim()
        val requestedKey = key.trim()
        val useBuiltIn = builtIn.isNotEmpty() &&
            (requestedKey.isEmpty() || requestedKey == BUILT_IN_KEY_LABEL || requestedKey == builtIn)
        val effectiveKey = if (useBuiltIn) builtIn else requestedKey
        val candidate = clientFactory(cleanAddress, effectiveKey)
        val page = candidate.list(null, 1, "")
        if (page.shows.isEmpty() && page.categories.isEmpty()) {
            throw TvDataException("未获取到内容，请检查接口地址和密钥")
        }
        val editor = prefs.edit().putString(KEY_ADDRESS, cleanAddress)
        if (useBuiltIn) {
            editor.putBoolean(KEY_CUSTOM, false)
        } else {
            editor.putString(KEY_SECRET, effectiveKey).putBoolean(KEY_CUSTOM, true)
        }
        editor.apply()
        addressValue = cleanAddress
        keyValue = effectiveKey
        usingBuiltIn = useBuiltIn
        client = candidate
        synchronized(catalogLock) { catalog.clear(); page.shows.forEach { catalog[it.id] = it } }
        return page
    }

    private fun progressKey(showId: String, episodeIndex: Int) = "progress:$showId:$episodeIndex"
    private fun legacyProgressKey(showId: String, line: String, episodeIndex: Int) = "progress:$showId:$line:$episodeIndex"

    override fun progressFor(showId: String, line: String, episodeIndex: Int): Long = synchronized(lock) {
        val key = progressKey(showId, episodeIndex)
        if (prefs.contains(key)) return@synchronized prefs.getLong(key, 0L)
        val historyLine = readHistory().firstOrNull { it.showId == showId && it.episodeIndex == episodeIndex }?.line
        val legacy = listOfNotNull(historyLine, line)
            .filter { it.isNotBlank() }
            .distinct()
            .asSequence()
            .map { legacyProgressKey(showId, it, episodeIndex) }
            .firstOrNull { prefs.contains(it) } ?: return@synchronized 0L
        val oldValue = try { prefs.getLong(legacy, 0L) } catch (_: Exception) { 0L }
        prefs.edit().putLong(key, oldValue).remove(legacy).apply()
        oldValue
    }

    override fun history(): List<TvWatchRecord> = synchronized(lock) { readHistory() }

    private fun readHistory(): List<TvWatchRecord> {
        val raw = prefs.getString(KEY_HISTORY, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (_: Exception) { return emptyList() }
        val list = ArrayList<TvWatchRecord>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val showId = o.optString("showId")
            if (showId.isBlank()) continue
            list.add(
                TvWatchRecord(
                    showId = showId,
                    title = o.optString("title"),
                    poster = o.optString("poster"),
                    line = o.optString("line"),
                    episodeIndex = o.optInt("episodeIndex", -1),
                    episodeLabel = o.optString("episodeLabel"),
                    positionMs = o.optLong("positionMs", 0L),
                    durationMs = o.optLong("durationMs", 0L),
                    updatedAt = o.optLong("updatedAt", 0L),
                    completed = o.optBoolean("completed", false),
                )
            )
        }
        return list.sortedByDescending { it.updatedAt }
    }

    private fun writeHistory(list: List<TvWatchRecord>) {
        val arr = JSONArray()
        list.take(50).forEach { r ->
            arr.put(
                JSONObject()
                    .put("showId", r.showId).put("title", r.title).put("poster", r.poster)
                    .put("line", r.line).put("episodeIndex", r.episodeIndex).put("episodeLabel", r.episodeLabel)
                    .put("positionMs", r.positionMs).put("durationMs", r.durationMs).put("updatedAt", r.updatedAt).put("completed", r.completed)
            )
        }
        prefs.edit().putString(KEY_HISTORY, arr.toString()).apply()
    }

    override fun saveProgress(record: TvWatchRecord) {
        if (record.showId.isBlank() || record.episodeIndex < 0) return
        synchronized(lock) {
            prefs.edit().putLong(progressKey(record.showId, record.episodeIndex), record.positionMs).apply()
            val updated = ArrayList<TvWatchRecord>()
            updated.add(record)
            readHistory().filterTo(updated) { it.showId != record.showId }
            writeHistory(updated.sortedByDescending { it.updatedAt })
        }
    }

    override fun clearProgress(showId: String, line: String, episodeIndex: Int) {
        synchronized(lock) {
            prefs.edit().remove(progressKey(showId, episodeIndex)).apply()
        }
    }

    override fun speed(): Float = prefs.getFloat(KEY_SPEED, 1f).coerceIn(1f, 3f)

    override fun saveSpeed(speed: Float) {
        prefs.edit().putFloat(KEY_SPEED, speed.coerceIn(1f, 3f)).apply()
    }

    override fun lastLine(showId: String): String? = prefs.getString("lastLine:$showId", null)?.takeIf { it.isNotBlank() }

    override fun saveLastLine(showId: String, line: String) {
        if (showId.isBlank() || line.isBlank()) return
        prefs.edit().putString("lastLine:$showId", line).apply()
    }

    override fun favorites(): List<TvFavorite> = synchronized(lock) { readFavorites() }

    override fun isFavorite(showId: String): Boolean =
        showId.isNotBlank() && readFavorites().any { it.showId == showId }

    override fun toggleFavorite(showId: String, title: String, poster: String): Boolean = synchronized(lock) {
        if (showId.isBlank()) return@synchronized false
        val current = readFavorites()
        val exists = current.any { it.showId == showId }
        val updated = if (exists) current.filterNot { it.showId == showId }
            else listOf(TvFavorite(showId, title, poster, System.currentTimeMillis())) + current
        writeFavorites(updated)
        !exists
    }

    private fun readFavorites(): List<TvFavorite> {
        val raw = prefs.getString(KEY_FAVORITES, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (_: Exception) { return emptyList() }
        val out = ArrayList<TvFavorite>()
        val seen = HashSet<String>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optString("showId").trim()
            if (id.isEmpty() || !seen.add(id)) continue
            out.add(TvFavorite(id, o.optString("title"), o.optString("poster"), o.optLong("savedAt", 0L)))
        }
        return out.sortedByDescending { it.savedAt }
    }

    private fun writeFavorites(list: List<TvFavorite>) {
        val arr = JSONArray()
        list.sortedByDescending { it.savedAt }.forEach { f ->
            arr.put(JSONObject().put("showId", f.showId).put("title", f.title).put("poster", f.poster).put("savedAt", f.savedAt))
        }
        prefs.edit().putString(KEY_FAVORITES, arr.toString()).apply()
    }

    override fun softwareDecoding(): Boolean = prefs.getBoolean(KEY_SOFTWARE_DECODING, false)

    override fun saveSoftwareDecoding(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_SOFTWARE_DECODING, enabled).apply()
    }

    companion object {
        const val KEY_ADDRESS = "apiAddress"
        const val KEY_SECRET = "apiKey"
        const val KEY_CUSTOM = "apiKeyCustom"
        const val KEY_HISTORY = "watchHistory"
        const val KEY_SPEED = "playbackSpeed"
        const val KEY_SOFTWARE_DECODING = "softwareDecoding"
        const val KEY_FAVORITES = "tvFavorites"
        const val KEY_HARDWARE_DECODING_DEFAULT_MIGRATED = "hardwareDecodingDefaultMigratedV120"

        /** Runs before TvRepository or PlaybackCoordinator reads the persisted decode preference. */
        fun migrateSoftwareDecodingToHardwareByDefault(prefs: SharedPreferences) {
            if (prefs.getBoolean(KEY_HARDWARE_DECODING_DEFAULT_MIGRATED, false)) return
            prefs.edit()
                .putBoolean(KEY_SOFTWARE_DECODING, false)
                .putBoolean(KEY_HARDWARE_DECODING_DEFAULT_MIGRATED, true)
                .commit()
        }
    }
}
