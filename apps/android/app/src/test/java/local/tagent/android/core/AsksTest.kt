package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AsksTest {
    private fun parse(extra: String, kind: String = "item"): Notice {
        val body = """{"seq":1,"notices":[{"seq":1,"at":"2026-12-25T10:00:00.000Z","kind":"$kind","title":"Fix login","text":"Approve","status":"waiting_user",""" +
            """"key":"local:12","target":"/?openAttention=local:12"$extra}]}"""
        return (Notices.parse(body) as PollAnswer.Notices).notices.single()
    }

    private val full = ""","level":"ask","quiet":false,"ask":{"kind":"permission","label":"Permission","text":"It asks\nfor a permission\u0007.","detail":"rm -r build","detail_kind":"command",""" +
        """"actions":[{"id":"reply","label":"Reply"},{"id":"nope","label":"x"},{"id":"open_session","label":"Open session","primary":true},{"id":"handled","label":"Handled","tone":"quiet"},{"id":"later","label":"Later"}]}"""

    @Test fun aFullAskIsReadCleanedAndUnknownActionsDropped() {
        val notice = parse(full)
        assertEquals("ask", notice.level)
        val ask = notice.ask!!
        assertEquals(AskKind.PERMISSION, ask.kind)
        assertEquals("It asks\nfor a permission .", ask.text)
        assertTrue(ask.command)
        assertEquals(listOf(AskActionId.REPLY, AskActionId.OPEN_SESSION, AskActionId.HANDLED, AskActionId.LATER), ask.actions.map { it.id })
    }

    @Test fun aBrokenAskIsNoAsk() {
        for (ask in listOf("5", """{"kind":"other","text":"a","actions":[{"id":"done"}]}""", """{"kind":"question","text":"","actions":[{"id":"done"}]}""",
            """{"kind":"question","text":"a","actions":[]}""", """{"kind":"question","text":"a","actions":[{"id":"nope"},3]}""", """{"kind":"question","text":"a"}""")) {
            assertNull(ask, parse(""","ask":$ask""").ask)
        }
        val none = parse("")
        assertNull(none.ask)
        assertNull(none.level)
        assertEquals(false, none.quiet)
        assertNull("only an item asks", parse(full, "direct").ask)
        assertNull(parse(""","level":"loud"""").level)
    }

    @Test fun thePrimaryButtonComesFirstAndThereAreThree() {
        assertEquals(listOf(AskActionId.OPEN_SESSION, AskActionId.REPLY, AskActionId.HANDLED), Asks.buttons(parse(full).ask!!).map { it.id })
    }

    @Test fun theWordsFollowTheKindAndTheAction() {
        assertEquals(AskWord.IT_WAS_ME, Asks.word(AskKind.SIGNIN, AskActionId.DONE))
        assertEquals(AskWord.MARK_DONE, Asks.word(AskKind.REMINDER, AskActionId.DONE))
        assertEquals(AskWord.NOT_ME, Asks.word(AskKind.SIGNIN, AskActionId.SECURITY))
        assertEquals("every action has words", AskActionId.values().size, AskActionId.values().map { Asks.word(AskKind.QUESTION, it) }.toSet().size)
    }

    @Test fun whatAButtonDoes() {
        val notice = parse(full)
        assertEquals(listOf(AskActionId.DONE, AskActionId.CONFIRM, AskActionId.HANDLED), AskActionId.values().filter { Asks.inBackground(notice, it) })
        assertEquals("/?openAttention=local:12", Asks.openTarget(notice, AskActionId.REPLY))
        val linked = notice.copy(key = "remote:3:7", target = "https://pr.example.com/1")
        assertEquals("/?openAttention=remote:3:7", Asks.openTarget(linked, AskActionId.OPEN_SESSION))
        assertEquals("https://pr.example.com/1", Asks.openTarget(linked, AskActionId.OPEN_LINK))
        assertTrue(Asks.inBackground(linked, AskActionId.CONFIRM))
        val relayed = notice.copy(key = "K01:7", target = "/")
        assertEquals("a key the engine cannot act on opens the app", false, Asks.inBackground(relayed, AskActionId.CONFIRM))
        assertEquals("/", Asks.openTarget(relayed, AskActionId.CONFIRM))
        val named = parse(full + ""","act_key":"remote:2:7"""").copy(key = "K01:7", target = "/")
        assertEquals("remote:2:7", Asks.actKey(named))
        assertTrue(Asks.inBackground(named, AskActionId.CONFIRM))
        assertEquals("what opens stays", "/", Asks.openTarget(named, AskActionId.OPEN_SESSION))
        assertNull(parse(full + ""","act_key":"K01:7"""").actKey)
        assertEquals("local:12", Asks.actKey(parse(full)))
        assertEquals("https://t.example.com/api/attention/plugins/android/items/remote:3:7/act", Notices.actUrl("https://t.example.com/", "remote:3:7"))
    }

    @Test fun theLines() {
        val ask = parse(full).ask!!
        assertEquals("Fix login\n${ask.text}\nrm -r build", Asks.expanded("Fix login", ask))
        assertEquals("Fix login\n${ask.text}", Asks.expanded("Fix login", ask.copy(command = false)))
    }

    @Test fun aQuietNoticeHasTheSilentChannelAndAStableId() {
        val quiet = parse(""","level":"update","quiet":true""", "direct")
        assertEquals(NoticeChannel.AGENT_UPDATES, Notices.channelFor(quiet))
        assertEquals(NoticeChannel.AGENT_UPDATES, Notices.channelFor(parse(""","quiet":true""")))
        assertEquals(NoticeChannel.MESSAGES, Notices.channelFor(parse(""","level":"urgent","quiet":false""", "direct")))
        assertEquals(Notices.idFor(quiet.copy(key = null)), Notices.idFor(quiet.copy(key = null, seq = 9)))
        assertNotEquals(Notices.idFor(quiet.copy(key = null)), Notices.idFor(quiet.copy(key = null, title = "Other")))
    }

    @Test fun theGroupOfUpdates() {
        val lines = QuietUpdates.lines(listOf(UpdateLine(1, "a", "one", 10), UpdateLine(2, "b", "two", 20)), UpdateLine(1, "a", "one again", 30))
        assertEquals(listOf("one again", "two"), lines.map { it.title })
        assertEquals("T\nbody", QuietUpdates.body("T", "body"))
        assertEquals("T", QuietUpdates.body("T", "T"))
    }

    @Test fun quietUpdatesNeverPushOutWhatNeedsThePerson() {
        val loud = parse("")
        val fresh = listOf(loud) + (2L..40L).map { loud.copy(seq = it, quiet = true) }
        val shown = NoticeLimits.toShow(fresh)
        assertEquals(listOf(1L) + (21L..40L), shown.map { it.seq })
    }
}
