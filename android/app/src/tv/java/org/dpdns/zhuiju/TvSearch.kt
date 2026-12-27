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
        return transliterateTokens(text).joinToString("") { it.first().toString() }
    }

    fun fullPinyin(text: String): String {
        if (Build.VERSION.SDK_INT < 29) return text.filter { it.isLetterOrDigit() }.lowercase()
        return transliterateTokens(text).joinToString("")
    }

    @TargetApi(29)
    private fun transliterateTokens(text: String): List<String> = try {
        val transliterator = android.icu.text.Transliterator.getInstance("Han-Latin; Latin-ASCII")
        transliterator.transliterate(text).lowercase().split(Regex("[^a-z0-9]+")).filter { it.isNotBlank() }
    } catch (_: Exception) { listOf(text.filter { it.isLetterOrDigit() }.lowercase()).filter { it.isNotBlank() } }

    /** 忽略大小写和空格：片名包含、首字母包含或全拼前缀任一命中。 */
    fun matches(show: JSONObject, query: String): Boolean {
        val q = query.lowercase().filterNot { it.isWhitespace() }
        if (q.isBlank()) return true
        val title = show.optString("title").ifBlank { show.optString("vod_name") }
        return title.lowercase().contains(q) || initials(title).contains(q) || fullPinyin(title).startsWith(q)
    }
}
