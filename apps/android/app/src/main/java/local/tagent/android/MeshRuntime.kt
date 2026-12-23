package local.tagent.android

import android.os.Handler
import android.os.Looper

/** What the private network's tunnel is doing now, for its screen ([MeshVpnService] writes it, [MeshActivity] reads it). In memory only: a restarted app starts with the tunnel off. */
object MeshRuntime {
    enum class Status { OFF, STARTING, UP, STOPPING }

    private val main = Handler(Looper.getMainLooper())

    @Volatile var status: Status = Status.OFF
        private set

    /** The code of why the last start or run ended badly (core/Mesh.kt MeshReason), or null. */
    @Volatile var problem: String? = null
        private set
    @Volatile var lastHandshakeSec: Long = 0
        private set
    @Volatile var rxBytes: Long = 0
        private set
    @Volatile var txBytes: Long = 0
        private set

    /** The tunnel that is up was started by a restore, without the person. */
    @Volatile var restored = false

    /** Seconds since 1970 of the last use of the tunnel (its start, the last packet through it, the last wake): the idle time counts from here. */
    @Volatile var lastActivitySec: Long = 0
        private set

    /** Called on the main thread when anything above changes. */
    @Volatile var listener: (() -> Unit)? = null

    val up: Boolean get() = status == Status.UP
    val running: Boolean get() = status != Status.OFF

    private fun changed() { main.post { listener?.invoke() } }

    fun set(value: Status, problem: String? = null) {
        status = value
        this.problem = problem
        if (value == Status.OFF) { lastHandshakeSec = 0; rxBytes = 0; txBytes = 0; restored = false }
        changed()
    }

    fun touch(nowSec: Long = System.currentTimeMillis() / 1000) { if (nowSec > lastActivitySec) lastActivitySec = nowSec }

    fun update(handshakeSec: Long, rx: Long, tx: Long, trafficSec: Long) {
        lastHandshakeSec = handshakeSec
        rxBytes = rx
        txBytes = tx
        touch(trafficSec)
        changed()
    }
}
