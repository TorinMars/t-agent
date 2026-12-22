# Editing prototypes in the page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The person edits and designs a prototype in the viewer itself, in three modes built one after another (all change the viewer): P1 click-to-edit (built), P2 a code editor (built), P3 a drag-and-drop canvas (built). The prototypes themselves, their storage, versions and the sandbox are in [prototypes.md](prototypes.md).

## The edit model (all three modes)

- **The source is the truth.** A mode changes the screen's HTML (and in P2 the shared css) as text. The sandboxed screen is only a picture of it. Nothing that comes back from the screen is ever saved: a screen is untrusted, and it could send any "serialized" document. So there is no serialize message; the page saves its own source, and the bridge script and the editor's marks cannot end up in it.
- **Elements by number.** `lib/prototype-edit.js` reads the source with a small tag reader that keeps every element's offsets (comments, raw text elements, void elements, the usual left-out end tags, `svg` and `math` self-closing). Elements are numbered in document order (`eid`, from 1; `html`, `head` and what draws nothing have no number, nothing inside `svg` or `template` either). `markSource` writes `data-tagent-eid="<n>"` on those start tags in the copy that is drawn. The numbers change after a structural edit, so every operation returns the new number of the element it worked on.
- **Faithful.** An operation splices only what it changes; all other bytes stay. There is no DOM serialization, so quoting, comments, scripts and white space survive.
- **Styles are inline.** A change writes the element's `style` attribute. Reasons: it is local (a class of the shared css is used by other elements and screens), it beats the stylesheet's rules without editing them, and agents read it at once in `tcli proto pull`. A css rule with `!important` still wins. A shorthand (`padding`, `margin`, `border-radius`) removes its longhands; an empty value removes the property, and the attribute with the last one. A typed value is one value (`;{}<>` are dropped); a plain number gets `px` for the size properties.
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
| screen | `tagent-proto-edit-selected { eid, computed }` | a tap selected an element; `computed` are its current values (placeholders of the fields) |
| screen | `tagent-proto-edit-text { eid, text }` | typed in place; used only while the page knows that element is being typed in |
| screen | `tagent-proto-edit-inline { eid, active }` | typing started or ended |
| screen | `tagent-proto-edit-key { key }` | `undo`, `redo`, `escape`, `delete` pressed inside the screen |

In edit mode a tap selects (links, `data-go` and `data-back` do nothing), a second tap or a double click types in an element with no child elements (Enter or Escape ends it), and the outline (tag and classes) is drawn over the document, outside `body`. The screen's own scripts run as in view mode; what they make has no number, so a tap on it selects the nearest numbered element.

## P1: click-to-edit

`PrototypeEdit.jsx` (chunk `screen-prototypes`). The viewer's Edit button (off on an older version) replaces the app bar with the edit bar: Stop editing, the title with "Editing" or "Unsaved changes", Undo, Redo, Save. The panel (360px on the wide layout) has the element's label, the actions (parent, up, down, duplicate, delete, at once, undo brings it back) and the fields: text, text color, background, font size and weight, padding, margin, width, height, corner radius, alignment. On a phone the actions are a row under the screen and Style opens the shared `BottomSheet` (half height, no scrim, the stage makes room). The screen chips stay; the draft covers all screens.

**Mode conflicts.** Edit mode turns off comment mode, the swipe and the arrow keys, the overview, the version history and compare. Back and Escape take back the selection, then the edit mode. A new version from the poll does not replace the draft ("Version N is available").

**Leaving** with unsaved edits asks "Discard your changes?" (the one confirmation: unsaved work cannot be restored): the Stop button, Back, closing the layer, another app or prototype (`store.appLeave` in `store.mjs`), and `beforeunload`.

## Saving and conflicts

Save is the push of `tcli proto` and restore: `PUT /api/prototypes/:id` with every screen, the draft's css, the base's start, `baseVersion` and the message "Edited in the page" ("Edited the code in the page" once the code editor was used). So the limits, the 30 snapshots, the queue and the way through the main engine hold, and no route is new. A push in between gives 409 `PROTOTYPE_CONFLICT`. The page reads the latest and:
- when every screen the person edited is unchanged in it, and the css too if the person edited it, offers "Save on version N": the latest screens and css with the edited ones in their place;
- else names the screens (and "Shared CSS") that changed and offers "Keep editing" (nothing is written) or "Discard my changes".

## Built: the code editor (P2)

`PrototypeCode.jsx` (same chunk). The edit bar has Visual and Code (a toggle on the wide layout, tabs under the bar on a phone); both work on the same draft, history and save. Code shows the source of the shown screen (HTML) or the shared css (CSS), the file's size of its limit, and "Reload the preview and run its scripts".

- **A textarea, not an editor library.** The repository bundles no editor (Monaco went with the old PC page in 2.88.0). The field is a plain `<textarea>` with highlight.js colours drawn behind it (up to 80,000 characters; longer files are plain), on a computer and on a touch screen alike: it works with a phone's keyboard, selection and IME, and adds no dependency. 16px text in touch input mode, so iOS does not zoom. Line ends of the source (`\r\n`) are kept.
- **Layout.** Wide: the editor left, the screen right, a separator between them that is dragged or moved with Left and Right (25 to 75%, kept while the viewer is open). Phone: the editor full width; "Preview" shows the screen in its place, "Show the code" goes back.
- **Live preview.** 300ms after the last key: `-css` for the css, `-render` for the screen (scroll stays; scripts do not run again, so a half-typed loop cannot stop the page). "Reload" draws the frame again from the draft, which runs them.
- **Unfinished markup.** In edit mode the bridge is in `<head>`, before the screen, so an open comment, `<textarea>` or `<style>` cannot swallow it (view mode's document is unchanged).
- **Selection both ways.** Going to Code shows and marks the selected element's source; the cursor in the source selects the element (the innermost numbered one, `eidAtOffset`); a tap in the preview shows its source. A finger's screen gets the scroll and the mark, no text selection, so no keyboard comes up on its own.
- **One history.** Typing in one file is one step until a 1.5s pause. Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, Ctrl+Y and the browser's own undo in the field go to the draft's history; Cmd/Ctrl+S saves; Tab inserts two spaces (Shift+Tab leaves, Escape leaves the field).
- **Limits** (`services/prototype.js`): the size of a screen (300 KB), the css (200 KB) and the whole (4 MB, checked without comments). Over one: Save is off and the bar says "Too large to save".

## Built: the design canvas (P3)

`PrototypeDesign.jsx` (same chunk). The edit bar has a third mode, Design; all three work on the same draft, history and save.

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
