package local.tagent.android.core

// What a T-Attention item asks of the person, on a notification ("Notifications" in docs/design/android-app.md; the contract is "The ask" in
// docs/design/attention-updates.md), and the group of the quiet updates. The words are resources (Words.kt): this file gives kinds and keys. No
// android.* import: covered by AsksTest.

/** The kinds of an ask; [wire] is the engine's name of it. */
enum class AskKind(val wire: String) {
    REMINDER("reminder"), REVIEW("review"), SIGNIN("signin"), RESTART("restart"), ERROR("error"), PERMISSION("permission"), QUESTION("question"),
}

/** The actions an ask may offer. [inBackground]: nothing more is needed from the person, so the app does it without opening. */
enum class AskActionId(val wire: String, val inBackground: Boolean = false) {
    DONE("done", true), LATER("later"), CONFIRM("confirm", true), SEND_BACK("send_back"), OPEN_SESSION("open_session"), OPEN_LINK("open_link"),
    REPLY("reply"), HANDLED("handled", true), SECURITY("security"), SESSIONS("sessions"),
}

/** The words of a button; `done` of a sign-in check reads "It was me". */
enum class AskWord { MARK_DONE, IT_WAS_ME, LATER, CONFIRM, SEND_BACK, OPEN_SESSION, OPEN_LINK, REPLY, HANDLED, NOT_ME, SHOW_SESSIONS }

data class AskAction(val id: AskActionId, val primary: Boolean = false)

/** An ask as the engine sent it, cleaned and cut; it has a text and at least one action. */
data class Ask(
    val kind: AskKind,
    val text: String,
    val detail: String?,
    /** The detail is a command (shown on its own line). */
    val command: Boolean,
    val actions: List<AskAction>,
)

object Asks {
    const val TEXT_MAX = 500
    const val DETAIL_MAX = 1000
    private const val ACTIONS_MAX = 6

    /** Android shows at most three buttons. */
    const val BUTTONS_MAX = 3

    /** The path of the page's Updates view of T-Attention. */
    const val UPDATES_PATH = "/?openAttention=updates"

    /** An item's key as the page and the engine's action route know it. A relayed notice has `<device name>:<id>`, which is not one. */
    private val PAGE_KEY = Regex("(local|remote:[1-9][0-9]{0,14}):[1-9][0-9]{0,14}")

    fun isPageKey(key: String?): Boolean = key != null && PAGE_KEY.matches(key)

    /**
     * The ask of a notice; null when there is none, its kind is not known, or it has no text or no known action (a later engine's actions are
     * dropped one by one). [clean] cuts a text and removes control characters, keeping line breaks.
     */
    fun parse(value: Any?, clean: (Any?, Int) -> String): Ask? {
        val map = value as? Map<*, *> ?: return null
        val kind = AskKind.values().firstOrNull { it.wire == map["kind"] } ?: return null
        val text = clean(map["text"], TEXT_MAX)
        val actions = (map["actions"] as? List<*>).orEmpty().mapNotNull { entry ->
            val action = entry as? Map<*, *> ?: return@mapNotNull null
            val id = AskActionId.values().firstOrNull { it.wire == action["id"] } ?: return@mapNotNull null
            AskAction(id, action["primary"] == true)
        }.distinctBy { it.id }.take(ACTIONS_MAX)
        if (text.isEmpty() || actions.isEmpty()) return null
        val detail = clean(map["detail"], DETAIL_MAX).ifEmpty { null }
        return Ask(kind, text, detail, detail != null && map["detail_kind"] == "command", actions)
    }

    /** The buttons of the notification: the primary action first, then the engine's order, at most three. */
    fun buttons(ask: Ask): List<AskAction> = ask.actions.sortedByDescending { it.primary }.take(BUTTONS_MAX)

    fun word(kind: AskKind, id: AskActionId): AskWord = when (id) {
        AskActionId.DONE -> if (kind == AskKind.SIGNIN) AskWord.IT_WAS_ME else AskWord.MARK_DONE
        AskActionId.LATER -> AskWord.LATER
        AskActionId.CONFIRM -> AskWord.CONFIRM
        AskActionId.SEND_BACK -> AskWord.SEND_BACK
        AskActionId.OPEN_SESSION -> AskWord.OPEN_SESSION
        AskActionId.OPEN_LINK -> AskWord.OPEN_LINK
        AskActionId.REPLY -> AskWord.REPLY
        AskActionId.HANDLED -> AskWord.HANDLED
        AskActionId.SECURITY -> AskWord.NOT_ME
        AskActionId.SESSIONS -> AskWord.SHOW_SESSIONS
    }

    /** The key the engine acts on: the relayed item's own ([Notice.actKey]), else the notice's when it is one; null when there is none. */
    fun actKey(notice: Notice): String? = notice.actKey ?: notice.key?.takeIf { isPageKey(it) }

    /** True when the button does its action without opening the app: it needs a key the engine can act on. */
    fun inBackground(notice: Notice, id: AskActionId): Boolean = id.inBackground && actKey(notice) != null

    /**
     * What a button that opens the app opens: the notice's own target for `open_link` (and for a notice whose key the page does not know), else the
     * page of the task.
     */
    fun openTarget(notice: Notice, id: AskActionId): String? =
        if (id == AskActionId.OPEN_LINK || !isPageKey(notice.key)) notice.target else "/?openAttention=" + notice.key

    /** The expanded text: the task's title, what it asks, and a command on its own line. */
    fun expanded(title: String, ask: Ask): String =
        listOfNotNull(title.ifEmpty { null }, ask.text, ask.detail?.takeIf { ask.command }).joinToString("\n")
}

/** One quiet update that shows now. */
data class UpdateLine(val id: Int, val sender: String, val title: String, val at: Long)

object QuietUpdates {
    const val GROUP_KEY = "tagent_updates"

    /** The newest titles the summary lists. */
    const val LINES_MAX = 5

    /** The updates that show once [added] is posted (it replaces one of its id), the newest first. */
    fun lines(active: List<UpdateLine>, added: UpdateLine): List<UpdateLine> =
        (active.filter { it.id != added.id } + added).sortedByDescending { it.at }

    /** The expanded text of one update: its title, then its text (once when they are the same). */
    fun body(title: String, text: String): String = if (text.isEmpty() || text == title) title else "$title\n$text"
}
