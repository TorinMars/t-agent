package local.tagent.android.browser.ui

import android.app.DownloadManager
import android.content.Intent
import android.net.Uri
import android.text.InputType
import android.text.format.DateFormat
import android.text.format.Formatter
import android.view.View
import android.widget.EditText
import android.widget.ScrollView
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import local.tagent.android.browser.R
import local.tagent.android.browser.core.ABOUT_BLANK
import local.tagent.android.browser.core.BAR
import local.tagent.android.browser.core.Bookmark
import local.tagent.android.browser.core.CUSTOM_ENGINE
import local.tagent.android.browser.core.OTHER
import local.tagent.android.browser.core.SEARCH_ENGINES
import local.tagent.android.browser.core.SiteAnswer
import local.tagent.android.browser.core.SyncStatus
import local.tagent.android.browser.core.TabInfo
import local.tagent.android.browser.core.daysAgo
import local.tagent.android.browser.core.displayParts
import local.tagent.android.browser.core.hostOf
import local.tagent.android.browser.core.isRoot
import local.tagent.android.browser.core.isValidTemplate
import local.tagent.android.browser.core.mayOpen
import local.tagent.android.browser.core.tileText
import java.util.Date

private fun BrowserActivity.address(url: String) = displayParts(url).let { it.first + it.second }

fun BrowserActivity.showTabs() {
    fun entry(screen: Screen, tab: TabInfo) = Item.Entry(
        title = tab.title.ifEmpty { if (tab.url == ABOUT_BLANK) getString(R.string.browser_new_page) else hostOf(tab.url) },
        subtitle = if (tab.url == ABOUT_BLANK) "" else address(tab.url),
        tile = tileText(tab.title, tab.url),
        buttonIcon = R.drawable.browser_ic_close,
        buttonLabel = getString(R.string.browser_close_tab),
        onButton = { browser.close(tab.id); screen.refresh(); render() },
        selected = tab.id == browser.list.currentId,
        onClick = { browser.select(tab.id); popScreen() },
    )
    pushScreen(Screen(this, getString(R.string.browser_tabs), { screen, _ ->
        val (private, open) = browser.list.tabs.partition { it.private }
        buildList {
            if (open.isNotEmpty()) add(Item.Header(getString(R.string.browser_yours)))
            addAll(open.map { entry(screen, it) })
            if (private.isNotEmpty()) add(Item.Header(getString(R.string.browser_private_tabs)))
            addAll(private.map { entry(screen, it) })
        }
    }, actions = listOf(Triple(R.drawable.browser_ic_add, getString(R.string.browser_new_tab)) { newTab() })))
}

// ---- Bookmarks.

private fun BrowserActivity.folderName(id: String) = when (id) {
    BAR -> getString(R.string.browser_bookmarks_bar)
    OTHER -> getString(R.string.browser_other_bookmarks)
    else -> browser.bookmarks.get(id)?.title.orEmpty()
}

private fun BrowserActivity.count(n: Int) = if (n == 1) getString(R.string.browser_one_item) else getString(R.string.browser_items, n)

private fun BrowserActivity.folderEntry(id: String) = Item.Entry(
    title = folderName(id),
    subtitle = count(browser.bookmarks.countBelow(id)),
    icon = R.drawable.browser_ic_folder,
    buttonIcon = if (isRoot(id)) 0 else R.drawable.browser_ic_edit,
    buttonLabel = getString(R.string.browser_edit),
    onButton = if (isRoot(id)) null else { _: View -> showEditBookmark(id) },
    onClick = { showBookmarks(id) },
)

private fun BrowserActivity.markEntry(mark: Bookmark) = Item.Entry(
    title = mark.title,
    subtitle = address(mark.url),
    tile = tileText(mark.title, mark.url),
    buttonIcon = R.drawable.browser_ic_edit,
    buttonLabel = getString(R.string.browser_edit),
    onButton = { showEditBookmark(mark.id) },
    onClick = { load(mark.url) },
)

/** The two top folders and the newest bookmarks; with a [folder], its content. */
fun BrowserActivity.showBookmarks(folder: String? = null) {
    val add = Triple(R.drawable.browser_ic_add, getString(R.string.browser_new_folder)) { newFolder(folder ?: BAR) }
    pushScreen(Screen(this, if (folder == null) getString(R.string.browser_bookmarks) else folderName(folder), { _, query ->
        when {
            query.isNotBlank() -> browser.bookmarks.search(query, 200).map { markEntry(it) }.ifEmpty { listOf(Item.Note(getString(R.string.browser_no_results))) }
            folder == null -> buildList {
                add(folderEntry(BAR))
                add(folderEntry(OTHER))
                val recent = browser.bookmarks.recent(8)
                if (recent.isNotEmpty()) add(Item.Header(getString(R.string.browser_recently_added)))
                addAll(recent.map { markEntry(it) })
            }
            else -> browser.bookmarks.children(folder).map { if (it.folder) folderEntry(it.id) else markEntry(it) }
                .ifEmpty { listOf(Item.Note(getString(R.string.browser_empty_folder))) }
        }
    }, actions = listOf(add), searchable = true))
}

private fun BrowserActivity.newFolder(parent: String) {
    val name = EditText(this).apply { hint = getString(R.string.browser_name); setSingleLine() }
    val box = column(name).apply { setPadding(dp(24), dp(8), dp(24), 0) }
    MaterialAlertDialogBuilder(this)
        .setTitle(R.string.browser_new_folder)
        .setView(box)
        .setNegativeButton(R.string.browser_cancel, null)
        .setPositiveButton(R.string.browser_save) { _, _ ->
            browser.bookmarks.addFolder(name.text.toString(), parent)
            refreshScreen()
        }
        .show()
}

private fun BrowserActivity.field(label: Int, value: String): Pair<TextInputLayout, TextInputEditText> {
    val layout = TextInputLayout(this, null, com.google.android.material.R.attr.textInputStyle).apply {
        boxBackgroundMode = TextInputLayout.BOX_BACKGROUND_OUTLINE
        hint = getString(label)
    }
    val input = TextInputEditText(layout.context).apply { setText(value); setSingleLine() }
    layout.addView(input)
    layout.layoutParams = android.widget.LinearLayout.LayoutParams(MATCH, WRAP).margins(bottom = dp(16))
    return layout to input
}

fun BrowserActivity.showEditBookmark(id: String) {
    val record = browser.bookmarks.get(id) ?: return
    var parent = record.parentId
    val (nameBox, name) = field(R.string.browser_name, record.title)
    val (addressBox, url) = field(R.string.browser_address, record.url)
    url.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
    val (folderBox, folder) = field(R.string.browser_folder, folderName(parent))
    folder.isFocusable = false
    folder.setOnClickListener {
        val choices = browser.bookmarks.folders().filter { it.first != id }
        val names = choices.map { "    ".repeat(it.second) + folderName(it.first) }.toTypedArray()
        MaterialAlertDialogBuilder(this).setTitle(R.string.browser_folder)
            .setItems(names) { _, index -> parent = choices[index].first; folder.setText(folderName(parent)) }
            .show()
    }
    val delete = MaterialButton(this, null, com.google.android.material.R.attr.borderlessButtonStyle).apply {
        text = getString(R.string.browser_delete)
        isAllCaps = false
        setTextColor(color(R.color.browser_error))
        setOnClickListener {
            val removed = browser.bookmarks.delete(id)
            popScreen()
            message(getString(R.string.browser_bookmark_deleted), getString(R.string.browser_undo)) {
                browser.bookmarks.restore(removed)
                refreshScreen()
                render()
            }
        }
    }
    val save = MaterialButton(this).apply {
        text = getString(R.string.browser_save)
        isAllCaps = false
        setOnClickListener {
            // Deleted on another device while this was open: there is nothing to save to.
            if (browser.bookmarks.get(id) == null || browser.bookmarks.update(id, name.text.toString(), url.text.toString(), parent)) popScreen()
            else message(getString(R.string.browser_bad_address))
        }
    }
    val buttons = row(delete, save).apply { gravity = android.view.Gravity.END }
    val box = column(nameBox).apply { setPadding(dp(16), dp(16), dp(16), dp(16)) }
    if (!record.folder) box.addView(addressBox)
    box.addView(folderBox)
    box.addView(buttons)
    pushScreen(Screen(this, getString(if (record.folder) R.string.browser_edit_folder else R.string.browser_edit_bookmark), { _, _ -> emptyList() },
        form = { ScrollView(this).apply { addView(box) } }))
}

// ---- History.

fun BrowserActivity.showHistory() {
    var limit = 200
    pushScreen(Screen(this, getString(R.string.browser_history), { screen, query ->
        val visits = store.history(query, limit)
        val now = System.currentTimeMillis()
        buildList {
            add(Item.Note(getString(R.string.browser_history_note)))
            var day = -1
            for (visit in visits) {
                val ago = daysAgo(visit.time, now)
                if (ago != day) {
                    day = ago
                    add(Item.Header(when (ago) {
                        0 -> getString(R.string.browser_today)
                        1 -> getString(R.string.browser_yesterday)
                        else -> DateFormat.getMediumDateFormat(this@showHistory).format(Date(visit.time))
                    }))
                }
                add(Item.Entry(
                    title = visit.title.ifEmpty { hostOf(visit.url) },
                    subtitle = address(visit.url),
                    tile = tileText(visit.title, visit.url),
                    trailing = DateFormat.getTimeFormat(this@showHistory).format(Date(visit.time)),
                    onClick = { load(visit.url) },
                    onLong = {
                        MaterialAlertDialogBuilder(this@showHistory).setTitle(R.string.browser_remove_entry)
                            .setNegativeButton(R.string.browser_cancel, null)
                            .setPositiveButton(R.string.browser_remove) { _, _ -> store.removeVisit(visit.id); screen.refresh() }
                            .show()
                    },
                ))
            }
            if (visits.isEmpty()) add(Item.Note(getString(if (query.isBlank()) R.string.browser_empty_folder else R.string.browser_no_results)))
            if (visits.size == limit) add(Item.Action(getString(R.string.browser_show_more)) { limit += 200; screen.refresh() })
            add(Item.Action(getString(R.string.browser_clear_data)) { clearData() })
        }
    }, searchable = true))
}

fun BrowserActivity.clearData() {
    val names = arrayOf(R.string.browser_clear_history_kind, R.string.browser_clear_cookies_kind, R.string.browser_clear_cache_kind, R.string.browser_clear_downloads_kind).map { getString(it) }.toTypedArray()
    val chosen = booleanArrayOf(true, true, true, false)
    MaterialAlertDialogBuilder(this)
        .setTitle(R.string.browser_clear_data)
        .setMultiChoiceItems(names, chosen) { _, index, on -> chosen[index] = on }
        .setNegativeButton(R.string.browser_cancel, null)
        .setPositiveButton(R.string.browser_clear) { _, _ ->
            if (chosen[0]) {
                store.clearHistory()
                browser.list.forgetClosed()
            }
            if (chosen[1]) store.clearSites()
            if (chosen[3]) store.clearDownloads()
            browser.clearData(cookies = chosen[1], cache = chosen[2])
            refreshScreen()
            render()
            message(getString(R.string.browser_cleared))
        }
        .show()
}

// ---- Downloads.

fun BrowserActivity.showDownloads() {
    pushScreen(Screen(this, getString(R.string.browser_downloads), { screen, _ ->
        store.downloads().map { row ->
            val state = when (row.state) {
                "done" -> Formatter.formatShortFileSize(this, row.size)
                "running" -> getString(R.string.browser_download_running)
                "failed" -> getString(R.string.browser_download_failed_row)
                else -> getString(R.string.browser_download_interrupted)
            }
            Item.Entry(
                title = row.name,
                subtitle = listOf(state, row.host).filter { it.isNotEmpty() }.joinToString(", "),
                icon = R.drawable.browser_ic_download,
                buttonIcon = if (row.state == "running") 0 else R.drawable.browser_ic_close,
                buttonLabel = getString(R.string.browser_remove),
                onButton = if (row.state == "running") null else { _: View -> store.removeDownload(row.id); screen.refresh() },
                onClick = if (row.state != "done") null else { ->
                    if (mayOpen(row.name)) startSafely(Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(row.uri), row.mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                    else message(getString(R.string.browser_download_not_opened))
                },
            )
        }.ifEmpty { listOf(Item.Note(getString(R.string.browser_empty_folder))) } + Item.Action(getString(R.string.browser_system_downloads)) { startSafely(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS)) }
    }))
}

// ---- Settings.

fun BrowserActivity.showSettings() {
    pushScreen(Screen(this, getString(R.string.browser_settings), { screen, _ ->
        val engine = SEARCH_ENGINES.firstOrNull { it.id == settings.searchEngine }?.name ?: getString(R.string.browser_custom)
        val saved = store.siteRows().size
        listOf(
            Item.Header(getString(R.string.browser_browsing)),
            Item.Entry(getString(R.string.browser_search_engine), engine, icon = R.drawable.browser_ic_search, onClick = { chooseSearch(screen) }),
            Item.Entry(getString(R.string.browser_default_browser), getString(if (isDefaultBrowser) R.string.browser_is_default else R.string.browser_not_default), icon = R.drawable.browser_ic_globe,
                onClick = { setDefaultBrowser() }),
            Item.Toggle(getString(R.string.browser_sync), syncLine(), R.drawable.browser_ic_reload, settings.on) { on ->
                sync.setOn(on)
                screen.refresh()
            },
            Item.Entry(getString(R.string.browser_site_permissions), if (saved == 0) "" else getString(R.string.browser_sites_count, saved), icon = R.drawable.browser_ic_shield,
                onClick = { showSitePermissions() }),
            Item.Entry(getString(R.string.browser_passkeys), getString(R.string.browser_passkeys_note), icon = R.drawable.browser_ic_lock),
            Item.Entry(getString(R.string.browser_clear_data), icon = R.drawable.browser_ic_delete, onClick = { clearData() }),
            Item.Entry(getString(R.string.browser_version), packageManager.getPackageInfo(packageName, 0).versionName.orEmpty(), icon = R.drawable.browser_ic_settings),
        )
    }))
}

/** One line on the last sync: when it worked, or why it did not. */
private fun BrowserActivity.syncLine(): String = when {
    !settings.on -> getString(R.string.browser_sync_off)
    settings.removed -> getString(R.string.browser_sync_removed)
    else -> when (settings.status) {
        SyncStatus.NEVER -> getString(R.string.browser_sync_never)
        SyncStatus.SYNCED -> getString(R.string.browser_sync_done, Date(settings.syncedAt).let { DateFormat.getMediumDateFormat(this).format(it) + " " + DateFormat.getTimeFormat(this).format(it) })
        SyncStatus.SIGNED_OUT -> getString(R.string.browser_sync_signed_out)
        SyncStatus.UNREACHABLE -> getString(R.string.browser_sync_unreachable)
        SyncStatus.OLD -> getString(R.string.browser_sync_old)
        SyncStatus.REMOVED -> getString(R.string.browser_sync_removed)
    }
}

private fun BrowserActivity.chooseSearch(screen: Screen) {
    val names = (SEARCH_ENGINES.map { it.name } + getString(R.string.browser_custom)).toTypedArray()
    val ids = SEARCH_ENGINES.map { it.id } + CUSTOM_ENGINE
    MaterialAlertDialogBuilder(this)
        .setTitle(R.string.browser_search_engine)
        .setSingleChoiceItems(names, ids.indexOf(settings.searchEngine)) { dialog, index ->
            dialog.dismiss()
            if (ids[index] != CUSTOM_ENGINE) {
                settings.searchEngine = ids[index]
                screen.refresh()
                return@setSingleChoiceItems
            }
            val input = EditText(this).apply {
                hint = getString(R.string.browser_custom_search_hint)
                setText(settings.customSearch)
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            }
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.browser_custom)
                .setView(column(input).apply { setPadding(dp(24), dp(8), dp(24), 0) })
                .setNegativeButton(R.string.browser_cancel, null)
                .setPositiveButton(R.string.browser_save) { _, _ ->
                    val value = input.text.toString().trim()
                    if (isValidTemplate(value)) {
                        settings.customSearch = value
                        settings.searchEngine = CUSTOM_ENGINE
                        screen.refresh()
                    } else message(getString(R.string.browser_bad_search))
                }
                .show()
        }
        .show()
}

fun BrowserActivity.showSitePermissions() {
    pushScreen(Screen(this, getString(R.string.browser_site_permissions), { screen, _ ->
        store.siteRows().map { row ->
            val kind = getString(when (row.kind) {
                local.tagent.android.browser.core.SiteKind.CAMERA -> R.string.browser_camera
                local.tagent.android.browser.core.SiteKind.MICROPHONE -> R.string.browser_microphone
                local.tagent.android.browser.core.SiteKind.LOCATION -> R.string.browser_location
            })
            Item.Entry(
                title = row.origin,
                subtitle = kind + ": " + getString(if (row.answer == SiteAnswer.ALLOW) R.string.browser_allowed else R.string.browser_blocked),
                icon = R.drawable.browser_ic_shield,
                buttonIcon = R.drawable.browser_ic_close,
                buttonLabel = getString(R.string.browser_remove),
                onButton = { store.removeSite(row.origin, row.kind); screen.refresh() },
            )
        }.ifEmpty { listOf(Item.Note(getString(R.string.browser_no_sites))) }
    }))
}
