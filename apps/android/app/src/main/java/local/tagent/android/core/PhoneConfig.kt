package local.tagent.android.core

// The settings of this app that agent sessions read and change with `tcli phone config` ("Phone settings" in docs/design/phone-settings.md). The phone
// reports values and applies changes; titles, types and levels are the engine's (lib/phone-config-catalog.js, whose `phone` entries are [IDS]:
// test/phone-config.test.js checks). Pure, no android.* import (PhoneConfigTest.kt): the ids, the wire forms, and the settings that live in a
// KeyValueStore (the floating line).

/** One change the engine asks for: its id, the setting and the value. */
data class PhoneChange(val id: String, val setting: String, val value: Any?, val expiresAt: Long)

/** One setting as the phone reports it: its value, and what stands in the way of turning it on (a `needs` code of the engine), if anything. */
data class PhoneValue(val id: String, val value: Any, val needs: String? = null)

/** How one change ended: done with the value now, or not done with a [needs] code or a [code]. */
data class PhoneResult(val id: String, val ok: Boolean, val value: Any? = null, val needs: String? = null, val code: String? = null)

object PhoneConfig {
    val GESTURE_IDS = GestureSlot.entries.map { "ball.gesture.${it.key}" }

    val IDS: List<String> = listOf(
        "app.version", "app.engine", "app.language", "app.allow-agent-changes", "app.edge-drawer", "app.auto-install-updates", "app.lock",
        "notifications.enabled", "notifications.permission", "notifications.battery",
        "ball.accessibility", "ball.show", "ball.status-edge", "ball.status-parts", "ball.fan", "ball.fan-hints",
    ) + GESTURE_IDS + listOf(
        "ball.edge", "ball.position", "ball.line-inset", "ball.pull-side", "ball.pull-up", "ball.pull-down", "ball.touch-width", "ball.touch-height",
        "skipads.accessibility",
        "vpn.on", "vpn.mode", "vpn.detailed-log", "vpn.test-less-often", "vpn.consent",
        "mesh.registered", "mesh.on", "mesh.idle-minutes", "mesh.wake-over-vpn",
        "clipboard.bubble",
        "keyboard.voice", "keyboard.clip-send", "keyboard.start-in", "keyboard.word-sync",
        "bt-battery.on", "bt-battery.threshold",
        "adb.on", "adb.auto-off",
        "music.permission", "music.show-short", "music.show-lyrics", "music.sort", "music.launcher-icon",
        "browser.on",
    )

    private val PARTS = mapOf("vpn" to BallPart.VPN, "notifications" to BallPart.NOTIFICATIONS, "skip-ads" to BallPart.SKIP_ADS)
    private val SIZES = mapOf("ball.pull-side" to LineSize.LONG_SIDE, "ball.pull-up" to LineSize.LONG_UP, "ball.pull-down" to LineSize.LONG_DOWN, "ball.line-inset" to LineSize.INSET)
    private val BOXES = mapOf("ball.touch-width" to BallSize.LINE_WIDTH, "ball.touch-height" to BallSize.LINE_HEIGHT)

    // ---- The floating line (FloatBallSettings, LineSettings) ----

    /** The value of a `ball.*` setting that is kept in the line's file; null for another id. */
    fun readBall(id: String, settings: FloatBallSettings, line: LineSettings): Any? {
        SIZES[id]?.let { return line.size(it) }
        BOXES[id]?.let { return settings.size(it) }
        GestureSlot.entries.firstOrNull { "ball.gesture.${it.key}" == id }?.let { return settings.gestures[it].key }
        return when (id) {
            "ball.show" -> settings.show
            "ball.status-edge" -> settings.statusEdge
            "ball.status-parts" -> PARTS.filterValues { settings.statusShows(it) }.keys.sorted()
            "ball.fan" -> settings.fanOnLongPress
            "ball.fan-hints" -> settings.fanHints
            "ball.edge" -> line.home.edge.name.lowercase()
            "ball.position" -> Math.round(line.home.y * 100)
            else -> null
        }
    }

    /** Stores a `ball.*` value the way App settings does; false when the value is not one the setting takes. */
    fun applyBall(id: String, value: Any?, settings: FloatBallSettings, line: LineSettings): Boolean {
        SIZES[id]?.let { size -> val dp = whole(value) ?: return false; line.setSize(size, dp); return true }
        BOXES[id]?.let { size -> val dp = whole(value) ?: return false; settings.setSize(size, dp); return true }
        GestureSlot.entries.firstOrNull { "ball.gesture.${it.key}" == id }?.let { slot ->
            val action = GestureAction.parse(value as? String) ?: return false
            if (!BallGestures.allowed(slot, action)) return false
            settings.setGesture(slot, action)
            return true
        }
        when (id) {
            "ball.show" -> settings.show = value as? Boolean ?: return false
            "ball.status-edge" -> settings.statusEdge = value as? Boolean ?: return false
            "ball.status-parts" -> {
                val wanted = (value as? List<*>)?.map { it as? String ?: return false } ?: return false
                if (wanted.any { it !in PARTS }) return false
                for ((word, part) in PARTS) settings.setStatusShows(part, word in wanted)
            }
            "ball.fan" -> settings.fanOnLongPress = value as? Boolean ?: return false
            "ball.fan-hints" -> settings.fanHints = value as? Boolean ?: return false
            "ball.edge" -> {
                val edge = LineEdge.entries.firstOrNull { it.name.lowercase() == value } ?: return false
                line.home = LineHome(edge, line.home.y)
            }
            "ball.position" -> {
                val percent = whole(value)?.takeIf { it in 0..100 } ?: return false
                line.home = LineHome(line.home.edge, percent / 100f)
            }
            else -> return false
        }
        return true
    }

    fun whole(value: Any?): Int? = (value as? Number)?.toDouble()?.takeIf { it == Math.floor(it) && Math.abs(it) < 1_000_000 }?.toInt()

    // ---- The wire ----

    /** The answer of `GET …/changes`: the changes that are still in time. A damaged one is left out. */
    fun parseChanges(body: String, now: Long): List<PhoneChange> {
        val root = try { Json.parse(body) as? Map<*, *> } catch (e: JsonException) { null } ?: return emptyList()
        return (root["changes"] as? List<*> ?: emptyList<Any?>()).mapNotNull { entry ->
            val map = entry as? Map<*, *> ?: return@mapNotNull null
            val id = map["id"] as? String ?: return@mapNotNull null
            val setting = map["setting"] as? String ?: return@mapNotNull null
            val expires = (map["expires_at"] as? Number)?.toLong() ?: return@mapNotNull null
            // A change that is too old is never applied later (the engine drops it too).
            if (expires <= now) null else PhoneChange(id, setting, map["value"], expires)
        }.take(30)
    }

    private fun snapshotMap(phone: String, name: String, version: String, allow: Boolean, values: List<PhoneValue>) = linkedMapOf(
        "phone" to phone, "name" to name, "app_version" to version, "allow_changes" to allow,
        "settings" to values.map { value -> linkedMapOf("id" to value.id, "value" to value.value).also { if (value.needs != null) it["needs"] = value.needs } },
    )

    fun snapshotBody(phone: String, name: String, version: String, allow: Boolean, values: List<PhoneValue>): String =
        Json.write(snapshotMap(phone, name, version, allow, values))

    fun resultsBody(phone: String, name: String, version: String, allow: Boolean, values: List<PhoneValue>, results: List<PhoneResult>): String = Json.write(
        linkedMapOf(
            "phone" to phone,
            "results" to results.map { result ->
                linkedMapOf<String, Any?>("id" to result.id, "ok" to result.ok).also { map ->
                    if (result.value != null) map["value"] = result.value
                    if (result.needs != null) map["needs"] = result.needs
                    if (result.code != null) map["code"] = result.code
                }
            },
            "snapshot" to snapshotMap(phone, name, version, allow, values),
        ),
    )

    fun url(base: String, path: String): String = base.trimEnd('/') + "/api/android-app/config/" + path
}
