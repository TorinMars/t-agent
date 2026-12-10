package local.tagent.android

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import local.tagent.android.core.MusicLibrary
import local.tagent.android.core.MusicPlaylists
import local.tagent.android.core.MusicSettings
import local.tagent.android.core.PlaylistImportException

/**
 * The player's settings ("The player's settings" in docs/design/android-music.md), from the music screen's menu and from App settings › Music: Show short
 * audio, access to music, Lyrics files (.lrc) (folders granted with Android's folder picker, each one removable), Export and Import playlists (one JSON file
 * through Android's file picker), and Show T-Music on the home screen. Every choice is of this phone (MusicSettings, the per-device file `tagent_music`).
 */
class MusicSettingsActivity : SettingsScreen() {
    companion object {
        /** The launcher entry of T-Music: the activity-alias of MusicActivity in the manifest. */
        const val LAUNCHER_ALIAS = "local.tagent.android.TMusic"

        fun launcherShown(context: Context): Boolean =
            context.packageManager.getComponentEnabledSetting(ComponentName(context.packageName, LAUNCHER_ALIAS)) != PackageManager.COMPONENT_ENABLED_STATE_DISABLED
    }

    override val screenTitle = R.string.music_settings_title
    private val music by lazy { MusicSettings(PrefsStore(this, MusicSettings.PREFS)) }

    private val pickFolder = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        if (tree != null) {
            try {
                LyricsFinder.keepFolder(this, tree)
            } catch (e: SecurityException) {
                Toast.makeText(this, R.string.music_folder_failed, Toast.LENGTH_SHORT).show()
            }
            build()
        }
    }

    private val exportTo = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri -> if (uri != null) export(uri) }

    private val importFrom = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> if (uri != null) import(uri) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        build()
    }

    override fun onStart() {
        super.onStart()
        MusicLock.screenStarted(this)
        // Locked music screens are behind this one: go back to them, they ask for the lock.
        if (MusicLock.needed(this)) finish()
    }

    override fun onResume() {
        super.onResume()
        build()
    }

    override fun onStop() {
        MusicLock.screenStopped()
        super.onStop()
    }

    private fun build() {
        list.removeAllViews()
        section(R.string.music_section_library)
        switchRow(getString(R.string.music_show_short), getString(R.string.music_show_short_detail, MusicLibrary.MIN_DURATION_MS / 1000), music.showShort) { toggle ->
            music.showShort = toggle.isChecked
        }
        val allowed = MusicPermission.granted(this)
        actionRow(
            getString(R.string.music_access), getString(if (allowed) R.string.music_access_allowed else R.string.music_access_not_allowed),
            R.string.music_change,
        ) { openAppDetails() }

        section(R.string.music_section_lyrics)
        val folders = LyricsFinder.grantedFolders(this)
        actionRow(
            getString(R.string.music_lrc_files),
            if (folders.isEmpty()) getString(R.string.music_lrc_none) else getString(R.string.music_lrc_some),
            R.string.music_add_folder,
        ) { pickFolder.launch(null) }
        for (folder in folders) {
            actionRow(LyricsFinder.folderLabel(folder), getString(R.string.music_lrc_folder_detail), R.string.music_remove) {
                LyricsFinder.releaseFolder(this, folder)
                build()
            }
        }
        note(getString(R.string.music_lyrics_note))

        section(R.string.music_section_playlists)
        val book = MusicPlaylistStore.book(this)
        actionRow(
            getString(R.string.music_export), getString(R.string.music_export_detail, book.playlists.size, book.favourites.size), R.string.music_export_action,
        ) { exportTo.launch("t-music-playlists.json") }
        actionRow(getString(R.string.music_import), getString(R.string.music_import_detail), R.string.music_import_action) {
            importFrom.launch(arrayOf("application/json", "text/plain", "application/octet-stream"))
        }
        note(getString(R.string.music_playlists_note))

        section(R.string.music_section_home)
        switchRow(getString(R.string.music_show_icon), getString(R.string.music_show_icon_detail), launcherShown(this)) { toggle ->
            packageManager.setComponentEnabledSetting(
                ComponentName(packageName, LAUNCHER_ALIAS),
                if (toggle.isChecked) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP,
            )
        }
        note(getString(R.string.music_offline_note))
    }

    private fun export(uri: Uri) {
        val text = MusicPlaylists.exportText(MusicPlaylistStore.book(this), System.currentTimeMillis())
        val done = try {
            contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray(Charsets.UTF_8)) } != null
        } catch (e: Exception) {
            false
        }
        Toast.makeText(this, if (done) R.string.music_exported else R.string.music_export_failed, Toast.LENGTH_SHORT).show()
    }

    private fun import(uri: Uri) {
        val text = try {
            contentResolver.openInputStream(uri)?.use { input ->
                val bytes = input.readBytes()
                if (bytes.size > 32 * 1024 * 1024) null else String(bytes, Charsets.UTF_8)
            }
        } catch (e: Exception) {
            null
        }
        if (text == null) {
            linesDialog(getString(R.string.music_import_refused), listOf(getString(R.string.music_import_unreadable)))
            return
        }
        val imported = try {
            MusicPlaylists.importText(text)
        } catch (e: PlaylistImportException) {
            linesDialog(getString(R.string.music_import_refused), listOf(Words.importProblem(this, e)))
            return
        }
        MusicPlaylistStore.change(this) { MusicPlaylists.merge(it, imported, MusicPlaylistStore::newId) }
        val index = MusicPlaylists.Index(MusicLibrarySource.songs.orEmpty())
        val refs = imported.favourites + imported.playlists.flatMap { it.songs }
        val missing = refs.count { MusicPlaylists.resolve(it, index) == null }
        val lines = arrayListOf(
            resources.getQuantityString(R.plurals.music_imported_playlists, imported.playlists.size, imported.playlists.size),
            resources.getQuantityString(R.plurals.music_imported_favourites, imported.favourites.size, imported.favourites.size),
        )
        if (missing > 0) lines.add(resources.getQuantityString(R.plurals.music_imported_missing, missing, missing))
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.music_imported)
            .setMessage(lines.joinToString("\n"))
            .setPositiveButton(R.string.ok, null)
            .show()
        build()
    }
}
