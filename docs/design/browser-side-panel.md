# Browser side panel

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The extension's side panel, popup, options page and the in-page pill and frame (extension 1.1.0, Release 1 of "task side panel and authorization by session and site"). The worker side (the gate, the states, the messages) is in `docs/design/browser-permissions.md`; this file is the pages the person sees. The files are `extensions/chrome/sidepanel.html` / `sidepanel.js` / `sidepanel.css`, `popup.html` / `popup.js`, `options.html` / `options.js`, `ui.css` (shared) and `overlay.js`.

## Look and tokens

The extension's pages are plain HTML (no build step, no framework), light, and keep the popup's surface from before: background `#f5f7fa`, text `#243444`, white cards with a `#dde3ea` line, MD2 blue `#1565c0` as the one accent. They follow Material Design 2 in the extension's own way: an 8px grid, 8px corners on cards, notes and buttons, sentence-case buttons without elevation, the dismissive button first, buttons at least 36px high (the main ones 40 to 44px). The tokens are CSS variables in `ui.css` (`--primary`, `--warn`, `--error`, the "bg" tints), so the popup, the options page and the panel read from one place. The panel is 360px wide with a 48px header. Icons are inline SVG on the 24 grid (1.5 stroke, round caps, `currentColor`), written into `sidepanel.js`; every icon-only button has an English `aria-label` and the same `title`. The pages are English only (no translation layer; the steps are kept as `{ key, args }` in the worker so a locale layer can be added later).

Agent icons are letter tiles (C for Claude, X for Codex, O for OpenCode, the first letter of the name for another agent): placeholders as drawn; T-Agent's real agent icons live in the page bundle and are not copied here.

## Panel states

The panel connects with `chrome.runtime.connect({ name: 'tagent-panel' })`, sends `panel.hello { window_id }` and draws every `panel.state` the worker posts (the shape is section 3.10 of the plan; the constants are in `wire.js`). It keeps no state of its own except: which tab's view is open (the active tab's, or one opened from the list), the text of the search field, which session row is chosen, and the note of the last refused message. Everything else is drawn from the state, so a worker restart (the port closes; the panel connects again after one second) loses nothing. An unchanged state draws nothing; a new state rebuilds the view and puts the focus, the caret and the scroll position back.

All text from a page, a step or a session (title, site, session name, step text) goes in with `textContent` or `setAttribute`, never as HTML (`test/sidepanel.test.cjs` feeds `<img onerror>` as a title, a session name and a step).

| Frame | When | What it shows | Buttons, in order |
| --- | --- | --- | --- |
| Needs pairing / not connected | `connection.status` is not `connected` | one line (role `status`) and the way out | Pair / settings |
| No page | `tab` is `null` | "No page is open in this window" | none |
| Page that cannot be controlled | `tab.scriptable` is false | one sentence | none |
| A1, yours | `tab.kind` `yours`, sessions ready | tab card (chip "Yours"), the intro, "Hand this page to a session", the session rows, the search | Hand over this page |
| A1, empty | sessions ready, none | "No agent session is running", the way to start one, "Connected to T-Agent on T01" | Open T-Agent, Check again |
| A1, loading / error | `sessions.status` `idle` / `loading` / `error` | a status line, or "Could not load the agent sessions." | Try again |
| Legacy, yours | `connection.legacy` (an older server) | the amber note "… too old for the side panel and session permissions …" | Hand over this page (the old `handover` message, any session) |
| A2, idle | handed, `state` `idle` | "Handed to" card (session, "Allowed on acme.example and its subdomains"), the note "Idle. …", recent steps | Take back this page |
| A3, working | `working` or `waiting` | the card "Working · step N" with the current step and the queue line, the steps | Stop, Take back this page |
| A3, stopped | `stopped` | the red note with what the Stop did, the last steps | Take back, Resume, the link "Interrupt the session's turn too" |
| A4, owned | `tab.kind` `owned` | the same activity view, the line about the window and the automatic closing | Stop, Close tab, Show this tab (stopped: Close tab, Resume, Interrupt link) |
| B2, crossing | `tab.crossing` | the amber note, Was / Now, what the pause means | Take back this page, Go back to {site}, Allow once, Allow for this handover |
| Legacy, handed | `tab.kind` `unbound` | "Not bound to a session." with the explanation | Take back this page |
| A5, all tabs | the list button of the header | sections "Handed to a session (N)", "Opened by sessions (N)", "Stopped (N)"; each row: title, state chip, agent, session, site | per row: Stop / Review / Take back and Resume; a row opens that tab's view; Stop all (N working) |

Rules that are not obvious from the table:

- **The session list** is a `radiogroup` of `role="radio"` rows (roving `tabindex`; the arrow keys, Home and End move the choice and the focus, Space and Enter choose). The first row is preselected (the worker orders the list: the session that used the browser last first). The line "Used the browser 2 min ago" comes from `last_browser_at`. With **more than 6 sessions** a search field shows and only 4 rows with "N more. Type to search."; a search filters by task title, session name, agent and engine, shows up to 6 matches and chooses the first match; no match gives "No session matches" and disables the button. With 6 or fewer there is no field. The panel only ever sends a session the list contains; the worker checks it again.
- **Hand over** sends `panel.handover { tab_id, session_key, mode }` with `mode` from `prefs.default_mode` (`'ask'` while nothing else is set). Release 1 has no mode choice: the A1 block "When it acts on this page" and the A2 line "Asks before risky actions · Change" of the design are Release 2 and are not drawn.
- **The header**: the logo tile, the title, "All T-Agent tabs" with a badge (`counts.tabs`, hidden at 0), "Settings" (opens the options page), "Close side panel". In the list view and in a tab opened from it the first button is Back instead of the logo and the list button is not drawn (a small difference from the drawing, where the list view repeated the list button).
- **Steps** are `state.tab.steps` newest first, at most 10: time (24 hour, local), text, a spinner for `running`, and a chip: Running (blue), Done (green), Failed (red), Cancelled (grey), Refused and Waiting (amber). The head card shows `current` (or the last step, without the spinner, when nothing runs); "Working · step N" uses `step_no`.
- **Stop** and the other buttons only send their message (`panel.stop`, `panel.resume`, `panel.takeback`, `panel.stop_all`, `panel.interrupt`, `panel.crossing { answer }`, `panel.close_tab`, `panel.show_tab`, `panel.open_tagent`, `panel.sessions { refresh }`, `panel.tab`); the answer of the worker is the next state. A refusal (`{ error: 'CODE: message' }`) shows its message in a red note (`role="alert"`) at the top until the next action. "Interrupt sent" replaces the link after the worker accepted the request.
- **The crossing question** is the `site` approval of the plan (3.7) without `tab_id`: Was is `from.url`, Now is `to.url` (schemes cut). When `cause` is `agent` (the session asked for the address and the tab did not move) the headline is "{name} wants to go to {site}.", Now becomes "Wanted" and "Go back" becomes "Stay on {site}".
- **The state note** is `role="status"`. The panel works with the keyboard alone: every action is a real `button`, the tab order is the reading order.
- **The shortcut line** ("Stop from anywhere in the browser: Alt Shift S") comes from `state.shortcut`; no shortcut, no line.

## The popup

Two forms, chosen by `popup.state` (`server_name`, `legacy`, `kind`, `side_panel`):

- **A server with the side panel** (`side_panel` and not `legacy`): "Connected to T-Agent on T01", "Open side panel" (primary; `chrome.sidePanel.open({ windowId })` then `window.close()`), "Let T-Agent use this tab" (outlined; it opens the panel, where the session is picked), "Pair / settings", and the hint "Handing over is done in the side panel, where you pick the session." A handed tab shows "Take back" instead (the `takeback` message).
- **An older server** (`legacy`): the amber note "T01 is too old for the side panel and session permissions. Handing over works as before: any session can use the tab. Update T-Agent to bind it to one session.", "Open side panel" disabled, and "Let T-Agent use this tab" is today's hand-over (`handover { tab_id }`).

The options page keeps the pairing form and adds, under it, the line "Stop from anywhere in the browser: Alt Shift S" with "Change in Chrome" (`chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })`). The keys come from `chrome.commands.getAll()` (command `stop-session`). The permissions block and the saved rules are Release 2.

## The pill and the frame

`paintOverlay(state)` in `overlay.js` is serialised by `chrome.scripting.executeScript`, so it is one self-contained function (no imports, no outer names; `test/overlay.test.cjs` hands it to `page.evaluate`, which serialises it the same way). `state` is `{ mode: 'work' | 'wait' | 'stopped' | 'none', session_name, shortcut, avoid, ring, hidden }`.

- One host `div[data-tagent-overlay="pill"]` on the document element (the value tells it from the annotation boxes of `shot --annotate`, which use the same attribute with an empty value), `position: fixed; inset: 0; z-index: 2147483647; pointer-events: none`, set with `!important` inline so the page's styles cannot hide it. Its shadow root is **closed**, so the page cannot read the pill or reach its button.
- The frame: 3px, steady (no animation, so reduced motion needs no special case). Blue `#1e88e5` while working, orange `#ef6c00` while waiting, red `#c62828` for 2 seconds after a Stop (measured from the first paint of the stopped mode; a repaint does not restart it), then none; the pill stays.
- The pill: 36px high, 14px above the bottom edge, centred. Working: dark `#243444`, the button "Stop" (`pill.stop`); waiting: `#8a4b00`, "Review" (`pill.review`: opens the side panel for that window; the click is the gesture `chrome.sidePanel.open` needs); stopped: `#7f1d1d`, "Resume" (`pill.resume`). The three messages go to the worker, which acts on `sender.tab.id` only.
- The button is the only thing that takes the pointer (`pointer-events: auto`; the pill itself takes none) and acts only on a **trusted** click, so a click a page script dispatches is ignored. It is a real `button` (Tab and Enter work). The tooltip is "Stop this session (Alt+Shift+S)" with the shortcut from the state (waiting: "Open the T-Agent side panel"; stopped: "Let this session use the page again").
- Screen readers: the pill is `role="region"` named "T-Agent" and holds a polite live text `T-Agent: {name} is working in this page` (waiting: "is waiting for you"; stopped: "is stopped"). The texts are set only when they change, so a repeated paint announces nothing.
- Position: centred; at the bottom-left when an interactive element of the page (a link, button, field, `[role]` control, `tabindex`, `[onclick]`, or anything with a pointer cursor) is under the centred place (5 x 2 sample points); re-evaluated (one measurement per animation frame) on scroll and resize. The pointer is not a reason to move it (the design's note says "or the pointer is", but a pill that runs from the pointer cannot be clicked; the person's pointer on it is the person reaching for its button). 80px higher while `state.avoid` (the rectangle of the target of the next click or hover, `{ x, y, w, h }` as `page.js` measures it, or a DOMRect-like `{ left, top, width, height }`) intersects the pill.
- `@media print` hides the host. `hidden: true` hides it for the moment of a screenshot of the page. `mode: 'none'` removes the host and every listener; a second call with a state updates the same elements in place (`window.__tagentOverlay` in the isolated world holds them). If the page replaces its document element, the next paint builds the host again.
- The ring around a target is Release 2: `ring` is accepted and ignored.

## Tests

- `extensions/chrome/test/sidepanel.test.cjs` loads the panel, the popup and the options page in headless Chromium through a small local HTTP server with a stubbed `window.chrome` (a `runtime.connect` port the test drives, `runtime.sendMessage` recording every call). It feeds one state per frame and checks texts, buttons and their order, disabled states, the search rule, keyboard use, the `<img onerror>` title, and every message each button sends. With `TA_PANEL_SHOTS=<folder>` it also writes one 360 x 830 screenshot per frame (popup and options at their own size).
- `extensions/chrome/test/overlay.test.cjs` runs `paintOverlay` in a fixture page: the three states, the move away from a control and from the pointer, `avoid`, print, the button's messages, an untrusted click, the in-place repaint, removal.
- Run both with `CHROME_PATH=<headless shell> node --test extensions/chrome/test/sidepanel.test.cjs extensions/chrome/test/overlay.test.cjs`; they skip when no Chromium is available.

## Limits and known differences

- The A1 and A2 frames have no mode elements (Release 2). The panel never shows the sessions of another engine: the list is what the worker's `sessions.list` returns (the paired engine's sessions).
- The pill's own position logic cannot see a control inside a cross-origin frame; there only the pointer and `avoid` apply.
- `overlay.js` uses `data-tagent-overlay="pill"`; `page.js` removes every `[data-tagent-overlay]` before it draws or clears the annotation boxes of `shot --annotate`, which also removes the pill until the next paint (the worker repaints on the next change of the state).
