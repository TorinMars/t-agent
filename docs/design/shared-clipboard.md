# Shared clipboard

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The app Shared clipboard: text and images copied on one device are on the others (history on every engine, the Mac watcher and its helper, merge and echo rules, the sync between engines, the API of the page and the Android app, the Android app's receive and one-tap send, the bubbles at the phone's and the Mac's line, `tcli clip`).

Text and images copied on one of the person's devices are on the others (the owner's request, 2026-12-22, T-Attention task 460). App `clipboard` ("Shared clipboard"), default **off**. Phase 1: the Mac engines, the web page and the protocol of the Android app. Phase 2: the Android app ("Phase 2: the Android app" below). This is not the terminals' OSC 52 copy ("Clipboard (OSC 52)" in [terminals.md](terminals.md)), which stays as it is.

## The gate for new features, answered

1. **Core or app?** App: T-Agent is usable without it. Registry entry `clipboard`, screen `lazy` (`ClipboardApp.jsx`), platforms `web` and `android` (the Android app has a native screen for this phone).
2. **A pinned place?** None by code; `pinnable: true`.
3. **Where are its settings?** Its own app page `app:clipboard` (part `clipboard`): the per-device switches.

Default off (it reads the clipboard), tcli group `clip`, test area `clipboard`, no page-time surface.

Pins and the history panel of the Mac are parts of this same app: no new app, no pinned place; their settings are on the app's page and, for the panel's shortcut, among the Desktop window's preferences.

## Who does what

- **Every engine** keeps the whole history: its database and `<data home>/clipboard/` (images). The main engine is one of them; it is the engine the phone talks to (the app's routes are main-engine only). The history is **shared** state, company computers included, because the owner wants K01 in it.
- **A Mac engine** also watches its system clipboard and writes to it, while the app is on and the switch "Share this device's clipboard" is on.
- **Any other engine** keeps and syncs the history; its page says that its clipboard is not shared (not a Mac).
- **The web page** shows the history with the pinned entries first (their letter in the row, a pin button on each row; "Pinned as B", "Unpinned"; "Clear all" asks and offers "Clear unpinned" too), copies an entry to the browser's clipboard, and adds the browser's clipboard with one button (or a paste on the app's page). A browser cannot watch a clipboard by itself.
- **Dense rows** (with a pointer; `dense-rows.mjs`): a history entry is one 32px line with the text at the left and "<device> · <time>" in caption at the right end; a longer text takes two lines (44px at most, the whole of it in the tooltip), an image is at most 40px high, Copy and Delete are 28px buttons, and the search field (32px) shares its line with "Add from this device". Rows are measured by `scripts/test-h5-dense-lists-browser.cjs`; touch input mode keeps the finger sizes.
- **The phone** (phase 2) receives automatically, woken by an engine event, and sends with one tap.

The switch is **device** state (`clipboard_device_v1`, default on): it describes one computer, so that one machine can be paused without turning the app off everywhere. Off: that Mac neither reads nor writes its clipboard; the history still arrives, and its page still shows it. The app page lists every linked engine with its switch and sets another engine's switch over the service link.

## The entry

| Field | Meaning |
| --- | --- |
| `id` | random, made where the entry is made |
| `kind` | `text` or `image` |
| `text` | the text (at most 1 MB as UTF-8), else empty |
| `blob` | the SHA-256 of an image's bytes, which names its file in the clipboard folder, else empty |
| `mime` | `text/plain`, `image/png`, `image/jpeg` or `image/tiff` (at most 10 MB; the Mac helper turns TIFF into PNG) |
| `size` | bytes |
| `hash` | SHA-256 of the content, for duplicates and echoes |
| `source_kind`, `source_id`, `source_name` | the device, engine-neutral: `engine` + instance id, `phone` + the app's device id, `web` + the instance id of the engine whose page sent it |
| `created_at` | ms |
| `updated_at`, `updated_by` | the last change (delete or restore), and the engine that made it |
| `deleted` | 1: a tombstone, with no content |
| `pin`, `pinned_at` | the letter of a pinned entry and the time it was pinned; empty and 0 otherwise ("Pins") |
| `pin_updated_at`, `pin_updated_by` | the last change of the pin, and the engine that made it |
| `sync_seq` | this database's change number (local, never sent) |

A copy of files (Finder) is not an entry. Content that equals the newest entry, made less than 60 s before, is not added again (Apple's Universal Clipboard brings the same copy to a second Mac). The history is kept without a limit of age.

The four pin fields are schema 33 (`ensureTable` of `services/clipboard-store.js` adds them to an older database).

**Privacy.** Everything that is copied is kept, passwords from password managers included (the owner's choice). The ways out: delete one entry (with Undo), "Clear all" (asks first, cannot be undone), "Clear unpinned" in the same question, and the switch of a device.

## Pins

A pinned entry stays at the top and keeps a letter: the first free one of `b c d e f g h i j k l m n o r s t u x` when it is pinned (`p` and `y` are keys of the panel's own actions). At most 19; pinning a twentieth answers 409 `CLIPBOARD_PIN_LIMIT` "No more than 19 entries can be pinned.". The pinned entries are listed first, in the order of pinning (`pinned_at`, then id); then the history, newest first. Pinning changes neither `updated_at` nor the entry's place in the history. It is part of the shared history: every engine and device shows the same pins with the same letters.

- **Deleting** a pinned entry removes its pin. Undo brings the entry back with its pin, with its letter if that is still free, else the next free one (none free: unpinned).
- **Clear all** removes everything, pins included. **Clear unpinned** removes every entry that is not pinned and cannot be undone either.

## Merge rule (nothing is lost)

- Entries are a **union by id**: two engines that copy at the same time give two entries.
- The list is newest first by `created_at`, then by id, the same on every device. An engine gives no two of its entries one time (a later entry of the same millisecond takes the next one).
- For one id the later `updated_at` wins; at a tie a tombstone wins; then the greater `updated_by`. Only delete and restore change these.
- **The pin is a register of its own** beside that: the later `pin_updated_at` wins, then the greater `pin_updated_by`, letter and `pinned_at`. A deleted entry is never pinned. So a pin and a delete on two engines do not undo each other by accident.
- **One letter, one entry.** Two engines that cannot reach each other may give the same letter to two entries, or together pin more than 19. After all pages of a round, every engine applies the same rule: in the order of pinning (then id) each entry keeps its letter while no earlier one has it; the others then take the first free letter in the same order; one that finds none is unpinned (the entry stays). The change is stamped one millisecond after the pin it replaces, so engines that see the same pins write the same thing, and any later change of a person wins.
- **Clear unpinned** removes the entries made by then that have no pin and whose pin was not changed since, as tombstones (`updated_by` of the clearing engine, so every engine writes the same one), and stores a mark `{ at, by }` (`clipboard_clear_unpinned_v1`, the later mark wins). The mark travels with the pages of the sync and is applied after the rows of the round, because the pins decide what it takes; an entry that arrives later and that the mark would take is refused. The pins known where the clear was made decide: a pin made on another engine in the second before the sync carried the clear there is lost with its entry.
- **Clear all** is a mark `{ at, by }` (`clipboard_clear_v1`), the later mark wins: every entry created by then is removed with its image, and such an entry that arrives later is refused. (A copy made on a computer whose clock is behind, right after a clear, can be refused.)
- Delete removes the content and the image file is collected later; the record is kept in `undo_deletes` for the window of Undo ([deleting-and-undo.md](deleting-and-undo.md)). A restore has a newer `updated_at`, so it wins on every engine.

## Echo suppression

A value the sync writes to a Mac's clipboard must not come back:

1. The helper remembers the change count its own write makes and reports no change for it.
2. The engine remembers the hash it wrote; a change with that hash within 10 s is ignored.
3. The duplicate rule above catches the rest.

## Writing to a Mac's clipboard

An entry is written to this Mac's clipboard only when it was made elsewhere (another engine, the phone, the page, `tcli`), is at most 10 minutes old, and is newer than the last local copy and the last written entry. Of several entries that arrive together only the newest is written. So a first sync or a computer that comes back never replaces the clipboard with old content.

## The Mac helper

`apps/clipboard-macos/main.swift`, built on the engine with `swiftc` (found by `lib/swift-toolchain.js`, never by `/usr/bin/swiftc`) into `<data home>/clipboard/bin/`, named by the source's hash. It polls `NSPasteboard.changeCount` every 0.5 s, speaks JSON lines on stdin and stdout, and ends when its stdin closes. `TA_CLIPBOARD_PASTEBOARD=<name>` makes it use a named pasteboard instead of the system one (hand checks without touching the clipboard). On macOS 15.4 and later it reports when the system does not allow the program to read the clipboard; the page says so (allow it in System Settings, Privacy and Security, Paste from Other Apps).

States of the watcher (`state` in the API): `off` (app off), `paused` (switch off), `unsupported` (not a Mac), `needs-tools` (no command line tools), `starting`, `running`, `denied`, `error`. Code: `services/clipboard-watcher.js`, `services/shared-clipboard.js`.

## Sync between engines

`services/clipboard-sync.js`, `routes/clipboard-sync.js`; capability `clipboard:sync` (pins need no capability: an older peer ignores the pin fields, and its status has no `pins: true`); link tokens only; pages and image pieces travel in the settings sync's AES-256-GCM envelopes (HKDF info `t-agent clipboard v1`). **Pull and poke:** an engine asks each online peer for the rows after the highest change number it has from it (`POST /v1/clipboard/pull`), fetches the images it lacks in pieces of 1 MB (`POST /v1/clipboard/blob`), then applies. After a local change it sends `POST /v1/clipboard/poke` to its peers, which pull at once (150 ms debounce), so a copy arrives in about a second. A peer that applied something pokes its own peers. A round also runs at the start, when a link comes online and every 60 s.

**Older peers.** A peer without pins keeps syncing everything else: its rows carry no pin, so they never change a pin here (a tombstone of it still removes the entry and its pin), and it ignores the pin fields and the unpinned mark (it learns a "Clear unpinned" from the tombstones). Pins do not pass through it to a third engine. When both sides first know pins, the puller reads that peer's rows again from the start, once (`pins` in `clipboard_sync_peers_v1`), so entries taken before get their pins. `GET /v1/clipboard/status` and `PUT /v1/clipboard/device` serve the list of devices. Sync and watcher run only while the app is on.

## The API of the page and the Android app

Mounted at `/api/clipboard` (the page) and `/api/android-app/clipboard` (the app: its login cookie, `X-Requested-With: XMLHttpRequest` on writes, user agent `T-AgentAndroid/…`; main engine only, 409 `APP_MAIN_ENGINE_ONLY`). JSON; errors `{ error, message }`.

| Call | Answer |
| --- | --- |
| `GET /?q=&before=&limit=` | `{ entries, pins, more, seq, device: { state, share, error }, limits: { text_bytes, image_bytes }, enabled }`. Without `before`, `entries` is the pinned entries (order of pinning) followed by the history, newest first; `limit` (50, at most 200) counts the history only, so a short read such as the phone's still finds the newest. With `before` (a `created_at` of a history entry) only history. `pins` has the pinned entries (of the search) on every page. `history_panel: true` on this Mac's own page (a local address) while the desktop window runs with the panel's shortcut on |
| `GET /changes?after=<seq>&wait=<0-25>` | long poll: `{ seq, entries, cleared_at, enabled }` with the entries (tombstones included) changed after `seq`; `reset: true` when `after` is beyond the engine's numbers (read the list again) |
| `GET /entries/:id` | the entry with its whole text |
| `GET /entries/:id/image` | the image bytes |
| `POST /` | `{ kind: 'text', text }` or `{ kind: 'image', mime, data (base64) }`, with `source: { kind: 'phone'\|'web', name }` -> `{ entry, added }`. A phone's id is the header `X-TA-Device`. 409 `CLIPBOARD_OFF`, 413 `CLIPBOARD_TOO_LARGE`, 400 `CLIPBOARD_INVALID` |
| `DELETE /entries/:id` | `{ ok, undo }`; `POST /entries/:id/restore` -> `{ entry }` |
| `PUT /entries/:id/pin` | `{ pinned: true \| false }` -> `{ entry, pins }`. 400 `VALIDATION_FAILED`, 404 `CLIPBOARD_NOT_FOUND`, 409 `CLIPBOARD_PIN_LIMIT` |
| `DELETE /` | clear all: `{ ok, removed }`; `DELETE /?keep=pins` clears the unpinned ones. Any other `keep` is 400 `VALIDATION_FAILED` and removes nothing |
| `GET /devices` | `{ devices: [{ instance_id, name, self, online, supported, share, state }] }` |
| `PUT /devices/:instanceId` | `{ share }` -> the same list |

An entry in an answer: `{ id, kind, text, truncated, mime, size, created_at, updated_at, deleted, source: { kind, id, name }, pin, pinned_at }` (`pin` is the letter or `''`). `text` is cut after 64 KB in lists and changes (`truncated: true`; fetch the entry). A request of the Android app carries `X-TA-Device` (and `X-TA-Device-Name`); the list and changes answers then also have `phone: { share }`, `POST /` answers 409 `CLIPBOARD_PAUSED` while that switch is off, `GET /devices` ends with the phones (`instance_id` `phone:<id>`) and `PUT /devices/phone:<id>` sets one's switch.

## Phase 2: the Android app

The owner's decisions: the phone **receives automatically** and **sends with one tap** (Android 10 and later let only the app with the focus read the clipboard; writing it from the background is allowed).

**How it receives: an engine event, not a long poll.** The app already keeps one long poll open to the main engine (the notifications, "Events" in [android-app.md](android-app.md)). The topic `clipboard` (scope `engine`, no data) is made for a new entry, for the app turned on or off and for a phone's switch; the app then asks the list once (`GET /?limit=10`). So there is no second connection and no timer: an idle phone costs nothing, a copy costs one wake and one small request (a picture, one more). The same fetch runs when the connection comes back (the engine keeps events in memory only) and when the screen Shared clipboard opens. The newest entries are read instead of `/changes`, which would page through the whole history after a long absence; the receive rule needs only the newest ones. The cost: receiving needs Notifications on; the screen says so.

**The receive rule** (`core/SharedClipboard.kt`, `pick`): the newest live entry of another device, at most 10 minutes old, newer than the last entry taken or sent and than this phone's newest own entry. A received clip is labelled and carries an extra, so a tap on Send answers "Already in the shared clipboard" and posts nothing. Pictures are written as a content address of the app's `FileProvider` (`cache/clipboard/`, the newest 3 kept).

**Sending with one tap** (`ClipboardSendActivity`, a windowless activity that reads the clipboard once it has the focus, closes and posts): the Quick Settings tile "Send clipboard", the button of the ongoing notification (while the app is on and the phone shares; the connection's own button makes room, Android shows three), and the floating ball's gesture action "Send clipboard" (assignable, not a button of the fan: the fan's buttons and places stay as learnt, and this app is off by default; the recent list alone is in the fan, "The recent list at the floating line"). `ClipboardShareActivity` is "Shared clipboard" in other apps' share sheets (text and pictures). It takes only `content:` addresses that are not the app's own, so it cannot be made to send this app's files. A picture that is not PNG or JPEG is converted to PNG (JPEG when that is over 10 MB). A toast says sent, too large, off, or why not.

**The switches.** The app's own switch is the engine's. The phone's switch "Share this phone's clipboard" is kept on the main engine (`services/clipboard-phones.js`, key `clipboard_phones_v1`, at most 8 phones, gone 90 days after the last request) and listed with the computers on the app's page. Off: the phone neither takes entries nor can send. The phone's id is random, made once per install.

**The screen** (App settings > Shared clipboard, `ClipboardActivity`, also the door `openApp:clipboard`): the switch, Send, Add the Quick Settings tile (Android 13 and later), and what receiving needs.

Tests: `SharedClipboardTest.kt`, `test/shared-clipboard-api.test.js`, `test/android-app.test.js`.

**Sending by itself from T-Input.** A selected keyboard may read the clipboard, so while T-Input is the keyboard new text copies are sent without a tap ("Clipboard auto-send" in [input.md](input.md)). It uses the same switches and the same request.

### The bubble at the floating line

The owner's request: after a copy on the computer, a phone in use shows a small bubble beside the floating line with what was copied; a tap copies it, or writes it into the field being typed in; it goes by itself or by a swipe.

- **When it shows.** At the moment `ClipboardSync` puts another device's entry on the phone's clipboard (the one `pick` names; no second fetch), and only while all of this holds: the floating ball's service runs and draws the line, the app is on and this phone shares, the switch is on, the screen is on and unlocked. Otherwise nothing shows, then or later. A second entry replaces the bubble and starts its time again. The phone's own sends never show. The rules are `core/ClipBubble.kt`; the window is `ClipBubbleWindow.kt`, owned by `FloatBallService`.
- **Look.** A 40 dp pill in the dark surface and light edge of the fan's pills (`BallView.SURFACE`, `EDGE`, `INK`), at most 240 dp wide, on the screen side of the line's touch box with a 4 dp gap, centred on the line's height; it follows the line, stays inside the safe area (off the cutout) and above the keyboard. A 20 dp copy glyph (`ic_clipboard`) and one line of the text (white space as single spaces, at most 60 characters, never splitting a character), or a 32 dp thumbnail and "Picture". No device name; TalkBack reads "Copied on <device>: <preview>. Double tap to paste or copy." as one item. No shadow: the window is the pill's own size, so every touch outside reaches the app below.
- **The tap.** The entry is written to the clipboard again (the same clip, label and extra). The focused editable field of the app windows (`findFocus(FOCUS_INPUT)`; not the keyboard's or an overlay) gets `ACTION_PASTE`, so the text goes in at the cursor or replaces the selection; a password field too. The pill then shows a check and "Pasted", or "Copied" when there is no such field or it refused, for 1 s, with the click vibration of the ball ("Haptics" in [android-floating-ball.md](android-floating-ball.md)). The window never takes the input focus, so the keyboard stays open. A picture is pasted the same way; what a field does with it is the field's choice (a plain text field may take the paste and add nothing, and the bubble still says "Pasted").
- **How it goes.** After 6 s (the time with a finger on it not counted), with a 100 ms fade; at once by a sideways swipe of 24 dp; and when the screen goes off, the phone locks, the screen rotates, the line is hidden, the service stops, or the fan or the select tool opens. It appears in 150 ms (fade and an 8 dp slide); with the system's animations off both are at once.
- **The switch.** "Show copies at the floating line" on the screen Shared clipboard, on by default, kept on this phone (it concerns an overlay of this phone). While the floating ball's service is off the row says that it is needed.
- **Debug builds** have `ClipBubbleDebugReceiver` (the debug source set only, shell only) to raise the bubble on the emulator.
- **Not done:** no bubble for an entry that arrived while the screen was off or locked; no device name on the pill; not tried on a real phone.

Tests: `ClipBubbleTest.kt`.

### The recent list at the floating line

The owner's request (2026-12-24): a button of the floating ball's fan opens the recent clipboard; a tap on an entry copies it and the panel closes.

- **How it opens.** The action "Recent clipboard" (`recentClipboard`), a button of the long-press fan in the place of Lock the screen (the owner's decision, 2026-12-24; "The long-press fan" in [android-floating-ball.md](android-floating-ball.md)) and assignable to a gesture. It can run only while the app is on and this phone shares, never on the lock screen.
- **Window.** `RecentClipboardWindow.kt`, owned by `FloatBallService`: an accessibility overlay over the whole screen with a 32% scrim, touchable and not focusable, so the app below keeps its focus and its keyboard. The card is 12 dp from the screen edge the line is on, centred on the line's height, inside the screen without its bars and cutout and above the keyboard with 8 dp margins; its width is the smaller of 320 dp and the screen less 32 dp, its height at most 60% of that box, and the list scrolls. The rules are `core/ClipPanel.kt`.
- **Look.** The dark surface, light edge and ink of the fan's pills, 8 dp corners; a 40 dp title row with a close button; rows of 56 dp: up to two lines of the text (white space as single spaces) or a 40 dp picture and "Picture", then the device and how long ago ("just now", minutes, hours, "yesterday", else the date). A check marks the entry last taken, sent or picked on this phone (its id is kept, not its content; the service never reads the clipboard, so it does not see a later copy made on the phone).
- **The tap** writes the entry to the clipboard as a received one is written (the label and the extra, so "Send clipboard" answers that it is there already); a text cut in the list is fetched whole first. The row shows a check and "Copied" for 400 ms with the ball's click, then the panel closes (100 ms fade). It does not paste. Nothing older than the list's newest entry replaces the choice later. A failure says "Could not copy" on the row and the panel stays.
- **It closes** by the close button or a tap outside, and at once when the screen goes off, the phone locks, the screen rotates, the line is hidden, the service stops, or the fan or the select tool opens; also when the app or this phone's sharing turns out to be off. The bubble does not show while it is open.
- **Data.** One `GET /?limit=20` when it opens, and again when the engine's `clipboard` event arrives while it is open; no timer. The last list stays in memory while the service runs, so the panel opens at once with a thin progress line; with nothing known, three placeholder rows. "Nothing copied yet"; "T-Agent could not be reached" with "Try again" under the kept list. Entries are never logged or written to disk.
- **Pictures.** The API has no small form of a picture, so a row shows a thumbnail only when the bytes are in the cache already (the newest received or picked ones) and a picture glyph otherwise; the bytes are fetched on the tap.
- **TalkBack** reads a row as "<device>, <time>: <preview>. Double tap to copy.".
- **Debug builds** have `ClipPanelDebugReceiver` (shell only) for stand-in entries and states on the emulator.
- **Not done:** not tried on a real phone.

Tests: `ClipPanelTest.kt`, `FanContentTest.kt`, `BallGesturesTest.kt`, `test/android-app.test.js`.

## The bubble at the Mac's edge line

The owner's request (2026-12-24): when the computer receives a copy of another device, its edge line (the desktop window, [attention-desktop-window.md](attention-desktop-window.md)) shows a bubble as the phone's does; a click puts it into the field with the caret.

- **When it shows.** At the moment the engine writes another device's entry to this Mac's clipboard ("Writing to a Mac's clipboard"), and only while the desktop window runs, the app is on and this Mac shares, the switch is on, the screen is on and unlocked, this user's session is in front and the line's panel is closed. Otherwise nothing shows, then or later. A second entry replaces the bubble and starts its time again. This Mac's own copies never show, nor what is added on this Mac (its own page over a local address, `tcli clip set`: `quietly` in `services/shared-clipboard.js`). A text of only white space shows nothing.
- **How the window learns of it.** The window's tick (every 5 s) says `clips.active`; while it is true the window keeps one request open, `GET /api/attention/widget/clips?after=<seq>&wait=10`, which `services/clip-bubbles.js` answers as soon as the entry is written. So the bubble comes with the clipboard, not with the tick, and nothing polls faster; while the app is off there is no request. Only the first copy within 5 s after the app was turned on or the window started can be missed. The answer carries the entry's id, kind, preview (at most 60 characters, the Android rule), device name and, for a picture, the path of its file on this Mac, from which the window makes the thumbnail: no second request. After a lock or sleep the window asks anew where to go on from. Nothing of the content is logged.
- **Look.** A pill of 32 pt, at most 240 pt wide, 4 pt from the line's box on the screen side, centred on the line's height, inside the visible frame of the line's screen: the window's own material (`makeBackground`), always dark, with a light edge in the line's light colour; the symbol `doc.on.clipboard` and one line, or a 24 pt thumbnail and "Picture", and a small close mark. No device name; VoiceOver reads "Copied on <device>: <preview>. Click to paste or copy.". It follows the line and goes under the notice bubble while one shows.
- **Clicks.** It is a panel of its own with exactly the pill's size, so it takes clicks in both states of "Clicks pass through the line" and everything outside it reaches the app below. It never becomes key and never activates the window's app, so the app in front keeps the focus.
- **The click.** The engine writes the entry to the clipboard again through the helper, with the echo rule, and answers when it is there. Then the window looks for the focused element (Accessibility API): a text field, text area or combo box, or an element whose selected text can be set; password fields too. When there is one it posts Cmd+V, which replaces a selection. Cmd+V and not `kAXSelectedTextAttribute`: it carries pictures, runs the app's own paste, and web pages often accept the attribute without changing anything. "Pasted" shows for 1 s only when the caret, the selection or the length of the field was seen to change within 0.6 s; else "Copied" (no field, a refused paste, or one that cannot be confirmed, for example in a web terminal, where the text may still have arrived), or "Could not copy" when the clipboard was not written.
- **The permission.** Finding the field and sending the keys need macOS's Accessibility permission; watching the pointer needs none, so the window did not have it. The first click without it copies and shows one notice with "Open System Settings"; it is not explained again by itself. The row of the switch shows the state, with the same button on this Mac's own page. In the system's list the window is `t-attention-widget`. macOS ties the permission to the binary's signature, and the window is built on this Mac without a certificate: a binary built from changed sources has to be allowed again (remove the old entry and add it, when the switch there is on but has no effect). So the launcher keeps the binary over an update that did not change the window's sources.
- **How it goes.** After 6 s (the time with the pointer over it not counted), with a 100 ms fade; at once by the close mark, a sideways drag or a two-finger swipe of 24 pt, and when the screen locks or sleeps, the panel opens, or the switch goes off. It appears in 150 ms (fade and an 8 pt slide); with "Reduce motion" both are at once.
- **The switch.** "Show copies at the edge line" among the window's preferences (Plugin market, Desktop window, This device; `widget.clip-bubble` of `tcli settings`), on by default, kept on this Mac in `attention_widget_settings_v1`: it concerns an overlay of this computer's screen. It says when the window or the app is not running.
- **Not done:** no bubble for an entry that arrived while the screen was locked or asleep; no device name on the pill; an app that does not say which field has the focus (some Electron apps) only gets the copy. Not tried yet with a real pointer, the real clipboard and two devices.

Tests: `ClipBubbleTest.swift` (in the window's `--self-test`), `test/clip-bubbles.test.js`, `scripts/test-h5-attention-widget-browser.cjs`.

## The history panel on the Mac

A panel with the interaction of the open-source clipboard manager Maccy (MIT), over our own shared clipboard: what was copied on every device of the person, not a history of its own. The engine answers "The API of the panel"; the panel is native, in the desktop window (`widgets/macos`, "What was built" below).

**Where it lives.** In the T-Attention desktop window of a Mac (`widgets/macos`, AppKit; [attention-desktop-window.md](attention-desktop-window.md)): it runs all the time, registers global shortcuts without a permission, talks to this Mac's engine and already asks for the Accessibility permission for pasting. The panel is native and dark, in the window's material. It exists only while the Shared clipboard app is on. Its shortcut has a switch among the window's preferences (`clip_history`, "Clipboard history with Shift+Command+V", on by default, kept on this Mac; `widget.clip-history` of `tcli settings`).

**Opening and closing.** Shift+Command+V opens it at the pointer (top left corner at the pointer, moved to stay inside the visible frame of that screen), and closes it. The app in front stays in front and keeps its cursor: the panel takes the keyboard without activating the window's app. It closes on Escape (the first one closes, it does not clear the search), on a click outside, when another app takes the keyboard, and after copying or pasting; the search is dropped. With Shift+Command still held after opening, each further press of V moves the highlight one row down (wrapping); letting go of both then copies the highlighted row and closes. Letting go without a second press does nothing. It also closes when the screen locks or sleeps, and when its switch or the app goes off.

**Choosing an entry only copies it.** Return and a click copy it to this Mac's clipboard and close; the person pastes with Command+V. This is the main path and what the footer shows first. Option+Return and Option+click copy and paste, as an extra.

**The panel.** 450 pt wide; as high as its content, at most 70% of the screen's visible height and 640 pt; 8 pt corners, a light hairline edge. A search row (32 pt: magnifier, field "Type to search", a clear mark) that has the keyboard from the start. The pinned entries, a hairline, the history. A row is 24 pt, one line of 13 pt: a text cut in the middle with leading and trailing spaces as `·`, a line break as `⏎`, a tab as `⇥` (dim); a picture as a thumbnail up to 40 pt high and "Picture"; a 14 pt pin mark at the left of a pinned row, replaced by a check on the entry that is on this Mac's clipboard now; at the right, dim 11 pt, the device and the shortcut (`⌘1` to `⌘9` for the first nine of the history as shown, `⌘B` for a pinned one), always shown. The highlighted row has the system's selected tint; the pointer highlights a row; the matched part of a search is bold, and when the middle cut would hide it the row is cut so it stays visible. A footer (24 pt, 11 pt dim): "⏎ Copy   ⌥⏎ Paste   ⌥P Pin   ⌥⌫ Delete" ("Unpin" on a pinned row) and the number of entries; for 5 s after a delete "Deleted   ⌘Z Undo". A preview (a second panel of 360 pt to the right, or to the left without room) appears 1.5 s after a row is highlighted and at once with Command+Y, which also hides it (it comes back 1.5 s after the next change of the highlight): at most 10,000 characters monospaced 12 pt, or the picture, then "Copied on", "Copied" and for a picture its size. States: loading (three dim rows), "Nothing copied yet", "No matches", "T-Agent could not be reached" with "Try again", "Shared clipboard is off" with "Open its page". The footer is not shown while loading, unreachable or off.

| Key | Does |
| --- | --- |
| typing | filters by a case-insensitive part of the text; a picture never matches; the first row is highlighted |
| Down, Ctrl+N, Ctrl+J / Up, Ctrl+P, Ctrl+K | next / previous row, no wrap |
| Command+Down, Page Down / Command+Up, Page Up | last / first row |
| Return | copy the highlighted entry and close |
| Option+Return | copy, close and paste (Command+V) |
| Command+1 to 9 | copy that entry of the history and close |
| Option+1 to 9 | copy and paste it |
| Command+letter, Option+letter | the same for the pinned entry with that letter |
| Option+P | pin or unpin the highlighted entry |
| Option+Delete | delete it everywhere; Command+Z puts it back within 5 minutes |
| Option+Command+Delete | "Clear the history? Pinned entries stay. This cannot be undone." |
| Control+U | empty the search |
| Command+Y | show or hide the preview |
| Command+, | open the Shared clipboard page |
| Escape | close |

**Pins** are those of the shared history ("Pins"): the same on every device, shown first on the app's page too.

**Pasting** needs the Accessibility permission of the desktop window, the one the bubble uses. Without it the entry is copied, the panel stays open and its footer says "Copied. Allow pasting in System Settings" with "Open Settings".

**What was built.** `ClipHistory.swift` (the rules without a window: the answers, the shown rows, the marks and the cut in the middle, the keys, the places, hold and cycle), `ClipHistoryModel.swift` (the state, the requests and actions, the preview), `ClipHistoryViews.swift` (the panel and the preview, laid out from frames), `ClipHistoryKeys.swift` (the events). Choices made while building:

- The panel is a non-activating panel that may become key, as the pinned task panel is; the preview is a second panel that never takes the keyboard. Both are dark in both appearances.
- It reads `GET /` when it opens (the last list, kept in memory, shows at once), then holds `GET /changes`. The server's search is asked 200 ms after typing only when the loaded rows do not say everything (the history goes on, or a row is truncated); the loaded rows filter at once. More pages come when the end of the list is scrolled into view.
- The preview's picture and the thumbnails are made from the row's file (`image`); a text longer than the row is asked once for the preview. A picture's row is always 44 pt, a smaller thumbnail included.
- Option+Return posts Command+V to whatever has the keyboard after the panel has closed, without looking for a text field first (unlike the bubble): terminals and web editors often do not say which field has the focus. It needs the Accessibility permission.
- Option+Delete deletes the entry, as in Maccy and in the footer, so it does not delete a word in the search field (Control+U empties the field). Command+A, C, X, V and Z work in the field (this app has no Edit menu; Command+C or X with a pin of that letter copies the pin). While an input method composes, every key is its own.
- A second press of V reaches the window as the registered shortcut; only the modifiers are watched, by a local monitor of the panel's own events.
- The shortcut is registered while `clip_history`, the window's global shortcuts and the app are on; the tick says the app is on in `clips.app` (`clips.active` also depends on the bubble's switch). A registration the system refuses is reported once on stderr and tried again only after it was off.

Tests: `ClipHistoryTest.swift` (in the window's `--self-test`: the rules, and the panel offscreen against a stand-in for T-Agent); `--render-sample` draws `clip-*.png`. **Not tried:** the panel on screen with the real keyboard, pointer and clipboard, the shortcut's registration, an input method composing, VoiceOver, pasting into a real app, over a full-screen app and on a second display.

**Not taken from Maccy:** paste without formatting (entries are plain text and pictures), fuzzy and regular-expression search, sort orders, popup positions, the menu bar icon, ignore lists (one shared history with its own rules), and copying the search text on Return with no match. Control+letter is never a pin's shortcut, so Ctrl+N, P, J, K and U keep their meaning. Copying an entry does not move it in the history; a new pin goes to the end of the pinned group.

### The API of the panel

At `/api/attention/widget/history`, with the desktop window's credential as for every route of the window (`Authorization: Bearer <token>` from this machine; else 401 `WIDGET_TOKEN_INVALID`). JSON; errors `{ error, message }`; `Cache-Control: no-store`. Code: `routes/clip-panel.js`, `services/clip-panel.js`; test `test/clip-panel.test.js`. "Off" below means the app Shared clipboard is off: every route but the list and the changes then answers 409 `CLIPBOARD_OFF`. An id outside `[A-Za-z0-9_-]{1,100}`, or of no live entry, answers 404 `CLIPBOARD_NOT_FOUND`. Errors of any route: 500 `INTERNAL_ERROR`.

A **row**: `{ id, kind: "text" | "image", text, truncated, tail, snippet, pin, pinned_at, created_at, size, mime, device, source_kind: "engine" | "phone" | "web", image }`.

- `text`: the first 1,000 characters (empty for a picture). `truncated`: there is more; `tail` then holds the last 200 characters (else `""`), for the cut in the middle.
- `snippet`: with `q`, when the first match starts at character 200 or later: up to 200 characters starting 60 before the match; else `""`. Show it, cut at its start, so the match is visible.
- `pin`: the letter in lower case, or `""`; `pinned_at` ms or 0. `created_at` ms. `size` bytes.
- `device`: the name stored with the entry (an engine's name, a phone's name, "Web page", "TM1 (tcli)"); `source_kind` says which kind.
- `image`: for a picture the path of its file on this Mac (make the thumbnail, the preview and its pixel size from it), else `null`. A path without extension; the type is `mime`.

| Call | Parameters | Answer | Errors |
| --- | --- | --- | --- |
| `GET /` | `q` (part of the text, any case), `before` (the `created_at` of the last history row), `limit` (history rows, default 100, at most 200) | `{ enabled, share, state, seq, current, pins: [row], entries: [row], more, total, matched }`. `pins`: all pinned entries of the search, in the order of pinning, on every page. `entries`: the history without the pinned ones, newest first. `total`: all entries, pins included; `matched`: those of the search (= `total` without `q`). While off: `enabled: false`, empty lists, 0, `current: null` | none |
| `GET /changes` | `after` (the `seq` the panel has), `current` (the id it has, empty for none), `wait` (0 to 10 s) | `{ seq, current, enabled, share, state }`. Held until the history's number is not `after` or the entry on the clipboard is not `current`, else until `wait` ends; answers at once without `after` or `wait`. After a change, read `GET /` again | 400 `VALIDATION_FAILED` (bad `after`) |
| `GET /entries/:id` | | `{ entry: row, chars }`: `entry.text` is at most 10,000 characters, `entry.truncated` says there is more, `entry.tail` is `""`; `chars` is the whole length | 404, 409 |
| `GET /entries/:id/image` | | the picture's bytes with its type (the same file as `image`) | 404 (not a picture too), 409 |
| `POST /entries/:id/copy` | no body | `{ ok: true, current }`, sent when this Mac's clipboard holds the entry. No new entry is made (the echo rule) | 404, 409 `CLIPBOARD_OFF` (also while this Mac's sharing switch is off), 503 `CLIPBOARD_NOT_WRITTEN` |
| `PUT /entries/:id/pin` | `{ "pinned": true \| false }` | `{ entry: row, pins: [row] }` | 400 `VALIDATION_FAILED`, 404, 409 `CLIPBOARD_PIN_LIMIT`, 409 `CLIPBOARD_OFF` |
| `DELETE /entries/:id` | | `{ ok: true, undo: { kind: "clipboard", deleted_at, expires_at, window_ms } }` (times ISO 8601) | 404, 409 |
| `POST /entries/:id/restore` | no body | `{ entry: row }` | 404 `DELETE_NOT_UNDOABLE`, 410 `UNDO_EXPIRED`, 409 `CLIPBOARD_OFF` |
| `DELETE /?keep=pins` | `keep=pins` is required | `{ ok: true, removed }`: clears the unpinned entries on every device, no Undo | 400 `VALIDATION_FAILED`, 409 |

- `current`: the id of the entry that is on this Mac's clipboard now (the last one this Mac copied or the engine wrote, while it is a live entry), else `null`. It is kept in memory: `null` after a restart until the next copy, and while this Mac's sharing is off. A copy the engine cannot see (files in Finder) does not clear it.
- `enabled`: the app is on; `share`: this Mac's switch; `state`: the watcher's state ("The Mac helper"). With `share` false the list is shown but a copy is refused.
- The preference: `prefs.clip_history` of the tick (boolean, default true). The engine does not check it on these routes; the window registers the shortcut while it is true, its global shortcuts are on and the tick's `clips.app` (the app Shared clipboard is on; an older engine sends none) is true.
- Opening the app's page (Command+, and "Open its page"): the page address `<base>/?clipboard=1` (handled by `lib/own-link.js`), opened like the window opens its other pages.
- Paging: ask with `before` while `more` is true. A search is a new `GET /` with `q`.

## tcli

`tcli clip list|get|set|rm|restore|pin|unpin|clear` ("tcli clip" in [tcli.md](tcli.md)), relay `/api/tcli/clip` (terminal credential, this machine only).

- `rm <id>...` (`POST /clip/remove { ids }`) and `rm --text <text>|-` (`POST /clip/remove-text { text, yes }`) call the store's delete of the page for each entry, so the tombstones reach the other engines by the same pull and poke, and each keeps its Undo record. The ids travel in the body: an empty or dot id in a path would reach the route that clears everything.
- By text means the whole text of a live text entry, one trailing newline aside on both sides: never a part of a text, never an image. Without `--yes` it only counts. At most 500 entries in one call.
- `restore <id>...` (`POST /clip/restore { ids }`) is the page's Undo: only within its window of 5 minutes, on the engine that removed the entry.
- Like `list`, `get` and `clear`, these work while the app is off (only `set` is refused then).
- `list` shows the pinned entries first, marked `pin <letter>`; `pin <id>` and `unpin <id>` (`PUT /clip/:id/pin`); `clear --yes --keep-pins` (`DELETE /clip?keep=pins`).
