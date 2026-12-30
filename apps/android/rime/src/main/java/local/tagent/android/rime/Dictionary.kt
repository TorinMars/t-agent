package local.tagent.android.rime

import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * The rime-ice dictionary of this phone. The APK carries none of it ("Dictionaries" in docs/design/input-dictionaries-and-licences.md): the pinned release is
 * downloaded on first use ([DictionaryDownload]), checked against its SHA-256 and unpacked here. Plain Kotlin, covered by DictionaryTest.
 *
 * In `root` (filesDir/rime): `shared/` is librime's shared data folder, `dictionary-of` names the release it came from.
 */
object Dictionary {
    /** What the release holds that this keyboard does not offer; the same list as LEFT_OUT of apps/input-shared/assemble.py. */
    val LEFT_OUT = listOf("squirrel.yaml", "weasel.yaml", "double_pinyin*", "t9.schema.yaml")

    // The release is about 50 MB unpacked: far more than this is not what was pinned.
    private const val MOST_BYTES = 300L * 1024 * 1024

    private fun marker(root: File) = File(root, "dictionary-of")

    fun installed(root: File, sha256: String): Boolean =
        File(root, "shared").isDirectory && runCatching { marker(root).readText() }.getOrNull() == sha256

    fun leftOut(name: String): Boolean = LEFT_OUT.any { pattern ->
        if (pattern.endsWith("*")) name.startsWith(pattern.dropLast(1)) else name == pattern
    }

    /** The path of a zip member inside the folder it is unpacked into; an unsafe one throws. */
    fun safeName(name: String): String {
        val parts = name.split('/').filter { it.isNotEmpty() && it != "." }
        require(parts.isNotEmpty() && !name.startsWith("/") && '\\' !in name && ".." !in parts) { "unsafe path in the archive" }
        return parts.joinToString("/")
    }

    fun sha256(input: InputStream): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(1 shl 16)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /** Puts the release in [zip] into place. Nothing changes unless its SHA-256 is [sha256] and it unpacks completely. */
    fun install(root: File, zip: File, sha256: String) {
        check(zip.inputStream().use(::sha256) == sha256) { "checksum mismatch" }
        val incoming = File(root, "shared.new")
        incoming.deleteRecursively()
        check(incoming.mkdirs()) { "cannot create the folder" }
        var written = 0L
        try {
            ZipInputStream(zip.inputStream().buffered()).use { source ->
                while (true) {
                    val entry = source.nextEntry ?: break
                    val name = safeName(entry.name)
                    if (leftOut(name.substringBefore('/'))) continue
                    val target = File(incoming, name)
                    if (entry.isDirectory) {
                        target.mkdirs()
                        continue
                    }
                    target.parentFile?.mkdirs()
                    target.outputStream().use { out ->
                        val buffer = ByteArray(1 shl 16)
                        while (true) {
                            val n = source.read(buffer)
                            if (n < 0) break
                            written += n
                            check(written <= MOST_BYTES) { "the archive is too large" }
                            out.write(buffer, 0, n)
                        }
                    }
                }
            }
            val shared = File(root, "shared")
            marker(root).delete()
            shared.deleteRecursively()
            check(incoming.renameTo(shared)) { "cannot move the data into place" }
            marker(root).writeText(sha256)
        } finally {
            incoming.deleteRecursively()
        }
    }
}

/** The English word frequency list beside the dictionary: `en_50k.txt`, and `frequency-of` names the file it is. */
object WordFrequency {
    fun file(root: File) = File(root, "en_50k.txt")

    private fun marker(root: File) = File(root, "frequency-of")

    fun installed(root: File, sha256: String): Boolean = file(root).isFile && runCatching { marker(root).readText() }.getOrNull() == sha256

    /** Puts the downloaded [list] into place. Nothing changes unless its SHA-256 is [sha256]. */
    fun install(root: File, list: File, sha256: String) {
        check(list.inputStream().use(Dictionary::sha256) == sha256) { "checksum mismatch" }
        root.mkdirs()
        marker(root).delete()
        val incoming = File(root, "en_50k.new")
        list.copyTo(incoming, overwrite = true)
        check(incoming.renameTo(file(root))) { "cannot move the data into place" }
        marker(root).writeText(sha256)
    }
}
