package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineStoreTest {
    private val k = LinkedEngine("K01", "k-1", listOf("https://k.example.com", "http://192.168.1.30:3000"))
    private val engine = SavedEngine("T01", "t-1", listOf("https://t01.example.com", "http://192.168.1.20:3000"), listOf(k))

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
        assertEquals(link.linked, EngineStore(backing).engine?.linked)
    }

    @Test
    fun anEngineWithoutAUsableAddressIsNotSaved() {
        val backing = MemoryStore()
        val store = EngineStore(backing)
        assertFalse(store.save(SavedEngine("T01", "t-1", listOf("ftp://x", "nope"), emptyList())))
        assertFalse(store.save(SavedEngine("", "t-1", listOf("https://a.com"), emptyList())))
        assertFalse(store.save(SavedEngine("T01", "bad id", listOf("https://a.com"), emptyList())))
        assertEquals(0, backing.size())
    }

    @Test
    fun savedTextIsCheckedAgainWhenRead() {
        val backing = MemoryStore()
        backing.putString(EngineStore.ENGINE_KEY, """{"name":"T01","id":"t-1","urls":["https://a.com/","javascript:x","https://a.com"],"linked":[{"name":"K","id":"bad_id","urls":["https://k.com"]},{"name":"M","id":"m-1","urls":["ftp://x"]},{"name":"Z","id":"z-1","urls":["https://z.com"]}]}""")
        val read = EngineStore(backing).engine!!
        assertEquals(listOf("https://a.com"), read.urls)
        assertEquals(listOf("Z"), read.linked.map { it.name })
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
    fun atMostSixAddressesAndFourLinkedEngines() {
        val many = SavedEngine(
            "T01", "t-1", (1..9).map { "https://h$it.example.com" },
            (1..6).map { LinkedEngine("K$it", "k-$it", listOf("https://k$it.example.com")) },
        )
        val clean = many.sanitized()!!
        assertEquals(6, clean.urls.size)
        assertEquals(4, clean.linked.size)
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
    fun takingALinkedEngineKeepsTheOneItReplaces() {
        val taken = SavedEngine.taking(k, engine)
        assertEquals("K01", taken.name)
        assertEquals("k-1", taken.id)
        assertEquals(k.urls, taken.urls)
        assertEquals(listOf("T01"), taken.linked.map { it.name })
        assertEquals(engine.urls, taken.linked[0].urls)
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
}
