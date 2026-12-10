package local.tagent.android.core

// The player's own settings ("The player's settings" in docs/design/android-music.md), in the per-device preferences file `tagent_music`. Per device on purpose
// ("One experience on every device and engine" in AGENTS.md): they describe this phone's files and this phone's player (whether short recordings of this
// phone are listed, the sort of its list, whether Android was asked for this phone's music permission). The folder grants for .lrc files are Android's own
// persisted permissions, read from the system, not kept here. Pure.

class MusicSettings(private val store: KeyValueStore) {
    companion object {
        const val PREFS = "tagent_music"
        private const val SHOW_SHORT = "music.showShort"
        private const val SORT = "music.sort"
        private const val ASKED = "music.permissionAsked"
        private const val SHOW_LYRICS = "music.showLyrics"
    }

    /** "Show short audio": files shorter than [MusicLibrary.MIN_DURATION_MS] are listed too. Off by default. */
    var showShort: Boolean
        get() = store.getBoolean(SHOW_SHORT, false)
        set(value) = store.putBoolean(SHOW_SHORT, value)

    /** The sort of the Songs tab: by title unless the person chose another. */
    var sort: SongSort
        get() = SongSort.entries.firstOrNull { it.name == store.getString(SORT) } ?: SongSort.TITLE
        set(value) = store.putString(SORT, value.name)

    /** Whether Android was asked for the music permission once (after that the screen offers "Allow access to music", which may open Android's page). */
    var permissionAsked: Boolean
        get() = store.getBoolean(ASKED, false)
        set(value) = store.putBoolean(ASKED, value)

    /** Whether Now playing shows the lyrics instead of the cover (the toggle is remembered). */
    var showLyrics: Boolean
        get() = store.getBoolean(SHOW_LYRICS, false)
        set(value) = store.putBoolean(SHOW_LYRICS, value)
}
