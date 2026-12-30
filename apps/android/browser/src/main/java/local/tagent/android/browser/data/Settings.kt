package local.tagent.android.browser.data

import android.content.Context
import local.tagent.android.browser.core.searchTemplate

class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("tagent_browser", Context.MODE_PRIVATE)

    var searchEngine: String
        get() = prefs.getString("searchEngine", "google")!!
        set(value) = prefs.edit().putString("searchEngine", value).apply()

    var customSearch: String
        get() = prefs.getString("customSearch", "")!!
        set(value) = prefs.edit().putString("customSearch", value).apply()

    val searchTemplate: String get() = searchTemplate(searchEngine, customSearch)
}
