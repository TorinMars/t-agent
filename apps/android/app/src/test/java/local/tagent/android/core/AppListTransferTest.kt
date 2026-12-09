package local.tagent.android.core

import local.tagent.android.core.AppListTransfer.Problem
import local.tagent.android.core.AppListTransfer.Result
import local.tagent.android.core.VpnApps.Mode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppListTransferTest {
    // The owner's list from the ClashMetaForAndroid fork, as that app copies it.
    private val ownerPackages = listOf(
        "com.android.chrome", "com.android.providers.downloads", "com.android.providers.downloads.ui", "com.android.vending", "com.anthropic.claude",
        "com.giffgaffmobile.controller", "com.google.android.accessibility.switchaccess", "com.google.android.apps.authenticator2",
        "com.google.android.configupdater", "com.google.android.gm", "com.google.android.gms", "com.google.android.gsf", "com.google.android.marvin.talkback",
        "com.google.android.printservice.recommendation", "com.google.android.webview", "com.google.android.youtube", "com.hellotalk", "com.instagram.android",
        "com.microsoft.office.outlook", "com.openai.chatgpt", "com.twitter.android", "org.telegram.messenger", "xyz.chatboxapp.chatbox",
    )
    private val ownerJson = """{"format":"cmfa-access-control","version":1,"mode":"AcceptSelected","packages":[""" +
        ownerPackages.joinToString(",") { "\"$it\"" } + "]}"

    private fun imported(text: String?): AppListTransfer.Imported {
        val result = AppListTransfer.decode(text)
        assertTrue("expected a list, got $result", result is Result.Success)
        return (result as Result.Success).list
    }

    private fun problem(text: String?): Problem? = (AppListTransfer.decode(text) as? Result.Failure)?.problem

    @Test
    fun theOwnersListFromTheFork() {
        val list = imported(ownerJson)
        assertEquals(Mode.ALLOW, list.mode)
        assertEquals(23, list.packages.size)
        assertEquals(ownerPackages.sorted(), list.packages)
        assertEquals(emptyList<String>(), list.invalid)
        assertEquals(0, list.overLimit)
        val applied = AppListTransfer.apply(VpnApps.Selection(Mode.DENY, listOf("com.other.app")), list)
        assertEquals(VpnApps.Selection(Mode.ALLOW, ownerPackages.sorted()), applied)
        // T-Agent itself is not added: with "only selected" it connects directly.
        assertTrue("local.tagent.android" !in applied.packages)
    }

    @Test
    fun theForksModes() {
        for ((name, mode) in listOf("AcceptSelected" to Mode.ALLOW, "DenySelected" to Mode.DENY, "AllowAll" to Mode.ALL)) {
            assertEquals(mode, imported("""{"format":"cmfa-access-control","version":1,"mode":"$name","packages":["com.a.app"]}""").mode)
            assertEquals(name, AppListTransfer.forkMode(mode))
        }
    }

    @Test
    fun aPlainListKeepsTheCurrentMode() {
        val list = imported("org.telegram.messenger\r\n  com.android.chrome  \n\ncom.android.chrome\n")
        assertNull(list.mode)
        assertEquals(listOf("com.android.chrome", "org.telegram.messenger"), list.packages)
        assertEquals(VpnApps.Selection(Mode.DENY, list.packages), AppListTransfer.apply(VpnApps.Selection(Mode.DENY, listOf("x.y")), list))
        assertEquals(listOf("com.a.app"), imported("com.a.app").packages)
    }

    @Test
    fun aByteOrderMarkAndSpacesAreIgnored() {
        assertEquals(23, imported("﻿" + ownerJson).packages.size)
        assertEquals(23, imported("  \n﻿  " + ownerJson + "\n\n").packages.size)
        assertEquals(listOf("com.a.app"), imported("﻿com.a.app\n").packages)
    }

    @Test
    fun badNamesAreLeftOutAndTold() {
        val list = imported("""{"format":"cmfa-access-control","version":1,"mode":"DenySelected","packages":["com.a.app","bad name","nodots","bad name",7,"org.b.app"]}""")
        assertEquals(listOf("com.a.app", "org.b.app"), list.packages)
        assertEquals(listOf("bad name", "nodots", "7"), list.invalid)
        val plain = imported("com.a.app\n1bad.name\n")
        assertEquals(listOf("com.a.app"), plain.packages)
        assertEquals(listOf("1bad.name"), plain.invalid)
    }

    @Test
    fun atMost500Apps() {
        val names = (0 until 520).map { "com.example.app%03d".format(it) }
        val list = imported("""{"format":"cmfa-access-control","version":1,"mode":"AcceptSelected","packages":[${names.joinToString(",") { "\"$it\"" }}]}""")
        assertEquals(VpnApps.MAX_PACKAGES, list.packages.size)
        assertEquals(names.take(500), list.packages)
        assertEquals(20, list.overLimit)
        assertEquals(500, imported(names.take(500).joinToString("\n")).packages.size)
        assertEquals(0, imported(names.take(500).joinToString("\n")).overLimit)
    }

    @Test
    fun eachProblem() {
        for (empty in listOf(null, "", "   \n ", "﻿", " ﻿ \n")) assertEquals(empty, Problem.EMPTY, problem(empty))
        assertEquals(Problem.TOO_LARGE, problem("com.a.app\n" + " ".repeat(AppListTransfer.MAX_TEXT)))
        for (other in listOf("hello", "https://example.com/x", "{not json", "{}", "[\"com.a.app\"]", """{"format":"other","version":1,"mode":"AllowAll","packages":[]}""",
            """{"format":"cmfa-access-control","version":1,"mode":"AllowAll"}""", """{"format":"cmfa-access-control","version":1,"mode":"AllowAll","packages":"com.a.app"}""")) {
            assertEquals(other, Problem.NOT_A_LIST, problem(other))
        }
        for (version in listOf("2", "0", "\"1\"", "1.5", "null")) {
            assertEquals(version, Problem.UNSUPPORTED_VERSION, problem("""{"format":"cmfa-access-control","version":$version,"mode":"AllowAll","packages":[]}"""))
        }
        assertEquals(Problem.UNSUPPORTED_VERSION, problem("""{"format":"cmfa-access-control","mode":"AllowAll","packages":[]}"""))
        for (mode in listOf("\"allow\"", "\"Other\"", "null", "1")) {
            assertEquals(mode, Problem.INVALID_MODE, problem("""{"format":"cmfa-access-control","version":1,"mode":$mode,"packages":[]}"""))
        }
    }

    @Test
    fun anEmptyListFromTheForkIsAList() {
        val list = imported("""{"format":"cmfa-access-control","version":1,"mode":"AllowAll","packages":[]}""")
        assertEquals(Mode.ALL, list.mode)
        assertEquals(emptyList<String>(), list.packages)
    }

    @Test
    fun copyThenPasteGivesTheSameChoice() {
        for (selection in listOf(
            VpnApps.Selection(Mode.ALLOW, ownerPackages.sorted()),
            VpnApps.Selection(Mode.DENY, listOf("com.a.app", "local.tagent.android")),
            VpnApps.Selection(Mode.ALL, emptyList()),
            VpnApps.Selection(Mode.ALL, listOf("com.a.app")),
        )) {
            val text = AppListTransfer.encode(selection)
            assertEquals(selection, AppListTransfer.apply(VpnApps.Selection.DEFAULT, imported(text)))
        }
    }

    @Test
    fun copyWritesTheForksFormat() {
        val text = AppListTransfer.encode(VpnApps.Selection(Mode.ALLOW, listOf("org.b.app", "com.a.app")))
        val value = Json.parse(text) as Map<*, *>
        assertEquals("cmfa-access-control", value["format"])
        assertEquals(1.0, value["version"])
        assertEquals("AcceptSelected", value["mode"])
        assertEquals(listOf("com.a.app", "org.b.app"), value["packages"])
        assertEquals(
            "{\n  \"format\": \"cmfa-access-control\",\n  \"version\": 1,\n  \"mode\": \"AcceptSelected\",\n  \"packages\": [\n    \"com.a.app\",\n    \"org.b.app\"\n  ]\n}",
            text,
        )
        assertEquals("[]", (Json.write((Json.parse(AppListTransfer.encode(VpnApps.Selection(Mode.DENY, emptyList()))) as Map<*, *>)["packages"])))
    }
}
