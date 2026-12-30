package local.tagent.android.browser.core

import java.net.URLEncoder

/** A search engine of the list; `%s` is where the words go. The same list as main/search-engines.js of the desktop app. */
data class SearchEngine(val id: String, val name: String, val template: String)

val SEARCH_ENGINES = listOf(
    SearchEngine("google", "Google", "https://www.google.com/search?q=%s"),
    SearchEngine("bing", "Bing", "https://www.bing.com/search?q=%s"),
    SearchEngine("baidu", "Baidu", "https://www.baidu.com/s?wd=%s"),
    SearchEngine("duckduckgo", "DuckDuckGo", "https://duckduckgo.com/?q=%s"),
)
const val CUSTOM_ENGINE = "custom"

fun searchTemplate(engine: String, custom: String): String =
    if (engine == CUSTOM_ENGINE && isValidTemplate(custom)) custom.trim()
    else (SEARCH_ENGINES.firstOrNull { it.id == engine } ?: SEARCH_ENGINES[0]).template

/** http or https, `%s` after the host, no user name or password. */
fun isValidTemplate(value: String): Boolean {
    val text = value.trim()
    if (text.length > 2000 || !isWebUrl(text.replace("%s", "x"))) return false
    val afterHost = text.substringAfter("//")
    val authority = afterHost.split('/', '?', '#', limit = 2)[0]
    return !authority.contains('@') && !authority.contains("%s") && afterHost.substring(authority.length).contains("%s")
}

fun searchAddress(template: String, words: String): String =
    template.replace("%s", URLEncoder.encode(words, "UTF-8").replace("+", "%20"))
