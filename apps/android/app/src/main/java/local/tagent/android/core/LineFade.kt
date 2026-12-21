package local.tagent.android.core

/**
 * How bright the edge line is: full while it is new, touched or has just changed state, [DIM_ALPHA] once it has rested for [IDLE_MS], and not drawn at all
 * while the ball is out (the line's window stays for the touch stream of the running gesture). The fall takes [FADE_MS]; the rise is at once. Pure, so
 * the rule is tested (LineFadeTest); the service only applies it. No android.* import.
 */
object LineFade {
    /** The line rests this long (since the last touch or change of state) before it fades. */
    const val IDLE_MS = 3000L

    /** The fade from full to [DIM_ALPHA] takes this long (at once with the system's animations off). */
    const val FADE_MS = 300L
    const val DIM_ALPHA = 0.35f

    /** The opacity the line should have at [nowMs]: [lastActiveMs] is the later of the last touch and the last change of state (or the time it was shown). */
    fun target(lastActiveMs: Long, nowMs: Long, touching: Boolean, ballOut: Boolean): Float = when {
        ballOut -> 0f
        touching -> 1f
        nowMs - lastActiveMs >= IDLE_MS -> DIM_ALPHA
        else -> 1f
    }

    /** The time left until the fade starts, or null when no timer is needed (a finger is on the line or the ball is out; a dimmed line needs none either). */
    fun fadeDelayMs(lastActiveMs: Long, nowMs: Long, touching: Boolean, ballOut: Boolean): Long? {
        if (touching || ballOut) return null
        val left = IDLE_MS - (nowMs - lastActiveMs)
        return if (left > 0) left else null
    }
}
