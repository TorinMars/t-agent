# Shell notebook: the page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md). The engine side (the kernel, the .ipynb file, the API and its stream) is in [shell-notebook.md](shell-notebook.md).

**In this file:** The page side of shell notebooks: the session kind and its sub-list, the view over the terminal area (`scripts/notebook/`, lazy `notebook-ui.js`), the session header and menu, the task list line, cells, long cells that fold (Show all, Z), keys, the code editor, text cells, ops and the stream, SGR output and long outputs, Download .ipynb.

A shell notebook is a session of a task after Claude and New Terminal: cells of shell commands and Markdown text, run in order by one long-lived shell of the task's engine, so `cd`, variables and functions carry over from cell to cell. The view is a terminal whose history can be edited and run again (the owner's decision, 2026-12-25, prototypes pr-4zsxv8rfwz and pr-ywxjd9nkbt; it replaced the boxed cells and toolbar of the first design).

## Where the code is

- `scripts/notebook/`: the view, plain DOM like the mind map view (the page's React bundle is not available to a lazy IIFE). `entry.js` (adds the styles, `mount`), `view.js` (the view), `ops.mjs` (ops and stream events, pure), `sgr.mjs` (SGR colours and the output window, pure), `model.mjs` (texts, results, the unfinished-command check, shell highlighting, Download .ipynb, pure), `deletes.mjs` (the delete that waits for Undo, pure), `dom.js`, `menu.js` (the cell's and the row's menu), `markdown.mjs` (text cells), `notebook.css`. Built by `npm run build:notebook` (esbuild IIFE, global `NotebookUI`) into `public/js/notebook-ui.js`; commit the built file.
- `public/js/notebook.js`: the small loader on every page (`data-combine` in `public/h5.html`). `Notebook.mount(...)` returns at once and fetches `notebook-ui.js` the first time a notebook is opened, by the hash the page carries (`window.TAAsset`, lib/static-assets.js), so it is cached for a year like the other lazy bundles.
- `public/js/h5.js`: the session kind, the sub-list, `showNotebook` / `closeNotebook`, the task list's line, `ui.actions.notebookAction` (the header's menu), `renameShown`.
- `scripts/h5-shell/Header.jsx` `NotebookHeader`: the session header while a notebook is shown (`state.notebook`).

## Session kind and the New session dialog

- `SESSION_KINDS` has `['notebook', 'Shell notebook']`, drawn after New Terminal (`AFTER_TERMINAL`; the dialog names the rows Terminal and Notebook), with "cells that share one shell" on its line (`KIND_NOTES`) and the flask mark. `AGENT_CAPABILITY.notebook = 'terminal:notebook'`: an engine whose `/info` does not list it shows the row greyed with "<engine> needs an update first", as for any kind that an older engine lacks. Enter on the highlighted row makes a new notebook at once.
- Its sub-list reads `GET {tasksBase}/:id/agent-sessions?agent=notebook` (the dialog draws Back first): New notebook (`POST …/terminals { agent: 'notebook', title? }`), then each .ipynb file of the task (title, caption "release-check.ipynb · 11-23 14:21"; a press posts `{ agent: 'notebook', session_id: <path> }`), then Back. An answer with `existing: true` (the file already has a row) opens that row instead of listing it twice (`createTerminal`).
- Not built: the mockup's "Open a .ipynb file…" row. The list already holds the .ipynb files of `notebooks/` and of the task folder (the server's rule); a file elsewhere is not offered.

## Mount

`Notebook.mount(host, options)` (and `NotebookUI.mount`) returns `{ destroy(), flush(), setActive(on), setTerminal(term), action(name) }`. The contract's options: `api` (`{ get, post }`, errors with `.status` and the code as `.message`), `base` (`{tasksBase}/:id/notebooks/:tid`), `notebookId`, `title`, `notify(message, kind)`, `onTitle(title)`. The page adds:

- `term: { font, size, row }`: the terminals' font family, size and measured row height (`publishTermLook`); `setTerminal` hands over new ones when the input mode changes. The view is drawn on that grid.
- `undoable(text, undo, end, ms)`: a capsule with Undo (`ui.notify`); `end` runs once the capsule is gone and Undo was not pressed; it answers a function that takes the capsule down.
- `reducedMotion()`: the Motion setting.
- `onStatus({ path, saved, live, everLive, kernel: { text, tone }, line, running, queued, code })`: the header and the task list follow it.
- `onOpenTerminal()`: "Open in a terminal" of a full-screen cell; h5.js makes a New Terminal in the same task (`createTerminal({})`).
- `onRename()`: the menu's Rename; h5.js opens the task sheet with the name field on the row (`renameShown`).
- `onGone()`: the stream ended and `GET {base}` answered 404 (the row was deleted elsewhere); h5.js reads the terminals again, which closes the view.
- `active`.
- `action(name)`: `rename`, `download`, `clear`, `stop-shell`, `restart` (asks first), `run-all`, `interrupt`.

## Over the terminal area

- A row with `agent === 'notebook'` has no terminal socket: `connect()` calls `showNotebook(row)` instead, which mounts the view in `#h5-notebook` (fixed, like the chat: from the bottom of the page header to the bottom of the visual viewport, down to its end, `fitNotebookView`; left of it the rail and the sidebar on a wide screen). An early socket opened for a remembered notebook row is dropped.
- It is not kept warm: another row, another task (`loadTerminals`), no terminal (`showNoTerminal`), Delete or Restart of the row (`disconnect`) unmount it; `destroy` still sends what was typed.
- The bottom bar, the terminal keyboard, the saved commands and the mouse handle lie under the view (the handle is not drawn while a notebook is shown); "Copy text" is not offered (no terminal session); the header has no Wide terminal button.
- A notebook whose cell finished while it is shown is acknowledged (`ackNotebook`, `POST …/terminal/ack`), so the activity feed does not keep it as "needs you".

## Session header

`NotebookHeader` (Header.jsx), while `state.notebook` is set:

- Computer: the sidebar toggle, then (in the task name's button) one line like every session's header: the flask tile, "task · notebook name", with the file's path and the saved state ("notebooks/x.ipynb · Saved") as its tooltip; "Saving…", "Not saved, retrying…" and "Reconnecting…" are also said at the end of the line (`#h5-notebook-sub`, hidden when saved). At the right: Run all and (only while a cell runs or waits) Stop as icon buttons, the shell's state as quiet text ("zsh · running cell 3", "zsh · idle", "shell stopped", "zsh · starting"; "zsh · waiting for input" and "reconnecting…" in the warning colour; `#h5-notebook-chip`), and "Notebook menu".
- Phone: the drawer button, the name over the flask tile and the shell's state (`#h5-notebook-kernel`), and the menu, which leads with Run all and Stop.
- The flask tile carries the session state border (`theme.sessionState`): the running arc, the breathing border while a command waits for input, the thin line while only the shell is alive.
- The menu: (phone: Run all, Stop,) Rename, Download .ipynb, Clear outputs, Stop shell, Restart shell, a divider, Refresh the page (and Update on a phone). Below 360px the menu starts with New session and Search, which the bar does not show. An action runs once the menu has closed, so the focus it gives back cannot leave the restart dialog.

## Task list line

`sessionRow` in h5.js: a notebook row's second line is `line`: "Notebook · Running cell 3" / "Notebook · Idle" / "Notebook · Shell stopped" from the view while it is shown here, else "Notebook · Running" / "Notebook · Idle" from the activity feed (it knows only whether a cell runs). Its tile has the running arc while running, the open line while only its shell is alive ("needs you" is not shown for a notebook). The kind's name is "Shell notebook" (`kindOf` in TaskDrawer.jsx and Switcher.jsx, Recent's `KIND_NAMES`, `recent-rows.mjs`); `AGENT_NAMES.notebook = 'Notebook'` (session headers). `'notebook'` is in the agent sets of `session-state.mjs`, `recent-sessions.mjs` and `services/page-state-merge.js`, so the shared Recent list keeps the kind.

## The view

- One column of at most 120 characters (`theme.notebook.columns`) in the terminal's font, size and row height. Every line is a whole terminal row; only rendered Markdown is not. There are no boxes, borders or card backgrounds on cells; one blank row between them.
- A code cell: the prompt mark "❯" (its colour is the state: success, error, warning for a stopped one, dim for one that did not run), the command in `text.primary` at normal weight with its highlighting, and at the right, on the first line, the result: "✓ 0.2s", "exit 1 · 0.8s", "failed", "stopped · 12s", "not finished", "queued", or a spinner and "0:38" that ticks (`resultOf`). Its tooltip is "Run 3 · 14:20". The output follows in `text.secondary` with the program's colours. A failed cell's output has a 2px error rule at its left; "Run all stopped here" follows when the failure or a Stop cancelled queued cells.
- The prompt row stands at the bottom, between rules as the terminal's input row: "❯", the command, "+" (Text cell, Paste, Run all, Clear all outputs) and the run arrow. Under it the footer: the shell's state (reconnecting and a stopped shell in words), on a touch screen the number of cells, "Not saved, retrying…", and with a pointer the keys (command mode shows its own).
- Which cell is in the row (`draftOf`): the notebook's last cell while it is a code cell that never ran (no count, idle, no output). So a command cancelled from the queue comes back to the row if it is still last, and otherwise stays in the transcript with a dim mark and no result. Running it moves it up; an empty last cell is added when one is needed. Nothing new is stored in the file.
- An empty notebook shows the row and "Type a command and press Enter" ("Type a command, then press Run" in touch input mode). A stopped shell leaves a dim line "The shell stopped. Variables and the working folder are gone.".
- Controls of a cell: the run / stop button and "⋯" at the right, shown on hover, on the selected and the running cell (the selected cell has a 2px primary rule at its left). On a touch screen the first tap selects, a second tap on a text edits; the controls and the row's buttons are 44px. The 44px buttons stand centred on the command's line and reach over the blank rows, so selecting a cell moves nothing; the input of a running command takes taps in a 44px band that draws nothing, and focusing it does not select the cell. On a phone the footer's words wrap.
- The menu (`menu.js`): Run, Run from here, Run all above, Send input (a running cell), Clear output, Copy command, Copy output, Move up, Move down, Make text / code, Delete; a text cell starts with Edit and Copy text; a touch screen also has Add code below and Add text below. With a pointer it opens at the button; on a phone it is drawn as the page's bottom sheet (8px top corners, the grip, 44px rows), but it does not follow the finger: this lazy bundle has no MUI.
- "+ Code · + Text" between cells under the pointer.
- Following: the view follows what arrives while it is at the end; scrolled up it stays, and a "New output" pill takes you back.
- Input for a running command stands on its last output line (no box): shown while the engine says `waiting_input`, after "Send input" in the menu, or while it holds text. Enter sends (`POST …/input`), "Hide what I type" makes it a password field. With a pointer a waiting command takes the focus.
- Full screen: "<program> draws a full screen, which a cell cannot show. It was stopped." with the cell's `program` from the engine (the cell's first word for an older answer; "This program …" when the engine says "The program"), and "Open in a terminal".
- Restart shell asks "Restart the shell?" (the shell's state is lost; Cancel, then Restart in the error colour). Stop is `interrupt`, Stop shell is `stop`, Run all sends every code cell but the prompt row's.
- The look comes from `theme.notebook` (CSS variables `--h5-nb-*`); the terminal's font, size and row are `--nb-mono`, `--nb-fs`, `--nb-r` on the view.
- Accessibility: the transcript is a list; each cell's label says its state ("Cell 3, code, failed, exit 1"); Tab goes through the cells, then the prompt row; command mode is announced.

## Delete with Undo

A deleted cell is hidden at once; the `delete` op goes when the capsule with Undo ends ("Deleting and undo" in [deleting-and-undo.md](deleting-and-undo.md); `deletes.mjs`). Cells deleted while it shows share it ("2 cells deleted"). Pending deletes are sent at once on `flush`, on `destroy` (leaving the notebook) and when the page is hidden. Undo only shows the cell again, so nothing is lost; a running cell is interrupted only when the delete is really sent. Another device sees the cell until then.

## Code editor

A textarea over its own highlighted copy (`pre.nb-hl`) in one grid cell with the same font, padding, wrapping and tab size, so the textarea sets the caret and selection and the copy shows the colours (its text is transparent). It grows with its content (the copy has a trailing newline). Tab inserts two spaces. Highlighting (`shellTokens` in model.mjs): shell keywords and builtins in a command's place, strings, `$VAR` / `${…}`, comments; it never changes what runs.

## Long cells fold

Confirmed on the artboard `NotebookFold.dc.html` (2026-11-23).

- A code or text cell of more than 12 screen lines (`FOLD_OVER`; a long line counts as the lines it wraps to) shows its first 8 (`FOLD_SHOW`), the end faded into the background's colour, and "Show all 42 lines" under it (the down chevron, `down` in Icons.jsx). Open, the same button at the end says "Show less" (the chevron turned up). A short cell has no button and never folds. N is the lines of the text (`lineCount`); a few very long lines that wrap past the fold count as their screen lines (`foldLabel`), so N is never less than what is already shown.
- Measured, not guessed: the screen lines are the drawn height of the text (the highlighted copy `pre.nb-hl` of a code cell, `.nb-md` of a rendered text cell) over its line height (`screenLines`), so the wrap width is the one the cell has now. One `ResizeObserver` watches those elements and decides before the frame is painted, so typing, an op from another device, a new width, the touch font and Markdown that finished loading all count. Before a cell is laid out (a hidden view) the lines of its text stand in.
- Folding only cuts the wrapper around the text (`max-height` on `.nb-code` / `.nb-md-box`, `data-folded` on the cell); the textarea, its highlighted copy and their growing are untouched, and the editor always holds the whole text. Run, Run all and Enter run every line of a folded cell and leave it folded; the queued / running states and the output do not change it (the output keeps its own fold, the last 40 lines).
- Opening: Show all; a click or tap into the folded code (the fade lets it through to the editor), Enter in command mode, or the cursor arriving from the cell above (Enter or Down there): the editor's focus opens the cell at once, so nothing is typed into hidden lines. A click into folded rendered text (not on a link) opens it; a double-click still edits. Z in command mode folds or opens the selected long cell. The button is a Tab stop (Enter or Space), one row high with a 44px tap area in touch mode.
- A long cell that was opened, or whose editor had the focus while it was long (or a text cell just written long), stays open while the notebook is open (`opened`, per mount); leaving the editor does not fold it. Show less and Z fold it again. A cell whose editor has the focus is never folded (`foldOf`): an op from another device that makes it long leaves it open; one that makes another cell long folds that cell.
- Not saved: folding is how this page shows the cell; every page folds long cells the same way when it opens the notebook. The file is unchanged (Jupyter's "hide input" flag is left alone).

## Keys

- The prompt row: Enter runs; Shift+Enter is a new line, and so is Enter while the command is not finished. Cmd/Ctrl+Enter always runs, Cmd/Ctrl+Shift+Enter runs all. Up on the first line goes to the last cell, Esc to command mode on it.
- A command in the transcript: Enter runs it in place and moves to the next (the row after the last); Cmd/Ctrl+Enter runs it and stays; Shift+Enter and an unfinished command add a line; Up on the first line and Down on the last move between cells; Tab inserts two spaces; Esc is command mode.
- Command mode (focus on the cell): Enter edits (and opens a folded cell), A / B add a code cell above / below, D D deletes, M makes it text, Y code, Z folds or opens a long cell, Up / Down (and K / J) move the selection; Shift+Enter, Cmd/Ctrl+Enter and Cmd/Ctrl+Shift+Enter as above.
- On a touch screen Enter is always a new line; the run arrow and the run buttons run.

## The unfinished command

`isUnfinished(source)` (model.mjs, pure) says whether the shell would ask for more: an open quote, `$(`, `${`, `$((` or `((`, a here-document without its end word, a trailing backslash, a line ending in `|`, `||` or `&&`, or an `if` / `for` / `while` / `until` / `select` / `case` / `{` / `(` that is not closed. When in doubt it says finished, so Enter runs and the shell reports the mistake; it only decides what Enter does and never changes the command.

## Text cells

Rendered with the page's Markdown renderer (marked and `css/markdown.css`, loaded on first use with the page's hashes; raw HTML shown as text, only web / mail links and web images live, the same rules as the design sheet), dark overrides in `notebook.css`. Double-click or Enter edits (a small "text" tag stands beside the editor); leaving the editor, Esc, Shift+Enter or Cmd/Ctrl+Enter renders it.

## Edits and the stream

- The view loads `GET {base}` and follows `GET {base}/events` with fetch (so the status is seen), reconnecting after 1, 2, 4, 8, 15 s; a stream with no byte for 50 s is dropped. Every connection starts with a snapshot. A stream that ends normally may mean the row was deleted: the view reads `GET {base}` and on 404 says "This notebook no longer exists" and calls `onGone`.
- Ops (`createOpQueue`): a cell's text goes as one `set` 400 ms after typing stops; insert / delete / type go at once; one request at a time, at most 200 ops (and about 4 MB) each; `flush` sends everything before a run. A network failure is retried with the same ops; a refusal (4xx) drops them, says so and reads the notebook again. A source over 1 MB is not sent.
- Remote ops (`by` another client) are applied in order; a cell whose text this page has not had saved keeps its text (its own `set` wins at the engine, last write wins). A snapshot is applied with this page's pending ops again on top, so a cell typed here never disappears. Output events change the lines in place; a `from` past the end means an event was missed and the notebook is read again; `from: 0` replaces them.

## Output

- SGR (`sgr.mjs`): 16 colours (the terminals' xterm palette), 256 colours, truecolour (`;` and `:` forms), bold, dim, italic, underline, inverse; the style carries over from line to line (the style at the start of the drawn window is computed from the lines before it, cached per cell). Spans are made with `textContent`; leftover escapes lose their ESC.
- Long output: the last 40 lines under one dim control line "… 12,368 earlier lines · Show all · Download" (Show less back; "The first N lines were not kept" when the engine dropped some). Download writes the kept lines as `<notebook>-cell-<n>.txt` without SGR codes.
- Fast output is drawn once per animation frame per cell, from the first changed line on.

## Download .ipynb

Made on the page from the notebook shown (`ipynbOf`): nbformat 4.5, bash kernelspec, one stream output per code cell with SGR codes kept, the execution count and `metadata["t-agent"]`. Notebook metadata the file on the engine keeps beyond that is not in this copy.

## Tests

`test/notebook-sgr.test.js`, `test/notebook-ops.test.js` (also model.mjs and deletes.mjs), `scripts/test-h5-notebook-browser.cjs` (a stand-in engine with the contract's API and stream and a scripted shell, at 1440x900 with a mouse, 390x844 touch and in Chinese: the prompt row, run and edit, keys, delete and Undo, menus, stop, input, long output and following, folding, another client, the header, no box and whole rows) and `scripts/test-h5-notebook-e2e-browser.cjs` (a real engine).

## Not verified

A real remote engine through the proxy, real phones (the iOS keyboard and visual viewport with the prompt row; iOS zoom on focus, which the page's `maximum-scale=1` should prevent although the text is smaller than 16px), IME composing in the prompt row and in a cell, real fast output.
