package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoticesTest {
    private fun notice(
        seq: Long = 1,
        kind: String = "item",
        status: String? = "waiting_user",
        key: String? = "local:12",
        scheduled: Boolean = false,
        target: String? = "/?openAttention=local:12",
    ) = Notice(seq, "2026-12-07T10:00:00.000Z", kind, "Fix login", "Approve", null, status, key, target, scheduled)

    private fun body(vararg notices: String, seq: Int = 5) = """{"seq":$seq,"notices":[${notices.joinToString(",")}]}"""

    private fun json(seq: Any? = 3, kind: String = "item", title: String? = "Fix login", text: String? = "Approve", extra: String = "") =
        "{" + listOfNotNull(
            seq?.let { "\"seq\":$it" },
            "\"kind\":\"$kind\"",
            title?.let { "\"title\":\"$it\"" },
            text?.let { "\"text\":\"$it\"" },
            "\"status\":\"waiting_user\"",
            "\"key\":\"local:12\"",
            "\"target\":\"/?openAttention=local:12\"",
        ).joinToString(",") + extra + "}"

    // ---- Parsing the answer ----

    @Test
    fun parsesNotices() {
        val answer = Notices.parse(
            """{"seq":7,"notices":[
              {"seq":6,"at":"2026-12-07T10:00:00.000Z","kind":"item","title":"Fix login","text":"Approve the command","from":null,"status":"waiting_user","key":"local:12","target":"/?openAttention=local:12","scheduled":false},
              {"seq":7,"at":"2026-12-07T10:01:00.000Z","kind":"direct","title":"Build","text":"Done","from":"Fix CI","status":null,"key":null,"target":"https://t.example.com/x","scheduled":false}
            ]}""",
        ) as PollAnswer.Notices
        assertEquals(7L, answer.seq)
        assertEquals(2, answer.notices.size)
        assertEquals(Notice(6, "2026-12-07T10:00:00.000Z", "item", "Fix login", "Approve the command", null, "waiting_user", "local:12", "/?openAttention=local:12", false), answer.notices[0])
        assertEquals(Notice(7, "2026-12-07T10:01:00.000Z", "direct", "Build", "Done", "Fix CI", null, null, "https://t.example.com/x", false), answer.notices[1])
    }

    @Test
    fun parsesThePersonsLanguage() {
        assertEquals(AppLanguage.CHINESE, (Notices.parse("""{"seq":4,"notices":[],"lang":"zh"}""") as PollAnswer.Notices).language)
        assertEquals(AppLanguage.ENGLISH, (Notices.parse("""{"seq":4,"notices":[],"lang":"en"}""") as PollAnswer.Notices).language)
        // No choice, an older engine, or a word the app does not know: nothing learned.
        assertNull((Notices.parse("""{"seq":4,"notices":[]}""") as PollAnswer.Notices).language)
        assertNull((Notices.parse("""{"seq":4,"notices":[],"lang":"fr"}""") as PollAnswer.Notices).language)
        assertNull((Notices.parse("""{"seq":4,"notices":[],"lang":7}""") as PollAnswer.Notices).language)
    }

    @Test
    fun parsesAnEmptyAnswerAndAReset() {
        assertEquals(PollAnswer.Notices(4, emptyList()), Notices.parse("""{"seq":4,"notices":[]}"""))
        assertEquals(PollAnswer.Reset(2), Notices.parse("""{"reset":true,"seq":2}"""))
        assertEquals(PollAnswer.Reset(0), Notices.parse("""{"reset":true,"seq":0}"""))
        assertEquals("reset false is not a reset, and it has no notices", PollAnswer.Invalid, Notices.parse("""{"reset":false,"seq":2}"""))
    }

    @Test
    fun badAnswersAreInvalid() {
        for (text in listOf(null, "", "not json", "[]", "null", "\"x\"", "{}", """{"notices":[]}""", """{"seq":"3","notices":[]}""", """{"seq":-1,"notices":[]}""",
            """{"seq":1.5,"notices":[]}""", """{"seq":3}""", """{"seq":3,"notices":"x"}""", """{"seq":3,"notices":[]} trailing""", """{"reset":true}""", """{"reset":true,"seq":"a"}""")) {
            assertEquals(text, PollAnswer.Invalid, Notices.parse(text))
        }
    }

    @Test
    fun aBadNoticeIsLeftOutAndTheRestStay() {
        val answer = Notices.parse(
            body(
                json(seq = 1),
                json(seq = null),
                json(seq = "\"2\""),
                json(seq = -4),
                json(seq = 2.5),
                json(seq = 3, kind = "weird"),
                json(seq = 4, title = null, text = null),
                json(seq = 5, title = "", text = ""),
                "42",
                "null",
                "[]",
                json(seq = 6),
                seq = 6,
            ),
        ) as PollAnswer.Notices
        assertEquals(listOf(1L, 6L), answer.notices.map { it.seq })
    }

    @Test
    fun overLongFieldsAreCut() {
        val long = "x".repeat(5000)
        val answer = Notices.parse(
            body(
                """{"seq":1,"kind":"item","title":"$long","text":"$long","from":"$long","status":"$long","key":"$long","target":"/${"p".repeat(3000)}","at":"$long"}""",
            ),
        ) as PollAnswer.Notices
        val n = answer.notices.single()
        assertEquals(Notices.TITLE_MAX, n.title.length)
        assertEquals(Notices.TEXT_MAX, n.text.length)
        assertEquals(Notices.FROM_MAX, n.from!!.length)
        assertEquals(Notices.STATUS_MAX, n.status!!.length)
        assertEquals(Notices.KEY_MAX, n.key!!.length)
        assertEquals(Notices.TARGET_MAX, n.target!!.length)
        assertEquals(40, n.at.length)
    }

    @Test
    fun aCutNeverLeavesHalfOfASurrogatePair() {
        val emoji = "😀"
        val text = "a".repeat(Notices.TEXT_MAX - 1) + emoji
        val answer = Notices.parse(body("""{"seq":1,"kind":"direct","title":"t","text":"$text"}""")) as PollAnswer.Notices
        val cut = answer.notices.single().text
        assertEquals(Notices.TEXT_MAX - 1, cut.length)
        assertFalse(Character.isHighSurrogate(cut.last()))
    }

    @Test
    fun controlCharactersAreCleanedAndATextKeepsItsLineBreaks() {
        val answer = Notices.parse(
            body("""{"seq":1,"kind":"direct","title":"  A\u0007  B\nC  ","text":"one\r\n\r\n\r\n\r\ntwo\u0000 three‮tail  \nlast","from":"X\u0001Y"}"""),
        ) as PollAnswer.Notices
        val n = answer.notices.single()
        assertEquals("A B C", n.title)
        assertEquals("one\n\ntwo three tail\nlast", n.text)
        assertEquals("X Y", n.from)
    }

    @Test
    fun noTitleTakesTheFirstLineOfTheText() {
        val n = (Notices.parse(body("""{"seq":1,"kind":"direct","text":"First line\nsecond"}""")) as PollAnswer.Notices).notices.single()
        assertEquals("First line", n.title)
        assertEquals("First line\nsecond", n.text)
    }

    @Test
    fun statusKeyAndScheduledOnlyBelongToItems() {
        val direct = (Notices.parse(body("""{"seq":1,"kind":"direct","title":"t","status":"done","key":"local:1","scheduled":true}""")) as PollAnswer.Notices).notices.single()
        assertNull(direct.status)
        assertNull(direct.key)
        assertFalse(direct.scheduled)
        val item = (Notices.parse(body("""{"seq":1,"kind":"item","title":"t","status":"done","key":"local:1","scheduled":true}""")) as PollAnswer.Notices).notices.single()
        assertEquals(Triple("done", "local:1", true), Triple(item.status, item.key, item.scheduled))
    }

    @Test
    fun readsAtMostTwoHundredNotices() {
        val many = (1..250).joinToString(",") { """{"seq":$it,"kind":"direct","title":"t$it"}""" }
        val answer = Notices.parse("""{"seq":250,"notices":[$many]}""") as PollAnswer.Notices
        assertEquals(200, answer.notices.size)
        assertEquals(200L, answer.notices.last().seq)
        assertEquals("the answer's seq is the engine's", 250L, answer.seq)
    }

    @Test
    fun urls() {
        assertEquals("https://t01.example.com/api/android-notices?wait=25&events=1&quiet=1", Notices.pollUrl("https://t01.example.com/", null))
        assertEquals("http://10.0.0.2:3000/api/android-notices?after=0&wait=25&events=1&quiet=1", Notices.pollUrl("http://10.0.0.2:3000", 0))
        assertEquals("https://t01.example.com/api/android-notices?after=41&wait=10&events=1&quiet=1", Notices.pollUrl("https://t01.example.com", 41, 10))
        assertEquals("a phone whose VPN is on says so", "https://t01.example.com/api/android-notices?after=41&wait=10&events=1&quiet=1&vpn=1", Notices.pollUrl("https://t01.example.com", 41, 10, vpn = true))
        assertEquals("http://10.0.0.2:3000/api/attention/plugins/android/test", Notices.testUrl("http://10.0.0.2:3000/"))
    }

    // ---- Channels, ids, lock screen ----

    @Test
    fun channels() {
        assertEquals(NoticeChannel.NEEDS_YOU, Notices.channelFor(notice(status = "waiting_user")))
        assertEquals(NoticeChannel.NEEDS_YOU, Notices.channelFor(notice(status = "todo", scheduled = true)))
        assertEquals(NoticeChannel.UPDATES, Notices.channelFor(notice(status = "review")))
        assertEquals(NoticeChannel.UPDATES, Notices.channelFor(notice(status = "failed")))
        assertEquals(NoticeChannel.UPDATES, Notices.channelFor(notice(status = null)))
        assertEquals(NoticeChannel.MESSAGES, Notices.channelFor(notice(kind = "direct", status = null, key = null)))
        assertEquals(NoticeChannel.MESSAGES, Notices.channelFor(notice(kind = "test", status = "waiting_user", scheduled = true)))
        assertEquals(listOf("needs_you", "updates", "messages", "calls_v2", "agent_updates"), NoticeChannel.values().map { it.id })
    }

    @Test
    fun aCallIsOnTheCallsChannelWhateverItIsAbout() {
        for (kind in listOf("item", "test")) {
            assertEquals(NoticeChannel.CALLS, Notices.channelFor(notice(kind = kind).copy(mode = "call")))
        }
        assertEquals(NoticeChannel.CALLS, Notices.channelFor(notice(status = "failed").copy(mode = "call")))
        assertEquals(NoticeChannel.CALLS, Notices.channelFor(notice(status = "todo", scheduled = true).copy(mode = "call")))
        assertEquals("a message notice keeps its channel", NoticeChannel.NEEDS_YOU, Notices.channelFor(notice(status = "waiting_user").copy(mode = "message")))
    }

    // ---- The mode: message or call ----

    @Test
    fun theModeIsReadFromTheNotice() {
        fun modeOf(extra: String, kind: String = "item") =
            (Notices.parse(body(json(kind = kind, extra = extra))) as PollAnswer.Notices).notices.single().mode
        assertEquals("a notice of an older engine has no mode", "message", modeOf(""))
        assertEquals("call", modeOf(",\"mode\":\"call\""))
        assertEquals("message", modeOf(",\"mode\":\"message\""))
        assertEquals("only the exact word is a call", "message", modeOf(",\"mode\":\"CALL\""))
        assertEquals("message", modeOf(",\"mode\":true"))
        assertEquals("message", modeOf(",\"mode\":null"))
        assertEquals("a test call", "call", modeOf(",\"mode\":\"call\"", kind = "test"))
        assertEquals("a direct message is never a call", "message", modeOf(",\"mode\":\"call\"", kind = "direct"))
    }

    @Test
    fun aCallNoticeKeepsEverythingElseOfTheNotice() {
        val answer = Notices.parse(
            """{"seq":9,"notices":[{"seq":9,"at":"2026-12-09T10:00:00.000Z","kind":"item","title":"Deploy","text":"Approve","from":null,"status":"waiting_user","key":"local:3","target":"/?openAttention=local:3","scheduled":false,"mode":"call"}]}""",
        ) as PollAnswer.Notices
        assertEquals(Notice(9, "2026-12-09T10:00:00.000Z", "item", "Deploy", "Approve", null, "waiting_user", "local:3", "/?openAttention=local:3", false, "call"), answer.notices.single())
    }

    @Test
    fun theLockScreenTextNeverHoldsTheNotice() {
        assertEquals(Notices.PublicText.NEEDS_YOU, Notices.publicText(NoticeChannel.NEEDS_YOU))
        assertEquals(Notices.PublicText.NEEDS_YOU, Notices.publicText(NoticeChannel.CALLS))
        assertEquals(Notices.PublicText.UPDATE, Notices.publicText(NoticeChannel.UPDATES))
        assertEquals(Notices.PublicText.MESSAGE, Notices.publicText(NoticeChannel.MESSAGES))
    }

    @Test
    fun oneNotificationPerKey() {
        val first = Notices.idFor(notice(seq = 1, key = "local:12"))
        assertEquals("the same item again", first, Notices.idFor(notice(seq = 9, key = "local:12", status = "review")))
        assertNotEquals("another item", first, Notices.idFor(notice(seq = 2, key = "local:13")))
        assertNotEquals("the same number on another engine", first, Notices.idFor(notice(seq = 3, key = "K01:12")))
        val a = Notices.idFor(notice(seq = 4, kind = "direct", key = null))
        val b = Notices.idFor(notice(seq = 5, kind = "direct", key = null))
        assertNotEquals("messages stack", a, b)
        assertEquals("a notice seq is not reused", a, Notices.idFor(notice(seq = 4 + 1_000_000, kind = "direct", key = null)))
    }

    @Test
    fun idsNeverCollideWithTheAppsOwn() {
        // The ongoing row (the connection and the VPN share it), the group, sign in again, the call and "main engine only": all different, all below 100.
        val own = setOf(Notices.ID_ONGOING, Notices.ID_GROUP, Notices.ID_SIGNED_OUT, Notices.ID_CALL, Notices.ID_MAIN_ENGINE_ONLY, Notices.ID_VPN_STOPPED, Notices.ID_ENGINE_TOO_OLD, Notices.ID_VPN_RESTORE, Notices.ID_MESH_VPN_BACK, Notices.ID_MESH_RESTORE, Notices.ID_MUSIC, Notices.ID_BLUETOOTH_BATTERY)
        assertEquals(12, own.size)
        assertTrue(own.all { it in 1..99 })
        assertEquals("the row keeps the id of the first connection notification", 1, Notices.ID_ONGOING)
        assertEquals("the row keeps the first channel's id", "connection", Notices.ONGOING_CHANNEL_ID)
        assertTrue(Notices.RETIRED_VPN_CHANNEL_ID != Notices.ONGOING_CHANNEL_ID)
        for (n in 0 until 3000) {
            assertTrue(Notices.idFor(notice(key = "local:$n")) >= 100)
            assertTrue(Notices.idFor(notice(seq = n.toLong(), kind = "direct", key = null)) >= 100)
        }
        assertTrue(Notices.idFor(notice(key = "a".repeat(64))) > 0)
        assertTrue(Notices.idFor(notice(seq = Long.MAX_VALUE, kind = "test", key = null)) > 0)
    }

    // ---- Back-off and outcomes ----

    @Test
    fun backoffGrowsFromTwoToSixtySeconds() {
        assertEquals(listOf(0, 2, 4, 8, 16, 32, 60, 60, 60), (0..8).map { Backoff.delaySeconds(it) })
        assertEquals(0, Backoff.delaySeconds(-3))
        assertEquals(60, Backoff.delaySeconds(1_000_000))
    }

    @Test
    fun anEmptyAnswerThatCameBackAtOnceIsFollowedByAPause() {
        assertEquals(1000L, Backoff.pauseAfterEmpty(0))
        assertEquals(400L, Backoff.pauseAfterEmpty(600))
        assertEquals(0L, Backoff.pauseAfterEmpty(1000))
        assertEquals("a real long poll", 0L, Backoff.pauseAfterEmpty(25_000))
        assertEquals("a clock that went back", 1000L, Backoff.pauseAfterEmpty(-5))
    }

    @Test
    fun theDeviceHeaderIsPlainAscii() {
        assertEquals("Google Pixel 8", DeviceName.of("Google", "Pixel 8"))
        assertEquals("the maker is in the model already", "Xiaomi 23049PCD8G", DeviceName.of("Xiaomi", "Xiaomi 23049PCD8G"))
        assertEquals("Xiaomi 23049PCD8G", DeviceName.of("Xiaomi", "23049PCD8G"))
        assertEquals("OnePlus", DeviceName.of("OnePlus", null))
        assertEquals("Android phone", DeviceName.of(null, null))
        assertEquals("Android phone", DeviceName.of("", "   "))
        assertEquals("a line break cannot split a header", "Phone X-Evil: 1 X", DeviceName.of("Phone\r\nX-Evil: 1", "X"))
        assertEquals("only ASCII", "Mi Phone", DeviceName.of("Mi", "\u5C0F\u7C73 Phone"))
        assertEquals("Android phone", DeviceName.of("\u5C0F\u7C73", "\u624B\u673A"))
        assertEquals(DeviceName.MAX, DeviceName.of("A".repeat(200), null).length)
    }

    @Test
    fun outcomesOfAnAnswer() {
        assertEquals(PollOutcome.ANSWER, PollOutcome.of(200))
        assertEquals(PollOutcome.SIGNED_OUT, PollOutcome.of(401))
        assertEquals(PollOutcome.SIGNED_OUT, PollOutcome.of(403))
        assertEquals(PollOutcome.NOT_FOUND, PollOutcome.of(404))
        for (status in listOf(null, 204, 301, 302, 400, 408, 429, 500, 502, 503, 504)) assertEquals("$status", PollOutcome.RETRY, PollOutcome.of(status))
    }

    @Test
    fun aNotFoundIsSignedOutOrAnOldEngine() {
        assertEquals(PollOutcome.Resolution.ENGINE_TOO_OLD, PollOutcome.afterNotFound(200))
        assertEquals(PollOutcome.Resolution.SIGNED_OUT, PollOutcome.afterNotFound(404))
        assertEquals(PollOutcome.Resolution.SIGNED_OUT, PollOutcome.afterNotFound(401))
        assertEquals(PollOutcome.Resolution.RETRY, PollOutcome.afterNotFound(null))
        assertEquals(PollOutcome.Resolution.RETRY, PollOutcome.afterNotFound(502))
    }

    // ---- What a tap opens ----

    private val bases = listOf("https://t01.example.com", "http://192.168.1.20:3000")

    @Test
    fun aPagePathLoadsInTheWebView() {
        assertEquals(TargetDecision.WebView("/"), NoticeTarget.decide("/", bases))
        assertEquals(TargetDecision.WebView("/?openAttention=local:12"), NoticeTarget.decide("/?openAttention=local:12", bases))
        assertEquals(TargetDecision.WebView("/h5?task=9#x"), NoticeTarget.decide("/h5?task=9#x", bases))
    }

    @Test
    fun anAddressOfTheEnginesOwnOriginLoadsInTheWebView() {
        assertEquals(TargetDecision.WebView("/h5?task=9"), NoticeTarget.decide("https://t01.example.com/h5?task=9", bases))
        assertEquals(TargetDecision.WebView("/"), NoticeTarget.decide("http://192.168.1.20:3000/", bases))
        assertEquals("the host in capitals", TargetDecision.WebView("/a"), NoticeTarget.decide("HTTPS://T01.Example.com/a", bases))
    }

    @Test
    fun anotherOriginOpensInTheBrowser() {
        assertEquals(TargetDecision.Browser("https://github.com/o/r/pull/1"), NoticeTarget.decide("https://github.com/o/r/pull/1", bases))
        assertEquals("another port is another origin", TargetDecision.Browser("http://192.168.1.20:3001/"), NoticeTarget.decide("http://192.168.1.20:3001/", bases))
        assertEquals("another scheme is another origin", TargetDecision.Browser("http://t01.example.com/"), NoticeTarget.decide("http://t01.example.com/", bases))
        assertEquals(TargetDecision.Browser("https://github.com/x"), NoticeTarget.decide("https://github.com/x", emptyList()))
    }

    @Test
    fun everythingElseIsIgnored() {
        for (bad in listOf(
            null, "", "//evil.example.com/", "/a\\b", "/a\nb", "/a\u0000b", "javascript:alert(1)", "intent://x#Intent;end", "file:///etc/passwd", "data:text/html,x",
            "t-agent://pair?d=x", "ftp://x/y", "mailto:a@b.c", "relative/path", "https://user:pw@t01.example.com/", "https://", "http://",
            "/" + "p".repeat(Notices.TARGET_MAX),
        )) {
            assertEquals("$bad", TargetDecision.Ignore, NoticeTarget.decide(bad, bases))
        }
    }

    // ---- The saved seq ----

    private fun answer(seq: Long, vararg seqs: Long) = PollAnswer.Notices(seq, seqs.map { notice(seq = it, key = "local:$it") })

    @Test
    fun aFirstPollAsksForNothingAndJoinsAtThePresent() {
        assertNull(NoticeSeq.after(null))
        assertEquals(12L, NoticeSeq.after(12))
        assertEquals("the empty first answer saves the engine's seq", 9L, NoticeSeq.next(null, PollAnswer.Notices(9, emptyList())))
    }

    @Test
    fun theSavedSeqOnlyGoesUpExceptOnAReset() {
        assertEquals(7L, NoticeSeq.next(3, answer(7, 5, 7)))
        assertEquals("a late answer", 7L, NoticeSeq.next(7, answer(5, 4, 5)))
        assertEquals("a notice above the engine's seq", 9L, NoticeSeq.next(3, answer(7, 9)))
        assertEquals("the engine started again: from 0", 0L, NoticeSeq.next(41, PollAnswer.Reset(2)))
        assertEquals(0L, NoticeSeq.next(null, PollAnswer.Reset(0)))
        assertEquals("a bad answer keeps it", 41L, NoticeSeq.next(41, PollAnswer.Invalid))
        assertNull(NoticeSeq.next(null, PollAnswer.Invalid))
    }

    @Test
    fun onlyNewNoticesAreShownEachOnce() {
        val notices = listOf(notice(seq = 5), notice(seq = 3), notice(seq = 4), notice(seq = 4), notice(seq = 6))
        assertEquals(listOf(4L, 5L, 6L), NoticeSeq.fresh(3, notices).map { it.seq })
        assertEquals(listOf(3L, 4L, 5L, 6L), NoticeSeq.fresh(null, notices).map { it.seq })
        assertEquals(listOf(3L, 4L, 5L, 6L), NoticeSeq.fresh(0, notices + notice(seq = 0)).map { it.seq }.filter { it >= 3 })
        assertTrue(NoticeSeq.fresh(6, notices).isEmpty())
    }

    @Test
    fun aResetThenAPollFromZeroShowsTheNewEnginesNotices() {
        var saved: Long? = 41
        saved = NoticeSeq.next(saved, PollAnswer.Reset(2))
        assertEquals(0L, saved)
        val next = PollAnswer.Notices(2, listOf(notice(seq = 1), notice(seq = 2)))
        assertEquals(listOf(1L, 2L), NoticeSeq.fresh(saved, next.notices).map { it.seq })
        assertEquals(2L, NoticeSeq.next(saved, next))
    }

    @Test
    fun theSavedSeqLivesInTheStore() {
        val store = EngineStore(MemoryStore())
        assertNull(store.notifySeq)
        store.notifySeq = 12
        assertEquals(12L, store.notifySeq)
        store.notifySeq = 0
        assertEquals(0L, store.notifySeq)
        store.notifySeq = null
        assertNull(store.notifySeq)
        val raw = MemoryStore()
        raw.putString(EngineStore.NOTIFY_SEQ_KEY, "-5")
        assertNull("a bad saved value is none", EngineStore(raw).notifySeq)
        raw.putString(EngineStore.NOTIFY_SEQ_KEY, "abc")
        assertNull(EngineStore(raw).notifySeq)
    }

    @Test
    fun notificationSettingsAreOnByDefaultAndGoOnSignOut() {
        val memory = MemoryStore()
        val store = EngineStore(memory)
        assertTrue(store.notificationsEnabled)
        assertFalse(store.notifyNeedsSignIn)
        assertFalse(store.notifyPermissionAsked)
        assertNull(store.notifyBase)
        store.notificationsEnabled = false
        store.notifySeq = 8
        store.notifyBase = "https://t01.example.com"
        store.notifyNeedsSignIn = true
        store.notifyPermissionAsked = true
        assertEquals("https://t01.example.com", store.notifyBase)
        store.wipe()
        assertEquals(0, memory.size())
        assertTrue(store.notificationsEnabled)
        raw(memory)
    }

    private fun raw(memory: MemoryStore) {
        memory.putString(EngineStore.NOTIFY_BASE_KEY, "javascript:alert(1)")
        assertNull("a bad saved address is none", EngineStore(memory).notifyBase)
    }

    // ---- The addresses ----

    @Test
    fun theLastGoodAddressIsFirstThenTheEnginesOwnOrder() {
        val cycle = AddressCycle(listOf("https://a.example.com", "http://192.168.1.20:3000", "https://b.example.com"), "http://192.168.1.20:3000")
        assertEquals(listOf("http://192.168.1.20:3000", "https://a.example.com", "https://b.example.com"), cycle.addresses)
        assertEquals("http://192.168.1.20:3000", cycle.current())
        assertEquals(listOf("https://a.example.com"), AddressCycle(listOf("https://a.example.com"), null).addresses)
        assertEquals(listOf("https://a.example.com"), AddressCycle(listOf("https://a.example.com"), "https://a.example.com").addresses)
    }

    @Test
    fun aFailureMovesToTheNextAddressAndEveryOneFailingIsTheSignToBackOff() {
        val cycle = AddressCycle(listOf("https://a.example.com", "https://b.example.com", "https://c.example.com"), null)
        assertEquals("https://a.example.com", cycle.current())
        assertFalse(cycle.failed())
        assertEquals("https://b.example.com", cycle.current())
        assertFalse(cycle.failed())
        assertEquals("https://c.example.com", cycle.current())
        assertTrue("all three failed in a row", cycle.failed())
        assertEquals("https://a.example.com", cycle.current())
        // A success on the way resets the count: the next failures start again.
        assertFalse(cycle.failed())
        cycle.succeeded()
        assertFalse(cycle.failed())
        assertFalse(cycle.failed())
        assertTrue(cycle.failed())
    }

    @Test
    fun oneAddressBacksOffAtOnceAndNoAddressIsNoAnswer() {
        val one = AddressCycle(listOf("https://a.example.com"), null)
        assertTrue(one.failed())
        assertEquals("https://a.example.com", one.current())
        val none = AddressCycle(emptyList(), null)
        assertNull(none.current())
        assertTrue(none.failed())
    }

    // ---- Start and stop ----

    @Test
    fun theConnectionRunsOnlyWhileSignedInAndOn() {
        assertTrue(NotifyPolicy.shouldRun(signedIn = true, enabled = true, needsSignIn = false))
        assertFalse("signed out", NotifyPolicy.shouldRun(signedIn = false, enabled = true, needsSignIn = false))
        assertFalse("turned off", NotifyPolicy.shouldRun(signedIn = true, enabled = false, needsSignIn = false))
        assertFalse("the engine said the login is gone", NotifyPolicy.shouldRun(signedIn = true, enabled = true, needsSignIn = true))
    }

    @Test
    fun thePermissionIsAskedOnceOnAndroid13AndLater() {
        assertTrue(NotifyPolicy.shouldAskPermission(33, granted = false, alreadyAsked = false))
        assertTrue(NotifyPolicy.shouldAskPermission(35, granted = false, alreadyAsked = false))
        assertFalse("Android 12 needs none", NotifyPolicy.shouldAskPermission(32, granted = false, alreadyAsked = false))
        assertFalse("granted", NotifyPolicy.shouldAskPermission(34, granted = true, alreadyAsked = false))
        assertFalse("asked before", NotifyPolicy.shouldAskPermission(34, granted = false, alreadyAsked = true))
    }

    @Test
    fun onlyTheNewestTwentyAreShown() {
        val many = (1..45).map { notice(seq = it.toLong(), key = "local:$it") }
        assertEquals((26L..45L).toList(), NoticeLimits.toShow(many).map { it.seq })
        assertEquals(many.take(5), NoticeLimits.toShow(many.take(5)))
        assertEquals(20, NoticeLimits.toShow(many.take(20)).size)
    }

    @Test
    fun phonesThatStopBackgroundAppsGetAHint() {
        for (maker in listOf("Xiaomi", "xiaomi", "Redmi", "POCO", "HUAWEI", "HONOR", "OPPO", "realme", "OnePlus", "vivo", "iQOO", " Xiaomi ")) assertTrue(maker, OemHint.needed(maker))
        for (maker in listOf("Google", "samsung", "Motorola", "Sony", "", null, "Xiaomix", "vivoish")) assertFalse("$maker", OemHint.needed(maker))
    }
}
