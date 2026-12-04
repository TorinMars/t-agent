# Floating notices (Toast)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## In-app notices

The messages of the page (`ui.notify`, `ui.notifyEvent`) follow the platform's notification look, not the MD2 snackbar: iOS-like banners and capsules on a phone, cards at the top right on a computer (the user's request, 2026-12-01; recorded in "Material Theming choices" of `AGENTS.md`). The code is `scripts/h5-shell/Notice.jsx` (drawn at start, the part of the page with the `notices`, `input` and `pane` keys), the list logic and the timers are in `scripts/h5-shell/notices-model.mjs` (pure, tested in `test/notices-model.test.js`), and the material is `theme.notices` in `scripts/h5-shell/theme.mjs`. Test: `scripts/test-h5-notices-browser.cjs`.

### Two shapes

- **Event**: something that happened elsewhere. A T-Attention reminder of any status (needs you, review, due now, failed), a task or session offered from another device, a change that was not sent, a link or a start that finished while the person was elsewhere. It has an icon tile, a title, a body, a time and `open` (what a tap opens). A banner on a phone, a card on a computer.
- **Feedback**: the answer to what the person just did (saved, copied, done with Undo, an error of an action). A capsule, at the top centre on both layouts.
- A call is feedback by default. The caller marks an event: `ui.notify(message, type, { event: { title, kind, time, open }, ...options })`, or the same spelled `ui.notifyEvent({ title, message, type, kind, time, open, actions, ms })` (`message` is the body, `title` the first line: "<Status> · <name>"). `kind` picks the icon tile: `attention` (default; the T-Attention icon on the `notice` colour), `session` (the terminal icon), `link`, `device` (sync), `update` (download); the last four on a grey tile. `time` is a time in ms (default now): "now", "N min ago", then the clock time. `open` is called by a tap or click and the notice leaves; an event without `open` opens (phone) or closes (computer) on a tap.
- Which callers are events: `remind()` in `attention-feed.mjs` (every reminder, including the due one with Open / Later / Done), the "Not sent to <engine>" warning of a change that was made elsewhere meanwhile (same file), "This task was archived on another device" (`h5.js`), the "Continue <session>" offer of another device (`h5.js`; Open) and "VS Code is ready on <engine>" (`VscodeLaunch.jsx`; Open). Every other call stays feedback, among them "Updated to v<version>" after an update (`UpdatedNotice.jsx`, a success capsule with the action "What's new" that opens the details; it replaced a dialog with an OK button that cost 85 presses in 16 days).

### The store

- `ui.get().notices`: every live notice, oldest first; `ui.get().notice`: the newest (for readers of the old single notice). A record: `{ id, shape: 'event' | 'feedback', type: 'info' | 'success' | 'warning' | 'error', message, actions: [{ label, run }], action (the first), ms, at, lead, detail, close }` and for an event `title`, `kind`, `time`, `open`. `ui.notify` returns the id; `ui.dismissNotice(id)` takes one back (the VS Code launcher's "Starting…"); `ui.clearNotices()`. A record also has `key` (see "Notices that go away by themselves").
- Joining the list (`addNotice`): a newer feedback replaces an older one (so the same text restarts its timer); an error is replaced only by a newer error, and another feedback never takes an error away; an event with the same title, text and kind replaces the earlier one; at most 30 events are kept.
- `window.notify` and `window.Toast` (older scripts) call `ui.notify` and are feedback. `public/js/toast.js` is only the fallback before the shell has drawn (it is loaded by `h5.html` alone and has no styles of its own); it was left as it is.
- A column pane draws no notice: its `ui.notify` posts `notice` (and `notice-gone`) to the top page, which draws it (one place); a tap on an action posts `notice-action` back and runs the function in the pane (`pane.mjs`, `columns.mjs` `readNotice`, `Columns.jsx`). An event with `open` from a pane is shown without `open`.

### Notices that go away by themselves

An error stays until the person closes it, which is right for the error of an action they took (a failed save). A notice that describes a STATE that then ends ("Not sent: the terminal is not connected") must not outlive it. A call may carry `key` (a string, at most 200 characters, naming the condition: `terminal-offline:<engine instance id>|<task>|<terminal>`):

- A new notice with the key of a live one replaces it (any shape or type), so a repeated condition is one notice.
- `ui.dismissNotices(match)` takes back every live notice whose key matches and returns how many went; `match` is a key (exact) or a function of the key (`key => key.startsWith('terminal-offline:')`). A notice without a key never matches. It is immediate (no exit animation). In a column pane it posts `notice-gone` for each matching id it sent (`notice` carries the key too, `columns.mjs` `readNotice`), so the top page takes them back.
- Pure logic: `removeKeys` / `keyMatcher` in `notices-model.mjs`, tested in `test/notices-model.test.js`.
- Never key the error of an action the person took.

Keyed notices and when each is taken back:

| Key | Notice | Taken back |
| --- | --- | --- |
| `terminal-offline:<instance>\|<task>\|<terminal>` | "Not sent: the terminal is not connected" (a send, Insert command, Insert path), "The original terminal is not connected. Reconnect and retry" (`h5.js` `notSent`) | when that terminal's socket opens again (`ws.onopen`), when another session is shown (`hideShown`) or the shown one is disposed (`disposeSession`) |
| `upload-oss-config` | "Could not read OSS settings. Check the connection and retry" (`h5.js` `runUpload`) | when the next upload reads them |
| `attention-runs:<item key>` | "Could not read the runs" of a background refresh of a task's run list (`AttentionRuns.jsx`) | when a later read of that list succeeds, the task goes offline, or its panel closes |
| `browser-request:<engine instance id>\|<request id>` | a browser request that waits for the person ("Browser requests" in [page-attention.md](page-attention.md); `startBrowserRequests` in `attention-browser-requests.mjs`) | when the request leaves the activity snapshot, when its answer succeeds (the notice goes at once) or the person closes it |

Not keyed because no such notice exists: an engine or a linked device that is offline and the T-Attention stream are shown inline (the list state, the device tag, the lost-connection banner of the terminal), not as a floating notice. "Could not read the runs" after "Show more" is an action of the person and stays.

### Phone (touch input)

**Below the app bar of a full-screen layer** (`layerBar` and `useLayerBar` in `Notice.jsx`; the same rule on a computer): while a full-screen dialog or a top sheet with an app bar is open (Settings, the T-Attention edit view, Learn, the viewers, the copy view), the banners, the cards and the capsules start 8px below the bottom of that bar instead of at their usual place (a card never goes above its usual 64px), so an error that stays never covers the close button. One rule for every layer, read from the page: the topmost open modal whose paper is `.MuiDialog-paperFullScreen` or `.MuiDrawer-paperAnchorTop`, and its `.MuiAppBar-root` or an element marked `data-layer-bar` (the floating close of the picture viewer). It is observed, not polled: a MutationObserver on `<body>` (a modal root is added or removed) and on each modal root (its content mounts a moment later), a ResizeObserver on the bar and its parent, `transitionend` / `animationend`, and the window resize. Each change is measured in the observer callback, before the next paint, and written to the custom property `--h5-notice-bar` of the notices container, which the notices' `top` uses (`max(usual, var(--h5-notice-bar) + 8px)`), so a layer that opens after a notice never shows a frame of the notice over its bar. The observers run whenever the top page is shown, so a notice that arrives over a layer starts below its bar. Without MutationObserver or ResizeObserver a 250 ms poll is the fallback. The containers carry `data-below-bar="true"` meanwhile. Test: `scripts/test-h5-notices-browser.cjs` (Settings and Learn on a phone; the copy view on a computer, with a per-frame watcher).

**The container** (`noticeHost` in `Notice.jsx`): the notices are drawn into `<div id="h5-notices-host">` appended to `<body>`, outside `#h5-root`, through a portal (the React context and theme go with it). MUI marks every other child of `<body>` `aria-hidden="true"` while a modal is open (`ModalManager`), which silenced a notice that appeared over a dialog; MUI has no marker for "leave this alone", so the container removes the attribute again in a MutationObserver callback (a microtask), and the notices stay in the accessibility tree: `role="alert"` for an error and `role="status"` for the rest, announced once, focus never taken. Its z-index (the snackbar level) is above the dialogs.

- Banner: slides down from the top under the safe area, 8px side margins, 22px corners, the blurred material (a translucent surface with `backdrop-filter`, a solid fallback where blur is not supported), a 38px icon tile, the title in semibold, up to two lines of body, the time at the right.
- A tap opens what it is about. A swipe up dismisses. A pull down or a long press (450 ms) expands it: the whole text (about 6 lines, then it scrolls) and the actions as a grouped list of rows (46px each, `.h5-notice-rows`; an event with `open` and no action gets an "Open" row), with a dimming layer behind that closes it on a tap. The banner follows the finger and springs back when it did not go far enough. After 5 seconds it leaves, 8 with actions; an expanded one stays until closed.
- Several: the newest on top with the edges of up to two others behind it and an "N more" pill. The pill opens a scrolling list of banners (each with its own tap and a swipe aside) with "Show less". Timers keep running while collapsed (an expired banner leaves the stack); an open list or banner holds them.
- Capsule: one line, 44px high, centred at the top, an icon by type (check, info, warning, close-circle), at most one action as a text button inside it. A second action makes it two lines with the actions under the text (both stay reachable). It leaves after 3 seconds (5 for a warning), 8 with an action. A long info text (more than 36 characters, no action) is a two-line capsule that a tap opens (a real button with `aria-expanded`, "Show the full notice" / "Collapse this notice"); an open one stays. An error shows its whole text (the first sentence up to ": " as the title, the rest under it), has a close button and stays until it is closed or a newer error replaces it.
- A banner and a capsule can be on screen together: the capsule sits under the banner stack.
- It never takes the focus (a press on a notice does not move it, and the browser's compatibility mouse events after a touch are cancelled), never closes the on-screen keyboard, and never blocks a tap beside its own surface (`pointer-events` only on the notices, and on the dimming layer while a banner or list is open). It stays below the notch (`env(safe-area-inset-top)`).

### Computer (pointer input)

- Events are cards at the top right under the header (`top: 64px`, lower under the bar of a full-screen layer), 352px wide, 16px corners, the same material, newest on top, at most three shown. With more, a "N notices" pill opens the list: a head with the count, "Show less" and "Clear all", and every card.
- The pointer over a card shows its close button at the top-left corner and its actions as small buttons (they are always in the page as real `button`s, so Tab reaches them, and focus inside a card shows them too). A click on the card opens what it is about. While the pointer (or the keyboard focus) is over the cards no timer runs. A card leaves after 6 seconds, 10 with actions.
- The hold of the pointer and of the focus ends with what held it (2026-12-02): a card that leaves while the pointer is over it (its close button or an action was clicked) gets no `mouseleave` from the browser, and a focused button that is removed gets no `blur`. So after every change of the list the page asks what is really under the pointer (`document.elementFromPoint` at the last known position) and where the focus is, and the next move of the pointer outside the cards also ends the hold. Before this a hold could stay for ever and no later notice (a "Saved" capsule too) left by itself.
- Capsules are as on a phone, at the top centre (`top: 12px`, lower under the bar of a full-screen layer).

### Keys, reading and motion

- Escape closes the list if it is open, else the newest notice, when no dialog, menu or sheet is open (`layerOpen` in `Notice.jsx` looks at the modals and at the T-Attention panel, Settings, Learn, the switcher, the confirm and task dialogs) and nothing else took the key (`defaultPrevented`: the draft box's Escape).
- `role="status"` (polite) for every notice but an error, which is `role="alert"`. A notice is announced once: it gets its role when it first draws, and a notice that draws again (the list opens or folds) has none. The edges behind a banner are `aria-hidden`.
- The reminder sound stays where it was (the Reminder sound switch, `attention-feed.mjs` `playSound`).
- With `prefers-reduced-motion` the notices fade instead of sliding and dragging has no spring animation.
- Timings and sizes are in `notices-model.mjs` (`DURATIONS`, `MAX_BEHIND`, `MAX_CARDS`) and the theme (`theme.notices`).

### Options of a call

`action` / `actions` (`{ label, run }`, the English label is also `data-action` and is translated in `i18n-zh-ui.js`; the button is `.h5-notice-action-button`; the action closes the notice and runs once), `ms` (how long it stays; an error with `ms` leaves too), `lead` (English words before the message, which is then a name in bold, never translated), `detail` (a second line), `close` (a close button). An action may also carry `tone` and `raw` (`makeNotice` keeps them): `tone: 'primary'` draws a computer card's button as the filled primary one and `tone: 'danger'` draws a pulled-down banner row in the error colour (`error.light`); `raw: true` means the label is already translated, because the caller put a site or a name into it (`Always allow on acme.example` from `attention-browser-requests.mjs`), and it is shown as it is. The Chinese texts of the notices ("now", "{1} min ago", "{1} more", "{1} notices", "Show less", "Clear all") are in `i18n-zh-ui.js`.

## Before the in-app notices

The old single notice (a MUI Snackbar at the top centre; an info chip that opened to its whole text; an MD2 snackbar for a notice with an action) is gone. Its reasons stay: a notice is at the top, not at the bottom, because the bottom of the terminal is its prompt and cursor and a notice there took those taps (seen in `test-terminal-clipboard-browser.cjs`), and it never changes the height of the two toolbars at the bottom of the terminal.
