# The page: UI icons

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## UI icons

- Library: "Ant Design Official Icon Library", a collection on iconfont.cn: https://www.iconfont.cn/collections/detail?cid=9402 (collection id 9402, 599 icons when checked on 2026-11-02). The icons are the official Ant Design icons (outlined style, 1024 grid, project ant-design/ant-design-icons).
- Licence: MIT, as stated by the Ant Design project. The iconfont.cn collection page shows no licence field, so the owner should confirm the terms before the project is distributed outside private use.
- How the icons were obtained: from the public JSON API of iconfont.cn, without login and without cookies. The list of the collection is `https://www.iconfont.cn/api/collection/detail.json?id=9402`; every icon in it has an `id`, a `name` and a `show_svg` field with the SVG source. The `d` attribute of each `path` was copied into `PATHS` in `scripts/h5-shell/Icons.jsx` (an icon with two paths, such as `delete`, has them joined into one path string).
- How they are used: inline SVG (`viewBox="0 0 1024 1024"`, `fill` is `currentColor`, `aria-hidden`), drawn by `<Icon name size />` from Material UI `SvgIcon`: 24px in row 2, 22px in row 1. Colour follows the theme, the blue pressed state and the disabled colour. Nothing is fetched at runtime.
- Rules for new icons: see "UI icons" in `AGENTS.md`. Library icons come first; where none is clearly recognisable, a self-drawn icon or a text label is used (in 2.87.6 several keys used library substitutes that nobody could recognise as those keys, such as a cross for Esc and Backspace, a trash can for Delete).
- Self-drawn icons: `DRAWN` in the `SELF-DRAWN ICONS` section of `scripts/h5-shell/Icons.jsx`. 24 viewBox, outlined, `stroke-width` 1.5, round caps and joins, `currentColor`, shown at 22px like the library icons.
- "More keys" (`#h5-keys-more`, the key row's second-row button): the library's `taskMore` (three dots), 22px.
- Text labels: Esc, Ctrl, Alt, Home, End, PgUp, PgDn, Ins, Del and ^C show a short text (14px, weight 500, centred) with the same size and alignment as the icon keys. Their `aria-label` and `title` stay the full name (Escape, Page up, Page down, Insert, Delete, ...).
- Send and translate-and-send: both use the white round 44px button (`SEND` in `scripts/h5-shell/Terminal.jsx`) and the same `send` icon. Translate-and-send adds a 10px bold "Aa" text (`.h5-aa`, `aria-hidden`) inside the circle at the lower right. The outlined square and the `translate` icon (8094821) are no longer used and were removed from `Icons.jsx`.

| Button | Icon name | iconfont.cn icon id | Note |
| --- | --- | --- | --- |
| Terminal keyboard (row 2) | code library | 4765970 | substitute: the set has no keyboard icon |
| Draft keyboard (row 2) | edit-square | 4765957 | substitute: the set has no keyboard icon |
| Upload image or file (row 2) | image | 4766917 | |
| Saved commands (row 2), the group line of background results in a chat | unordered list | 4767060 | |
| Voice (row 2) | audio | 5756281 | |
| Docs (row 2: the design document sheet; also the Docs entry of the saved commands list under 360px and the Design document button of the file tree header) | file-text | 4766480 | `designDoc` |
| Attention (row 2, T-Attention) | carry out | 4766856 | `attention`; a calendar page with a tick |
| Mark as done (T-Attention row, a task that is done) | check-circle | 4765721 | `attentionDone` |
| Mark as done (T-Attention row, a task that is not done) | check-circle, outer path only | 4765721 | `attentionOpen`: the ring of the same icon, so both states have one weight |
| Step state (T-Attention first-run guide) | check-circle / its outer path | 4765721 | `attentionDone` for a done step, `attentionOpen` for one that is not; decorative, the state is also in hidden text |
| Hide setup guide (T-Attention first-run guide) | close | 4767096 | `close` |
| Add task (T-Attention quick add); New session (the session header's `#h5-header-new-session`, 22px) | plus | 7834345 | `add` |
| Open link (T-Attention edit view and the link button of a row); a task's links (bar, menus, sheet, header button, 14px in the bar) | link | 4766965 | `link` |
| Scheduled once (the row line of a T-Attention task scheduled once) | time-circle | 4765741 | `clockCircle`, 14px, decorative; Ant Design's clock-circle |
| Recurring (the row line of a repeating T-Attention task) | sync | 4765811 | `sync`, 14px, decorative |
| Sends a prompt (the row line of a scheduled T-Attention prompt) | send | 9230696 | `send`, the same icon as Send, 14px, decorative |
| Runs a script (the row line of a scheduled T-Attention script) | code library | 4765970 | `terminalKeyboard`, the console glyph of the session chip, 14px, decorative |
| In-app notices (`scripts/h5-shell/Notice.jsx`): the mark of a success capsule, the T-Attention tile of an event, a link event, a session event, an info capsule, a warning capsule | check-circle, the T-Attention icon, link, the terminal icon, info-circle, warning | 4765721 / 4766856 / 4766965 / 4765970 / 4765727 / not looked up | `attentionDone`, `attention`, `link`, `terminalKeyboard`, `infoCircle`, `warning` (decorative; the close button of a notice uses `close`) |
| The mark of an error capsule (in-app notices) | close-circle | not looked up (Ant Design CloseCircleOutlined, the same icon in collection 9402) | `closeCircle`, 20px, decorative |
| Details (the info button at the end of a T-Attention row from a T-Agent session, `.h5-attention-details`) | info-circle | 4765727 | `infoCircle`, 20px |
| File chip of a chat answer: a video, audio, a PDF, any other file (16px) | video / beamed note / file-pdf / file | 4766905 / self-drawn `musicNote` / 4766472 / 4766478 | `videoFile`, `musicNote`, `pdfFile`, `file`; the picture chip of a web address uses `image` |
| Browser request card (T-Attention "Needs you", `scripts/h5-shell/AttentionBrowserRequests.jsx`) | safety certificate | 4766513 | `shield`, 22px, white on the notice blue; decorative (the card's title is its name) |
| T-Attention Runs section: Refresh runs / Log expander / Copy log / Download | reload / down / file-copy / download | 4765852 / not looked up (Ant Design `DownOutlined`) / 4766481 / 4767031 | the existing `reload` (20px icon button), `down` (12px, turned 180deg when open, decorative), `copy` and `download` (18px start icons of text buttons) |
| Expanders of Settings (Advanced of the devices, More of the link dialog) | down | not looked up (Ant Design `DownOutlined`) | `down` (16px, turned 180deg when open, decorative) |
| Older version banner (the warning mark at the start of the task list's banner, `.h5-version-skew`; its close button uses `close`) | warning | not looked up | `warning`, 20px, decorative |
| Frequent prompt mark (`FrequencyMark` in `Attention.jsx`: the warning mark in the meta line of a Scheduled or Recurring row of a prompt that runs more than 24 times a day, with a tooltip and the same text as `aria-label` and `title`) | warning | not looked up | `warning`, 16px, the warning colour |
| Session chip (the terminal glyph in the session chip of a T-Attention row) | code library | 4765970 | `terminalKeyboard`, 14px, decorative |
| Mind maps (the phone drawer's row below the task list, `#h5-tasks-mindmap`) | apartment | 5756280 | `mindmap`, 24px |
| T-Attention (the phone drawer's row, `#h5-tasks-attention`) | carry out | 4766856 | `attention`, 24px |
| Settings (the phone drawer's row `#h5-tasks-settings`, the navigation rail's `#h5-nav-settings`) | setting | 4765891 | `setting` in `Icons.jsx`, 24px in the drawer, 22px in the rail |
| Tasks (the menu button of the phone app bar, `#h5-open-tasks`) | menu | 4767059 | `menu` in `Icons.jsx`, 22px |
| Mouse handle and the mouse ball (the disc with the scroll wheel, `#h5-mouse-handle`, and the ball that comes out of it, `#h5-mouse-ball`) | self-drawn | - | `Disc` in `MouseBall.jsx`, drawn from `HANDLE_LOOK` (the Android floating ball's former Wheel form: a disc, a ring, rounded wheel parts and 5 ribs; `theme.mouseHandle`); its cursor is the mouse pointer arrow `POINTER`; the library has no scroll wheel or pointer |
| The input row over the prompt (`LineEnd` in `InputLine.jsx`: the plus, the mic and the send arrow, 14px) | add, voice, send | library | `add`, `voice`, `send`; the switch row in the header's More menu uses `treeChevron`. The row's mark is not an icon: it is the terminal's own prompt glyph as text, and for the terminal's input the same shape as an outline one cell wide (`RowPrompt`), drawn where Claude draws its glyph |
| T-Browser address field (t-browser `ui/`) | self-drawn and library | - | lock: `lock` in `DRAWN` (a padlock on the 24 grid, 16px); not secure: library `warning`; a page of the browser: library `infoCircle`; back and forward: library `keyArrowLeft` / `keyArrowRight`; reload `reload`; stop and close tab `close`; new tab `add`; bookmark star `star`; zoom `zoomIn` / `zoomOut`; find `search` / `down` / `keyArrowUp` |
| T-Browser tab strip and bookmarks bar (`ui/browser-icons.jsx` of t-browser, added from there so the page's bundles stay as they are) | sound / self-drawn / double right | 4766907 / - / 4767019 | a tab playing sound: `tabSound`; a muted tab: self-drawn `tabMuted` (a speaker with a cross; the library only has a muted microphone); the bookmarks that do not fit: `moreItems`; the tab list button reuses `down` |
| T-Browser downloads, history and bookmarks pages, the star (t-browser `ui/`) | self-drawn and library | - | a bookmarked page's star: `starFilled` in `DRAWN` (the library star shape drawn filled, the only filled self-drawn icon: `FILLED` in `Icons.jsx`); the rest are library icons: pause `pause`, resume `play`, download `download`, history `clockCircle`, bookmark star `star`, folder `folder` / `folderOpen`, edit `edit`, delete `delete`, remove `close`, retry `reload`, search `search`, add `add`, undo `undo` |
| Claude chat's status row: the git branch (`ChatStatusRow.jsx`) | self-drawn | - | `branch` in `DRAWN`: three commit dots and the line that leaves the main one; the library has no branch icon. The permission mode of a very narrow row is the library `shield` |
| The Keyboard app (T-Input) in All apps and on its page | self-drawn | - | `keyboard` in `DRAWN`: a keyboard with its keys and space bar; the library has no keyboard icon |
| Mouse ball switch row (no longer drawn there: the switch in Settings has no icon) | self-drawn | - | `mouseBall` in `DRAWN`: a mouse pointer arrow |
| T-Music in All apps and search (the Android app only, `lib/apps-registry.mjs`, 24 to 32px) | self-drawn | - | `musicNote` in `DRAWN`: a beamed note. The library's audio icon is a microphone (`voice`) and play is the player's |
| Floating ball in All apps and search (the Android app only, 24 to 32px) | self-drawn | - | `floatBall` in `DRAWN`: a ring with a smaller ring inside (the ball). `mouseBall` is the page's mouse pointer, not this ball |
| Bluetooth battery in All apps and search (the Android app only, 24 to 32px) | self-drawn | - | `bluetooth` in `DRAWN`: the Bluetooth rune. The library has no Bluetooth icon in this style |
| VPN and Skip ads in All apps and search (the Android app only) | safety certificate / close-circle | 4766513 / not looked up | `shield` and `closeCircle` (the same library icons as the browser request card and the error capsule) |
| Install into VS Code (`VscodeInstall.jsx`: the button and the status line of a plugin of kind `vscode`, 18px) | self-drawn `code` | none | the "</>"; the check, warning, sync (checking), closeCircle and infoCircle icons of the status lines and the dialog are library icons (`check`, `warning`, `sync`, `closeCircle`, `infoCircle`) |
| Claude chat: "Whole translation" of a reply, in the last answer's row, floating and in its menu (`.h5-chat-translate`) | self-drawn `translate` | none | A Chinese character and a capital A; the library's icon for it is not in this repository |
| Claude chat: "Reading help", in the last answer's row, floating over an older answer and in its menu (`.h5-chat-help`) | read | 4766888 | `learn` in `Icons.jsx`, the open book |
| Install into VS Code: the place of the dialog (`.h5-vscode-row`, 20px) | self-drawn `desktop` | none | A monitor on a stand (the person's VS Code on the engine's machine). `globe`, a circle with an equator and a meridian, is the Browser extension app's icon. The library has no recognisable pair in this style |
| Long-press fan of the mouse handle (`HandleFan.jsx`, 20px in a 36px button) | library icons of the bars and self-drawn `fanScroll`, `fanHide`, `fanMove`, `fanKeys` (Keys and tools: a small window with a title bar, three keys and a long key) | none for the self-drawn ones | The fan reuses the icons the same functions have in the bars (`mouseBall`, `cycleSessions`, `attention`, `add` (New session, the plus of the task row), `designDoc`, `commands`, `draftKeyboard` (a slot's choice only now), `edit` (Customize buttons: the pencil, not `setting`, which Handle settings already has), `voice`, `paste`, `copy`, `columnWidth`, `setting`, `terminalKeyboard`, and `learn` (the open book) for Study mode); Esc is the text "Esc". The study bubble (`StudyBubble.jsx`) uses `learnHint` (the lightbulb: hint), `learnSound` (the speaker: Hear it), `keyBackspace` (the dashed backspace tile), `close` and `check`, all of them already in the Learn or key icons: no new icon. Self-drawn on the 24 grid (stroke 1.5, round caps, `currentColor`) where the library has no clear one: `fanScroll` a capsule with three ribs (the handle's wheel), `fanHide` an eye with a slash, `fanMove` four arrows. See "The long-press fan" in [page-terminal-mouse-ball.md](page-terminal-mouse-ball.md). |
| Engine proxy: the app's icon in All apps, the search and command bar and a pin (`icon` of the registry entry) | self-drawn `desktop` | none | the monitor on a stand already drawn for the VS Code install dialog: the computer the engine runs on, whose traffic the proxy covers |
| More (the session header's "More", `#h5-header-more`) | ellipsis | 4767094 | `taskMore`, 22px; its "Refresh the page" item uses `reload` (4765852) at 20px, its phone "Update" item the Update icon below at 20px |
| Pin / Unpin a clipboard entry (`.h5-clip-pin`, 22px, 18px in a dense row) | pushpin | not looked up (Ant Design `PushpinOutlined`) | `pushpin`; a pinned entry's in the primary colour |
| Add subtopic (mind map bar) | subnode | 8094810 | `subnode` |
| Add topic after (mind map bar) | sisternode | 8094823 | `sisternode` |
| Edit topic (mind map bar) | edit | 4766959 | `edit` |
| Edit before sending (a saved command row) | edit | 4766959 | `edit` |
| Delete topic, delete map (mind map bar and list) | delete | 4766676 | `delete` |
| Collapse / expand (mind map bar) | minus-square / plus-square | 4765972 / 4765973 | `minusSquare`, `plusSquare` |
| Fork a chat (a message's actions, the More menu) | self-drawn `fork` | - | one line that becomes two, in `DRAWN` of `Icons.jsx`; rewind there is `undo` |
| Undo / redo (mind map bar) | undo / redo | 4765837 / 4765838 | `undo`, `redo` |
| Fit map (mind map bar) | fullscreen | 4767015 | `fitWindow` |
| Import (mind map list) | Import | 4765960 | `Import` |
| Export (mind map editor) | export | 4765958 | `export` |
| Recent sessions (the switch button `#h5-cycle`, the Recent sessions sheet) | swap | 4767044 | `cycleSessions` in `Icons.jsx`; two opposite arrows for "switch between"; also inline (16px, primary) in the switcher's hint |
| "Switch backend…" in the session row's menu | swap | 4767044 | `swap` in `Icons.jsx` (the same path as `cycleSessions`) |
| Close (design document sheet) | close | 4767096 | |
| Close (full-screen picture viewer) | close | 4767096 | the same icon as the sheet's Close |
| Zoom in (full-screen picture viewer toolbar) | zoom in | 5756284 | `zoomIn` |
| Zoom out (full-screen picture viewer toolbar) | zoom out | 5756279 | `zoomOut` |
| Download original (full-screen picture viewer toolbar, a file only) | download | 4767031 | `download` |
| Actual size (full-screen picture viewer toolbar) | none | none | text "1:1", 14px, weight 500, like the key labels |
| Fit to screen (full-screen picture viewer toolbar) | none | none | the zoom percent as text (for example "150%"); a tap fits |
| Files (the file viewer header; it was also a row 2 button until T-Attention) | folder | 4766846 | `folder` in `Icons.jsx`; also a closed folder in the file tree |
| Open folder (file tree) | folder-open | 4766847 | `folderOpen` |
| File (file tree) | file | 4766478 | `file` |
| Viewer: previous / next picture (`#h5-viewer-prev`, `#h5-viewer-next`, 22px) | left (Ant Design LeftOutlined) and right (4767011) | 4767011 | `chevronLeft` and `treeChevron`, white on the black stage, faint |
| Folder chevron (file tree) | right | 4767011 | `treeChevron`, 14px, turned 90 degrees when the folder is open |
| Previous / next month (T-Attention calendar) | right | 4767011 | `treeChevron`, 18px, turned 180 degrees for previous |
| New event (T-Attention calendar, the phone's floating button) | plus | (as Add) | `add`, 24px, in an MD2 `Fab` |
| Search (T-Attention header; the search view's field, decorative) | search | 6598347 | `search`, 22px in the header, 20px in the field |
| Search (the session header's `#h5-search`, which opens the search and command bar; the bar's field) | search | 6598347 | `search`, 22px; the pull-down hint draws it at 22px; the bar's rows use the icon of their app, `terminalKeyboard` (session), `folder` (task) and `setting` (setting) |
| Back / Clear / Close (T-Attention search) | arrow-left / close | (as Back / Close) | `back` 22px, `close` 18px (clear) and 22px (close) |
| Previous / next year, week, day (T-Attention calendar) | right | 4767011 | `treeChevron`, as previous / next month |
| Reload (file tree header) | reload | 4765852 | `reload` |
| Back to files (file viewer opened from the tree) | arrowleft | 4767022 | `back` in `Icons.jsx`, the same path as the Left key |
| Outline (design document sheet) | ordered list | 4767061 | `outline` in `Icons.jsx`; numbered lines read as a table of contents (`unordered list` is already the saved commands) |
| Open a plugin (row of the plugin list) | right | 4767011 | `treeChevron`, 16px, the same icon as the folder chevron; decorative |
| Back (plugin page in Settings) | arrowleft | 4767022 | `back`, the same icon as Back to files |
| Scroll the owner tabs (Settings, when the tabs do not fit) | right | 4767011 | `treeChevron`, 16px, turned 180 degrees for the start button; the buttons are MUI's tab scroll buttons (44px wide, not focusable: the arrow keys move between the tabs) |
| Passkeys (Settings → Account and security: each passkey row, 24px, decorative; "Add a passkey", 20px start icon) and "Sign in with a passkey" on the login page (22px, inline in `public/js/auth.js`) | key | not looked up | `key` in `Icons.jsx`: Ant Design KeyOutlined of the same set |
| The tile of who is on a task (T-Attention desk: rows and the task header, 12px inside the 20px tile, decorative) | user | not looked up | `user` in `Icons.jsx`: Ant Design UserOutlined of the same set |
| The steward's tile in T-Attention's assignee column (18px) | robot | not looked up | `robot` in `Icons.jsx`: Ant Design RobotOutlined of the same set |
| The steward's voice conversation: the header's button and its bar while it reads (20px) | customer-service | not looked up | `headphones` in `Icons.jsx`: Ant Design CustomerServiceOutlined of the same set |
| Collapse the sidebar (header, wide) | outdent | 4767051 | substitute: the set has no menu-fold; same lines-and-left-arrow shape |
| Expand the sidebar (header, wide) | indent | 4767050 | substitute: the set has no menu-unfold |
| Send | send | 9230696 | |
| Translate and send | send | 9230696 | the same icon, plus the "Aa" text mark |
| Paste text (menu item) | snippets | 4766482 | |
| Update (the navigation rail's `#h5-update`, the phone header's More menu item `#h5-header-update`) | none | none | exception kept from before the library: Material `SystemUpdateAlt`, 22px in the rail, 20px in the menu |
| Copy bar over the terminal (decorative, left of the title) | file-copy | 4766481 | `copy` in `Icons.jsx`, 22px, `aria-hidden`; the set has no clipboard icon, and `snippets` (the clipboard-like shape) is already Paste |
| Task actions ("⋯" of a task row, task sidebar) | ellipsis | 4767094 | `taskMore` in `Icons.jsx`, 20px, left of the "+" |
| Archived section (end of the task list) | container | 4766438 | `archived` in `Icons.jsx`, 18px; its chevron is `treeChevron` (right, 4767011), turned down when open |
| Esc | none | none | text "Esc" |
| Left | arrowleft | 4767022 | library icon |
| Down | arrowdown | 4767023 | library icon |
| Up | arrowup | 4767021 | library icon |
| Right | arrowright | 4767020 | library icon |
| Enter | enter | 4767097 | library icon (the return arrow) |
| Backspace | self-drawn `keyBackspace` | none | self-drawn: a keycap tag pointing left with a cross inside |
| Tab | self-drawn `keyTab` | none | self-drawn: an arrow to a bar (drawn at 26px, `iconSize` in `KEYS`, so it looks as big as the filled arrows) |
| Ctrl | none | none | text "Ctrl" |
| Alt | none | none | text "Alt" |
| Home | none | none | text "Home" |
| End | none | none | text "End" |
| Page up | none | none | text "PgUp" |
| Page down | none | none | text "PgDn" |
| Insert | none | none | text "Ins" |
| Delete | none | none | text "Del" |
| Shift | self-drawn `keyShift` | none | self-drawn: a hollow up arrow (drawn at 26px, like Tab) |
| Draft box (touch): Send as is | `keyEnter` | 4767097 | library icon (the return arrow, as the Enter key: the text goes in as typed), 22px in a 44px icon button, `aria-label` = `title` "Send as is" |
| Terminal on-screen keyboard: Shift / Backspace / Enter | `keyShift` / `keyBackspace` / `keyEnter` | none / none / 4767097 | the same icons as row 1, 20px (`theme.osk.icon`), `aria-label` = `title` |
| Terminal on-screen keyboard, top row: the arrows / Hide keyboard | `keyArrowLeft` / `keyArrowDown` / `keyArrowUp` / `keyArrowRight` / `down` | as row 1 / — | library icons, 18px; Hide keyboard is the `down` chevron of the Learn practice's Hide keyboard, `aria-label` = `title` "Hide keyboard". Esc, Tab, Ctrl and Alt are text |
| Terminal on-screen keyboard: Caps lock | self-drawn `keyCapsLock` | none | self-drawn: the Shift arrow, shorter, over a bar (Shift tapped twice) |
| Session kind mark: Shell notebook (task rows, Recent, the Recent sessions sheet, the New session dialog, the notebook's session header) | self-drawn `notebook` | none | self-drawn: a lab flask on the 24 grid (neck 9-15 at y3, body widening to y21 with rounded corners, a liquid line at y15), stroke 1.5, round caps and joins, `currentColor`; the library's experiment icon has bubbles that blur at 18px |
| Shell notebook: Run, run button of a cell | caret-right | not looked up | `play` (Ant Design CaretRightOutlined) |
| Shell notebook: Run all | forward | not looked up | `runAll` (Ant Design ForwardOutlined) |
| Shell notebook: Stop, stop button of a running cell, Stop shell | border | not looked up | `stopSquare` (Ant Design BorderOutlined) |
| The English coach: Stop (the composer's button while she answers, 18px in an outlined round button) / Review (the quick row, 18px) / Listen (the quick row, 18px) | border / history / the Listen headphones | not looked up / the Learn icon of Daily review / the Learn icon of Listen | `stopSquare` (as Stop of the shell notebook) / `learnHistory` / `learnListen` |
| Shell notebook: the prompt row's "+" menu / a cell's menu button | plus / more | not looked up | the existing `add` / `taskMore` (the prompt mark "❯" and the result's "✓" are text) |
| Shell notebook: Restart shell, menu items Rename / Download .ipynb / Clear outputs | reload, edit, download, close | as listed above | the existing `reload`, `edit`, `download`, `close`; + Code and + Text are text labels |
| Terminal width switch (header, Fit / Wide) | column-width | not looked up (Ant Design `ColumnWidthOutlined`, the same outline as in collection 9402) | `columnWidth` in `Icons.jsx`, 22px |
| Remove from Recent (the x of a row of the Recent sessions sheet, `.h5-recent-remove`) | close | 4767096 | `close`, 18px; 32px button with a pointer, 44px on touch |
| Opens a menu or sheet below (decorative) | down | not looked up (Ant Design `DownOutlined`, the same icon as in collection 9402) | `down` in `Icons.jsx`, 12px |
| Show all / Show less of a folded notebook cell (scripts/notebook/view.js; decorative, the button has its text) | down | not looked up (Ant Design `DownOutlined`, the same icon as in collection 9402) | `down` in `Icons.jsx`, 14px, turned up for Show less |
| Sessions destination (navigation rail, `#h5-nav-sessions`) | code library | 4765970 | `terminalKeyboard`, 24px: the same "code" icon as the terminal keyboard button, read as a terminal |
| Attention destination (navigation rail, `#h5-nav-attention`) | carry out | 4766856 | `attention`, 24px, the same icon as the bottom area's Attention |
| Mind maps destination (navigation rail) | apartment | 5756280 | `mindmap`, 24px, the same icon as the mind map entry |
| Apps (the Apps button of the rail `#h5-nav-apps` in both its places) | self-drawn (the library's grid, appstore, is the Prototypes icon) | — | `apps` in the `DRAWN` map of `Icons.jsx`: nine dots on the 24 grid, 1.5 stroke, 24px |
| Remember this (formerly in the session header's More menu, now only the row menus; the icon stays in `Icons.jsx`) | star (Ant Design StarOutlined) | @ant-design/icons-svg 4.4.2 `outlined/star` | `star` in `Icons.jsx`, 20px |
| All apps (the tile "All apps" of the search bar's empty state, the row "All apps" of Apps and plugins; the panel's "Add or manage" tile uses `add`) | appstore (as Prototypes) | — | `prototypes` in `Icons.jsx`, 26px in the bar's tile, 20px in the Manage apps row; the tiles' "⋯" button (a mouse and the keyboard; hidden in touch mode) uses `taskMore`, 18px |
| Prototypes destination (rail `#h5-nav-protos`) / Overview (the viewer's More menu, not on a computer) / Canvas (the viewer's app bar on a computer) | appstore (Ant Design's AppstoreOutlined; iconfont.cn id not looked up) | — | `prototypes` in `Icons.jsx`, 24px; `overview` in `prototype-icons.mjs` is the same path (Canvas: 22px). The canvas's zoom control uses `zoomOut` and `zoomIn` of `Icons.jsx`, 20px |
| Mail: the Mail plugin's "Open inbox" button, mark as unread, mark as read, an attachment (the inbox page and its plugin page) | self-drawn (envelope, envelope with a dot, open envelope, paperclip; the library's mail and paper-clip paths could not be fetched when this was built) | — | `mail`, `mailUnread`, `mailRead`, `attachment` in the `DRAWN` map, added by `mail-icons.mjs`; Archive uses `archived`, Show images `image`, Refresh `reload`, search `search` |
| Comment mode, the comments of a prototype | message | 4765866 | `comment` in `prototype-icons.mjs` (the path of `learnAsk`), 22px |
| Device: phone / tablet (the viewer's device toggle), Rotate | self-drawn (the library's mobile, tablet and rotate paths could not be fetched when this was built) | — | `devicePhone`, `deviceTablet`, `rotate` in the `DRAWN` map, added by `prototype-icons.mjs`; the desktop is `desktop`; 18-22px |
| Prototype editing: select the parent element (a box in a box with an arrow to the corner) | self-drawn | — | `selectParent` in the `DRAWN` map, added by `prototype-icons.mjs`; 22px |
| Layers panel of the prototype editor: the edit bar's button; show and hide a layer; an unlocked layer (the locked one is `lock`); the kinds box, text, button or link, field, other (a picture is `image`); More is `taskMore`, the chevron `treeChevron` | self-drawn | — | `layers`, `eye`, `eyeOff`, `unlock`, `kindContainer`, `kindText`, `kindAction`, `kindField`, `kindOther` in the `DRAWN` map, added by `prototype-icons.mjs`; 22px in the bar, 16px in a row |
| Version history of a prototype (Versions in the viewer's More menu, the old-version bar) | clock-circle (`clockCircle`; the history icon of the library was not in `Icons.jsx` when this was built) | — | `clockCircle` in `Icons.jsx`, 18-20px |
| Compare (the history panel, a row's "Compare with latest", the slider's divider grip) | swap | 4767044 | `swap` in `Icons.jsx` (the path of `cycleSessions`), 18-20px |
| Restore this version, Back to latest | undo | 4765837 | `undo` in `Icons.jsx`, 16-20px |
| The marks of a compared screen: added, removed, changed (the word is always shown too; unchanged has no icon) | plus / minus-square / edit | 7834345 / 4765972 / 4766959 | `add`, `minusSquare`, `edit` in `Icons.jsx`, 16px |
| News destination and app tile (`#h5-nav-news`) | profile (Ant Design's ProfileOutlined, from `@ant-design/icons-svg`; iconfont.cn id not looked up) | — | `news` in `Icons.jsx`, a card with three bulleted lines; the open book of ReadOutlined is Learn |
| Learn destination (navigation rail `#h5-nav-learn`) | read | 4766888 | `learn` in `Icons.jsx`, 24px: an open book |
| Hear it, Play (the Learn page) | sound | 4766907 | `learnSound` in `learn-icons.mjs`, 20px in a text button, 22px as the icon-only "Hear it" of a phone |
| Stop, Play slowly (the audio row of a Learn practice card on a phone) | pause-circle with a square in place of its bars (the collection has no stop-circle) / dashboard (Ant Design's PauseCircleOutlined / DashboardOutlined; iconfont.cn ids not looked up) | — | `learnStop` / `learnSlow` in `learn-icons.mjs`, 22px icon buttons |
| Replay this line (Listen transport) | undo (reused, `undo` of Icons.jsx) | — | `undo`; the Listen mini bar of the shell (`ListenDock.jsx`) uses `play` and `pause` of Icons.jsx (first screen; `pause` is the same path as `listenPause`) |
| Listen (its home card) / Play / Pause / Previous track / Next track / Repeat (the Listen player of Learn) | play-circle / caret-right / pause / step-backward / step-forward / retweet (Ant Design's PlayCircleOutlined / CaretRightOutlined / PauseOutlined / StepBackwardOutlined / StepForwardOutlined / RetweetOutlined; iconfont.cn ids not looked up) | — | `learnListen` / `listenPlay` / `listenPause` / `listenPrev` / `listenNext` / `listenRepeat` in `learn-icons.mjs`; repeat one track adds a text "1"; 22–28px icon buttons |
| Show first letter (the action row of a Learn practice card on a phone) | bulb (Ant Design's BulbOutlined; iconfont.cn id not looked up) | — | `learnHint` in `learn-icons.mjs`, 22px icon button |
| Hide keyboard (the pinned actions of a Learn practice card on a phone) | down | — | `down` in `Icons.jsx`, 22px icon button |
| Spell the word / Build the sentence / Dictation / Fill the gap / Mistakes (the Learn page's modes) | font-size / align-left / customerservice / border / close-circle | 4767081 / 4767064 / 4766762 / 4766265 / 4765725 | `learnSpell` / `learnBuild` / `learnDictation` / `learnFill` / `learnMistakes` in `learn-icons.mjs`, 22px in a 40px tinted tile |
| Say it (the Learn page's mode and its microphone) | audio | 5756281 | `voice`, the voice input icon, 22px in the mode tile, 26px in the 56px microphone button |
| Ask (the text button of every Learn practice card, "Ask about this question") | message | 4765866 | `learnAsk` (20px start icon) in `learn-icons.mjs`; the sheet's send button uses `send` (22px) |
| English chat (the Learn home card, 22px in its tile; the new chat's mark, 32px) / Earlier chats / New chat / the chat's menu | message / reload time (Ant Design's history) / plus / ellipsis | 4765866 / 4765853 / 7834345 / 4767094 | `learnAsk` and `learnHistory` (22px) in `learn-icons.mjs`; `add` (22px in the phone's app bar, 18px start icon of the computer's "New chat") and `taskMore` (22px) in `Icons.jsx`; Send uses `send` (22px) |
| Streak, How learning works, Learn settings (the Learn page's home) | fire / question-circle / setting | 4936460 / 4765736 / 4765891 | `learnStreak` (16px, warning colour), `learnHow` (18px start icon) in `learn-icons.mjs`; `setting` (18px start icon) |
| Progress (the text button of the Learn home's Today card, `#h5-learn-progress`) | bar-chart (Ant Design's BarChartOutlined; iconfont.cn id not looked up) | — | `learnChart` in `learn-icons.mjs`, 18px start icon |
| Edit meaning, Search your material (the Learn page's material list) | edit / search | 4766959 / 6598347 | `edit` 20px, `search` 18px |
| Claude session in its chat view (the mark on the session tiles) and the phone's "Switch to chat" key (the other direction shows `terminalKeyboard`) | message | 4765866 | `chatSession` |
| Stop a Claude chat turn (beside the send button) | border | - | `stopSquare`, shared with the notebook's Stop |

The Learn page's own icons live in `scripts/h5-shell/learn-icons.mjs`, not in `Icons.jsx`: `Icons.jsx` is in the first screen, whose size is capped (`test/page-bundles.test.js`), and only the Learn chunk draws them. The module adds them to `PATHS` when the chunk loads, so `<Icon name>` draws them like any other icon.
| The input row's "Translate and send" (`#h5-line-translate`, a touch screen, only for a text with Chinese) | none | none | text label "EN", the one Chinese character for "translate" in the Chinese interface; 14px, the row's line |
| Terminal on-screen keyboard: letters, digits, symbols, `123`, `ABC`, `#+=`, Space | none | none | text labels (the layer keys are named "Numbers and symbols", "Letters", "More symbols") |
| Ctrl+C | none | none | text "^C" |
| Editor app: its navigation item and Open editor / Edit | self-drawn `code` / edit | 4766959 (edit) | `code` in the registry; `edit` 20px in the menu, 22px in the viewer header |
| Editor: Save, New file, New folder | SaveOutlined / FileAddOutlined / FolderAddOutlined (Ant Design icons 4.6.0) | not looked up | `save` 22px; `newFile`, `newFolder` 18px |
| Editor: Reload, Collapse all, side bar, drawer, Go to file, More, Close | reload / minus-square / menu-fold and unfold / folder / search / ellipsis / close | as above | `reload`, `minusSquare`, `sidebarFold`, `sidebarUnfold`, `folder`, `search`, `taskMore`, `close` |
| Editor: Hidden files, common brackets above the keyboard, status items | none | none | text labels |

Every icon-only button has an English `aria-label` and the same `title` (function keys: Escape, Left arrow, Down arrow, Up arrow, Right arrow, Enter, Backspace, Tab, Home, End, Page up, Page down, Insert, Delete, Shift, Send Ctrl+C; the Chinese UI text is in `public/js/i18n-zh-ui.js`). The `data-key`, `data-modifier` and `data-shortcut` attributes did not change. The one-shot Ctrl, Alt and Shift keys still turn blue with `aria-pressed` (the Shift icon takes the blue through `currentColor`).

## The app icons

The owner's own drawings (SVG, 2026-12-30), planets on rounded squares: T-Agent is Mars with a sparkle on a light peach gradient, the phone browser the Earth with an orbit ring on a light blue one, T-Input the Moon with a pen on `#0B1324`. Each icon takes its background from its own drawing. The planet of each icon is centred on the tile and the accent (sparkle, ring, pen) sits beside or around it.

- **Masters:** `scripts/app-icons/t-agent.svg`, `t-browser.svg` and `t-input.svg`, the owner's drawings (1024 x 1024, corner radius 224), with the planets of T-Agent and T-Input moved to the centre of the tile.
- **Generator:** `scripts/app-icons/make-icons.swift <repository folder>` (the command is in its header) writes every derived file, run by hand and committed. It draws the pictures with AppKit and converts the shapes to Android vector drawables; it knows only the SVG elements the masters use and stops on another. It also writes `t-agent.png` and `t-input.png` (1024px full squares): the Mac and iPhone icon tools read those, so a build does not depend on the SVG support of the macOS that builds.
- **Web:** `public/favicon.svg` (the T-Agent master), `favicon.png`, `favicon32.png`, `favicon.ico` (16, 32, 48); `public/icons/icon-192.png` and `icon-512.png` (rounded, transparent corners), `icon-maskable-512.png` (full square, the art at 81% over the background for a circle mask) and `apple-touch-icon.png` (180px, opaque). The last two are in both manifests or the pages, and in the open list of `lib/login-gate.js`.
- **Chrome extension:** `extensions/chrome/icons/`; the side panel's header draws `icons/48.png`.
- **Android:** adaptive launcher icons of the app, the browser and the keyboard: the drawing's background and its art as two vector layers (the art's grid on the 72 of 108dp that a launcher shows; T-Agent's on 67, so that the sparkle stays in the safe zone) and the monochrome layer for themed icons: a one-colour drawing of the same planet (Mars with its craters and the sparkle, the Earth with its ring, the Moon with its pen), made of fewer and larger shapes in the generator and kept in step with the masters by hand. The Connect, lock and call screens show the vector `drawable/ic_logo`. The keyboard's icon is on its service and its settings screen. T-Music keeps its own icon; notification small icons stay monochrome.
- **Mac:** `scripts/mac-app/make-icon.swift` draws a picture on macOS's rounded square at build time: `t-agent.png` for T-Agent.app (part of its source hash, so an installed app is rebuilt), `t-input.png` for T-Input.app (`apps/input-macos/scripts/build.sh`). The menu bar and input menu icons are templates with their own drawing.
- **iPhone app:** `scripts/ios-app/make-icon.swift` writes `AppIcon.png` from `t-agent.png`.
