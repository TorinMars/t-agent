package local.tagent.android.keyboard.core

/** Whether holding the space bar starts voice input here ("Voice input" in docs/design/input.md). A missing permission does not count: the hold asks for it. */
fun voiceOffered(field: Field, switchedOn: Boolean): Boolean = switchedOn && !field.secure && !field.noLearning

/**
 * One finger on the space bar: a tap types a space, a hold speaks. A tap acts when the finger lifts, or as soon as another key goes down, so that
 * fast typing keeps its order.
 */
class SpacePress {
    enum class End { SPACE, VOICE_RELEASE, VOICE_CANCEL, NOTHING }

    private enum class State { UP, DOWN, VOICE }

    private var state = State.UP

    /** Voice input is being held: the finger's moves belong to it. */
    val speaking get() = state == State.VOICE

    fun down() {
        state = State.DOWN
    }

    /** The long-press time passed with the finger down. True: voice input starts now. Where it is not [offered] the press stays a tap. */
    fun held(offered: Boolean): Boolean {
        if (state != State.DOWN || !offered) return false
        state = State.VOICE
        return true
    }

    /** Another key went down. True: the space is typed now, before it. */
    fun otherKey(): Boolean {
        if (state != State.DOWN) return false
        state = State.UP
        return true
    }

    /** The finger is moving the cursor: no space, and no voice any more. False while voice input is held, which a drag never turns into this. */
    fun drag(): Boolean {
        if (state == State.VOICE) return false
        state = State.UP
        return true
    }

    /** The finger lifted, or the touch was taken away ([lifted] false). */
    fun end(lifted: Boolean): End {
        val was = state
        state = State.UP
        return when (was) {
            State.UP -> End.NOTHING
            State.DOWN -> if (lifted) End.SPACE else End.NOTHING
            State.VOICE -> if (lifted) End.VOICE_RELEASE else End.VOICE_CANCEL
        }
    }
}
