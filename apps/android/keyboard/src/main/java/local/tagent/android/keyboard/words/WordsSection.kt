package local.tagent.android.keyboard.words

import android.net.Uri
import android.text.format.DateUtils
import android.view.View
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import local.tagent.android.core.ImeBridge
import local.tagent.android.keyboard.R
import local.tagent.android.keyboard.core.SyncOff
import local.tagent.android.keyboard.core.SyncOutcome
import local.tagent.android.keyboard.core.WordBook
import local.tagent.android.keyboard.core.WordDevice
import local.tagent.android.keyboard.core.WordFileError
import local.tagent.android.keyboard.core.WordFileProblem
import local.tagent.android.keyboard.voice.BridgeClient
import java.io.ByteArrayOutputStream

/**
 * "Learned words" of the keyboard's settings ("Learned words" in docs/design/input.md): export, import, word sync, the devices on T-Agent and clearing.
 * Make it in onCreate (the file picker is registered there). [switch] and [row] draw the screen's own rows; [redraw] draws the screen again.
 */
class WordsSection(
    private val activity: AppCompatActivity,
    private val row: (title: String, hint: String, action: Int?, available: Boolean, onClick: () -> Unit) -> View,
    private val switch: (title: Int, hint: Int, on: Boolean, change: (Boolean) -> Unit) -> View,
    private val redraw: () -> Unit,
) {
    var syncOn = false
    private var busy = false
    private val app get() = activity.applicationContext

    private val export = activity.registerForActivityResult(ActivityResultContracts.CreateDocument("text/tab-separated-values")) { uri ->
        if (uri != null) save(uri)
    }
    private val import = activity.registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) load(uri)
    }

    fun addTo(rows: LinearLayout) {
        rows.addView(switch(R.string.input_words_sync_title, R.string.input_words_sync_hint, syncOn) { change(it) })
        rows.addView(row(text(R.string.input_words_now_title), status(), R.string.input_words_now_action, syncOn && !busy && !WordSyncRunner.running) { syncNow() })
        rows.addView(row(text(R.string.input_words_devices_title), text(R.string.input_words_devices_hint), R.string.input_notices_action, !busy) { devices() })
        rows.addView(row(text(R.string.input_words_export_title), text(R.string.input_words_export_hint), R.string.input_words_export_action, !busy) { export.launch(FILE_NAME) })
        rows.addView(row(text(R.string.input_words_import_title), text(R.string.input_words_import_hint), R.string.input_words_import_action, !busy) { import.launch(arrayOf("*/*")) })
        rows.addView(row(text(R.string.input_words_clear_title), text(R.string.input_words_clear_hint), R.string.input_words_clear_action, !busy) {
            confirm(R.string.input_words_clear_title, text(R.string.input_words_clear_confirm), R.string.input_words_clear_action) { clear() }
        })
        rows.addView(row(text(R.string.input_words_wipe_title), text(R.string.input_words_wipe_hint), R.string.input_words_wipe_action, !busy) {
            confirm(R.string.input_words_wipe_title, text(R.string.input_words_wipe_confirm), R.string.input_words_wipe_action) { removeAll() }
        })
    }

    private fun text(id: Int, vararg args: Any) = activity.getString(id, *args)

    private fun tell(message: String) = Toast.makeText(activity, message, Toast.LENGTH_LONG).show()

    private fun status(): String {
        if (WordSyncRunner.running) return text(R.string.input_words_syncing)
        val last = WordSyncRunner.state(app).last
        val when_ = if (last == 0L) text(R.string.input_words_never) else text(R.string.input_words_last, DateUtils.getRelativeTimeSpanString(last).toString())
        val problem = WordSyncRunner.problem(app)
        return if (problem == null) when_ else when_ + "\n" + explain(problem)
    }

    private fun explain(code: String) = text(
        when (code) {
            "SIGNED_OUT" -> R.string.input_words_signed_out
            "OFFLINE" -> R.string.input_words_offline
            "INPUT_WORDS_INSECURE" -> R.string.input_words_insecure
            "APP_MAIN_ENGINE_ONLY" -> R.string.input_words_main_engine
            "UNAVAILABLE" -> R.string.input_words_old_engine
            "BUSY" -> R.string.input_words_busy
            "INPUT_WORDS_DELETED" -> R.string.input_words_deleted
            "INPUT_WORDS_DEVICE_REMOVED" -> R.string.input_words_removed
            "INPUT_WORDS_TOO_LARGE" -> R.string.input_words_too_large
            "INPUT_WORDS_TOO_MANY_DEVICES" -> R.string.input_words_too_many
            else -> R.string.input_words_failed
        },
    )

    private fun set(on: Boolean, after: () -> Unit = {}) {
        syncOn = on
        Thread {
            BridgeClient.set(app, ImeBridge.SETTING_WORD_SYNC, on)
            activity.runOnUiThread(after)
        }.start()
    }

    private fun change(on: Boolean) {
        if (on) WordSyncRunner.reset(app)
        set(on) { if (on) syncNow() else redraw() }
        redraw()
    }

    private fun syncNow() {
        busy = true
        redraw()
        WordSyncRunner.run(app) { outcome ->
            busy = false
            if (outcome is SyncOutcome.Off) syncOn = false
            tell(
                when (outcome) {
                    SyncOutcome.Done -> text(R.string.input_words_synced)
                    is SyncOutcome.Off -> explain(if (outcome.why == SyncOff.DELETED) "INPUT_WORDS_DELETED" else "INPUT_WORDS_DEVICE_REMOVED")
                    is SyncOutcome.Failed -> explain(outcome.code)
                    null -> text(R.string.input_words_failed)
                },
            )
            redraw()
        }
        redraw()
    }

    /** Runs [work] off the main thread and says what it answers, or why it failed. */
    private fun run(work: () -> String) {
        busy = true
        redraw()
        Thread {
            val message = try {
                work()
            } catch (e: WordFileError) {
                text(
                    when (e.problem) {
                        WordFileProblem.NOT_A_WORD_FILE -> R.string.input_words_not_a_file
                        WordFileProblem.NEWER -> R.string.input_words_newer
                        WordFileProblem.TOO_LARGE -> R.string.input_words_too_large
                    },
                )
            } catch (e: WordsBusy) {
                text(R.string.input_words_busy)
            } catch (e: Exception) {
                text(R.string.input_words_file_failed)
            }
            activity.runOnUiThread {
                busy = false
                tell(message)
                redraw()
            }
        }.start()
    }

    private fun save(uri: Uri) = run {
        val words = LearnedWords.merge(app, emptyList()).filter { it.alive }
        val out = activity.contentResolver.openOutputStream(uri, "wt") ?: throw java.io.IOException("no file")
        out.use { it.write(WordBook.format(words).toByteArray(Charsets.UTF_8)) }
        activity.resources.getQuantityString(R.plurals.input_words_written, words.size, words.size)
    }

    private fun load(uri: Uri) = run {
        val content = activity.contentResolver.openInputStream(uri)?.use { input ->
            val bytes = ByteArrayOutputStream()
            val buffer = ByteArray(1 shl 16)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                bytes.write(buffer, 0, n)
                if (bytes.size() > WordBook.MAX_BYTES) throw WordFileError(WordFileProblem.TOO_LARGE)
            }
            bytes.toString("UTF-8")
        } ?: throw java.io.IOException("no file")
        val words = WordBook.parse(content).filter { it.alive }
        LearnedWords.merge(app, words)
        activity.resources.getQuantityString(R.plurals.input_words_read, words.size, words.size)
    }

    private fun clear() = run {
        val device = WordSyncRunner.state(app).device
        LearnedWords.clear(app)
        if (syncOn) {
            BridgeClient.set(app, ImeBridge.SETTING_WORD_SYNC, false)
            syncOn = false
        }
        // The snapshot of this phone goes too, when T-Agent can be reached.
        activity.runOnUiThread { WordSyncRunner.ask(app, { it.remove(device) }) { _, _ -> } }
        WordSyncRunner.reset(app)
        text(R.string.input_words_cleared)
    }

    private fun removeAll() {
        WordSyncRunner.ask(app, { it.removeAll() }) { _, problem ->
            if (problem != null) return@ask tell(explain(problem))
            set(false) { redraw() }
            WordSyncRunner.reset(app)
            tell(text(R.string.input_words_wiped))
        }
    }

    private fun devices() {
        WordSyncRunner.ask(app, { it.list() }) { listing, problem ->
            if (activity.isFinishing || activity.isDestroyed) return@ask
            if (listing == null) return@ask tell(explain(problem ?: "FAILED"))
            val devices = listing.devices
            if (devices.isEmpty()) return@ask tell(text(R.string.input_words_devices_none))
            val own = WordSyncRunner.state(app).device
            val names = devices.map { device ->
                val count = activity.resources.getQuantityString(R.plurals.input_words_count, device.words, device.words)
                (if (device.id == own) text(R.string.input_words_this_phone, device.name) else device.name) + " · " + count
            }.toTypedArray()
            MaterialAlertDialogBuilder(activity)
                .setTitle(R.string.input_words_devices_pick)
                .setItems(names) { _, chosen -> remove(devices[chosen], own) }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        }
    }

    private fun remove(device: WordDevice, own: String) =
        confirm(R.string.input_words_remove_title, text(R.string.input_words_remove_confirm, device.name), R.string.input_words_remove_action) {
            WordSyncRunner.ask(app, { it.remove(device.id) }) { _, problem ->
                if (problem != null) return@ask tell(explain(problem))
                if (device.id == own) {
                    set(false) { redraw() }
                    WordSyncRunner.reset(app)
                }
                tell(text(R.string.input_words_removed_done))
            }
        }

    private fun confirm(title: Int, message: String, action: Int, run: () -> Unit) {
        val dialog = MaterialAlertDialogBuilder(activity)
            .setTitle(title)
            .setMessage(message)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(action) { _, _ -> run() }
            .show()
        dialog.getButton(android.content.DialogInterface.BUTTON_POSITIVE)?.setTextColor(activity.getColor(R.color.input_error))
    }

    private companion object {
        const val FILE_NAME = "t-input-words.tsv"
    }
}
