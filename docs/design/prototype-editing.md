# Editing prototypes in the page

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The person edits and designs a prototype in the viewer itself, in three modes built one after another (all change the viewer): P1 click-to-edit (built), P2 a code editor, P3 a drag-and-drop canvas. The prototypes themselves, their storage, versions and the sandbox are in [prototypes.md](prototypes.md).

## The edit model (all three modes)

- **The source is the truth.** A mode changes the screen's HTML (and in P2 the shared css) as text. The sandboxed screen is only a picture of it. Nothing that comes back from the screen is ever saved: a screen is untrusted, and it could send any "serialized" document. So there is no serialize message; the page saves its own source, and the bridge script and the editor's marks cannot end up in it.
- **Elements by number.** `lib/prototype-edit.js` reads the source with a small tag reader that keeps every element's offsets (comments, raw text elements, void elements, the usual left-out end tags, `svg` and `math` self-closing). Elements are numbered in document order (`eid`, from 1; `html`, `head` and what draws nothing have no number, nothing inside `svg` or `template` either). `markSource` writes `data-tagent-eid="<n>"` on those start tags in the copy that is drawn. The numbers change after a structural edit, so every operation returns the new number of the element it worked on.
- **Faithful.** An operation splices only what it changes; all other bytes stay. There is no DOM serialization, so quoting, comments, scripts and white space survive.
- **Styles are inline.** A change writes the element's `style` attribute. Reasons: it is local (a class of the shared css is used by other elements and screens), it beats the stylesheet's rules without editing them, and agents read it at once in `tcli proto pull`. A css rule with `!important` still wins. A shorthand (`padding`, `margin`, `border-radius`) removes its longhands; an empty value removes the property, and the attribute with the last one. A typed value is one value (`;{}<>` are dropped); a plain number gets `px` for the size properties.
- **Text** is editable where an element has one run of direct text (or is empty with no children). The white space around it stays; it is escaped.
- **Operations:** `setStyle`, `setText`, `removeElement`, `duplicateElement`, `moveElement` (swap with the element sibling before or after), `describeElement`, `markSource`. The body cannot be removed, copied or moved. A copy keeps its `id` attribute, so the css that names it still applies.
- **The draft** (`scripts/h5-shell/prototype-edit-model.mjs`): `{ base: { version, screens, css, start }, screens, past, future }`. Undo and redo keep whole screen lists (at most 100), across screens; typing in one field is one step (1.5 s). The draft lives in the page only; leaving asks first.

## Messages between the page and the screen

The bridge of `lib/prototype-doc.js`, with the rules of "Sandbox" in prototypes.md unchanged: `sandbox="allow-scripts"` without `allow-same-origin`, the page accepts only messages of the shown iframe's window, the screen only of its parent. Edit mode is `edit: true` in `tagent-proto-mode`; the `tagent-proto-edit-*` messages from the page are read only while it is on.

| From | Message | Meaning |
|---|---|---|
| page | `tagent-proto-edit-select { eid, reveal }` | outline that element (0: none) and answer with `-selected` |
| page | `tagent-proto-edit-apply { eid, style, text? }` | the element's style attribute and text (no reload, script state stays) |
| page | `tagent-proto-edit-render { html, eid }` | draw the marked source again (structural edits, undo); its scripts do not run again |
| page | `tagent-proto-edit-inline { eid, active }` | start or end typing in the element |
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

Save is the push of `tcli proto` and restore: `PUT /api/prototypes/:id` with every screen, the base's css and start, `baseVersion` and the message "Edited in the page". So the limits, the 30 snapshots, the queue and the way through the main engine hold, and no route is new. A push in between gives 409 `PROTOTYPE_CONFLICT`. The page reads the latest and:
- when every screen the person edited is unchanged in it, offers "Save on version N": the latest screens with the edited ones in their place, the latest css;
- else names the screens that changed and offers "Keep editing" (nothing is written) or "Discard my changes".

## P2 and P3

- **P2, code editor.** Edits the same draft: the html of a screen and the css of the base (the draft's base gets a `css` of its own, and `changedScreens` and `rebase` must count it). Monaco is already bundled (see how the file viewer loads it). The live preview can use `tagent-proto-edit-render` for html; a css change needs a new message or a new srcdoc. Save, undo and the conflict rule are these.
- **P3, canvas.** New operations in `lib/prototype-edit.js`: insert a snippet before, after or into an element, move an element into another, add and rename a screen (the draft's screen list). The component library is a list of HTML snippets with inline styles, or with classes added to the shared css. Free placement is `position: absolute` with `left` and `top` through `setStyle`; flow layout is insert and move. It needs one new pair of messages: the page sends the pointer's place in screen coordinates, the screen answers with the `eid` under it and the side (before, after, inside), because only the screen knows its layout.
