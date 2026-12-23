package local.tagent.android.core

/**
 * The rule of the Bluetooth battery reminder ("The rule" in docs/design/android-bluetooth-battery.md): when a connected device's level asks for a
 * notification, and the reading of the battery reports hands-free devices send. Pure: levels, times and stored state come in, a decision goes out.
 * Times are wall-clock milliseconds (they are stored).
 */
object BluetoothBattery {
    val THRESHOLDS = listOf(30, 20, 10)
    const val DEFAULT_THRESHOLD = 20

    /** A device that is charged this far above the threshold is reminded again the next time it runs low. */
    const val CHARGED_MARGIN = 5

    /** A device back after this long away is reminded again. */
    const val AWAY_MILLIS = 10 * 60_000L

    /** The level often arrives after the connection: nothing is said before this much time has passed. */
    const val SETTLE_MILLIS = 5_000L

    fun threshold(stored: String?): Int = stored?.toIntOrNull()?.takeIf { it in THRESHOLDS } ?: DEFAULT_THRESHOLD

    /** The second, last step under the threshold. */
    fun secondStep(threshold: Int): Int = if (threshold > 10) 10 else 5

    fun valid(level: Int?): Boolean = level != null && level in 0..100

    /** The lowest part that is known (several readings of one device), or null. */
    fun lowestKnown(levels: List<Int?>): Int? = levels.filterNotNull().filter { it in 0..100 }.minOrNull()

    /** What is remembered of one device: the steps already said (0 none, 1 the threshold, 2 the last one) and since when it is away. */
    data class State(val reminded: Int = 0, val awaySince: Long? = null) {
        fun encode(): String = "$reminded,${awaySince ?: ""}"

        companion object {
            fun decode(text: String?): State {
                val parts = text?.split(',') ?: return State()
                val reminded = parts.getOrNull(0)?.toIntOrNull()?.takeIf { it in 0..2 } ?: return State()
                return State(reminded, parts.getOrNull(1)?.toLongOrNull())
            }
        }
    }

    enum class Action {
        /** Say it, with sound. */
        REMIND,

        /** Nothing new to say: a notification that is showing gets the new number, silently. */
        UPDATE,

        /** The device is above the threshold: the notification goes. */
        CLEAR,

        /** The level says nothing. */
        NONE,
    }

    data class Decision(val state: State, val action: Action)

    fun decide(state: State, level: Int?, threshold: Int): Decision {
        if (level == null || !valid(level)) return Decision(state, Action.NONE)
        if (level >= threshold + CHARGED_MARGIN) return Decision(state.copy(reminded = 0), Action.CLEAR)
        if (level > threshold) return Decision(state, Action.CLEAR)
        val step = if (level <= secondStep(threshold)) 2 else 1
        return if (step > state.reminded) Decision(state.copy(reminded = step), Action.REMIND) else Decision(state, Action.UPDATE)
    }

    fun connected(state: State, now: Long): State {
        val since = state.awaySince ?: return state
        return State(if (now - since >= AWAY_MILLIS) 0 else state.reminded, null)
    }

    fun disconnected(state: State, now: Long): State = state.copy(awaySince = state.awaySince ?: now)

    /** How long a level of a device connected at [connectedAt] still waits before it is looked at. */
    fun settleWait(connectedAt: Long, now: Long): Long = (connectedAt + SETTLE_MILLIS - now).coerceIn(0, SETTLE_MILLIS)

    // ---- The reports of hands-free devices (BluetoothHeadset.ACTION_VENDOR_SPECIFIC_HEADSET_EVENT) ----

    /** Company ids of the two reports that carry a battery level: Apple (+IPHONEACCEV) and Plantronics (+XEVENT). */
    val VENDOR_COMPANY_IDS = listOf(76, 85)

    /** BluetoothHeadset.AT_CMD_TYPE_SET: only a "set" command carries values. */
    const val AT_SET = 2

    private const val APPLE_BATTERY_KEY = 1

    /**
     * The level in percent a vendor report tells, or null. [args] are the values as Android splits them (numbers as Int, the rest as String):
     * `+IPHONEACCEV=<pairs>,<key>,<value>,...` with key 1 the battery in tenths (0 to 9), and `+XEVENT=BATTERY,<level>,<levels>,<minutes>,<charging>`.
     * Neither report names a part of the device. The arithmetic is the one of Android's own Bluetooth stack.
     */
    fun vendorLevel(command: String?, type: Int, args: List<Any?>): Int? {
        if (type != AT_SET) return null
        return when (command) {
            "+IPHONEACCEV" -> appleLevel(args)
            "+XEVENT" -> plantronicsLevel(args)
            else -> null
        }
    }

    private fun appleLevel(args: List<Any?>): Int? {
        val pairs = args.firstOrNull() as? Int ?: return null
        if (pairs !in 1..32 || args.size != pairs * 2 + 1) return null
        return lowestKnown((0 until pairs).map { i ->
            val value = args[2 * i + 2] as? Int
            if (args[2 * i + 1] != APPLE_BATTERY_KEY || value == null || value !in 0..9) null else (value + 1) * 10
        })
    }

    private fun plantronicsLevel(args: List<Any?>): Int? {
        if (args.size != 5 || args[0] != "BATTERY") return null
        val level = args[1] as? Int ?: return null
        val levels = args[2] as? Int ?: return null
        if (level < 0 || levels <= 1 || level >= levels) return null
        return level * 100 / (levels - 1)
    }
}
