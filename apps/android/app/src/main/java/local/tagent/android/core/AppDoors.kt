package local.tagent.android.core

/** A part of an item's screen that has a door of its own. */
enum class ScreenPart { PRIVATE_NETWORK }

/**
 * The doors from the page to the app's native screens ("Built in step 10" in docs/design/apps-built-steps-6-11.md): the page's All apps, search and Manage apps list the
 * Android-only apps of the registry (lib/apps-registry.mjs: `music`, `vpn`, `skip-ads`, `floating-ball`, `remote-adb`, `bluetooth-battery`; `browser`, `mesh`, `clipboard` and `input` are page apps too, with a native screen for this phone) and a tap posts `openApp:<id>` to the `tagentApp` listener. [screenOf] maps
 * the id to the screen of App settings that holds it ([SettingsItem]), and [partOf] to the part of that screen for an id that leads into one. The ids are the registry's: `test/android-app.test.js` fails when this list and the registry disagree.
 * Pure Kotlin (no android.*), covered by AppDoorsTest.
 */
object AppDoors {
    /** The message the page posts: `openApp:` and the registry id. */
    const val PREFIX = "openApp:"

    /** Registry id -> the native screen, in the registry's order. */
    val SCREENS: Map<String, SettingsItem> = linkedMapOf(
        "browser" to SettingsItem.BROWSER,
        "mesh" to SettingsItem.VPN,
        "clipboard" to SettingsItem.CLIPBOARD,
        "input" to SettingsItem.KEYBOARD,
        "music" to SettingsItem.MUSIC,
        "vpn" to SettingsItem.VPN,
        "skip-ads" to SettingsItem.SKIP_ADS,
        "floating-ball" to SettingsItem.FLOAT_BALL,
        "remote-adb" to SettingsItem.REMOTE_ADB,
        "bluetooth-battery" to SettingsItem.BLUETOOTH_BATTERY,
    )

    /** Registry id -> the part of its screen it leads to; an id that is not here opens the screen as it is. */
    val PARTS: Map<String, ScreenPart> = mapOf("mesh" to ScreenPart.PRIVATE_NETWORK)

    // A registry id: kebab-case, short. The body of the message is checked against it before anything else looks at it.
    private val ID = Regex("[a-z][a-z0-9-]{0,31}")

    /** The id of an `openApp:<id>` message body, or null when the body is not that (the id is not looked up here: [screenOf] does). */
    fun idOf(body: String?): String? {
        if (body == null || !body.startsWith(PREFIX)) return null
        val id = body.substring(PREFIX.length)
        return if (ID.matches(id)) id else null
    }

    /** The native screen of an Android-only app, or null for an id this app does not know (an app of a later version, or nothing). */
    fun screenOf(id: String?): SettingsItem? = if (id == null) null else SCREENS[id]

    /** The part of that screen the id leads to, or null. */
    fun partOf(id: String?): ScreenPart? = if (id == null) null else PARTS[id]
}
