package local.tagent.browser.data

import android.content.Context
import local.tagent.browser.core.searchTemplate

class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var searchEngine: String
        get() = prefs.getString("searchEngine", "google")!!
        set(value) = prefs.edit().putString("searchEngine", value).apply()

    var customSearch: String
        get() = prefs.getString("customSearch", "")!!
        set(value) = prefs.edit().putString("customSearch", value).apply()

    val searchTemplate: String get() = searchTemplate(searchEngine, customSearch)
}
