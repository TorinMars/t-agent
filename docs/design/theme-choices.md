# Theme choices

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Material Theming choices of this project, made through the theme and allowed by MD2's theming. Read the section of the screen you change before you change it. Change them in the theme (`scripts/h5-shell/theme.mjs`), and record a new one here.

## General

- The dark theme.
- Buttons in sentence case, without elevation, with an 8px corner radius.
- The same 8px radius on dialogs, top sheets and cards (MD2's default is 4px).
- Centred dialogs keep a 16px margin on a phone, and only long forms are full screen there.
- The `notice` color (blue 800) for requests that wait for the person over the terminal.

## Touch targets

- Touch targets are at least 44px high and 44px wide in touch input mode, where icon buttons that stand side by side in one row may be 32px wide each, their 44px height kept and their tap areas next to each other without a gap and without overlapping (the owner's decision, 2026-12-27; `SIDE_BY_SIDE` in `theme.mjs`; the box follows the icon, 32px for 16px icons and 36px for 22px ones).
- With one exception: the buttons of the handle's radial menu (36px, 48px under the finger, the size of the owner's reference picture, 2026-12-13; they are chosen by sliding and lifting, and the nearest button wins).

## Navigation rail, header and drawer

- The navigation rail, the session header and the navigation drawer use the dark theme's 1dp surface overlay, the drawer's scrim is 32% black, count badges on navigation items use the error color.

## The phone's layers and a computer's panel

- The top layers of a phone (every destination's and every app's page: Settings, T-Attention, Mail, Prototypes, Mind maps, Learn, the Editor and the other apps, pulled down over the session page: 88dvh, a grip at the bottom edge, 8px bottom corners, the theme's 32% scrim; "The layers" in `docs/design/page-navigation.md`).
- A dialog that fills the screen comes down from the top and goes back up as they do (the owner's request, 2026-12-25).
- On a computer one panel for every app, T-Attention and Settings included: the whole height and width right of the rail with square corners (the owner's decision, 2026-12-22; `TopLayer.jsx`, "The panel" there).
- A computer's panel comes down from the top over the terminal and goes back up (the owner's decision, 2026-12-25, replacing the fade of 2026-12-23; `PanelDrop`), and with a pointer its title row is 40px and Settings is dense: 32px rows, small fields, cards padded 12/16px (`dense` and `denseTheme` in the theme; the owner's request, 2026-12-23; touch input mode keeps 44px targets).

## Task list and Recent row

- The rows of the task list and of the Recent list are one line, 32px with a pointer and 44px in touch input mode, with a 20px kind tile (the owner's request, 2026-12-23; MD2's dense one-line row is 40px).
- A phone's last row is the Recent row, a flat tab strip (the owner's request, 2026-12-31; 44px; 28px tiles of two characters with 4px corners and no fill, as wide as the text and 34px at least, 6px apart).
- In the Recent row the state is the tile's 1px border as in `theme.sessionState`, the divider colour without one; an open session's border there is the state green at 40%, the current one's stays full (the owner's decision, 2026-12-31, prototype pr-r6odi24xt6).
- In the Recent row the current one is in the primary text colour on the hover overlay, marked by a 2px primary bar.
- In the Recent row a tap switches and opens the keyboard, a hold speaks to that session, a drag up pulls the Recent sessions sheet out of the row (the owner's request, 2026-12-30).
- In touch input mode the Recent row and the sheet are one surface (the owner's request, 2026-12-31): the sheet starts in the row's place under a copy of its tiles, takes its own colour, shadow and 8px corners as it rises, and collapses back into the row.
- Under the Recent row there is 8px of free room on top of the safe area, none while a keyboard or another bar is there, the owner's request of 2026-12-28, prototype pr-dme1lm7ua2.
- The Recent row: the owner's decision, 2026-12-28, prototype pr-5zs3j4ys2b; `theme.recentRow`.

## Phone bottom sheets

- A phone's bottom sheet has 8px top corners and, in touch input mode, a 32 x 4px grip in `text.disabled` at its top edge (MD2 draws none; `BottomSheet.jsx`).

## Claude chat view

- The Claude chat view's own choices (2026-12-24, the owner's approved design "B, Quiet"; `theme.chat`).

### Reading column and message text

- A 760px reading column.
- In touch input mode one line 12px from the screen's edge for the conversation, the input box's border and what stands on it, and the rows under it, the draft 12px inside the box (the owner's request, 2026-12-28, prototype pr-dme1lm7ua2).
- Text of the terminal's size (13px with a pointer, 12px in touch input mode; the owner's request, 2026-12-26) on 1.5.
- The person's message is in a block with an 8px radius, its bottom a chat's own (the owner's decision, 2026-12-25, replacing the terminal's rows of 2026-12-24; prototypes pr-xmhqm8fhtl and pr-tto47m0a05; `theme.chat.box`).

### Input box

- The input box is a card as wide as the reading column, with a pointer its text on the conversation's text (14px corners and 44px for one line with a pointer, 12px corners and 38px in touch input mode), holding only the draft, the images that wait and round controls.
- Two rows on focus or with a draft, the text over the controls with "+" at the left (the owner's decision, 2026-12-28, prototype pr-dwc0kzx3mv).

### Rows under the box

- Under the box, not in it, two rows of 12px text (8px under the box in touch input mode; the model and the effort in bold yellow, the plan's usage there only near its limit, with the folder's own name and the context dim at the right end, the owner's request of 2026-12-26; the mode in Claude Code's words, the background tasks counted by kind and what goes on).
- 18px a row, 20px in touch input mode, where their touch areas share the room, an exception to the 44px rule.
- Never a third row, and an error is cut to its one line: the background tasks are listed in the side panel, the owner's decision of 2026-12-28, prototype pr-9hq99wrsm5.

### Step rows, header and cards

- 32px step rows, the chat's header being the terminal's (the owner's decision, 2026-12-24), a request card with 16px top corners and a `notice` dot attached to it, 12px cards and round 18px pills.

### Side panel

- The chat's side panel (the owner's decision, 2026-12-28, prototype pr-9hq99wrsm5; 320px, `theme.chat.side`): a running background task is two lines (type, time and Stop, then what it does and its tokens) between 1px rules, no cards.
- On a computer the side panel opens by a click, stays open on that device, and lies over the conversation from under the header when less than 640px (`theme.chat.sideRoom`) would be left for it.
- On a phone the side panel is a panel from the right (not a bottom sheet) over a 32% scrim, opened by the count or a swipe to the left that starts 24 to 64px inside the right edge, closed by its button, the scrim, a swipe back and Back.
- A command that says its progress (the owner's decision, 2026-12-28, prototypes pr-3ihtw05phx and pr-ou5czwsm94; `theme.chat.progress`) has under its two lines a 4px MD2 linear progress bar and one 12px line with the count, the failures in the error colour and the time left, a finished one a second line with its result, and its percentage is said after the counts under the input box.

### Background results

- A turn that a background result started is a 32px line (44px to touch) that opens in place, the newest reply of a run of them shown in full under its line with its buttons and the others folded into one group line (the owner's approval of prototype pr-e8cxh9vmpc, 2026-12-29; the opened group behind a 2px rule, `theme.chat.group`; "Grouped results" in `docs/design/claude-chat-background.md`).
- Its arrival never moves the view: a pill offers it, in the `notice` colour when it needs the person (the owner's choice, 2026-12-28, prototype pr-i2j675me30).

### Decisions

- A question Claude recorded while it goes on working (the owner's request, 2026-12-28, prototype pr-n7acmc58ij; `theme.chat.decision`) is a block with a 2px rule and no card, and one 32px line (36px to touch) on the input box with a dot and labels in blue 200, its options drawn 24 to 28px high with 44px tap areas.

### Sent pictures

- The pictures of the person's own message are 80px high thumbnails in its block, up to 160px wide, 8px apart with 8px corners (the owner's request, 2026-12-28; `theme.chat.sent`).

### `!` commands

- A `!` command of the chat (the owner's approved prototypes pr-8515qlrpch and pr-rhvaqqflp7; `theme.chat.shell`): while the draft starts with "!" the box's border and send mark are pink 200 with the draft monospace and a pink hint in the mode's row.
- Its row in the conversation is a 32px bar (44px to touch) with the mark, and the output behind a 2px rule, five lines and "Show all N lines".

### Command screens

- The screen of a chat command such as `/mcp` (the owner's approved prototypes pr-8515qlrpch and pr-rhvaqqflp7): a panel in the side panel's place on a computer (320px, 40px header with a 14px title), a bottom sheet at most 82% high on a phone (48px header), rows of 32px (44px to touch) between 1px rules with 11px dim group labels.
- A server's state is an 8px dot (hollow ring when off).
- "N MCP need a look" stands in the mode's row under the box in the warning colour, only when something is wrong.

### The "/" list

- The chat's "/" list is one line a command, 30px (44px to touch): the command 110px in monospace, its description dim, and an 11px tag saying where it goes (Screen, Under the box, T-Agent, or Terminal in the warning colour), at most 340px high.

### Referenced files

- Files an answer references are a 120px high thumbnail frame (lower, down to 24px, for a picture too wide for the column) or a 32px file chip (44px to touch) (the owner's request, 2026-12-27).

### Reading help and translation

- Reading help of a reply (the owner's request, 2026-12-28, prototype pr-a2jyryjp7t; `theme.chat.help`): "Reading help" and, with it on or off, "Whole translation" as icon buttons in the last answer's row, pressed while on, words above the person's level dotted underlined in the primary blue (solid once looked up) without moving the text, a 28px dim line under the row, and a tapped word's popover at most 300px wide on the raised surface with 8px corners above its line.
- The whole translation is one Chinese line a sentence, a pointed-at (on a phone tapped) pair tinted blue 200 at 18% on both sides with 3px corners, the English tint a box behind the text, and a 22px dim 11px line at the conversation's edge when the partner is out of sight (the owner's request, 2026-12-28, prototypes pr-srtwa9ch2o and pr-2jz7b3dsfl).
- Tap translation of a reply (the owner's approved prototypes pr-08b02o1ecs and pr-1p52ks2quw, 2026-12-29; `theme.chat.tap`): a tap on a word (with a pointer Option or Alt+click) translates it, again inside the blue 200 tint (28%) its sentence, then its paragraph, then closes.
- The tap translation card is at most 300px wide for a word and 420px (a phone: the screen less 12px at each side) for more, on the raised surface with 8px corners, above the text, else below, else docked at most 40% high, the text never moving.
- Three 10 x 3px marks say the level.
- A drag offers a 28px "Translate" button (also Option+T), its card at most 40vh with "Copy translation".
- A dim 28px hint under the last reply, gone after three uses.

### New messages

- What is new since the session was last shown is marked by a divider "New messages" (12px blue 200 between 1px rules) with a 36px pill at the top, and a kept conversation that waits for what it missed says "Updating…" in a small 28px capsule over the composer instead of drawing piece by piece (the owner's request, 2026-12-28, prototype pr-z3x113njaj; `theme.chat.pill`).

### Quick phrases

- The chat's quick phrases (the owner's approved prototype pr-26k9se7shi; `theme.chat.phrases`): one scrolling row of 28px chips (26px with a pointer, 44px tap areas) with 8px corners over the input box, this task's first with a blue tinted border.
- The model menu's favourite combinations (the owner's request, 2026-12-31; `theme.chat.favourites`): one row of three equal outlined buttons over the model rows, 32px high (44px to touch), 8px apart, 13px text; the session's own combination in the primary colour.

### Suggested message

- The chat's suggested next message (the owner's approved prototype pr-wmax5f5lnm, 2026-12-29; `theme.chat.suggestion`): one line over the input box, close, text (a tap sends it) and edit (the owner's decision, 2026-12-29), 32px (40px to touch, 44px tap areas), in room the conversation always keeps at its end.

### Rewind, fork, find and export

- Rewind, fork, find and export of a chat (the owner's approved prototypes pr-ne5w2q7aey and pr-n8kuf3emqa, 2026-12-29; `theme.chat.find`): the person's message has Edit, Rewind, Fork and Copy on hover, and a bottom sheet of 48px rows on a phone.
- A dialog on a computer and a bottom sheet on a phone with 32px radio rows (44px to touch), the files that will change listed before they do and "Rewind" contained in the error colour when files go back.
- A dim divider with one blue link where a fork began and where a conversation was cut.
- Find is a 40px bar with a 320px results panel (a phone: a 56px bar and the list in the conversation's place), the matches marked blue 200 at 28%.

### Learning mode

- The English learning mode of the chat view (the owner's request, 2026-12-28, prototypes pr-yx3trsiwtv and pr-xwd6zoryj4; `theme.chat.learn`): the check under my message is 12px text behind a 2px rule with text buttons, no card, and the discussion about one sentence is a 70% bottom sheet on a phone and the chat's 320px side panel on a computer, the answer plain text without bubbles.

## New session dialog

- The New session dialog is a compact palette (a one-line header, 36px rows that carry their own options, a one-line footer with key hints; 44px rows in touch input mode; the owner's approved prototype, 2026-12-23), an exception to the one dialog pattern's h6 title.

## Session state

- A session's state is the border around its 20px kind tile (or a small tile of the same shape), never a dot: none, a thin green line, a travelling green arc, a breathing orange border (the owner's decision, 2026-12-23; `theme.sessionState`).

## T-Attention

### Assignees

- The assignee column of T-Attention is 48px wide, its tiles 28px with a pointer and 32px in touch input mode with 4px corners in 44px high targets, the session's state the tile's border as in `theme.sessionState` and the count of tasks that need the person a badge in the error colour (the owner's request, 2026-12-27, prototypes pr-c5p75quc3u and pr-hg12jcon0h; `theme.assignees`).

### Desk

- The desk of T-Attention (the owner's request, 2026-12-27, prototypes pr-c5p75quc3u and pr-hg12jcon0h; `theme.desk`): a 400px list column of one-line 32px rows beside the task in a 760px reading column, a 48px capture row with 28px outlined choices, the asking or reporting block a card with 11px part headings, a 15px question and one contained button, and the speak box in the chat input box's look.
- On a phone the desk has four tabs, cards for what waits for the person and the task as a sub-page of the layer.

### Ask

- A T-Attention item that needs the person is an ask (the owner's request, 2026-12-25, prototypes pr-57nhjdp89g and pr-hugpo0xkgd; `theme.ask`): its kind as a label, the whole ask in body text, one contained button for the primary action and text buttons for the rest, and the messages of agent sessions are a list, Updates, that does not interrupt.

### Steward voice

- A voice conversation with T-Attention's steward is one bar in the input box's place with the speak box's look: a state word, at most two dim lines of heard text, a text button and an outlined one (the owner's request, 2026-12-28; `theme.stewardVoice`).

### Who is working

- In the steward's pane "Who is working" is 32px rows over the conversation on a computer and a 44px line with a sheet of two-line rows on a phone (the owner's choice of variant A, 2026-12-28, prototypes pr-p2wczqs1i9 and pr-rxrdyrdo9x; `theme.whoWorks`).

### Calendar colours

- The T-Attention calendar colours its kinds of event with `palette.calendar` (once blue 200, repeats teal 200, birthdays pink 200, anniversaries orange 300; text on their tints lightened).

## Settings

- In Settings the list of groups keeps one foot with the version, the language and Log out, a group's note is a count badge.
- A page opened from Settings (an app's, T-Attention's, a plugin's) is drawn in Settings itself, in the pane on a computer and as a sub-page of the layer on a phone, and on a computer the page's column is 768px with an index of its parts at the right, while a phone's first page has one-line rows of 48px with the quick switches first (the owner's request, 2026-12-25, prototypes pr-dn7f52ia85 and pr-sxcmyw02at; `theme.settingsFrame`).
- Settings is rows (the owner's request, 2026-12-25, prototypes pr-dn7f52ia85 and pr-sxcmyw02at; `theme.settings`): a part is a small heading over one surface of rows, a setting is one row with its name, at most one dim line and one control, a choice is saved when it is made, a form that is saved with a button is a row that opens in place.
- In Settings a list of things (passkeys, devices, tokens) is one row a thing with its chips, one dim line and a menu, and its last row adds one (`theme.settingsLists`), and on a phone the name and the control share a line with the dim line under them.

## Link bar

- The link bar under the session header (26px, items of 24px with a 14px icon and 12px text, at most 140px, a +N pill for what does not fit; 44px in touch input mode; a phone has a Links button and a bottom sheet instead; the owner's approved prototypes pr-6nb1hg2ubl and pr-ame0a4je20, 2026-12-24; `theme.taskLinks`).

## The terminal's keyboard

- The terminal's own keyboard on a phone (the owner's request, 2026-12-25, prototype pr-0jpnh375gl; `theme.osk`): flat keys on the terminal's surface in the terminal's font, 42px keys with the gaps as part of the keys, Enter the one coloured key, a row of terminal keys on top (40px text buttons narrower than 44px, an exception to the 44px rule), its own height.

## Input row

- The input row over the terminal's prompt (the owner's approved prototype pr-obu4jjqt7n, 2026-12-24; `theme.inputRow`): no border and no card, the terminal's font and row height, only the cells of the program's input text covered and no mark of its own there, whose input it is told by the cursor alone (ours a thin green caret on an opaque row, the terminal's own with no row drawn), the program's own mark the place that hands it over, 14px controls in 24px boxes (in touch input mode 32px wide side by side with 44px high tap areas, where the input line itself also takes taps in a 44px band around it that draws nothing).

## Shell notebook

- The shell notebook is a terminal whose history can be edited (the owner's decision, 2026-12-25, prototypes pr-4zsxv8rfwz and pr-ywxjd9nkbt; `theme.notebook`): cells without boxes in the terminal's font and row height, a "❯" mark coloured by the state, a prompt row at the bottom, controls only on the hovered, selected or running cell.

## Compact layout on a computer

- On a computer (wide layout, pointer input; not on a phone or in touch input mode) the compact layout the owner chose from the prototypes pr-uabvx7wc98 and pr-ocy2nvb72j (2026-12-23): the navigation rail is 48px with icons only (MD2's rail is 72px; every item keeps its name as label and tooltip), the header is 40px with 32px buttons, and a task's line in the list is a faint sticky band over the whole width with a chevron, its sessions on the plain background (`COMPACT` in the theme).

## Mail

- The Mail inbox (the owner's approved prototype pr-ggz4sqkpn3, 2026-12-29; `theme.mail`): two-line rows of 48px (60px to touch) under date headings, an 8px primary dot in a fixed gutter and bold text for unread, hover buttons with a pointer, and a compact reading header.

## Panels and destinations

- Destinations change with MD2's fade through (`FadeThrough` in the theme), and a part that opens in place makes its room at once and fades in (`Reveal`) instead of MUI's Collapse growing its height.

## Dense theme

- With a pointer the page is dense, its numbers in one place, `theme.dense`: menu items one line of 30px, a dialog's title and actions rows 44px, one-line list rows 32px (the owner's decision, 2026-12-24; "The dense theme" in `docs/design/page-dialogs.md`).
