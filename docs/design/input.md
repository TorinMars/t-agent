# T-Input: the input method

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** T-Input, the input method: where it is, how it is built and tested, the Android and Mac parts, voice input, learned words (export, import, sync), clipboard auto-send.

T-Input types Chinese pinyin and English on Android phones and on Macs, with [Rime](https://rime.im) (librime) on both. It came from the separate repository
`t-input` (merged 2026-12-29, "One repository and one app" in [app-merge.md](app-merge.md); old and new commit hashes: [input-history-map.tsv](input-history-map.tsv)).

## Where it is

| Folder | What it is |
|---|---|
| `apps/android/keyboard` | The Android keyboard (`:keyboard`), part of the T-Agent app, in the process `:ime`. |
| `apps/android/rime` | librime, its JNI layer and the dictionary (`:rime`); `native/build.py` builds librime. |
| `apps/input-macos` | The Mac input method (identifier `com.torinmars.inputmethod.TInput`). |
| `apps/input-shared` | The pinned sources (`pins.json`), `fetch.py`, `assemble.py` and our Rime patches. |

## On Android

- One app: the keyboard appears as "T-Input" in Android's list of keyboards, from the T-Agent app. App settings > Keyboard turns it on, chooses it and downloads the dictionary. The page's Keyboard app (`app:input`, off until turned on) leads there.
- No permission of its own, and no DevTools socket or WebView in its process. `TAgentApp` starts only the language there ("Processes" in [app-merge.md](app-merge.md)).
- The keyboard's own network use is the dictionary download from GitHub and voice input ([input-privacy.md](input-privacy.md)); `test/input-app.test.js` keeps it that way. Everything else goes through the app's main process ("Voice input" and "Clipboard auto-send" below).
- The dictionary (rime-ice) is not in the APK: it is downloaded on first use ("The dictionary" below). Without it the keyboard types plain letters. An English word frequency list comes with it ("English suggestions" below).
- The dictionaries are compiled again only when the dictionary, our patches or librime change, not after an app update.
- arm64 only (on another processor the keyboard cannot load librime and types plain letters).
- Building the APK needs, besides what the app needed: Python 3, CMake 3.31.6 and about 1 GB of sources, fetched once into `~/.local/share/t-agent/input-vendor` (`T_INPUT_VENDOR` overrides it). librime is kept in `apps/android/.cache/rime/` by the hash of its pins. A release without these tools does not attach the app.

## The dictionary

No hidden setup step: while Chinese is selected and the dictionary is missing, the candidate bar says so and offers it (prototype `pr-nvzti3g81w`).

- **Bar.** In the primary colour, "Chinese needs a dictionary (about 16 MB, GPL-3.0)" and DOWNLOAD; a tap starts the download from the keyboard. It stays while letters are typed. Then "Downloading the dictionary" with the percentage and a 2dp line, then "Preparing the dictionary...", then normal typing in the same field. A failure says so, in the warning colour, with TRY AGAIN. Not shown in English mode or in password fields. The settings screen keeps its button and shows the same download (`core/DictionaryPlan.kt`, `DictionaryFetch.kt`).
- **From T-Agent first.** The keyboard asks through the app's main process (`ImeBridgeProvider`), which has the login: `GET /api/android-app/dictionary` for the state and `/file` for the bytes (`routes/input-dictionary.js`). The engine fetches the pinned release once from GitHub, through its local proxy when it has one, checks the SHA-256 and keeps it in `<data home>/input-dictionary/` (`services/input-dictionary.js`). While it fetches, the phone waits up to 90 seconds.
- **Else from GitHub.** An older engine, another main engine, signed out, a failed fetch, another pinned release or a broken transfer: the phone downloads from the pinned GitHub address itself. Either way the phone checks the SHA-256 before it installs.

## The language it starts in (Android)

The setting "Start in": **English** (the default, also on a phone that last typed Chinese), **Chinese** or **Last used**. With English or Chinese the keyboard starts in that language each time it opens on a field. A switch with the language key holds while the keyboard stays up there; a restart of the same field, as after sending a message, does not switch back. A field is told by its app, id and kind of text, so two inputs of one kind on a web page count as one. It is in the keyboard's settings and in `tcli phone` (`keyboard.start-in`); the app keeps it, and the keyboard remembers the last answer so that opening does not wait.

## English suggestions (Android)

While a word is typed in English mode, the candidate bar completes it (prototype in T-Agent's Prototypes, "T-Input: English suggestions"). No next-word prediction and no correction.

- **Bar.** The word as typed first, then up to 20 completions, most frequent first. The word stands underlined in the field (composing text) and is not shown above the bar.
- **Tap** a suggestion: it takes the word's place, with a space after it. **Space, Enter and punctuation** keep exactly what was typed. **Backspace** edits the word.
- **The word ends**, its text unchanged, when the cursor moves, the field changes, the page of digits opens, the language changes or voice input starts.
- **Case** follows the typing: a first capital, or all capitals from two letters on. Typed in small letters, a word keeps the dictionary's own spelling (`I'm`, `iPhone`).
- **Not** in password fields, fields that ask for no suggestions, email and web address fields, or a field that is not text (a terminal app): those type as before.
- **Words and order** (`core/EnglishWords.kt`): the words are those of rime-ice's `en_dicts`, read directly from the downloaded dictionary (single words only). The order is that of the FrequencyWords list; words it lacks come last, shortest first. The list splits contractions: `don't` ranks as `don`, and one whose letters also spell a word (`he'll`, `hell`) stands just after that word. Nothing typed is stored or learned.
- **The list** (0.6 MB, CC BY-SA 4.0, pinned in `pins.json`) comes with the dictionary, the same way (T-Agent first, then GitHub, SHA-256 checked). A phone that has the dictionary already is offered it on the bar in English mode and on the settings screen. Without the dictionary or the list, English typing is as before.

## Swipe up for symbols (Android)

On the letters page a swipe up on a letter types its symbol; a tap types the letter. Each letter shows its symbol small and dim at its top; past the threshold the key bubble changes to the symbol, and sliding back down returns to the letter.

- `q` to `p`: `1` to `0`; `a @`, `s #`, `d $`, `f _`, `g &`, `h -`, `j +`, `k (`, `l )`; `z *`, `x "`, `c '`, `v :`, `b ;`, `n !`, `m ?` (`core/Rows.kt`).
- Chinese mode types the full-width brackets, colon, semicolon, exclamation and question marks, and curly quotes that open and close in turn (from the opening one in each new field). Digits and the other signs are the same in both.
- What is composed goes in first, as with the symbols page: pinyin with its first candidate, an English word as typed.
- A swipe is 18dp up or more, and more up than sideways. A letter is typed when the finger lifts, or as soon as another key goes down, so fast typing keeps its order.
- Password fields: the same; nothing is learned.

## The key bubble (Android)

The owner's request (2026-12-31). A key that types a character shows it large above itself while the finger is down.

- **Which keys:** letters (as on the cap: capitals with shift on) and the symbol and digit keys, comma and full stop included. Never Space, Shift, Delete, Enter, ?123 and ABC, 123 and #+=, CN/EN.
- **When it goes:** when the finger lifts, but not before 70 ms (`core/BubbleHold.kt`), so that a fast tap is seen; at once when the touch is taken away, the key is removed or the keyboard is hidden. A new press takes the bubble over at once. It changes nothing about when a key types.
- **Drawing** (`ime/KeyBubble.kt`): one view in the keyboard's overlay, not a window; it stays inside the screen at the edge keys.
- **Password fields:** shown only when the system setting that shows typed password characters is on (`Settings.System.TEXT_SHOW_PASSWORD`). Nothing typed is logged or stored.

## Editing the pinyin (Android)

The owner's request (2026-12-31): put one mistyped letter right without deleting back to it.

- **Start:** while pinyin is composed, a tap on the pinyin line selects the letter nearest the finger (counted from the end of the line).
- **The editor** takes the candidate bar's place, at the same height: the typed keys as large cells that scroll sideways, the selected one filled, and "Done". A tap on another letter selects it; a tap on the selected one, or on "Done", leaves editing.
- **A letter key** (or the "'" key) takes the selected letter's place and editing ends; the candidates of the whole corrected input are back.
- **Delete** removes the selected letter and leaves a caret: the next key goes in there and ends editing, Delete again removes the letter before it. Removing the last letter ends the composition (a part chosen before it goes into the field).
- **Space, Enter, symbols, page, language and another field** leave editing, then do what they always do.
- **Chosen parts** (a candidate that covered only the start) are not edited: only the keys after them are shown.
- **How:** the selection is in `KeyboardController` (`core/PinyinEdit.kt`); the engine's caret stays at the end and an edit sets the whole raw input (librime `set_input`, which keeps what was chosen before the first changed key). Nothing typed is logged.

## Moving the cursor (Android)

The owner's request (2026-12-31): a sideways swipe on the keyboard moves the cursor.

- **Start:** a drag from a letter key or the space bar that goes 24dp, more sideways than up or down (`core/CursorDrag.kt`). From then on every 10dp is one character, both ways, anywhere over the keyboard, with a light tick each, until the finger lifts. Keys that act as the finger goes down (symbols, Delete, Shift and the others) do not start it.
- **The first direction wins** for the whole touch: a swipe up that passed its threshold never moves the cursor, and a drag never types the symbol.
- **Nothing is typed** by that touch: no letter, no space, no key bubble. A drag before the hold time cancels the space bar's voice hold; once voice input has started, moving the finger never moves the cursor.
- **Two thumbs:** only the key that went down last can start it; a key that goes down during a drag ends the drag and types as usual, in order.
- **Arrow key events** (`KEYCODE_DPAD_LEFT` and `RIGHT`), so it works in terminal apps too.
- **While pinyin is composed** the drag does not move the field's cursor: it opens the pinyin editor at the last letter and moves the selection, and the editor stays open when the finger lifts.
- **While an English word is composed** the word ends as it is, then the cursor moves. Password fields: the same.

## Shift, caps lock and the comma (Android)

The owner's request (2026-12-30).

- **Shift** (`Shift` in `core/KeyboardController.kt`) is off, once or locked. A tap when off is "once", which ends after one letter. A second tap within 300 ms is "locked": caps lock, also across the ?123 page and back. A tap while locked, or a later tap while "once", turns it off. A new field or another language turns it off. The arrow is in the primary colour when on; locked has a bar under it and says so to a screen reader.
- **In Chinese mode** the same key is there. With shift on, a letter goes straight into the field as a capital, without the pinyin engine and without suggestions, and the key caps show capitals. While pinyin is composed the key is the "'" syllable break instead; only its face changes (`relabel()` in `ime/KeyboardView.kt`), no key is replaced under a finger.
- **The bottom row** of every page is ?123, CN/EN, comma, space, full stop, Enter. Comma and full stop are full-width in Chinese mode.

## On the Mac

`npm run build:mac-input` builds `apps/input-macos/dist/T-Input.app`; the first install is done by the person ([apps/input-macos/README.md](../../apps/input-macos/README.md)). Installing from T-Agent's page is not built.

### Updating

> Code: `services/mac-input-autobuild.js` (on the rules of `services/mac-app-autobuild.js`), `lib/mac-input-source.js` (the hash), `scripts/build-mac-input.js`, `apps/input-macos/Sources/TInput/SelfUpdate.swift`, `UpdateNotice.swift`, `Sources/TInputKit/UpdateRules.swift`, `RestartRules.swift` and `DetachedStart.swift`. Tests: `test/mac-input-autobuild.test.js`, `UpdateRulesTests`, `RestartRulesTests`.

The owner's request (2026-12-31): the Mac input method upgrades silently. The owner's decision, after a test on a Mac the same day: **T-Input is never restarted by itself.** When its process is ended and started again, apps that were already open lose it: they type English only and Shift does nothing until the app is quit and opened again, and switching the input source away and back does not help. So a new version is put in place and takes over at the next login, or when the person presses Restart in T-Input's notice, which quits and reopens the apps concerned (the owner's decision, 2026-12-31, "One-click restart" below). (The Android keyboard updates with the Android app.)

- **Rebuild.** At server start on macOS, only when `~/Library/Input Methods/T-Input.app` is installed with the bundle id `com.torinmars.inputmethod.TInput` and its Info.plist `TAgentInputSourceHash` differs from the hash of the current build inputs (a missing hash counts as different). Start delay, lock file, 10 minute limit, minimal environment, saved failure and "off" rules are those of "Automatic rebuild after an update" in [mac-app.md](mac-app.md) (`mac-input-autobuild.json`; the lock file is shared, and one queue keeps the two Swift builds apart). Its switch is `TA_MAC_INPUT_AUTOBUILD=0`.
- **Build and replace.** `scripts/build-mac-input.js --install` runs `build.sh` (with its self-check), signs `dist/T-Input.app` with the local identity of "The local signing identity" in mac-app.md, verifies it and puts it in place by copy and rename, so a failure leaves the old copy. There is no ad hoc fallback: the update fails instead.
- **Permissions.** With the certificate the designated requirement is `identifier "com.torinmars.inputmethod.TInput" and certificate leaf = H"..."`, the same for every build. A copy installed by hand is signed ad hoc (the requirement is one build's hash), so after the first automatic replacement macOS is expected to ask for the microphone once more; if it does not ask and voice input says it may not use the microphone, allow T-Input in System Settings. Not yet seen on a Mac.
- **A running copy** is never ended by the engine (`services/mac-input-autobuild.js` sends no signal), and never by itself without the person's click. It compares its own hash with the Info.plist on disk (every 30 s); while they differ a notice appears and its input menu has "Restart to use the new version…", which opens the same notice.
- **One-click restart.** The notice (`UpdateNotice.swift`: top right, a panel that never takes keyboard focus) comes by itself once per new version (`updateNoticeShown`). It is out of sight while something is composed, voice input runs, Secure Event Input is on (password fields) or a dialog of T-Input is open. It lists the apps that will be quit and opened again, says that tasks running inside them (such as terminal commands in an editor) stop, and has Later and Restart; Later hides it until the next new version. With no app to restart it says only that T-Input will restart.
  - **Which apps** (`RestartRules.needingRestart`): those whose text fields used this process (the bundle identifier is noted in memory, nothing else) that still run: Dock apps, and menu bar apps too, since they have fields and lose the input method the same way. Never Finder, the Dock, Spotlight, Control Centre and other parts of `/System/Library`, Apple's menu bar items, helpers inside another app, other input methods or T-Input. Finder and Spotlight therefore type English only after the restart until the next login.
  - **Quitting** is the normal quit (`terminate`), never a forced one. After 30 s an app that still runs (for example it asks about unsaved work) is left alone, not reopened, and named afterwards as one to reopen later.
  - **Order.** T-Input quits the apps while it still runs, saves the plan (`restartPlan` in its defaults: bundle identifiers and the time), starts `/bin/sh` in a session of its own (`DetachedStart`: launchd ends what is left in an application job's process group) which waits for the process to end and opens the bundle, and ends. The **new** process removes the plan, reads it, and opens the apps (not activated), so they can only connect to it. An app that already runs again is not opened. A plan older than 5 minutes is dropped. If the shell does not start, the old process stays, opens the apps again and says so; with no plan (a crash) nothing happens.
  - **Proven** with a stand-in app, not with an input method: under a launchd job a plain child ended with the job while the detached shell lived and started the second process after the first was gone. Not yet tried with T-Input on a Mac.
  - A copy from before this (v2.419.1) has only the menu item with its old question.
- **The key is not the Mac app's.** Copies of v2.419.0 and earlier that compare `TAgentSourceHash` end themselves when the value on disk changes, so T-Input's bundle carries `TAgentInputSourceHash` only, and such a running copy stays until the next login (it shows no restart item). A copy installed with the old key is rebuilt once.
- **The old process on the new bundle.** librime and its plugins are loaded at the start, the dictionaries are compiled into `~/Library/Application Support/T-Input/`, and the texts are read once: the replaced files are not read again. librime may still open files of `Contents/Resources/rime/shared` (Lua scripts, OpenCC tables) when it first needs them, and then gets the new version's files at the same path. With the same pinned rime-ice and librime they fit; after a change of the pins one of these extras (such as emoji) could fail until the next login. macOS may also refuse the old process the microphone, as its signature no longer matches the file on disk. Neither was tried on a Mac.
- **State.** `input_autobuild` in `GET /api/system/app-info`: the fields of `autobuild`; `restart_needed` while a process from before the replacement runs. Settings shows one line in the Mac app part: the new version starts at the next login, or sooner with Restart in T-Input's notice or menu, and apps that are open must then be quit and opened again.

The input menu icon (`icon.tiff`, 16px at 1x and 2x) is black with alpha only, and `TISIconIsTemplate` in `Info.plist` makes macOS colour it for dark and light menu bars.

### The mode in the menu bar

> Code: `StatusMark.swift` (the drawing, the same file in `apps/macos` and `apps/input-macos/Sources/TInput`), `apps/macos/InputLink.swift` and `StatusMenu.swift`, `Sources/TInput/InputMenu.swift` and `AgentBridge.swift`.

One menu bar icon of one size (a square item, an 18 x 18 template image), never any text beside it. The mode is also said at the text cursor ("The mode under the cursor" below).

| Selected input source | Icon |
|---|---|
| Another one | a rounded outline square with a T (T-Agent.app's icon) |
| T-Input, Chinese | the same square with U+4E2D |
| T-Input, English | the same square with "A" |

- "Selected" is the system's selected keyboard input source (`TISCopyCurrentKeyboardInputSource` and its change notification), not whether a text field is active, so a change of field or app does not switch between the T mark and T-Input's (the mode does go back to English then, "macOS" in [input-engine.md](input-engine.md)). When macOS switches the source by itself (a password field), the icon follows.
- The mode is what T-Input last said. It says it when it starts and at every change, with or without an active field. Before it has said one, and after it ends, the icon shows English, the mode a new T-Input starts in.
- The tooltip and the accessibility label say the mode in words; while a click switches, the tooltip also says "Click to switch, right-click for the menu".
- **A click on the icon** (the owner's choice, 2026-12-31). While the icon shows T-Input's mode, a plain left click changes Chinese and English at once, with or without an active field; a right, Control- or Option-click opens the menu (Option with its alternate entries), and so does a press that is no mouse click (accessibility). While another source is selected, or T-Input has not said its state, a click opens the menu. T-Agent.app sends the `mode.pinyin` or `mode.english` id that every released T-Input takes; T-Input's own item does the same, so both behave alike. The item has no menu of its own: it is attached only while open, so a change of the mark cannot leave the click wiring in one state. The decisions are pure (`statusClickCommand`, `InputLink.toggleCommand`, `ItemClick`).
- While no T-Agent.app runs, T-Input has its own item with the same two marks and the input menu, only while it is the selected source; it hides when the app answers. It waits 1 s after its own start for that answer.

### The mode under the cursor

> Code: `Sources/TInputKit/ModeLabelRules.swift` (when, where, how often; unit tested), `Sources/TInput/ModeLabel.swift` (the window, the queries, the timer and the mouse watch).

A small label under the text cursor says U+4E2D or "A" all the time a field is typed in, not only after a switch (the owner's decision, 2026-12-31). It replaces the decision of 2026-12-30 to show nothing there: the bubble of then showed only for a moment and was sometimes missing, so reliability is what this one is built for.

- **When.** While T-Input is the selected input source and a field is active. "Active" starts with `activateServer` or with any event the controller gets, so it also shows when no activation came (right after T-Input restarts). It goes 0.15 s after the field is left, so that moving between fields does not blink.
- **Hidden** under Secure Event Input (password fields), while letters are composed (the candidate window is there), while voice input runs or its capsule shows, and while another input source is selected.
- **Where.** Just under the cursor's line at the cursor's x, above the line where there is no room below (as the candidate window). The app is asked with `attributes(forCharacterIndex:lineHeightRectangle:)`, and when that rectangle is not usable with `selectedRange()` and `firstRect(forCharacterRange:actualRange:)`. No text is ever read.
- **No usable rectangle: no label** (the owner's decision, 2026-12-31: apps that report no cursor get no label). macOS also keeps a session active when no text field is focused (a click on a web page's navigation icon). So that one failed query does not blink, the last cursor position of the field stays for at most 0.3 s after the last usable answer; never across a mouse click, and never when `selectedRange()` answers `NSNotFound` (no insertion point).
- **Following the cursor.** The input method is not told when a click or a scroll moves it, so the app is asked again shortly after each event of the controller and after each mouse click and scroll (a global monitor of mouse events only, which needs no permission), and every 0.2 s, every 1 s after 10 s without input. No timer and no monitor while no field is active.
- **Calls into the app.** A query to the app (`attributes(forCharacterIndex:lineHeightRectangle:)`, `selectedRange()`, `firstRect`) waits in the run loop, so the next key event, a leave or a timer can run before it returns; treat every other call into the app (`insertText`, `setMarkedText`) the same way. No Swift exclusive access (a mutating method, `inout`, `&property`) may be held across such a call: ask first, then hand the plain result to the state (`ModeLabelAnswer`, `ModeLabelLook`). While one look is asking, no other one starts. An answer that arrives after the field was left or replaced, the input source was deselected or a click happened, or when the label may no longer show, is dropped: not shown and not kept as the last position. The same holds elsewhere: `apply` drops an older composition, and voice input checks that the key is still held before it records.
- **Look.** 19 px high, 11.5 pt, in the candidate window's dark look and slightly translucent; no focus, no clicks, on all spaces and over full screen apps, no motion. A mode change shows at once. `T-Input --render-mode-label <file.png>` draws it.

### One menu bar item with T-Agent.app

> Code: `Sources/TInputKit/AgentLink.swift` (names, command ids, the entries, when the own item shows), `Sources/TInput/AgentBridge.swift`, `InputMenu.swift`, `apps/macos/InputLink.swift`.

While T-Input is in use and T-Agent.app runs, the app's menu has a "T-Input" section: Pinyin and English (the current one checked), Voice input, and a "Words" submenu with the word entries. The titles are T-Input's, in its language; the app draws what it gets and sends the chosen command id back, and T-Input runs it with its usual dialogs. The system input menu has the same entries, so without the app nothing is out of reach.

The two processes talk on this Mac only, with distributed notifications delivered at once (neither app is sandboxed). Only the mode, the menu entries and command ids cross, never typed text, candidates or words. T-Input takes only the ids of `AgentCommand`.

- T-Input says its state (in use, mode, entries, process id) when it starts and at every change; "not in use" comes after 0.3 s, so the section does not come and go between text fields.
- The app watches T-Input's process; when it ends, the section goes. The app asks for the state when it starts, so a running T-Input is merged without switching input sources. The app answers every state, and T-Input watches the app's process and shows its own item again when it ends.
- The app reads the mode from the checked entry of the menu, which every version of T-Input sends.
- Older copies of one side. A new T-Input sends an empty mode mark, so no older app writes text beside its icon. A new app with an older T-Input shows the mode in its icon; a T-Input of 2.409.2 also still shows its short-lived bubble at the cursor until it is replaced. An older app with a new T-Input answers, so T-Input hides its item and the mode is not shown until the app is updated.

## Learned words

Rime learns the Chinese words the person commits (the user dictionary `rime_ice.userdb`; English words are not learned). The person can save them to a file,
read such a file, and, off until turned on for each device, sync them between their devices ([input-privacy.md](input-privacy.md) first).

- **Where.** Android: keyboard settings, "Learned words" (export, import, word sync, "Sync now" with the time of the last sync, the devices on T-Agent, clear).
  Mac: the input menu (and T-Agent.app's menu).
- **One file format** on both, also the sync snapshot: UTF-8 text, a first line `# T-Input learned words`, `#@format\tt-input-words`, `#@version\t1`, then one
  word a line, tab separated: `code` (pinyin syllables with spaces), `text`, `count`, `used`, `removed` (times in seconds). An exported file holds only the words
  that are not deleted (`removed` 0). The default name is `t-input-words.tsv`; at most 8 MB.
- **Merge** (import and sync, the same rule): per (code, text) the larger `count`, the later `used` and the later `removed`. A word is there while `used` is later
  than `removed`. So nothing is lost, the order does not matter and doing it twice changes nothing. The message says how many words were written or read, or why
  it failed.
- **Each device** keeps this record beside Rime's dictionary (`words/ledger.tsv`), because Rime has no wall-clock time. Before a merge it reads Rime's snapshot: a
  count that grew marks the word used now, a word Rime marked deleted is marked removed now. The first time, existing words count as old (`used` 1), so a later
  deletion from another device wins over them. What the merge changes is written back with librime's import (`import_user_dict`); librime keeps the larger count,
  and a negative count deletes. Every librime session is closed for the write and made again at the next key; it never happens while something is composed.
- **Deleting one word** is Rime's own action on the highlighted candidate (Mac: Control+Fn+Delete). The deletion travels with sync: it is a removal at that time, so
  it wins over earlier use on any device; typing the word again brings it back. The Android keyboard has no such gesture yet; a word deleted elsewhere is deleted on
  the phone by sync. An exported file never holds deleted words, so importing an older file does not bring a deleted word back.
- **Clear** removes this device's dictionary and record, turns word sync off there and removes the device from T-Agent. Words already on other devices stay there.
- **Sync.** T-Agent only stores the newest snapshot of each device; the devices merge ([input-t-agent.md](input-t-agent.md)). A round: list the snapshots, fetch those
  of other devices that changed, merge them into the dictionary, upload the own snapshot if it changed. It runs on "Sync now", when the keyboard is put away after
  100 committed pieces of text, and when it was last done 6 hours ago (the keyboard: when it is put away; the Mac: when a text field is left, and on a 6-hour timer).
  Never while composing. The phone's round runs only while the keyboard or its settings are used.
- **Turning off** sync keeps the snapshot on T-Agent; "Remove" a device, or "Delete the words on T-Agent", deletes. A removed device, and every device after a
  delete-all, turns its own sync off at its next round and says why. The words on the devices stay.

## Voice input

Chinese first, English inside it, with the speech service chosen in T-Agent (Tencent is the one the owner uses; Bailian works the same way). Audio goes from the device straight to the provider with a short-lived token or signed address; no key is on the phone or in the input method, and nothing is written to disk.

- **One protocol, three clients.** `test-support/speech-protocol.json` holds recorded exchanges of both providers. The page (`test/speech-protocol.test.js`), the Android keyboard (`VoiceProtocolTest`) and the Mac (`SpeechProtocolTests`) replay it.
- **Android.** Hold the space bar, speak, release to insert; slide up to cancel (the owner's request, 2026-12-30: voice input moved from its own key to the space bar, which took that key's width). The keyboard (`:ime`) records and connects itself. It never reads the login cookie: the app's main process asks `POST /api/android-app/speech/token` for it, over a `ContentProvider` that is not exported (`ImeBridgeProvider`, `core/ImeBridge.kt`). The first hold asks for the microphone through a small activity. Off in password fields, in fields that ask for no personal learning and with the "Voice input" switch of the keyboard's settings.
- **The keyboard's connection** (`voice/VoiceInput.kt`, `wire/core/WsClient.kt`) goes straight to `asr.cloud.tencent.com` (Tencent) or `dashscope.aliyuncs.com` / `dashscope-intl.aliyuncs.com` (Bailian), or the endpoint set in T-Agent. Every address of the host is tried in turn, all within the one connect time limit of 10 s (one VPN or network can leave one of them unreachable). Unlike the page it does not use an HTTP proxy that a VPN sets on the phone.
- **Why it did not work.** The sentence is followed by a technical note: `HTTP <status>` of a refused upgrade (its own sentence, not "check the network"), the kind of error (`UnknownHostException`, `SocketTimeoutException`, `SSLHandshakeException`, ...) or `close <code>` of a connection that ended, and the host. Never the address, its query, the token, audio or words (`connectFailure` in `core/SpeechRecognizer.kt`, `SpeechConnectNoteTest`).
- **The space bar** (`core/SpacePress.kt`). A tap types a space, or takes the first candidate, when the finger lifts or as soon as another key goes down. Held for the system's long-press time it starts voice input, and no space is typed. A small mic mark says so; where voice is off (above) there is no mark and no hold, the key is only space. A screen reader types a space on activation and has the long-click action "Voice input", which the next activation ends.
- **Mac.** Hold right Option for 0.3 s, speak, release; Esc cancels, and so does using right Option with another key. A capsule under the caret shows the level and the words. It asks `POST /api/input/speech-token`, which answers only a direct request of this computer that carries the token in `<data home>/input-speech.json` (mode 0600, new at every start of T-Agent; `services/input-local.js`). Off under Secure Event Input and with "Voice input" in the input menu (a setting of that Mac, since it is tied to its microphone).
- **When it cannot work** it says why on the screen: signed out, no connection, no permission, not set up, the engine is not the main one, or what the provider refused. The Android keyboard adds the provider's own code and reason to a refusal ("(Tencent 4004: ...)", the reason cut to 80 characters), on screen only and with any address, token or key taken out (`core/ServiceNote.kt`).
- **Open:** whether macOS lets an input method record (spike S5, [input-phases.md](input-phases.md)). The build is signed ad hoc, so macOS may ask for the microphone again after each rebuild. If an input method cannot record, the fallback of "Mac input method" in [app-merge.md](app-merge.md) (T-Agent.app records) is still to build.

## Other sound while the microphone records

The owner's request (2026-12-30): music stops while voice input records on the phone and starts again when the input is done.

- **What pauses it.** The app asks Android for transient audio focus (`AUDIOFOCUS_GAIN_TRANSIENT`, not "may duck", so players pause instead of getting quieter) when a recording starts, and gives it back when it ends. A player resumes only what it paused itself, so nothing that was silent starts. T-Music pauses and resumes the same way. A player that ignores audio focus keeps playing. A tap on a microphone too short to be a recording may pause the music for a moment.
- **Ends of a recording.** Released, cancelled, too short, the time limit, an error, voice input turned off; the keyboard hidden or another field; the page closed, reloaded, its process ended, or the app in the background; a process that ends loses its focus by itself. The words that are still being recognised do not keep the music paused.
- **The keyboard** holds it from the start of the hold until the recorder stops (`keyboard/voice/SoundHold.kt`: the rules; `SoundFocus.kt`: Android).
- **The page in the app** (the chat and terminal microphone, the Recent row, the steward and assignee tiles, "Say it") tells the app `hold` and `release` on the `tagentMic` listener ([android-app.md](android-app.md)). `public/js/voice-input.js` counts who holds (`VoiceInput.holdSound()` returns the function that lets go), holds from the press until the microphone is switched off, and never while the page is hidden. A microphone that is only kept ready holds nothing.
- **A voice conversation** ([attention-steward.md](attention-steward.md)) holds it from its start to its end, so the music does not come back while the steward thinks or speaks.
- **A spoken cloud answer of the steward** pauses music while it plays and lets it go on after. In the app it plays through Web Audio (`webAudioElement` in `cloud-voice.mjs`): a WebView's `<audio>` takes the audio focus for good with a sound of more than a few seconds (seen on the emulator), and the music would not come back. Other sounds of the page that use `<audio>` (Learn's cloud voice) still do that.
- **A browser** without the app changes nothing: the page has no way to ask.

## Clipboard auto-send

While T-Input is the selected Android keyboard, new text copies go to the shared clipboard ([shared-clipboard.md](shared-clipboard.md)). The keyboard hears the copy (`clip/ClipSender.kt`), decides (`core/ClipAutoSend.kt`) and hands the text to the main process, which sends it under the app's own switches: the app is on and "Share this phone's clipboard" is on.

- **Skipped:** clips flagged sensitive, anything copied while a password field is focused, clips the app itself wrote (no echo), empty text, more than 200,000 characters, the same text again, and a copy older than 5 minutes found when the keyboard opens. Nothing is queued when it cannot be sent.
- **Switch:** "Send what I copy" in the keyboard's settings, on by default. The text is never logged; only the time of the last handled copy is stored.

## Tests

- `test/input-app.test.js`: the module rules (Node).
- `./gradlew :keyboard:testDebugUnitTest :rime:testDebugUnitTest` in `apps/android` (also part of `node scripts/android-app/build.js --test`).
- On a device: `adb push` the pinned rime-ice `full.zip` to `/data/local/tmp/rime-ice.zip`, then `./gradlew :rime:connectedDebugAndroidTest :keyboard:connectedDebugAndroidTest`. They install their own test packages, not the app, and put the previous keyboard back.
- `apps/input-macos/scripts/check.sh`: unit tests and librime through Swift.

## Approved screens

The Mac prototype `pr-wkqa0dul7d` and the Android prototype, both in T-Agent's Prototypes: simplified Chinese, full pinyin, 26 keys, the Mac windows dark only. The Android prototype had a microphone key in the bottom row; since 2026-12-30 the space bar is held instead.

| Document | What it covers |
|---|---|
| [input-architecture.md](input-architecture.md) | The parts and how they talk. |
| [input-engine.md](input-engine.md) | librime on macOS and Android, learning, sensitive fields. |
| [input-dictionaries-and-licences.md](input-dictionaries-and-licences.md) | Dictionaries, licences, pins. |
| [input-privacy.md](input-privacy.md) | What stays on the device and what may leave it. |
| [input-t-agent.md](input-t-agent.md) | The earlier design of voice input and word sync (word sync not built). |
| [input-phases.md](input-phases.md) | Spikes and what is left. |
