package org.dpdns.zhuiju

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.testTag
import org.json.JSONArray
import org.json.JSONObject

/** Netflix 上架标识规则：全部读后端算好的 netflix 字段（基于 TMDB id），TV 端不做片名匹配。 */
internal object TvNetflixRules {
    private val ORDER = listOf("HK" to "香港", "TW" to "台湾", "SG" to "新加坡", "KR" to "韩国", "US" to "美国")

    fun regions(show: TvShow): List<String> {
        val arr = show.raw.optJSONObject("netflix")?.optJSONArray("regions") ?: return emptyList()
        val present = mutableSetOf<String>()
        for (i in 0 until arr.length()) {
            val code = arr.optString(i, "").trim().uppercase()
            if (code.isNotEmpty()) present.add(code)
        }
        return ORDER.map { it.first }.filter { it in present }
    }

    fun regionNames(show: TvShow): List<String> = regions(show).mapNotNull { code -> ORDER.firstOrNull { it.first == code }?.second }

    fun original(show: TvShow): Boolean = show.raw.optJSONObject("netflix")?.optBoolean("original", false) == true

    fun hasBadge(show: TvShow): Boolean = regions(show).isNotEmpty() || original(show)

    fun badgeText(show: TvShow): String = if (original(show)) "N 自制" else "N"

    fun detailLine(show: TvShow): String {
        val names = regionNames(show)
        if (names.isNotEmpty()) return "Netflix：${names.joinToString(" · ")}"
        return if (original(show)) "Netflix：自制" else ""
    }

    fun netflixJson(regions: List<String>, original: Boolean): JSONObject = JSONObject()
        .put("regions", JSONArray(regions))
        .put("original", original)
}

@Composable
internal fun TvNetflixBadgeTag(text: String, modifier: Modifier = Modifier) {
    Box(
        modifier
            .clip(RoundedCornerShape(4.dp))
            .background(Color(0xFFE50914))
            .padding(horizontal = 5.dp, vertical = 2.dp)
            .testTag("nf-badge"),
    ) {
        Text(text, color = Color.White, style = TvHboTheme.Caption, fontWeight = FontWeight.Bold, maxLines = 1)
    }
}

internal data class TvNetflixItem(
    val rank: Int,
    val inLibrary: Boolean,
    val showId: String,
    val title: String,
    val poster: String,
    val netflixRegions: List<String>,
    val netflixOriginal: Boolean,
) {
    /** 片库没有时返回 null：绝不拿外部条目去开别的片。 */
    fun toShowOrNull(): TvShow? {
        if (!inLibrary || showId.isBlank() || title.isBlank()) return null
        return TvShow(
            id = showId,
            title = title,
            poster = poster,
            remarks = "",
            year = "",
            category = "",
            synopsis = "",
            raw = JSONObject().put("netflix", TvNetflixRules.netflixJson(netflixRegions, netflixOriginal)),
        )
    }
}

internal data class TvNetflixTop10(
    val available: Boolean = false,
    val periodLabel: String = "",
    val weekStart: String = "",
    val weekEnd: String = "",
    val lists: Map<String, Map<String, List<TvNetflixItem>>> = emptyMap(),
) {
    fun items(region: String, mediaType: String): List<TvNetflixItem> = lists[region]?.get(mediaType).orEmpty()
}
