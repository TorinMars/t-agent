package local.tagent.android.core

/**
 * What the Bluetooth battery screen lists ("Which devices are seen" in docs/design/android-bluetooth-battery.md): the connected devices, the paired ones
 * that are not connected, and which devices a fresh look takes out. Pure. A "connected" answer is null when the phone does not say.
 */
object BluetoothDevices {
    data class Connected(val address: String, val name: String, val level: Int?)

    data class Paired(val address: String, val name: String, val connected: Boolean?)

    enum class PairedHeading {
        /** The phone answered for every paired device: those in the group are not connected. */
        NOT_CONNECTED,

        /** It did not: the group is just "paired". */
        UNTOLD,
    }

    data class Lists(val connected: List<Connected>, val paired: List<Paired>, val heading: PairedHeading, val levelCaption: Boolean)

    /** [seen] is what the monitor holds as connected, [paired] every paired device. A device shows in one group only. */
    fun lists(seen: List<Connected>, paired: List<Paired>): Lists {
        val known = seen.map { it.address }.toSet()
        val others = paired.filter { it.address !in known }
        val connected = seen + others.filter { it.connected == true }.map { Connected(it.address, it.name, null) }
        return Lists(
            connected,
            others.filter { it.connected != true },
            if (paired.any { it.connected == null }) PairedHeading.UNTOLD else PairedHeading.NOT_CONNECTED,
            connected.any { it.level == null },
        )
    }

    /**
     * The devices of [seen] that a fresh look takes out: not found connected by another way ([here]) and answered "not connected". No answer never
     * removes a device.
     */
    fun gone(seen: Collection<String>, here: Set<String>, answer: (String) -> Boolean?): List<String> =
        seen.filter { it !in here && answer(it) == false }
}
