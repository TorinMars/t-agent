package local.tagent.android.rime

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class DictionaryTest {
    private val root = Files.createTempDirectory("dictionary").toFile()

    @After
    fun clean() {
        root.deleteRecursively()
    }

    private fun zip(vararg names: String): Pair<File, String> {
        val file = File(root, "release.zip")
        ZipOutputStream(file.outputStream()).use { out ->
            for (name in names) {
                out.putNextEntry(ZipEntry(name))
                out.write(name.toByteArray())
                out.closeEntry()
            }
        }
        return file to file.inputStream().use(Dictionary::sha256)
    }

    @Test
    fun theReleaseIsUnpackedWithoutWhatTheKeyboardDoesNotOffer() {
        val (file, sum) = zip("rime_ice.schema.yaml", "cn_dicts/base.dict.yaml", "squirrel.yaml", "double_pinyin_flypy.schema.yaml", "t9.schema.yaml")
        Dictionary.install(root, file, sum)
        assertTrue(Dictionary.installed(root, sum))
        val shared = File(root, "shared")
        assertTrue(File(shared, "rime_ice.schema.yaml").isFile)
        assertTrue(File(shared, "cn_dicts/base.dict.yaml").isFile)
        assertEquals(listOf("cn_dicts", "rime_ice.schema.yaml"), shared.list()!!.sorted())
        assertFalse(Dictionary.installed(root, "another"))
    }

    @Test
    fun aWrongChecksumChangesNothing() {
        val (good, sum) = zip("rime_ice.schema.yaml")
        Dictionary.install(root, good, sum)
        val (other, _) = zip("other.yaml")
        assertThrows(IllegalStateException::class.java) { Dictionary.install(root, other, sum) }
        assertTrue(Dictionary.installed(root, sum))
        assertTrue(File(root, "shared/rime_ice.schema.yaml").isFile)
    }

    @Test
    fun aPathThatLeavesTheFolderIsRefused() {
        for (name in listOf("../outside", "a/../../outside", "/absolute", "a\\b", "")) {
            assertThrows(IllegalArgumentException::class.java) { Dictionary.safeName(name) }
        }
        val (file, sum) = zip("rime_ice.schema.yaml", "../outside")
        assertThrows(IllegalArgumentException::class.java) { Dictionary.install(root, file, sum) }
        assertFalse(Dictionary.installed(root, sum))
        assertFalse(File(root, "shared.new").exists())
    }
}
