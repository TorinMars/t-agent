package local.tagent.android.browser.core

import java.util.Calendar
import java.util.TimeZone

/** The number of local calendar days from [time] to [now]: 0 is today, 1 is yesterday. */
fun daysAgo(time: Long, now: Long, zone: TimeZone = TimeZone.getDefault()): Int {
    fun day(value: Long): Long {
        val local = Calendar.getInstance(zone).apply { timeInMillis = value }
        val utc = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(local.get(Calendar.YEAR), local.get(Calendar.MONTH), local.get(Calendar.DAY_OF_MONTH))
        }
        return utc.timeInMillis / 86_400_000L
    }
    return (day(now) - day(time)).toInt()
}

/** Two characters for the tile of a page: of its name, else of its host. */
fun tileText(title: String, url: String): String {
    val source = title.ifBlank { hostOf(url) }.filter { it.isLetterOrDigit() }
    return source.take(2).replaceFirstChar { it.uppercase() }.ifEmpty { "?" }
}
