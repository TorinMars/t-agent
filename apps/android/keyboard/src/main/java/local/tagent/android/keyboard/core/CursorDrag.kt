package local.tagent.android.keyboard.core

/**
 * What a finger that went down on a letter or the space bar turns into ("Moving the cursor" in docs/design/input.md). The first direction past its
 * threshold wins and stays for the whole touch: up is the swipe for a symbol (where [swipes]), sideways moves the cursor. Distances are in dp from
 * where the finger went down.
 */
class CursorDrag(private val swipes: Boolean) {
    enum class Way { NONE, UP, SIDE }

    var way = Way.NONE
        private set

    // Where the last step was taken.
    private var anchor = 0f

    fun down() {
        way = Way.NONE
    }

    /** The cursor steps (negative: left) this move of the finger adds. */
    fun move(sideDp: Float, upDp: Float): Int {
        if (way == Way.NONE) {
            if (swipes && swipedUp(sideDp, upDp)) way = Way.UP
            else if (kotlin.math.abs(sideDp) >= START_DP && kotlin.math.abs(sideDp) > kotlin.math.abs(upDp)) {
                way = Way.SIDE
                anchor = if (sideDp > 0) START_DP else -START_DP
            }
        }
        if (way != Way.SIDE) return 0
        val steps = ((sideDp - anchor) / STEP_DP).toInt()
        anchor += steps * STEP_DP
        return steps
    }

    companion object {
        /** Clearly more than the jitter of a tap. */
        const val START_DP = 24f
        const val STEP_DP = 10f
    }
}
