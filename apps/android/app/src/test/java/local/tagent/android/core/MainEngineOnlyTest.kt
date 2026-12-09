package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The refusal of an engine that is not the main one ("Signed in to another engine" in docs/design/android-app.md). */
class MainEngineOnlyTest {
    private val refusal = """{"error":"APP_MAIN_ENGINE_ONLY","message":"The T-Agent app works only with T01, the main engine.","main":{"instance_id":"t-1","name":"T01","url":null}}"""

    @Test
    fun theRefusalNamesTheMainEngine() {
        assertEquals("T01", MainEngineOnly.nameOf(409, refusal))
        assertEquals("the main engine", MainEngineOnly.nameOf(409, """{"error":"APP_MAIN_ENGINE_ONLY"}"""))
        assertEquals("the main engine", MainEngineOnly.nameOf(409, """{"error":"APP_MAIN_ENGINE_ONLY","main":{"name":"bad\u0007name"}}"""))
        assertEquals("Sign in to the main engine T01", MainEngineOnly.text("T01"))
    }

    @Test
    fun anythingElseIsNotTheRefusal() {
        assertNull(MainEngineOnly.nameOf(200, refusal))
        assertNull(MainEngineOnly.nameOf(null, refusal))
        assertNull(MainEngineOnly.nameOf(409, """{"error":"MAIN_ENGINE_ONLY","main":{"name":"T01"}}"""))
        assertNull(MainEngineOnly.nameOf(409, "not json"))
        assertNull(MainEngineOnly.nameOf(409, ""))
        assertNull(MainEngineOnly.nameOf(409, null))
        assertNull(MainEngineOnly.nameOf(409, "[]"))
    }

    @Test
    fun theFlagFollowsTheAnswers() {
        assertEquals("T01", MainEngineOnly.next(null, 409, refusal))
        assertEquals("T01", MainEngineOnly.next("T01", null, null))
        assertEquals("a failure keeps it", "T01", MainEngineOnly.next("T01", 502, "Bad gateway"))
        assertEquals("T01", MainEngineOnly.next("T01", 401, ""))
        assertNull("an answer that works clears it", MainEngineOnly.next("T01", 200, "{}"))
        assertNull(MainEngineOnly.next("T01", 304, ""))
        assertNull(MainEngineOnly.next(null, 404, ""))
    }
}
