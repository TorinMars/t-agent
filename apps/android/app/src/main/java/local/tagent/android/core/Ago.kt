package local.tagent.android.core

// How long ago, for the words "just now", "2 min ago", "3 h ago": [AgoUnit.NOW] under a minute, then whole minutes, then whole hours.
// Words.ago has the words. No android.* import: covered by UnreachableReasonTest.

enum class AgoUnit { NOW, MINUTES, HOURS }

data class Ago(val unit: AgoUnit, val count: Long) {
    companion object {
        fun of(ms: Long): Ago {
            val minutes = ms.coerceAtLeast(0L) / 60_000
            return when {
                minutes < 1 -> Ago(AgoUnit.NOW, 0)
                minutes < 60 -> Ago(AgoUnit.MINUTES, minutes)
                else -> Ago(AgoUnit.HOURS, minutes / 60)
            }
        }
    }
}
