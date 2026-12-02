# Browser workflows

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A browser workflow is a web recording turned into steps a session runs again. Each package of the build writes its own section below.

## The workflow document

## Making one from a recording

`lib/browser-workflow-convert.js` (`convertRecording(lines, { source, mainTab, name })`) and `lib/browser-workflow-text.js` (`stepText`, `targetText`, `slug`). A fixed converter: the same recording gives the same draft, it costs no tokens and cannot invent a step. `lines` is an async or plain iterable of the recording's JSON lines (`itemLines` of `services/browser-recordings.js`); the answer is `{ draft, warnings, stats }`. `draft` is a workflow without `id`, clocks and `version`, and with `source: null` (the caller knows the recording and fills it). `mainTab` is the recording summary's `tab_id`; when it is null the tab of the first item is the main one.

**Rules**, in the order the code applies them:

1. Only the items `click`, `input`, `change`, `submit`, `key` and `nav` of the main tab count, ordered by `seq`, after the `source` filter (`all`, `user`, `agent`; an item without `source` is the person's). Items of other tabs are counted: warning `OTHER_TABS` with the number. Everything else (`dom`, `console`, the network items, `hover`, `scroll`, `frame`, `recorder`, `tab`) is ignored, and so is the network part of every item: the converter never reads headers, bodies or request addresses.
2. The first step is `go` to the address the recording started at (the first usable item: a `nav`'s `from`, an agent `open`'s `to`, else the item's `url`). A recording with nothing after that is `WORKFLOW_RECORDING_EMPTY`.
3. `input` items of one field in a row (the same selector, no other step between, from the person) are one `type` step with the last value; `clear` is true. An agent's `input.type` is one step of its own (`clear` as recorded). An Enter within 5 s after a `type` sets `submit: true` on it (the key item has no target, so the field cannot be checked). A `submit` item only marks the step before it as `submits: true` (not when that step has `submit`). A `select` (an `input` of a select element, or an agent's `change` with `values`) is a `select` step.
4. A `change` that carries `target.checked` (recordings of the extension that has the recorder change of "The side panel line and the recorder") is a `check` step, and the click on the same element in the 500 ms before it is dropped. A click on a checkbox, radio or switch that no `change` replaces (an older recording) stays a `click` with the warning `TOGGLE_CLICK`. The click that opened a field right before its `type` or `select` is dropped too.
5. A `key` is a `press` step when it is a named key of the schema, or one character with Control or Meta. Tab, the modifier keys alone and an agent's `<redacted:1>` are left out. Enter or Space that a click follows within 300 ms is left out (the key activated the button; the click is the step). Two clicks on one element within 400 ms are one click with `count: 2`; `right` and `middle` buttons are kept.
6. A `nav` without `source` within 3 s after a step is that step's effect: its address (the last of a redirect chain) becomes the step's `expect_url`. A `nav` with nothing before it, or with `source: 'agent'` (a `tcli browser go`, back, forward; a reload is left out), is a `go` step; a `go` to the address the last step already went to is not repeated. The pattern is origin and path; a path part of 3 or more digits, a hexadecimal run of 8 or more characters with a digit in it, and the value of an input (3 or more characters) become `*`; a query is cut and replaced by `*`; the fragment is dropped. An address a step goes to keeps no fragment and no query parameter that holds a redacted value.
7. The target of a step is the `nearest` element of the item when there is one, else the element: `role`, `tag`, `name`, `names` (up to 4: the accessible name, `aria-label`, the `name` attribute, `title`, `alt`, a short text; never the text of a field, which is what was typed), `selector`, and `input_type` for the field itself. An item with no element is left out with the warning `NO_TARGET`.
8. A redacted value (`<redacted:N>`) or a sensitive target gives a `manual` step with a fixed note and no value (warning `SECRET_FIELD`); the mark and the text are nowhere in the draft. Several items of the same field are one step.
9. Typed and chosen values become inputs (`vars`): the name is `slug` of the field's name (lower case, digits and `_`, a letter first, at most 32 characters, `input` when nothing is left, made unique with `_2`), the label the field's name, the default the value, `kind` `text` (typed) or `choice` (a select). The same kind and value twice is one input used twice. A value of more than 500 characters, an empty one, or one that contains `{{` stays a constant in the step.
10. Limits: more than 60 steps or 20 inputs is `WORKFLOW_TOO_LARGE` with the count in the message (the person records a shorter task). The converter never makes a `wait` step.
11. A target with no name whose selector is an `nth-of-type` path gives the warning `POSITION_ONLY` ("Step 5 will stop the run if the page moves; give the button a name or a stable selector").

**Warnings** are `{ code, message, step? }` (`step` is the 1-based number of the step): `OTHER_TABS`, `SECRET_FIELD`, `TOGGLE_CLICK`, `POSITION_ONLY`, `NO_TARGET`. `stats` is `{ items, used, steps, vars, other_tabs, source }`.

**Sentences** (`stepText(step)`, plain text, the names cut to 40 characters with an ellipsis, never HTML): `Go to acme.example/reports` (host and path, no scheme, query or fragment), `Click “Export report”` (`Right-click`, `Middle-click`, `Double-click`), `Type {search} into “Search reports”` (a constant: `Type “Q3” into ...`; an empty text: `Clear ...`), `Choose {period} in “Period”`, `Check ...` / `Uncheck ...`, `Press Enter` (`Press Control+A`), `Wait for the text ...` / `Wait for the element css:...` / `Wait for the address ...`, `You fill “Password” yourself`. A target without a name reads `the button` (its role, else its tag). `targetText(target)` is `button "Export report"` for the command line.

Tests: `test/browser-workflow-convert.test.js`, `test/browser-workflow-text.test.js` (fixtures are built in the tests from the item shapes of `installRecorder` and `agentItem`).

## Storage and sync

## Routes

## Finding an element and running

## The command

## Settings: Browser workflows

## Run from the page

## The side panel line and the recorder
