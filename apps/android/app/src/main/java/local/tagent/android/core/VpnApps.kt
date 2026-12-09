package local.tagent.android.core

/**
 * Which apps the VPN carries ("The apps the VPN carries" in docs/design/android-vpn.md). The choice is `{ mode, packages }`, kept on the engine (shared by every device and
 * phone) and in a copy on this phone; this file holds its rules and the translation into what the VpnService's Builder takes. T-Agent's own package is never
 * in the list and is always outside the tunnel: the core is a process of this app, and its own sockets must reach the network directly. Android does not allow
 * allowed and disallowed apps in the same Builder, so in "only these apps" mode the app is outside the tunnel simply by not being allowed.
 */
object VpnApps {
    const val MAX_PACKAGES = 500
    private val PACKAGE = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")

    enum class Mode(val wire: String) {
        ALL("all"), ALLOW("allow"), DENY("deny");

        companion object {
            fun of(wire: String?): Mode? = values().firstOrNull { it.wire == wire }
        }
    }

    /** The packages are sorted and without repeats; the list never holds the own package. */
    data class Selection(val mode: Mode, val packages: List<String>) {
        companion object {
            val DEFAULT = Selection(Mode.ALL, emptyList())
        }
    }

    fun isPackageName(text: String): Boolean = text.length <= 255 && PACKAGE.matches(text)

    /** A selection from a list: bad names dropped, sorted, without repeats, without the own package, cut at [MAX_PACKAGES]. */
    fun selection(mode: Mode, packages: Collection<String>, own: String): Selection =
        Selection(mode, packages.filter { it != own && isPackageName(it) }.toSortedSet().take(MAX_PACKAGES))

    /** The answer of `GET /api/android-app/vpn-apps` or a saved copy; null when it is not a selection. */
    fun parse(text: String?, own: String): Selection? {
        if (text.isNullOrBlank()) return null
        val value = try { Json.parse(text) as? Map<*, *> } catch (e: JsonException) { null } ?: return null
        val mode = Mode.of(value["mode"] as? String) ?: return null
        val list = value["packages"] as? List<*> ?: return null
        return selection(mode, list.filterIsInstance<String>(), own)
    }

    /** The body of `PUT /api/android-app/vpn-apps`, and the saved copy. */
    fun toJson(selection: Selection): String = Json.write(mapOf("mode" to selection.mode.wire, "packages" to selection.packages))

    /** One app ticked or unticked; the own package and the 501st app are refused (the selection stays as it was). */
    fun toggle(selection: Selection, packageName: String, own: String): Selection {
        if (packageName == own || !isPackageName(packageName)) return selection
        return if (packageName in selection.packages) {
            selection.copy(packages = selection.packages - packageName)
        } else if (selection.packages.size >= MAX_PACKAGES) {
            selection
        } else {
            selection.copy(packages = (selection.packages + packageName).sorted())
        }
    }

    /** What the Builder gets. `empty` is an allow list with no app that is installed: the VPN must not start (Android treats an empty allow list as "every app"). */
    data class Scope(val allowed: List<String>, val disallowed: List<String>, val empty: Boolean)

    /** The Builder's lists. `installed` says whether an app is on this phone (an unknown package is skipped, as the VpnService would refuse it). */
    fun scope(selection: Selection, own: String, installed: (String) -> Boolean = { true }): Scope {
        val present = selection.packages.filter { it != own && installed(it) }
        return when (selection.mode) {
            Mode.ALL -> Scope(emptyList(), listOf(own), false)
            Mode.DENY -> Scope(emptyList(), (present + own).distinct().sorted(), false)
            Mode.ALLOW -> Scope(present, emptyList(), present.isEmpty())
        }
    }

    /**
     * The routing the core gets when capture widened the tunnel ("HTTP/HTTPS capture" in docs/design/android-vpn.md): the apps that were in it before keep the
     * profile's rules, the apps that are in it only for capture connect directly, and a connection whose app is unknown is refused (never a direct leak of an
     * app that was meant to go through a proxy). `packages` are the apps of the original choice; the service turns them into UIDs.
     */
    data class Routing(val mode: String, val packages: List<String>)

    /** The Builder's lists with capture on, and the routing when the tunnel had to be widened for it (null when the original scope already covers it). */
    data class CaptureScope(val scope: Scope, val routing: Routing?)

    /**
     * The tunnel while capture is on: the capture apps (`capture`; empty means every app) join it. In "all apps" nothing changes. In "all except", the capture apps
     * are no longer kept out (every app when `capture` is empty); in "only selected", they are added (with an empty `capture`, every app: the own app is then
     * kept out by a disallowed list instead).
     */
    fun captureScope(selection: Selection, own: String, capture: List<String>, installed: (String) -> Boolean = { true }): CaptureScope {
        val base = scope(selection, own, installed)
        val wanted = capture.filter { it != own && installed(it) }.distinct()
        return when (selection.mode) {
            Mode.ALL -> CaptureScope(base, null)
            Mode.DENY -> {
                val denied = base.disallowed.filter { it != own }
                val kept = if (capture.isEmpty()) emptyList() else denied.filter { it !in wanted }
                if (kept.size == denied.size) CaptureScope(base, null)
                else CaptureScope(Scope(emptyList(), (kept + own).distinct().sorted(), false), Routing("DenySelected", denied))
            }
            Mode.ALLOW -> {
                if (capture.isEmpty()) {
                    CaptureScope(Scope(emptyList(), listOf(own), false), Routing("AcceptSelected", base.allowed))
                } else {
                    val added = wanted.filter { it !in base.allowed }
                    if (added.isEmpty()) CaptureScope(base, null)
                    else CaptureScope(Scope((base.allowed + added).distinct().sorted(), emptyList(), false), Routing("AcceptSelected", base.allowed))
                }
            }
        }
    }

    /** The one line under the Apps row of the VPN screen and the card's count. */
    fun summary(selection: Selection): String = when (selection.mode) {
        Mode.ALL -> "All apps"
        Mode.ALLOW -> "Only ${selection.packages.size} selected " + if (selection.packages.size == 1) "app" else "apps"
        Mode.DENY -> "All apps except ${selection.packages.size}"
    }
}
