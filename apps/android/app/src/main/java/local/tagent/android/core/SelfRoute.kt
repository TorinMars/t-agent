package local.tagent.android.core

/**
 * Whether T-Agent itself stays outside the tunnel on this phone ("T-Agent outside on this phone" in docs/design/android-vpn.md), kept apart from Android so the
 * JVM tests can check it. T-Agent is an app like any other in the choice of apps, and its core hands each of its sockets to the app to be taken out of the
 * tunnel ("The protect socket"). On a phone where those sockets still get no answer, the core ends with [CoreProtect.EXIT_NOT_OUTSIDE] (or says so in its log
 * when the start runs out of time); the service then starts the VPN once more with T-Agent outside, as it always was before v2.229, and remembers that for
 * this phone and this version of the app, until the person taps "Try again" on the VPN screen.
 */
object SelfRoute {
    /** Whether the remembered choice holds: it was made by this version of the app (a new version tries T-Agent inside again). */
    fun remembered(savedVersion: Long?, currentVersion: Long): Boolean = savedVersion != null && savedVersion == currentVersion

    /** Whether the Builder's lists put `own` in the tunnel (an allow list carries only the apps on it; otherwise every app except the disallowed ones). */
    fun inside(scope: VpnApps.Scope, own: String): Boolean = if (scope.allowed.isNotEmpty()) own in scope.allowed else own !in scope.disallowed

    /** The Builder's lists with `own` outside. An allow list that held only `own` becomes empty: the VPN then does not start, no other app being chosen. */
    fun outside(scope: VpnApps.Scope, own: String): VpnApps.Scope = when {
        scope.allowed.isNotEmpty() -> (scope.allowed - own).let { rest -> VpnApps.Scope(rest, emptyList(), rest.isEmpty()) }
        own in scope.disallowed -> scope
        else -> scope.copy(disallowed = (scope.disallowed + own).sorted())
    }

    /**
     * Whether a run of the core that ended (`exitCode`) or did not answer in time (`exitCode` null; `log` is the end of its log) is started again with T-Agent
     * outside. Only when T-Agent was inside, so a run that already kept it outside never does it again (no loop), and only for the core's own verdict: its exit
     * code, or, when it is still running, its log line about a protected connection without an answer (in the log of this run only, and not when a protected
     * connection connected after it). Any other failure (a bad profile, a download that failed with an answer) stays a failure.
     */
    fun fallBack(selfInside: Boolean, exitCode: Int?, log: String): Boolean = when {
        !selfInside -> false
        exitCode != null -> exitCode == CoreProtect.EXIT_NOT_OUTSIDE
        else -> UNANSWERED.containsMatchIn(log) && !WORKS.containsMatchIn(log)
    }

    private val WORKS = Regex("protect: protected connections work")
    private val UNANSWERED = Regex("protect: (a protected connection to \\S+ got no answer|protected connections get no answer)")
}
