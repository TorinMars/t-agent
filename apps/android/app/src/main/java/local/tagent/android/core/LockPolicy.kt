package local.tagent.android.core

// When the app lock covers the page. Pure rule, covered by the unit tests.

object LockPolicy {
    /** How long the app may stay in the background before it asks for the phone's lock again. */
    const val LOCK_AFTER_BACKGROUND_MS: Long = 5 * 60 * 1000

    /** The cover is up at launch whenever the lock is on. */
    fun locksAtLaunch(enabled: Boolean): Boolean = enabled

    /**
     * The cover is up when the app returns after five minutes or more in the background. A missing time (an app that never recorded one)
     * or a clock that went back locks as well: the safe side.
     */
    fun locksOnReturn(enabled: Boolean, backgroundedAtMs: Long?, nowMs: Long): Boolean {
        if (!enabled) return false
        if (backgroundedAtMs == null) return true
        val away = nowMs - backgroundedAtMs
        return away < 0 || away >= LOCK_AFTER_BACKGROUND_MS
    }
}
