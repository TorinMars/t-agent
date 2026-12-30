package local.tagent.android.keyboard.voice

/** The system's audio focus, as [SoundHold] needs it. */
interface FocusPort {
    /** Asks for transient focus: players pause. False when the system refuses (a call). */
    fun request(): Boolean

    fun abandon()
}

/**
 * Other sound makes way while the microphone records ("Other sound while the microphone records" in docs/design/input.md). One request at a time: taking
 * twice asks once, giving back without holding does nothing, and a refused request is asked again the next time. Main thread only.
 */
class SoundHold(private val port: FocusPort) {
    private var held = false

    fun take() {
        if (!held) held = port.request()
    }

    fun give() {
        if (!held) return
        held = false
        port.abandon()
    }
}
