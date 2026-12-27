# Settings as rows

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The owner's request (2026-12-25, prototypes pr-dn7f52ia85 and pr-sxcmyw02at): Settings was long (New sessions was about 1700px on a computer and 2700px on a phone) because a setting was a full-width field in a card with paragraphs around it and often a Save button. It is now rows. Built so far: New sessions, Touch, sound and vibration, Keys and storage, Translation and voice input, Account and security, Engines, Connection details, Usage recording, Phone and Mac apps, Changes by agent sessions, Version and updates, Environment and T-Attention's page; the other groups still use `Section`, `SettingsCard` and `SwitchRow` of `Form.jsx` and move to these components later.

## The rules

1. **A part is a small heading over one surface of rows.** The heading is an `h3` with an id (the MD2 overline in the secondary text colour), its scope label beside it, one surface (a `Card`, 8px corners, no padding) with a 1px divider between rows, and one hint under the surface for what explains the whole part. A part that keeps its own section has the title id `h5-sec-<id>-title`; a surface that groups several parts has `h5-rows-<slug>-title` (`sessions`, `rules-skills`) and its section is `aria-labelledby` it. A row's name is not a heading (no `h3` or `h4`): an index of the page lists every visible `h3` with an id.
2. **One setting is one row**: its name (body), at most one dim line under it, and one control (switch, select, small field, text button or state). A scope label of one row sits after the name.
3. **A choice is saved when it is made**, a form that is saved with a button is a row that opens in place ("A row that opens a form"). No Save button for a choice. "Saved" shows beside the control for 1.5s (announced politely); a failed save puts the stored value back and shows one sentence in the error colour under the dim line; the control is disabled while a save is on its way.
4. **Sizes** (all in `theme.settings`, `theme.mjs`): with a pointer a one-line row is 36px and a two-line row at least 44px, 16px left and 12px right, the select 224px; in touch input mode a row is at least 48px and every control has a touch area of at least 44 x 44px.
5. **A phone** (under 600px): the name and the control share the first line, the dim line goes under them over the whole width, a select is a plain value in the primary colour whose long text wraps inside its own part, and "Saved" lies over the row's top padding so nothing moves.
6. Nothing moves. A part that opens in place (the custom model name) uses `Reveal`.

## Components (`scripts/h5-shell/SettingRows.jsx`)

- `SettingsPart({ sec | name, title, aside, hint })`: heading, surface and hint; a part with no row in the chosen tab is not drawn.
- `SettingRow({ title, titleId, desc, descId, side, control, error, extra })`: the generic row.
- `SwitchSettingRow({ inputId, title, desc, checked, save(on) })`: the whole row is the switch's label.
- `ChoiceRow({ id, sec, title, value, options, save(value), errorValue, extra(shown) })`: a select that saves at once.
- `ButtonRow({ buttonId, buttonLabel, onClick })`, `ListRow({ title, detail, state, action, more, moreId })`, `RowState({ tone })`.
- `RowAnchor({ sec })`: the `#h5-sec-<sec>` around one row, so a link or a search hit scrolls to it. `RowNotes`: what a row says after itself.
- `SettingRow({ more, moreId, rowKey, state, unsaved })`, `FormRows`, `FormColumn`, `FieldGrid`, `HowItWorks`, `FormActions`: a row that opens a form.
- `useRowSave()` / `SavedMark`: the saving of a row. `save` returning `false` means nothing was saved; a throw is a failure.

## A row that opens a form

A service that is set up with fields and saved with a button is one row with its state; its form opens only when the person presses the row. `SettingRow` with `more` (the form; `moreId` names the block) shares the opening and closing with `ListRow` (`useDisclosure`), with one difference:

- The whole first line is one button (`.h5-row-line`; Enter and Space work): `aria-expanded`, `aria-controls`, named by the row's name and `state`, the chevron at its end (decorative). The dim line says what is set up, never a description, and `side` is the scope label beside the name.
- The form opens under the line (`Reveal`, `role="region"` labelled by the name) and stays mounted while closed, so typed text is kept. A closed row whose form has edits that are not saved (`unsaved`) shows "Not saved" in the warning tone instead of its state.
- Inside `FormRows({ keys, request })` at most one row is open (`rowKey`); a request from `openSettings(id)` whose section is one of `keys` opens that row, and the group brings it into view (another section only scrolls).
- A locked part (the main engine) still opens: the form is locked inside (`SharedLock`), not the row.
- Touch input mode: the line is at least 48px and every control at least 44px.

Inside the form: `FormColumn` (the parts, 12px apart), `FieldGrid` (two equal columns with a pointer once the form is 600px wide, else one; `.h5-field-wide` takes a whole row), `HowItWorks` (a text button with a chevron that opens a dim explanation), and `FormActions` (destructive text buttons at the left end in the error colour, the others at the right, wrapping). The numbers are `theme.settings.form`.

## A list row's details

What is quiet about a row (worth knowing, not worth a line) is not a `title`: a phone has no hover and a keyboard cannot reach one. `ListRow` takes it as `more` (a node; `moreId` names the block):

- The row ends with a chevron button (`aria-label` "Details", `aria-expanded`, `aria-controls`; 28px with a pointer, 44 x 44px in touch input mode), down when closed and up when open. A press on the row's line outside its controls toggles too.
- The block is inside the row, under the line, over the whole width: caption lines whose text wraps anywhere and can be selected. It opens in place (`Reveal`).
- Closed at first; the state lives in the row and is stored nowhere. A row without `more` has no button.
- What needs a look is not a detail: it goes in the row's `children`, which always shows.

## The rebuilt parts

- **Defaults for new sessions** (`SessionDefaults.jsx`): three choice rows; each save sends all three values, one after the other. The dangerous approval level is in the error colour, has its warning under the row and asks first (Cancel puts the stored value back). "Other model ID…" adds a field row, saved on Enter or on leaving it.
- **Sessions**: "Continue interrupted sessions after a restart" and "Claude sessions on this device open in".
- **Rules and skills on every device**: Shared rules (the line count and the Edit button; how the rules reach CLAUDE.md is said in the editor) and a switch per skill.
- **Agent skills**: one line per skill and agent: name, "Claude Code · path", state, Install or Update. The row's details hold the description, the shared choice, the version, the last automatic update and the whole path; what needs a look is under the line.
- **Keys and storage** (`SettingsGroups.jsx`): part "File storage" (Tencent Cloud COS and Alibaba Cloud OSS as form rows, `StorageSettings.jsx`, and the tcli switch) and part "Model providers" (DeepSeek, GLM and Bailian as form rows, `AgentBackends.jsx` and `BailianSettings.jsx`; Bailian's region is saved when chosen, inside its form). What a row says is in `keys-rows.mjs` (test/h5-keys-rows.test.js; the page: scripts/test-h5-settings-keys-browser.cjs).
- **Translation and voice input** (`TranslateSettings.jsx`, `VoiceSettings.jsx`): part "Translation" (the form row "Translation service") and part "Voice input" (the switch "Enable voice input", the form row "Recognition" and the row "Microphone" with this device's readiness switches and start delays), in one `FormRows`. A row of a linked service says "Provided by ..." instead of its own setup. What a row says is in `translation-rows.mjs` (test/h5-translation-rows.test.js; the page: scripts/test-h5-settings-translation-browser.cjs).
- **Touch, sound and vibration**: key vibration (a radio row per strength, or one row with "This device cannot vibrate"), "Play a short sound" and the four mouse handle switches.

## Lists of things

Account and security (`AccountSecurityGroup.jsx`) lists things, not settings: passkeys, devices, sign-ins and CLI tokens. A row is one thing.

- `ThingRow({ icon, name, chips, desc, actions, stack, menu, tone })`: the name with its chips, one dim line (beside the name; under it on a phone), text buttons and the "⋯" menu. `stack` puts the buttons on a line of their own on a phone (two answers). `tone: 'warning'` tints a thing that needs a look (a device that is not confirmed) and keeps its answers on the row.
- `AddRow({ id, title, desc, onClick })`: the last row of a list, a button that makes one more.
- `SubHead`, `LogRow({ time, what, who })`: a log inside the surface, under an `h4`: three lines at first, then the rest in place (`Reveal`). `NoteRow({ tight })`: a row that only says something, or holds one button.
- The parts: Shared tab "Alerts and requests"; a device's tab "Sign-in" (access mode with "Change…", which confirms, or from local access only asks for the authenticator's code in a dialog; the authenticator), "Passkeys", "Devices and sign-ins" (with "Recent events") and "CLI tokens" (with "Refused tcli calls").
- Times (`ago.mjs`): within a week "just now", "5 min ago", "3 h ago", "2 days ago", then "Dec 21", with the year when it is not this one; an event is exact ("10:38" today, else "Dec 24, 23:58").
- No button on the page is contained; only a dialog with a field has one.
- Test: `scripts/test-h5-settings-account-browser.cjs` (computer and phone) and `test/h5-account-words.test.js`.

## Engines

A device's tab of Engines is rows (`Engines.jsx`), and so are its Shared tab and Connection details. A device's tab starts with two parts:

- **This device** ("Device details" on a linked device's tab): the device as a `ThingRow` (name, chips, one dim line: the version, and for a linked device also its address and when it was last checked; "Rename"; its error under it), then "Company computer", "Show in task list" (this tab's device; `#h5-sec-task-list-devices` is this row), "Get updates from" (a choice row), "Download updates in the background", "Version" with "Check for updates", and "Restart T-Agent" (this machine only, "Restart…" in the warning colour).
- **Devices**: one list of this machine, every remote engine and every link, in the one order of devices, each once. The dim line is the address, the version and how it is connected ("linked, the code was made here", "linked, joined with a code", "one-way connection"); errors and "The other service ended this link." are the row's note (`ThingRow note`); every action is in the "⋯" menu, "Sign in on <name> too" is a button on the row. The last two rows add one: "Generate a linking code" and "Join another service" (`LinkAddRows`, ServiceLinks.jsx; not on a server without linking). On a linked device's tab the list is replaced by "Open <name>’s own page to change this".
- **A device that cannot be reached** (offline, or its login expired; every group with tabs): the line under the tabs is the one note, in the warning colour, with "Try again" (`checkDevice`, DeviceTarget.jsx: tests the connection and reads the lists again). `InTab` draws none of the device's parts except "Device details", which then holds what this engine knows by itself and "Show in task list".
- **Access between your devices** (`PeerFs.jsx`, `EngineExec.jsx`, `SignInHandover.jsx`): three switch rows, each with one dim line that says what is allowed and its limit: "Sessions can read files on linked devices", "Let the main engine run commands here" and "Accept sign-in from linked devices". Under the second switch is the log "Recent runs" (an `h4`): the first three runs and every running one, then "Show all n runs" opens the rest in place; a running one has Stop.
- **Sessions** (`WorkdirSettings.jsx`, `ClaudeChatLimit.jsx`): "Working directory" is a form row that shows the folder in effect; "Claude chat processes at once" is a small number field saved when it is left or on Enter (a value outside 1 to 32, or one the server refuses, goes back with the reason on the row).
- **Claude Code** (`ClaudeCodeSettings.jsx`): a row with the state (its name), the installed and pinned versions and the computer's own `claude`, and Install / Update; then the two switches as switch rows. The explanation is the part's hint; a failed install, the operator override and the pending update are lines of the first row.
- **Plugins on this device** (`DevicePlugins.jsx`): one row per plugin (name, version or why it failed, a chip with its state) that opens its page; the counts are the hint. Without a plugin, one note row.
- **The Shared tab**: "Shared settings" with the row "Main engine" (its name and chips, and the select; `MainEngine.jsx`) and the row "Settings sync" (`ScopeLabel.jsx`): "Up to date" and when it last ran, or how many devices are behind with a line each (a failure is a sentence, never a bare code), and "Sync now".
- **Connection details**: "Web address" with the form row "Public address" (the address in effect or "Not set"), then "One-way connections" (the hint says linking is the recommended way): an add row "Connect a remote engine" that opens the dialog, and "Let other clients connect to this one" (`RemoteAccess.jsx`): the connect address, a row per token with Revoke, the add row "Generate pairing code" and the code with Copy. A linked device's tab has one note instead.
- Test: `scripts/test-h5-settings-engines-browser.cjs`.

## Usage recording, Phone and Mac apps, Changes by agent sessions, Version and updates, Environment

- **Usage recording** (`UsageData.jsx`, `UsageTime.jsx`): parts "Button use" (the switch "Record button use" with one dim line, "How it works" under it for the whole text, and the row "Data" with where it is kept and Clear and Export JSON), "Most used · last 30 days" (the layout choice beside the heading, the bars in one row), "Not used in 30 days" (the chips, "Show all") and "Time" (the switch "Record time", "How it works", and its "Data" row with Clear, Export CSV and Export JSON). A data row is a `ThingRow` with `stack`: on a phone its buttons have a line of their own.
- **Phone and Mac apps** (`MacApp.jsx`, `IphoneApp.jsx`, `AndroidApp.jsx`, `AppPairing.jsx`): a part for each app, its description as the part's hint. The Mac app is a thing with its state as a chip (the automatic rebuild and Reopen under it), then a row for the install path, the build command and, under "Web addresses", each address, with Copy. The Android app is a thing with its version (or why there is none) and the chip Ready to download, Downloading, Failed or Not built, with Download the app and Release page. "Sign in the app" is a row with "Show a pairing code"; the code opens in the row.
- **Changes by agent sessions** (`AgentChanges.jsx`): part "Changes", one thing a change (what, then how long ago with the exact time as its title, the session, the engine and how it ended) with Undo; the first 10, then "Show all n changes".
- **Version and updates** (`VersionUpdates.jsx`): one row with the version, what the engine knows about an update and "Check for updates". The update settings stay in Engines, "This device".
- **Environment** (`EnvironmentCompare.jsx`): the row "Differences" with the summary and "Check again", a thing for each tool that differs or is missing (chips, every machine's value, the install hint), a thing for each machine that cannot tell, and the row "All tools" that opens the whole table in place.
- Test: `scripts/test-h5-settings-small-browser.cjs`.

## T-Attention's page

The owner's request (2026-12-25, the same prototypes). The page (`NotifyRules.jsx`; pure part `notify-rules-model.mjs`) says what it is in one line under its title ("Built in" and the description) and has five parts. The page of the rules is gone; it is a part here.

- **Start** (`#h5-sec-attention-start`): "Open at start", T-Attention or The last session ([page-attention-settings.md](page-attention-settings.md)).
- **Notifiers**: a `LinkRow` for each (`GET /api/attention/plugins`): name, what it is set up with (the server drops a summary that holds a secret), its state ("Configured", "Running" for the desktop window, "Connected" for the Android app, "Not configured", "Disabled", "Failed to load", "Login in progress") and a chevron. The row opens the notifier's page over this one.
- **When to tell me** (`#h5-sec-notify-rules`): a table on a computer, a row for each status (Needs you, Failed, Finished (ready for review), Working, To do, Done, Cancelled) and a column for each notifier that is set up (`configured` is not false and it loaded); each cell is a select of the modes the notifier allows (Message, Call, Off), named "<event>: <notifier>". A line under it names the notifiers without a column, each a link to its page. On a phone there is no table: an event is a row whose dim line says what each notifier does ("Call: Android · Message: Window, Telegram", or "Off") and which opens its selects in place.
- **Staying calm** (`#h5-sec-attention-calm`): "Updates from agents" (Quiet or Bubble, side by side), the switch for agent messages, the waits before a message and before a call (minutes), quiet hours (a switch; on, a row with From and To), messages and calls per hour.
- **More**: the AI summary (a row that opens its form, saved with Save), the page address for links (a row that opens its form), the setup guide (a row with "Show setup guide"; shown, the guide is under it), and "Recent notifications" (opens the last 10).
- Every choice and number is saved when it is made or left, with `PUT /api/attention-notify/config` and the **whole** set of rules built from the last answer (`bodyOf`), one after the other. A notifier without a column keeps its modes. A refusal puts the value back with the reason on the row.
- The rules and "Staying calm" are locked together while shared settings cannot be changed (`CoreLock part="notify-rules"`).
- A link to `notify-rules`, `attention-calm` or the old `plugin:rules` (and a search result) lands on its part.
- Test: `scripts/test-h5-settings-attention-browser.cjs`, `test/h5-notify-rules.test.js`.

## Errors

`failure()` of `Form.jsx` (`failure-text.mjs`): a bare code (`REMOTE_OFFLINE`) becomes its sentence; an unknown code shows the server's `message`, else "Something went wrong (<CODE>)."; anything else is "Failed: <text>".
