package local.tagent.android.keyboard

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.UiAutomation
import android.content.Intent
import android.graphics.Rect
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.AfterClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith
import local.tagent.android.rime.Dictionary
import local.tagent.android.rime.DictionaryDownload
import local.tagent.android.rime.RimeHost
import java.io.File

/**
 * The real keyboard on the device, touched key by key, with fixed test input. It makes T-Input the current keyboard for the run and puts the
 * previous one back. Screenshots go to /data/local/tmp/tinput-shots/.
 */
@RunWith(AndroidJUnit4::class)
class KeyboardOnDeviceTest {

    @Test
    fun pinyinIsTypedThroughTheKeyboard() = withField { read ->
        screenshot("home")
        type("nihao")
        awaitNode("\u4f60\u597d")
        tap("Space")
        await { read() == "\u4f60\u597d" }
        type("jintiantianqi")
        awaitNode("\u4eca\u5929\u5929\u6c14")
        screenshot("typing")
        tap("Show all candidates")
        awaitNode("All candidates")
        screenshot("grid")
        tap("Collapse")
        tap("\u4eca\u5929\u5929\u6c14")
        await { read() == "\u4f60\u597d\u4eca\u5929\u5929\u6c14" }
        tap("Delete")
        await { read() == "\u4f60\u597d\u4eca\u5929\u5929" }
    }

    @Test
    fun englishAndSymbols() = withField { read ->
        tap("Chinese or English")
        tap("Shift")
        type("hi")
        tap("Space")
        await { read() == "Hi " }
        screenshot("english")
        tap("Numbers and symbols")
        screenshot("symbols-english")
        tap("Letters")
        tap("Chinese or English")
        tap("Numbers and symbols")
        screenshot("symbols")
        tap("1")
        tap("More symbols")
        screenshot("symbols-more")
        tap("\u300a")
        await { read() == "Hi 1\u300a" }
        tap("Letters")
    }

    @Test
    fun aPasswordFieldTypesPlainLetters() = withField(password = true) { read ->
        awaitNode("Password field. Microphone is off and nothing you type is learned or synced.")
        type("ni")
        await { read() == "ni" }
        screenshot("password")
    }

    @Test
    fun settings() {
        // It runs in the keyboard's process, so it is started as the system would.
        shell("am start -W -n ${context.packageName}/local.tagent.android.keyboard.KeyboardSettingsActivity")
        awaitNode("T-Input settings")
        SystemClock.sleep(800)
        screenshot("settings")
        automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
    }

    private fun withField(password: Boolean = false, body: (() -> String) -> Unit) {
        val intent = Intent(context, TestFieldActivity::class.java).putExtra("password", password)
        ActivityScenario.launch<TestFieldActivity>(intent).use { scenario ->
            val read = {
                var text = ""
                scenario.onActivity { text = it.field.text.toString() }
                text
            }
            awaitNode("Space")
            // The dictionary is compiled on the first run.
            if (!password) awaitNode("T-Input · Pinyin", 120_000)
            SystemClock.sleep(500)
            body(read)
        }
    }

    private fun type(letters: String) = letters.forEach { tap(it.toString()) }

    private fun tap(label: String) {
        val bounds = Rect().also { awaitNode(label).getBoundsInScreen(it) }
        val down = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, bounds.exactCenterX(), bounds.exactCenterY(), 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            assertTrue(automation.injectInputEvent(event, true))
            event.recycle()
        }
        instrumentation.waitForIdleSync()
    }

    private fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
        if (node == null) return null
        // Keys are named by their description; candidates and titles by their text.
        val name = node.contentDescription ?: node.text
        if (node.isVisibleToUser && name?.toString() == label) return node
        for (i in 0 until node.childCount) find(node.getChild(i), label)?.let { return it }
        return null
    }

    private fun awaitNode(label: String, millis: Long = 15_000): AccessibilityNodeInfo {
        var found: AccessibilityNodeInfo? = null
        await(millis, "no '$label' on the screen") {
            found = automation.windows.firstNotNullOfOrNull { find(it.root, label) }
            found != null
        }
        return found!!
    }

    private fun await(millis: Long = 10_000, message: String = "the field did not get the expected text", done: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + millis
        while (!done()) {
            assertTrue(message, SystemClock.uptimeMillis() < end)
            SystemClock.sleep(100)
        }
    }

    private fun screenshot(name: String) {
        SystemClock.sleep(500)
        shell("screencap -p /data/local/tmp/tinput-shots/$name.png")
    }

    companion object {
        private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
        private val context get() = instrumentation.targetContext
        private val automation: UiAutomation get() = instrumentation.uiAutomation
                private val ime get() = "${context.packageName}/local.tagent.android.keyboard.ime.TInputService"
        private var previous = ""
        private var previousStart: String? = null
        private val preferences get() = context.getSharedPreferences("keyboard", android.content.Context.MODE_PRIVATE)

        private fun shell(command: String): String =
            ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command)).use { String(it.readBytes()).trim() }

        // From /data/local/tmp/rime-ice.zip (adb push it first), so that a test run needs no network.
        private fun installDictionary() {
            val root = RimeHost.root(context)
            if (Dictionary.installed(root, DictionaryDownload.SHA256)) return
            val zip = File(context.cacheDir, "rime-ice.zip")
            ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand("cat /data/local/tmp/rime-ice.zip")).use { input ->
                zip.outputStream().use { input.copyTo(it) }
            }
            Dictionary.install(root, zip, DictionaryDownload.SHA256)
            zip.delete()
        }

        @BeforeClass
        @JvmStatic
        fun useTheKeyboard() {
            automation.serviceInfo = automation.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
            installDictionary()
            shell("mkdir -p /data/local/tmp/tinput-shots")
            // The keys here expect Chinese at the start; the keyboard's own default is English. Written before the keyboard starts.
            previousStart = preferences.getString("start", null)
            preferences.edit().putString("start", "chinese").commit()
            previous = shell("settings get secure default_input_method")
            shell("ime enable $ime")
            shell("ime set $ime")
            assertEquals(ime, shell("settings get secure default_input_method"))
        }

        @AfterClass
        @JvmStatic
        fun putThePreviousKeyboardBack() {
            if (previous.isNotEmpty() && previous != ime) shell("ime set $previous")
            shell("ime disable $ime")
            preferences.edit().putString("start", previousStart).commit()
        }
    }
}
