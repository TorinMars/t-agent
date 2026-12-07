package local.tagent.android.core

// Is one app version newer than another ("2.214.0" against "2.213.1")? Pure, covered by the unit tests.

object VersionCompare {
    /** The numbers of a version such as "2.213.0" (a leading "v" and a suffix after "-" or "+" are ignored); null when it is not one. */
    fun parts(version: String?): List<Int>? {
        if (version == null) return null
        var text = version.trim().removePrefix("v").removePrefix("V")
        val cut = text.indexOfFirst { it == '-' || it == '+' }
        if (cut >= 0) text = text.substring(0, cut)
        if (text.isEmpty()) return null
        val pieces = text.split('.')
        if (pieces.size > 4) return null
        val numbers = ArrayList<Int>()
        for (piece in pieces) {
            if (piece.isEmpty() || piece.length > 9 || !piece.all { it in '0'..'9' }) return null
            numbers.add(piece.toInt())
        }
        return numbers
    }

    /** Negative, zero or positive like compareTo; null when either is not a version. A missing part counts as 0. */
    fun compare(a: String?, b: String?): Int? {
        val first = parts(a) ?: return null
        val second = parts(b) ?: return null
        for (i in 0 until Math.max(first.size, second.size)) {
            val x = first.getOrElse(i) { 0 }
            val y = second.getOrElse(i) { 0 }
            if (x != y) return x.compareTo(y)
        }
        return 0
    }

    /** True only when [candidate] is a higher version than [current]; false when either is not a version. */
    fun isNewer(candidate: String?, current: String?): Boolean = (compare(candidate, current) ?: 0) > 0
}
