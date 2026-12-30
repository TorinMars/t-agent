package local.tagent.android.rime

import android.content.Context
import java.io.File
import java.io.IOException

/**
 * The learned words as librime keeps them (rime_ice.userdb), for "Learned words" in docs/design/input.md. Every call closes all sessions, so only call it
 * while nothing is composed, on the thread the sessions are used on, once [RimeHost] is ready. Nothing is logged; the files it makes hold words and are
 * removed again.
 */
object UserWords {
    private const val NAME = "rime_ice"

    private fun userFolder(context: Context) = File(RimeHost.root(context), "user")

    private fun dictionary(context: Context) = File(userFolder(context), "$NAME.userdb")

    /** librime's snapshot of the dictionary ("code <Tab> word <Tab> c=N d=N t=N" lines); "" while nothing was learned. */
    fun snapshot(context: Context): String {
        check(RimeHost.state == RimeHost.State.READY)
        RimeNative.closeSessions()
        val folder = File(String(RimeNative.userDataSyncDir() ?: ByteArray(0), Charsets.UTF_8))
        val file = File(folder, "$NAME.userdb.txt")
        file.delete()
        if (!dictionary(context).exists()) return ""
        try {
            if (!RimeNative.backupUserDict(NAME.toByteArray()) || !file.isFile) throw IOException("the dictionary cannot be read")
            return file.readText()
        } finally {
            file.delete()
        }
    }

    /** Merges "word <Tab> code <Tab> count" lines into the dictionary; a negative count deletes the word. */
    fun write(context: Context, lines: String) {
        check(RimeHost.state == RimeHost.State.READY)
        if (lines.isEmpty()) return
        RimeNative.closeSessions()
        val file = File(context.cacheDir, "user-words-import.tsv")
        try {
            file.writeText(lines)
            if (RimeNative.importUserDict(NAME.toByteArray(), file.absolutePath.toByteArray()) < 0) throw IOException("the dictionary cannot be written")
        } finally {
            file.delete()
        }
    }

    /** Removes everything learned on this phone. */
    fun clear(context: Context) {
        if (RimeHost.state == RimeHost.State.READY) RimeNative.closeSessions()
        if (!dictionary(context).deleteRecursively()) throw IOException("the dictionary cannot be removed")
        File(userFolder(context), "sync").deleteRecursively()
    }
}
