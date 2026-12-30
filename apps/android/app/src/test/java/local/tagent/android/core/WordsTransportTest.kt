package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Test

class WordsTransportTest {
    @Test
    fun wordsGoOverHttpsLoopbackOrThePrivateNetworkOnly() {
        for (url in listOf("https://agent.example.com", "https://192.168.1.5:3000", "http://127.0.0.1:3000", "http://localhost:3000", "http://10.8.8.10:3000")) {
            assertEquals(url, true, WordsTransport.allowed(url, null))
        }
        for (url in listOf("http://192.168.1.57:3000", "http://mac.local:3000", "http://10.9.0.1", "http://127.example.com", "ftp://127.0.0.1", "nonsense")) {
            assertEquals(url, false, WordsTransport.allowed(url, null))
        }
        assertEquals(true, WordsTransport.allowed("http://10.20.0.10:3000", "10.20.0.0/24"))
        assertEquals(false, WordsTransport.allowed("http://10.8.8.10:3000", "10.20.0.0/24"))
    }
}
