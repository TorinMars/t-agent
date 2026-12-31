package local.tagent.android.keyboard.core

/** Whether the key bubble may show: in a password field only where the system shows typed password characters. */
fun bubbleAllowed(secure: Boolean, showsPasswords: () -> Boolean): Boolean = !secure || showsPasswords()

/**
 * Whose key bubble is up and for how long still ("The key bubble" in docs/design/input.md). There is one: a new press takes it over, and what an
 * older key reports afterwards changes nothing.
 */
class BubbleHold {
    private var owner: Any? = null
    private var since = 0L

    fun show(key: Any, now: Long) {
        owner = key
        since = now
    }

    /** The finger of [key] lifted: how much longer the bubble stays, so that a very fast tap is still seen; null: it is not this key's. */
    fun lift(key: Any, now: Long): Long? = if (owner === key) (since + MIN_MS - now).coerceIn(0, MIN_MS) else null

    /** The touch or the key of [key] is gone. True: the bubble was its own and goes now. */
    fun remove(key: Any): Boolean {
        if (owner !== key) return false
        owner = null
        return true
    }

    companion object {
        const val MIN_MS = 70L
    }
}
