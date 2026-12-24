package local.tagent.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Handler
import android.os.SystemClock
import local.tagent.android.core.TapPass

/** Whether the last tap the floating line tried to pass on was refused by the system, in this process's memory only (App settings reads it). */
object TapPassOutcome {
    @Volatile
    var refused = false
}

/**
 * Performs the person's tap on the line once more on the window below ("Passing a tap to the app below" in docs/design/android-line-tap-through.md): the
 * line's window stops taking touches ([touchable]), after [TapPass.SETTLE_MS] one single tap is dispatched at the point the person tapped, and the window
 * takes touches again when the system answers, or after [TapPass.SAFETY_MS] without an answer. This is the only gesture the floating line performs:
 * [tap] is private and takes a point, nothing else (test/android-app.test.js checks that no other code of the line dispatches a gesture).
 */
class TapPasser(private val service: AccessibilityService, private val handler: Handler, private val touchable: (Boolean) -> Unit) {
    /** True from the moment the window stops taking touches until it takes them again; touches it still receives meanwhile are not the person's to act on. */
    var passing = false
        private set

    /** When the last pass ended (uptime): a touch that began before it is the performed tap, or one made during the pass. */
    var endedAt = 0L
        private set

    /** Counts the passes, so an answer that comes late does not end a newer one. */
    private var turn = 0
    private var point = 0f to 0f

    private val dispatch = Runnable { tap(point.first, point.second, turn) }
    private val safety = Runnable { done(turn) }

    fun pass(x: Float, y: Float) {
        if (passing) return
        passing = true
        turn++
        point = x to y
        touchable(false)
        handler.postDelayed(dispatch, TapPass.SETTLE_MS)
        handler.postDelayed(safety, TapPass.SAFETY_MS)
    }

    /** The line's window goes (hidden, the screen locked, the service stopping): nothing more is performed. */
    fun reset() {
        if (!passing) return
        done(turn)
    }

    private fun tap(x: Float, y: Float, mine: Int) {
        val path = Path().apply { moveTo(x.coerceAtLeast(0f), y.coerceAtLeast(0f)) }
        val answer = object : AccessibilityService.GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) {
                TapPassOutcome.refused = false
                done(mine)
            }

            override fun onCancelled(gestureDescription: GestureDescription?) {
                TapPassOutcome.refused = true
                done(mine)
            }
        }
        val sent = try {
            val one = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, TapPass.TAP_MS)).build()
            service.dispatchGesture(one, answer, handler)
        } catch (e: RuntimeException) {
            false
        }
        if (!sent) {
            TapPassOutcome.refused = true
            done(mine)
        }
    }

    private fun done(mine: Int) {
        if (!passing || mine != turn) return
        passing = false
        endedAt = SystemClock.uptimeMillis()
        handler.removeCallbacks(dispatch)
        handler.removeCallbacks(safety)
        touchable(true)
    }
}
