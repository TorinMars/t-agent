package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineStoreTest {
    private val engine = SavedEngine("T01", "t-1", listOf("https://t01.example.com", "http://192.168.1.20:3000"))

    @Test
    fun saveAndLoad() {
        val backing = MemoryStore()
        val store = EngineStore(backing)
        assertNull(store.engine)
        assertTrue(store.save(engine))
        assertEquals(engine, EngineStore(backing).engine)
    }

    @Test
    fun theCodeIsNeverPartOfTheSavedText() {
        val backing = MemoryStore()
        val link = Fixtures.parsed()!!
        EngineStore(backing).save(SavedEngine.fromLink(link))
        val text = backing.getString(EngineStore.ENGINE_KEY)!!
        assertFalse(text.contains(link.code))
        assertFalse(text.contains("code"))
        assertFalse(text.contains("app-pair"))
        assertEquals(link.name, EngineStore(backing).engine?.name)
        assertFalse("the app keeps one engine: no linked engines are saved", text.contains("linked") || text.contains("K01"))
    }

    @Test
    fun anEngineWithoutAUsableAddressIsNotSaved() {
        val backing = MemoryStore()
        val store = EngineStore(backing)
        assertFalse(store.save(SavedEngine("T01", "t-1", listOf("ftp://x", "nope"))))
        assertFalse(store.save(SavedEngine("", "t-1", listOf("https://a.com"))))
        assertFalse(store.save(SavedEngine("T01", "bad id", listOf("https://a.com"))))
        assertEquals(0, backing.size())
    }

    @Test
    fun savedTextIsCheckedAgainWhenRead() {
        val backing = MemoryStore()
        backing.putString(EngineStore.ENGINE_KEY, """{"name":"T01","id":"t-1","urls":["https://a.com/","javascript:x","https://a.com"],"linked":[{"name":"K","id":"bad_id","urls":["https://k.com"]},{"name":"M","id":"m-1","urls":["ftp://x"]},{"name":"Z","id":"z-1","urls":["https://z.com"]}]}""")
        val read = EngineStore(backing).engine!!
        assertEquals(listOf("https://a.com"), read.urls)
        assertEquals(SavedEngine("T01", "t-1", listOf("https://a.com")), read)
    }

    @Test
    fun anEngineSavedByAnOlderVersionWithLinkedEnginesStillReads() {
        // Older versions kept the linked engines to open while the engine was down; they are ignored, and the next save leaves them out.
        val backing = MemoryStore()
        backing.putString(EngineStore.ENGINE_KEY, """{"name":"T01","id":"t-1","urls":["https://t01.example.com"],"linked":[{"name":"K01","id":"k-1","urls":["https://k.example.com"]},"damaged",{"x":1}]}""")
        val store = EngineStore(backing)
        assertEquals(SavedEngine("T01", "t-1", listOf("https://t01.example.com")), store.engine)
        assertTrue(store.save(store.engine!!))
        assertFalse(backing.getString(EngineStore.ENGINE_KEY)!!.contains("linked"))
    }

    @Test
    fun theMainEngineFlagIsClearedByANewSignInAndBySignOut() {
        val backing = MemoryStore()
        val store = EngineStore(backing)
        assertNull(store.mainEngineOnly)
        store.mainEngineOnly = "T01"
        assertEquals("T01", EngineStore(backing).mainEngineOnly)
        store.mainEngineOnly = "  "
        assertNull("a name that is not valid is not kept", store.mainEngineOnly)
        store.mainEngineOnly = "T01"
        assertTrue(store.save(engine))
        assertNull("a new sign-in clears it", store.mainEngineOnly)
        store.mainEngineOnly = "T01"
        store.wipe()
        assertNull("sign out clears it", store.mainEngineOnly)
    }

    @Test
    fun damagedTextIsNothing() {
        val backing = MemoryStore()
        for (text in listOf("", "not json", "[]", """{"name":"T"}""", """{"name":1,"id":"","urls":[]}""", """{"name":"T","id":"","urls":[1]}""")) {
            backing.putString(EngineStore.ENGINE_KEY, text)
            assertNull("text: $text", EngineStore(backing).engine)
        }
    }

    @Test
    fun atMostSixAddresses() {
        val many = SavedEngine("T01", "t-1", (1..9).map { "https://h$it.example.com" })
        assertEquals(6, many.sanitized()!!.urls.size)
    }

    @Test
    fun aTypedAddressIsAnEngineWithItsHostAsName() {
        val manual = SavedEngine.manual("http://192.168.1.20:3000")
        assertEquals("192.168.1.20", manual.name)
        assertEquals("", manual.id)
        assertNotNull(manual.sanitized())
        assertEquals("http://192.168.1.20:3000", manual.primaryUrl)
    }

    @Test
    fun lockSettingAndWipe() {
        val backing = MemoryStore()
        val store = EngineStore(backing)
        assertFalse(store.lockEnabled)
        store.lockEnabled = true
        assertTrue(EngineStore(backing).lockEnabled)
        store.save(engine)
        store.wipe()
        assertNull(store.engine)
        assertFalse(store.lockEnabled)
        assertEquals(0, backing.size())
    }

    @Test
    fun clearEngineKeepsTheLockSetting() {
        val store = EngineStore(MemoryStore())
        store.save(engine)
        store.lockEnabled = true
        store.clearEngine()
        assertNull(store.engine)
        assertTrue(store.lockEnabled)
    }

    @Test
    fun autoInstallSwitchIsOnByDefaultAndStaysAfterSignOut() {
        val backing = MemoryStore()
        val store = EngineStore(backing)
        assertTrue("on by default", store.autoInstallUpdates)
        store.autoInstallUpdates = false
        assertFalse(EngineStore(backing).autoInstallUpdates)
        store.save(engine)
        store.wipe()
        assertFalse("a setting of this phone, not of the login", EngineStore(backing).autoInstallUpdates)
        store.autoInstallUpdates = true
        assertTrue(EngineStore(backing).autoInstallUpdates)
    }

    @Test
    fun edgeDrawerSwitchIsOffByDefaultAndKeepsAChoice() {
        val backing = MemoryStore()
        val store = EngineStore(backing)
        assertFalse("the left edge is the system's Back", store.edgeDrawer)
        store.edgeDrawer = true
        store.save(engine)
        store.wipe()
        assertTrue("a setting of this phone, not of the login", EngineStore(backing).edgeDrawer)
    }
}
