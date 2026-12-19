package org.dpdns.zhuiju

import android.os.Build
import android.annotation.TargetApi
import org.json.JSONObject

/** 已修改：支持已加载片单的中文标题、拼音全拼及首字母检索。 */
internal object TvSearch {
    @JvmStatic fun matchesStatic(show: JSONObject, query: String): Boolean = matches(show, query)
    @JvmStatic fun categoryKeyStatic(category: String): String = when (category.lowercase()) {
        "tv", "series", "short_drama" -> "tv"
        "movie" -> "movie"
        "anime", "animation" -> "anime"
        "variety", "documentary" -> "variety"
        else -> category
    }

    fun initials(text: String): String {
        if (Build.VERSION.SDK_INT < 29) return text.filter { it.isLetterOrDigit() }.lowercase()
        return transliterate(text)
    }

    @TargetApi(29)
    private fun transliterate(text: String): String = try {
        val transliterator = android.icu.text.Transliterator.getInstance("Han-Latin; Latin-ASCII")
        transliterator.transliterate(text).lowercase().split(Regex("[^a-z0-9]+"))
            .filter { it.isNotBlank() }.joinToString("") { it.first().toString() }
    } catch (_: Exception) { text.filter { it.isLetterOrDigit() }.lowercase() }

    fun matches(show: JSONObject, query: String): Boolean {
        val q = query.trim().lowercase()
        if (q.isBlank()) return true
        val title = show.optString("title").ifBlank { show.optString("vod_name") }
        return title.lowercase().contains(q) || initials(title).contains(q)
    }
}
