# Browser recording: early actions

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Early actions in a recording: what starts the page recorder (the browser's commit report with the document id, the debugger, join, start), the `recorder` item that says from when a document is covered, `open --record` waiting for the recorder, the gap tests.

How a recording of the Chrome extension (`extensions/chrome/`) keeps what the person does in the first moments of a page. The rest of "Recording" (options, sources, filters, the tabs a page opens, pictures) is in `docs/design/browser-extension.md`.

## Early actions

The owner's report: "the browser page is already open but the session recording is not ready yet, and actions in this period are not captured". A recording has two halves: the debugger (network, console) and the page recorder (`installRecorder` of `page.js`: clicks, input, change, submit, keys, DOM changes), a script in the extension's isolated world of the tab's top document. The page recorder is the half that missed actions, because a document is usable (painted, clickable, typeable) long before it is complete, and the recorder was only in when something told the worker to put it there.

**Causes found with tests** (real headless Chromium, `extensions/chrome/test/recording-gap-*.test.cjs`):

- `record.start` on a tab that is still loading called `chrome.scripting.executeScript` without `injectImmediately`. Chrome then waits for the document to finish: on a page whose subresource is held for 3.5 s, the recorder came 3.5 s late, and the person's click and typing in that time were lost (`startRecording` in `background.js`).
- A tab the recorded page opens (`target="_blank"`, `window.open`) got its page recorder only from the debugger's `Page.frameNavigated` / `Page.domContentEventFired` (the debugger attaches asynchronously, so the commit event can be missed), from one install right after the attach (only when the tab's address is scriptable by then) and from `status === 'complete'`. With the event missed, a heavy page had no recorder until it was complete. In the test the recorder came 85 to 230 ms after the document's response, and a click in that time was lost.
- Every path used `executeScript` on "the tab", not on one document, so an injection that raced with a navigation could land in the document that was going away.

**What starts the page recorder now** (all call the same `installRecorder`, which is idempotent per document and recording, so a second path changes nothing and writes no second item):

1. `chrome.webNavigation.onCommitted` for a main frame of a recorded tab (owned or handed, scriptable address): `ensureRecorder` injects into exactly the committed document (`target.documentIds`, `injectImmediately`), and tries again every 100 ms (8 times) when the tab has no document to script yet. It needs no debugger, so it covers the tabs a recorded page opens and the tabs where the debugger could not attach.
2. The debugger's commit and DOMContentLoaded events (as before), and `status === 'complete'` (as before, the last net).
3. `join` (a tab a recorded tab opened): at once, when the tab already has a scriptable document, without waiting for the attach; again after the attach.
4. `startRecording` (`record.start`, and `tabs.open` with `record`): immediately.
5. `onReplaced` (a prerendered page activated under a new tab id): as before.

Nothing is injected into a tab that no recording knows, a sub frame, or a page that cannot be scripted. No permission was added (`webNavigation` and `<all_urls>` were there). A paused tab (the gate, site crossing) is treated as before: its items are dropped by `item()` (`gate.mutes`), the recorder item too.

**The window that stays.** Nothing can run in a document before the browser has committed it and the worker has been told, and the first page script may already have run. The measured time from the response of the document to the recorder listening is 25 to 230 ms on this machine (before the fix: 40 to 230 ms, and seconds in the cases above). So the recording says what it covers: when the recorder starts it sends one item

`{ kind: 'recorder', at, url, ready_state, document_at, via? }`

per document: `at` is the moment the recorder was listening (milliseconds since epoch), `document_at` the moment the document's response started (`performance.timeOrigin + responseStart`, the nearest the page can tell to the commit), `ready_state` the document's state then, `via` the path that got in first (`start`, `open`, `join`, `commit`, `debugger`, `dom`, `complete`). Actions of that document before `at` are not in the recording. The item has no `source` (so it counts as the person's in `--source`; filter it with `--kind recorder`). Older recordings have none; readers must not require it.

**`open --record` waits for the recorder.** `tabs.open` with `record` answers after the first document committed and `ensureRecorder` confirmed the recorder in it, waiting at most 3000 ms (`RECORDER_WAIT_MS`). The answer adds `recorder: { ready: true, ready_state }`, or `recorder: { ready: false, reason: 'not confirmed within 3000 ms' }` (the recording still runs). tcli prints, after the "Recording ... from the first load" line, "The page recorder was not confirmed in the page yet: tell the person to wait a moment ...". An extension without the field prints nothing extra.

**Not covered.** A worker restart ends the recording in the worker (`recordings` is in memory; the keep-alive of the web socket makes it rare), and page recorders then send items nobody takes. The back/forward cache restores the page with its recorder in it. A document that commits in a tab that is not yet joined or not yet recording (the first document of `record.start` when the person acted before the command arrived) is outside any recording.

**Tests.** `recording-gap-open.test.cjs` (open --record, own window, `record.start` while loading, `target=_blank`, `window.open`) and `recording-gap-nav.test.cjs` (link click, `location.assign`, redirect chain, form submit), each with a page that paints at once and holds a script (DOMContentLoaded and load late) or an image (load late) for 3.5 s; the person is real input (CDP mouse and keyboard): a click as soon as the button exists (kept when the recorder was listening before it began, and the `recorder` item says when) and typing 300 ms later (must always be kept). `record-window.test.cjs` covers `onCommitted` with `documentIds` in a tab with no debugger, nothing for other tabs, and the bounded wait of `open --record`.

## Keyboard input, frames and marks (1.4.0)

The reports of the owner's other computer: an agent was taught a task in an online document editor and the recording kept the clicks but not what the person typed. Checked in the code before the change:

- **The recorder listened on the top document only.** The editor's input target is a contentEditable body in a same-origin iframe, so no event reached the recorder. The recorder now also watches same-origin iframes (at the start, on `load`, when one is added, every 500 ms as a net), records `keydown`, `beforeinput`/`input`, `paste` and `compositionend`, and puts `target.frame { url, selector }` on an item from a frame. The details, the item shapes and the limits are in "Keyboard input in recordings, and marks (1.4.0)" in `docs/design/browser-extension.md`.
- **Typed text is added up.** Characters typed into an editor become one `input` item with `text` (not one item per key): after 400 ms without typing, at 500 characters, before any other item and at the stop. The key is `text` because `redact.js` handles `data` as a body.
- **Marks.** `tcli browser record mark "<text>"` and the side panel's "Mark this step" add `{ kind: 'mark', text, source }` to a running recording, so a person or an agent can say what the next actions are for. `workflow make` starts a step at every mark and uses its text as the step's `note` ("Making one from a recording" in `docs/design/browser-workflows.md`). Note: `record items --type` filters CDP resource types of network items, not item kinds; marks are `--kind mark`.
- **A picture when a menu appears.** With `--frames`, a `dom` item whose `appeared` has a menu, listbox, menu item or dialog gets a picture (see "Pictures of a recording"): the menu is what the next click will aim at, and the 400 ms picture after a click comes too late for a menu that closes on the click.
- **What stayed.** Password fields are never recorded, secret-named fields keep `<redacted:N>`, the size limits and every existing item shape are as before; a new kind or field is announced by a feature name (`record.input`, `record.mark`, `record.menu_frames`).
- **Not covered.** A cross-origin iframe cannot be read from the page recorder (the browser forbids it) and stays unseen; an editor that draws text on a canvas and takes input through a hidden field of another origin is recorded only by its clicks. A closed shadow root is not entered.
