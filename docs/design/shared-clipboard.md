# Shared clipboard

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Text and images copied on one of the person's devices are on the others (the owner's request, 2026-12-22, T-Attention task 460). App `clipboard` ("Shared clipboard"), default **off**. Phase 1 (this text): the Mac engines, the web page and the protocol of the Android app. Phase 2 (not built): the Android app itself. This is not the terminals' OSC 52 copy ("Clipboard (OSC 52)" in [terminals.md](terminals.md)), which stays as it is.

## The gate for new features, answered

1. **Core or app?** App: T-Agent is usable without it. Registry entry `clipboard`, screen `lazy` (`ClipboardApp.jsx`), platforms `web` (the Android screen is phase 2 and adds `android`).
2. **A pinned place?** None by code; `pinnable: true`.
3. **Where are its settings?** Its own app page `app:clipboard` (part `clipboard`): the per-device switches.

Default off (it reads the clipboard), tcli group `clip`, test area `clipboard`, no page-time surface.

## Who does what

- **Every engine** keeps the whole history: its database and `<data home>/clipboard/` (images). The main engine is one of them; it is the engine the phone talks to (the app's routes are main-engine only). The history is **shared** state, company computers included, because the owner wants K01 in it.
- **A Mac engine** also watches its system clipboard and writes to it, while the app is on and the switch "Share this device's clipboard" is on.
- **Any other engine** keeps and syncs the history; its page says that its clipboard is not shared (not a Mac).
- **The web page** shows the history, copies an entry to the browser's clipboard, and adds the browser's clipboard with one button (or a paste on the app's page). A browser cannot watch a clipboard by itself.
- **The phone** (phase 2) receives by long poll and sends with one tap.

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
| `sync_seq` | this database's change number (local, never sent) |

A copy of files (Finder) is not an entry. Content that equals the newest entry, made less than 60 s before, is not added again (Apple's Universal Clipboard brings the same copy to a second Mac). The history is kept without a limit of age.

**Privacy.** Everything that is copied is kept, passwords from password managers included (the owner's choice). The ways out: delete one entry (with Undo), "Clear all" (asks first, cannot be undone), and the switch of a device.

## Merge rule (nothing is lost)

- Entries are a **union by id**: two engines that copy at the same time give two entries.
- For one id the later `updated_at` wins; at a tie a tombstone wins; then the greater `updated_by`. Only delete and restore change an entry.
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

`services/clipboard-sync.js`, `routes/clipboard-sync.js`; capability `clipboard:sync`; link tokens only; pages and image pieces travel in the settings sync's AES-256-GCM envelopes (HKDF info `t-agent clipboard v1`). **Pull and poke:** an engine asks each online peer for the rows after the highest change number it has from it (`POST /v1/clipboard/pull`), fetches the images it lacks in pieces of 1 MB (`POST /v1/clipboard/blob`), then applies. After a local change it sends `POST /v1/clipboard/poke` to its peers, which pull at once (150 ms debounce), so a copy arrives in about a second. A peer that applied something pokes its own peers. A round also runs at the start, when a link comes online and every 60 s. `GET /v1/clipboard/status` and `PUT /v1/clipboard/device` serve the list of devices. Sync and watcher run only while the app is on.

## The API of the page and the Android app

Mounted at `/api/clipboard` (the page) and `/api/android-app/clipboard` (the app: its login cookie, `X-Requested-With: XMLHttpRequest` on writes, user agent `T-AgentAndroid/…`; main engine only, 409 `APP_MAIN_ENGINE_ONLY`). JSON; errors `{ error, message }`.

| Call | Answer |
| --- | --- |
| `GET /?q=&before=&limit=` | `{ entries, more, seq, device: { state, share, error }, limits: { text_bytes, image_bytes }, enabled }`, newest first; `before` is a `created_at` |
| `GET /changes?after=<seq>&wait=<0-25>` | long poll: `{ seq, entries, cleared_at, enabled }` with the entries (tombstones included) changed after `seq`; `reset: true` when `after` is beyond the engine's numbers (read the list again) |
| `GET /entries/:id` | the entry with its whole text |
| `GET /entries/:id/image` | the image bytes |
| `POST /` | `{ kind: 'text', text }` or `{ kind: 'image', mime, data (base64) }`, with `source: { kind: 'phone'\|'web', name }` -> `{ entry, added }`. A phone's id is the header `X-TA-Device`. 409 `CLIPBOARD_OFF`, 413 `CLIPBOARD_TOO_LARGE`, 400 `CLIPBOARD_INVALID` |
| `DELETE /entries/:id` | `{ ok, undo }`; `POST /entries/:id/restore` -> `{ entry }` |
| `DELETE /` | clear all: `{ ok, removed }` |
| `GET /devices` | `{ devices: [{ instance_id, name, self, online, supported, share, state }] }` |
| `PUT /devices/:instanceId` | `{ share }` -> the same list |

An entry in an answer: `{ id, kind, text, truncated, mime, size, created_at, updated_at, deleted, source: { kind, id, name } }`. `text` is cut after 64 KB in lists and changes (`truncated: true`; fetch the entry). A phone follows: keep `seq`, ask `/changes` again and again, put the newest live entry that is not its own on the clipboard when it is at most 10 minutes old.

## tcli

`tcli clip list|get|set|clear` ("tcli clip" in [tcli.md](tcli.md)), relay `/api/tcli/clip` (terminal credential, this machine only).
