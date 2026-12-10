# Android app: T-Music, the music player

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

> Code (`apps/android`): the screens `MusicScreen.kt` (the base and `MusicLock`), `MusicActivity.kt`, `MusicSongsActivity.kt`, `NowPlayingActivity.kt`, `MusicSongMenu.kt`, `MusicRows.kt`, `MusicSettingsActivity.kt`; the playback `MusicService.kt` and `MusicPlayback.kt`; the phone's side `MusicLibrarySource.kt`, `MusicArt.kt`, `MusicPlaylistStore.kt`, `LyricsFinder.kt`; the pure `core/MusicLibrary.kt`, `MusicQueue.kt`, `MusicState.kt`, `MusicPlaylists.kt`, `MusicSettings.kt`, `Lyrics.kt`, `EmbeddedLyrics.kt` with their JVM tests; the floating ball's actions in `core/BallGestures.kt` and `FloatBallService.kt`; `test/android-app.test.js` ("T-Music").

## What it is

The user, 2026-12-10 (task 321): a music player of its own in the Android app, for the music stored on the phone, with native screens, playing in the background with the screen off or another app in front, with controls on the lock screen and in the notification shade and with headset buttons; the basics (songs, search, play controls, shuffle, repeat), playlists and favourites, albums and artists, and lyrics.

T-Music lives only in the Android app, as native screens (Android Views with Material Components in the app's MD2 dark theme). It works offline, without signing in and without the engine, and never uses the network: the player reads `content://` addresses of MediaStore only (`ContentDataSource`), covers come from MediaStore, lyrics from the song file or a `.lrc` file beside it. `test/android-app.test.js` checks that no music file names an HTTP client, cookies, the web view or the engine's calls.

## The library

- **Read from MediaStore** (`MusicLibrarySource`, `MediaStore.Audio.Media`, on one worker thread): id, title, artist, album, album id, artist id, length, track and disc, the folder (`RELATIVE_PATH` on Android 10 and later, else from `DATA`), the file name, size, date added, MIME type and `IS_MUSIC`. `<unknown>` tags become empty and show as "Unknown artist" / "Unknown album"; a missing title falls back to the file name.
- **What is listed** (`MusicLibrary.visible`): only rows marked as music (`IS_MUSIC`), at least 30 seconds long (`MIN_DURATION_MS`; a length of 0, not known, is kept), so ringtones, notification sounds and voice notes stay out. "Show short audio" in the player's settings lists the short ones too.
- **Albums** group by MediaStore's album id, with the cover of their first song; **artists** by name, case folded, unknown last.
- **Sorts** of the Songs tab: by title (the default), by date added (newest first), by artist (then album, disc, track). Text is ordered with the phone's `Collator`, so Chinese titles sort by pinyin on a Chinese phone.
- **Search** (`MusicLibrary.search`): one box over title, artist and album, every word must match, case and accents folded (`NFKC`, lower case, combining marks removed), so it works with any script including CJK; title matches first.
- **Fresh without polling**: the library is read when a music screen opens, and a `ContentObserver` on MediaStore's audio is registered only while a music screen is shown (one second of debounce). No periodic scan, nothing in the background.
- **Covers** (`MusicArt`): `ContentResolver.loadThumbnail` of the song on Android 10 and later, the album art address before; two threads, a 16 MB memory cache and a note of songs without one; a placeholder note on the dark surface otherwise.

## The screens

MD2 dark, phone first; the lists keep their place on a rotation (`configChanges`), Now playing has a sideways layout (`layout-land`) and the cover stays square in the room it has, so landscape and tablets work.

- **T-Music** (`MusicActivity`): tabs Songs, Albums, Artists and Playlists; search in the top app bar (the tabs hide while it is open and the results are songs from the whole library); Sort (Songs tab only) and Player settings. Songs starts with "Shuffle all". A long list has RecyclerView's own fast scroller. The song playing is in the primary colour.
- **The mini player** (`view_mini_player`, in every music screen while a queue exists): a 2 dp progress line, the cover, title and artist, play / pause and next; a tap opens Now playing.
- **An album, an artist, a playlist or Favourites** (`MusicSongsActivity`): Play and Shuffle, the songs; in a playlist and in Favourites each row has a drag handle (reorder) and the menu has "Remove from this list"; a playlist's overflow has Rename and Delete. Songs of a playlist that are not on this phone (an import from another phone, a deleted file) are listed dimmed with "Not on this phone", with a line that counts them.
- **Now playing** (`NowPlayingActivity`): the cover or the lyrics (a toggle in the top app bar, remembered), title, "artist · album", the heart (favourite), a seek slider with the elapsed and total time, shuffle, previous, play / pause (a FAB), next, repeat (off, all, one: the icon and its colour show which). "Up next" opens a bottom sheet: the song playing, then the queue in play order; drag a handle to reorder, swipe or the menu to remove, a tap plays it. Previous restarts a song past its first three seconds (Media3's rule).
- **A song's menu** (`MusicSongMenu`, its more button or a long press): Play next, Add to queue, Add to playlist… (with New playlist first), Favourite / Remove from favourites, Go to album, Go to artist, Details (title, artist, album, track, length, format, size, an average bit rate from size and length, the file's place, date added). Nothing deletes or edits a file.
- **Dialogs** follow the one dialog pattern: an h6 title, text buttons at the bottom right with the dismissive one first; Delete of a playlist is in the error colour.
- **Empty states**: no access yet: "T-Music needs access to the music on this phone." with "Allow access to music"; access refused for good: the same button opens Android's page of the app; no music: "There is no music on this phone."; nothing found: "Nothing matches …"; no lyrics: a quiet "No lyrics".

## Playback

**Library: Media3 1.9.4** (`media3-exoplayer` and `media3-session`, nothing else). The current stable on 2026-12-10 is 1.11.1, but 1.10 and 1.11 need `compileSdk 36` (their AARs say `minCompileSdk=36`) and 1.11's session pulls the Kotlin 2.2 standard library, while this app builds with compileSdk 35, AGP 8.7.3 and Kotlin 2.0.21 (`test/android-app.test.js` pins them). 1.9.4 needs compileSdk 35 and nothing newer. Moving up later means moving the app to compileSdk 36 first.

- **The service** (`MusicService`, a `MediaSessionService`, `foregroundServiceType="mediaPlayback"` with `FOREGROUND_SERVICE_MEDIA_PLAYBACK`): Media3 makes it a foreground service while it plays and posts the system's media notification (channel "Music playback", id `Notices.ID_MUSIC` = 9, small icon a note), which Android also shows on the lock screen and in the shade's media controls. A tap opens Now playing in T-Music's task (a task stack with the music screen under it).
- **The player**: audio renderers only, the extractors of audio files only (MP3, MP4 / M4A, FLAC, Ogg Vorbis and Opus, WAV, AAC, AMR, Matroska / WebM audio), `ContentDataSource` only. Audio focus is handled by the player (`USAGE_MEDIA`, music): a call pauses, a navigation prompt ducks. Headphones unplugged (`ACTION_AUDIO_BECOMING_NOISY`) pause, always (not a setting). A local wake lock while playing. Gapless where the files carry the encoder delay and padding (LAME / Xing in MP3, iTunes data in MP4), as ExoPlayer does.
- **Buttons**: the media session takes wired and Bluetooth headset buttons and the car's; Media3's `MediaButtonReceiver` (exported, `MEDIA_BUTTON`) starts the service for a button while T-Music is not running, and `onPlaybackResumption` puts back the saved queue at its place.
- **Other apps** connecting to the session (a watch, a car, an app with notification access) may play, pause, seek and skip; only T-Music itself, the system's notification controller and trusted system controllers may replace the queue's items (`SessionCallback.onConnect`).
- **The queue is ours** (`core/MusicQueue.kt`): the list of songs, the shuffled order, the current song, repeat off / all / one; it is mirrored into the player (its items are the list, its `ShuffleOrder` is the queue's order), so "Play next" goes right after the song playing with shuffle on too, and turning shuffle on keeps the song playing first. With repeat one, a song's end plays it again and Next goes to the next song.
- **A song that is gone or cannot be played** (its file deleted, a format the phone cannot decode) is taken out of the queue and the next one plays, with one line ("<title> is no longer on this phone and was skipped."); a queue of missing files ends instead of looping. No crash.

## The queue's state

- **Saved** (`core/MusicState.kt`, `files/music/queue.json`, atomic writes on a background thread): the song ids, the current one, the position, shuffle with its order, and repeat; on a pause, on a change of song or of the queue, and when the service stops. Never on a timer.
- **Restored** when the service starts, without preparing the player: the queue is back at its place and nothing plays and no notification shows until the person presses play. Songs no longer on the phone are left out; when the current one is gone the next one in play order starts at 0. A damaged or foreign file is ignored (an empty queue), never a crash.

## Playlists and favourites

- **Stored** in the app's private storage, `files/music/playlists.json` (`MusicPlaylistStore`, atomic writes; a damaged file is kept as `playlists.json.bad` and the store starts empty). Each song is kept by its MediaStore id together with its path, size, title, artist and length.
- **Found again** (`MusicPlaylists.resolve`): the id with the same path or size, else path and size, else the id alone, else the path alone, else the file name and size, else title and artist with a length within 2 s; a match under a new id or path is written back when a list is shown.
- **Per device on purpose** ("One experience on every device and engine" in AGENTS.md allows what is tied to one phone): the playlists name files that exist only on this phone, so they are not synced to the engine. The same holds for the player's settings (`tagent_music`: short audio, sort, permission asked, cover or lyrics) and the folder grants for `.lrc` files (Android's own, per phone). `MusicPlaylistStore.kt` and `core/MusicSettings.kt` say so where they are defined.
- **Not in Android's backup**: the app has `allowBackup="false"` and its data extraction rules exclude every domain, so neither a cloud backup nor a device transfer carries the playlists. Export and Import are the way to keep a copy or take them to another phone.
- **Export** (player settings): one JSON file through Android's file picker: `{"format":"t-music-playlists","version":1,"exported_at":…,"favourites":[…],"playlists":[{"id","name","songs":[…]}]}`, each song `{"id","path","size","title","artist","duration_ms"}`.
- **Import** checks the whole file first: another format, a later version, a malformed entry or too many entries (1000 playlists, 20000 songs, 100-character names) refuse it with the reason and nothing is taken. Then it merges, losing nothing: favourites are joined, a playlist with the same name (case folded) gets the songs it lacks at its end, others are added; ids from another phone are not trusted (matched by path and size). A summary says how many lists and favourites came and how many songs are not on this phone.

## Lyrics

Never from the network. `LyricsFinder.find` looks, in this order, and keeps the answer for the last 64 songs:

1. **A `.lrc` file beside the song**, with the same base name, in a folder the person granted in the player's settings ("Lyrics files (.lrc)", Android's folder picker `ACTION_OPEN_DOCUMENT_TREE`; the grant is persisted with `takePersistableUriPermission`, several folders are allowed, each one can be removed, which releases the grant). The file is looked up by its document id under the granted tree (case-insensitive listing as a fallback). `MANAGE_EXTERNAL_STORAGE` is never asked for.
2. **Embedded in the song file** (`core/EmbeddedLyrics.kt`, reading only the tag's bytes through a file descriptor): ID3v2.2 / 2.3 / 2.4 `USLT` (unsynced) and `SYLT` (synced, millisecond stamps), with unsynchronisation, the extended header, v2.4's per-frame flags and zlib; FLAC and Ogg Vorbis / Opus comments `LYRICS`, `UNSYNCEDLYRICS`, `UNSYNCED LYRICS`, `SYNCEDLYRICS`, `LYRIC` (an LRC text in them is timed); MP4 `©lyr`. Checked in Media3's source on 2026-12-10: its `Id3Decoder` hands `USLT` and `SYLT` over only as undecoded `BinaryFrame`s, MP4 `©lyr` as a text frame, and only for the song being played, so the app reads the tags itself.

**LRC** (`LrcParser`): `[mm:ss]`, `[mm:ss.x]`, `[mm:ss.xx]`, `[mm:ss.xxx]` and `[mm:ss:xx]`, several time tags on one line, `[offset:±ms]` (positive shows lines earlier), metadata tags ignored, enhanced word tags `<mm:ss.xx>` dropped, lines at the same time joined. **Encodings** (`LyricsText.detect`, detected, not guessed): a BOM (UTF-8, UTF-16 LE / BE), UTF-16 without a BOM by its zero bytes, valid UTF-8, valid GB18030 (GBK), else Latin-1; files over 512 KB are not read. ID3 text marked Latin-1 (`decodeLatin1Tag`; many Chinese MP3s carry GBK bytes there): pure ASCII stays as it is, valid UTF-8 is UTF-8, valid GB18030 is GB18030, anything else Latin-1.

**On screen**: timed lyrics scroll with the playback, the current line in the primary colour about a third from the top; a tap on a line seeks there; scrolling by hand pauses the following for three seconds. Plain lyrics are a scrollable, selectable text. Nothing found: "No lyrics", quietly.

## Entry points

- **App settings › Music** (a row of the first level, after Floating ball; `core/AppSettings.kt`): its line is "Playing: <title>" while playing, "<n> songs" once the library was read, "Not allowed yet" without access. It opens T-Music in T-Agent's task (Back returns to App settings).
- **Its own launcher icon "T-Music"**: the activity-alias `.TMusic` of `MusicActivity` (a white note on the app icon's colour, with a themed layer), on by default; "Show T-Music on the home screen" in the player's settings turns it off and on (`setComponentEnabledSetting`, `DONT_KILL_APP`). The music screens have the task affinity `local.tagent.android.music`, so from this icon, the shortcut, the floating ball or the notification T-Music is a task of its own with its own card in Recents (labelled T-Music).
- **The "Music" shortcut** of the main icon (a static shortcut, `res/xml/shortcuts.xml`).
- **The floating ball**: the actions "Open T-Music" and "Media: play / pause", "Media: next", "Media: previous" can be set on any gesture ("Gestures" in [android-floating-ball.md](android-floating-ball.md)); the media keys go through `AudioManager.dispatchMediaKeyEvent` to whichever app plays. No default uses them.
- **The app lock** (`MusicLock`): while "Lock the app" is on, the music screens ask for the phone's lock as the main screen does (the same cover and `BiometricPrompt`), at the first music screen of the process and after five minutes away from all of them (`LockPolicy.locksOnReturn`); opened from App settings, which is behind the main screen's lock, they do not ask again (set in the process, not by an intent extra, since the alias is exported). The notification's, the lock screen's and the headset's controls are Android's own and always work: they only play, pause and skip.

## Permissions

`READ_MEDIA_AUDIO` (Android 13 and later), `READ_EXTERNAL_STORAGE` with `maxSdkVersion="32"` before; asked for the first time T-Music opens, after one plain sentence ("T-Music plays the songs stored on this phone. Android asks next whether it may read them; nothing leaves the phone."). `FOREGROUND_SERVICE_MEDIA_PLAYBACK` for the service. `WAKE_LOCK` comes with Media3. The media notification needs no `POST_NOTIFICATIONS` (Android exempts media sessions). Folders for `.lrc` files: the person's own grants through the folder picker. No `MANAGE_EXTERNAL_STORAGE`.

## Battery

Nothing runs while nothing plays. The service exists while a music screen is shown (their controller binds it) or while it plays; after a pause Media3 keeps it in the foreground for up to ten minutes (`DEFAULT_FOREGROUND_SERVICE_TIMEOUT_MS`), and a minute after that, still paused, it saves the queue and stops itself (`pauseAllPlayersAndStopSelf`). The library watch and the progress updates (twice a second for the mini player, four times on Now playing) run only while a music screen is shown and music plays. No timer, no WorkManager, no alarm. The line "Music played: <time>" in the Battery section was left out: it would need a counter in the playback path, and the system's own battery page already shows the media service.

**The APK**: Media3 adds its code, and the release build now runs R8 (it was off; `-dontobfuscate`, the app's own classes kept, `android.enableR8.fullMode=false`), which removes the unused parts of every library: the release APK went from 29,435,282 bytes (v2.238.2, no R8) to 28,042,741 bytes (one `classes.dex` of 5.3 MB instead of 10.5 MB in two). Of Media3 only the audio paths stay (no HLS, DASH, image or video renderers beyond a few shared classes).

## Limits

Not in this version: online music or lyrics, music on the engine or in object storage, casting, an equalizer, a sleep timer, a home-screen widget, Android Auto (no media browser tree), editing tags, deleting files, T-Music in the iPhone app or the page, the "Music played" Battery line, a switch for pausing when headphones are unplugged (it always pauses).

## What a phone must prove

Nothing of T-Music ran on a device or an emulator; the JVM tests cover the pure parts (`MusicLibraryTest`, `MusicQueueTest` with the saved state, `MusicPlaylistsTest`, `LyricsTest`, `EmbeddedLyricsTest`, `BallGesturesTest`), and the release build passed R8 and `lintVitalRelease`. On a phone:

- The permission sentence and Android's dialog on Android 13+ and below 13; "Allow access to music" after a refusal and after "Don't ask again" (Android's page).
- The library: short sounds hidden and shown, a new song appearing while T-Music is open, covers, the sorts (Chinese titles by pinyin), search with Chinese, the fast scroller on a long list.
- Playback with the screen off and another app in front for an hour; the notification and the lock screen's controls and seek bar; wired and Bluetooth headset buttons; a call pauses and resumes; unplugging pauses; a navigation prompt ducks; gapless MP3 and M4A albums.
- The idle stop: about 11 minutes after a pause the notification goes and the service stops; the next play (screen, headset button) brings the saved queue back.
- The saved state after the app is swiped away and after a restart; a deleted file skipped with its line.
- Shuffle, repeat one / all, Play next with shuffle on, Up next drag, swipe and tap.
- Playlists: create, rename, delete, add, remove, reorder; Favourites; export, import on a second phone (missing songs dimmed), a bad file refused.
- Lyrics: an MP3 with USLT and with SYLT, a FLAC with LYRICS, an M4A with lyrics, a `.lrc` in a granted folder in UTF-8, UTF-16 with a BOM and GBK; the offset tag; a tap on a line seeks; removing a folder.
- The T-Music icon (its own Recents card, its label), turning it off and on, the "Music" shortcut, the ball's actions (play / pause also for another player), the app lock from the icon, not again from App settings, and again after five minutes away.
- Landscape and a tablet: Now playing's sideways layout, the lists.
