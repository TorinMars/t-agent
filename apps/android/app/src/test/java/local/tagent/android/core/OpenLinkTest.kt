package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OpenLinkTest {
    @Test
    fun pagePathsOfTheEngineAreValid() {
        val good = listOf(
            "/", "/h5", "/h5?proto=pr-abcde12345", "/h5?proto=pr-abcde12345&screen=cart", "/h5?x=%2F%2Fevil.example", "/?openAttention=local:12", "/h5#section", "/a/b/c.html",
        )
        for (path in good) assertTrue(path, OpenLink.validPath(path))
        assertTrue("the limit itself", OpenLink.validPath("/" + "a".repeat(OpenLink.MAX_PATH - 1)))
    }

    @Test
    fun everythingElseIsRefused() {
        val refused = listOf(
            "", "h5", "h5?x=1", "https://evil.example/", "http://evil.example", "javascript:alert(1)", "data:text/html,x", "intent://x#Intent;end", "t-agent://pair?d=x",
            "//evil.example", "//evil.example/h5", "/\\evil.example", "/\\\\evil.example", "/h5\\x", "\\evil", " /h5", "/h5 x", "/h5\n", "/h5\r\nSet-Cookie: a=b", "/h5\t",
            "/h5\u0000", "/h5\u007f", "/hé", "/h5‮",
            "/%2Fevil.example", "/%2f%2fevil.example", "/%5Cevil.example", "/%5cevil.example", "/h5%0d%0aX: y", "/h5%00", "/%E0%A4%A", "/h5?x=%5C", "/%C0%AF",
            "/open", "/open?to=%2Fh5", "/OPEN", "/open/", "/" + "a".repeat(OpenLink.MAX_PATH),
        )
        for (path in refused) assertFalse(path, OpenLink.validPath(path))
        assertFalse(OpenLink.validPath(null))
    }

    @Test
    fun theLinkOfTheHandoffPageGivesItsPath() {
        assertEquals("/h5?proto=pr-abcde12345", OpenLink.pathOf("t-agent://open?to=%2Fh5%3Fproto%3Dpr-abcde12345"))
        assertEquals("/h5?proto=pr-abcde12345&screen=cart", OpenLink.pathOf("t-agent://open?to=%2Fh5%3Fproto%3Dpr-abcde12345%26screen%3Dcart"))
        assertEquals("/h5?proto=pr-abcde12345", OpenLink.pathOf("T-Agent://OPEN?to=%2Fh5%3Fproto%3Dpr-abcde12345#Intent;end"))
        assertEquals("/h5", OpenLink.pathOf("t-agent://open?x=1&to=%2Fh5&y=2"))
        assertEquals("/h5?x=%2F%2Fevil.example", OpenLink.pathOf("t-agent://open?to=%2Fh5%3Fx%3D%252F%252Fevil.example"))
    }

    @Test
    fun aLinkThatIsNotOursOrNotSafeGivesNothing() {
        val refused = listOf(
            null, "", "t-agent://open", "t-agent://open?", "t-agent://open?to", "t-agent://open?to=", "t-agent://open?x=%2Fh5", "t-agent://openx?to=%2Fh5", "t-agent://open/?to=%2Fh5",
            "t-agent://pair?to=%2Fh5", "https://t.example/open?to=%2Fh5", "t-agent://open?to=%2Fh5&to=%2Fh5", "t-agent://open?TO=%2Fh5",
            "t-agent://open?to=https%3A%2F%2Fevil.example%2F", "t-agent://open?to=%2F%2Fevil.example", "t-agent://open?to=%2F%5Cevil.example", "t-agent://open?to=javascript%3Aalert(1)",
            "t-agent://open?to=%2F%252Fevil.example", "t-agent://open?to=%2F%255Cevil.example", "t-agent://open?to=%2Fh5%0D%0AX%3Ay", "t-agent://open?to=%2Fopen%3Fto%3D%252Fh5",
            "t-agent://open?to=%2Fh5%", "t-agent://open?to=%2Fh5%2", "t-agent://open?to=%2Fh5%zz", "t-agent://open?to=%E0%A4%A", "t-agent://open?to=/h5é",
            "t-agent://open?to=%2F" + "a".repeat(OpenLink.MAX_PATH),
        )
        for (link in refused) assertNull(link ?: "null", OpenLink.pathOf(link))
        // A plus is a plus, not a space (a space is not allowed in a path).
        assertEquals("/h5?a=b+c", OpenLink.pathOf("t-agent://open?to=%2Fh5%3Fa%3Db%2Bc"))
    }
}
