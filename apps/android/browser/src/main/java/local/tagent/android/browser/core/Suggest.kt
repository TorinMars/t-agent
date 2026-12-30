package local.tagent.android.browser.core

/** One row under the address bar. Only bookmarks and history of this phone: nothing is sent anywhere before the person presses Go. */
data class Suggestion(val url: String, val title: String, val bookmark: Boolean)

private fun rank(query: String, item: Suggestion): Int {
    val bare = item.url.lowercase().replace(Regex("^https?://(www\\.)?"), "")
    return when {
        bare.startsWith(query) -> 0
        bare.split('/', '?', '#', limit = 2)[0].contains(query) -> 1
        item.title.lowercase().startsWith(query) -> 2
        else -> 3
    }
}

/** A bookmark comes before a history entry of the same rank, and an address is listed once. */
fun suggest(text: String, bookmarks: List<Suggestion>, history: List<Suggestion>, limit: Int = 6): List<Suggestion> {
    val query = text.trim().lowercase()
    if (query.isEmpty()) return emptyList()
    return (bookmarks + history).distinctBy { it.url.removeSuffix("/") }.sortedBy { rank(query, it) }.take(limit)
}
