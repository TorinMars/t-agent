package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OwnRulesTest {
    @Test
    fun theWholeDomainIsNeverASharedEnding() {
        assertEquals("example.com", OwnRules.suffixOf("api.voice.example.com"))
        assertEquals("example.com.cn", OwnRules.suffixOf("a.b.example.com.cn"))
        assertEquals("oss-cn-beijing.aliyuncs.com", OwnRules.suffixOf("x.oss-cn-beijing.aliyuncs.com"))
        assertNull(OwnRules.suffixOf("com.cn"))
        assertNull(OwnRules.suffixOf("localhost"))
    }

    @Test
    fun whatAConnectionCanMatch() {
        assertEquals(listOf(OwnRules.Kind.HOST, OwnRules.Kind.SUFFIX), OwnRules.matches("a.example.com").map { it.kind })
        assertEquals(listOf(OwnRules.Match(OwnRules.Kind.IP, "203.0.113.9")), OwnRules.matches("203.0.113.9"))
        assertEquals(OwnRules.Kind.IP, OwnRules.matches("2001:db8::1").single().kind)
    }

    @Test
    fun theAnswerOfTheEngine() {
        val view = OwnRules.parse("""{"rules":[{"id":"abc123","type":"host","value":"a.com","target":"X","applied":false}],"groups":["X"]}""")!!
        assertEquals(false, view.rules.single().applied)
        assertEquals(listOf("X"), view.groups)
        assertNull(OwnRules.parse("nope"))
        assertEquals("http://h/api/android-app/vpn-config/rules/abc", OwnRules.rulesUrl("http://h/", "abc"))
    }
}
