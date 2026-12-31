# Editing prototypes in the page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Editing prototypes in the page: the source edit model, the bridge messages of edit mode, click-to-edit (P1), saving and conflicts, the code editor (P2), the design canvas and screen management (P3), the canvas, several elements, the layers panel and the properties panel.

The person edits and designs a prototype in the viewer itself, in three modes built one after another (all change the viewer): P1 click-to-edit (built), P2 a code editor (built), P3 a drag-and-drop canvas (built). On a computer the screens also lie side by side on [the canvas](#the-canvas). The prototypes themselves, their storage, versions and the sandbox are in [prototypes.md](prototypes.md).

## The edit model (all three modes)

- **The source is the truth.** A mode changes the screen's HTML (and in P2 the shared css) as text. The sandboxed screen is only a picture of it. Nothing that comes back from the screen is ever saved: a screen is untrusted, and it could send any "serialized" document. So there is no serialize message; the page saves its own source, and the bridge script and the editor's marks cannot end up in it.
- **Elements by number.** `lib/prototype-edit.js` reads the source with a small tag reader that keeps every element's offsets (comments, raw text elements, void elements, the usual left-out end tags, `svg` and `math` self-closing). Elements are numbered in document order (`eid`, from 1; `html`, `head` and what draws nothing have no number, nothing inside `svg` or `template` either). `markSource` writes `data-tagent-eid="<n>"` on those start tags in the copy that is drawn. The numbers change after a structural edit, so every operation returns the new number of the element it worked on.
- **Faithful.** An operation splices only what it changes; all other bytes stay. There is no DOM serialization, so quoting, comments, scripts and white space survive.
- **Styles are inline.** A change writes the element's `style` attribute. Reasons: it is local (a class of the shared css is used by other elements and screens), it beats the stylesheet's rules without editing them, and agents read it at once in `tcli proto pull`. A css rule with `!important` still wins. A shorthand (`padding`, `margin`, `border-radius`, `gap`, `border`, `flex`, `text-decoration`) removes its longhands, a longhand is written after its shorthand, an `!important` stays one, comments in the attribute are dropped; an empty value removes the property, and the attribute with the last one. A typed value is one value (`;{}<>` are dropped); a plain number gets `px` for the size properties.
- **Text** is editable where an element has one run of direct text (or is empty with no children). The white space around it stays; it is escaped.
- **Operations:** `setStyle`, `setText`, `removeElement`, `duplicateElement`, `moveElement` (swap with the element sibling before or after), `describeElement`, `markSource`. The body cannot be removed, copied or moved. A copy keeps its `id` attribute, so the css that names it still applies.
- **The draft** (`scripts/h5-shell/prototype-edit-model.mjs`): `{ base: { version, screens, css, start }, screens, css, start, coded, past, future }`. Undo and redo keep whole screen lists and the css (at most 100 steps), across screens and both modes; typing in one field is one step (1.5 s). The draft lives in the page only; leaving asks first.

## Messages between the page and the screen

The bridge of `lib/prototype-doc.js`, with the rules of "Sandbox" in prototypes.md unchanged: `sandbox="allow-scripts"` without `allow-same-origin`, the page accepts only messages of the shown iframe's window, the screen only of its parent. Edit mode is `edit: true` in `tagent-proto-mode`; the `tagent-proto-edit-*` messages from the page are read only while it is on.

| From | Message | Meaning |
|---|---|---|
| page | `tagent-proto-edit-select { eid, reveal }` | outline that element (0: none) and answer with `-selected` |
| page | `tagent-proto-edit-apply { eid, style, text? }` | the element's style attribute and text (no reload, script state stays) |
| page | `tagent-proto-edit-render { html, eid }` | draw the marked source again (structural edits, undo); its scripts do not run again |
| page | `tagent-proto-edit-inline { eid, active }` | start or end typing in the element |
| page | `tagent-proto-edit-css { css }` | replace the shared css (the `<style data-tagent-css>` of the edit mode's document) |
| screen | `tagent-proto-edit-selected { eid, computed, all }` | a tap selected an element; `computed` are its current values (placeholders of the fields); `all` has for every selected element (200 at most) `{ eid, computed, container, flow, rect, left, top }` ("The properties panel") |
| screen | `tagent-proto-edit-text { eid, text }` | typed in place; used only while the page knows that element is being typed in |
| screen | `tagent-proto-edit-inline { eid, active }` | typing started or ended |
| screen | `tagent-proto-edit-key { key }` | `undo`, `redo`, `escape`, `delete` pressed inside the screen |

In edit mode a tap selects (links, `data-go` and `data-back` do nothing), a second tap or a double click types in an element with no child elements (Enter or Escape ends it), and the outline (tag and classes) is drawn over the document, outside `body`. The screen's own scripts run as in view mode; what they make has no number, so a tap on it selects the nearest numbered element.

## P1: click-to-edit

`PrototypeEdit.jsx` (chunk `screen-prototypes`). The viewer's Edit button (off on an older version) replaces the app bar with the edit bar: Stop editing, the title with "Editing" or "Unsaved changes", Undo, Redo, Save. The panel (360px on the wide layout) has the element's label, the actions (parent, up, down, duplicate, delete, at once, undo brings it back) and the fields: on a computer with a mouse the properties panel ("The properties panel" below), on a phone and by touch text, text color, background, font size and weight, padding, margin, width, height, corner radius, alignment. On a phone the actions are a row under the screen and Style opens the shared `BottomSheet` (half height, no scrim, the stage makes room). The screen chips stay; the draft covers all screens.

**Mode conflicts.** Edit mode turns off comment mode, the swipe and the arrow keys, the overview, the version history and compare. Back and Escape take back the selection, then the edit mode. A new version from the poll does not replace the draft ("Version N is available").

**Leaving** with unsaved edits asks "Discard your changes?" (the one confirmation: unsaved work cannot be restored): the Stop button, Back, closing the layer, another app or prototype (`store.appLeave` in `store.mjs`), and `beforeunload`.

**Leaving while a save is on its way**: when the save holds every edit, the leave waits for it without a question (the bar shows its saving state) and goes on when it succeeds. It asks as above when the save fails, when there are edits made after it was sent, or after 30 s (the request has no time limit of its own). A question that is already open closes, and the leave goes on, when a save that holds every edit succeeds. A save that meets a newer version keeps the person in the editor, with the conflict dialog.

## Saving and conflicts

Save is the push of `tcli proto` and restore: `PUT /api/prototypes/:id` with every screen, the draft's css, the base's start, `baseVersion` and the message "Edited in the page" ("Edited the code in the page" once the code editor was used). So the limits, the 30 snapshots, the queue and the way through the main engine hold, and no route is new. A push in between gives 409 `PROTOTYPE_CONFLICT`. The page reads the latest and:
- when every screen the person edited is unchanged in it, and the css too if the person edited it, offers "Save on version N": the latest screens and css with the edited ones in their place;
- else names the screens (and "Shared CSS") that changed and offers "Keep editing" (nothing is written) or "Discard my changes".

## Built: the code editor (P2)

`PrototypeCode.jsx` (same chunk). The edit bar has Visual and Code (a toggle on the wide layout, tabs under the bar on a phone; on a computer Design and Code, [the layers panel](#the-layers-panel)); both work on the same draft, history and save. Code shows the source of the shown screen (HTML) or the shared css (CSS), the file's size of its limit, and "Reload the preview and run its scripts".

- **A textarea, not an editor library.** The repository bundles no editor (Monaco went with the old PC page in 2.88.0). The field is a plain `<textarea>` with highlight.js colours drawn behind it (up to 80,000 characters; longer files are plain), on a computer and on a touch screen alike: it works with a phone's keyboard, selection and IME, and adds no dependency. 16px text in touch input mode, so iOS does not zoom. Line ends of the source (`\r\n`) are kept.
- **Layout.** Wide: the editor left, the screen right, a separator between them that is dragged or moved with Left and Right (25 to 75%, kept while the viewer is open). Phone: the editor full width; "Preview" shows the screen in its place, "Show the code" goes back.
- **Live preview.** 300ms after the last key: `-css` for the css, `-render` for the screen (scroll stays; scripts do not run again, so a half-typed loop cannot stop the page). "Reload" draws the frame again from the draft, which runs them.
- **Unfinished markup.** In edit mode the bridge is in `<head>`, before the screen, so an open comment, `<textarea>` or `<style>` cannot swallow it (view mode's document is unchanged).
- **Selection both ways.** Going to Code shows and marks the selected element's source; the cursor in the source selects the element (the innermost numbered one, `eidAtOffset`); a tap in the preview shows its source. A finger's screen gets the scroll and the mark, no text selection, so no keyboard comes up on its own.
- **One history.** Typing in one file is one step until a 1.5s pause. Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, Ctrl+Y and the browser's own undo in the field go to the draft's history; Cmd/Ctrl+S saves; Tab inserts two spaces (Shift+Tab leaves, Escape leaves the field).
- **Limits** (`services/prototype.js`): the size of a screen (300 KB), the css (200 KB) and the whole (4 MB, checked without comments). Over one: Save is off and the bar says "Too large to save".

## Built: the design canvas (P3)

`PrototypeDesign.jsx` (same chunk). The edit bar has a third mode, Design; all three work on the same draft, history and save. On the wide layout with a mouse there is no Visual: Design does both, and the library is in the left panel ([the layers panel](#the-layers-panel)). A phone and a touch screen keep Visual, Design and Code.

- **Component library** (`lib/prototype-kit.js`): app bar, three buttons, floating button, text field, card, list, list item, chip, switch, checkbox, tabs, bottom navigation, image placeholder, heading, body text, divider and dialog, each a small HTML snippet with `md-` classes. The CSS kit of these classes is added to the end of the shared css when the first component is placed, and only if its mark (`/* t-agent md kit v1 */`) is not there. The colours are custom properties (`--md-primary` and friends). The kit and the sample texts are content of the prototype, not text of the page.
- **Placing.** On a computer a tile is dragged onto the screen, or clicked and then the screen is clicked. On a phone the library is a `BottomSheet`: a tap picks, a tap on the screen places (a drag there would be the sheet's). From the keyboard, Enter on a tile puts it after the selected element, else at the end. The library is the right panel on the wide layout, with the element actions above it.
- **Drop rule** (the screen decides, it knows the layout). A container is the body, or a `div`, `section`, `main`, `header`, `footer`, `nav`, `article`, `aside`, `form`, `ul`, `ol` or `li` that has element children or no text. Over anything else: before or after it, by the half the pointer is in (left and right in a row or grid). Over a container: within 10px (a quarter, if smaller) of its edge before or after it; else before the first child whose middle is past the pointer; else at its end. A blue line or a dashed box shows it. Nothing drops into the element being dragged.
- **Moving** an element of the screen: drag it (a finger drags the selected element only, so the screen still scrolls), or the up and down actions of P1.
- **Free position** is a switch, off by default, and built because overlays (a badge, a button over an image) cannot be made in the flow. The element goes into the container under the pointer with `position: absolute`, `left` and `top`; a container that is not positioned gets `position: relative`. Such a layout does not adapt to other widths. Dropping the element back with the switch off removes the three properties.
- **Screens** (in every edit mode, at the end of the chips): New screen (blank, or a copy of the shown one), and for the shown one Rename (the `<title>` follows when it said the old name; the id stays, so links keep working), Move left, Move right, Set as the start screen, Delete (at once, with Undo). Screens are moved with the menu, not by dragging the chips.
- **Operations:** `insertElement`, `moveTo` in `lib/prototype-edit.js` (an element left open, like `<li>One`, gets its end tag before something is put behind it); `applyPlacement` and `applyScreen` in the draft model, one undo step each. The draft now holds the start screen too; the change check and the merge with a newer version cover added, renamed, removed and reordered screens and the start screen. A removed or renamed screen that the newer version changed, an added id it took, or both sides reordering is a conflict.

| From | Message | Meaning |
|---|---|---|
| page | `tagent-proto-edit-hit { x, y, free, drop, end }` | where would something land at this point of the screen (`end`: stop showing it) |
| page | `tagent-proto-edit-place { active, free }` | a component waits: the next tap says where |
| screen | `tagent-proto-edit-drop-at { eid, position, x, y, anchor, drop }` | the element (0: the body), `before`, `after`, `inside` or `none`, and the point inside it for free position |
| screen | `tagent-proto-edit-move { eid, target, position, x, y, anchor }` | the person dragged the selected element there |

`tagent-proto-mode` has `design: true` in this mode. A tap can reach the screen before the `-place` message does; so in this mode `-selected` of a tap carries its point `at`, and a page that is waiting to place asks `-hit` for that point. The screen stays untrusted: the page accepts a number that names an element of its own source, one of the three sides and clamped coordinates, acts on a drop only while a component waits, and on a move only for the selected element; the source edit is the page's own.

## The canvas

`PrototypeCanvas.jsx` and the pure `prototype-canvas.mjs` (same chunk). One board that shows every screen side by side as device frames, which the person zooms and pans. It is the first of four steps towards an editor that works like a design tool; the second is [working on the screen](#working-on-the-screen) directly (built, several elements included), then a properties panel and a layers tree. Auto layout (the normal flow of the page) stays the way elements are placed.

- **Where.** The wide layout with a mouse (`state.wide` and input mode `pointer`). A narrower window and a touch screen keep the single screen view and the Overview. On a computer the canvas takes the place of the Overview: the app bar (and the edit bar) has a Canvas toggle, and the More menu has no Overview entry. A view opens on the single screen; editing opens on the canvas. The choice is not remembered.
- **Layout.** The screens' order, one row that wraps after 8, gaps of 80px across and 160px down at 100%, the screen's name above each frame (it keeps its size at any zoom), each frame at the device's real CSS size. No stored positions.
- **Zoom and pan.** One `transform` on the board, 10% to 400%. Ctrl/Cmd + wheel and a trackpad pinch (a wheel with `ctrlKey`; Safari's gesture events) zoom around the pointer, and the browser's page zoom does not move; a wheel or two-finger scroll pans; Space + drag and a middle-button drag pan. Keys, not while a field or the code editor has the focus: `+` / `=` and `-` zoom, Shift+1 fits all, Shift+2 fits the active frame, Shift+0 is 100%. The control at the bottom right has zoom out, the percentage (a menu: Fit all, Fit this screen, 50%, 100%, 200%) and zoom in. Opening fits all (never above 100%), and it stays fitted through a resize until the person moves it. A button or a key eases the move (`motion.mjs`, none with reduced motion); the wheel and a drag do not. Panning cannot push the whole board out of sight.
- **Frames.** Every rule of "Sandbox" in prototypes.md holds. Frames are pictures (`pointer-events: none` under a button of the page), except the active one while editing. Only frames on or near the stage hold an iframe, at most 24 (`LIVE_LIMIT`); the others are placeholders with the name. Pictures follow the draft 400ms after the last change.
- **The active frame** is the shown screen (outlined). A click makes a frame active; `data-go` and links do nothing. View mode: a double click or Enter opens the single screen view on it. Edit mode: that frame is live with the edit bridge, the same one the single view uses, so the three modes work as they do there; a click beside the frames takes back the selection. The chips and the screen actions move the active frame, and a frame that is mostly out of sight is brought in. Changing the active screen keeps the draft and its history.
- **What leaves the canvas first:** comment mode, the version history (and so an older version) and compare. They work in the single screen view as before.
- **Coordinates.** A screen, the board and the stage are three systems; `screenRectToStage` and `stageToScreen` convert between them (a later step draws handles with them). The Design mode's drop and a tap need no conversion: the drag from the library divides by the drawn size of the frame, and the screen's own events are in its own px.

The live screen keeps its wheel and key events, so the bridge reports them while `canvas: true` is in `tagent-proto-mode`. The page reads them only from the active frame, and takes only finite numbers (held to a range) and the listed words (`readCanvasMessage`).

| From | Message | Meaning |
|---|---|---|
| screen | `tagent-proto-canvas-wheel { x, y, dx, dy, zoom }` | Ctrl/Cmd + wheel (`zoom`), or a wheel that nothing in the screen can scroll with |
| screen | `tagent-proto-canvas-space { down }` | Space pressed or released outside a field: the page takes hold of the stage |
| screen | `tagent-proto-canvas-key { key }` | `in`, `out`, `fit`, `one`, `real`: a zoom key pressed in the screen |
| screen | `tagent-proto-canvas-drag { dx, dy }` | a middle-button drag over the screen, in screen (monitor) px |

Not built: a layers tree, lines between screens, stored frame positions, a component dropped on a frame that is not the active one, anything on a phone.

### Working on the screen

In the canvas's edit mode, in Visual and Design (Code keeps its own selection), the page draws the selection over the active frame and takes its keys. `PrototypeSelection.jsx` (the hook `useHandles`) and the pure `prototype-handles.mjs`. The single screen view and the phone keep the outline inside the screen.

- **The box** is drawn on the stage, not in the screen: a 1px outline in the primary colour, 8 handles of 8px on the monitor at any zoom, the element's label above and its size (border box, whole screen px) below. It is clipped to the frame; a side that is cut off has no handle, the body has none, and a side shorter than 24px on the monitor has no middle handle. A handle is taken hold of a little outside the box, so a click inside stays the element's. The screen says where the element is (on a selection, a change, a scroll and a resize, at most once a frame); it draws no outline of its own. A size or nudge key that comes before the screen has reported the boxes of what is now selected (right after a move) waits for them, with the arrow keys after it; after 2 s it is given up.
- **Resize.** A drag of a handle sets the inline `width` and `height` in whole px (1 to 4000; with `box-sizing: content-box` the padding and border are taken off what is written). Shift on a corner keeps the ratio. The screen shows it live; the release is one undo step, Escape gives it up. A double click on a side handle removes that dimension, on a corner both. An inline element becomes `display: inline-block` in the same step. A freely placed element keeps its far edge when the west or north side is dragged (`left`, `top`).
- **Snapping.** While resizing, and while a freely placed element is dragged (Design mode with Free position on), the edges and centres of the numbered siblings and of the parent's content box attract within 4px on the monitor, with a line in the error colour across both. Alt switches it off. In the flow only the east and south sides snap (the others do not move where they are dragged). The screen sends the rectangles once, at the start (at most 200). A freely placed element that is let go over another container goes into it as before.
- **Distances.** With an element selected and Alt held, the gaps to the element under the pointer, or to the parent's content box over nothing; the size chip makes room for their numbers.
- **Keys**, not while a field, the code editor or typing in an element has them; they work with the focus on the canvas or in the screen. Enter and Tab are taken only on the canvas (on the page's buttons they keep their work). Repeated presses within 1s are one undo step.

| Key | In the flow | Placed freely (`position: absolute`) |
|---|---|---|
| Up, Left | before the previous sibling | `top` / `left` minus 1px (Shift: 8px) |
| Down, Right | after the next sibling | `top` / `left` plus 1px (Shift: 8px) |
| Cmd/Ctrl + Right, Left | width plus, minus 1px (Shift: 8px) | the same |
| Cmd/Ctrl + Down, Up | height plus, minus 1px (Shift: 8px) | the same |
| Enter, Shift+Enter | the first child, the parent | the same |
| Tab, Shift+Tab | the next, the previous sibling (round the end) | the same |
| Delete, Backspace | remove (Undo brings it back) | the same |
| Cmd/Ctrl + D | duplicate | the same |

Several elements can be selected: [Several elements](#several-elements).

`tagent-proto-mode` has `handles: true` while the page draws the selection. All of the screen's numbers are in its own px; the page takes only finite ones, held to a range (`readHandleMessage`), from the active frame, and the box, snap and move messages only for the element it has selected.

| From | Message | Meaning |
|---|---|---|
| page | `tagent-proto-edit-candidates { eid }` | ask for what a resize can line up with |
| screen | `tagent-proto-canvas-box { eid, rect, parent, ex, ey, inline, left, top }` | where the selected element is, its parent's content box, the padding and border outside `width` / `height` |
| screen | `tagent-proto-canvas-snap { eid, rects, parent }` | the siblings' rectangles and the parent's content box |
| screen | `tagent-proto-canvas-hover { eid, rect, alt }` | the element under the pointer (0: none, the body or one that holds the selected one) |
| screen | `tagent-proto-canvas-move { phase, eid, dx, dy, alt }`, with `rect, rects, parent, left, top` at `start` | a freely placed element is dragged; the page places it (`end`) or puts it back (`cancel`) |
| screen | `tagent-proto-canvas-nav { key, shift, mod }` | an arrow, Enter, Tab or Cmd/Ctrl + D pressed in the screen |

**The drop rule in a grid:** a grid counts as a row only when it lays its children out in more than one column; in a one-column grid a drop is before or after by the top and bottom half.

#### Several elements

The selection is a list of element numbers in the order they were chosen; the last one is the primary (the panel's label, Code's source, Enter and Tab). It never holds an element together with one that holds it: adding one drops the older of the pair, so nothing is applied twice (`normalizeSelection`, at most 200). Another screen, or leaving the canvas or the Visual and Design modes, leaves none or only the primary one.

| Gesture or key | With the selection |
|---|---|
| Click | that element only |
| Shift+click | adds it, or takes it out |
| Drag from the screen's own background (`body`, `html`), with Cmd/Ctrl from anywhere in the active frame, or from beside the frames into the active one (more than 4px) | a marquee: of the element children of the deepest element whose box holds the whole rectangle (the body at worst), the ones it touches; outlined while dragging. Escape gives it up |
| The same with Shift | adds them |
| Escape | clears the selection, then does what it did before |
| Cmd/Ctrl + A (on the canvas or in the screen) | the siblings of the primary one; with nothing selected, the body's children |
| Delete, Backspace | removes all |
| Cmd/Ctrl + D | a copy after each; the copies are selected |
| A change in the Style panel | written to all; a field shows a value all share, else "Mixed". No Text field and no typing on the screen |
| Drag one of them (Design) | all go to the drop place, in source order. Freely placed ones with Free position on move together by the same distance, snapping with the box around them |
| Arrows | siblings of one parent, all in the flow: one place among them, their order kept (nothing at an end). All placed freely: 1px (Shift: 8px). Mixed: nothing |
| Cmd/Ctrl + arrows | each one's width or height |
| Shift+Enter | the parents, once each. Enter and Tab need one |
| Cmd/Ctrl + C, X | keep the elements' source (in source order) in the page's memory, and put it on the system clipboard as text when the browser allows; X removes them |
| Cmd/Ctrl + V | what the page keeps, after the primary element, or at the end of the active screen's body; the pasted ones are selected. So a part goes from one screen to another. Ids stay, as with duplicate |

Copy and paste work for one element too. They are left to the browser in a field, in the code editor, while typing in an element, for text marked outside the canvas, and (paste) while the page keeps nothing; text from outside is not turned into elements.

**Drawn:** a thin outline on each, one dashed box around all with "N elements · W × H", no handles; past 50 only the box. The Alt distances are from that box.

**One step each:** `applyMany` changes all on one reading of the source (styles by number; removals and copies from the end), and keeps the selection for undo and redo; numbers that no longer exist are dropped.

`tagent-proto-edit-select` and `-render` carry `eids` (the whole list); `tagent-proto-edit-selected` carries `shift` for Shift+click and `echo` when it answers the page. New: `tagent-proto-edit-marquee { rect, end }` (page), `tagent-proto-canvas-picked { items, end }` (its answer) and `tagent-proto-canvas-marquee { phase, rect, items, shift }` (a marquee in the screen). `-box` carries `items` for every selected element: `[eid, x, y, w, h, ex, ey, inline, left, top]`. Lists are cut at 200 and only numbers of the page's own source are used.

**Not built:** resize handles for several, pasting text or images from outside as elements.

## The layers panel

`PrototypeLayers.jsx` (the panel) and the pure `prototype-layers.mjs` (the tree, the drawn rows, the drop rule). For the wide layout with a mouse only; a narrower window and a touch screen are unchanged.

- **One design mode.** There the edit bar's toggle is Design | Code, and editing opens in Design: select, type with a second click or a double click, drag to move, place components. The right panel is the style panel of Visual (element actions and fields). A window that becomes a computer's while in Visual goes to Design.
- **The panel** is 280px, between the navigation and the stage, in Design (not in Code), with the tabs Layers and Components (the library's tiles and the Free position switch, as before). A button of the edit bar hides and shows it. Neither that, the tab nor the closed rows are stored.
- **The tree** is read from the page's draft source of the shown screen with `parseSource`, never from what the screen reports. The root row is the screen (the body). A row has its indent, a chevron when it has element children, an icon of its kind (container, text, image, button or link, field, other) and its name: `data-name`, else its own text (shortened to 32 characters), else `tag#id`, `tag.class` or the tag. Closed rows are kept by a path (the id, else the tag and which of its equals among the siblings it is), since element numbers change with every edit. Rows are 32px and only those in sight (and the current one) are drawn, so 2,000 elements stay smooth.
- **Selection both ways.** It is the selection of the screen ([several elements](#several-elements)): the handles follow. A click selects, Cmd/Ctrl+click adds or takes out a row, Shift+click takes the sibling rows from the last clicked one. Selecting on the screen opens the ancestors and scrolls the row into view. Pointing at a row outlines the element on the screen.
- **Row actions**, each one undo step, in a context menu (right click, or the row's More button) and by key while the tree has the focus. On a row of the selection they are about the whole selection; the lock and eye buttons of a row are about that row.

| Action | Key | What it writes |
|---|---|---|
| Rename (also double click) | F2, Enter | `data-name`, plain text of at most 80 characters, escaped; empty removes it |
| Hide, Show (also the eye at the row's end) | Cmd/Ctrl+Shift+H | the `hidden` attribute; a hidden row is dimmed |
| Lock, Unlock (also the padlock) | Cmd/Ctrl+Shift+L | the `data-locked` attribute |
| Duplicate, Delete | Cmd/Ctrl+D, Delete | the existing operations; Undo brings a deleted one back |
| Group | Cmd/Ctrl+G | wraps the selected siblings in `<div data-name="Group">` at the place of the first |
| Add auto layout | Shift+A | the same with `style="display: flex; flex-direction: column; gap: 8px"` and the name Stack |
| Ungroup | Cmd/Ctrl+Shift+G | a container without text of its own is replaced by its children |

The three group keys also work with the focus on the canvas or in the screen, never in a field, the code editor or while typing in an element. The screen row has no actions.

- **Drag rows** to reorder and to move into another box: before, after (a line) or inside (the row is framed); the rows of a selection go together in source order. Inside only for a box of the [drop rule](#built-the-design-canvas-p3). Nothing goes into itself or what it holds, into a void element, or into a locked one. Escape gives the drag up.
- **Keyboard.** `role="tree"` with `treeitem`, `aria-level`, `aria-expanded`, `aria-selected` and `aria-activedescendant`. Up and Down select, Right opens or goes to the first child, Left closes or goes to the parent, Home and End.

**The marks.** `data-name`, `data-locked` and `hidden` are ordinary attributes in the source, so versions, `tcli proto pull` and agents keep them (`tcli proto help author`).
- `hidden`: every screen's document has the base rule `[hidden] { display: none !important; }` in a cascade layer declared first, in view and edit mode, so a hidden element is hidden whatever the prototype's css says, its `!important` rules included (an inline `!important` still wins). A hidden element has no selection box.
- `data-locked`: in edit mode (every device) a locked element and what it holds cannot be selected, typed in, moved, marqueed or dropped into by acting on the screen; a click there selects the nearest element that is not inside a locked one, or nothing. Select all leaves them out. The tree still selects and changes them, and what is selected there can be resized and keyed like any other. View mode ignores the mark. A phone has no tree, so it unlocks in Code.

**Source operations** (`lib/prototype-edit.js`): `setMark` (only these three attributes), `wrapElements` (siblings only; nothing in a paragraph, no table or option parts) and `unwrapElement`. Like the others they change only their own bytes: a wrap of neighbours keeps what lies between them and adds only the two tags (with line breaks when the first is on its own line); an element whose end tag is left out gets it where it would otherwise take in what follows. The draft's `applyLayer` makes one step of each.

| From | Message | Meaning |
|---|---|---|
| page | `tagent-proto-edit-hover { eid }` | outline that element with a dashed line (0: none) |
| screen | `tagent-proto-edit-key { key }` | also `group`, `stack`, `ungroup`, in Design |

Not built: reusable components, screens in the panel (the chips stay), stored panel state, anything on a phone.

## The properties panel

`PrototypeProperties.jsx`, drawn by `EditPanel` under the element's label and actions on a computer with a mouse (the wide layout and not `data-input="touch"`; the phone's Style sheet keeps its short list of fields). The pure parts are in `prototype-properties.mjs`. It works in the canvas and in the single screen view. Every change is written into the element's inline style, one undo step per action; typing and the arrow keys are one step per visit of a field. A field shows the inline value, else the computed one as its placeholder. The panel scrolls inside itself; the label and the actions stay.

**Number fields** hold a number with its unit: a bare number is px (none for opacity and line height), `%`, `em`, `rem`, `auto` are kept. Arrow Up / Down change it by 1, with Shift by 8. Pressing the field's label or its leading mark and dragging sideways scrubs the value (1 per px, with Shift 8), live on the screen, one undo step at release; Escape gives the old value back.

| Section | Shown for | Writes |
|---|---|---|
| Layout | every element | `width`, `height` with their sizing; `min-width`, `max-width` (behind a button); `left`, `top` for a freely placed one; `margin`; `align-self` for a child of a flex parent. The fields follow a handle while it is dragged |
| Auto layout | a container (element children, or a container of the Design mode's drop rule) | the switch: `display: flex` (off removes the flex properties of this section); `flex-direction`, `flex-wrap`, `gap`, `justify-content` and `align-items` (the 3 x 3 grid follows the direction; "Space between" for the main axis), `padding` or the four sides |
| Fill | every element | `background-color`: `#rrggbb` when opaque, else `rgba()`; a remove button |
| Stroke | every element | the `border` shorthand (width, style, color) for all sides; sides that differ show "Mixed" and a write replaces them |
| Corner radius | every element | `border-radius`, or the four corners |
| Effects | every element | `box-shadow`: none, the elevations 1, 2, 4, 8, 16, 24 of the MUI theme's `shadows`, or typed; `opacity` (shown in %); `overflow: hidden` ("Clip content", containers) |
| Text | text of its own, containers, several | the text (one element with text), `font-family` (System, Serif, Monospace, Roboto if the screen uses it, the current one), `font-size`, `font-weight`, `line-height`, `letter-spacing`, `color`, `text-align`, `text-decoration` |
| Spacing | elements that are no container | `padding` |

**Sizing** of width and height: Auto removes the property; Fill writes `100%`, along the main axis of a flex parent `flex: 1 1 0` and no size on that axis; Fixed writes the current size in px.

Removing a fill, stroke, shadow or clip removes the inline property; when the value comes from a style sheet, `transparent`, `none` or `visible` is written instead.

**Several selected.** A field shows the value all have (inline or computed), else "Mixed", and writes to all. The Align section lines them up (left, center, right, top, middle, bottom of the box around them) and distributes three or more with equal gaps, by writing `left` / `top` from the rectangles the screen reports. It acts only when every one is freely placed; elements in the flow are aligned by their parent's auto layout.

**What the screen says** is untrusted like all its messages: from the active frame only, only the known property names, strings of 300 characters at most, finite numbers in a range, 200 elements at most. Changes of one frame are reported once.

Not built: gradients and images as fills, several fills or shadows, text styles and design tokens, constraints, components and variants.
