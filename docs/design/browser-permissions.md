# Browser permissions

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Which session may use which tab and site of the browser extension (extension 1.1.0; risky actions, rules and modes from 1.2.0): the wire between the bridge and the extension, the sites, and the gate in the worker. Each heading below is written by one package.

## Wire: sessions and requests

Code: `services/browser-bridge.js`, `services/browser-sessions.js`, and `liveAgentSessions()` / `interruptTerminal()` in `routes/terminal.js`. Tests: `test/browser-bridge.test.js`, `test/browser-sessions.test.js`, `test/browser-ext-model.test.js`.

**Welcome.** Besides `type`, `protocol`, `server_name` and `browser_id` it carries `features` (`session.bind` and `ext.req`; only `ext.req` when the engine is not known), `engine` (`{ instance_id, name }`) and `own_origins` (at most 10 origins this T-Agent is served from, taken from the app-info publisher: the local URL, the LAN and the published addresses). An older extension reads only `type` and ignores the rest.

**Session on a command.** When the connection lists `session.bind` and the call has a terminal (the relay's hook-token context), the bridge adds a top-level `session` to the `cmd`: `{ key, task_id, terminal_id, name, task_title, agent, engine }`. The key is `<engine instance id>|<task id>|<terminal id>`. It is built from the verified context only: a `session` in the HTTP body or in `params` is never read. There is none for an extension without the feature, for a call without a terminal (the tab care, `tabs.reveal` of the desktop window), or for a terminal id that would break the key. Labels (`name` at most 60, `task_title` at most 80, `agent` one of `claude`, `codex`, `opencode` or `null`) come from `describeSession` (`services/browser-sessions.js`, read from the live terminals) and are cached per key for 30 s; a terminal without labels is named by its terminal id.

**Requests.** The extension sends `{ type: 'req', id: 'q_<n>', method, params }` and gets `{ type: 'res', id, ok, result | error: { code, message } }`. A handler is registered with `bridge.onRequest(method, async (params, { browserId }) => result)`; a `BridgeError` becomes the error answer, any other error becomes `INTERNAL` without its text. Limits per connection: a frame of at most 64 KB (`REQUEST_TOO_LARGE`), 30 requests per 10 s (`RATE_LIMITED`; a refused one is not counted), an unknown method `UNKNOWN_REQUEST`, params that are not an object `BAD_PARAMS`. A request with an invalid id gets no answer. These codes are answers of `req`, not tcli errors, so they have no hints.

- `sessions.list {}`: every live `claude`, `codex` or `opencode` terminal of this engine (idle ones too), `{ engine, sessions, total }`. Each row: `key, task_id, terminal_id, task_title, name, agent, engine, state ('running' | 'waiting' | 'done' | 'idle'), last_browser_at`. Order: `last_browser_at` descending (null last), then running, waiting, done, idle, then task title and name. At most 50 rows; `total` is the full count.
- `session.interrupt { session_key }`: writes one Esc to that terminal (`interruptTerminal`). `{ interrupted: true }`, or `SESSION_NOT_FOUND` (404) when the key is not of this engine, the browser has never met the session (no command, no `tab.state`, no handover naming it), the terminal is gone, or it has no live shell.

**Handovers in the hello.** After a restart of the server the extension's hello lists `handovers: [{ tab_id, session_key, site, mode }]` (at most 100); the bridge keeps the keys, so `knowsSession` (and `session.interrupt`) works for a stopped session whose handover predates the restart.

**Last use.** The bridge keeps, per browser, the time of the last command of each session (at most 500, in memory): `last_browser_at`.

**Events.** Every event whose name matches `/^[a-z]+(\.[a-z_]+)+$/` reaches the listeners of `bridge.onEvent(listener)` (`name, data, browserId`). `tab.state { tab_id, session_key, state, by?, cancelled?, refused? }` (state one of `working`, `idle`, `waiting`, `paused`, `stopped`) is kept as the last one per tab, at most 500 tabs, moved by `tab.replaced` and dropped by `tab.closed` (`bridge.tabStates(browserId)`). The recent events of `tab.handed` gain `session_key`, `site` and `mode` (`null` for a handover without a session).

**Other bridge calls.** `bridge.send(browserId, message)` sends one message to a connected browser (false when it is not connected). `status()` gives each browser `side_panel` (its hello lists `session.bind`) and `features`.

**Older peers.** A new server with an older extension sends no `session` and answers no `req`; Settings, Tasks and files, Browser extension shows "Update the browser extension for the side panel and permissions" under a connected browser whose `side_panel` is not true. A new extension with an older server gets a welcome without `features` and keeps the legacy behaviour.

## Sites

The site of an address is computed by `siteOf(url)` in `extensions/chrome/site.js` and returns `{ key, label, host, scheme }`, or `null` when the address is not `http(s)` (`about:blank`, `chrome://`, `file://` and the like: the tab is not scriptable anyway).

- **Domain names** (two or more labels): the registrable domain, that is the public suffix plus one label, by the Public Suffix List algorithm (longest matching rule wins, `*.` wildcard rules, `!` exception rules, no matching rule means the rule `*`). The ICANN and the private sections are both used, so `alice.github.io` and `bob.github.io` are different sites, and `a.b.github.io` is the site `b.github.io`. `key` is `<scheme>://<registrable domain>`; the port is not part of it. `label` is the registrable domain, with `http://` in front for an `http` site.
- A host that is itself a public suffix (`github.io`, `co.uk`) is its own site.
- **IP addresses** (IPv4, and IPv6 in brackets) and **single-label hosts** (`localhost`, an intranet name): `key` is `<scheme>://<host>[:port]` and the port counts, because different programs live on the ports of one host. `app.localhost` has two labels and no rule, so it is its own site.
- `https://x` and `http://x` are different sites. The host is lower case and has no trailing dot; Chrome gives IDN hosts as punycode and a unicode host is converted by `new URL`.
- `inSites(url, sites)` is true when the site key of the address is in the array.
- The list: `extensions/chrome/psl-data.js` exports `PSL`, the rules of `public_suffix_list.dat` as one string (about 10 500 rules, about 150 KB; limit 250 KB), ASCII only (punycode), joined by a space, with a header giving the source, the list's own version date and its commit. It is parsed into a `Set` on first use. Generate it with `node scripts/build-psl.js [path or URL of the .dat] [output]` (no argument downloads from publicsuffix.org); the output is deterministic. To refresh, run the script again and commit the file; a stale list only makes some newly listed hosted sites share a site. The tests use the generated file and need no network.

### Step texts

`stepOf(method, params, info)` in `extensions/chrome/steps.js` returns `{ key, args }` and `stepText(step)` returns the English sentence for the step list (`stepImperative(step)` returns the imperative for the list of decisions, for example `Click “Send invoice”`, `Upload 2 files`, `Go to partner.example`). `info.name` is the accessible name of the target; it is collapsed to single spaces, cut to 40 characters followed by `…` and placed in typographic quotes. Typed text, key characters, values, URLs and scripts are never part of a step: only the site label, a count, an HTTP method name, a named key (Enter, Tab, Escape, the arrow keys) and the cut name. Without a name the sentence has a plain form (`Clicking on the page`, `Typing`, `Pointing at the page`, `Choosing an option`, `Checking a box`, `Dragging an item`). A command that is not in the table reads `Running a command`.

## The gate: session, site, stop

The gate is the part of the extension worker that decides, before a command runs, whether this session may use this tab on this page. Its state and decisions are in `extensions/chrome/gate.js` (Chrome and the clock are injected, so every rule is unit-tested in `extensions/chrome/test/gate.test.cjs`); `extensions/chrome/background.js` calls it at the places `run()` passes and does the Chrome work. The wire (the `cmd.session`, the `req`, the events) is "Wire: sessions and requests" above.

**It is on only when the server says so.** The gate works when the welcome lists `session.bind`. An older server sends no session and no features: then there is no queue, no site rule, no session check, the handover is the older one (any session, any site), and the worker behaves as extension 1.0.9 did (the whole older test suite runs unchanged). The popup state then says `legacy: true`.

**The session of a command** comes only from `meta.session`, which the socket handler takes from the `cmd` message the bridge built (`gate.armMeta` cleans it to plain strings with their limits). A `session` in `params` is never read. With the gate on, a command without a session may only be `tabs.list`, `tabs.reveal` or `tabs.close` with `auto`.

**A handover** (`panel.handover { tab_id, session_key, mode }`) binds the tab to one session and to the site of its address now (`handovers`: session, sites, mode, since, `last_allowed_url`). A handover made before the update, or by the older popup message, has no session: kind `unbound`, usable by any session, no site rule ("Not bound to a session"). A session that opens a tab (`tabs.open`) is its owner (`owners`). A tab a handed tab's recorded page opens is bound like its opener.

**The checks of a command** (`run()` after `getTab`, one synchronous stretch together with the registration, so a Stop cannot fall between them):

1. Session: a handed tab bound to another session answers `TAB_HANDED_TO_OTHER`. The implicit tab choice of `getTab` (no tab named) skips the tabs of other sessions: the last tab used, the person's active tab and the only candidate.
2. Stop: a stopped `(tab, session)` answers `STOPPED_BY_USER`.
3. Site: the tab's address must be on a site of the handover (or the allowed-once site). Otherwise the `site` question is raised or kept and the command answers `SITE_NOT_ALLOWED`. While it is open only `tabs.close` and `tabs.navigate` to an allowed site pass. A `tabs.navigate` to another site is refused before the tab moves and raises the question with `cause: 'agent'`.
4. Acting commands (everything but the reads) take the tab's queue: one at a time, in arrival order, at most 20 waiting (the 21st answers `TIMEOUT`). The checks run again when the command's turn comes, because the page may have moved. A command that times out while it waits leaves the queue and never runs.
5. After an acting command the address is read again: a handed tab that left its sites is paused (`cause: 'page'`, with the step that led there); a `tabs.navigate` that ended on another site answers `SITE_NOT_ALLOWED` instead of the tab info.

**The page script checks again.** `pageAction` (`page.js`) starts with a guard: the page's own `location` must be on one of the handover's site keys (hostname equal to the site's host or ending in `.` + it, with the site's scheme; the port counts for IP addresses and single-label hosts only), else `SITE_NOT_ALLOWED`. `page.eval` and `page.fetch` run the same test as the first statement in the page's own world, also on the debugger path. On the debugger path the tab's address is read again right before every trusted input event (`siteGuard`). What remains is the few milliseconds between that read and Chrome delivering the event.

**The site question (the crossing).** Detected at `chrome.tabs.onUpdated` with `change.url`, after each acting command, at `webNavigation.onCommitted`, after a start and after a new welcome. One question per tab; a hop back to an allowed site closes it (`navigated_back`) without asking. Answers (`panel.crossing { tab_id, answer }`): `take_back` (Stop and release), `go_back` (the tab goes to `last_allowed_url`; for a question the session raised by asking to go somewhere, it only closes the question), `allow_once` (the site is allowed for the document the tab is on; it ends at the next main-frame commit, a `pushState` or a fragment change does not end it; for an address the session asked for, it lands on the first commit of that site and ends at the one after), `allow_handover` (the site joins the handover, at most 10). While the question is open the tab's state is `paused`, every read is refused, and nothing the page does is kept: the capture of the tab drops its network and console entries (`captures.get(id).muted`, `capture.js`) and `item()` writes nothing into a recording.

**Stop, Resume, Take back.** Stop (`panel.stop`, `pill.stop`, the shortcut, Stop all) works on one tab: the sessions with a running or waiting command there and the session the tab is bound to or was opened by (a tab no session owns: every session). The running command answers `STOPPED_BY_USER` at once (its work is let go and stops at the next checkpoint), the waiting ones are refused, and later commands are refused until Resume (`panel.resume`, `pill.resume`; nothing a session can send resumes). Checkpoints are `meta.check()` calls before every page script, every debugger call, every polling turn and every wait for a load; a `tabs.navigate` in flight also gets `window.stop()` and, because that does not end a navigation the browser started with `tabs.update`, the debugger's `Page.stopLoading` (a short attach, skipped when another debugger holds the tab; found by `extensions/chrome/test/integration.test.cjs`). Stop is cooperative: an operation that already started (one CDP call, one page script) finishes, and the loops inside `actions.js` (a drag's moves) do not check. Take back is Stop plus `release()`; an owned tab has Close tab (`panel.close_tab`) instead. The shortcut (`chrome.commands`, `stop-session`) stops the active tab of the focused window when it has a session, else everything that works. `panel.interrupt` asks the server (`session.interrupt`) to press Esc in the stopped session's terminal.

**Steps and states.** Each command that used a tab writes a step (`steps.js`: `{ seq, at, key, args, text, state }`; 30 in memory, 10 persisted, 10 sent to the panel; typed text is never part of one). The tab's state is `stopped`, else `paused` (a question is open), else `working` while a command runs or waits and for 3 minutes after the last one ended, else `idle`. `tab.state` goes to the server only when the state changes (with `by`, `cancelled`, `refused` after a Stop), never per step. The badge follows the state (blue ON, orange `!`, red STOP; REC keeps priority), and so does the in-page overlay (`paintOverlay`: `work`, `wait`, `stopped`, `none`; hidden for the moment of a screenshot; asked to move away from the rect of a click or hover target; a target inside it is refused with `ELEMENT_NOT_INTERACTABLE`; `userWatch` ignores the person's click on it).

**The panel.** `chrome.runtime.connect({ name: 'tagent-panel' })` from an extension page; after `panel.hello { window_id }` the worker posts `panel.state` (at most one per 100 ms, shape in section 3.10 of the plan: `tab`, `tabs`, `counts`, `sessions`, `prefs`, `shortcut`, `connection`). The requests (`panel.handover`, `panel.takeback`, `panel.stop`, `panel.resume`, `panel.stop_all`, `panel.interrupt`, `panel.crossing`, `panel.close_tab`, `panel.show_tab`, `panel.open_tagent`, `panel.tab`, `panel.sessions`) are accepted only from the extension's own pages; `pill.stop`, `pill.resume` and `pill.review` only from the extension's script in a tab and act on that tab. The session list comes from `req sessions.list` (10 s timeout, ids `q_<n>`). The events of the gate are sent unredacted on purpose: the redaction rule takes the word "session" in `session_key` for a secret (their addresses are redacted by hand).

**What is kept where.** `handovers`, `stops`, `owners` and `activity` are written to `chrome.storage.session` with the other sets, and to `reload_state` before a self reload. The queue, the allow-once, the open question and the session list are memory only: the question is recomputed from the tab's address at the next check and after a start.

**Not covered.** A page script or a CDP call that already started finishes after a Stop. `actions.js` (drag, upload) has no checkpoints of its own: a drag's mouse moves go on for their own short time. The overlay's pill and ring painting belong to `overlay.js`; the recorder of `page.js` (`installRecorder`) is not told to ignore the person's click on the pill.

## Wire: approvals

Code: `services/browser-bridge.js`, `lib/browser-waits.js`, `routes/browser-ext.js`, and the waiting lines and poll of `scripts/tcli-browser.js`. Tests: `test/browser-bridge.test.js`, `test/browser-waits.test.js`, `test/tcli-browser-cli.test.js`.

**Welcome and features.** An extension whose hello lists `approval` gets `approval` in the welcome's `features` (with `session.bind` and `ext.req`) when the engine is known and the bridge was given `rulesFor`; without either the welcome is as before. `approval` is the one feature of 1.2.0.

**Rules on a command.** For a connection whose hello lists `approval` and a command of a session, the `cmd` carries a top-level `rules`: the list `rulesFor(session.key)` of the approvals service, cleaned to at most 50 items `{ site (at most 200 characters), kinds (at most 12, each at most 40) }`. A session without rules carries `[]`, and a `rulesFor` that throws gives `[]` (logged). A command without a session, or an extension without `approval`, has no `rules` field; `rules` inside `params` is never lifted to the top level.

**Upload files.** For `input.upload` the bridge always removes a `files_info` that came in the HTTP body. For an extension with `approval` it then adds `files_info: { dir, files }`: `files` is `[{ name, bytes }]` (`path.basename` and the size) of the checked files, and `dir` is their folder when they are all in one, else `null`; when a file cannot be read the field stays out. The question shows names and sizes, never the paths.

**Held commands.** The extension sends `cmd.held { id, approval_id, expires_at, brief }` when the person is asked, and `cmd.resumed { id }` when the question closed with an answer. `approval_id` must match `^ap_[a-z0-9]{6,20}$` and `expires_at` must be finite, else the event changes nothing. On `cmd.held` for a pending command of that connection the bridge clears the command's timer and arms a new one after `clamp(expires_at − now, 0, 600000) + timeout + grace`, so the command outlives the question and its own timeout; `brief` is cleaned to `{ verb (20), name (80) or null, n (an integer) or null, http_method (10) or null, site (100) }`; `onHeld(held)` of the command is called once. On `cmd.resumed` the timer is `timeout + grace` again, `held` is cleared and `onResumed()` is called. Both events still reach the `onEvent` listeners. `command(method, params, { timeoutMs, context, onHeld, onResumed })` is the server API; the relay is its only user.

**The relay.** `POST /cmd` with `accept_pending: true` (tcli always sends it): on `onHeld` the relay adds a wait owned by `${task_id}|${terminal_id}` and answers **202** `{ "pending": { "wait_id": "w_<16 hex>", "approval": { "id", "verb", "name", "n", "http_method", "site", "expires_at", "seconds_left" } } }`. A second question on the same command updates the same wait, and after `cmd.resumed` the 202 says `"approval": null`; when the command ends before any question the relay answers 200 as before, and without `accept_pending` the route is exactly the old one (200 at the end). `GET /cmd/:wait_id?wait_ms=N` (`N` a whole number 0 to 30000, default 25000; else 400 `BAD_PARAMS`): **200** with the command's result once it settled, the command's error exactly as `sendError` writes it, **202** `{ pending }` when `wait_ms` passed unsettled, and 404 `WAIT_NOT_FOUND` when the id is unknown, was dropped, or belongs to another terminal. A client that goes away cancels nothing: the person may still allow the action, which then runs, as with a tcli that is killed today.

**Waits.** `lib/browser-waits.js` keeps them in memory. `add(owner, promise, held)` follows the promise itself, so the result is kept even when nobody polls, and returns null when 100 waits are unsettled (the POST then simply stays open); a settled wait is kept `keepMs` (60 s) and dropped on the next `add` or `get`; when the map is full the oldest settled wait makes room; `get(id, owner)` answers only the owner's wait; `pendingOf(wait)` builds the 202 body with `seconds_left = max(0, ceil((expires_at − now) / 1000))`; `settled(wait, ms)` resolves true as soon as the wait settles, false after `ms`.

## Approvals on the server: requests, rules, the page API

_Written by package X2._

## Risky actions: the classifier

_Written by package X3a._

## The gate: questions, rules, modes

_Written by package X3b._

## Holding a command

_Written by package X3c._
