# The Editor app

Part of the T-Agent design; the index is `DESIGN.md`.

**In this file:** The Editor app: the files of the shown session's folder in CodeMirror 6, tabs, saving and conflicts, changes on disk, the Files panel, quick open, what is kept on the server, and the surface later panels add to.

**Why this shape.** The owner's decision (2026-12-23) is to stop relying on VS Code in the browser and have an editor of our own inside the page. The editing
core is CodeMirror 6 (MIT, `devDependencies`, a lazy chunk); the screens are ours (MUI 9, MD2). The VS Code extension (`plugins/vscode/t-agent-vscode/`) stays; VS Code
in the browser is removed (2026-12-23), and its old addresses answer 410 (`routes/vscode-gone.js`).

## The app and the gate

An app `editor` ("Editor", "Edit the files of a session's folder") in `lib/apps-registry.mjs`: core or app: **app** (T-Agent is usable without it). Pinned
place: **no** (pinnable by the person; an enabled app with a page is on the wide rail and in the phone's Apps sheet). Settings: **its own app page**
(`app:editor`). Platforms: the page on every client. On by default. No `tcli` group: agents edit files themselves. Test area `file-editor` in
`scripts/test-manifest.js`; settings `editor.auto-save` and `editor.word-wrap` in `lib/settings-registry.js`.

## What it edits

The working directory of the task of the shown session. The title row names the folder and the engine. It follows the shown session, and each task keeps
its own open files; a task without a working directory, a task of a hidden device or of an offline engine shows a plain message. Local and linked
engines are the same: `h5.js` `syncEditor` publishes `state.editorTarget` with the engine's `.../tasks/<id>/files` address.

Ways in: the navigation (rail, Apps sheet), the **Edit** button in the header of the file viewer (that file, at the viewer's line), and **Open editor** in
the session header's More menu.

## Layouts

**Computer** (inside the shared panel): a side bar (260px, 200 to 480 by dragging its edge or the arrow keys on it, hidden with its button or Mod+B) with
the panels Files, Search and Changes; the tab strip; the editor; the status bar (line and column, selection length, language, LF or CRLF, indentation, word wrap, "Read only"
or the save state).

**Phone:** one file at a time. The title row has the drawer button (the same three panels), the file name (tap: the list of open files), Save and More. With the on-screen
keyboard up the layer ends above it (`--h5-height`), and a row above the keyboard has Tab, Undo, Redo, Find and common brackets.

## Editing

Line numbers, the active line, bracket matching and closing, indentation detected per file (tabs or spaces and the width), Tab and Shift+Tab indent
(Escape then Tab leaves the editor), comment toggle, move and copy lines, multiple cursors, folding, completion of words of the document, find and replace
(case, word, regular expression), go to line, a word wrap switch. The language of a file comes from `scripts/h5-shell/file-kinds.mjs`
(`editorLanguageOf`); each language is a chunk loaded the first time it is needed. Keys are ignored while an input method is composing. A file above 1 MiB
opens without highlighting, folding, bracket help and completion, and the status bar says so; the server limit is 5 MiB. The line end style and BOM are the
server's: a save keeps the style of the file's first line end. A file with mixed line ends is written with that one style.

| Key | Does |
| --- | --- |
| Mod+S | Save the active file |
| Mod+Alt+S | Save all |
| Mod+P | Go to file |
| Mod+F | Find and replace |
| Mod+G or Ctrl+G | Go to line |
| Mod+B | Side bar |
| Mod+/ | Toggle comment |
| Mod+Shift+F, Mod+Shift+H | Search in files, and with the replace field |
| F12, Mod+click | Go to definition (Java) |
| Alt+Left / Alt+Right (also Ctrl+- and Ctrl+Shift+- on a Mac) | Back and forward |
| F2, Delete (Mod+Backspace on a Mac) | Rename and delete in the tree |

## Saving and conflicts

A save sends the revision that was read. When the file changed meanwhile the server refuses, and one dialog offers **Compare** (a merge view: the file on
disk read only, yours editable; one column on a phone), **Overwrite** (`force`), **Reload from disk** and Cancel. A file without write permission says so
and keeps the text. Closing a tab, leaving the Editor, or a change of task with unsaved text asks Save, Don't save or Cancel; leaving the page asks with
the browser's own question. Unsaved text is kept while the page is open, also when the Editor is closed or shows another task.

**Save automatically** (off by default, the app's settings page) saves one second after the last change and when the editor loses the focus, never while
a conflict or compare view is open or the file on disk is not the one read.

## Changes on disk

While the Editor is shown it asks `POST <files>/stat` for the open files every 4 seconds and on window focus. A changed file without unsaved edits is read
again in place (only the changed range is replaced), with a short "Reloaded" mark on its tab. With unsaved edits the tab gets a warning and a bar offers
Compare, Reload and Keep mine. A deleted file keeps its text, marked "Deleted on disk", and saving creates it again. An engine without `files:stat` is
checked only on focus, by reading each open file.

## State kept on the server

In the shared page state (`docs/design/shared-page-state.md`), the same on every device and engine; no new browser storage key. The keys are described
in `scripts/h5-shell/editor-shared.mjs`:

- `h5-editor:<instance id>:<task id>`: the open files of a task with their order, preview mark and active one. `services/page-state-merge.js` merges two
  versions per file by the later time (a close is kept as a negative time). At most 30 files a task and the 12 newest tasks.
- `h5-editor-layout` (side bar width and shown), `h5-editor-wrap`, `h5-editor-autosave`.

Scroll position, cursor and unsaved text are not shared. An engine that has no instance id yet keeps its tabs for the page only.

## The Files panel

The tree of the working directory (Headless Tree, `file-tree.mjs`) with a hidden files switch, Reload, Collapse all, new file and folder. The open file
is marked and revealed. A single click opens a preview tab (replaced by the next unless edited) and leaves the focus on the row, so F2, Delete and the arrows work; a double
click or an edit keeps it, and a double click puts the cursor in the text. The context menu
(and a row's More button) has New file, New folder, Rename, Move to..., Delete, Copy path, Insert path into terminal and Download; a row is dragged onto a
folder with a mouse. Names are typed in place and checked (no `/`, not empty, not taken). Delete goes to the engine's trash with an Undo capsule
(`trash: true`, then `restore`); when the engine says `TRASH_TOO_LARGE` or has no trash, a confirmation in the error colour deletes for good. Tabs follow a
rename or move (unsaved text kept) and a delete. Pictures, PDF, audio and video open in the page's viewer.

## Quick open

Mod+P: files of `GET <files>/names?q=`, recently opened first for an empty query; arrows and Enter (pressed before the answer for the typed text is here, it waits and opens its first result); `name:line:column` goes to the place. An engine without
`files:names` gets the open files and the folders already listed, with a note.

## Views over the text

Quick open, the compare view and a changed file's diff lie over the text. Opening one moves the focus into it, closing it gives the focus back to the editor. Each is a step inside the Editor's layer: Escape and the system's Back close the view and the Editor stays open (`onStep` of `TopLayer`, one history entry per open view, `layer-subs.mjs`).

## Search and replace

The Search panel searches the whole folder with `GET <files>/search`: match case, whole word, regular expression, and include and exclude patterns behind
the "…" button. It searches a moment after typing (at once on Enter); Mod+Shift+F (or "Search in files" in More) takes the selected text. The results are
dense rows grouped by file with their count, a file folds, and choosing a match opens a preview tab with the match selected. The fields and results stay
while the page is open, per task.

With the replace field shown each match previews the change. **Replace in this file** and **Replace all** ask first; unsaved text in a file to be changed
is saved or given up first (Save, Don't save, Cancel). The page reads each file, replaces and saves it against the revision it read
(`editor-search.mjs`, the same line by line matching as the server, so it changes what was shown), then reads open files again. A file that could not be
written is named. A capsule offers **Undo**, which writes the earlier text back to every file that has not changed since. In a regular expression `$1`,
`$<name>`, `$&` and `$$` work in the replacement; a plain search takes the replacement as typed. When the search stopped early (a limit of the server) the
panel says so and only the listed files are changed. Without write permission there is no replace.

## The changes panel

The Changes panel lists `GET <files>/git/status`: the branch, then one row per file with its letter (M, A, D, R, U untracked, C conflicted). The number of
changed files is on the panel's tab. It is read when the Editor is shown, on focus, after the Editor wrote to the folder (a save, a file operation, a
replace, a reload from disk), every 15 seconds while the Editor is shown, and with its Reload button. A folder that is not in a repository, no changes, no
git on the machine and a shortened list each say so.

Choosing a file shows its **diff** against `HEAD` in the compare view, read only and coloured by language: side by side on a computer, one column on a
phone. The right side is the open text when the file is open (the title says "with unsaved changes"), else the file on disk. A renamed file is compared
with its old path, a new one with nothing, a deleted one shows what `HEAD` holds. Binary and too large files say so. **Open file** opens it. Nothing is
staged, committed or discarded.

## Go to Definition

For `.java` files: F12 or Mod+click on a computer, **Definition** in the status bar on any device, or "Go to definition" in More. The request sends the
cursor's line and column, and the text when it has unsaved changes. One answer jumps there with the name selected; several are offered in a dialog; none
shows a message. **Back** (the arrow in the status bar, More, Alt+Left) returns to where the jump started. The server searches the sources in the task's
folder only, never the packages a build tool brings in (the owner's decision).

## Capabilities

The routes, their limits and the capability names are in [file-editor-api.md](file-editor-api.md).

The local engine has everything; a linked engine what its `/info` lists (`files:stat`, `files:names`, `files:trash`, `files:search`, `files:git`,
`files:java-definition`). One empty `stat` tells a server that does not have the routes yet, and then all of them are off. A panel an engine cannot serve
says "This engine is older and cannot do this". The server routes are described with the file API.

## The extension surface

The Search and Changes panels and Go to Definition are built on it:

- `editor-extensions.mjs` `addPanel({ id, label, icon, Component, badge })`: a side bar tab; one component file, given `{ editor, workspace }`; `badge(workspace)`
  is the count on the tab.
- `addEditorExtension(({ path, language, workspace, editor }) => extensions)`: CodeMirror extensions for a file (a gutter, a keymap, marks).
- `editor.openFile(path, { line, column, length, preview, record })`: opens a file at a place and records it for Back and forward.
- `editor.openDiff(entry)`, `editor.goToDefinition()`.
- `editor.openDocuments()`: the open documents (`path`, `state`, `revision`); `workspace.isDirty(path)`, `workspace.subscribe(listener)`; `workspace.writes`
  counts what wrote to the folder.

What the panels keep and compute is in `editor-search.mjs`, `editor-changes.mjs` and `editor-definition.mjs` (no React, tested in Node).

## Limits

Not built: staging, committing or discarding, a terminal inside the editor, a language server (Go to Definition is for Java only), split editors, drag and
drop upload.
