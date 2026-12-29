package local.tagent.android.rime

import android.os.ParcelFileDescriptor
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File

/** Installs the pinned release from /data/local/tmp/rime-ice.zip (`adb push` it there first), so that a test run needs no network. */
object TestDictionary {
    fun install() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val root = RimeHost.root(context)
        if (Dictionary.installed(root, DictionaryDownload.SHA256)) return
        val zip = File(context.cacheDir, "rime-ice.zip")
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand("cat /data/local/tmp/rime-ice.zip")).use { input ->
            zip.outputStream().use { input.copyTo(it) }
        }
        Dictionary.install(root, zip, DictionaryDownload.SHA256)
        zip.delete()
    }
}
