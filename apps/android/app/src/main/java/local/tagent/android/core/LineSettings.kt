package local.tagent.android.core

import kotlin.math.roundToInt

// The settings the line adds to the ball's ("The pull from the line (rules)" in docs/design/android-floating-ball.md), kept in the same per-device file
// ([FloatBallSettings.PREFS]) with the same key prefix. Per device on purpose, like the ball's other settings: the inset answers this phone's system
// (whether it honours the Back-gesture exclusion), the distances this person's thumb on this screen, and the home a place on this screen; none is about the
// person's work, so none is synced ("One experience on every device and engine" in AGENTS.md). Pure, no android.* import (LineSettingsTest.kt).

/** One adjustable length of the line, in dp: its stored key, default, range and step (so a slider never meets a value it cannot show). */
enum class LineSize(val key: String, val default: Int, val min: Int, val max: Int, val step: Int) {
    /**
     * How far inside the screen's edge the line and its touch box sit, for a phone whose system ignores the Back-gesture exclusion: 0 (at the edge,
     * as before) to 24 dp, the system's own Back zone being about 24 dp wide.
     */
    INSET("tagent.floatball.lineInset", 0, 0, 24, 2),

    /** The long pull sideways, one value for the left and the right line (only the way into the screen counts from a line); replaces `longLeft` and `longRight`. */
    LONG_SIDE("tagent.floatball.longSide", 72, 32, 160, 8),

    /** The long pull up and down: the keys of the free ball's four-way distances, so a stored value is kept. */
    LONG_UP("tagent.floatball.longUp", 72, 32, 160, 8),
    LONG_DOWN("tagent.floatball.longDown", 72, 32, 160, 8);

    /** [dp] made valid: inside the range, on the step. */
    fun fit(dp: Int): Int = min + ((dp.coerceIn(min, max) - min).toFloat() / step).roundToInt() * step

    /** The stored text as a valid value; missing or not a whole number: the default. */
    fun parse(text: String?): Int = text?.trim()?.toIntOrNull()?.let { fit(it) } ?: default
}

/** The long-pull distances of the three ways, in dp. */
data class PullDistances(val sideways: Int, val up: Int, val down: Int) {
    /** The distance of [way] (left and right are the sideways one). */
    fun of(way: Region): Int = when (way) {
        Region.LEFT, Region.RIGHT -> sideways
        Region.UP -> up
        Region.DOWN -> down
    }

    companion object {
        val DEFAULT = PullDistances(LineSize.LONG_SIDE.default, LineSize.LONG_UP.default, LineSize.LONG_DOWN.default)
    }
}

/**
 * The line's settings over the ball's key-value file. Reads migrate older values once and leave the file in the new form: the free ball's home becomes an
 * edge ([home], [migrationNoticeDue]) and the two sideways distances become one ([pullDistances]); both are idempotent, so a second read changes nothing.
 */
class LineSettings(private val store: KeyValueStore) {
    /**
     * The line's home. A stored home of the free ball ([LineHome.migrate]: x strictly between 0 and 1) is snapped to its edge here, the first time it is
     * read, rewritten as that edge and flags the one-time notice ([migrationNoticeDue]); a missing or damaged text is the fresh install's [LineHome.DEFAULT].
     */
    var home: LineHome
        get() {
            val raw = store.getString(FloatBallSettings.KEY_HOME)
            val read = LineHome.migrate(raw)
            if (read.wasFree) {
                store.putString(FloatBallSettings.KEY_HOME, read.home.encode())
                store.putBoolean(KEY_MIGRATED, true)
            }
            return read.home
        }
        set(value) = store.putString(FloatBallSettings.KEY_HOME, value.encode())

    /** The one-time notice "The ball is now a line" is due: set when a free ball was snapped to an edge, until [clearMigrationNotice]. */
    val migrationNoticeDue: Boolean get() = store.getBoolean(KEY_MIGRATED, false)

    /** The notice was shown: it is not due again (the home stays an edge, so it is never flagged a second time). */
    fun clearMigrationNotice() = store.remove(KEY_MIGRATED)

    /** One adjustable length in dp: the stored one made valid, or the default ([migrateSideways] first). */
    fun size(size: LineSize): Int {
        if (size == LineSize.LONG_SIDE) migrateSideways()
        return size.parse(store.getString(size.key))
    }

    /** Stores [dp] (made valid); the default is stored as no key, so it follows a later change of the default. */
    fun setSize(size: LineSize, dp: Int) {
        val value = size.fit(dp)
        if (value == size.default) store.remove(size.key) else store.putString(size.key, value.toString())
    }

    /** The line's inset in dp, 0 to 24 ([LineSize.INSET]). */
    var inset: Int
        get() = size(LineSize.INSET)
        set(value) = setSize(LineSize.INSET, value)

    /** The long-pull distances, read at each touch. */
    val pullDistances: PullDistances
        get() = PullDistances(size(LineSize.LONG_SIDE), size(LineSize.LONG_UP), size(LineSize.LONG_DOWN))

    /** "Reset to defaults" of the inset and the distances (the old left and right keys go too, so they cannot come back as the sideways value). */
    fun resetSizes() {
        for (size in LineSize.entries) store.remove(size.key)
        store.remove(OLD_LONG_LEFT)
        store.remove(OLD_LONG_RIGHT)
    }

    /**
     * The four-way ball had a long distance for the left and one for the right; from a line only the way into the screen counts, so one value serves
     * both. While the new key is missing and an old one is stored, the new value is the larger of the two old ones (an old one that is not stored counts
     * as its default); then the old keys are removed. Does nothing once the new key exists or when no old key is stored.
     */
    private fun migrateSideways() {
        if (store.getString(LineSize.LONG_SIDE.key) != null) return
        val left = store.getString(OLD_LONG_LEFT)
        val right = store.getString(OLD_LONG_RIGHT)
        if (left == null && right == null) return
        setSize(LineSize.LONG_SIDE, maxOf(LineSize.LONG_SIDE.parse(left), LineSize.LONG_SIDE.parse(right)))
        store.remove(OLD_LONG_LEFT)
        store.remove(OLD_LONG_RIGHT)
    }

    companion object {
        /** Set (true) when a free ball was snapped to an edge and its one-time notice is not shown yet; absent otherwise. */
        const val KEY_MIGRATED = "tagent.floatball.lineMigrated"

        /**
         * The keys of the free ball's long swipe to the left and to the right, read only to migrate them into [LineSize.LONG_SIDE] and then removed. A
         * stored one is made valid with the sideways pull's range and step, which were theirs (32 to 160, step 8, default 72).
         */
        const val OLD_LONG_LEFT = "tagent.floatball.longLeft"
        const val OLD_LONG_RIGHT = "tagent.floatball.longRight"
    }
}
